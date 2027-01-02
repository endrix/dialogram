import { agentStatusTextKnown, agentStatusWords, countStatusTimes, type AgentStatusWords } from './agent-status-text';
import { inject, injectable, multiInject, optional } from 'inversify';
import { AnnotationTemplate, CUSTOM_ANNOTATION_ENTRY } from './annotation-template';
import { lastPerKey } from './contributions';
import { EditorContextService, IActionDispatcher, TYPES } from '@eclipse-glsp/client';
import { Action as GlspAction, ApplyLabelEditOperation, ICommand, IActionHandler, NavigateToExternalTargetAction, RequestModelAction } from '@eclipse-glsp/sprotty';
import { VscodeUi, type VscodeQuickPickItem } from './vscode-ui';
import { clientBehavior, commandId } from './profile';
import { rerunActorFor, WorkflowNavigationUi } from './navigation-ui';
import { NETWORK_NAME_ARG, OPEN_DIAGRAM_ARG } from './network-navigation-target';
import { FocusAfterLoadService } from './focus-after-load';
import { EXECUTION_OVERLAY_ACTION_KIND, type ExecutionOverlayActionPayload, unqualifiedName } from '@dialogram/shared';
import { showExecutionStates, showFiringOutcomes, showLiveRun, type FiringOutcomeState } from './execution-states';
import { liveFiringError } from './firing-error-line';
import { releaseChosenRun } from './chosen-run';
import { keptRunOptions, keptStepOptions } from './kept-step';

export { liveFiringError };
import { applyRunStopEvent } from './run-stop-state';

export namespace WorkflowPromptLabelEditAction {
    export const KIND = 'dialogram.promptLabelEdit';

    export interface PromptLabelEditAction extends GlspAction {
        kind: typeof KIND;
        labelId: string;
        title: string;
        value?: string;
        placeholder?: string;
    }

    export function is(action: unknown): action is PromptLabelEditAction {
        return !!action && typeof action === 'object' && (action as any).kind === KIND;
    }
}

export namespace WorkflowPromptRenameEntityAction {
    export const KIND = 'dialogram.promptRenameEntity';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        elementId: string;
        title: string;
        value?: string;
        placeholder?: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND;
    }
}

export namespace WorkflowRerunFromHereAction {
    export const KIND = 'dialogram.rerunFromHere';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        entityName: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND
            && typeof (action as any).entityName === 'string';
    }
}

export namespace WorkflowOpenInOwnEditorAction {
    export const KIND = 'dialogram.openInOwnEditor';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        uri: string;
        workflowName: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND
            && typeof (action as any).uri === 'string' && typeof (action as any).workflowName === 'string';
    }
}

/**
 * "<View>" on a node or the canvas: show a view of a unit other than its
 * structure (a leaf's synthesis, say), in place, as a crumb of the trail.
 * The server offers one item per view the producer listed on the node.
 */
export namespace WorkflowOpenViewAction {
    export const KIND = 'dialogram.openView';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        /** The view id the producer listed (`wf:views`). */
        view: string;
        /** Its label, for the crumb. */
        label?: string;
        /** The file that defines the unit. */
        uri: string;
        workflowName: string;
        /** The instance the view is reached through, when through a node. */
        workflowInstanceName?: string;
        /** `'instance'`: the view is of that instance, not of the definition the file holds (`wf:views`' `of`). */
        viewOf?: 'instance';
        /** The instance is answered by a past run (`RECORDED_RUN`): the view is drawn from it. */
        recordedRun?: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND
            && typeof (action as any).view === 'string' && typeof (action as any).uri === 'string'
            && typeof (action as any).workflowName === 'string';
    }
}

export namespace WorkflowGoToErrorAction {
    export const KIND = 'dialogram.goToError';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        /** From the editor's root to the view the failure is in. */
        trail: Array<{ sourceUri: string; workflowName: string; workflowInstanceName?: string }>;
        /** The node in that view that failed. */
        nodeName: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND
            && Array.isArray((action as any).trail) && (action as any).trail.length > 0
            && typeof (action as any).nodeName === 'string';
    }
}

export namespace WorkflowRenameEntityOperation {
    export const KIND = 'dialogram.renameEntity';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        isOperation: true;
        elementId: string;
        newName: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowEditParametersAction {
    export const KIND = 'dialogram.editParameters';

    export interface EditParametersAction extends GlspAction {
        kind: typeof KIND;
        elementId: string;
    }

    export function is(action: unknown): action is EditParametersAction {
        return !!action && typeof action === 'object' && (action as any).kind === KIND;
    }
}

export namespace WorkflowEditAnnotationsAction {
    export const KIND = 'dialogram.editAnnotations';

    export interface Action extends GlspAction {
        kind: typeof KIND;
        elementId: string;
    }

    export function is(action: unknown): action is Action {
        return !!action && typeof action === 'object' && (action as any).kind === KIND;
    }
}

export namespace WorkflowUpdateDefinitionAnnotationOperation {
    export const KIND = 'dialogram.updateDefinitionAnnotation';

    export type UpdateAction = 'upsert' | 'remove';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        isOperation: true;
        elementId: string;
        action: UpdateAction;
        annotationName: string;
        /** Raw annotation text starting with '@name'. For action='upsert'. */
        annotationText?: string;
        /** When set, uses merge semantics: only listed args are updated; unlisted args are preserved. */
        argUpdates?: Record<string, string>;
        /**
         * Merge semantics too: args to take out of the annotation. Passed on
         * only to a producer that declares `features.mergeArgRemovals`.
         */
        argRemovals?: string[];
        /**
         * Set when the card's editor hears the outcome of its Save
         * (`AnnotationEditor.readsEditOutcome`): the server answers this id
         * with an `EditOutcomeAction`, and says nothing of it itself.
         */
        outcomeId?: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowUpdateDefinitionParameterOperation {
    export const KIND = 'dialogram.updateDefinitionParameter';

    export type UpdateAction = 'upsert' | 'remove';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        isOperation: true;
        elementId: string;
        action: UpdateAction;
        parameterName: string;
        /** Raw parameter text (for action='upsert'), e.g. 'File path = "./x"'. */
        parameterText?: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowUpdateEntityParameterOperation {
    export const KIND = 'dialogram.updateEntityParameter';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        elementId: string;
        parameterName: string;
        newValue: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowUpdateEdgeCapacityOperation {
    export const KIND = 'dialogram.updateEdgeCapacity';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        elementId: string;
        /** New queue capacity, or null to clear it (revert to the runtime default). */
        capacity: number | null;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowCreateBoundaryPortOperation {
    export const KIND = 'dialogram.createBoundaryPort';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        direction: 'input' | 'output';
        portName: string;
        portType: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowUpdateEntityPortOperation {
    export const KIND = 'dialogram.updateEntityPort';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        /** Referenced entity type name (as used in the workflow, e.g. TaskName). */
        entityType: string;
        /** If known, the document URI where the task is defined (for cross-file edits). */
        entityDocumentUri?: string;
        portDirection: 'input' | 'output';
        /** Current port name (before edit). */
        portName: string;
        /** GModel port element id (e.g. <nodeId>_port_<portName>). */
        portElementId: string;
        field: 'name' | 'type';
        newValue: string;
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

export namespace WorkflowRerouteEdgesAvoidOverlapsOperation {
    export const KIND = 'dialogram.rerouteEdgesAvoidOverlaps';

    export interface Operation extends GlspAction {
        kind: typeof KIND;
        /** If empty/undefined, reroutes all edges in the diagram. */
        elementIds?: string[];
        /** Optional: provide current drag positions to make server routing match drag preview. */
        movedElements?: { elementId: string; position: { x: number; y: number } }[];
        /** When true, update the model but skip persistence (useful for drag preview). */
        preview?: boolean;
        /**
         * Client clock at dispatch, for end-to-end timing only. Lets the server
         * report transit latency alongside its own phases so the whole
         * drag -> visible-edges path shows up in one log line.
         */
        clientDispatchedAt?: number;
        /** Which client path armed this reroute: mouse-up, or the quiet-timer fallback. */
        trigger?: 'finished' | 'quiet' | 'requeue';
    }

    export function create(options: Omit<Operation, 'kind'>): Operation {
        return { kind: KIND, ...options };
    }
}

@injectable()
export class WorkflowPromptLabelEditActionHandler implements IActionHandler {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowPromptLabelEditAction.is(action)) {
            return;
        }
        void this.promptAndApply(action);
    }

    protected async promptAndApply(action: WorkflowPromptLabelEditAction.PromptLabelEditAction): Promise<void> {
        const title = action.title || 'Edit';
        const currentValue = action.value ?? '';

        const next = await VscodeUi.instance.inputBox({
            prompt: title,
            value: currentValue,
            placeHolder: action.placeholder
        });
        if (next === undefined) {
            return;
        }

        const trimmed = next.trim();

        // Dispatch directly; this is an Operation and will be routed to the server.
        await this.actionDispatcher.dispatch(
            ApplyLabelEditOperation.create({
                labelId: action.labelId,
                text: trimmed
            })
        );
    }
}

@injectable()
export class WorkflowPromptRenameEntityActionHandler implements IActionHandler {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowPromptRenameEntityAction.is(action)) {
            return;
        }
        void this.promptAndApply(action);
    }

    protected async promptAndApply(action: WorkflowPromptRenameEntityAction.Action): Promise<void> {
        const title = action.title || 'Rename';
        const currentValue = action.value ?? '';

        const next = await VscodeUi.instance.inputBox({
            prompt: title,
            value: currentValue,
            placeHolder: action.placeholder
        });
        if (next === undefined) {
            return;
        }

        const trimmed = next.trim();
        if (!trimmed) {
            return;
        }

        await this.actionDispatcher.dispatch(
            WorkflowRenameEntityOperation.create({
                isOperation: true,
                elementId: action.elementId,
                newName: trimmed
            })
        );
    }
}

@injectable()
export class WorkflowEditParametersActionHandler implements IActionHandler {
    @inject(EditorContextService)
    protected readonly editorContext!: EditorContextService;

    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowEditParametersAction.is(action)) {
            return;
        }
        void this.promptAndUpdate(action);
    }

    protected async promptAndUpdate(action: WorkflowEditParametersAction.EditParametersAction): Promise<void> {
        const root: any = this.editorContext.modelRoot as any;
        const element: any = root?.index?.getById?.(action.elementId) ?? root?.index?.find?.(action.elementId);
        const args: any = element?.args ?? {};

        const defParams: Array<{ name: string; kind: 'type' | 'value'; defaultValue?: string }> =
            (args['cal:entityDefParams'] as any[]) ?? [];
        const entityParams: Array<{ name: string; value: string }> = (args['cal:entityParameters'] as any[]) ?? [];

        if (!element || defParams.length === 0) {
            VscodeUi.instance.infoMessage('No parameters available for this element.');
            return;
        }

        const instantiatedNames = new Set(entityParams.map(p => p.name));
        const editable = defParams.filter(p => instantiatedNames.has(p.name));
        if (editable.length === 0) {
            VscodeUi.instance.infoMessage('No instantiated parameters to edit yet.');
            return;
        }

        const items: VscodeQuickPickItem[] = editable.map(p => ({ id: p.name, label: p.name }));
        const paramName = await VscodeUi.instance.quickPick({
            items,
            placeHolder: 'Select a parameter to edit'
        });
        if (!paramName) {
            return;
        }

        const current = entityParams.find(p => p.name === paramName)?.value;
        const newValue = await VscodeUi.instance.inputBox({
            prompt: `New value for ${paramName}`,
            value: current ?? ''
        });
        if (newValue === undefined) {
            return;
        }

        await this.actionDispatcher.dispatch(
            WorkflowUpdateEntityParameterOperation.create({
                elementId: action.elementId,
                parameterName: paramName,
                newValue: newValue.trim()
            })
        );
    }
}


@injectable()
export class WorkflowEditAnnotationsActionHandler implements IActionHandler {
    @inject(EditorContextService)
    protected readonly editorContext!: EditorContextService;

    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    /** The templates products contributed; see `annotation-template.ts`. */
    @multiInject(AnnotationTemplate) @optional()
    protected readonly contributedTemplates: readonly AnnotationTemplate[] | undefined;

    /**
     * One template per annotation name, in the order the names were first
     * bound; a later binding replaces the earlier one. A template without a
     * name, or named like the wizard's own "Custom annotation…" entry, is
     * ignored.
     */
    protected annotationTemplates(): readonly AnnotationTemplate[] {
        return lastPerKey(this.contributedTemplates, template => template.annotationName.trim())
            .filter(template => template.annotationName.trim() !== CUSTOM_ANNOTATION_ENTRY);
    }

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowEditAnnotationsAction.is(action)) {
            return;
        }
        void this.promptAndUpdate(action);
    }

    protected async promptAndUpdate(action: WorkflowEditAnnotationsAction.Action): Promise<void> {
        const root: any = this.editorContext.modelRoot as any;
        const element: any = root?.index?.getById?.(action.elementId) ?? root?.index?.find?.(action.elementId);
        const args: any = element?.args ?? {};

        if (!element) {
            VscodeUi.instance.errorMessage('Cannot edit annotations: element not found.');
            return;
        }

        const defAnnotations: Array<{ name: string; text?: string; arguments?: Array<{ name: string; value: string }> }> =
            (args['cal:entityDefAnnotations'] as any[]) ?? [];
        const annotationNames = defAnnotations.map(a => a.name).filter(Boolean);

        const op = await VscodeUi.instance.quickPick({
            items: [
                { id: 'upsert', label: 'Add or Update Annotation…' },
                { id: 'remove', label: 'Remove Annotation…' }
            ],
            placeHolder: 'Choose an annotation operation'
        });
        if (!op) {
            return;
        }

        if (op === 'remove') {
            const toRemove = await VscodeUi.instance.quickPick({
                items: annotationNames.map(n => ({ id: n, label: `@${n}` })),
                placeHolder: 'Select an annotation to remove'
            });
            if (!toRemove) {
                return;
            }
            await this.actionDispatcher.dispatch(
                WorkflowUpdateDefinitionAnnotationOperation.create({
                    isOperation: true,
                    elementId: action.elementId,
                    action: 'remove',
                    annotationName: toRemove
                })
            );
            return;
        }

        // Upsert
        const templates = this.annotationTemplates();
        const template = await VscodeUi.instance.quickPick({
            items: [
                ...templates.map(t => ({
                    id: t.annotationName,
                    label: t.label,
                    ...(t.description !== undefined ? { description: t.description } : {})
                })),
                { id: CUSTOM_ANNOTATION_ENTRY, label: 'Custom annotation…', description: 'Enter any name and arguments' }
            ],
            placeHolder: 'Choose an annotation template'
        });
        if (!template) {
            return;
        }

        let annotationName = '';
        let annotationText = '';

        const chosen = templates.find(t => t.annotationName === template);
        if (chosen) {
            annotationName = chosen.annotationName;
            const composed = await chosen.compose({
                elementId: action.elementId,
                existing: defAnnotations.find(a => a.name === chosen.annotationName)
            });
            if (!composed?.trim()) return;
            annotationText = composed;
        } else {
            const name = await VscodeUi.instance.inputBox({
                prompt: 'Annotation name (without @)',
                value: ''
            });
            if (name === undefined) return;
            annotationName = unqualifiedName(name.trim());
            if (!annotationName) return;

            const argsRaw = await VscodeUi.instance.inputBox({
                prompt: `Arguments for @${annotationName} (optional, e.g. key=\"value\", other=[1,2])`,
                value: ''
            });
            if (argsRaw === undefined) return;

            const trimmedArgs = argsRaw.trim();
            annotationText = trimmedArgs ? `@${annotationName}(${trimmedArgs})` : `@${annotationName}`;
        }

        if (!annotationText.startsWith('@')) {
            annotationText = `@${annotationText}`;
        }

        await this.actionDispatcher.dispatch(
            WorkflowUpdateDefinitionAnnotationOperation.create({
                isOperation: true,
                elementId: action.elementId,
                action: 'upsert',
                annotationName,
                annotationText
            })
        );
    }
}

// ── Live run agent stream (read-only observation of a running workflow) ──────
// A run streams agent message deltas over SSE; the host forwards them to the
// diagram client as batched events under the neutral EXECUTION_OVERLAY_ACTION_KIND
// (the execution-overlay seam's opaque events channel). This handler folds the
// events into per-instance live state and notifies the read-only UI via a window
// event.
export interface RunStreamEvent {
    seq?: number;
    type?: string;
    instance?: string;
    field?: string;
    delta?: string;
    name?: string;
    stopReason?: string;
    /** On `agent.message.end`: how the firing ended (`ended`, `failed`, `stopped`); decides over `stopReason`. */
    outcome?: string;
    /** On `agent.message.end`: the first line of the error of a firing that failed or was stopped. */
    error?: string;
    /** On `agent.message.start` and `agent.message.end`: the firing's number. */
    fire?: number;
    [key: string]: unknown;
}

/** A running agent's question to the user (the run driver's human port). */
export interface LiveAgentQuestion {
    id: number | string;
    agent: string;
    model?: string;
    question: string;
    context?: string;
    choices: string[];
    resolved?: { answer?: string; declined?: boolean };
}

/** One entry of an agent's transcript, in arrival order. */
/** The agent session a firing talked to, as the runtime reports it. */
export interface LiveAgentSession {
    id: string;
    /** The connector that ran it; absent for an explicit command line. */
    connector?: string;
    /** The directory it ran in. */
    cwd?: string;
}

export type LiveAgentPart =
    | { kind: 'turn'; index: number; session?: LiveAgentSession }
    | { kind: 'reasoning'; text: string }
    | { kind: 'text'; text: string }
    | { kind: 'tool'; name: string; status?: string; id?: string }
    | { kind: 'question'; question: LiveAgentQuestion };

export interface LiveAgentState {
    instance: string;
    /** The current turn's text, reasoning and tool calls (the bar's summary). */
    text: string;
    reasoning: string;
    /**
     * How its last firing stands (`liveFiringOutcome`): `running`, or how it
     * ended: `done`, `failed`, or `stopped` (by the run's stop, or by the
     * run's end before its own end came).
     */
    status: LiveAgentStatus;
    /** The first line of the error of a last firing that failed or was stopped, as text. */
    error?: string;
    /** The number of its last firing, when the run driver gives it. */
    fire?: number;
    /** Where its last firing is, in the product's words, where it gives any (`AgentStatusText`). */
    words?: AgentStatusWords;
    /** The events of its last firing that came before the product's function was known (`readEarlierEvents`). */
    unread?: RunStreamEvent[];
    toolCalls: string[];
    lastSeq: number;
    updatedAt: number;
    /** Turns (firings) seen so far. */
    turns: number;
    /** The whole run's transcript of this agent: every turn, in order. */
    parts: LiveAgentPart[];
    /** Questions of this agent still waiting for an answer. */
    pendingQuestions: number;
}


export type LiveAgentStatus = 'running' | 'done' | 'failed' | 'stopped';

/**
 * How a firing ended, by its `agent.message.end`: its `outcome` where the run
 * driver gives one it knows (`ended` done, `failed`, `stopped`); otherwise,
 * as an older driver says it, by its `stopReason`: `error` failed,
 * `cancelled` stopped. Where neither decides (an outcome the fold does not
 * know, `end_turn`, `max_tokens`, `refusal`, none), an end that gives an
 * error is failed, and one that gives none is done.
 */
export function liveFiringOutcome(event: Pick<RunStreamEvent, 'outcome' | 'stopReason' | 'error'>): Exclude<LiveAgentStatus, 'running'> {
    switch (event.outcome) {
        case 'ended': return 'done';
        case 'failed': return 'failed';
        case 'stopped': return 'stopped';
        default:
            if (event.stopReason === 'error') return 'failed';
            if (event.stopReason === 'cancelled') return 'stopped';
            return liveFiringError(event.error) !== undefined ? 'failed' : 'done';
    }
}

/** The error an end event gives, kept only for a firing that failed or was stopped. */
function liveAgentEndedBadlyError(status: LiveAgentStatus, raw: unknown): string | undefined {
    return liveFiringEndedBadly(status) ? liveFiringError(raw) : undefined;
}

/** Whether `status` is a firing that ended otherwise than well. */
export function liveFiringEndedBadly(status: LiveAgentStatus): boolean {
    return status === 'failed' || status === 'stopped';
}

/** A run event's `session`, if it names one. */
export function liveAgentSession(raw: unknown): LiveAgentSession | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id.trim() : '';
    if (!id) return undefined;
    return {
        id,
        ...(typeof r.connector === 'string' && r.connector ? { connector: r.connector } : {}),
        ...(typeof r.cwd === 'string' && r.cwd ? { cwd: r.cwd } : {})
    };
}

@injectable()
export class RunAgentStreamActionHandler implements IActionHandler {
    private static readonly agents = new Map<string, LiveAgentState>();
    private static runActive = false;
    /**
     * Agents whose firing was still running when the run said it finished with
     * no status, and was left done: a later `run.process.ended` that says the
     * run's process failed or was stopped leaves them stopped instead.
     */
    private static readonly leftDoneByRunEnd = new Set<string>();
    /** How many runs have started (`run.started`), so that a view can tell one run from the next. */
    private static runStarts = 0;
    /**
     * The id the last run's start gave (`run.started`'s `runId`): a run's
     * record draws its firings' ends only when it is that run's (`showLiveRun`).
     */
    private static liveRunId: string | undefined;

    static runStartCount(): number {
        return RunAgentStreamActionHandler.runStarts;
    }

    static getAgents(): LiveAgentState[] {
        return Array.from(RunAgentStreamActionHandler.agents.values())
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    /**
     * The run's agents in the order each started, which no token changes,
     * where `getAgents` puts the latest to speak first.
     */
    static getAgentsInStartOrder(): LiveAgentState[] {
        return Array.from(RunAgentStreamActionHandler.agents.values());
    }

    /**
     * Each agent whose last firing ended failed or stopped, by its instance path
     * from the run's root (the run driver's `instance`, its parts joined by `/`).
     */
    static firingOutcomes(): FiringOutcomeState[] {
        const outcomes: FiringOutcomeState[] = [];
        for (const agent of RunAgentStreamActionHandler.agents.values()) {
            if (agent.status === 'failed' || agent.status === 'stopped') {
                const instancePath = agent.instance.split('/').filter(part => part !== '');
                if (instancePath.length > 0) {
                    outcomes.push({ instancePath, status: agent.status, ...(agent.error !== undefined ? { error: agent.error } : {}) });
                }
            }
        }
        return outcomes;
    }

    static isRunActive(): boolean {
        return RunAgentStreamActionHandler.runActive;
    }

    static getAgent(instance: string): LiveAgentState | undefined {
        return RunAgentStreamActionHandler.agents.get(instance);
    }

    /** Questions of every agent still waiting for an answer. */
    static pendingQuestionCount(): number {
        let n = 0;
        for (const a of RunAgentStreamActionHandler.agents.values()) n += a.pendingQuestions;
        return n;
    }

    /** A running agent's question, into its transcript (the agent is created
     *  when its stream has not reached the client yet). */
    static addQuestion(instance: string, question: LiveAgentQuestion): void {
        const state = RunAgentStreamActionHandler.ensure(instance);
        state.parts.push({ kind: 'question', question });
        state.pendingQuestions += 1;
        state.updatedAt = Date.now();
        RunAgentStreamActionHandler.notify();
    }

    /** The user's answer, onto the question in the transcript. */
    static resolveQuestion(instance: string, id: number | string, resolved: { answer?: string; declined?: boolean }): void {
        const state = RunAgentStreamActionHandler.agents.get(instance);
        if (!state) return;
        for (const part of state.parts) {
            if (part.kind === 'question' && part.question.id === id && !part.question.resolved) {
                part.question.resolved = resolved;
                state.pendingQuestions = Math.max(0, state.pendingQuestions - 1);
                break;
            }
        }
        RunAgentStreamActionHandler.notify();
    }

    private static ensure(instance: string): LiveAgentState {
        let state = RunAgentStreamActionHandler.agents.get(instance);
        if (!state) {
            state = {
                instance, text: '', reasoning: '', status: 'running', toolCalls: [], lastSeq: 0, updatedAt: 0,
                turns: 0, parts: [], pendingQuestions: 0
            };
            RunAgentStreamActionHandler.agents.set(instance, state);
        }
        return state;
    }

    /**
     * Ask the product's function for the events that came before it was known.
     * A diagram opened during a run is sent the run's history as its page
     * registers, before the container that has the function is made.
     */
    static readEarlierEvents(): void {
        let read = false;
        for (const state of RunAgentStreamActionHandler.agents.values()) {
            for (const event of state.unread ?? []) {
                state.words = agentStatusWords(event) ?? state.words;
                read = true;
            }
            state.unread = undefined;
        }
        if (read) {
            RunAgentStreamActionHandler.notify();
        }
    }

    /** Clear all live state (e.g. when a new run starts or the panel is dismissed). */
    static reset(): void {
        RunAgentStreamActionHandler.agents.clear();
        RunAgentStreamActionHandler.leftDoneByRunEnd.clear();
        RunAgentStreamActionHandler.runActive = false;
        RunAgentStreamActionHandler.notify();
    }

    private static notify(): void {
        // The node of each firing that ended failed or stopped takes that end, through
        // the painter the published states use (it tells the diagram only on a change).
        showFiringOutcomes(RunAgentStreamActionHandler.firingOutcomes());
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
            countStatusTimes(RunAgentStreamActionHandler.agents.values());
            // eslint-disable-next-line no-console
            console.log('[wf-lang overlay] firing dialogram.runAgents.updated CustomEvent');
            window.dispatchEvent(new CustomEvent('dialogram.runAgents.updated'));
        }
    }

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!action || (action as { kind?: unknown }).kind !== EXECUTION_OVERLAY_ACTION_KIND) {
            return;
        }
        // Idempotency guard. The same `actionMessage` notification object can reach
        // this handler through BOTH the stock GLSP model-source path AND the raw
        // ExecutionOverlayMessageBridge (which routes client-only kinds when the
        // stock path drops them). window 'message' listeners share one event.data
        // object, so a per-object mark makes double-delivery a no-op — the stream
        // deltas must never be applied twice.
        const guarded = action as GlspAction & { __wfOverlayHandled?: boolean };
        if (guarded.__wfOverlayHandled) {
            return;
        }
        guarded.__wfOverlayHandled = true;
        const payload = action as unknown as ExecutionOverlayActionPayload;
        // The node states, when the batch carries them: the whole set the
        // diagram shows from now on (see execution-states.ts). A batch of
        // states alone has no events to fold.
        if (Array.isArray(payload.states)) {
            showExecutionStates(payload.states);
            if (!Array.isArray(payload.events)) {
                return;
            }
        }
        const events = Array.isArray(payload.events) ? (payload.events as RunStreamEvent[]) : [];
        for (const ev of events) {
            this.apply(ev);
        }
        // A run started in the editor: the editor follows it, and a run the
        // reader chose is carried by no navigation from now on (chosen-run.ts).
        // Released at the run's own start, and at its driver's word that the
        // process made a run whose start its stream never said (`run.made`). A
        // process that made no run keeps the run the reader chose. The start
        // the host sends again to a diagram that opens is no new run.
        if (payload.replay !== true && events.some(ev => ev?.type === 'run.started' || ev?.type === 'run.made')) {
            releaseChosenRun();
        }
        // Permanent, ungated bisection log (deliverable): pairs with the host-side
        // `[wf-lang overlay] sent …` log. If this line appears in the webview
        // console but the bar stays dark, the fault is in rendering, not routing.
        // eslint-disable-next-line no-console
        console.log(
            `[wf-lang overlay] received ${events.length} events ` +
            `(${RunAgentStreamActionHandler.agents.size} agents, active=${RunAgentStreamActionHandler.runActive})`
        );
        RunAgentStreamActionHandler.notify();
    }

    private apply(ev: RunStreamEvent): void {
        const store = RunAgentStreamActionHandler.agents;
        const type = String(ev.type ?? '');
        // The stop of a run by stages, for the header's Stop (run-stop-state.ts).
        if (applyRunStopEvent(ev)) {
            return;
        }
        if (type === 'run.started') {
            store.clear(); // fresh state for a new run
            RunAgentStreamActionHandler.leftDoneByRunEnd.clear();
            RunAgentStreamActionHandler.runActive = true;
            RunAgentStreamActionHandler.runStarts += 1;
            // An earlier run's record draws no firing's end from now on.
            RunAgentStreamActionHandler.liveRunId = typeof ev.runId === 'string' && ev.runId !== '' ? ev.runId : undefined;
            showLiveRun({ runId: RunAgentStreamActionHandler.liveRunId, active: true });
            return;
        }
        if (type === 'run.finished' || type === 'run.stream.closing') {
            RunAgentStreamActionHandler.runActive = false;
            if (RunAgentStreamActionHandler.runStarts > 0) {
                showLiveRun({ runId: RunAgentStreamActionHandler.liveRunId, active: false });
            }
            // A firing still running when the run ends: its own end never came.
            // After a run that ended well (or a driver that says no status) it
            // is done, as before; after a run that failed or was stopped, or a
            // stream that closed without the run's end, it did not end well and
            // is not said done: it is stopped (the run ended it). A firing that
            // ended keeps its outcome.
            const endedWell = type === 'run.finished' && ev.status !== 'failed' && ev.status !== 'stopped';
            const statusSaid = type === 'run.finished' && typeof ev.status === 'string';
            for (const s of store.values()) {
                if (s.status === 'running') {
                    s.status = endedWell ? 'done' : 'stopped';
                    s.words = undefined;
                    s.unread = undefined;
                    if (endedWell && !statusSaid) {
                        RunAgentStreamActionHandler.leftDoneByRunEnd.add(s.instance);
                    }
                }
            }
            return;
        }
        if (type === 'run.process.ended') {
            if (RunAgentStreamActionHandler.runStarts > 0) {
                showLiveRun({ runId: RunAgentStreamActionHandler.liveRunId, active: false });
            }
            // How the run's process ended, as the platform's run driver saw it, after a
            // `run.finished` that said no status: a firing left done by it is stopped
            // when the process failed or was stopped (its own end never came).
            // A firing still running (the run's own end was not seen) ends as at the run's end.
            RunAgentStreamActionHandler.runActive = false;
            const endedBadly = ev.status === 'failed' || ev.status === 'stopped';
            for (const s of store.values()) {
                if (s.status === 'running') {
                    s.status = endedBadly ? 'stopped' : 'done';
                    s.words = undefined;
                    s.unread = undefined;
                } else if (endedBadly && s.status === 'done' && RunAgentStreamActionHandler.leftDoneByRunEnd.has(s.instance)) {
                    s.status = 'stopped';
                    s.words = undefined;
                    s.unread = undefined;
                }
            }
            RunAgentStreamActionHandler.leftDoneByRunEnd.clear();
            return;
        }
        const instance = String(ev.instance ?? '').trim();
        if (!instance) {
            return;
        }
        const state = RunAgentStreamActionHandler.ensure(instance);
        if (type === 'agent.message.start' || type === 'agent.message.end') {
            // Its own start or end says how it stands from now on.
            RunAgentStreamActionHandler.leftDoneByRunEnd.delete(instance);
        }
        state.lastSeq = typeof ev.seq === 'number' ? ev.seq : state.lastSeq;
        state.updatedAt = Date.now();
        const last = state.parts[state.parts.length - 1];
        switch (type) {
            case 'agent.message.start':
                // New firing (or a further turn of one): reset the in-progress message so the
                // view shows the current turn, and its last firing's outcome with it.
                state.status = 'running';
                state.error = undefined;
                state.words = undefined;
                state.unread = undefined;
                // A start without a number forgets the last: its end is not compared with it.
                state.fire = typeof ev.fire === 'number' ? ev.fire : undefined;
                state.text = '';
                state.reasoning = '';
                state.toolCalls = [];
                state.turns += 1;
                state.parts.push({ kind: 'turn', index: state.turns });
                break;
            case 'agent.message.delta': {
                const delta = String(ev.delta ?? '');
                if (ev.field === 'reasoning') {
                    state.reasoning += delta;
                    if (last && last.kind === 'reasoning') last.text += delta;
                    else state.parts.push({ kind: 'reasoning', text: delta });
                } else {
                    state.text += delta;
                    if (last && last.kind === 'text') last.text += delta;
                    else state.parts.push({ kind: 'text', text: delta });
                }
                break;
            }
            case 'agent.tool_call': {
                // The runtime names the call (`name`); an ACP agent's call has
                // a title ("Write choice-a.txt") where the name may be missing.
                const label = ev.name ?? ev.title ?? ev.kind;
                if (label) {
                    state.toolCalls.push(String(label));
                    state.parts.push({
                        kind: 'tool', name: String(label),
                        status: typeof ev.status === 'string' ? ev.status : undefined,
                        id: ev.id !== undefined && ev.id !== null ? String(ev.id) : undefined
                    });
                }
                break;
            }
            case 'agent.tool_call_update': {
                // The call it updates: by id, else the latest call.
                const id = ev.id !== undefined && ev.id !== null ? String(ev.id) : undefined;
                let target: Extract<LiveAgentPart, { kind: 'tool' }> | undefined;
                for (let i = state.parts.length - 1; i >= 0; i--) {
                    const p = state.parts[i];
                    if (p.kind === 'tool' && (id === undefined || p.id === id)) {
                        target = p;
                        break;
                    }
                }
                if (target) {
                    if (typeof ev.status === 'string') target.status = ev.status;
                    const label = ev.name ?? ev.title;
                    if (label && (target.name === 'tool' || target.name === target.status)) target.name = String(label);
                }
                break;
            }
            case 'agent.message.end': {
                // The end of an earlier firing than the one running is not the node's state.
                if (typeof ev.fire === 'number' && typeof state.fire === 'number' && ev.fire < state.fire) {
                    return;
                }
                state.status = liveFiringOutcome(ev);
                state.words = undefined;
                state.unread = undefined;
                state.error = liveAgentEndedBadlyError(state.status, ev.error);
                // The firing's session, on its turn: it can be opened in the
                // agent's own CLI once the firing is over.
                const session = liveAgentSession(ev.session);
                if (session) {
                    for (let i = state.parts.length - 1; i >= 0; i--) {
                        const p = state.parts[i];
                        if (p.kind === 'turn') {
                            p.session = session;
                            break;
                        }
                    }
                }
                break;
            }
            default:
                break;
        }
        // Where it is now, in the product's words where it has any for the event;
        // an event that comes after its firing's end says nothing of it.
        if (state.status === 'running' || type === 'agent.message.end') {
            if (agentStatusTextKnown()) {
                state.words = agentStatusWords(ev) ?? state.words;
            } else {
                (state.unread ??= []).push(ev);
            }
        }
    }
}


/**
 * "Rerun from Here": resume the run the diagram shows at the step before the
 * node's last firing, so that firing and everything after it run again, and
 * everything before it is replayed. The run driver finds the step in the run's
 * queue trace.
 */
@injectable()
export class WorkflowRerunFromHereActionHandler implements IActionHandler {
    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowRerunFromHereAction.is(action)) {
            return;
        }
        const context = (globalThis as any).__calDiagramContext as
            | {
                sourceUri?: string;
                workflowName?: string;
                runDir?: string;
                rootSourceUri?: string;
                rootWorkflowName?: string;
                trail?: Array<{ workflowInstanceName?: string }>;
            }
            | undefined;
        // The menu offers it only for a run that can be resumed; anything the
        // run driver then finds wrong with it, the driver reports.
        if (!context?.sourceUri || !context.runDir || !clientBehavior().resumeAtStep) {
            console.warn('[workflow] Rerun from Here: no resumable run is shown');
            return;
        }
        // The root's run, at the root's step: inside a nested view, the node is
        // rerun by rerunning the instance it is in.
        void VscodeUi.instance.executeCommand(commandId('runWorkflow'), [{
            sourceUri: context.rootSourceUri ?? context.sourceUri,
            workflowName: context.rootWorkflowName ?? context.workflowName,
            resumeFrom: context.runDir,
            resumeAtActor: rerunActorFor(action.entityName, context.trail ?? [])
        }]);
    }
}


/**
 * "Open in Its Own Editor": open a nested workflow's file as a root of its own.
 *
 * No trail goes with it, on purpose: the new editor's root is that file, with
 * its own chat and runs, not a view of this editor's hierarchy.
 */
@injectable()
export class WorkflowOpenInOwnEditorActionHandler implements IActionHandler {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowOpenInOwnEditorAction.is(action)) {
            return;
        }
        void this.actionDispatcher.dispatch(NavigateToExternalTargetAction.create({
            uri: action.uri,
            args: {
                [OPEN_DIAGRAM_ARG]: true,
                [NETWORK_NAME_ARG]: action.workflowName
            }
        }) as never);
    }
}


@injectable()
export class WorkflowOpenViewActionHandler implements IActionHandler {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    @inject(WorkflowNavigationUi)
    protected readonly navigationUi!: WorkflowNavigationUi;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowOpenViewAction.is(action)) {
            return;
        }
        void this.actionDispatcher.dispatch(
            this.navigationUi.requestView(
                action.uri, action.workflowName, action.workflowInstanceName, action.view, action.label,
                action.viewOf === 'instance' ? 'instance' : undefined,
                typeof action.recordedRun === 'string' ? action.recordedRun : undefined
            ) as never
        );
    }
}

/**
 * "Go to Error": open the view where the shown run failed, at the trail a
 * drill-down would give it, and select the node that failed once it loads.
 */
@injectable()
export class WorkflowGoToErrorActionHandler implements IActionHandler {
    @inject(TYPES.IActionDispatcher)
    protected readonly actionDispatcher!: IActionDispatcher;

    @inject(EditorContextService)
    protected readonly editorContext!: EditorContextService;

    @inject(FocusAfterLoadService)
    protected readonly focusAfterLoad!: FocusAfterLoadService;

    handle(action: GlspAction): ICommand | GlspAction | void {
        if (!WorkflowGoToErrorAction.is(action)) {
            return;
        }
        const view = action.trail[action.trail.length - 1];
        this.focusAfterLoad.focusWhenLoaded(action.nodeName);
        void this.actionDispatcher.dispatch(RequestModelAction.create({
            requestId: `go-to-error-${Date.now()}`,
            options: {
                sourceUri: view.sourceUri,
                diagramType: this.editorContext.diagramType,
                networkName: view.workflowName,
                'wf:navTrail': JSON.stringify(action.trail),
                // A view of the same hierarchy: the run chosen and the step on screen are kept (kept-step.ts).
                ...keptRunOptions(),
                ...keptStepOptions()
            }
        }) as never);
    }
}
