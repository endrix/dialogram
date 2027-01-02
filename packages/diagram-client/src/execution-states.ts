/**
 * The node states the diagram shows: the set the host's execution overlay last
 * published for it (a profile's status source answers into it), drawn with the
 * run overlay's own classes.
 *
 * ## How they are drawn, and why this way
 *
 * A node already draws a running, finished or failed state from its CSS
 * classes: `cal-node-active` (with the turning ring), `cal-node-finished`
 * (green), `cal-node-error` (red), the classes the server stamps for a live
 * run. A published state puts the same class on its node, so it looks exactly
 * like a run and no view learns anything new.
 *
 * A state names its node by the producer's id (`node:scope:root:X-001`), and
 * the diagram names a node after its label; the node keeps the producer's id
 * as `wf:graphNodeId`. A state is matched to either, so a producer can speak
 * its own graph's ids, or the diagram's.
 *
 * The classes go on as GLSP feedback, not into the model. Every model the
 * server sends replaces the client's, and the feedback dispatcher re-applies
 * the registered feedback to each one (`FeedbackAwareSetModelCommand`,
 * `FeedbackAwareUpdateModelCommand`). The matching is done by the feedback
 * command itself, against each model it is applied to, so the states outlive
 * a save and a relayout, and follow a change of view in place: a node the view
 * does not have is skipped, a node it has is painted, whatever its label.
 *
 * The states arrive outside DI (the channel route calls the stream handler
 * directly), so the set is module state, and the container's feedback
 * dispatcher is handed in once there is one ({@link setExecutionStatePainter});
 * a set that arrived before is painted then.
 *
 * ## A firing's own end, on its node
 *
 * The server draws a run's state from the run's record: the ring on a node
 * the record lists active, the red on the node its error names. A firing's
 * end comes first on the run's events, and a record can list a firing that
 * failed as active until the run ends: its node kept the ring beside a card
 * that said failed. So the fold of the run's events (editing-action-handlers)
 * hands this painter each firing that ended failed or stopped
 * ({@link showFiringOutcomes}), by its instance path from the run's root.
 *
 * It is placed on the one node of the view that is that instance, or the
 * member of an open node's frame that is it, or the closed node holding it
 * (`instanceNodeInView`, by the view's own path from the run's root, which the
 * server puts on the root as `wf:runViewPath`); nowhere where the view has no
 * such path, or no such node. The painter puts the outcome there as an arg of
 * its own, `FIRING_OUTCOME`, and takes it off again: it takes nothing else
 * off and gives nothing back. The node is drawn with the outcome over every
 * run state it carries while the arg is on, the record's and the published
 * states' alike ({@link nodeRunState}, read by the node view and by
 * {@link FiringOutcomePostprocessor}, which takes the hidden classes off the
 * drawing after the platform has copied the model's classes onto it), and
 * with them again once it is off. So each paint is made from the published
 * states and the outcomes as they are now, with no memory of what was on the
 * node.
 *
 * Where the record and the firing's end disagree, the firing's end is drawn:
 * it is that firing's own, the record's error names one node by a guess for a
 * stop ("the last one seen active"), and the bar and the chat beside the
 * node say the firing's end. The record alone draws a node no event ended (a
 * task, a run whose stream was not joined, a diagram opened after the run).
 *
 * ## A firing's end from the run's record
 *
 * A window reload forgets the run's events. Where the product reads the
 * firings that did not end well from the run's record, the server places each
 * as a firing's end is placed here and puts it on its node as
 * `RECORDED_FIRING_OUTCOME`; {@link nodeRunState} draws it as `FIRING_OUTCOME`
 * where the node has no firing's end from the events, so that a node is drawn
 * the same before a reload and after it. A record of an earlier run than the
 * one the window last saw start draws none: the fold hands in that run
 * ({@link showLiveRun}), the painter puts it on the root as `LIVE_RUN`, and a
 * record is of that run when the root's `wf:viewerOverlayRunId` is its id (a
 * run started with no id: when the run is no longer going).
 */
import type { ExecutionNodeState, ExecutionNodeStatus } from '@dialogram/shared';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes, instanceNodeInView, isInactive } from '@dialogram/shared';
import { FeedbackCommand, TYPES } from '@eclipse-glsp/client';
import type { Action, CommandExecutionContext, GModelRoot, IVNodePostprocessor } from '@eclipse-glsp/sprotty';
import type { VNode } from 'snabbdom';
import { inject, injectable } from 'inversify';
import { titleErrorLine } from './firing-error-line';

/** The class a node draws each status with; `idle` draws nothing. */
export const EXECUTION_STATUS_CLASS: Readonly<Record<ExecutionNodeStatus, string | undefined>> = {
    idle: undefined,
    running: 'cal-node-active',
    succeeded: 'cal-node-finished',
    failed: 'cal-node-error',
    stopped: 'cal-node-stopped'
};

/** A firing that ended failed or stopped, by its instance path from the run's root. */
export interface FiringOutcomeState {
    instancePath: string[];
    status: 'failed' | 'stopped';
    /** The error the end event gave, if it gave one: a failed node's title says it. */
    error?: string;
}

/**
 * Whether `status` is one of the statuses, and its class. Asked of the map's
 * own keys: `in` also answers for what every object inherits, so a status
 * named `toString` passed and put a function where a class name goes.
 */
function isStatus(status: unknown): status is ExecutionNodeStatus {
    return typeof status === 'string' && Object.prototype.hasOwnProperty.call(EXECUTION_STATUS_CLASS, status);
}

function statusClass(status: unknown): string | undefined {
    return isStatus(status) ? EXECUTION_STATUS_CLASS[status] : undefined;
}

type ExecutionStatePainter = (states: readonly ExecutionNodeState[], outcomes?: readonly FiringOutcomeState[], liveRun?: LiveRunState) => void;

/** The run the window last saw start: its id where its start gave one, and whether it is going. */
export interface LiveRunState {
    runId?: string;
    active: boolean;
}

let shown: ExecutionNodeState[] = [];
let outcomes: FiringOutcomeState[] = [];
let liveRun: LiveRunState | undefined;
let painter: ExecutionStatePainter | undefined;

/** Replace the states shown with `states`; an empty list takes them all off. */
export function showExecutionStates(states: readonly ExecutionNodeState[]): void {
    shown = states.filter(state =>
        !!state && typeof state.nodeId === 'string' && state.nodeId !== '' && isStatus(state.status)
    );
    painter?.(shown, outcomes, liveRun);
}

/**
 * Replace the firings' outcomes drawn on their nodes with `next` (the fold's
 * firings that ended failed or stopped). The painter is told only when they
 * change: the fold calls this after every batch of events, tokens included.
 */
export function showFiringOutcomes(next: readonly FiringOutcomeState[]): void {
    const kept = next.filter(o => Array.isArray(o?.instancePath) && o.instancePath.length > 0 && (o.status === 'failed' || o.status === 'stopped'))
        .map(o => ({ instancePath: [...o.instancePath], status: o.status, ...(typeof o.error === 'string' ? { error: o.error } : {}) }));
    if (JSON.stringify(kept) === JSON.stringify(outcomes)) {
        return;
    }
    outcomes = kept;
    painter?.(shown, outcomes, liveRun);
}

/**
 * The run the window last saw start (`undefined`: none), which decides
 * whether a run's record draws its firings' ends (see the module's note). The
 * painter is told only when it changes.
 */
export function showLiveRun(next: LiveRunState | undefined): void {
    const kept = next ? { ...(typeof next.runId === 'string' && next.runId !== '' ? { runId: next.runId } : {}), active: next.active === true } : undefined;
    if (JSON.stringify(kept) === JSON.stringify(liveRun)) {
        return;
    }
    liveRun = kept;
    painter?.(shown, outcomes, liveRun);
}

/** The firings' outcomes drawn now. */
export function shownFiringOutcomes(): readonly FiringOutcomeState[] {
    return outcomes;
}

/** The states shown now. */
export function shownExecutionStates(): readonly ExecutionNodeState[] {
    return shown;
}

/** Hand in what draws the states; it is called at once with any already shown. */
export function setExecutionStatePainter(next: ExecutionStatePainter | undefined): void {
    painter = next;
    if (next && (shown.length > 0 || outcomes.length > 0 || liveRun)) {
        next(shown, outcomes, liveRun);
    }
}

/** Reset module state (tests only). */
export function __resetExecutionStatesForTests(): void {
    shown = [];
    outcomes = [];
    liveRun = undefined;
    painter = undefined;
}

/** The feedback that draws a set of states (`remove`: that takes it off again). */
export interface ExecutionStatesFeedbackAction extends Action {
    kind: typeof ExecutionStatesFeedbackAction.KIND;
    states: ExecutionNodeState[];
    /** The firings' outcomes, drawn over the run's marks on their nodes. */
    outcomes?: FiringOutcomeState[];
    /** The run the window last saw start, put on the root as `LIVE_RUN`. */
    liveRun?: LiveRunState;
    remove?: boolean;
}

export namespace ExecutionStatesFeedbackAction {
    export const KIND = 'dialogram.executionStatesFeedback';

    export function create(
        states: readonly ExecutionNodeState[],
        remove = false,
        firingOutcomes: readonly FiringOutcomeState[] = [],
        liveRun?: LiveRunState
    ): ExecutionStatesFeedbackAction {
        return {
            kind: KIND,
            states: [...states],
            ...(firingOutcomes.length > 0 ? { outcomes: firingOutcomes.map(o => ({ instancePath: [...o.instancePath], status: o.status, ...(typeof o.error === 'string' ? { error: o.error } : {}) })) } : {}),
            ...(liveRun ? { liveRun: { ...liveRun } } : {}),
            ...(remove ? { remove: true } : {})
        };
    }
}

/** A model element as far as painting goes: its id, its type, its producer's id, its classes, its children. */
interface PaintableElement {
    id: string;
    type?: string;
    args?: Record<string, unknown>;
    cssClasses?: string[];
    children?: readonly PaintableElement[];
}

/** The classes the states put on each element, so taking them off leaves a run's own. */
const paintedBy = new WeakMap<object, Set<string>>();

/** The view's instance path from the run's root, as the server puts it on the root; none where it has not. */
function runViewPathOf(root: PaintableElement): string[] | undefined {
    const given = root.args?.['wf:runViewPath'];
    return Array.isArray(given) && given.every(part => typeof part === 'string') ? given as string[] : undefined;
}

/**
 * Put each firing's outcome on the node of `root`'s view that is its instance
 * or holds it (`remove`: take it off). A node that holds a failed firing and a
 * stopped one says failed. See the module's note.
 */
function applyFiringOutcomes(root: PaintableElement, firingOutcomes: readonly FiringOutcomeState[], remove: boolean, changed: string[]): void {
    const viewPath = runViewPathOf(root);
    if (!viewPath) {
        return;
    }
    const outcomeOf = new Map<PaintableElement, FiringOutcomeState>();
    for (const outcome of firingOutcomes) {
        const placed = instanceNodeInView(root, outcome.instancePath, viewPath);
        if (placed && outcomeOf.get(placed.node)?.status !== 'failed') {
            outcomeOf.set(placed.node, outcome);
        }
    }
    for (const [node, outcome] of outcomeOf) {
        if (remove) {
            if (node.args) {
                delete node.args[WorkflowDiagramMetadata.FIRING_OUTCOME];
                delete node.args[WorkflowDiagramMetadata.FIRING_ERROR];
            }
        } else {
            const args = (node.args ??= {});
            args[WorkflowDiagramMetadata.FIRING_OUTCOME] = outcome.status;
            if (typeof outcome.error === 'string') {
                args[WorkflowDiagramMetadata.FIRING_ERROR] = outcome.error;
            } else {
                delete args[WorkflowDiagramMetadata.FIRING_ERROR];
            }
        }
        changed.push(node.id);
    }
}

/**
 * Put each state's class on the node it names in `root`, by the node's id or
 * its producer's id (`remove`: take it off). A class the node already had (a
 * live run marked it) is left to whoever put it there: removing the states
 * takes off only what they added. Returns the ids of the nodes it changed.
 */
export function applyExecutionStates(
    root: PaintableElement,
    states: readonly ExecutionNodeState[],
    remove = false,
    firingOutcomes: readonly FiringOutcomeState[] = [],
    liveRunOfWindow?: LiveRunState
): string[] {
    const classOf = new Map<string, string>();
    for (const state of states) {
        const cssClass = statusClass(state.status);
        if (cssClass) {
            classOf.set(state.nodeId, cssClass);
        }
    }
    const changed: string[] = [];
    const visit = (element: PaintableElement): void => {
        // What takes no part in what runs takes no state, nor does what it holds.
        if (isInactive(element)) {
            return;
        }
        // (Not the frame of an open node: a state is drawn on a node's body,
        // a frame has none, and on it every member's body would take the state.)
        const frame = (element as { type?: string }).type === WorkflowDiagramTypes.NODE_GROUP;
        const producerId = frame ? undefined : element.args?.[WorkflowDiagramMetadata.GRAPH_NODE_ID];
        const cssClass = classOf.get(element.id) ?? (typeof producerId === 'string' ? classOf.get(producerId) : undefined);
        if (cssClass) {
            const classes = element.cssClasses ?? [];
            const painted = paintedBy.get(element) ?? new Set<string>();
            if (remove) {
                if (painted.delete(cssClass)) {
                    element.cssClasses = classes.filter(existing => existing !== cssClass);
                }
            } else if (!classes.includes(cssClass)) {
                element.cssClasses = [...classes, cssClass];
                painted.add(cssClass);
                paintedBy.set(element, painted);
            }
            changed.push(element.id);
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    if (classOf.size > 0) {
        visit(root);
    }
    if (firingOutcomes.length > 0) {
        applyFiringOutcomes(root, firingOutcomes, remove, changed);
    }
    if (liveRunOfWindow) {
        if (remove) {
            if (root.args) {
                delete root.args[WorkflowDiagramMetadata.LIVE_RUN];
            }
        } else {
            (root.args ??= {})[WorkflowDiagramMetadata.LIVE_RUN] = { ...liveRunOfWindow };
        }
        changed.push(root.id);
    }
    return changed;
}

/** Applies an {@link ExecutionStatesFeedbackAction} to the model it is given, each time. */
@injectable()
export class ExecutionStatesFeedbackCommand extends FeedbackCommand {
    static readonly KIND = ExecutionStatesFeedbackAction.KIND;

    constructor(@inject(TYPES.Action) protected readonly action: ExecutionStatesFeedbackAction) {
        super();
    }

    execute(context: CommandExecutionContext): GModelRoot {
        applyExecutionStates(context.root as unknown as PaintableElement, this.action.states, this.action.remove === true, this.action.outcomes ?? [], this.action.liveRun);
        return context.root;
    }
}

/**
 * A node's run state, as drawn: the record's and the published states' marks
 * (the classes and args the server and the states painter put on), under the
 * outcome of the node's last firing (`FIRING_OUTCOME`), which hides every
 * other run state while it is on. `word` is the state a screen reader reads
 * and a hover shows: `stopped` (its firing was interrupted by the run's stop),
 * `failed`, `running`, `succeeded`, or none. A fault of the source
 * (`cal-node-graph-error`) is not a run state and has no word here.
 */
export function nodeRunState(node: RunStateElement): {
    executing: boolean; finished: boolean; failed: boolean; stopped: boolean; word: string | undefined;
    /** Why the firing drawn failed, as its title says it (`firingErrorOf`). */
    error?: string;
} {
    const args = node.args ?? {};
    const cssClasses = Array.isArray(node.cssClasses) ? node.cssClasses : [];
    const outcome = firingOutcomeOf(node);
    const executing = !outcome && (Boolean(args[WorkflowDiagramMetadata.IS_EXECUTING]) || cssClasses.includes('cal-node-active'));
    const finished = !outcome && (Boolean(args[WorkflowDiagramMetadata.IS_FINISHED]) || cssClasses.includes('cal-node-finished'));
    const failed = outcome ? outcome === 'failed' : Boolean(args[WorkflowDiagramMetadata.IS_ERRORED]) || cssClasses.includes('cal-node-error');
    const stopped = outcome ? outcome === 'stopped' : Boolean(args[WorkflowDiagramMetadata.IS_STOPPED]) || cssClasses.includes('cal-node-stopped');
    const word = stopped ? 'stopped' : failed ? 'failed' : executing ? 'running' : finished ? 'succeeded' : undefined;
    const error = firingErrorOf(node);
    return { executing, finished, failed, stopped, word, ...(error !== undefined ? { error } : {}) };
}

/** A node as far as its run state goes: its args, its classes, and the element it is in. */
interface RunStateElement {
    args?: Record<string, unknown>;
    cssClasses?: readonly string[];
    parent?: unknown;
}

function outcomeWord(given: unknown): 'failed' | 'stopped' | undefined {
    return given === 'failed' || given === 'stopped' ? given : undefined;
}

/**
 * Whether the run's record on the model that holds `node` is of the run the
 * window last saw start: yes where the window has seen none start; where that
 * run's start gave an id, when the record is that run's; otherwise when that
 * run is no longer going.
 */
function recordIsOfTheLiveRun(node: RunStateElement): boolean {
    let top: RunStateElement = node;
    for (let up = top.parent; up && typeof up === 'object'; up = (up as RunStateElement).parent) {
        top = up as RunStateElement;
    }
    const live = top.args?.[WorkflowDiagramMetadata.LIVE_RUN] as { runId?: unknown; active?: unknown } | undefined;
    if (!live || typeof live !== 'object') {
        return true;
    }
    if (typeof live.runId === 'string' && live.runId !== '') {
        return top.args?.['wf:viewerOverlayRunId'] === live.runId;
    }
    return live.active !== true;
}

/**
 * How the node's last firing ended, as drawn: the run's events' word
 * (`FIRING_OUTCOME`), else the run's record's (`RECORDED_FIRING_OUTCOME`)
 * where that record is of the run the window last saw start.
 */
export function firingOutcomeOf(node: RunStateElement): 'failed' | 'stopped' | undefined {
    const live = outcomeWord(node.args?.[WorkflowDiagramMetadata.FIRING_OUTCOME]);
    if (live) {
        return live;
    }
    const recorded = outcomeWord(node.args?.[WorkflowDiagramMetadata.RECORDED_FIRING_OUTCOME]);
    return recorded && recordIsOfTheLiveRun(node) ? recorded : undefined;
}

/**
 * Why the node's last firing failed, as its title says it: the error of the
 * end that is drawn (`firingOutcomeOf`), the events' while they gave the word,
 * else the record's, as one line (`titleErrorLine`). None for a firing that
 * was stopped, nor for a node with no firing's end.
 */
export function firingErrorOf(node: RunStateElement): string | undefined {
    const live = outcomeWord(node.args?.[WorkflowDiagramMetadata.FIRING_OUTCOME]);
    if (live) {
        return live === 'failed' ? titleErrorLine(node.args?.[WorkflowDiagramMetadata.FIRING_ERROR]) : undefined;
    }
    return firingOutcomeOf(node) === 'failed' ? titleErrorLine(node.args?.[WorkflowDiagramMetadata.RECORDED_FIRING_ERROR]) : undefined;
}

/** The class a source's fault puts on a node: drawn failed whatever the run says. */
const SOURCE_FAULT_CLASS = 'cal-node-graph-error';

/**
 * The drawing of a node that carries a firing's outcome wears that outcome's
 * class and none of the other run states' classes. The platform copies every
 * class of the model onto an element's drawing after its view has drawn it,
 * the record's and the published states' too, so the classes the outcome
 * hides are taken off here, after that copy (this postprocessor is bound
 * after the platform's own). A node of any view takes the outcome's class
 * this way, a closed nested workflow's included.
 */
@injectable()
export class FiringOutcomePostprocessor implements IVNodePostprocessor {
    decorate(vnode: VNode, element: any): VNode {
        if (!element || firingOutcomeOf(element) === undefined) {
            return vnode;
        }
        const state = nodeRunState(element);
        const sourceFault = Array.isArray(element.cssClasses) && element.cssClasses.includes(SOURCE_FAULT_CLASS);
        const data = (vnode.data ??= {});
        data.class = {
            ...(data.class ?? {}),
            'cal-node-active': state.executing,
            'cal-node-finished': state.finished,
            'cal-node-error': state.failed || sourceFault,
            'cal-node-stopped': state.stopped
        };
        return vnode;
    }

    postUpdate(): void {
        // Nothing to do once the drawing is on screen.
    }
}
