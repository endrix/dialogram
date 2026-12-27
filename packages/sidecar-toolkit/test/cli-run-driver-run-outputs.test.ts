/**
 * The chat's word on a finished run lists its outputs: every file and folder
 * of the run's folder but the run's own records (`run.`, a hidden name, the
 * entries the product names its own). A folder output is listed as the file
 * the product's open rule names in its place, as an open of it opens.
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

/** A run's folder: its records, a kept folder of intermediates, a file output, a folder output with one report, one with two files. */
function runFolder(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-outputs-'));
    tempDirs.push(dir);
    for (const name of ['run.wf-run.json', 'run.wf-queues.json', '.lock']) {
        fs.writeFileSync(path.join(dir, name), '{}');
    }
    fs.mkdirSync(path.join(dir, 'work'));
    fs.writeFileSync(path.join(dir, 'work', 'a.png'), '');
    fs.writeFileSync(path.join(dir, 'picture.png'), '');
    fs.mkdirSync(path.join(dir, 'report'));
    fs.writeFileSync(path.join(dir, 'report', 'Report.md'), '# r');
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', '0.png'), '');
    fs.writeFileSync(path.join(dir, 'frames', '1.png'), '');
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

it('lists every file and folder of the run but its own records, a folder as the file the open rule names', async () => {
    const dir = runFolder();
    const said: string = await driver({ openTargetOf: oneFile, runOwnEntries: ['work'] }).describeRunEnd({ kind: 'finished', runDir: dir }, 'top', 1000);
    expect(said).toBe([
        'The run of top finished. Its outputs, one file or folder per workflow output:',
        `- ${path.join(dir, 'frames')}${path.sep}`,
        `- ${path.join(dir, 'picture.png')}`,
        `- ${path.join(dir, 'report', 'Report.md')}`
    ].join('\n'));
});

it('lists a folder as the folder where the product has no rule, and the product\'s own entries where it names none', async () => {
    const dir = runFolder();
    const said: string = await driver({}).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    expect(said.split('\n').slice(1)).toEqual([
        `- ${path.join(dir, 'frames')}${path.sep}`,
        `- ${path.join(dir, 'picture.png')}`,
        `- ${path.join(dir, 'report')}${path.sep}`,
        `- ${path.join(dir, 'work')}${path.sep}`
    ]);
});

it('lists the folder where the rule fails, names anything but a file, or does not answer', async () => {
    const dir = runFolder();
    for (const rule of [async () => { throw new Error('no'); }, async () => 'https://example.invalid/Report.md']) {
        const said: string = await driver({ openTargetOf: rule, runOwnEntries: ['work'] }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
        expect(said).toContain(`- ${path.join(dir, 'report')}${path.sep}`);
    }
});

it('lists the folder where the rule never answers, once its wait is past', async () => {
    const dir = runFolder();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        let asked = 0;
        const rule = () => {
            asked += 1;
            return new Promise<string>(() => undefined);
        };
        const said = driver({ openTargetOf: rule, runOwnEntries: ['work'] }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
        // The rule is asked of each folder output; the wait for its answer is the one timer.
        while (asked < 2) {
            await new Promise(resolve => setImmediate(resolve));
        }
        await vi.advanceTimersByTimeAsync(3000);
        const text: string = await said;
        expect(text).toContain(`- ${path.join(dir, 'report')}${path.sep}`);
        expect(text).toContain(`- ${path.join(dir, 'frames')}${path.sep}`);
    } finally {
        vi.useRealTimers();
    }
});

it('says the run made no output where its folder holds only its own records', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-outputs-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'run.wf-run.json'), '{}');
    fs.mkdirSync(path.join(dir, 'work'));
    const said: string = await driver({ runOwnEntries: ['work'] }).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    expect(said).toBe(`The run finished, but made no output: an input without a token, or a node that never fired. Its records are in ${dir}.`);
});
