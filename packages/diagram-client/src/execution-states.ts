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
 * ({@link showFiringOutcomes}), by its instance path from the run's root. On
 * the node of the view that path is in (itself, or the nested workflow
 * holding it, placed by the view's path from the run's root that the server
 * puts on the root, `wf:runViewPath`), the painter takes off the run-state
 * marks the record put there (the ring, the green, the red, the stop) and
 * puts the outcome's own; it gives back what it took when the outcome is
 * withdrawn (a later firing of the node starts, a run starts again). Where
 * the record and the firing's end disagree, the firing's end is drawn: it is
 * that firing's own, the record's error names one node by a guess for a stop
 * ("the last one seen active"), and the strip and the chat beside the node
 * say the firing's end. The record alone draws a node no event ended (a
 * task, a run whose stream was not joined, a diagram opened after the run).
 */
import type { ExecutionNodeState, ExecutionNodeStatus } from '@dialogram/shared';
import { WorkflowDiagramMetadata, WorkflowDiagramTypes, nodeInView, trailInstancePath } from '@dialogram/shared';
import { FeedbackCommand, TYPES } from '@eclipse-glsp/client';
import type { Action, CommandExecutionContext, GModelRoot } from '@eclipse-glsp/sprotty';
import { inject, injectable } from 'inversify';

/** The class a node draws each status with; `idle` draws nothing. */
export const EXECUTION_STATUS_CLASS: Readonly<Record<ExecutionNodeStatus, string | undefined>> = {
    idle: undefined,
    running: 'cal-node-active',
    succeeded: 'cal-node-finished',
    failed: 'cal-node-error',
    stopped: 'cal-node-stopped'
};

/** The arg the server marks each run state with, beside its class. */
const EXECUTION_STATUS_ARG: Readonly<Record<string, string>> = {
    'cal-node-active': WorkflowDiagramMetadata.IS_EXECUTING,
    'cal-node-finished': WorkflowDiagramMetadata.IS_FINISHED,
    'cal-node-error': WorkflowDiagramMetadata.IS_ERRORED,
    'cal-node-stopped': WorkflowDiagramMetadata.IS_STOPPED
};

/** A firing that ended failed or stopped, by its instance path from the run's root. */
export interface FiringOutcomeState {
    instancePath: string[];
    status: 'failed' | 'stopped';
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

type ExecutionStatePainter = (states: readonly ExecutionNodeState[], outcomes?: readonly FiringOutcomeState[]) => void;

let shown: ExecutionNodeState[] = [];
let outcomes: FiringOutcomeState[] = [];
let painter: ExecutionStatePainter | undefined;

/** Replace the states shown with `states`; an empty list takes them all off. */
export function showExecutionStates(states: readonly ExecutionNodeState[]): void {
    shown = states.filter(state =>
        !!state && typeof state.nodeId === 'string' && state.nodeId !== '' && isStatus(state.status)
    );
    painter?.(shown, outcomes);
}

/**
 * Replace the firings' outcomes drawn on their nodes with `next` (the fold's
 * firings that ended failed or stopped). The painter is told only when they
 * change: the fold calls this after every batch of events, tokens included.
 */
export function showFiringOutcomes(next: readonly FiringOutcomeState[]): void {
    const kept = next.filter(o => Array.isArray(o?.instancePath) && o.instancePath.length > 0 && (o.status === 'failed' || o.status === 'stopped'))
        .map(o => ({ instancePath: [...o.instancePath], status: o.status }));
    if (JSON.stringify(kept) === JSON.stringify(outcomes)) {
        return;
    }
    outcomes = kept;
    painter?.(shown, outcomes);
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
    if (next && (shown.length > 0 || outcomes.length > 0)) {
        next(shown, outcomes);
    }
}

/** Reset module state (tests only). */
export function __resetExecutionStatesForTests(): void {
    shown = [];
    outcomes = [];
    painter = undefined;
}

/** The feedback that draws a set of states (`remove`: that takes it off again). */
export interface ExecutionStatesFeedbackAction extends Action {
    kind: typeof ExecutionStatesFeedbackAction.KIND;
    states: ExecutionNodeState[];
    /** The firings' outcomes, drawn over the run's marks on their nodes. */
    outcomes?: FiringOutcomeState[];
    remove?: boolean;
}

export namespace ExecutionStatesFeedbackAction {
    export const KIND = 'dialogram.executionStatesFeedback';

    export function create(
        states: readonly ExecutionNodeState[],
        remove = false,
        firingOutcomes: readonly FiringOutcomeState[] = []
    ): ExecutionStatesFeedbackAction {
        return {
            kind: KIND,
            states: [...states],
            ...(firingOutcomes.length > 0 ? { outcomes: firingOutcomes.map(o => ({ instancePath: [...o.instancePath], status: o.status })) } : {}),
            ...(remove ? { remove: true } : {})
        };
    }
}

/** A model element as far as painting goes: its id, its producer's id, its classes, its children. */
interface PaintableElement {
    id: string;
    args?: Record<string, unknown>;
    cssClasses?: string[];
    children?: readonly PaintableElement[];
}

/** The classes the states put on each element, so taking them off leaves a run's own. */
const paintedBy = new WeakMap<object, Set<string>>();

/** The run's marks an outcome took off each element (classes, and args with their values), to give back. */
const takenBy = new WeakMap<object, { classes: string[]; args: Record<string, unknown> }>();

/** The view's instance path from the run's root: the server's, else the trail's from its root. */
function runViewPathOf(root: PaintableElement): string[] {
    const args = root.args ?? {};
    const given = args['wf:runViewPath'];
    if (Array.isArray(given)) {
        return given.filter((part): part is string => typeof part === 'string');
    }
    try {
        const raw = args['wf:navTrail'];
        const trail = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return Array.isArray(trail)
            ? trailInstancePath(trail.filter((crumb: any) => crumb && typeof crumb.workflowName === 'string'))
            : [];
    } catch {
        return [];
    }
}

/**
 * Draw each firing's outcome on the node of `root`'s view its instance is in
 * (`remove`: take it off, and give back what it took). See the module's note.
 */
function applyFiringOutcomes(root: PaintableElement, firingOutcomes: readonly FiringOutcomeState[], remove: boolean, changed: string[]): void {
    const viewPath = runViewPathOf(root);
    const classOf = new Map<string, string>();
    for (const outcome of firingOutcomes) {
        const name = nodeInView(outcome.instancePath, viewPath);
        const cssClass = statusClass(outcome.status);
        if (name !== undefined && cssClass) {
            classOf.set(name, cssClass);
        }
    }
    if (classOf.size === 0) {
        return;
    }
    const visit = (element: PaintableElement): void => {
        const frame = (element as { type?: string }).type === WorkflowDiagramTypes.NODE_GROUP;
        const args = element.args;
        const names = frame ? [] : [element.id, args?.[WorkflowDiagramMetadata.ENTITY_NAME], args?.[WorkflowDiagramMetadata.GRAPH_NODE_ID]];
        const name = names.find((n): n is string => typeof n === 'string' && classOf.has(n));
        if (name !== undefined) {
            const own = classOf.get(name)!;
            const ownArg = EXECUTION_STATUS_ARG[own];
            const classes = element.cssClasses ?? [];
            const painted = paintedBy.get(element) ?? new Set<string>();
            if (remove) {
                const taken = takenBy.get(element);
                let next = painted.delete(own) ? classes.filter(c => c !== own) : classes;
                if (painted.has(`arg:${ownArg}`)) {
                    painted.delete(`arg:${ownArg}`);
                    if (element.args) {
                        delete element.args[ownArg];
                    }
                }
                if (taken) {
                    next = [...next, ...taken.classes.filter(c => !next.includes(c))];
                    element.args = { ...(element.args ?? {}), ...taken.args };
                    takenBy.delete(element);
                }
                element.cssClasses = next;
            } else {
                const taken = takenBy.get(element) ?? { classes: [], args: {} };
                const marks = Object.keys(EXECUTION_STATUS_ARG).filter(c => c !== own);
                taken.classes.push(...classes.filter(c => marks.includes(c) && !taken.classes.includes(c)));
                let next = classes.filter(c => !marks.includes(c));
                for (const mark of marks) {
                    const arg = EXECUTION_STATUS_ARG[mark];
                    if (element.args && arg in element.args) {
                        taken.args[arg] = element.args[arg];
                        delete element.args[arg];
                    }
                }
                if (taken.classes.length > 0 || Object.keys(taken.args).length > 0) {
                    takenBy.set(element, taken);
                }
                if (!next.includes(own)) {
                    next = [...next, own];
                    painted.add(own);
                }
                element.args = element.args ?? {};
                if (element.args[ownArg] !== true) {
                    element.args[ownArg] = true;
                    painted.add(`arg:${ownArg}`);
                }
                paintedBy.set(element, painted);
                element.cssClasses = next;
            }
            changed.push(element.id);
        }
        for (const child of element.children ?? []) {
            visit(child);
        }
    };
    visit(root);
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
    firingOutcomes: readonly FiringOutcomeState[] = []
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
        applyExecutionStates(context.root as unknown as PaintableElement, this.action.states, this.action.remove === true, this.action.outcomes ?? []);
        return context.root;
    }
}
