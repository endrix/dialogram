/**
 * Installing a product's Python tool from PyPI, the part that needs no VS
 * Code: the Python pip runs with, what pip is asked, where the commands it
 * installs land, and whether the product's settings must name them.
 * `python-tool-install-host.ts` puts it on screen.
 */
import * as path from 'node:path';

/**
 * pip's requirement for `spec` (a project, with its extras: `tool[extra]`)
 * pinned to `version`, the product's own version when the product and the
 * tool are released together. A version pip cannot pin (a pre-release
 * spelling of the product's own, or none) asks for the latest.
 */
export function pinnedRequirement(spec: string, version: string): string {
    const release = /^(\d+\.\d+\.\d+)$/.exec(version.trim());
    return release ? `${spec}==${release[1]}` : spec;
}

/** pip's arguments, after the interpreter. */
export function pipInstallArgs(requirement: string): string[] {
    return ['-m', 'pip', 'install', '--upgrade', requirement];
}

/** The command a person types to install by hand, quoted for a shell. */
export function manualInstallCommand(requirement: string): string {
    return `python -m pip install --upgrade "${requirement}"`;
}

export type InterpreterSource = 'chosen' | 'selected' | 'setting' | 'path';

export interface InterpreterSources {
    /** The executable picked with Choose another Python, kept for the workspace. */
    chosen?: string;
    /** The interpreter the Python extension has selected for the folder, if it is installed. */
    selected?: string;
    /** `python.defaultInterpreterPath`, read without the Python extension. */
    defaultInterpreterPath?: string;
    platform: NodeJS.Platform;
}

/**
 * The Python to install into: the one picked with Choose another Python, else
 * the one the Python extension selected, else `python.defaultInterpreterPath`
 * (unless it is the bare default `python`, or holds a variable), else
 * `python3` (`python` on Windows).
 */
export function chooseInterpreter(sources: InterpreterSources): { command: string; from: InterpreterSource } {
    const chosen = sources.chosen?.trim();
    if (chosen) {
        return { command: chosen, from: 'chosen' };
    }
    const selected = sources.selected?.trim();
    if (selected) {
        return { command: selected, from: 'selected' };
    }
    const setting = sources.defaultInterpreterPath?.trim();
    if (setting && setting !== 'python' && !setting.includes('${')) {
        return { command: setting, from: 'setting' };
    }
    return { command: sources.platform === 'win32' ? 'python' : 'python3', from: 'path' };
}

/**
 * The Python program that prints the folders pip writes the interpreter's
 * console scripts to: the interpreter's own (`sysconfig.get_path('scripts')`),
 * then the user scheme's (`~/.local/bin`), where pip installs when it cannot
 * write site-packages and falls back to `--user`. `get_preferred_scheme` is
 * Python 3.10 and later; an older one prints its own folder only.
 */
export const SCRIPTS_DIRS_PROGRAM = [
    'import sysconfig',
    "print(sysconfig.get_path('scripts'))",
    "user = getattr(sysconfig, 'get_preferred_scheme', None)",
    "print(sysconfig.get_path('scripts', user('user')) if user else '')"
].join('; ');

/** The folders `SCRIPTS_DIRS_PROGRAM` printed, in its order. */
export function parseScriptsDirs(stdout: string): string[] {
    return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
}

/** A console script of a `scripts` folder. */
export function scriptPath(scriptsDir: string, name: string, platform: NodeJS.Platform): string {
    return platform === 'win32' ? path.win32.join(scriptsDir, `${name}.exe`) : path.posix.join(scriptsDir, name);
}

/**
 * The interpreter a console script runs, from its first two lines: the
 * `#!/path/python` line, or, for an interpreter path with spaces or over
 * 127 characters, the trampoline pip writes instead: `#!/bin/sh`, then
 * `'''exec' "/path/python" "$0" "$@"`.
 */
export function scriptInterpreter(head: string): string | undefined {
    const [first = '', second = ''] = head.split(/\r?\n/, 2);
    const interpreter = shebangInterpreter(first);
    if (interpreter === '/bin/sh') {
        const exec = /^'''exec'\s+(?:"([^"]+)"|(\S+))/.exec(second);
        return exec ? exec[1] ?? exec[2] : undefined;
    }
    return interpreter;
}

/** The interpreter a console script runs, from its first line (`#!/path/python`); undefined for none. */
export function shebangInterpreter(firstLine: string): string | undefined {
    const match = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(firstLine);
    if (!match) {
        return undefined;
    }
    // `#!/usr/bin/env python3`
    return path.basename(match[1]) === 'env' ? match[2] : match[1];
}

/** `name` on `PATH`, as a shell would find it; undefined when it is on none. */
export function onPath(name: string, envPath: string | undefined, platform: NodeJS.Platform, exists: (file: string) => boolean): string | undefined {
    if (!envPath) {
        return undefined;
    }
    const separator = platform === 'win32' ? ';' : ':';
    const suffixes = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
    const join = platform === 'win32' ? path.win32.join : path.posix.join;
    for (const dir of envPath.split(separator)) {
        if (!dir) {
            continue;
        }
        for (const suffix of suffixes) {
            const candidate = join(dir, name + suffix);
            if (exists(candidate)) {
                return candidate;
            }
        }
    }
    return undefined;
}

/** What becomes of the settings that name the tool's commands, once pip installed them. */
export type SettingsChange = 'keep' | 'write' | 'ask';

export interface SettingsFacts {
    /** Each command the product starts: what its setting says, and where pip put it. */
    commands: ReadonlyArray<{ configured: string; installed: string }>;
    /** Where the first command is on the `PATH` VS Code started with, if it is. */
    firstOnPath?: string;
    /** The person set one of the settings, rather than leaving its default. */
    setByHand: boolean;
}

/**
 * Whether the settings must name the installed commands: `keep` when they
 * already do, or when they were left alone and the `PATH` finds the
 * installed one; `ask` when the person set one of them to another; `write`
 * otherwise.
 */
export function settingsChange(facts: SettingsFacts, resolve: (file: string) => string = path.resolve): SettingsChange {
    const names = (configured: string, installed: string) => path.isAbsolute(configured) && resolve(configured) === resolve(installed);
    if (facts.commands.every(command => names(command.configured, command.installed))) {
        return 'keep';
    }
    const first = facts.commands[0];
    if (!facts.setByHand && first && facts.firstOnPath && resolve(facts.firstOnPath) === resolve(first.installed)) {
        return 'keep';
    }
    return facts.setByHand ? 'ask' : 'write';
}

/** `a`, `a and b`, `a, b and c`. */
export function listed(items: readonly string[], conjunction = 'and'): string {
    return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`;
}
