/**
 * An edit the producer writes itself, into one file or several, as one entry
 * on the undo stack.
 *
 * The producer rewrites its sources out of band: nothing is left for the
 * editor to apply, and what a file held before is gone by the time the
 * command could look. So each file the edit may write is read before the
 * producer is asked and after it answers, and undo puts back what the file
 * held: the file the producer is sent (`fileUri`), which need not be the
 * diagram's (an instance's ports are its class's, in the class's file), and
 * the others it may write too (`alsoWrites`: the diagram's own, whose
 * connections follow a port renamed in its class).
 *
 * A refusal says why (the producer's reason, or `failed`) and leaves nothing
 * on the undo stack; so does an edit that wrote nothing.
 */
import * as vscode from 'vscode';
import { ReversibleMultiWorkspaceEditCommand } from '@dialogram/diagram-server/operations/reversible-multi-workspace-edit-command';
import type { ApplyPhase } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import { readAuthoritativeSourceText } from './authoritative-source-text';
import type { SidecarInvoker } from './sidecar-invoker';
import { sendSidecarEdit, type EditOutcomeReport } from './sidecar-edit';

/** What the producer is asked to write, and where. */
export interface ProducerWrite {
    /** The file the producer is sent the op for. */
    fileUri: string;
    /** Other files the op may write. */
    alsoWrites?: string[];
    payload: { op: string; args: Record<string, unknown> };
}

export interface ProducerWriteOptions {
    label: string;
    sidecar: Pick<SidecarInvoker, 'sendSidecarOpDetailed'>;
    /** What to ask, worked out when the command runs; nothing: there is nothing to ask. */
    request: () => ProducerWrite | undefined | Promise<ProducerWrite | undefined>;
    /** Said when the producer refuses with no reason of its own. */
    failed: string;
    afterApply?: (phase: ApplyPhase) => void | Promise<void>;
    /**
     * Where the producer's answer goes, when the one who asked says it
     * itself: then neither its refusal nor its warnings are said in a
     * notification (see sidecar-edit.ts).
     */
    outcome?: EditOutcomeReport;
}

type Snapshot = { uri: vscode.Uri; beforeText: string; afterText: string };

/**
 * A file as it is on disk, which is what the producer reads and writes; ''
 * for one not there (yet); nothing for one that cannot be read. Not the
 * editor's buffer: after an earlier edit written out of band it may not have
 * caught up, and an unsaved change in it is not what the producer edits.
 */
async function textOf(uri: vscode.Uri): Promise<string | undefined> {
    try {
        return await readAuthoritativeSourceText(uri);
    } catch (error) {
        return (error as { code?: string } | undefined)?.code === 'ENOENT' ? '' : undefined;
    }
}

/** A command that has the producer write the edit `options.request` names. */
export function producerWriteCommand(options: ProducerWriteOptions): ReversibleMultiWorkspaceEditCommand {
    let snapshots: Snapshot[] = [];
    return new ReversibleMultiWorkspaceEditCommand({
        label: options.label,
        afterApply: options.afterApply,
        outOfBandSnapshots: () => snapshots,
        computeEdits: async () => {
            snapshots = [];
            const asked = await options.request();
            if (!asked) {
                return undefined;
            }
            const uris = [...new Map(
                [asked.fileUri, ...(asked.alsoWrites ?? [])].map(each => {
                    const uri = vscode.Uri.parse(each);
                    return [uri.toString(), uri] as const;
                })
            ).values()];
            const before = await Promise.all(uris.map(textOf));
            // A file that cannot be read could not be put back: nothing is asked.
            const unreadable = uris.find((_uri, at) => before[at] === undefined);
            if (unreadable) {
                const said = `${unreadable.fsPath || unreadable.toString()} cannot be read: nothing was changed.`;
                if (options.outcome) {
                    options.outcome({ ok: false, message: said, warnings: [] });
                } else {
                    void vscode.window.showWarningMessage(said);
                }
                return undefined;
            }
            if (!await sendSidecarEdit(options.sidecar, asked.fileUri, asked.payload, options.failed, options.outcome)) {
                return undefined;
            }
            const all: Snapshot[] = [];
            for (const [at, uri] of uris.entries()) {
                const after = await textOf(uri);
                if (after === undefined) {
                    void vscode.window.showWarningMessage(`${uri.fsPath || uri.toString()} was written but cannot be read back: undo will not put it back.`);
                }
                all.push({ uri, beforeText: before[at]!, afterText: after ?? before[at]! });
            }
            // The files the producer changed; each as it was when it changed
            // none, which the command then counts as changing nothing.
            const changed = all.filter(each => each.beforeText !== each.afterText);
            snapshots = changed.length > 0 ? changed : all;
            return snapshots.map(each => ({ uri: each.uri, edits: [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')] }));
        }
    });
}
