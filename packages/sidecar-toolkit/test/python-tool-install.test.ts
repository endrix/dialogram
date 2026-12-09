/**
 * Installing a product's Python tool from PyPI, the part without VS Code: the
 * Python pip runs with, what pip is asked, where the commands land, and
 * whether the product's settings must name them.
 */
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import {
    SCRIPTS_DIRS_PROGRAM, checkArgs, chooseInterpreter, installedScriptsDir, isPythonInterpreter, listed, manualInstallCommand,
    onPath, parseScriptsDirs, pinnedRequirement, pipInstallArgs, scriptInterpreter, scriptPath, settingsChange, shebangInterpreter
} from '../src/python-tool-install';

describe('what pip installs', () => {
    it('is the tool of the product\'s own version, with its extras', () => {
        expect(pinnedRequirement('tool[extra]', '1.4.1')).toBe('tool[extra]==1.4.1');
        expect(pipInstallArgs('tool[extra]==1.4.1')).toEqual(['-m', 'pip', 'install', '--upgrade', 'tool[extra]==1.4.1']);
        expect(manualInstallCommand('tool[extra]==1.4.1')).toBe('python -m pip install --upgrade "tool[extra]==1.4.1"');
    });

    it('is the latest when the product\'s version is no release pip can pin', () => {
        expect(pinnedRequirement('tool[extra]', '1.0.0-beta.2')).toBe('tool[extra]');
        expect(pinnedRequirement('tool', '')).toBe('tool');
    });
});

describe('the Python pip runs with', () => {
    it('is the one picked with Choose another Python, first', () => {
        expect(chooseInterpreter({ chosen: '/opt/py/bin/python3', selected: '/p/.venv/bin/python', defaultInterpreterPath: '/usr/bin/python3.12', platform: 'linux' }))
            .toEqual({ command: '/opt/py/bin/python3', from: 'chosen' });
    });

    it('is the one the Python extension selected, without a pick', () => {
        expect(chooseInterpreter({ selected: '/p/.venv/bin/python', defaultInterpreterPath: '/usr/bin/python3.12', platform: 'linux' }))
            .toEqual({ command: '/p/.venv/bin/python', from: 'selected' });
    });

    it('is python.defaultInterpreterPath without it, unless that is the bare default or a variable', () => {
        expect(chooseInterpreter({ defaultInterpreterPath: '/usr/bin/python3.12', platform: 'linux' }).command).toBe('/usr/bin/python3.12');
        expect(chooseInterpreter({ defaultInterpreterPath: 'python', platform: 'linux' }).command).toBe('python3');
        expect(chooseInterpreter({ defaultInterpreterPath: '${workspaceFolder}/.venv/bin/python', platform: 'linux' }).command).toBe('python3');
    });

    it('is python3 on the PATH, python on Windows', () => {
        expect(chooseInterpreter({ platform: 'linux' })).toEqual({ command: 'python3', from: 'path' });
        expect(chooseInterpreter({ platform: 'win32' }).command).toBe('python');
    });
});

describe('the commands pip installs', () => {
    it('are in a scripts folder of the interpreter', () => {
        expect(scriptPath('/p/.venv/bin', 'tool', 'linux')).toBe('/p/.venv/bin/tool');
        expect(scriptPath('C:\\p\\.venv\\Scripts', 'tool-sidecar', 'win32')).toBe('C:\\p\\.venv\\Scripts\\tool-sidecar.exe');
    });

    it('are looked for in the interpreter\'s own folder, then in the user scheme\'s (pip\'s --user fallback)', () => {
        expect(parseScriptsDirs('/p/.venv/bin\n/home/me/.local/bin\n')).toEqual(['/p/.venv/bin', '/home/me/.local/bin']);
        expect(parseScriptsDirs('/usr/bin\r\n\r\n')).toEqual(['/usr/bin']);
    });

    it('are where a real python3 says, its own folder first', () => {
        let out: string;
        try {
            out = execFileSync('python3', ['-c', SCRIPTS_DIRS_PROGRAM], { encoding: 'utf8', timeout: 20_000 });
        } catch {
            return; // No python3 here: the parsing above is what this module adds.
        }
        const dirs = parseScriptsDirs(out);
        expect(dirs.length).toBeGreaterThanOrEqual(1);
        expect(dirs[0]).toBe(execFileSync('python3', ['-c', "import sysconfig; print(sysconfig.get_path('scripts'))"], { encoding: 'utf8' }).trim());
    });

    it('name their interpreter on their first line', () => {
        expect(shebangInterpreter('#!/p/.venv/bin/python')).toBe('/p/.venv/bin/python');
        expect(shebangInterpreter('#!/usr/bin/env python3')).toBe('python3');
        expect(shebangInterpreter('import sys')).toBeUndefined();
    });

    it('name it on their second line behind the /bin/sh trampoline pip writes for a path with spaces', () => {
        // The head pip wrote into a venv under "sp ace/v".
        const head = `#!/bin/sh\n'''exec' "/tmp/sp ace/v/bin/python" "$0" "$@"\n' '''`;
        expect(scriptInterpreter(head)).toBe('/tmp/sp ace/v/bin/python');
        expect(scriptInterpreter(`#!/bin/sh\n'''exec' /opt/long/python "$0" "$@"`)).toBe('/opt/long/python');
        expect(scriptInterpreter('#!/p/.venv/bin/python\nimport sys')).toBe('/p/.venv/bin/python');
        expect(scriptInterpreter('#!/bin/sh\necho hi')).toBeUndefined();
    });

    it('are found on the PATH as a shell finds them', () => {
        const present = new Set(['/b/tool', 'C:\\b\\tool.exe']);
        expect(onPath('tool', '/a:/b:/c', 'linux', file => present.has(file))).toBe('/b/tool');
        expect(onPath('tool', '/a', 'linux', file => present.has(file))).toBeUndefined();
        expect(onPath('tool', undefined, 'linux', () => true)).toBeUndefined();
        expect(onPath('tool', 'C:\\a;C:\\b', 'win32', file => present.has(file))).toBe('C:\\b\\tool.exe');
    });
});

describe('the settings that name the commands, after an install', () => {
    const installed = [
        { configured: 'tool', installed: '/p/.venv/bin/tool', setByHand: false },
        { configured: 'tool-sidecar', installed: '/p/.venv/bin/tool-sidecar', setByHand: false }
    ];
    const keys = (change: ReadonlyArray<{ installed: string }>) => change.map(command => command.installed);

    it('are written when they were left alone and the PATH does not find the installed tool', () => {
        expect(settingsChange({ commands: installed })).toEqual({ kind: 'write', change: installed });
        expect(settingsChange({ commands: installed, firstOnPath: '/usr/bin/tool' }).kind).toBe('write');
    });

    it('are kept when the PATH finds the installed tool, or when they name it already', () => {
        expect(settingsChange({ commands: installed, firstOnPath: '/p/.venv/bin/tool' })).toEqual({ kind: 'keep', change: [] });
        const named = installed.map(command => ({ ...command, configured: command.installed, setByHand: true }));
        expect(settingsChange({ commands: named })).toEqual({ kind: 'keep', change: [] });
    });

    it('are asked about when the person set one to another', () => {
        const other = [{ ...installed[0], configured: '/opt/other/tool', setByHand: true }, installed[1]];
        expect(settingsChange({ commands: other }).kind).toBe('ask');
        // Set by hand, the PATH finding the installed one is no answer: the setting wins over the PATH.
        expect(settingsChange({ commands: other, firstOnPath: '/p/.venv/bin/tool' }).kind).toBe('ask');
    });

    it('change only those that do not name the installed tool, and ask only for one set by hand to another', () => {
        // The first was set by hand to the installed tool: it is no reason to ask, and it is not written again.
        const mixed = [{ ...installed[0], configured: '/p/.venv/bin/tool', setByHand: true }, installed[1]];
        const answer = settingsChange({ commands: mixed });
        expect(answer.kind).toBe('write');
        expect(keys(answer.change)).toEqual(['/p/.venv/bin/tool-sidecar']);
    });

    it('are named in a list a sentence reads', () => {
        expect(listed(['a'])).toBe('a');
        expect(listed(['a', 'b'])).toBe('a and b');
        expect(listed(['a', 'b', 'c'], 'or')).toBe('a, b or c');
    });
});

describe('the module form of a tool, and the folder pip put it in', () => {
    it('checks a Python interpreter setting as a run starts it, with -m', () => {
        expect(isPythonInterpreter('/p/.venv/bin/python3.12')).toBe(true);
        expect(isPythonInterpreter('python')).toBe(true);
        expect(isPythonInterpreter('/p/.venv/bin/tool')).toBe(false);
        expect(checkArgs('/p/.venv/bin/python3', 'tool')).toEqual(['-m', 'tool', '--help']);
        expect(checkArgs('/p/.venv/bin/python3', undefined)).toEqual(['--help']);
        expect(checkArgs('/p/.venv/bin/tool', 'tool')).toEqual(['--help']);
    });

    it('takes the folder whose command pip wrote during the install over an older copy', () => {
        const started = 1_000_000;
        const own = { dir: '/usr/bin', modifiedMs: started - 86_400_000 };
        const user = { dir: '/home/u/.local/bin', modifiedMs: started + 5_000 };
        expect(installedScriptsDir([own, user], started)).toBe('/home/u/.local/bin');
        // Nothing written since the start (pip found it installed already): the first that holds it.
        expect(installedScriptsDir([own, { dir: '/home/u/.local/bin', modifiedMs: started - 10 * 86_400_000 }], started)).toBe('/usr/bin');
        expect(installedScriptsDir([{ dir: '/usr/bin' }, user], started)).toBe('/home/u/.local/bin');
        expect(installedScriptsDir([{ dir: '/usr/bin' }], started)).toBeUndefined();
    });
});
