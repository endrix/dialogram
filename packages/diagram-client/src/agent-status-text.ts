/**
 * The words a product gives for where a running agent is: the contribution
 * point for the status of an agent's row in the Running agents panel, in the
 * chat's header of an agent and in the chat's list of agents.
 *
 * Without one, the three say how the agent's firing stands in the platform's
 * words (`streaming…`, `done`, `failed`, `stopped`). A run whose agents do
 * more than write text can say more in the events of its stream, whose
 * meaning is the product's. A product binds one function in a feature module:
 *
 *     bind<AgentStatusText>(AgentStatusText).toConstantValue(event => ...);
 *
 * and passes the module to `startStockDiagram({ features })`. It is asked for
 * each event of the run's stream that names an agent, in order. What it
 * answers stands until it answers for another event of that agent, or its
 * firing ends or another begins; for an event it has no words for it returns
 * nothing, and the words stay as they are. Of several bound, the last counts.
 *
 * Only the words are the product's: the row, its colours and its order are
 * the platform's, and a question that waits for the person is said first.
 */
import type { RunStreamEvent } from './editing-action-handlers';

/** Where an agent is, for a person. */
export interface AgentStatusWords {
    /** The words, plain text. Shown on one line. */
    readonly text: string;
    /**
     * When what they say began, in milliseconds since 1970: the platform adds
     * the time since then to the words and counts it while the firing runs.
     */
    readonly since?: number;
}

/** The words for where the agent of `event` is once it has come, or nothing. */
export type AgentStatusText = (event: Readonly<RunStreamEvent>) => AgentStatusWords | undefined;

export const AgentStatusText = Symbol.for('dialogram.AgentStatusText');

/** Fired each second while a time is counted: the places that say one draw again. */
export const AGENT_STATUS_TICK_EVENT = 'dialogram.runAgents.tick';

let reader: AgentStatusText | undefined;
let known = false;
let warned = false;

/** The product's function, from the container to the fold of the run's events, which has none. */
export function setAgentStatusText(product: AgentStatusText | undefined): void {
    reader = product;
    known = true;
    warned = false;
}

/** Whether the container has said which function a product bound, if any. */
export function agentStatusTextKnown(): boolean {
    return known;
}

/** What the product says for `event`; nothing where it says none, or fails. */
export function agentStatusWords(event: RunStreamEvent): AgentStatusWords | undefined {
    if (!reader) {
        return undefined;
    }
    try {
        const said = reader(event);
        if (typeof said?.text !== 'string' || said.text.trim() === '') {
            return undefined;
        }
        const since = typeof said.since === 'number' && Number.isFinite(said.since) ? said.since : undefined;
        return { text: said.text.trim(), ...(since !== undefined ? { since } : {}) };
    } catch (error) {
        if (!warned) {
            warned = true;
            console.warn('[dialogram] AgentStatusText failed; the platform\'s words are shown', error);
        }
        return undefined;
    }
}

/** A time for a row: `34 s`, `1 min 05 s`, `1 h 02 min`. */
export function countedTime(ms: number): string {
    const seconds = Math.floor(ms / 1000);
    if (seconds < 60) {
        return `${seconds} s`;
    }
    const two = (n: number): string => String(n).padStart(2, '0');
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} min ${two(seconds % 60)} s` : `${Math.floor(minutes / 60)} h ${two(minutes % 60)} min`;
}

/** What the three places read of an agent. */
interface Standing {
    readonly status: string;
    readonly words?: AgentStatusWords;
}

/** Whether the time of an agent's words is counted: while its firing runs. */
const counts = (agent: Standing): boolean => agent.status === 'running' && agent.words?.since !== undefined;

/**
 * An agent's words as they are shown now, with the time counted from its
 * first second on; nothing where the product gave none.
 */
export function shownStatusWords(agent: Standing, now = Date.now()): string | undefined {
    const words = agent.words;
    if (!words) {
        return undefined;
    }
    const spent = counts(agent) ? now - words.since! : 0;
    return spent >= 1000 ? `${words.text}, ${countedTime(spent)}` : words.text;
}

let timer: ReturnType<typeof setInterval> | undefined;

/** Counts while an agent of `agents` has a time to count, and only then. */
export function countStatusTimes(agents: Iterable<Standing>): void {
    const needed = [...agents].some(counts);
    if (needed && timer === undefined) {
        timer = setInterval(() => window.dispatchEvent(new CustomEvent(AGENT_STATUS_TICK_EVENT)), 1000);
    } else if (!needed && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
    }
}
