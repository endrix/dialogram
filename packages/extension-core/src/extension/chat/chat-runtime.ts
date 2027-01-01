/**
 * The unified chat runtime: bridges the ACP/opencode client to a consumer-owned
 * webview chat panel over a postMessage-style transport, without requiring the
 * GLSP diagram platform. This is the single runtime behind the diagram
 * profile's chat (the former legacy ChatBackend), driven entirely by a
 * {@link ChatRuntimeConfig}.
 *
 * Messages arrive as `{ type, data }` payloads (the consumer forwards them
 * with the owning document URI) and replies go back through the consumer's
 * `postToWebview(uri, payload)` sink. Sessions are per-file. MCP tools are
 * served in-process over loopback HTTP (see McpHttpServer) and/or as
 * config-supplied stdio servers, reading live host-side state through the
 * config's tool handlers.
 */
import * as path from "node:path";
import * as vscode from "vscode";
import { platformChatSetting } from "./platform-chat-settings";
import { ACPClientService, effectiveAgent, type AcpAgentSpec, type TurnPart } from "../acp-client.js";
import { AgentTooOldError } from "../opencode-service.js";
import type { DiagramChatConfirm, DiagramChatConfirmAnswer, DiagramRunAnswer, DiagramRunQuestion } from "../../api";
import { SessionManager, type MessageData, type SessionData } from "../session-manager.js";
import { FileSessionStore, chatSessionRoot } from "../session-store.js";
import type {
  ChatMessageSink,
  ChatPayload,
  InProcessChatTool,
} from "../../api";
import {
  SlashCommandRegistry,
  type ChatCommandContribution,
} from "./slash-commands";
import { attachAcpEventForwarding } from "./acp-event-forwarding";
import { copySessionId, openSessionNatively, openSessionTerminal, type NativeSession } from "./native-session.js";
import { KNOWN_CONNECTORS, resumeCommandFor, type AcpConnectorChange } from "./acp-connectors.js";
import { readChatImages, type SurfaceSelectionSummary } from "@dialogram/shared";

/**
 * A surface's selection as the chat's turn context says it, by default: what
 * it is, its ids, its rows. The rows are what the property panel shows; the
 * agent reads the same thing the person does.
 */
export function surfaceSelectionText(selection: SurfaceSelectionSummary): string {
  const what = selection.kind ? `${selection.kind} "${selection.title}"` : `"${selection.title}"`;
  const lines = [
    `The user currently has ${what} selected in the diagram` +
      (selection.ids.length > 0 ? ` (id${selection.ids.length === 1 ? "" : "s"}: ${selection.ids.slice(0, 20).join(", ")})` : "") +
      ". When they say \"this\"/\"the selection\", they mean it.",
  ];
  let section: string | undefined;
  for (const row of selection.rows) {
    if (row.section && row.section !== section) {
      section = row.section;
      lines.push(`${section}:`);
    }
    lines.push(`- ${row.label}: ${row.value}`);
  }
  return lines.join("\n");
}

/**
 * The surface selection a webview message carries, checked: the webview is
 * the platform's own, but a message is still data from another process.
 */
export function readSurfaceSelection(raw: unknown): SurfaceSelectionSummary | undefined {
  const candidate = raw as Partial<SurfaceSelectionSummary> | null | undefined;
  if (!candidate || typeof candidate !== "object" || typeof candidate.title !== "string") {
    return undefined;
  }
  const rows = Array.isArray(candidate.rows)
    ? candidate.rows
        .filter((row) => row && typeof row.label === "string")
        .slice(0, 40)
        .map((row) => ({
          ...(typeof row.section === "string" ? { section: row.section } : {}),
          label: row.label,
          value: String(row.value ?? ""),
        }))
    : [];
  return {
    ids: Array.isArray(candidate.ids) ? candidate.ids.slice(0, 50).map(String) : [],
    title: candidate.title,
    ...(typeof candidate.kind === "string" && candidate.kind !== "" ? { kind: candidate.kind } : {}),
    rows,
  };
}

/** Core chat settings section (shared by every profile, not namespaced). */
/** workspaceState key of the last model the user explicitly chose. */
const PREFERRED_MODEL_STATE_KEY = "dialogram.chat.preferredModel";

/** What the panel says of a chat another window deleted. */
const DELETED_ELSEWHERE = "This chat was deleted in another window. Create or select a session to continue.";
const DELETED_HERE = "This chat was deleted. Create or select a session to continue.";

/**
 * Everything project-specific the unified chat runtime needs. The diagram
 * profile's chat contribution is expressed as this data — the runtime carries
 * no product/tool vocabulary of its own.
 */
export interface ChatRuntimeConfig {
  /** Short unique key, e.g. 'mlir' — names the MCP server and log scope. */
  key: string;
  /** Human-readable name, used for the output channel ("<name> Chat"). */
  displayName: string;
  /**
   * The ACP agent the chat spawns for a workspace; undefined (or no hook)
   * means opencode. A rejection is the connect error the panel shows.
   */
  acpAgent?: (cwd: string) => Promise<AcpAgentSpec | undefined>;
  /**
   * Calls the listener when what decides {@link acpAgent} may have changed
   * (the setting naming the connector, a connectors file); the disposable
   * stops it. The chat then checks the agent it would spawn, says why it
   * cannot be, and moves to it when it is another.
   */
  watchAcpAgent?: (listener: (change: AcpConnectorChange) => void) => vscode.Disposable;
  /** The setting naming the chat's connector, for the warning's "Open Settings". */
  acpAgentSetting?: string;
  /**
   * When the agent starts (`DiagramChatConfig.agentStart`): at the chat's
   * first use, given back once no editor is open ({@link ChatRuntime.setOpenEditors}),
   * by default; with a panel's handshake, kept, when `eager`.
   */
  agentStart?: "on-demand" | "eager";
  /**
   * A named connector's `resume` template as a workspace sees it (for a run's
   * agents, which name their connector); undefined (or no hook) falls back to
   * the known connectors'.
   */
  connectorResume?: (connector: string, cwd: string) => string | undefined;
  /** Settings section read for `opencodePath` and `enableMcpTools`. */
  settingsSection: string;
  /** Domain primer injected into each session's context. */
  skill?: string;
  /** MIME type of the edited source, forwarded to the agent for context. */
  sourceMimeType?: string;
  /** Cap on the source attached to a session; 0 attaches none. See AcpClient. */
  sourceMaxBytes?: number;
  /** Compact graph/structure rendering, injected with the file (mtime-deduped). */
  graphContextProvider?: (
    file: string,
  ) => Promise<string | undefined> | string | undefined;
  /** Extra ACP content blocks injected on EVERY turn (receives the selection). */
  turnContextProvider?: (
    file: string,
    selectedNodeIds: string[],
    surfaceSelection?: SurfaceSelectionSummary,
  ) => Promise<any[]> | any[];
  /**
   * Per-turn selection injection. Enabled by default (`false` disables it);
   * pass an object with `render` to customize the injected text.
   */
  selectionContext?:
    false | {
      render?: (
        file: string,
        selectedNodeIds: string[],
        surfaceSelection?: SurfaceSelectionSummary,
      ) => string;
    };
  /** In-process MCP tools served over loopback HTTP. */
  tools?: InProcessChatTool[];
  /**
   * The GLSP-MCP loopback URL announced by the in-host diagram server when the
   * profile opts into GLSP-MCP. Handed to opencode as an http MCP descriptor
   * (see {@link glspMcpEnabled}).
   */
  mcpServerUrl?: string;
  /** What each request to {@link mcpServerUrl} carries, as the server announced it: its key. */
  mcpServerHeaders?: Record<string, string>;
  /**
   * `true` when the diagram profile enabled GLSP-MCP (`profile.mcp.enabled`).
   * The coarse gate for advertising {@link mcpServerUrl} to the agent; a
   * per-user `<ns>.chat.useGlspMcp` setting is the finer rollback lever.
   */
  glspMcpEnabled?: boolean;
  /** Slash commands contributed to the registry (with optional handlers). */
  slashCommands?: ChatCommandContribution[];
  /** Runs after a free-text turn (e.g. diagram VIEW ops the prompt asked for). */
  postTurnHook?: (file: string, text: string) => Promise<void>;
}

/** One step of the trail from the root workflow down to the view on screen. */
export interface ViewCrumb {
  sourceUri?: string;
  workflowName: string;
  workflowInstanceName?: string;
}

/**
 * Tell the agent which nested workflow the diagram is showing.
 *
 * The chat session is the root's for the whole hierarchy: the agent reads the
 * root file and its graph. Navigating in place, the diagram can show a nested
 * workflow, possibly defined in another file -- and the selected node ids are
 * that view's. Nothing when the root itself is on screen.
 */
export function viewContextText(trail: ViewCrumb[] | undefined): string | undefined {
  if (!trail || trail.length < 2) {
    return undefined;
  }
  const path = trail
    .map((crumb, i) =>
      i === 0
        ? crumb.workflowName
        : `${crumb.workflowInstanceName ?? crumb.workflowName} (${crumb.workflowName})`,
    )
    .join(" › ");
  const shown = trail[trail.length - 1];
  const file = shown.sourceUri ? decodeURIComponent(shown.sourceUri.replace(/^file:\/\//, "")) : undefined;
  return (
    `The diagram is showing a nested workflow, not the root: ${path}.` +
    (file ? ` It is defined in ${file}.` : "") +
    " Selected nodes belong to this view, and the diagram tools act on its file."
  );
}

/**
 * The chat's session, handed over to the agent's own CLI in a terminal. The
 * chat's agent is stopped for as long, so one client holds the session at a
 * time: Codex refuses a second one, and the other agents would be written to
 * from two sides.
 */
interface HandOver {
  sessionId: string;
  agent: string;
  /** The directory the chat's agent is started in again. */
  cwd: string;
  /** The terminal the hand-over opened, until it is closed. */
  terminal?: vscode.Terminal;
  terminalOpen: boolean;
}

/** The way back to the panel a message came from, when the transport knows it. */
type ChatReply = (payload: ChatPayload) => void;

/**
 * What the chat cannot do while its session is open in the agent's CLI:
 * everything that needs the chat's agent, which is stopped for as long.
 */
const NEEDS_THE_AGENT: ReadonlySet<string> = new Set([
  "chat.getProviders",
  "chat.createSession",
  "chat.loadSession",
  "chat.revert",
  "chat.unrevert",
  "chat.deleteSession",
  "chat.sendMessage",
  "chat.cancel",
  "chat.setMode",
  "chat.setProvider",
  "chat.permissionResponse",
]);

/** How often, how far apart and for how long the session is asked for when
 *  the chat takes it back: the CLI just closed needs a moment to let go. */
const RETURN_ATTEMPTS = 4;
const RETURN_RETRY_MS = 500;
const RETURN_RETRY_WINDOW_MS = 5000;
/** The history an agent replays on a load stays in the forwarding's buffer
 *  for a moment after the load is answered. */
const REPLAY_SETTLE_MS = 150;

/** Said for a chat that had no message when the agent was stopped for its
 *  CLI: an agent keeps a session from its first message on, so it is gone. */
const NOT_KEPT =
  "This chat had no message yet, and the agent did not keep it when it was stopped for its CLI. Send again to start a new chat.";

/** Why the chat is not connected during a hand-over, as its panels say it. */
function handOverReason(agent: string): string {
  return `the session is open in ${agent}'s CLI`;
}

/** What an agent was resolved to, to tell whether a change of its setting or files makes it another. */
export function agentKey(agent: AcpAgentSpec | undefined): string {
  const spawned = effectiveAgent(agent);
  return JSON.stringify({ name: spawned.name, argv: spawned.argv, env: spawned.env ?? {}, httpApi: spawned.httpApi ?? false });
}

/** A server's headers as ACP's http descriptor takes them. */
function acpHeaders(headers: Record<string, string> = {}): Array<{ name: string; value: string }> {
  return Object.entries(headers).map(([name, value]) => ({ name, value }));
}

/** The chosen connector could not be resolved: no agent was spawned, so none is named. */
class AgentChoiceError extends Error {}

/** Why an agent was not started: a sentence written for the person as it is, any other error with its kind. */
function startFailedReason(err: unknown): string {
  return err instanceof AgentChoiceError || err instanceof AgentTooOldError ? err.message : String(err);
}

/** The status of an agent that could not be started, as the panels say it. */
function startFailedStatus(err: unknown, agent: string): ChatPayload {
  const choice = err instanceof AgentChoiceError;
  return {
    type: "chat.connectionStatus",
    data: { connected: false, reason: startFailedReason(err), ...(choice ? {} : { agent }) },
  };
}

/** An agent started on demand, before the chat's first use: a state, not a fault. */
const NOT_STARTED: ChatPayload = {
  type: "chat.connectionStatus",
  // `reason` is for a panel older than `notStarted`, which says it as a disconnect.
  data: { connected: false, notStarted: true, reason: "the agent starts when the chat is first used" },
};

export class ChatRuntime {
  /**
   * The agent's client. Its opencode is the one this product's
   * `<ns>.chat.opencodePath` names, read as the agent starts: the setting of
   * one product never reaches the chat of another.
   */
  private readonly acp = new ACPClientService(undefined, {
    opencodePath: () =>
      vscode.workspace.getConfiguration(this.config.settingsSection).get<string>("opencodePath") || undefined,
  });
  private readonly sessions: SessionManager;
  private readonly registry: SlashCommandRegistry;
  private context: vscode.ExtensionContext;
  private started = false;
  private startPromise: Promise<void> | undefined;
  /** The agent started: for which directory, and what it was resolved to ({@link agentKey}). */
  private runningAgent: { cwd: string; key: string; name: string } | undefined;
  /** Rises at each disconnect: a start begun before one does not take itself as done. */
  private agentGeneration = 0;
  /** Stops watching what decides the agent ({@link ChatRuntimeConfig.watchAcpAgent}). */
  private readonly agentWatch: vscode.Disposable | undefined;
  private agentChoiceTimer: ReturnType<typeof setTimeout> | undefined;
  /** What the changes settling touched. */
  private agentChoiceChanges = new Set<AcpConnectorChange>();
  /** The changes of agent, applied one after another. */
  private agentChoice: Promise<void> = Promise.resolve();
  /** A change of agent under way: a message arriving waits for it, and goes to the new agent. */
  private agentSwitch: Promise<void> | undefined;
  /** The agent is being stopped on purpose (for another agent, or for its
   *  CLI): its going is not reported as a loss. */
  private stoppingOnPurpose = false;
  /** The problem with the chosen connector last put to the person: each is said once. */
  private agentProblemShown: string | undefined;
  /** The agent a chat of this window talked to, for those an agent moved away from. */
  private readonly formerAgentOf = new Map<string, string>();
  /** The messages being handled, from their arrival to their answer: the chat each went to, once known. */
  private readonly messagesInFlight = new Map<number, string | undefined>();
  private nextMessageToken = 1;
  /** Who waits for no message to be in flight. */
  private idleWaiters: Array<() => void> = [];
  /** In-process HTTP MCP server (started lazily when the tools are enabled). */
  private mcpHttp: import("./mcp-http-server.js").McpHttpServer | undefined;
  /** sessionId -> the webview URI (string) that owns it, for routing ACP events. */
  private readonly sessionUri = new Map<string, string>();
  /** Every URI whose chat panel is live, so connection events reach panels that
   *  have no session yet. */
  private readonly activeUris = new Set<string>();
  /** Mode/model the user picked before any session existed; applied on create. */
  private pendingMode: "plan" | "build" | undefined;
  private pendingModel: string | undefined;
  /** Latest diagram selection (node ids) per file, fed to the turn context. */
  private readonly selectionByFile = new Map<string, string[]>();
  /** Latest diagram surface selection per file, fed to the turn context beside the nodes. */
  private readonly surfaceSelectionByFile = new Map<string, SurfaceSelectionSummary>();
  /** The nested view on screen per file, when it is not the root (see `viewContextText`). */
  private readonly viewTrailByFile = new Map<string, ViewCrumb[]>();
  private readonly output: vscode.OutputChannel;
  /** Whether a store failure has been put to the person yet. */
  private storeErrorShown = false;
  private readErrorShown = false;
  /** Sessions deleted in this window: one that answers meanwhile is not
   *  said to be deleted in another. */
  private deletedHere = new Set<string>();
  /** Per panel (its uri), the keys of the messages this window made that it
   *  showed as they came, for the session it showed them in. A transcript
   *  sent to it carries every key, and starts this again. */
  private liveShown = new Map<string, { sessionId: string; keys: Set<string> }>();
  /** Tears down the ACP -> webview event forwarding registered in the ctor. */
  private readonly acpForwardingDisposer: () => void;
  /** Pending stuck-connection watchdog (armed on the panel handshake). */
  private connectWatchdog: ReturnType<typeof setTimeout> | undefined;
  /** The watchdog dialog fires at most once per runtime — no per-diagram nagging. */
  private connectWarned = false;
  /** The session the agent's CLI holds now, if the chat handed one over. */
  private handOver: HandOver | undefined;
  /** Hears the hand-over's terminal close; held during a hand-over only. */
  private handOverTerminalListener: vscode.Disposable | undefined;
  /** The return under way, so that a second click joins it. */
  private returning: Promise<void> | undefined;
  /** The changes of the agent's setting and files met during a hand-over:
   *  applied once the session is back. */
  private agentChoiceDeferred = new Set<AcpConnectorChange>();
  /**
   * The sessions the agent knew when it was stopped for a hand-over. The
   * agent started after it holds none of them until each is loaded again
   * ({@link loadHeld}), and the history an agent replays on that load is the
   * transcript's already: it is not shown a second time.
   */
  private readonly toLoadAgain = new Set<string>();
  /** Chats deleted here while the agent was not running: its copies of them
   *  go when it is up ({@link deleteLeftInAgent}). Kept by this host only. */
  private readonly toDeleteInAgent = new Set<string>();
  /** The loads of {@link toLoadAgain} under way, so that two askers share one. */
  private readonly loadingAgain = new Map<string, Promise<boolean>>();
  /** How many times in a row the agent could not load a session of {@link toLoadAgain}. */
  private readonly loadFailures = new Map<string, number>();
  /** The sessions a prompt went to since this window started: each has a
   *  turn with the agent, whatever its transcript holds. */
  private readonly prompted = new Set<string>();
  /** The agent last started: its folder, and the connector it was started as. */
  private startedWith: { cwd: string; agent: AcpAgentSpec | undefined } | undefined;
  /** How many of the profile's editors are open; unknown until told ({@link setOpenEditors}). */
  private openEditors: number | undefined;
  /** Gives the agent back once the grace after the last editor and the last turn has passed. */
  private releaseTimer: ReturnType<typeof setTimeout> | undefined;

  /** A running agent's question, waiting for the panel's `chat.runAnswer`. */
  private readonly pendingRunQuestions = new Map<
    string,
    { resolve: (answer: DiagramRunAnswer) => void; timer?: ReturnType<typeof setTimeout> }
  >();

  /** A confirmation put to the person in a session, waiting for the panel's `chat.confirmAnswer`. */
  private readonly pendingConfirms = new Map<string, (answer: DiagramChatConfirmAnswer) => void>();
  private nextConfirmId = 1;

  constructor(
    context: vscode.ExtensionContext,
    private readonly config: ChatRuntimeConfig,
    private readonly postToWebview: ChatMessageSink,
    /** Whether the sink can reach a panel for a URI; absent means "assume so". */
    private readonly canReach?: (uri: string) => boolean,
    /**
     * The sink for what is true of the agent and no answer to one panel: its
     * status, which every panel of a file shows. A file with two editors has
     * two panels, and the reply sink reaches the one that spoke last.
     * Absent, the reply sink is used.
     */
    private readonly postToEveryPanel: ChatMessageSink = postToWebview,
  ) {
    this.context = context;
    this.registry = new SlashCommandRegistry(config.slashCommands ?? []);
    // Chats are kept beside the agent, on the machine this extension host
    // runs on, so a local window and a Remote-SSH one share them; those an
    // older Dialogram kept in workspaceState move there once.
    this.sessions = new SessionManager(
      this.acp,
      new FileSessionStore(chatSessionRoot(config.key)),
      context.workspaceState,
      (error, failed) => this.reportStoreError(error, failed),
    );
    void this.sessions.initialize();

    if (config.skill) {
      this.acp.setChatSkill(config.skill);
    }
    this.acp.setSourceMaxBytes(config.sourceMaxBytes);
    if (config.sourceMimeType) {
      this.acp.setSourceMimeType(config.sourceMimeType);
    }
    if (config.graphContextProvider) {
      this.acp.setWorkflowGraphProvider((file) =>
        Promise.resolve(config.graphContextProvider!(file)),
      );
    }
    this.acp.setTurnContextBlocksProvider(async (file) => {
      const blocks: any[] = [];
      const view = file ? viewContextText(this.viewTrailByFile.get(file)) : undefined;
      if (view) {
        blocks.push({ type: "text", text: view });
      }
      // A surface's selection rides as an extra argument, and only when there
      // is one: a profile without a surface is called exactly as before.
      const surface = file ? this.surfaceSelectionByFile.get(file) : undefined;
      const withSurface = surface ? [surface] as const : ([] as const);
      if (file && this.config.selectionContext !== false) {
        const selected = this.selectionByFile.get(file) ?? [];
        if (selected.length > 0) {
          const rendered = this.config.selectionContext?.render?.(
            file,
            selected,
            ...withSurface,
          );
          blocks.push({
            type: "text",
            text:
              rendered ??
              `The user currently has ${selected.length} node(s) selected in the diagram: ` +
                `${selected.slice(0, 20).join(", ")}. When they say "this"/"the selected node(s)", ` +
                "they mean these.",
          });
        } else if (surface) {
          const rendered = this.config.selectionContext?.render?.(file, [], surface);
          blocks.push({ type: "text", text: rendered || surfaceSelectionText(surface) });
        }
      }
      if (file && this.config.turnContextProvider) {
        try {
          const extra = await this.config.turnContextProvider(
            file,
            this.selectionByFile.get(file) ?? [],
            ...withSurface,
          );
          if (Array.isArray(extra)) blocks.push(...extra);
        } catch {
          // Best-effort.
        }
      }
      return blocks;
    });

    this.output = vscode.window.createOutputChannel(
      `${config.displayName} Chat`,
    );
    this.setupMcpProvider();
    this.acpForwardingDisposer = attachAcpEventForwarding(this.acp, {
      postToSession: (sessionId, payload) => this.post(sessionId, payload),
      broadcast: (payload) => this.postToFiles(payload),
      agentStatus: (payload) => this.broadcast(payload),
      onTurnComplete: ({ sessionId, text, thinking, model, parts }) => {
        this.persistAssistantTurn(sessionId, { text, thinking, model, parts });
        this.post(sessionId, { type: "chat.turnEnd", data: { sessionId } });
        // Resolve the just-sent user message's opencode id so its revert
        // affordance appears without rebuilding the timeline.
        void this.postLiveMessageIds(sessionId);
        void this.sayIfDeletedWhileAnswering(sessionId);
      },
      disconnectExpected: () => this.stoppingOnPurpose,
    });
    // A successful connection (from any path) stands down the watchdog.
    this.acp.on("connected", () => this.clearConnectWatchdog());
    // An agent that went away (stopped for another, or ended on its own) is
    // started again by the next connect, not taken as still there.
    this.acp.on("disconnected", () => {
      this.agentGeneration++;
      this.started = false;
      this.startPromise = undefined;
      this.runningAgent = undefined;
    });
    this.agentWatch = config.watchAcpAgent?.((change) => this.agentChoiceChanged(change));
  }

  // --- lifecycle ---------------------------------------------------------

  /** How long after the panel handshake before a stuck connection surfaces as a dialog. */
  private static readonly CONNECT_WATCHDOG_MS = 30_000;

  /**
   * Arm the stuck-connection watchdog. The eager connect on `chat.ready` is
   * silent by design (background errors no longer auto-open the chat drawer),
   * so a connection that never comes up would otherwise be invisible until
   * the user opens the chat. If opencode is still not connected 30 s after
   * the diagram's handshake, surface one VS Code dialog with escape hatches.
   * An agent started on demand arms it when its start begins.
   */
  private armConnectWatchdog(): void {
    if (
      this.connectWarned ||
      this.connectWatchdog ||
      this.acp.isClientConnected()
    ) {
      return;
    }
    this.connectWatchdog = setTimeout(() => {
      this.connectWatchdog = undefined;
      if (this.connectWarned || this.acp.isClientConnected()) {
        return;
      }
      this.connectWarned = true;
      this.output.appendLine(
        "connect watchdog: still disconnected after 30 s — surfacing dialog",
      );
      void vscode.window
        .showWarningMessage(
          `${this.config.displayName} chat could not connect to its agent (${this.acp.agent}) within 30 seconds. ` +
            "The agent may not be installed or on PATH.",
          "Show Log",
          "Run Diagnostics",
        )
        .then((choice) => {
          if (choice === "Show Log") {
            this.showLog();
          } else if (choice === "Run Diagnostics") {
            void this.runDiagnostics();
          }
        });
    }, ChatRuntime.CONNECT_WATCHDOG_MS);
  }

  private clearConnectWatchdog(): void {
    if (this.connectWatchdog) {
      clearTimeout(this.connectWatchdog);
      this.connectWatchdog = undefined;
    }
  }

  private async ensureStarted(cwd: string, takingBack = false): Promise<void> {
    // While its CLI holds the session the agent stays stopped, whoever asks
    // (a panel, the diagnosis command): only the return starts it again.
    if (this.handOver && !takingBack) {
      throw new Error(`${handOverReason(this.handOver.agent)}: return to the chat first`);
    }
    if (this.started) return;
    if (!this.startPromise) {
      const generation = this.agentGeneration;
      // The return starts the agent that was stopped, in its folder: the
      // session handed over is that agent's. A connector set otherwise
      // since is followed once the session is back ({@link takeBack}).
      const again = takingBack ? this.startedWith : undefined;
      const startIn = again?.cwd ?? cwd;
      let resolved: AcpAgentSpec | undefined;
      // Started at a use of the chat: its panels say "Connecting…" until it
      // is up, or why it is not, and the watchdog says one that never comes.
      const onDemand = !takingBack && !this.eagerStart();
      if (onDemand) {
        this.broadcast({ type: "chat.connectionStatus", data: { connected: false, connecting: true } });
        this.armConnectWatchdog();
      }
      const starting: Promise<void> = Promise.resolve()
        .then(() => (again ? again.agent : this.config.acpAgent?.(startIn)))
        .catch((err) => {
          throw new AgentChoiceError(err instanceof Error ? err.message : String(err));
        })
        .then((agent) => {
          resolved = agent;
          return this.acp.start(startIn, agent, { opencodeCodeMode: this.opencodeCodeMode() });
        })
        .then(async () => {
          // Stand up the HTTP tool server before any session is created,
          // so mcpServersProvider can attach it synchronously.
          await this.ensureMcpServer();
          // One that went away meanwhile (every disconnect raises the
          // generation) is not started: the next connect starts it.
          if (generation !== this.agentGeneration) {
            throw new Error(`${this.acp.agent} went away while it started`);
          }
          this.started = true;
          void this.deleteLeftInAgent();
          this.runningAgent = { cwd: startIn, key: agentKey(resolved), name: this.acp.agent };
          this.startedWith = { cwd: startIn, agent: resolved };
          // Started with no editor open (the diagnosis command): given back too.
          this.scheduleRelease();
        })
        .catch((err) => {
          if (this.startPromise === starting) {
            this.startPromise = undefined;
          }
          if (onDemand) {
            this.broadcast(startFailedStatus(err, this.acp.agent));
          }
          throw err;
        });
      this.startPromise = starting;
    }
    await this.startPromise;
  }

  /** Whether the agent starts with a panel's handshake and is kept ({@link ChatRuntimeConfig.agentStart}). */
  private eagerStart(): boolean {
    return this.config.agentStart === "eager";
  }

  /**
   * How long an agent started on demand is kept once the profile's last
   * editor has closed and no turn runs: long enough to go from a diagram
   * closed to the next one opened without a start between, short enough
   * that its processes' memory comes back soon after.
   */
  private static readonly AGENT_RELEASE_GRACE_MS = 30_000;

  /**
   * How many of the profile's editors are open. With none, an agent started
   * on demand is stopped once {@link AGENT_RELEASE_GRACE_MS} have passed with
   * no turn running; the chat's next use starts it again, and its chats are
   * loaded again into it, as after a reload. An editor opened in the grace
   * keeps it.
   */
  setOpenEditors(count: number): void {
    this.openEditors = count;
    if (count > 0) {
      this.cancelRelease();
    } else {
      this.scheduleRelease();
    }
  }

  /** The grace begins again: no editor open, an agent started on demand, perhaps a turn just ended. */
  private scheduleRelease(): void {
    this.cancelRelease();
    if (this.eagerStart() || this.openEditors !== 0 || !this.startPromise) {
      return;
    }
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = undefined;
      void this.release().catch((err) => this.output.appendLine(`agent: could not be stopped: ${String(err)}`));
    }, ChatRuntime.AGENT_RELEASE_GRACE_MS);
  }

  private cancelRelease(): void {
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = undefined;
    }
  }

  /** Stop the agent: no editor is open, and no turn has run for the grace. */
  private async release(): Promise<void> {
    await this.startPromise?.catch(() => undefined);
    // A return from the agent's CLI, or a change of agent, under way: the
    // grace begins again once it has ended.
    const busy = this.returning ?? this.agentSwitch;
    if (busy) {
      await busy.catch(() => undefined);
      this.scheduleRelease();
      return;
    }
    // An editor opened, a turn runs (its end begins the grace again), or the
    // agent is stopped for its CLI: it is kept.
    if (this.openEditors !== 0 || !this.started || this.messagesInFlight.size > 0 || this.handOver) {
      return;
    }
    const name = this.acp.agent;
    this.output.appendLine(
      `agent: no editor open and no turn running for ${ChatRuntime.AGENT_RELEASE_GRACE_MS / 1000} s: ${name} is stopped; the chat's next use starts it again`,
    );
    const ended = this.stopOnPurpose(() => this.acp.stopAndWait());
    this.started = false;
    this.startPromise = undefined;
    this.runningAgent = undefined;
    // The agent started next holds none of its chats: each is loaded again
    // at its next use, and its models come with it.
    this.acp.forgetSessions();
    this.toLoadAgain.clear();
    this.loadFailures.clear();
    if (!(await ended)) {
      this.output.appendLine(`agent: ${name} had not ended after it was stopped`);
    }
  }

  /** How long the agent's setting and files are left to settle before a change is applied. */
  private static readonly AGENT_CHOICE_SETTLE_MS = 300;
  /** How long a change of agent waits for the answers on their way before cancelling them. */
  private static readonly AGENT_SWITCH_GRACE_MS = 60_000;
  /** How long cancelled answers are given to end before the agent is stopped all the same. */
  private static readonly AGENT_CANCEL_GRACE_MS = 5_000;

  /** The connector setting, or a connectors file, changed: applied once the changes settle. */
  private agentChoiceChanged(change: AcpConnectorChange): void {
    this.agentChoiceChanges.add(change);
    if (this.agentChoiceTimer) {
      clearTimeout(this.agentChoiceTimer);
    }
    this.agentChoiceTimer = setTimeout(() => {
      this.agentChoiceTimer = undefined;
      const changes = this.agentChoiceChanges;
      this.agentChoiceChanges = new Set();
      this.agentChoice = this.agentChoice
        .then(() => this.applyAgentChoice(changes))
        .catch((err) => this.output.appendLine(`agent: the change could not be applied: ${String(err)}`));
    }, ChatRuntime.AGENT_CHOICE_SETTLE_MS);
  }

  /**
   * The agent the chat would spawn now, checked: an unknown connector, or one
   * whose command is not on the PATH, is said at once, not at the next
   * message. When it is not the agent running, that one is stopped once the
   * answers on their way end (cancelled after a grace), the new one is
   * started in the directory it was checked for, and every open panel
   * connects to it, with its models; one named wrong leaves the panels
   * saying why. With none running, the panels connect when it can be spawned.
   */
  private async applyAgentChoice(changes: ReadonlySet<AcpConnectorChange>): Promise<void> {
    if (!this.config.acpAgent) {
      return;
    }
    if (this.handOver) {
      // The agent is stopped for its CLI, and the session there is its own:
      // the change is applied once the chat has taken the session back.
      for (const change of changes) this.agentChoiceDeferred.add(change);
      return;
    }
    await this.startPromise?.catch(() => undefined);
    const running = this.runningAgent;
    const cwd = running?.cwd ?? this.panelCwd() ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!cwd) {
      return;
    }
    let next: AcpAgentSpec | undefined;
    let problem: string | undefined;
    try {
      next = await this.config.acpAgent(cwd);
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
    if (this.handOver) {
      // Handed over while the connector was read: the change waits for the
      // return, as one made during the hand-over. From here to the switch's
      // start nothing awaits, and a click waits for the switch.
      for (const change of changes) this.agentChoiceDeferred.add(change);
      return;
    }
    // Said when the person set it, or when a chat is in use; a connectors
    // file saved with no chat about is only logged.
    this.sayAgentProblem(problem, changes.has("setting") || running !== undefined || this.activeUris.size > 0);
    if (running && !problem && agentKey(next) === running.key) {
      return;
    }
    if (!running && problem) {
      // Nothing to stop or start: the panels' status says the problem now
      // set, not one set before it.
      this.broadcast({ type: "chat.connectionStatus", data: { connected: false, reason: problem } });
      return;
    }
    if (!running && !this.eagerStart()) {
      // None runs, and none is started for a setting: the chat's next use
      // starts the agent it names. A problem said before is gone.
      this.broadcast(NOT_STARTED);
      return;
    }
    let release!: () => void;
    this.agentSwitch = new Promise<void>((resolve) => { release = resolve; });
    let failure: ChatPayload | undefined;
    try {
      if (running) {
        await this.stopAgentWhenIdle(running.name, problem ? "none that can be spawned" : effectiveAgent(next).name);
      }
      await this.ensureStarted(cwd).catch((err) => {
        failure = startFailedStatus(err, this.acp.agent);
      });
    } finally {
      this.agentSwitch = undefined;
      release();
    }
    // Every panel told "connecting" hears how the start ended, the ones this
    // runtime does not connect below included.
    if (failure) {
      this.broadcast(failure);
    }
    for (const uri of [...this.activeUris]) {
      if (this.canReach && !this.canReach(uri)) {
        continue;
      }
      await this.connectAndSendModels(uri, this.cwdFor(this.fileFor(uri)));
    }
  }

  /**
   * Stop the running agent once no message is in flight; answers still on
   * their way after the grace are cancelled, and given a moment to end.
   */
  private async stopAgentWhenIdle(from: string, to: string): Promise<void> {
    this.output.appendLine(`agent: ${from} -> ${to}, once no answer is on its way`);
    if (!(await this.idleWithin(ChatRuntime.AGENT_SWITCH_GRACE_MS))) {
      this.output.appendLine(`agent: the answers still on their way after ${ChatRuntime.AGENT_SWITCH_GRACE_MS / 1000} s are cancelled`);
      const sessions = new Set([...this.messagesInFlight.values()].filter((id): id is string => !!id));
      await Promise.all([...sessions].map((id) => this.acp.cancelPrompt(id).catch(() => undefined)));
      await this.idleWithin(ChatRuntime.AGENT_CANCEL_GRACE_MS);
    }
    for (const session of this.acp.getAllSessions()) {
      this.formerAgentOf.set(session.id, from);
    }
    this.stopOnPurpose(() => this.acp.stop());
    // The new agent knows none of the old one's sessions, nor its models.
    this.acp.forgetSessions();
    // Nor those a hand-over meant to load again: each is attached, or
    // found missing, as any chat the client does not know.
    this.toLoadAgain.clear();
    // Nor those deleted here while the old one was not running.
    this.toDeleteInAgent.clear();
    this.loadFailures.clear();
    this.pendingModel = undefined;
    // The panels say the chat is connecting and offer no model until the new
    // agent's arrive: the old agent's would be refused by the new one.
    this.broadcast({ type: "chat.connectionStatus", data: { connected: false, connecting: true } });
    this.broadcast({ type: "chat.providers", data: { providers: [] } });
  }

  /**
   * Stop the agent on purpose: the disconnect `stop` causes (said before
   * `stop` first awaits) is not reported as the agent going away; the caller
   * says what it is instead.
   */
  private stopOnPurpose<T>(stop: () => T): T {
    this.stoppingOnPurpose = true;
    try {
      return stop();
    } finally {
      this.stoppingOnPurpose = false;
    }
  }

  /** Resolves true once no message is in flight, false when `ms` pass first. */
  private idleWithin(ms: number): Promise<boolean> {
    if (this.messagesInFlight.size === 0) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      this.idleWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /** A message arrived: in flight until {@link endMessage}. */
  private beginMessage(): number {
    const token = this.nextMessageToken++;
    this.messagesInFlight.set(token, undefined);
    return token;
  }

  private endMessage(token: number): void {
    this.messagesInFlight.delete(token);
    if (this.messagesInFlight.size === 0) {
      for (const resolve of this.idleWaiters.splice(0)) resolve();
      // The last turn ended: with no editor open, the grace begins now.
      if (this.openEditors === 0) this.scheduleRelease();
    }
  }

  /** Log a problem with the chosen connector, and put it to the person once while it lasts. */
  private sayAgentProblem(problem: string | undefined, worthSaying: boolean): void {
    if (!problem) {
      this.agentProblemShown = undefined;
      return;
    }
    this.output.appendLine(`agent: ${problem}`);
    if (worthSaying && problem !== this.agentProblemShown) {
      this.agentProblemShown = problem;
      void this.warnAgentProblem(problem);
    }
  }

  /** Say why the chosen connector cannot be the chat's agent, with the way to its setting. */
  private async warnAgentProblem(problem: string): Promise<void> {
    const setting = this.config.acpAgentSetting;
    const choice = await vscode.window.showWarningMessage(
      `${this.config.displayName} chat: ${problem}`,
      ...(setting ? ["Open Settings"] : []),
    );
    if (choice === "Open Settings" && setting) {
      void vscode.commands.executeCommand("workbench.action.openSettings", setting);
    }
  }

  /** The directory of the first open panel's file, the one its agent runs in. */
  private panelCwd(): string | undefined {
    const uri = this.activeUris.values().next().value;
    return uri ? this.cwdFor(this.fileFor(uri)) : undefined;
  }

  /**
   * `<ns>.chat.opencodeCodeMode`, else `dialogram.chat.opencodeCodeMode`
   * (default off): leave opencode 2's Code Mode on, its MCP tools behind its
   * `execute` tool. A platform chat setting, read when the chat starts its
   * agent.
   */
  private opencodeCodeMode(): boolean {
    return platformChatSetting(this.config.settingsSection, "opencodeCodeMode");
  }

  private mcpEnabled(): boolean {
    return vscode.workspace
      .getConfiguration(this.config.settingsSection)
      .get<boolean>("enableMcpTools", true);
  }

  /**
   * Start the in-process HTTP MCP server (once) when tools are supplied and
   * enabled, so mcpServersProvider can hand each session its URL
   * synchronously. Failure is non-fatal: the tools are simply not attached
   * and the chat still works.
   */
  private async ensureMcpServer(): Promise<void> {
    const tools = this.config.tools ?? [];
    if (tools.length === 0 || !this.mcpEnabled() || this.mcpHttp) return;
    try {
      const { McpHttpServer } = await import("./mcp-http-server.js");
      const server = new McpHttpServer(this.config.key, tools);
      await server.start();
      this.mcpHttp = server;
    } catch (err) {
      this.output.appendLine(`MCP HTTP server failed to start: ${String(err)}`);
    }
  }

  /**
   * The per-user rollback lever for the GLSP-MCP parallel-run path
   * (`useGlspMcp`, default on). Turning it off makes the chat fall back to
   * the read-only registry MCP server only.
   *
   * A platform chat setting like `autoLayoutAfterEdits`: read under the
   * product's `settingsSection` (`<ns>.chat`) when the person set it there,
   * else under `dialogram.chat`, where the Dialogram extension declares it.
   */
  private useGlspMcp(): boolean {
    return platformChatSetting(this.config.settingsSection, "useGlspMcp");
  }

  /**
   * Whether the in-host diagram (GLSP-MCP) server is actually advertised to
   * the agent: the profile opted in, a loopback URL exists, and the per-user
   * rollback lever is on. The single source of truth for both the MCP
   * descriptor and the context usage hint.
   */
  private glspAdvertised(): boolean {
    return Boolean(
      this.config.glspMcpEnabled &&
      this.config.mcpServerUrl &&
      this.useGlspMcp(),
    );
  }

  /**
   * The concise, product-neutral usage hint that teaches agents the diagram
   * MCP tools' id / sessionId semantics. Folded into the session context only
   * when {@link glspAdvertised} — see the constructor wiring. Kept short and
   * free of product vocabulary (neutrality gate 1).
   */
  private glspToolHint(workflowFile?: string): string {
    const name = `${this.config.key}-glsp`;
    // The session to act on is the one of this chat's file: session-info lists
    // each session with the file its diagram shows, and several may be open.
    const which = workflowFile
      ? `get the sessionId of "${workflowFile}" from the session-info tool, whose lines name ` +
        "each session's file (several diagrams may be open; act on that file's unless asked " +
        "otherwise; several sessions of one file are views of it, a split editor or a workflow " +
        "opened inside it, so ask which view is meant when it matters). "
      : "get the sessionId from the session-info tool. ";
    return (
      `Diagram MCP tools (${name}): ${which}` +
      "To add and wire a node you do NOT need to dump the model: create-nodes returns a " +
      "confirmation listing the new node's port names, then create-edges accepts " +
      'args.source / args.target as "nodeName.portName" (resolved server-side) — so the ' +
      "usual flow is create-nodes -> read the listed ports -> create-edges with " +
      "nodeName.portName, with no query-elements/diagram-model round-trips. Raw element-id " +
      "addressing still works: element IDs must come from query-elements or diagram-model — " +
      "IDs embedded in diagram-svg / diagram-png output carry a '<clientId>_' prefix and are " +
      "NOT valid tool arguments. For ALL graph changes (adding nodes, connections, deletions) " +
      "use create-nodes / create-edges / modify-* / delete-elements, and whatever further " +
      "diagram tools are listed — do NOT edit the source " +
      "file directly for changes these tools can express: tool edits go through the " +
      "editor's undo stack, direct file edits do not. " +
      "To see the diagram as the editor draws it (a layout, what an edit looks like), call " +
      "diagram-png: it returns a picture of what is in view. " +
      "Diagram edits are undoable by the user via the editor's undo — do not attempt " +
      "tool-based undo / redo and do not hand-revert files after your own diagram edits " +
      "unless asked."
    );
  }

  private setupMcpProvider(): void {
    // Fold the diagram-tool usage hint into the session context, but only
    // while the GLSP-MCP server is genuinely advertised to the agent.
    this.acp.setGlspToolHintProvider(workflowFile =>
      this.glspAdvertised() ? this.glspToolHint(workflowFile) : undefined,
    );
    this.acp.setMcpServersProvider((file?: string) => {
      if (!file) return [];
      const servers: any[] = [];
      // GLSP-MCP: advertise the in-host diagram server's loopback URL to
      // opencode, gated by the profile opt-in and the per-user rollback
      // setting. `headers` is an ARRAY here (ACP's http descriptor shape) and
      // carries each server's key.
      if (this.glspAdvertised()) {
        servers.push({
          type: "http",
          name: `${this.config.key}-glsp`,
          url: this.config.mcpServerUrl,
          headers: acpHeaders(this.config.mcpServerHeaders),
        } as any);
      }
      if (this.mcpEnabled() && this.mcpHttp) {
        servers.push({
          type: "http",
          name: this.config.key,
          url: this.mcpHttp.urlFor(file),
          headers: acpHeaders(this.mcpHttp.headersFor(file)),
        } as any);
      }
      return servers;
    });
  }

  // --- ACP -> webview ----------------------------------------------------

  private post(sessionId: string, payload: ChatPayload): void {
    if (payload.type === "chat.sessionUpdate" && this.toLoadAgain.has(sessionId)) return;
    const uri = this.sessionUri.get(sessionId);
    if (uri) this.postToWebview(uri, payload);
  }

  /** The files the chat is open for, or has a session of. */
  private chatUris(): Set<string> {
    return new Set([...this.activeUris, ...this.sessionUri.values()]);
  }

  /**
   * To every panel of every file: what is true of the agent whoever asked
   * (its status, its hand-over to a CLI, its models withdrawn). A file can
   * be open in two editors, and the panel of the one that had not spoken
   * last kept "Not started" while the agent ran.
   */
  private broadcast(payload: ChatPayload): void {
    for (const uri of this.chatUris()) this.postToEveryPanel(uri, payload);
  }

  /**
   * To one panel of every file, the one its replies go to: what the agent
   * raises for whoever works with it (a permission asked, an error, a mode
   * changed). In every panel of a file a permission would be asked twice,
   * and answered once.
   */
  private postToFiles(payload: ChatPayload): void {
    for (const uri of this.chatUris()) this.postToWebview(uri, payload);
  }

  // --- the session in the agent's own CLI --------------------------------

  /** The connection status during a hand-over: where the session is, not a fault. */
  private handOverStatus(handOver: HandOver): ChatPayload {
    return {
      type: "chat.connectionStatus",
      data: { connected: false, reason: handOverReason(handOver.agent), agent: handOver.agent },
    };
  }

  private handOverPayload(handOver: HandOver): ChatPayload {
    return {
      type: "chat.handedOver",
      data: {
        sessionId: handOver.sessionId,
        agent: handOver.agent,
        terminalOpen: handOver.terminalOpen,
      },
    };
  }

  /**
   * Hand the chat's session over to the agent's own CLI: the chat's agent is
   * stopped, then a terminal opens the session. {@link returnToChat} takes it
   * back. Without a `resume` command nothing is handed over: the id is
   * copied, and the chat stays as it is.
   */
  private async handOverToCli(uri: string, cwd: string, session: NativeSession): Promise<void> {
    if (this.handOver) {
      // Handed over already: its terminal is shown again, if it is still there.
      this.handOver.terminal?.show();
      this.broadcast(this.handOverPayload(this.handOver));
      return;
    }
    if (!resumeCommandFor(session.resume, session.sessionId)) {
      await openSessionNatively(session);
      return;
    }
    const refused = (content: string) =>
      this.postToWebview(uri, { type: "chat.message", data: { role: "system", content, timestamp: Date.now() } });
    // A chat with the agent the connector named before: the CLI of the one
    // running cannot open it, and that one is not stopped for it.
    const former = this.formerAgentOf.get(session.sessionId) ?? this.sessions.getSession(session.sessionId)?.agent;
    if (former && former !== this.acp.agent) {
      refused(`Not opened: this chat was with ${former}, and ${this.acp.agent}'s CLI cannot open it.`);
      return;
    }
    if (this.messagesInFlight.size > 0) {
      // A click by mistake must not cut a turn short, in this chat or in
      // another of the window: they share the agent the hand-over stops. The
      // panel refuses its own turn itself; this holds for every turn.
      refused(
        `Not opened: a turn is running. Opening a session in ${session.agent}'s CLI stops the agent ` +
          "the chats of this window share, so it waits until the turn has ended or been stopped.",
      );
      return;
    }
    // A chat with no turn yet is no session the CLI can open: Codex and
    // Claude Code write one at the first message.
    if (!this.hasAgentTurn(session.sessionId)) {
      void vscode.window.showInformationMessage(
        `This chat has no turn yet: ${session.agent}'s CLI has nothing to open.`,
      );
      return;
    }
    const handOver: HandOver = {
      sessionId: session.sessionId,
      agent: session.agent,
      cwd: this.startedWith?.cwd ?? cwd,
      terminalOpen: true,
    };
    // Said before the agent is stopped: the panels then read the disconnect
    // that follows as the hand-over's, not as a fault.
    this.handOver = handOver;
    this.broadcast(this.handOverPayload(handOver));
    for (const known of this.acp.getAllSessions()) this.toLoadAgain.add(known.id);
    this.toLoadAgain.add(handOver.sessionId);
    // A start still under way ends first: stopped before it has connected,
    // it would leave an agent running behind the hand-over.
    await this.startPromise?.catch(() => undefined);
    // Codex gives a session up when its process has ended, not before.
    const ended = await this.stopOnPurpose(() => this.acp.stopAndWait());
    this.broadcast(this.handOverStatus(handOver));
    this.started = false;
    this.startPromise = undefined;
    // A session made while the stop waited (a chat created meanwhile) is the
    // stopped agent's too: it is loaded again as well.
    for (const known of this.acp.getAllSessions()) this.toLoadAgain.add(known.id);
    if (!ended) {
      // Still there, it may still hold the session: no CLI is opened onto
      // it. The panels offer the return.
      handOver.terminalOpen = false;
      this.broadcast(this.handOverPayload(handOver));
      throw new Error(
        `${session.agent} did not stop, so the session was not opened in its CLI. Return to the chat.`,
      );
    }
    this.handOverTerminalListener = vscode.window.onDidCloseTerminal((closed) => {
      if (handOver.terminal && closed === handOver.terminal) {
        handOver.terminal = undefined;
        handOver.terminalOpen = false;
        if (this.handOver === handOver) this.broadcast(this.handOverPayload(handOver));
      }
    });
    try {
      handOver.terminal = await openSessionTerminal(session);
    } finally {
      // No terminal after all: the panels offer the return, not a terminal.
      if (!handOver.terminal) {
        handOver.terminalOpen = false;
        this.broadcast(this.handOverPayload(handOver));
      }
    }
  }

  /**
   * Take the session back from the agent's CLI. The terminal the hand-over
   * opened is closed first (one client holds the session), then the chat's
   * agent is started again and the session loaded into it.
   */
  private returnToChat(): Promise<void> {
    // One return at a time: a second one would load the session twice, and
    // its failure would stop the agent the first one started.
    if (!this.returning) {
      this.returning = this.takeBack().finally(() => {
        this.returning = undefined;
      });
    }
    return this.returning;
  }

  private async takeBack(): Promise<void> {
    const handOver = this.handOver;
    if (!handOver) return;
    // Forgotten before it is closed: its closing is the return's, not news.
    const terminal = handOver.terminal;
    handOver.terminal = undefined;
    handOver.terminalOpen = false;
    terminal?.dispose();
    const { sessionId } = handOver;
    try {
      await this.ensureStarted(handOver.cwd, true);
      await this.loadHandedOver(handOver);
      await this.loadedAgain(sessionId);
    } catch (err) {
      // Not back: the agent is stopped again and the session stays handed
      // over, so the person can try once more.
      await this.stopOnPurpose(() => this.acp.stopAndWait());
      this.broadcast(this.handOverStatus(handOver));
      this.started = false;
      this.startPromise = undefined;
      this.broadcast(this.handOverPayload(handOver));
      throw new Error(
        `Could not return to the chat: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    this.handOver = undefined;
    this.handOverTerminalListener?.dispose();
    this.handOverTerminalListener = undefined;
    this.broadcast({
      type: "chat.returnedToChat",
      data: { sessionId, agent: handOver.agent },
    });
    // A connector set otherwise meanwhile is followed now, as at any time.
    const deferred = this.agentChoiceDeferred;
    this.agentChoiceDeferred = new Set();
    for (const change of deferred) this.agentChoiceChanged(change);
  }

  /** Load the session into the agent just started, asking again for a
   *  moment: the CLI that was closed may not have let go of it yet. */
  private async loadHandedOver(handOver: HandOver): Promise<void> {
    const kept = this.sessions.getSession(handOver.sessionId);
    const began = Date.now();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.acp.loadSession(handOver.sessionId, handOver.cwd, kept?.workflowFile, kept?.mode);
        return;
      } catch (err) {
        if (attempt >= RETURN_ATTEMPTS || Date.now() - began > RETURN_RETRY_WINDOW_MS) throw err;
        await new Promise((resolve) => setTimeout(resolve, RETURN_RETRY_MS));
      }
    }
  }

  /** A session of {@link toLoadAgain} is loaded: once what the agent replayed
   *  has left the forwarding's buffer, its updates are shown again. */
  private async loadedAgain(sessionId: string): Promise<void> {
    if (!this.toLoadAgain.has(sessionId)) return;
    await new Promise((resolve) => setTimeout(resolve, REPLAY_SETTLE_MS));
    this.toLoadAgain.delete(sessionId);
  }

  /**
   * Whether the agent has had a turn in the session: a prompt went to it in
   * this window, or its transcript holds an answer. A row of the person's
   * alone is not one: a command the chat carried out itself leaves such a row.
   * A session the store does not know is taken to have one.
   */
  private hasAgentTurn(sessionId: string): boolean {
    if (this.prompted.has(sessionId)) return true;
    const kept = this.sessions.getSession(sessionId);
    return !kept || kept.messages.some((message) => message.role === "assistant");
  }

  /**
   * Make sure the agent holds a session before it is used: one of
   * {@link toLoadAgain} is loaded first, once for all who ask. False when
   * the agent could not load it.
   */
  private loadHeld(sessionId: string): Promise<boolean> {
    if (!this.toLoadAgain.has(sessionId)) return Promise.resolve(true);
    let loading = this.loadingAgain.get(sessionId);
    if (!loading) {
      loading = (async () => {
        if (!(await this.sessions.loadSession(sessionId))) {
          this.loadFailures.set(sessionId, (this.loadFailures.get(sessionId) ?? 0) + 1);
          return false;
        }
        this.loadFailures.delete(sessionId);
        await this.loadedAgain(sessionId);
        return true;
      })().finally(() => this.loadingAgain.delete(sessionId));
      this.loadingAgain.set(sessionId, loading);
    }
    return loading;
  }

  /**
   * A message for a chat the agent knew before it was stopped and cannot
   * load again: it is not sent, and goes back to the composer. A chat with no
   * message at all was never written by the agent, so nothing is lost with
   * it: it is dropped, and the message makes a new chat when sent again. Any
   * other chat stays as it is.
   */
  private async refuseNotHeld(uri: string, file: string, sessionId: string): Promise<void> {
    const kept = this.sessions.getSession(sessionId);
    const blank = kept !== undefined && kept.messages.length === 0;
    // Once may be the CLI not having let go yet; again, the agent cannot.
    const tries = this.loadFailures.get(sessionId) ?? 0;
    this.postToWebview(uri, {
      type: "chat.messageNotSent",
      data: {
        sessionId,
        reason: blank
          ? "the agent did not keep this chat"
          : tries > 1
            ? `the agent could not load this chat again (${tries} tries); start a new chat`
            : "the agent could not load this chat again; send once more, or start a new chat",
      },
    });
    this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
    if (!blank) return;
    this.deletedHere.add(sessionId);
    if (!(await this.sessions.deleteSession(sessionId, file))) {
      this.deletedHere.delete(sessionId);
      return;
    }
    this.toLoadAgain.delete(sessionId);
    this.loadFailures.delete(sessionId);
    this.sessionUri.delete(sessionId);
    this.postToWebview(uri, { type: "chat.sessionDeleted", data: { sessionId, reason: NOT_KEPT } });
    await this.sendSessions(uri, file);
  }

  /** Answer a panel that asks, during a hand-over, for what needs the agent. */
  private refuseWhileHandedOver(uri: string, type: string, data: any, reply?: ChatReply): void {
    const handOver = this.handOver!;
    if (type === "chat.sendMessage") {
      // As a message that could not be sent: the panel puts it back in its
      // composer, and its turn is over.
      const sessionId = typeof data?.sessionId === "string" ? data.sessionId : undefined;
      this.postToWebview(uri, {
        type: "chat.messageNotSent",
        data: { sessionId, reason: handOverReason(handOver.agent) },
      });
      this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
    }
    if (type === "chat.createSession") {
      // The session is not made: the panel stops waiting for it.
      this.postToWebview(uri, {
        type: "chat.sessionCreateAborted",
        data: { requestId: data?.requestId },
      });
    }
    this.answer(uri, reply)(this.handOverPayload(handOver));
  }

  // --- webview -> host ---------------------------------------------------

  /**
   * Entry point: the consumer forwards chat payloads here with the URI.
   * `reply` reaches the panel that sent the message, where the transport
   * can tell (a message that only asks for what its panel is to show): the
   * answer goes through it. Without it the answer goes where the file's
   * replies go.
   */
  async handleMessage(uri: string, payload: ChatPayload, reply?: ChatReply): Promise<void> {
    this.activeUris.add(uri);
    try {
      await this.route(uri, payload, reply);
    } catch (err) {
      this.output.appendLine(`chat error: ${String(err)}`);
      this.answer(uri, reply)({
        type: "chat.error",
        data: { message: String(err) },
      });
    }
  }

  /** Where the answer to a message goes: to the panel that asked when it is
   *  known, to the one the file's replies go to otherwise. */
  private answer(uri: string, reply?: ChatReply): ChatReply {
    return reply ?? ((payload) => this.postToWebview(uri, payload));
  }

  /** Push the current diagram selection for a file (also settable via the
   *  `chat.selection` webview message). */
  setSelection(uri: string, selectedNodeIds: string[]): void {
    this.selectionByFile.set(this.fileFor(uri), selectedNodeIds.map(String));
  }

  /**
   * Delete a chat's copy in an agent that was not running when the chat was
   * deleted here. The agent is started for it, as a use of the chat starts
   * it, and nobody waits. The copy goes when the agent is up
   * ({@link deleteLeftInAgent}): at this start, or at the next when this
   * one fails or is cut short (a hand-over to the CLI, no editor left).
   */
  private deleteInAgentOnceStarted(sessionId: string, cwd: string): void {
    this.toDeleteInAgent.add(sessionId);
    void this.ensureStarted(cwd).catch((err) =>
      this.output.appendLine(
        `agent: the deleted chat ${sessionId} stays in it until it is started: ${String(err)}`,
      ),
    );
  }

  /** The agent is up: the chats deleted while it was not go from it too. */
  private async deleteLeftInAgent(): Promise<void> {
    const generation = this.agentGeneration;
    while (this.toDeleteInAgent.size > 0) {
      const [sessionId] = this.toDeleteInAgent;
      try {
        await this.acp.deleteSession(sessionId);
      } catch (err) {
        // Gone again before it got there: at its next start.
        if (generation !== this.agentGeneration || !this.acp.isClientConnected()) return;
        this.output.appendLine(`agent: the deleted chat ${sessionId} stays in it: ${String(err)}`);
      }
      this.toDeleteInAgent.delete(sessionId);
    }
  }

  /** Start opencode (once per runtime) and report the outcome to the
   *  requesting panel. Errors surface instead of a silent "Disconnected".
   *  The other panels of the file hear that it is up from the agent's own
   *  "connected", and why it is not from here: with two editors, both
   *  waiting on one start, the reason went to one of them twice. */
  private async connectAndReport(uri: string, cwd: string, reply?: ChatReply): Promise<boolean> {
    const post = this.answer(uri, reply);
    // Already connected: the immediate `chat.ready` status and the ACP
    // 'connected' event already inform the panel — re-posting here would
    // double the handshake and loop the panel's status-triggered refetch.
    if (this.acp.isClientConnected()) {
      return true;
    }
    try {
      await this.ensureStarted(cwd);
      this.clearConnectWatchdog();
      post({
        type: "chat.connectionStatus",
        data: { connected: true, agent: this.acp.agent, images: this.acp.takesImages() },
      });
      return true;
    } catch (err) {
      // A connector that could not be resolved spawned nothing: the agent
      // named would be the one before it.
      const choice = err instanceof AgentChoiceError;
      const reason = startFailedReason(err);
      const message = choice ? `Could not start the chat agent: ${reason}` : `Could not start the chat agent (${this.acp.agent}): ${reason}`;
      this.output.appendLine(message);
      if (reply) reply(startFailedStatus(err, this.acp.agent));
      else this.postToEveryPanel(uri, startFailedStatus(err, this.acp.agent));
      // The status's own row says the reason: the error ends what waited on
      // the connection (a session asked for) without saying it twice.
      post({ type: "chat.error", data: { message, inStatus: true } });
      return false;
    }
  }

  /** Connect, warm the model catalog (needs a probe session), then send the list. */
  private async connectAndSendModels(uri: string, cwd: string, reply?: ChatReply): Promise<void> {
    if (!(await this.connectAndReport(uri, cwd, reply))) return;
    await this.acp.warmUpModelCatalog().catch(() => undefined);
    await this.sendModels(uri, reply);
  }

  /** A diagram surface's selection for the file, or none (`readSurfaceSelection`). */
  private setSurfaceSelection(file: string, raw: unknown): void {
    const selection = readSurfaceSelection(raw);
    if (selection) {
      this.surfaceSelectionByFile.set(file, selection);
    } else {
      this.surfaceSelectionByFile.delete(file);
    }
  }

  private setViewTrail(file: string, raw: unknown): void {
    const trail = Array.isArray(raw)
      ? raw.filter((c: any) => c && typeof c.workflowName === "string")
      : [];
    if (trail.length > 1) {
      this.viewTrailByFile.set(file, trail as ViewCrumb[]);
    } else {
      this.viewTrailByFile.delete(file);
    }
  }

  private fileFor(uri: string): string {
    return vscode.Uri.parse(uri).fsPath;
  }

  private cwdFor(file: string): string {
    return (
      vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.fsPath ??
      path.dirname(file)
    );
  }

  private async route(uri: string, payload: ChatPayload, reply?: ChatReply): Promise<void> {
    const { type, data } = payload;
    const file = this.fileFor(uri);
    const cwd = this.cwdFor(file);
    // A session this window has not read yet (a panel that kept it across a
    // restart of the extension host): the file's sessions are read first, so
    // it is sent to, opened or deleted as kept.
    const named = typeof data?.sessionId === "string" ? data.sessionId : undefined;
    if (named && !this.sessions.getSession(named) && !(await this.sessions.isGone(named))) {
      await this.sessions.refresh(file).catch((error) => this.reportStoreError(error, "read"));
      // Still not there: deleted, if it left the mark (then it is gone).
      if (!this.sessions.getSession(named)) await this.sessions.isGone(named, file);
    }

    // The session is open in the agent's CLI and the chat's agent stopped:
    // what needs that agent waits for the return, and the panel is told so.
    if (this.handOver && NEEDS_THE_AGENT.has(type)) {
      this.refuseWhileHandedOver(uri, type, data, reply);
      return;
    }

    switch (type) {
      case "chat.ready": {
        if (this.handOver) {
          // No agent to connect to: the panel is told where the session is,
          // and first, so that it reads the status as the hand-over's.
          this.postToWebview(uri, this.handOverPayload(this.handOver));
          this.postToWebview(uri, {
            type: "chat.connectionStatus",
            data: {
              connected: false,
              reason: handOverReason(this.handOver.agent),
              agent: this.handOver.agent,
            },
          });
          await this.sendSessions(uri, file);
          return;
        }
        if (!this.eagerStart() && !this.startPromise && !this.acp.isClientConnected()) {
          // An editor opened: its panel says the agent is not started, and
          // nothing is spawned until the chat is used.
          this.postToWebview(uri, NOT_STARTED);
          await this.sendSessions(uri, file);
          return;
        }
        // Post the current status immediately: the integrated panel's 5 s
        // handshake must not wait out an opencode spawn. A start on demand
        // under way (another panel's first use) reads as the others hear it.
        const connected = this.acp.isClientConnected();
        this.postToWebview(uri, !connected && this.startPromise && !this.eagerStart()
          ? { type: "chat.connectionStatus", data: { connected: false, connecting: true } }
          : {
            type: "chat.connectionStatus",
            data: {
              connected,
              agent: this.acp.agent,
              images: this.acp.takesImages(),
            },
          });
        this.armConnectWatchdog();
        await this.sendSessions(uri, file);
        // Eagerly connect on panel open so the panel shows Connected
        // without needing a first message.
        await this.connectAndSendModels(uri, cwd);
        return;
      }
      case "chat.log":
        this.output.appendLine(`webview: ${String(data?.message ?? "")}`);
        return;
      case "chat.getSessions": {
        // The panel names the session it shows when it comes back to its
        // window: another window may have gone on with it, or deleted it.
        const shown = typeof data?.shown === "string" ? data.shown : undefined;
        await this.sendSessions(uri, file, reply);
        if (!shown) return;
        // Deleted, not merely unread (a list that failed, a file that cannot
        // be read): only then is the panel told so.
        if (await this.sessions.isGone(shown)) {
          this.postToWebview(uri, {
            type: "chat.sessionDeleted",
            data: { sessionId: shown, reason: this.deletedReason(shown) },
          });
          return;
        }
        // What the panel shows: the stored messages it names (by key), and
        // those this window made (it showed them as they came). The others
        // are another window's. A reply it leaves (a turn started since) is
        // sent again next time; one it has already, it leaves.
        const keys: unknown[] = Array.isArray(data?.keys) ? data.keys : [];
        const shownKeys = new Set(keys.filter((k): k is string => typeof k === "string"));
        const live = this.liveShown.get(uri);
        const liveKeys = live?.sessionId === shown ? live.keys : new Set<string>();
        const isShown = (m: MessageData) => !m.key || shownKeys.has(m.key) || liveKeys.has(m.key);
        const all = this.sessions.getSessionMessages(shown);
        const lastShown = all.reduce((last, m, i) => (isShown(m) ? i : last), -1);
        const added = all.filter((m) => !isShown(m));
        if (added.length === 0) return;
        // Rows it shows that this host never sent nor made (shown as they
        // came, before a restart of the host): it cannot tell which stored
        // ones they are, so the transcript is sent again, once.
        const unkeyed = typeof data?.unkeyed === "number" ? data.unkeyed : 0;
        const unknownRows = unkeyed > 0 && liveKeys.size === 0;
        if (unknownRows || all.indexOf(added[0]) < lastShown) {
          // Some come before what it shows (both windows went on at once):
          // the transcript again, in order. The panel leaves it if a turn has
          // started since it asked.
          await this.postHistory(uri, shown, { catchUp: true });
          return;
        }
        // All after what it shows: only those, added after it.
        const { messages, reverted } = await this.historyOf(shown);
        const addedKeys = new Set(added.map((m) => m.key));
        this.postToWebview(uri, {
          type: "chat.sessionAppend",
          data: { sessionId: shown, messages: messages.filter((m) => m.key && addedKeys.has(m.key)), reverted },
        });
        return;
      }
      case "chat.getProviders":
        // Do NOT re-report connectionStatus here: the panel re-requests
        // providers whenever it sees a connected status, so echoing one
        // per request would ping-pong forever (status → getProviders →
        // status → …) and flood the channel. Only `chat.ready` reports.
        if (this.acp.isClientConnected()) {
          await this.sendModels(uri, reply);
        } else if (!this.eagerStart() && !this.startPromise && data?.start !== true) {
          // Not started: the models come with the agent, at the chat's first
          // use. Opening the model list is one (`start`): the agent is what
          // knows its models.
          this.answer(uri, reply)({ type: "chat.providers", data: { providers: [] } });
        } else {
          await this.connectAndSendModels(uri, cwd, reply);
        }
        return;
      case "chat.getCommands": {
        const mode: "plan" | "build" = data?.mode === "plan" ? "plan" : "build";
        this.postToWebview(uri, {
          type: "chat.commands",
          data: { mode, commands: this.registry.listForMode(mode) },
        });
        return;
      }
      case "chat.createSession": {
        // The panel's request, named in what is said back, so it can tell its
        // own session from one it no longer waits for.
        const requestId = typeof data?.requestId === "string" ? data.requestId : undefined;
        let made: SessionData | undefined;
        let told = false;
        try {
          await this.ensureStarted(cwd);
          // Collect the name via a native input box (webview prompt() is
          // blocked). Cancelling drops the panel's spinner.
          let name: string | undefined = data?.name;
          if (!name && data?.ask === false) {
            // Made for a message sent with no chat open: no question asked; the
            // default name, which must not be one another window has taken.
            await this.sessions.refresh(file).catch(() => undefined);
            name = this.sessions.nextDefaultSessionName(file);
          }
          if (!name) {
            // The default offered must not be a name another window has taken.
            await this.sessions.refresh(file).catch(() => undefined);
            name = await vscode.window.showInputBox({
              title: "New Chat Session",
              prompt: "Name for the new chat session",
              // Single source of truth: the same helper the session
              // manager uses, so the pre-filled name can never collide
              // with an existing "Session N".
              value: this.sessions.nextDefaultSessionName(file),
              ignoreFocusOut: true,
              validateInput: (candidate) =>
                this.sessions.sessionNameExists(file, candidate.trim())
                  ? `A session named "${candidate.trim()}" already exists`
                  : undefined,
            });
            if (!name) {
              this.postToWebview(uri, { type: "chat.sessionCreateAborted", data: { requestId } });
              return;
            }
          }
          const session = await this.sessions.createSession(
            file,
            name,
            data?.mode ?? this.pendingMode ?? "build",
          );
          made = session;
          this.sessionUri.set(session.id, uri);
          this.sessions.setCurrentSession(session.id);
          await this.applyPending(session.id);
          this.postToWebview(uri, {
            type: "chat.sessionCreated",
            data: { session, requestId, model: this.acp.getSessionModel(session.id) },
          });
          told = true;
          await this.sendSessions(uri, file);
        } catch (error) {
          // Not made: the panel stops waiting for it. Made, and something
          // after failed: it is the panel's all the same. The error follows.
          if (!made) {
            this.postToWebview(uri, { type: "chat.sessionCreateAborted", data: { requestId } });
          } else if (!told) {
            this.postToWebview(uri, {
              type: "chat.sessionCreated",
              data: { session: made, requestId, model: this.acp.getSessionModel(made.id) },
            });
          }
          throw error;
        }
        return;
      }
      case "chat.loadSession": {
        if (!data?.sessionId) return;
        await this.ensureStarted(cwd);
        // One the stopped agent knew is loaded into the agent started since.
        await this.loadHeld(data.sessionId);
        const loaded = await this.sessions.loadSession(data.sessionId);
        if (!loaded && (await this.sessions.isGone(data.sessionId))) {
          // Deleted in another window since this one listed it.
          this.postToWebview(uri, {
            type: "chat.sessionDeleted",
            data: { sessionId: data.sessionId, reason: this.deletedReason(data.sessionId) },
          });
          await this.sendSessions(uri, file);
          return;
        }
        if (!loaded) {
          this.postToWebview(uri, {
            type: "chat.error",
            data: {
              message: `Could not restore session ${data.sessionId}. It may have expired — start a new chat.`,
            },
          });
          return;
        }
        this.sessionUri.set(data.sessionId, uri);
        this.sessions.setCurrentSession(data.sessionId);
        await this.postHistory(uri, data.sessionId, {
          mode: this.acp.getSessionMode(data.sessionId),
          model: this.acp.getSessionModel(data.sessionId) ?? loaded.provider,
        });
        return;
      }
      case "chat.revert": {
        if (!data?.sessionId || !data?.messageId) return;
        await this.acp.revertToMessage(data.sessionId, data.messageId);
        await this.postHistory(uri, data.sessionId);
        return;
      }
      case "chat.unrevert": {
        if (!data?.sessionId) return;
        await this.acp.unrevert(data.sessionId);
        await this.postHistory(uri, data.sessionId);
        return;
      }
      case "chat.deleteSession": {
        if (!data?.sessionId) return;
        const target = this.sessions.getSession(data.sessionId);
        const label = target?.name ?? data.sessionId;
        const choice = await vscode.window.showWarningMessage(
          `Delete chat session "${label}"? This cannot be undone.`,
          { modal: true },
          "Delete",
        );
        if (choice !== "Delete") return;
        // The agent's copy goes with it. An agent that is not running is
        // started for that, and the delete does not wait for it: a start
        // that never settled left the chat listed after "Delete", unsaid.
        const inAgentLater = !this.acp.isClientConnected();
        // Pick the next session to fall back to (most-recent sibling), from
        // the list as it is now: the question may have waited a long time.
        await this.sessions.refresh(file).catch((error) => this.reportStoreError(error, "read"));
        const siblings = this.sessions
          .getSessionsForWorkflow(file)
          .filter((s) => s.id !== data.sessionId);
        const nextSessionId = siblings[0]?.id;
        this.deletedHere.add(data.sessionId);
        if (!(await this.sessions.deleteSession(data.sessionId, file, !inAgentLater))) {
          this.deletedHere.delete(data.sessionId);
          // Its file could not be removed: it stays, and the panel says so.
          this.postToWebview(uri, {
            type: "chat.error",
            data: { message: `Could not delete chat session "${label}": its file could not be removed (see the ${this.config.displayName} Chat output).` },
          });
          await this.sendSessions(uri, file);
          return;
        }
        this.sessionUri.delete(data.sessionId);
        this.toLoadAgain.delete(data.sessionId);
        if (inAgentLater) this.deleteInAgentOnceStarted(data.sessionId, cwd);
        if (nextSessionId) this.sessions.setCurrentSession(nextSessionId);
        this.postToWebview(uri, {
          type: "chat.sessionDeleted",
          data: { sessionId: data.sessionId, nextSessionId },
        });
        await this.sendSessions(uri, file);
        return;
      }
      case "chat.renameSession": {
        if (!data?.sessionId) return;
        let name: string | undefined = data.name;
        if (!name) {
          const current = this.sessions.getSession(data.sessionId);
          name = await vscode.window.showInputBox({
            title: "Rename Chat Session",
            prompt: "New name for the chat session",
            value: current?.name ?? "",
            ignoreFocusOut: true,
          });
          if (!name) return;
        }
        await this.sessions.renameSession(data.sessionId, name);
        if (await this.saidDeleted(uri, file, data.sessionId)) return;
        this.postToWebview(uri, {
          type: "chat.sessionRenamed",
          data: { sessionId: data.sessionId, name },
        });
        await this.sendSessions(uri, file);
        return;
      }
      case "chat.selection":
        // The panel pushes the current diagram selection; used as context.
        this.selectionByFile.set(
          file,
          Array.isArray(data?.selectedNodeIds)
            ? data.selectedNodeIds.map(String)
            : [],
        );
        this.setSurfaceSelection(file, data?.surfaceSelection);
        this.setViewTrail(file, data?.viewTrail);
        return;
      case "chat.sendMessage": {
        // A change of agent under way first: the message goes to the new one.
        while (this.agentSwitch) {
          await this.agentSwitch;
        }
        // In flight from here to its answer: a change of agent waits for it.
        const token = this.beginMessage();
        try {
          if (Array.isArray(data?.selectedNodeIds)) {
            this.selectionByFile.set(file, data.selectedNodeIds.map(String));
            this.setSurfaceSelection(file, data?.surfaceSelection);
          }
          this.setViewTrail(file, data?.viewTrail);
          await this.ensureStarted(cwd);
          // A panel with no chat open says so (null): its message makes a chat,
          // never goes into one it does not show. Fall back to the current
          // session only for a caller that names none.
          let sessionId: string | undefined =
            data.sessionId === null
              ? undefined
              : data.sessionId || this.sessions.getCurrentSessionId() || undefined;
          if (!sessionId) {
            const session = await this.sessions.createSession(
              file,
              undefined,
              data.mode ?? this.pendingMode ?? "build",
            );
            sessionId = session.id;
            this.sessionUri.set(sessionId, uri);
            this.sessions.setCurrentSession(sessionId);
            await this.applyPending(sessionId);
            this.postToWebview(uri, {
              type: "chat.sessionCreated",
              data: { session, model: this.acp.getSessionModel(sessionId) },
            });
            await this.sendSessions(uri, file);
          }
          this.sessionUri.set(sessionId, uri);
          this.sessions.setCurrentSession(sessionId);
          this.messagesInFlight.set(token, sessionId);
          const images = readChatImages(data?.images);
          const mode: "plan" | "build" = data.mode === "plan" ? "plan" : "build";
          if (images.length > 0 && this.acp.takesImages() === false) {
            // The panel refuses images an agent does not read; one that
            // connected since may not: nothing is sent or stored, and the panel
            // puts the message back in its composer, saying why.
            this.postToWebview(uri, {
              type: "chat.messageNotSent",
              data: {
                sessionId,
                reason: `${this.acp.agent} does not read images`,
                images: false,
              },
            });
            this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
            return;
          }
          // A chat another window deleted takes no more messages: nothing is
          // sent or stored, the panel is told, and the message goes back to
          // the composer.
          const refuse = async () => {
            this.postToWebview(uri, {
              type: "chat.messageNotSent",
              data: {
                sessionId,
                reason: this.deletedHere.has(sessionId) ? "this chat was deleted" : "this chat was deleted in another window",
              },
            });
            this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
            this.postToWebview(uri, { type: "chat.sessionDeleted", data: { sessionId, reason: this.deletedReason(sessionId) } });
            await this.sendSessions(uri, file);
          };
          if (await this.sessions.isGone(sessionId)) {
            await refuse();
            return;
          }
          // A session restored from storage (after a reload) isn't attached in
          // the freshly-started agent, so re-attach it before prompting — else
          // the agent has no context (file) for it. Deleted in the meantime:
          // refused all the same.
          if (this.acp.getSession(sessionId)) {
            if (!(await this.loadHeld(sessionId))) {
              // One the agent knew before it was stopped for a hand-over to
              // its CLI, which the agent started since could not load:
              // nothing is prompted to an agent that does not hold the chat.
              if (await this.sessions.isGone(sessionId)) {
                await refuse();
              } else {
                await this.refuseNotHeld(uri, file, sessionId);
              }
              return;
            }
          } else if (!(await this.sessions.loadSession(sessionId))) {
            if (await this.sessions.isGone(sessionId)) {
              await refuse();
              return;
            }
            // A chat with another agent (the one the connector named before,
            // in this window or when the chat was made), which this one cannot
            // open: said, and the message back to the composer, rather than
            // sent to an agent that does not know the chat.
            const former = this.formerAgentOf.get(sessionId) ?? this.sessions.getSession(sessionId)?.agent;
            if (former && former !== this.acp.agent) {
              this.postToWebview(uri, {
                type: "chat.messageNotSent",
                data: { sessionId, reason: `this chat was with ${former}, and ${this.acp.agent} cannot open it; start a new chat` },
              });
              this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
              return;
            }
          }
          this.addShown(sessionId, {
            role: "user",
            content: data.text,
            timestamp: Date.now(),
            mode: data.mode,
            // How many: the bytes would swell the stored sessions.
            ...(images.length > 0 ? { images: images.length } : {}),
          });
          let resolved: {
            contribution: ChatCommandContribution;
            args: Record<string, any>;
          } | null = null;
          try {
            resolved = this.registry.resolve(String(data.text ?? ""), mode);
          } catch (err) {
            this.postToWebview(uri, {
              type: "chat.message",
              data: {
                role: "system",
                content: `Error: ${err instanceof Error ? err.message : String(err)}`,
                timestamp: Date.now(),
                mode,
              },
            });
            // A slash command is a turn of its own: the panel shows it streaming
            // until told it ended, and the next click on send would cancel it.
            this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
            return;
          }
          if (resolved && resolved.contribution.handler) {
            const ctx = {
              file,
              uri,
              sessionId,
              selectedNodeIds: this.selectionByFile.get(file) ?? [],
              ...(this.surfaceSelectionByFile.has(file)
                ? { surfaceSelection: this.surfaceSelectionByFile.get(file) }
                : {}),
              mode,
              ...(typeof data.diagramClientId === "string" && data.diagramClientId
                ? { diagramClientId: data.diagramClientId }
                : {}),
            };
            let result: { success: boolean; error?: string; info?: string; prompt?: string; afterTurn?: () => Promise<void> };
            try {
              result = await resolved.contribution.handler(resolved.args, ctx);
            } catch (err) {
              result = {
                success: false,
                error: err instanceof Error ? err.message : String(err),
              };
            }
            if (result.success && typeof result.prompt === "string" && result.prompt.trim() !== "") {
              // The agent carries the command out: its prompt is the turn's
              // message. The post-turn hook reads what the person typed for view
              // operations, and is not run: the prompt speaks of layouts.
              try {
                await this.sendInMode(sessionId, data.mode);
                this.prompted.add(sessionId);
                await this.acp.sendPrompt(sessionId, result.prompt, images);
              } finally {
                await result.afterTurn?.().catch((error) => this.logLine(`/${resolved.contribution.command}: after its turn: ${error instanceof Error ? error.message : String(error)}`));
              }
              return;
            }
            this.postToWebview(uri, {
              type: "chat.message",
              data: {
                role: "system",
                content: (result.success
                  ? (result.info ??
                    `✓ Executed: /${resolved.contribution.command}`)
                  : `Error: ${result.error}`) +
                  (images.length > 0
                    ? ` (The images were not sent: /${resolved.contribution.command} does not take them.)`
                    : ""),
                timestamp: Date.now(),
                mode,
              },
            });
            this.postToWebview(uri, { type: "chat.turnEnd", data: { sessionId } });
            return;
          }
          await this.sendInMode(sessionId, data.mode);
          // Pass-through slash suggestions and natural language both go to the agent.
          this.prompted.add(sessionId);
          await this.acp.sendPrompt(sessionId, data.text, images);
          if (this.config.postTurnHook) {
            await this.config
              .postTurnHook(file, String(data.text ?? ""))
              .catch(() => undefined);
          }
          return;
        } finally {
          this.endMessage(token);
        }
      }
      case "chat.cancel":
        if (!data?.sessionId) return;
        await this.acp.cancelPrompt(data.sessionId);
        return;
      case "chat.setMode":
        // Chosen before any session exists: remember and apply on create.
        if (!data?.sessionId) {
          this.pendingMode = data.mode;
          return;
        }
        // A chat the agent could not load again takes its mode with its
        // next message (`sendInMode`); it is kept for it all the same.
        if (await this.loadHeld(data.sessionId)) {
          await this.acp.setSessionMode(data.sessionId, data.mode);
        }
        this.sessions.setCurrentSession(data.sessionId);
        await this.sessions.updateSessionMode(data.mode, data.sessionId);
        await this.saidDeleted(uri, file, data.sessionId);
        return;
      case "chat.setProvider": {
        const modelId = data.providerId;
        if (!data?.sessionId) {
          this.pendingModel = modelId;
          return;
        }
        if (!(await this.loadHeld(data.sessionId))) {
          // Not changed: the panel shows the model the chat still has.
          const still = this.acp.getSessionModel(data.sessionId);
          if (still) this.postToWebview(uri, { type: "chat.providerChanged", data: { provider: still } });
          throw new Error("The agent could not load this chat again, so its model is not changed.");
        }
        await this.acp.setProvider(data.sessionId, modelId);
        // Persist the choice as the preferred model for future sessions.
        void this.context.workspaceState.update(PREFERRED_MODEL_STATE_KEY, modelId);
        this.postToWebview(uri, {
          type: "chat.providerChanged",
          data: { provider: modelId },
        });
        return;
      }
      case "chat.permissionResponse":
        this.acp.respondToPermission(data.requestId, data.optionId ?? null);
        return;
      case "chat.openSessionNatively":
      case "chat.copySessionId": {
        const sessionId = typeof data?.sessionId === "string" ? data.sessionId : "";
        if (!sessionId) return;
        // A change of agent under way first: the command is the one of the
        // agent that runs after it.
        while (this.agentSwitch) {
          await this.agentSwitch;
        }
        const session: NativeSession = {
          agent: this.acp.agent,
          sessionId,
          resume: this.acp.resumeTemplate,
          cwd: this.acp.sessionCwd(sessionId),
        };
        if (type === "chat.copySessionId") {
          await copySessionId(session);
        } else {
          await this.handOverToCli(uri, cwd, session);
        }
        return;
      }
      case "chat.returnToChat":
        await this.returnToChat();
        return;
      case "chat.openAgentSession":
      case "chat.copyAgentSession": {
        // A run's agent: its firing named the connector and the directory.
        const sessionId = typeof data?.sessionId === "string" ? data.sessionId : "";
        if (!sessionId) return;
        const connector = typeof data?.connector === "string" && data.connector ? data.connector : undefined;
        const cwd = typeof data?.cwd === "string" && data.cwd ? data.cwd : undefined;
        const session: NativeSession = {
          agent: connector ?? "agent",
          sessionId,
          cwd,
          // The workspace's connectors files decide (they can clear one);
          // the known connectors' only without them.
          resume: !connector
            ? undefined
            : this.config.connectorResume
              ? this.config.connectorResume(connector, cwd ?? process.cwd())
              : KNOWN_CONNECTORS[connector]?.resume,
        };
        await (type === "chat.copyAgentSession" ? copySessionId(session) : openSessionNatively(session));
        return;
      }
      case "chat.confirmAnswer": {
        const resolve = this.pendingConfirms.get(String(data?.id));
        if (!resolve) return;
        this.pendingConfirms.delete(String(data.id));
        resolve(typeof data?.choice === "string" ? { choice: data.choice } : {});
        return;
      }
      case "chat.runAnswer": {
        const pending = this.pendingRunQuestions.get(String(data?.id));
        if (!pending) return;
        this.pendingRunQuestions.delete(String(data.id));
        if (pending.timer) clearTimeout(pending.timer);
        pending.resolve(
          data?.declined
            ? { declined: true, reason: typeof data.reason === "string" ? data.reason : "declined" }
            : { answer: String(data?.answer ?? "") },
        );
        return;
      }
      default:
        return;
    }
  }

  /**
   * Put a running agent's question (the run driver's elicitation) to the chat
   * panel open on `uri`, and wait for its `chat.runAnswer`. The chat is a
   * viewer of the run here, not a session: nothing goes to the agent process.
   * `undefined` when no panel can be reached, so the driver falls back to a
   * VS Code prompt; declined on the question's own timeout.
   */
  askRunQuestion(uri: string, question: DiagramRunQuestion): Promise<DiagramRunAnswer | undefined> {
    if (this.canReach && !this.canReach(uri)) {
      this.logLine(`run question ${question.id} from ${question.agent}: no chat panel on ${uri}`);
      return Promise.resolve(undefined);
    }
    const key = String(question.id);
    return new Promise((resolve) => {
      const timer = question.timeoutMs && question.timeoutMs > 0
        ? setTimeout(() => {
            if (this.pendingRunQuestions.delete(key)) {
              resolve({ declined: true, reason: "timeout" });
            }
          }, question.timeoutMs)
        : undefined;
      this.pendingRunQuestions.set(key, { resolve, timer });
      this.postToWebview(uri, { type: "chat.runQuestion", data: { ...question } });
    });
  }

  /**
   * Ask the person to confirm, in the session shown by the chat panel open on
   * `uri`: a card in its timeline with `confirm.choices` as buttons. Resolves
   * with the button pressed (none when declined); `undefined` when no panel can
   * be reached, so the caller asks another way.
   */
  confirmInChat(uri: string, confirm: DiagramChatConfirm): Promise<DiagramChatConfirmAnswer | undefined> {
    if (this.canReach && !this.canReach(uri)) {
      this.logLine(`confirm "${confirm.title}": no chat panel on ${uri}`);
      return Promise.resolve(undefined);
    }
    const id = String(this.nextConfirmId++);
    return new Promise((resolve) => {
      this.pendingConfirms.set(id, resolve);
      this.postToWebview(uri, { type: "chat.confirm", data: { id, ...confirm } });
    });
  }

  /**
   * A message runs in the mode it was sent in (its row says so): an agent
   * holding another -- a session re-attached takes the agent's -- is told first.
   */
  private async sendInMode(sessionId: string, mode: unknown): Promise<void> {
    if ((mode === "plan" || mode === "build") && this.acp.getSessionMode(sessionId) !== mode) {
      const sentIn: "plan" | "build" = mode;
      await this.acp
        .setSessionMode(sessionId, sentIn)
        .then(() => this.sessions.updateSessionMode(sentIn, sessionId))
        .catch((error) => console.warn(`[chat] could not set mode '${sentIn}':`, error));
    }
  }

  /** Whether a chat panel is open on `uri` to put a card to the person. */
  canAsk(uri: string): boolean {
    return !this.canReach || this.canReach(uri);
  }

  /**
   * A message of the platform's own in the chat panel open on `uri`, with
   * pictures when it has some (the untangle's two drawings). Shown, not
   * stored: a chat restored later has the agent's account of it. `false`
   * when no panel can be reached.
   */
  postInChat(uri: string, message: { text: string; figures?: Array<{ data: string; caption?: string }> }): boolean {
    if (!this.canAsk(uri)) {
      this.logLine(`chat message: no chat panel on ${uri}`);
      return false;
    }
    this.postToWebview(uri, {
      type: "chat.message",
      data: {
        role: "system",
        content: message.text,
        timestamp: Date.now(),
        ...(message.figures && message.figures.length > 0 ? { figures: message.figures } : {}),
      },
    });
    return true;
  }

  /**
   * Start a task in the chat panel open on `uri`: a new session named
   * `task.name`, in `task.mode`, whose first message is `task.prompt` -- sent by
   * the panel as if typed, so the person sees what was asked. `false` when no
   * panel can be reached there.
   */
  startTask(uri: string, task: { name: string; mode: "plan" | "build"; prompt: string }): boolean {
    if (this.canReach && !this.canReach(uri)) {
      this.logLine(`chat task "${task.name}": no chat panel on ${uri}`);
      return false;
    }
    this.postToWebview(uri, { type: "chat.startTask", data: { ...task } });
    return true;
  }

  /** The last model the user explicitly chose. */
  private getPreferredModel(): string | undefined {
    return this.context.workspaceState.get<string | undefined>(PREFERRED_MODEL_STATE_KEY, undefined);
  }

  /** Apply the preferred model first, then any pre-session mode/model the user
   *  picked before this session existed (an explicit pre-session choice wins). */
  private async applyPending(sessionId: string): Promise<void> {
    const preferred = this.getPreferredModel();
    if (preferred) {
      await this.acp.setProvider(sessionId, preferred).catch(() => undefined);
    }
    if (this.pendingMode) {
      await this.acp
        .setSessionMode(sessionId, this.pendingMode)
        .catch(() => undefined);
    }
    if (this.pendingModel) {
      await this.acp
        .setProvider(sessionId, this.pendingModel)
        .catch(() => undefined);
    }
  }

  /**
   * Persist a completed assistant turn as an ordered transcript. When the turn
   * carries structured parts (text runs interleaved with tool calls), each is
   * stored as its own message — text parts as `assistant` messages, tool parts
   * as `tool` messages — so a reloaded session restores tool chips and text
   * boundaries verbatim (no flattening into one concatenated blob). Reasoning is
   * attached to the first text part it produced, mirroring the live renderer.
   * Falls back to a single assistant message when no parts are available.
   */
  private persistAssistantTurn(
    sessionId: string,
    turn: {
      text?: string;
      thinking?: string;
      model?: string;
      parts?: TurnPart[];
    },
  ): void {
    const now = Date.now();
    const parts = turn.parts ?? [];
    if (parts.length === 0) {
      this.addShown(sessionId, {
        role: "assistant",
        content: turn.text ?? "",
        timestamp: now,
        thinking: turn.thinking,
        provider: turn.model,
      });
      return;
    }
    let thinkingAttached = false;
    for (const part of parts) {
      if (part.type === "tool") {
        this.addShown(sessionId, {
          role: "tool",
          content: "",
          timestamp: now,
          toolName: part.title,
          toolStatus: part.status,
        });
        continue;
      }
      const message: Parameters<typeof this.sessions.addMessageToSession>[1] = {
        role: "assistant",
        content: part.text,
        timestamp: now,
        provider: turn.model,
      };
      if (!thinkingAttached && turn.thinking) {
        message.thinking = turn.thinking;
        thinkingAttached = true;
      }
      this.addShown(sessionId, message);
    }
    // Reasoning with no text part to host it (a tool-only turn) still persists.
    if (!thinkingAttached && turn.thinking) {
      this.addShown(sessionId, {
        role: "assistant",
        content: "",
        timestamp: now,
        thinking: turn.thinking,
        provider: turn.model,
      });
    }
  }

  // --- revert / history-with-ids ----------------------------------------

  /**
   * Map each stored user message (in order) to its opencode message id, by
   * aligning against opencode's authoritative message list. Matches by content
   * (exact or endsWith — the first prompt of a session has context text
   * prepended); a message of images alone, by the images opencode holds for
   * the next one. Locally-only messages resolve to undefined without
   * consuming an opencode entry, so they don't shift the mapping.
   */
  private async alignUserMessageIds(
    sessionId: string,
    userMessages: Array<{ content?: string; images?: number }>,
  ): Promise<Array<string | undefined>> {
    let oc: Array<{ id: string; text: string; images: number }> = [];
    try {
      const msgs = await this.acp.getMessagesWithIds(sessionId);
      oc = msgs
        .filter(
          (m) =>
            (m as any)?.role === "user" && typeof (m as any).id === "string",
        )
        .map((m) => ({
          id: (m as any).id,
          text: String((m as any).text ?? "").trim(),
          images: Number((m as any).images ?? 0),
        }));
    } catch {
      return userMessages.map(() => undefined);
    }
    const out: Array<string | undefined> = [];
    let i = 0;
    for (const message of userMessages) {
      const content = (message.content ?? "").trim();
      const matches =
        i < oc.length &&
        (content !== ""
          ? oc[i].text === content || oc[i].text.endsWith(content)
          : (message.images ?? 0) > 0 && oc[i].images > 0);
      if (matches) {
        out.push(oc[i].id);
        i++;
      } else {
        out.push(undefined);
      }
    }
    return out;
  }

  /** Post the full history with per-user-message opencode ids + revert state. */
  private async postHistory(
    uri: string,
    sessionId: string,
    extra?: { mode?: "plan" | "build"; model?: string; catchUp?: boolean },
  ): Promise<void> {
    const { messages, reverted } = await this.historyOf(sessionId);
    this.liveShown.delete(uri);
    this.postToWebview(uri, {
      type: "chat.sessionHistory",
      data: {
        sessionId,
        messages,
        mode: extra?.mode ?? this.acp.getSessionMode(sessionId),
        model: extra?.model ?? this.acp.getSessionModel(sessionId),
        reverted,
        // Sent on coming back to the window: the panel leaves it if a turn
        // has started since it asked, or another session is shown.
        ...(extra?.catchUp ? { catchUp: true } : {}),
      },
    });
  }

  /**
   * A chat another window deleted while it answered: its answer stays on
   * screen to be read, but was not kept, and the panel says so.
   */
  private async sayIfDeletedWhileAnswering(sessionId: string): Promise<void> {
    const uri = this.sessionUri.get(sessionId);
    if (!uri) return;
    await this.sessions.idle(sessionId);
    if (this.deletedHere.has(sessionId) || !(await this.sessions.isGone(sessionId))) return;
    this.postToWebview(uri, {
      type: "chat.message",
      data: {
        sessionId,
        role: "system",
        content: "This chat was deleted in another window while it answered: this answer was not kept.",
        timestamp: Date.now(),
      },
    });
    await this.sendSessions(uri, this.fileFor(uri));
  }

  /**
   * Keep a message this window made, and note it shown in the panel the
   * session's turns go to (it showed it as it came).
   */
  private addShown(sessionId: string, message: MessageData): void {
    const key = this.sessions.addMessageToSession(sessionId, message);
    const uri = this.sessionUri.get(sessionId);
    if (!key || !uri) return;
    let live = this.liveShown.get(uri);
    if (live?.sessionId !== sessionId) this.liveShown.set(uri, (live = { sessionId, keys: new Set() }));
    live.keys.add(key);
  }

  /** Why a chat went: deleted in this window (another panel), or another. */
  private deletedReason(sessionId: string): string {
    return this.deletedHere.has(sessionId) ? DELETED_HERE : DELETED_ELSEWHERE;
  }

  /**
   * After a change to a chat (a rename, a mode): one deleted meanwhile took
   * it not, and the panel is told so. True when it was.
   */
  private async saidDeleted(uri: string, file: string, sessionId: string): Promise<boolean> {
    await this.sessions.idle(sessionId);
    if (!(await this.sessions.isGone(sessionId))) return false;
    this.postToWebview(uri, {
      type: "chat.sessionDeleted",
      data: { sessionId, reason: this.deletedReason(sessionId) },
    });
    await this.sendSessions(uri, file);
    return true;
  }

  /** A session's stored messages, each user message with its opencode id. */
  private async historyOf(sessionId: string): Promise<{ messages: MessageData[]; reverted: boolean }> {
    const stored = this.sessions.getSessionMessages(sessionId);
    // Both ask opencode (opencode 2: a process each), so at once.
    const [ids, reverted] = await Promise.all([
      this.alignUserMessageIds(
        sessionId,
        stored.filter((m) => m.role === "user"),
      ),
      // HTTP API unavailable — render history without revert ids.
      this.acp.getRevertState(sessionId).then(Boolean, () => false),
    ]);
    let k = 0;
    const messages = stored.map((m) => {
      if (m.role !== "user") return m;
      const messageId = ids[k++];
      return messageId ? { ...m, messageId } : m;
    });
    return { messages, reverted };
  }

  /** After a turn, push resolved user-message ids (+ revert state) for the
   *  live timeline so just-sent messages gain their revert affordance. */
  private async postLiveMessageIds(sessionId: string): Promise<void> {
    const uri = this.sessionUri.get(sessionId);
    if (!uri) return;
    const stored = this.sessions.getSessionMessages(sessionId);
    const [ids, reverted] = await Promise.all([
      this.alignUserMessageIds(
        sessionId,
        stored.filter((m) => m.role === "user"),
      ),
      this.acp.getRevertState(sessionId).then(Boolean, () => false),
    ]);
    this.postToWebview(uri, {
      type: "chat.messageIds",
      data: { sessionId, ids, reverted },
    });
  }

  /** A chat that cannot be kept is said, once, not hidden; the chat goes on. */
  private reportStoreError(error: unknown, failed: "save" | "read" = "save"): void {
    const message = error instanceof Error ? error.message : String(error);
    this.output?.appendLine(`Chat session store (${failed}): ${message}`);
    if (failed === "read") {
      if (this.readErrorShown) return;
      this.readErrorShown = true;
      void vscode.window.showWarningMessage(
        `${this.config.displayName}: a stored chat could not be read (${message}). It is shown as this window last had it.`,
      );
      return;
    }
    if (this.storeErrorShown) return;
    this.storeErrorShown = true;
    void vscode.window.showWarningMessage(
      `${this.config.displayName}: chats cannot be saved (${message}). This chat goes on, but may not be there after a reload.`,
    );
  }

  /** The diagram's sessions, read again from the store: another window's show. */
  private async sendSessions(uri: string, file: string, reply?: ChatReply): Promise<void> {
    try {
      await this.sessions.refresh(file);
    } catch (error) {
      this.output.appendLine(`Could not read the stored chat sessions: ${String(error)}`);
    }
    const sessions = this.sessions
      .getSessionsForWorkflow(file)
      .map((s) => ({ id: s.id, name: s.name }));
    this.answer(uri, reply)({ type: "chat.sessions", data: { sessions } });
  }

  private async sendModels(uri: string, reply?: ChatReply): Promise<void> {
    const providers = await this.acp.listProviders().catch(() => []);
    this.answer(uri, reply)({
      type: "chat.providers",
      data: { providers },
    });
  }

  // --- diagnostics -------------------------------------------------------

  /** Append a line to this runtime's output channel (used by transport/capability). */
  logLine(message: string): void {
    this.output.appendLine(message);
  }

  showLog(): void {
    this.output.show(true);
  }

  async runDiagnostics(): Promise<void> {
    this.showLog();
    this.output.appendLine("──────── DIAGNOSTICS ────────");
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    this.output.appendLine(
      `workspace folder: ${workspaceRoot ?? "(none — open a folder)"}`,
    );
    this.output.appendLine(`PATH: ${process.env.PATH ?? "(unset)"}`);
    this.output.appendLine(`acp connected: ${this.acp.isClientConnected()}`);
    if (!workspaceRoot) {
      this.output.appendLine("Cannot probe: no workspace folder open.");
      return;
    }
    try {
      await this.ensureStarted(workspaceRoot);
      const sessionId = await this.acp.createSession(
        workspaceRoot,
        "diagnostic-probe",
        "build",
      );
      this.output.appendLine(`Probe session created: ${sessionId}`);
      const models = await this.acp.listProviders();
      this.output.appendLine(
        `Models available: ${models.length}` +
          (models.length
            ? ` (e.g. ${models
                .slice(0, 3)
                .map((m: any) => m.id)
                .join(", ")})`
            : ""),
      );
      this.output.appendLine(
        '✅ Backend is functional. If the panel still shows "Connecting", the webview↔extension messages are not reaching it.',
      );
    } catch (e) {
      this.output.appendLine(
        `Probe FAILED: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  dispose(): void {
    this.clearConnectWatchdog();
    this.cancelRelease();
    // Nor is a give-back scheduled again (one waiting on a return, a turn's end).
    this.openEditors = undefined;
    this.agentWatch?.dispose();
    if (this.agentChoiceTimer) {
      clearTimeout(this.agentChoiceTimer);
      this.agentChoiceTimer = undefined;
    }
    // Nobody is left to answer: a pending confirmation is declined.
    for (const resolve of this.pendingConfirms.values()) resolve({});
    this.pendingConfirms.clear();
    this.acpForwardingDisposer();
    // A terminal the session was handed over to is the person's: it stays.
    this.handOverTerminalListener?.dispose();
    this.acp.stop();
    this.mcpHttp?.stop();
    this.output.dispose();
  }
}
