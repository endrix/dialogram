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
import {
    ReversibleMultiWorkspaceEditCommand,
    type ReversibleMultiWorkspaceEditCommandOptions
} from '@dialogram/diagram-server/operations/reversible-multi-workspace-edit-command';
import type { ApplyPhase } from '@dialogram/diagram-server/operations/reversible-workspace-edit-command';
import type { CommandShownAlready } from '@dialogram/diagram-server/server/command-stack';
import type { RecordedPlace } from '@dialogram/diagram-server/server/recorded-place';
import { groupIdsOf } from '@dialogram/shared';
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
     * Save the place of what the edit writes (`recordPlace`), just before the
     * producer is asked: the diagram is drawn from it as soon as the file is
     * written. It is put back when the producer refuses, and goes with the
     * edit's undo and redo.
     */
    place?: () => Promise<RecordedPlace | undefined>;
    /**
     * The view shows already what the edit does (a node stays where it was
     * dropped): once the producer has written it, the model as it was is not
     * sent before what was written is drawn (`showsWhatItWrote`).
     */
    shownAlready?: boolean;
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

/**
 * The command, with the place saved for what it writes put back, or saved
 * again, before its undo or redo writes the file: the diagram is drawn again
 * from both as soon as the file is written. One that did nothing leaves the
 * place as it was.
 */
class ProducerWriteCommand extends ReversibleMultiWorkspaceEditCommand implements CommandShownAlready {
    constructor(
        options: ReversibleMultiWorkspaceEditCommandOptions,
        private readonly placed: () => RecordedPlace | undefined,
        private readonly shownAlready: boolean
    ) {
        super(options);
    }

    showsWhatItWrote(): boolean {
        return this.shownAlready && !this.changedNothing();
    }

    override async undo(): Promise<void> {
        await this.placed()?.undo();
        await super.undo();
        if (this.refused()) {
            await this.placed()?.redo();
        }
    }

    override async redo(): Promise<void> {
        await this.placed()?.redo();
        await super.redo();
        if (this.refused()) {
            await this.placed()?.undo();
        }
    }
}

/** A command that has the producer write the edit `options.request` names. */
export function producerWriteCommand(options: ProducerWriteOptions): ReversibleMultiWorkspaceEditCommand {
    let snapshots: Snapshot[] = [];
    let placed: RecordedPlace | undefined;
    return new ProducerWriteCommand({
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
            placed = await options.place?.();
            let written = false;
            try {
                written = await sendSidecarEdit(options.sidecar, asked.fileUri, asked.payload, options.failed, options.outcome,
                    answer => placed?.written?.(groupIdsOf(answer).made));
            } finally {
                if (!written) {
                    await placed?.undo();
                }
            }
            if (!written) {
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
            if (changed.length === 0 && options.shownAlready) {
                // Nothing will be drawn: what was moved goes back, and so does its place.
                await placed?.undo();
            }
            snapshots = changed.length > 0 ? changed : all;
            return snapshots.map(each => ({ uri: each.uri, edits: [new vscode.TextEdit(new vscode.Range(0, 0, 0, 0), '')] }));
        }
    }, () => placed, options.shownAlready === true);
}
