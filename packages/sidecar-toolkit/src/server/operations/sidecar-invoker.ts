import { ModelState } from '@eclipse-glsp/server';
import { inject, injectable, optional } from 'inversify';
import { AgentEditOutcomeSink } from '@dialogram/diagram-server/server/agent-edit-outcome';
import { groupsBeforeAnEdit } from '@dialogram/diagram-server/server/group-ids';
import { requestOnItsVersion } from '@dialogram/diagram-server/server/source-revisions';
import * as vscode from 'vscode';
import { editWarningsText } from '@dialogram/shared';
import { URI } from 'vscode-uri';
import { SidecarRuntimeService, type CreateNodeStrings, type CreateNodeBehavior, CreateNodeVariant, type CreateScopeVariant } from '../sidecar-runtime-config';
import { canonicalSidecarOp, parseCapabilitiesDiagnostic, type SidecarCapabilities, type SidecarEdgeRole } from '../../sidecar-capabilities';
import { invokeSidecar, type SidecarOpResult } from '../../sidecar-transport';

/** What one sidecar request came back as; the transport's result. */
export type SidecarInvocationResult = SidecarOpResult;

/** The producer's refusal of a request whose `expectedRevision` is not the version the file is. */
const CHANGED_SINCE = 'concurrent_source_modification';

/** What a sidecar answered when it was asked what it can do. */
export interface SidecarCapabilitiesAnswer {
    /** The answer, as the transport gave it. */
    result: SidecarInvocationResult;
    /** The ops and features in it; absent when the ask failed, or the answer lists no op. */
    capabilities?: SidecarCapabilities;
}

@injectable()
export class SidecarInvoker {
    /** What each sidecar command says it can do, asked once per session. */
    private readonly capabilitiesByCommand = new Map<string, Promise<SidecarCapabilitiesAnswer>>();

    /** Where an agent's diagram tool reads what its edits were answered (see AgentEditOutcomeSink). */
    @inject(AgentEditOutcomeSink)
    @optional()
    protected readonly editOutcomes?: AgentEditOutcomeSink;

    /** The view the edits are asked from, whose groups an answer may give other ids (group-ids.ts). */
    @inject(ModelState)
    @optional()
    protected readonly modelState?: ModelState;

    constructor(
        @inject(SidecarRuntimeService)
        private readonly runtimeProfile: SidecarRuntimeService
    ) {}

    settingsNamespace(): string {
        return this.runtimeProfile.settingsNamespace;
    }

    sidecarOp(opName: string): string {
        return this.runtimeProfile.sidecarOp(opName);
    }

    /** The bare, canonical name of an op of this product (`sidecar-capabilities.ts`). */
    canonicalOp(op: string): string {
        return canonicalSidecarOp(op, this.runtimeProfile.operationPrefixes);
    }

    rewriteSidecarOperation(operation: string): string {
        return this.runtimeProfile.rewriteSidecarOperation(operation);
    }

    sidecarCommand(scopeUri?: vscode.Uri): string {
        return this.runtimeProfile.getSidecarCommand(vscode, scopeUri);
    }

    cliCommand(scopeUri?: vscode.Uri): string {
        return this.runtimeProfile.getCliCommand(vscode, scopeUri);
    }

    undoLabelSuffix(): string {
        return this.runtimeProfile.undoLabelSuffix;
    }

    createNodeStrings(): CreateNodeStrings {
        return this.runtimeProfile.createNodeStrings;
    }

    createNodeBehavior(): CreateNodeBehavior {
        return this.runtimeProfile.createNodeBehavior;
    }

    createNodeVariants(): CreateNodeVariant[] {
        return this.runtimeProfile.createNodeVariants;
    }

    createScopeVariants(): CreateScopeVariant[] {
        return this.runtimeProfile.createScopeVariants;
    }

    operationKindCreateEntityPort(): string {
        return this.runtimeProfile.operationKinds.createEntityPort;
    }

    operationKindDeleteEntityPort(): string {
        return this.runtimeProfile.operationKinds.deleteEntityPort;
    }

    /**
     * Ask for an edit. What the sidecar says of an edit it wrote
     * (`result.warnings`) is said to the person here, once, in one
     * notification, unless the caller says it itself
     * (`warningsSaidByCaller`: a panel that hears the outcome).
     *
     * A request that names a group is sent with the version of the file its
     * id is of, where the producer says one (source-revisions.ts), and is
     * refused by the producer where the file is another by now. One that names
     * none is sent with it too, where the next may name one: only then is it
     * known which version this one makes. It is not refused for it: it is
     * asked again as it is. A request that only reads (`readsOnly`) is no edit,
     * and its answer says nothing of what an edit made.
     */
    async sendSidecarOpDetailed(
        sourceUri: string,
        payload: { op: string; args: Record<string, unknown> },
        options?: { warningsSaidByCaller?: boolean; readsOnly?: boolean }
    ): Promise<SidecarInvocationResult> {
        const answered = groupsBeforeAnEdit(this.modelState);
        const onItsVersion = options?.readsOnly ? undefined : requestOnItsVersion(this.modelState, URI.parse(sourceUri).fsPath, payload.args);
        let result = await this.invokeSidecar(sourceUri, onItsVersion ? { ...payload, args: onItsVersion.args } : payload);
        if (onItsVersion && !onItsVersion.namesAGroup && result.code === CHANGED_SINCE) {
            result = await this.invokeSidecar(sourceUri, payload);
        } else if (result.ok) {
            onItsVersion?.answered(result.response);
        }
        answered(result.ok ? result.response : undefined);
        this.editOutcomes?.record({ op: payload.op, ok: result.ok, ...(result.ok ? {} : { message: result.message }) });
        if (result.warnings && result.warnings.length > 0 && options?.warningsSaidByCaller !== true) {
            void vscode.window.showWarningMessage(editWarningsText(result.warnings));
        }
        return result;
    }

    async sendSidecarListDetailed(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<SidecarInvocationResult> {
        return this.invokeSidecar(sourceUri, payload);
    }

    async sendSidecarCapabilitiesDetailed(sourceUri: string): Promise<SidecarInvocationResult> {
        return this.invokeSidecar(sourceUri, {
            op: this.sidecarOp('getCapabilities'),
            args: {}
        });
    }

    /**
     * The kinds of edge the sidecar's `connect` can make
     * (`getCapabilities.edgeRoles`); nothing when it lists none. Asked once per
     * sidecar command for the session, not on every connect: each ask is a
     * process of its own, and what a sidecar offers does not change while it
     * is running. A failed ask is not kept, so the next one tries again.
     */
    async edgeRoles(sourceUri: string): Promise<SidecarEdgeRole[] | undefined> {
        const roles = (await this.capabilities(sourceUri))?.edgeRoles;
        return roles && roles.length > 0 ? roles : undefined;
    }

    /**
     * Whether the sidecar declares a feature (`getCapabilities.features`);
     * false when it declares none, or cannot be asked.
     */
    async hasFeature(sourceUri: string, feature: string): Promise<boolean> {
        return (await this.capabilities(sourceUri))?.features[feature] === true;
    }

    /**
     * Whether the sidecar lists `op` (its bare name) among the ops it does;
     * false when it lists none, or cannot be asked.
     */
    async supportsOp(sourceUri: string, op: string): Promise<boolean> {
        return (await this.capabilities(sourceUri))?.supportedOps.has(op) === true;
    }

    private async capabilities(sourceUri: string): Promise<SidecarCapabilities | undefined> {
        return (await this.askCapabilities(sourceUri)).capabilities;
    }

    /**
     * What the sidecar says it can do: asked once per sidecar command for the
     * session, not on every edit. Each ask is a process of its own, and what
     * a sidecar offers does not change while it is the same one. The answer
     * is kept under the command, so another command is asked anew, and not
     * past an op that failed, since the sidecar may be another one by then
     * ({@link invokeSidecar} forgets it). A failed ask is not kept either.
     *
     * `keptWillDo` says whether an answer given before is enough. When it is
     * not, the sidecar is asked again: it may have been updated since, so
     * nothing is refused on the word of an old answer.
     */
    async askCapabilities(
        sourceUri: string,
        keptWillDo: (capabilities: SidecarCapabilities | undefined) => boolean = () => true
    ): Promise<SidecarCapabilitiesAnswer> {
        const key = this.capabilitiesKey(sourceUri);
        const asked = this.capabilitiesByCommand.get(key);
        if (asked) {
            const kept = await asked;
            if (!kept.result.ok || keptWillDo(kept.capabilities)) {
                return kept;
            }
        }
        const pending: Promise<SidecarCapabilitiesAnswer> = this.sendSidecarCapabilitiesDetailed(sourceUri).then(result => {
            if (!result.ok || !result.response) {
                if (this.capabilitiesByCommand.get(key) === pending) {
                    this.capabilitiesByCommand.delete(key);
                }
                return { result };
            }
            const capabilities = parseCapabilitiesDiagnostic(result.response.diagnostic, this.runtimeProfile.operationPrefixes);
            return { result, ...(capabilities ? { capabilities } : {}) };
        });
        this.capabilitiesByCommand.set(key, pending);
        return pending;
    }

    /** The sidecar command an answer is kept under; the file's own when it has none. */
    private capabilitiesKey(sourceUri: string): string {
        try {
            return this.sidecarCommand(vscode.Uri.parse(sourceUri));
        } catch {
            return sourceUri;
        }
    }

    async sendSidecarOp(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<boolean> {
        const result = await this.invokeSidecar(sourceUri, payload);
        return result.ok;
    }

    async sendSidecarList(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<any | undefined> {
        const result = await this.invokeSidecar(sourceUri, payload);
        return result.ok ? result.response : undefined;
    }

    private async invokeSidecar(sourceUri: string, payload: { op: string; args: Record<string, unknown> }): Promise<SidecarInvocationResult> {
        let command: string;
        try {
            command = this.sidecarCommand(vscode.Uri.parse(sourceUri));
        } catch (error) {
            return { ok: false, message: error instanceof Error ? error.message : `Unable to start sidecar for ${payload.op}.` };
        }
        // Every diagram edit comes through here, and the caller awaits it inside a
        // workspace edit, so the transport always answers: a child that never
        // settles, or never starts, is a message, not a stranded edit.
        const result = await invokeSidecar({
            command,
            file: URI.parse(sourceUri).fsPath,
            op: this.rewriteSidecarOperation(payload.op),
            args: payload.args
        });
        // After a failure the sidecar may be another one: it did not start, it
        // died, or it does not know an op it listed, which each sidecar says
        // with a code of its own or none. What it can do is asked for again.
        if (!result.ok) {
            this.capabilitiesByCommand.delete(command);
        }
        return result;
    }
}
