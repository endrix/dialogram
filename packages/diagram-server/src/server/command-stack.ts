import { Command, CompoundCommand, CompoundOperationHandler, DefaultCommandStack, ModelState } from '@eclipse-glsp/server';
import type { CompoundOperation } from '@eclipse-glsp/protocol';
import { inject, injectable, optional } from 'inversify';
import { LayoutPersistenceService } from '../services/layout-persistence-service';
import { drawnLayoutOf, layoutWritten, putBackLayout, sameLayout, type DrawnLayout } from './drawn-layout';
import { idsAfter, idsUndone, layoutToCome, notedGroupIds, noteGroupIds, noteLayoutToCome, takeEditOfGroups, type EditOfGroups, type GroupIds } from './group-ids';
import { placesWritten } from './layout-snapshot';
import { noteSteps, stepsUndone, takeStepsOfTheEdit, type SourceStep } from './source-revisions';
import { OUT_OF_BAND_WRITE_SINK, type CommandThatWritesOutOfBand, type OutOfBandWrite, type OutOfBandWriteSink } from './out-of-band-writes';

/**
 * A command that can say, once executed, whether it changed anything. An
 * edit refused, or cancelled at a prompt, or one that came back to the text
 * it started from, changed nothing.
 */
export interface CommandThatMayChangeNothing extends Command {
    /** After `execute`: true when it changed nothing, so there is nothing to undo. */
    changedNothing(): boolean;
}

/**
 * Whether `command`, executed, says it changed nothing. One that cannot say
 * has changed something; GLSP's compound changed nothing when none of its
 * parts did.
 */
export function changedNothing(command: Command): boolean {
    const candidate = command as Partial<CommandThatMayChangeNothing>;
    if (typeof candidate.changedNothing === 'function') {
        return candidate.changedNothing() === true;
    }
    if (command instanceof CompoundCommand) {
        return partsOf(command).every(changedNothing);
    }
    return false;
}

/**
 * A command that can say, once executed, that it is one edit with the
 * command just before it on the stack (the routes asked for once a drop has
 * landed, with the drop): the two are undone and redone as one.
 */
export interface CommandThatMayJoin extends Command {
    joins(previous: Command): boolean;
}

/**
 * A command that can say, once undone or redone, that it did nothing: the
 * document had changed outside the diagram, which it said, or the edit was
 * refused. It is then still the edit to undo (or redo).
 */
export interface CommandThatMayRefuse extends Command {
    /** After `undo` or `redo`: true when it did nothing. */
    refused(): boolean;
}

/**
 * Whether `command`, undone or redone, did nothing. GLSP's compound did
 * nothing when every part that wrote did nothing; one that cannot say did
 * what it was asked.
 */
export function refused(command: Command | undefined): boolean {
    if (!command) {
        return false;
    }
    const candidate = command as Partial<CommandThatMayRefuse>;
    if (typeof candidate.refused === 'function') {
        return candidate.refused() === true;
    }
    if (command instanceof CompoundCommand) {
        const wrote = partsOf(command).filter(part => !changedNothing(part));
        return wrote.length > 0 && wrote.every(refused);
    }
    return false;
}

/** A command whose edit the view shows before it is made (a node stays where it was dropped). */
export interface CommandShownAlready extends Command {
    /**
     * After `execute`: true when it was written, and what was written is
     * about to be drawn. The model as it was, sent before that, would take
     * the node back to where it was dragged from for the time between.
     */
    showsWhatItWrote(): boolean;
}

/** Whether `command`, executed, is such an edit, or a compound with one in it. */
export function showsWhatItWrote(command: Command): boolean {
    return leavesOf(command).some(part => (part as Partial<CommandShownAlready>).showsWhatItWrote?.() === true);
}

/** Why `command`, undone or redone, did nothing, where it says (a layout change made in another view); one that says it itself (a refused edit of the source tells VS Code) says none. */
function refusalOf(command: Command): string | undefined {
    const parts = command instanceof CompoundCommand ? leavesOf(command) : [command];
    for (const part of parts) {
        const said = (part as { refusal?: () => string | undefined }).refusal?.();
        if (said) {
            return said;
        }
    }
    return undefined;
}

/** A command that edits a file in the editor, where VS Code's own undo (Edit > Undo) can take the edit back behind the stack. */
export interface CommandInTheEditor extends Command {
    /** The stack the command is in, alone or in a compound; set by the stack. */
    history?: Pick<WorkflowCommandStack, 'follow'>;
    /** The file, and the text undoing (redoing) the command gives it; none while it has no edit in the editor. */
    putsBack(phase: 'undo' | 'redo'): { uri: string; text: string } | undefined;
}

/** `command`, or the parts of a compound and of the compounds in it, in order. */
function leavesOf(command: Command): Command[] {
    return command instanceof CompoundCommand ? partsOf(command).flatMap(leavesOf) : [command];
}

/** The text undoing (redoing) `command` gives the one file it edited; none for edits in several files: no one text says that all are undone. */
function putsBack(command: Command, phase: 'undo' | 'redo'): string | undefined {
    const files = leavesOf(command).filter(part => !changedNothing(part))
        .map(part => (part as Partial<CommandInTheEditor>).putsBack?.(phase));
    const last = phase === 'undo' ? files[0] : files[files.length - 1];
    return files.every(file => file && file.uri === last?.uri) ? last?.text : undefined;
}

/**
 * The files `command`, executed, undone or redone, wrote out of band (its
 * producer, or its undo where the editor's copy lagged), each as it is now.
 * A compound's are its parts', a file two parts wrote as the last to run
 * left it: the first part, when the compound was `undone`, its parts undone
 * last first; and none when that part put it back in the editor and saved
 * it. One that cannot say wrote nothing out of band.
 */
export function outOfBandWrites(command: Command, undone = false): OutOfBandWrite[] {
    const byUri = new Map<string, OutOfBandWrite>();
    for (const { uri, text } of writesOf(command, undone)) {
        byUri.delete(uri);
        if (text !== undefined) {
            byUri.set(uri, { uri, text });
        }
    }
    return [...byUri.values()];
}

/** The files `command` wrote, in the order its parts ran: out of band with the `text` written, in the editor with none. */
function writesOf(command: Command, undone: boolean): Array<{ uri: string; text?: string }> {
    const candidate = command as Partial<CommandThatWritesOutOfBand>;
    if (typeof candidate.outOfBandWrites === 'function') {
        return [...(candidate.writtenInTheEditor?.() ?? []).map(uri => ({ uri })), ...candidate.outOfBandWrites()];
    }
    if (command instanceof CompoundCommand) {
        const parts = undone ? [...partsOf(command)].reverse() : partsOf(command);
        return parts.flatMap(part => writesOf(part, undone));
    }
    return [];
}

/** The parts of a compound command, in order (GLSP keeps them protected). */
function partsOf(command: CompoundCommand): Command[] {
    return (command as unknown as { commands: Command[] }).commands;
}

/**
 * GLSP's compound command, of parts that may change nothing. It changed
 * nothing when none of its parts did, so the stack keeps it only when one
 * wrote; and it can be undone when each part that changed something can.
 * GLSP's own asks that of every part, and a part that wrote nothing (one
 * operation of several that the producer refused) cannot be undone: the
 * whole would then keep Undo from the edits below it. Undoing a part that
 * changed nothing does nothing.
 */
export class CompoundCommandThatMayChangeNothing extends CompoundCommand implements CommandThatMayChangeNothing, CommandThatMayRefuse {
    private refusedLast = false;

    changedNothing(): boolean {
        return this.commands.every(changedNothing);
    }

    /** Whether the last undo or redo did nothing: a part refused, and the parts done before it were put back. */
    refused(): boolean {
        return this.refusedLast;
    }

    /**
     * Its parts undone last first, as GLSP's; but a part refused (its file
     * changed outside the diagram) stops the undo, and the parts already
     * undone are redone: the edit is undone whole or not at all, and the
     * stack keeps it as the edit to undo.
     */
    override async undo(): Promise<void> {
        this.refusedLast = await this.applyAll([...this.commands].reverse(), part => part.undo(), part => part.redo());
    }

    /** As `undo`, first part first. */
    override async redo(): Promise<void> {
        this.refusedLast = await this.applyAll(this.commands, part => part.redo(), part => part.undo());
    }

    /** `apply` to each of `parts` in turn; on one refused, `back` to those done, last done first. True when one refused. */
    private async applyAll(parts: Command[], apply: (part: Command) => unknown, back: (part: Command) => unknown): Promise<boolean> {
        const done: Command[] = [];
        try {
            for (const part of parts) {
                await apply(part);
                if (refused(part)) {
                    for (const each of done) {
                        await back(each);
                    }
                    return true;
                }
                done.unshift(part);
            }
        } catch (error) {
            for (const each of done) {
                await back(each);
            }
            throw error;
        }
        return false;
    }

    override canUndo(): boolean {
        return this.commands.every(command => changedNothing(command) || Command.canUndo(command));
    }
}

/**
 * GLSP's handler of several operations sent as one (a `CompoundOperation`),
 * making a {@link CompoundCommandThatMayChangeNothing} of their commands, so
 * one of them refused keeps neither the whole off the stack nor Undo from it.
 */
@injectable()
export class WorkflowCompoundOperationHandler extends CompoundOperationHandler {
    override async createCommand(operation: CompoundOperation): Promise<Command | undefined> {
        const command = await super.createCommand(operation);
        return command instanceof CompoundCommand ? new CompoundCommandThatMayChangeNothing(partsOf(command)) : command;
    }
}

/**
 * GLSP's command stack, but a command that changed nothing is not kept.
 *
 * GLSP puts every command an operation handler returns on the stack, after
 * executing it, whatever it did. One that wrote nothing cannot be undone,
 * and while it is on top, the stack cannot undo at all: Undo no longer
 * reaches the edits before it. A refusal is often only known once the
 * command has run (the program that writes the source answered no), too
 * late for a handler to return no command, so the stack decides, after
 * `execute`: a command that says it changed nothing (`changedNothing`)
 * leaves the stack as it was, the edits to redo included, and the
 * document's dirty state with it.
 *
 * A command whose producer wrote files itself is told to the host
 * ({@link OUT_OF_BAND_WRITE_SINK}), which reloads what they affect: nothing
 * else in VS Code saw the write. So is an undo or redo that wrote them on
 * disk, the editor's copy lagging them; one made in the editor is saved, and
 * the save reloads it.
 *
 * What a producer said of the new ids of its groups (group-ids.ts) is kept
 * with the command, and said the other way round when it is undone. So is the
 * layout of a drawing whose groups are edited, as it was drawn before the
 * edit: it goes back with the source, and comes again with it
 * (drawn-layout.ts). And so are the versions of the source it made, so that
 * an edit begun before the view is drawn again is made on the one there is
 * (source-revisions.ts).
 */
@injectable()
export class WorkflowCommandStack extends DefaultCommandStack {
    @inject(OUT_OF_BAND_WRITE_SINK)
    @optional()
    protected readonly outOfBandWriteSink?: OutOfBandWriteSink;

    @inject(ModelState)
    @optional()
    protected readonly modelState?: ModelState;

    @inject(LayoutPersistenceService)
    @optional()
    protected readonly layoutPersistence?: LayoutPersistenceService;

    /** What each command changed of the groups, and, once it was undone, the layout as it was drawn `after` it. */
    private readonly groups = new WeakMap<Command, EditOfGroups & { after?: DrawnLayout }>();
    /** The versions of the source each command made, one after the other (source-revisions.ts). */
    private readonly steps = new WeakMap<Command, SourceStep[]>();

    /** The command being executed, and whether VS Code took it back meanwhile. */
    private executing: Command | undefined;
    private takenBack = false;
    /** Why the last undo or redo did nothing, where its command says (`refusal`); taken once. */
    private saidNo: string | undefined;

    /** Why the last undo or redo did nothing, once, for the person who asked; none when it did what it was asked, or its command said why itself. */
    takeRefusal(): string | undefined {
        const said = this.saidNo;
        this.saidNo = undefined;
        return said;
    }

    override async execute(command: Command): Promise<void> {
        for (const part of leavesOf(command) as Array<Partial<CommandInTheEditor>>) {
            if (typeof part.putsBack === 'function') {
                part.history = this;
            }
        }
        this.executing = command;
        this.takenBack = false;
        takeEditOfGroups(this.modelState);
        takeStepsOfTheEdit(this.modelState);
        try {
            noteLayoutToCome(this.modelState, await layoutToCome(this.modelState, this.layoutPersistence));
            await command.execute();
        } catch (error) {
            this.handleError(error);
        } finally {
            this.executing = undefined;
            placesWritten(this.modelState);
        }
        const { toCome: _toCome, ...edit } = takeEditOfGroups(this.modelState);
        const steps = takeStepsOfTheEdit(this.modelState);
        if (changedNothing(command)) {
            // (A step refused puts back what the steps before it wrote.)
            noteGroupIds(this.modelState, idsUndone(edit.ids));
            noteSteps(this.modelState, stepsUndone(steps));
            return;
        }
        this.groups.set(command, edit);
        this.steps.set(command, steps);
        this.tellOutOfBandWrites(command);
        // The rest is DefaultCommandStack.execute's (GLSP 2.7): the edits to
        // redo go, the command goes on top, and a save made at a state no
        // longer reachable leaves the stack dirty for good.
        this.commands = this.commands.slice(0, this.top + 1);
        this.commands.push(command);
        ++this.top;
        if (this.saveIndex >= this.top) {
            this.saveIndex = -2;
        }
        if (this.takenBack) {
            --this.top;
            return;
        }
        // One edit with the one before it (the routes a drop asks for once
        // it has landed): one undo takes both back.
        const previous = this.commands[this.top - 1];
        if (previous && (command as Partial<CommandThatMayJoin>).joins?.(previous) === true) {
            const both = new CompoundCommandThatMayChangeNothing(previous, command);
            const first = this.groupsOf(previous);
            this.groups.set(both, { ids: idsAfter(first.ids, edit.ids), before: first.before ?? edit.before });
            this.steps.set(both, [...this.stepsOf(previous), ...steps]);
            this.commands.splice(this.top - 1, 2, both);
            --this.top;
            if (this.saveIndex >= this.top) {
                this.saveIndex = -2;
            }
        }
    }

    /**
     * VS Code's own undo or redo took `edit` back, or made it again. Where
     * the file now reads the text its entry puts back, the entry moves to
     * the other side. Else (one edit of a compound, an entry with others on
     * top) the stack stays as it is.
     */
    follow(edit: CommandInTheEditor, reads: (text: string) => boolean): void {
        const done = (entry: Command | undefined, phase: 'undo' | 'redo'): boolean => {
            const text = entry && leavesOf(entry).includes(edit) ? putsBack(entry, phase) : undefined;
            return text !== undefined && reads(text);
        };
        if (edit === this.executing) {
            // It is not in the stack yet.
            this.takenBack = done(edit, 'undo');
        } else if (done(this.commands[this.top], 'undo')) {
            --this.top;
        } else if (done(this.commands[this.top + 1], 'redo')) {
            ++this.top;
        }
    }

    private groupsOf(command: Command | undefined): EditOfGroups & { after?: DrawnLayout } {
        return (command && this.groups.get(command)) ?? { ids: new Map() };
    }

    private stepsOf(command: Command): SourceStep[] {
        return this.steps.get(command) ?? [];
    }

    /**
     * `turn`, an undo or a redo, which changes `ids` and brings the layout
     * `back`: noted before it writes the file, and taken back where it has
     * not `done` so.
     */
    private async withGroups(
        ids: GroupIds, back: DrawnLayout | undefined, now: DrawnLayout | undefined, turn: () => Promise<void>, done: () => boolean
    ): Promise<void> {
        noteGroupIds(this.modelState, ids);
        let putAway: (() => Promise<void>) | undefined;
        if (this.modelState && this.layoutPersistence && back && now) {
            try {
                const noted = notedGroupIds(this.modelState, back)?.ids;
                putAway = await putBackLayout(this.modelState, this.layoutPersistence, { ...back, ids: noted, written: undefined }, now, ids);
            } catch (error) {
                console.warn('[WorkflowCommandStack] the layout could not be put back with the source:', error);
            }
        }
        try {
            await turn();
        } finally {
            placesWritten(this.modelState);
            layoutWritten(this.modelState);
            if (!done()) {
                noteGroupIds(this.modelState, idsUndone(ids));
                await putAway?.();
            }
        }
    }

    /**
     * Tell the host what `command` (`undone`) wrote out of band. The edit is
     * made whatever the host does with it: a host that fails is logged.
     */
    private tellOutOfBandWrites(command: Command, undone = false): void {
        if (!this.outOfBandWriteSink) {
            return;
        }
        const writes = outOfBandWrites(command, undone);
        if (writes.length === 0) {
            return;
        }
        try {
            this.outOfBandWriteSink(writes);
        } catch (error) {
            console.warn('[WorkflowCommandStack] the host could not be told what the producer wrote:', error);
        }
    }

    /**
     * GLSP's undo moves down the stack before it undoes, whatever the undo
     * did. One refused (the document changed outside the diagram) did
     * nothing, and stays the edit to undo: moved past, it would be redone
     * on a text it was not made on, and every undo below it be refused in
     * turn, each finding the text of the one above. One that wrote out of
     * band is told to the host.
     */
    override async undo(): Promise<void> {
        const at = this.top;
        this.saidNo = undefined;
        const edit = this.groupsOf(this.commands[at]);
        const now = edit.before && drawnLayoutOf(this.modelState);
        // (Not drawn since the edit, the view has given nothing a new place;
        // another view shown has not this one's.)
        const moved = now !== undefined && now.drawing !== edit.before!.drawing && sameLayout(now, edit.before!);
        if (moved) {
            this.groups.set(this.commands[at], { ...edit, after: now });
        }
        await this.withGroups(idsUndone(edit.ids), moved ? edit.before : undefined, now, () => super.undo(),
            () => this.top === at - 1 && !refused(this.commands[at]));
        if (this.top !== at - 1) {
            return;
        }
        if (refused(this.commands[at])) {
            this.top = at;
            this.saidNo = refusalOf(this.commands[at]);
        } else {
            noteSteps(this.modelState, stepsUndone(this.stepsOf(this.commands[at])));
            this.tellOutOfBandWrites(this.commands[at], true);
        }
    }

    /** As `undo`: a redo refused stays the edit to redo. */
    override async redo(): Promise<void> {
        const at = this.top;
        this.saidNo = undefined;
        const edit = this.groupsOf(this.commands[at + 1]);
        const now = edit.after && drawnLayoutOf(this.modelState);
        await this.withGroups(edit.ids, now && sameLayout(now, edit.after!) ? edit.after : undefined, now, () => super.redo(),
            () => this.top === at + 1 && !refused(this.commands[at + 1]));
        if (this.top !== at + 1) {
            return;
        }
        if (refused(this.commands[at + 1])) {
            this.top = at;
            this.saidNo = refusalOf(this.commands[at + 1]);
        } else {
            noteSteps(this.modelState, this.stepsOf(this.commands[at + 1]));
            this.tellOutOfBandWrites(this.commands[at + 1]);
        }
    }
}
