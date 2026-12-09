import { injectable } from 'inversify';

/** Cheap, permanent breadcrumb gate (WORKFLOW_DIAGRAM_DEBUG=1) for the agent auto-layout chain. */
function debugEnabled(): boolean {
    return process.env.WORKFLOW_DIAGRAM_DEBUG === '1';
}

/**
 * Per-session flag: an agent-dispatched (headless) structural edit — a create-node or a
 * create-edge issued through the MCP tool surface — is awaiting an automatic layout.
 *
 * The MCP tool handlers raise the flag the moment they dispatch the mutating operation. The
 * source rewrite lands, the host reloads the model (told by the command stack that the producer
 * wrote the file, or by its file watcher; see out-of-band-writes.ts), and the model-submission handler
 * consumes the flag on the first submit AFTER that reload to run a full boundary-flow layout — so
 * agent-added nodes never sit at their parked default positions and agent-added edges relayout
 * the graph. Palette / webview edits never raise the flag, so their placement path is untouched.
 *
 * Reload-generation gating (the real 0.6.0 regression fix). Dispatching the mutating operation
 * ALSO triggers an immediate post-operation model submit (GLSP `OperationActionHandler` re-submits
 * after every operation) — and, under client layout, that submit completes through a
 * ComputedBounds round-trip. That post-op submit runs on the CURRENT, not-yet-reloaded model
 * (the create rewrote the source out-of-band; the model only re-sources on the later watcher
 * reload). A naive boolean flag is therefore consumed by that premature post-op submit, against a
 * model that does not yet contain the new node/edge, and the real reload — the one that actually
 * carries the agent's edit — finds the flag already lowered and skips the layout. The node lands
 * but nothing lays out (exactly the smoke symptom).
 *
 * So the flag is armed against the load generation at raise time and only reads as pending once a
 * LATER source reload has advanced the generation. {@link noteSourceReloaded} (called from
 * {@link WorkflowSourceModelStorage.loadSourceModel}) bumps the generation; a submit with no
 * intervening reload — the post-op submit — sees `loadGeneration === markedGeneration` and cannot
 * consume it. The reload that carries the edit bumps the generation, so the reload's own
 * submit consumes it and runs boundary-flow.
 *
 * Bound `toSelf().inSingletonScope()` in the per-session container, so one open diagram's agent
 * edit never triggers another open diagram's relayout.
 *
 * Nodes made alone. A `create-nodes` says which nodes it made. While making nodes is all the
 * edits armed did, {@link nodesMadeAlone} names them: the submit gives such nodes, when no edge
 * ends on one, a free place and leaves the rest of the diagram where it is, rather than laying
 * the whole diagram out (see `WorkflowModelSubmissionHandler`). Any other edit (an edge, a
 * delete) owes the full layout, as before.
 */
@injectable()
export class AgentStructuralEditSignal {
    /** Load generation at which a structural edit was last marked; `undefined` when none is armed. */
    private markedGeneration: number | undefined = undefined;

    /** Monotonic count of source reloads observed this session. */
    private loadGeneration = 0;

    /** The names of the nodes the armed edits made. */
    private madeNodes = new Set<string>();

    /** Whether an armed edit did more than make nodes: an edge, a delete, a create that named none. */
    private otherEdit = false;

    /**
     * Raise the flag: an agent structural edit now awaits auto-layout on the NEXT reload's submit.
     *
     * @param madeNodes the names of the nodes the edit made, when making them is all it did
     *        (`create-nodes`); left out for any other edit
     */
    markPending(madeNodes?: readonly string[]): void {
        if (this.markedGeneration === undefined) {
            this.madeNodes = new Set();
            this.otherEdit = false;
        }
        this.markedGeneration = this.loadGeneration;
        if (madeNodes && madeNodes.length > 0) {
            madeNodes.forEach(name => this.madeNodes.add(name));
        } else {
            this.otherEdit = true;
        }
        if (debugEnabled()) {
            // eslint-disable-next-line no-console
            console.log(`[agent-auto-layout] signal RAISED (armed at loadGen=${this.loadGeneration})`);
        }
    }

    /**
     * Record that the source model was (re)loaded. A structural edit only becomes consumable once
     * at least one reload has happened AFTER it was marked — this is what stops the premature
     * post-operation submit (which reloads nothing) from consuming the flag before the real reload.
     */
    noteSourceReloaded(): void {
        this.loadGeneration += 1;
        if (debugEnabled() && this.markedGeneration !== undefined) {
            // eslint-disable-next-line no-console
            console.log(`[agent-auto-layout] source RELOADED (loadGen=${this.loadGeneration}, armed at ${this.markedGeneration}, nowPending=${this.isPending()})`);
        }
    }

    /**
     * True while an agent structural edit awaits auto-layout AND a reload has occurred since it was
     * marked. A marked-but-not-yet-reloaded edit reads as not pending, so a post-op submit skips it.
     */
    isPending(): boolean {
        return this.markedGeneration !== undefined && this.loadGeneration > this.markedGeneration;
    }

    /**
     * The names of the nodes the pending edits made, when making nodes is all they did; nothing
     * when no edit is pending, or when one did more.
     */
    nodesMadeAlone(): ReadonlySet<string> | undefined {
        return this.isPending() && !this.otherEdit && this.madeNodes.size > 0 ? new Set(this.madeNodes) : undefined;
    }

    /** Read-and-clear: returns whether a relayout was owed (and reload-confirmed), then lowers the flag. */
    consumePending(): boolean {
        const pending = this.isPending();
        if (pending) {
            this.markedGeneration = undefined;
            this.madeNodes = new Set();
            this.otherEdit = false;
            if (debugEnabled()) {
                // eslint-disable-next-line no-console
                console.log(`[agent-auto-layout] signal CONSUMED at loadGen=${this.loadGeneration}`);
            }
        }
        return pending;
    }
}
