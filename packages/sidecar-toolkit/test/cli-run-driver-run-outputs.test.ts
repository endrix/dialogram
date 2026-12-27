/**
 * The chat's word on a finished run lists what the run gave for the
 * workflow's outputs: first what the run's record says (`run.wf-run.json`'s
 * `outputs`, each port with its values), each value that is a file or a
 * folder that is there, with its port, a folder as the file the product's
 * open rule names in its place, as an open of it opens; then the files at
 * the top of the run's folder the record did not name (a value that is no
 * file is recorded as itself, and the runtime writes a file for it there).
 * "Made no output" only where both are empty. The list is bounded, and a
 * name cannot make a line of its own.
 */
import { execFileSync } from 'node:child_process';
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
 * A run's folder as the runtime leaves it: its records, the intermediates in
 * `work`, a folder output left where its task made it under `work` (one report
 * in it), a folder of frames, and at its top the files of `top`. `outputs` is
 * the record's field, or none.
 */
function runFolder(outputs?: (dir: string) => unknown, top: string[] = ['Pair.png']): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-outputs-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'run.wf-queues.json'), '{}');
    fs.mkdirSync(path.join(dir, 'work', 'made', 'report'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'work', 'a.png'), '');
    fs.writeFileSync(path.join(dir, 'work', 'made', 'report', 'Report.md'), '# r');
    fs.mkdirSync(path.join(dir, 'frames'));
    fs.writeFileSync(path.join(dir, 'frames', '0.png'), '');
    fs.writeFileSync(path.join(dir, 'frames', '1.png'), '');
    for (const name of top) {
        fs.writeFileSync(path.join(dir, name), '');
    }
    const record = outputs ? { status: 'finished', outputs: outputs(dir) } : { status: 'finished' };
    fs.writeFileSync(path.join(dir, 'run.wf-run.json'), JSON.stringify(record));
    return dir;
}

/** The summary's list, a line an entry; or its whole text where it lists none. */
async function listed(dir: string, more: Partial<CliRunDriverConfig> = {}): Promise<string[] | string> {
    const said: string = await driver(more).describeRunEnd({ kind: 'finished', runDir: dir }, undefined, 1000);
    return said.includes('\n') ? said.split('\n').slice(1) : said;
}

const NO_OUTPUT = (dir: string) => `The run finished, but made no output: an input without a token, or a node that never fired. Its records are in ${dir}.`;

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
    const dir = runFolder(d => ({ Shots: [path.join(d, 'Pair.png'), path.join(d, 'Second.png')], Frames: [path.join(d, 'frames')] }), ['Pair.png', 'Second.png']);
    expect(await listed(dir, { openTargetOf: oneFile })).toEqual([
        `- Shots: ${path.join(dir, 'Pair.png')}`,
        `- Shots: ${path.join(dir, 'Second.png')}`,
        `- Frames: ${path.join(dir, 'frames')}${path.sep}`
    ]);
});

it('lists the file the runtime wrote for a value port, never "made no output"', async () => {
    // `{"Out": [42]}`: the value itself in the record, `Out.json` at the top of the folder.
    const dir = runFolder(() => ({ Out: [42] }), ['Out.json']);
    expect(await listed(dir)).toEqual([`- ${path.join(dir, 'Out.json')}`]);
});

it('lists a port of paths and a value port together, nothing twice', async () => {
    const dir = runFolder(d => ({ Pair: [path.join(d, 'Pair.png')], Note: ['a fox in snow'] }), ['Pair.png', 'Note.json']);
    expect(await listed(dir)).toEqual([`- Pair: ${path.join(dir, 'Pair.png')}`, `- ${path.join(dir, 'Note.json')}`]);
});

it('says no output where every port is empty and the folder holds no file but its records', async () => {
    const dir = runFolder(() => ({ Out: [], Note: null }), []);
    expect(await listed(dir)).toBe(NO_OUTPUT(dir));
});

it('leaves out a value that is a relative path, a path that is gone, or an entry neither file nor folder', async () => {
    const dir = runFolder(d => {
        execFileSync('mkfifo', [path.join(d, 'work', 'pipe')]);
        return {
            // Relative to the process's own folder it names a file: still no path of the run's.
            Relative: [path.relative(process.cwd(), path.join(d, 'work', 'a.png'))],
            Gone: [path.join(d, 'gone.png')],
            Pipe: [path.join(d, 'work', 'pipe')]
        };
    }, []);
    expect(await listed(dir)).toBe(NO_OUTPUT(dir));
});

it('reads an `outputs` that is no object of ports as no record: the files at the top', async () => {
    const dir = runFolder(d => [path.join(d, 'Pair.png')]);
    expect(await listed(dir)).toEqual([`- ${path.join(dir, 'Pair.png')}`]);
});

it('lists the files at the top of the run\'s folder where its record has no `outputs`', async () => {
    const dir = runFolder(undefined, ['Pair.png', 'Second.png']);
    expect(await listed(dir, { openTargetOf: oneFile })).toEqual([`- ${path.join(dir, 'Pair.png')}`, `- ${path.join(dir, 'Second.png')}`]);
});

it('lists a few values of a port and a bounded whole, each cut said, and asks the rule only of the folders listed', async () => {
    const dir = runFolder(d => {
        const folders = Array.from({ length: 40 }, (_, i) => path.join(d, 'work', `f${i}`));
        folders.forEach(folder => fs.mkdirSync(folder));
        const ports: Record<string, string[]> = { Frames: folders };
        for (let p = 0; p < 7; p++) {
            ports[`P${p}`] = Array.from({ length: 5 }, () => path.join(d, 'Pair.png'));
        }
        return ports;
    });
    let asked = 0;
    const lines = await listed(dir, { openTargetOf: async () => { asked += 1; return undefined; } }) as string[];
    expect(asked).toBe(5);
    expect(lines.filter(line => line.startsWith('- Frames: ') && !line.includes('more'))).toHaveLength(5);
    expect(lines).toContain('- Frames: and 35 more');
    // 30 entries in all: Frames' 5 and five ports of 5; the sixth and seventh said as cut.
    expect(lines.filter(line => !line.includes('more'))).toHaveLength(30);
    expect(lines).toContain('- P5: and 5 more');
    expect(lines).toContain('- P6: and 5 more');
});

it('says a name\'s control characters escaped, so that it makes no line, and the root folder once', async () => {
    const dir = runFolder(d => {
        const forged = path.join(d, 'work', 'made\n- Forged: etc passwd');
        fs.mkdirSync(forged);
        return { Dir: [forged], Root: ['/'] };
    }, []);
    const lines = await listed(dir) as string[];
    expect(lines).toEqual([`- Dir: ${path.join(dir, 'work', 'made')}\\n- Forged: etc passwd${path.sep}`, '- Root: /']);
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
