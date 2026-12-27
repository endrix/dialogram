/**
 * The chat's word on a finished run lists what the run gave for the
 * workflow's outputs, as the run's record says it (`run.wf-run.json`'s
 * `outputs`, each port with its values): each value that is a file or a
 * folder that is there, with its port, a folder as the file the product's
 * open rule names in its place, as an open of it opens. A record without
 * `outputs` (another producer's) is read as before: the files at the top
 * of the run's folder but its `run.` records.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { CliRunDriver, type CliRunDriverConfig } from '../src/cli-run-driver';

const tempDirs: string[] = [];
afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/**
 * A run's folder as the runtime leaves it: its records, a file output copied
 * to its top, a folder output left where its task made it under `work`
 * (one report in it), a folder of frames, and the intermediates in `work`.
 * `outputs` is the record's field, or none.
 */
function runFolder(outputs?: (dir: string) => unknown): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-outputs-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'run.wf-queues.json'), '{}');
    fs.writeFileSync(path.join(dir, '.lock'), '');
    fs.mkdirSync(path.join(dir, 'work', 'made', 'report'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'work', 'a.png'), '');
    fs.writeFileSync(path.join(dir, 'work', 'made', 'report', 'Report.md'), '# r');
    fs.writeFileSync(path.join(dir, 'Pair.png'), '');
    fs.writeFileSync(path.join(dir, 'Second.png'), '');
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', '0.png'), '');
    fs.writeFileSync(path.join(dir, 'frames', '1.png'), '');
    const record = outputs ? { status: 'finished', outputs: outputs(dir) } : { status: 'finished' };
    fs.writeFileSync(path.join(dir, 'run.wf-run.json'), JSON.stringify(record));
    return dir;
}

function driver(more: Partial<CliRunDriverConfig>): any {
    return new CliRunDriver({
        settingsNamespace: 'outputs', customEditorViewType: 'outputs.diagram',
        cliCommandSettingKey: 'cliCommand', cliCommandDefault: 'fake-cli', cliPythonModule: undefined,
        runOutputDirSettingKey: 'runOutputDir', liveExecutionGlowSettingKey: 'liveExecutionGlow',
        agentToolsSettingKey: 'agentTools', agentToolAuthSettingKey: 'agentToolAuth',
        agentToolPolicySettingKey: 'agentToolPolicy', agentToolTimeoutMsSettingKey: 'agentToolTimeoutMs',
        agentToolRegistrySettingKey: 'agentToolRegistry', agentMcpBridgeCmdSettingKey: 'agentMcpBridgeCmd',
        runWorkflowCommandId: 'outputs.run', stopWorkflowCommandId: 'outputs.stop',
        agentToolConfigCommands: { set: 'outputs.set', get: 'outputs.get' },
        overrideState: { get: () => undefined, update: () => Promise.resolve() },
        elicitSocket: false,
        ...more
    } as CliRunDriverConfig, { overlay: { publish: () => {}, emitEvents: () => {} }, requestRefresh: () => {}, output: { show: () => {}, append: () => {}, appendLine: () => {} } } as any);
}

/** The product's rule: a folder that holds one file opens as that file. */
const oneFile = async (uri: string): Promise<string | undefined> => {
    const folder = vscode.Uri.parse(uri).fsPath;
    const files = fs.readdirSync(folder);
    return files.length === 1 ? vscode.Uri.file(path.join(folder, files[0])).toString() : undefined;
};

it('lists the record\'s outputs port by port, a folder under `work` as the file the open rule names', async () => {
    const dir = runFolder(d => ({ Pair: [path.join(d, 'Pair.png')], Report: [path.join(d, 'work', 'made', 'report')] }));
    const said: string = await driver({ openTargetOf: oneFile }).describeRunEnd({ kind: 'finished', runDir: dir }, 'top', 1000);
    expect(said).toBe([
        'The run of top finished. Its outputs:',
        `- Pair: ${path.join(dir, 'Pair.png')}`,
        `- Report: ${path.join(dir, 'work', 'made', 'report', 'Report.md')}`
    ].join('\n'));
});

it('lists each value of a port that gave two, and a folder as the folder where the rule names none', async () => {
    const dir = runFolder(d => ({ Shots: [path.join(d, 'Pair.png'), path.join(d, 'Second.png')], Frames: [path.join(d, 'frames')] }));
    const said: string = await driver({ openTargetOf: oneFile }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    expect(said.split('\n').slice(1)).toEqual([
        `- Shots: ${path.join(dir, 'Pair.png')}`,
        `- Shots: ${path.join(dir, 'Second.png')}`,
        `- Frames: ${path.join(dir, 'frames')}${path.sep}`
    ]);
});

it('leaves out a value that is no path or a path that is gone, and says no output where nothing is left', async () => {
    const dir = runFolder(d => ({ Note: ['a fox in snow', 'Pair.png', 3], Pair: [path.join(d, 'gone.png')], Report: [path.join(d, 'work', 'made', 'report')] }));
    const said: string = await driver({}).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    expect(said.split('\n').slice(1)).toEqual([`- Report: ${path.join(dir, 'work', 'made', 'report')}${path.sep}`]);

    const none = runFolder(d => ({ Note: ['a fox in snow'], Pair: [path.join(d, 'gone.png')] }));
    expect(await driver({}).describeRunEnd({ kind: 'finished', runDir: none }, undefined, 1000))
        .toBe(`The run finished, but made no output: an input without a token, or a node that never fired. Its records are in ${none}.`);
    const empty = runFolder(() => ({}));
    expect(await driver({}).describeRunEnd({ kind: 'finished', runDir: empty }, undefined, 1000)).toMatch(/made no output/);
});

it('lists the files at the top of the run\'s folder where its record has no `outputs`', async () => {
    const dir = runFolder();
    const said: string = await driver({ openTargetOf: oneFile }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    expect(said.split('\n').slice(1)).toEqual([
        `- ${path.join(dir, '.lock')}`,
        `- ${path.join(dir, 'Pair.png')}`,
        `- ${path.join(dir, 'Second.png')}`
    ]);
});

it('lists the folder where the rule fails, names anything but a file, or does not answer', async () => {
    const dir = runFolder(d => ({ Report: [path.join(d, 'work', 'made', 'report')] }));
    for (const rule of [async () => { throw new Error('no'); }, async () => 'https://example.invalid/Report.md']) {
        const said: string = await driver({ openTargetOf: rule }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
        expect(said).toContain(`- Report: ${path.join(dir, 'work', 'made', 'report')}${path.sep}`);
    }
});

it('lists the folder where the rule never answers, once its wait is past', async () => {
    const dir = runFolder(d => ({ Report: [path.join(d, 'work', 'made', 'report')], Frames: [path.join(d, 'frames')] }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        let asked = 0;
        const rule = () => {
            asked += 1;
            return new Promise<string>(() => undefined);
        };
        const said = driver({ openTargetOf: rule }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
        // The rule is asked of each folder output; the wait for its answer is the one timer.
        while (asked < 2) {
            await new Promise(resolve => setImmediate(resolve));
        }
        await vi.advanceTimersByTimeAsync(3000);
        const text: string = await said;
        expect(text).toContain(`- Report: ${path.join(dir, 'work', 'made', 'report')}${path.sep}`);
        expect(text).toContain(`- Frames: ${path.join(dir, 'frames')}${path.sep}`);
    } finally {
        vi.useRealTimers();
    }
});
