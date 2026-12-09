/**
 * `python-tool-install.ts` in VS Code: a product's Python tool installed from
 * PyPI with pip, in a terminal of its own, into the workspace's Python, and
 * the product's command settings pointed at what pip installed when the
 * `PATH` does not find it.
 *
 * A product imports this module by its own path and bundles it
 * (`@dialogram/sidecar-toolkit/python-tool-install-host`): it needs no
 * platform API, so it works before the platform is up, or when the platform
 * found is of another API version. It imports nothing but `vscode`, Node and
 * `python-tool-install.ts`.
 */
import * as vscode from 'vscode';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    SCRIPTS_DIRS_PROGRAM, checkArgs, chooseInterpreter, installedScriptsDir, isPythonInterpreter, listed, manualInstallCommand,
    onPath, parseScriptsDirs, pipInstallArgs, scriptInterpreter, scriptPath, settingsChange, type InterpreterSource
} from './python-tool-install.js';

const PYTHON_EXTENSION = 'ms-python.python';
const CHECK_TIMEOUT_MS = 20_000;
const PYTHON_API_TIMEOUT_MS = 15_000;

/** A command of the tool that the product starts. */
export interface PythonToolCommand {
    /** The setting, under `settingsNamespace`, that names it: `cliCommand`. */
    settingKey: string;
    /** Its console script, as pip installs it, and the setting's default. */
    script: string;
    /**
     * The module the product runs with `-m` when the setting names a Python
     * interpreter (the profile's `cliPythonModule`): the check runs it so,
     * as a run would.
     */
    pythonModule?: string;
}

export interface PythonToolInstallConfig {
    /** The tool, as the messages and the terminal name it. */
    toolName: string;
    /** The product, as the messages name it. */
    productName: string;
    /** pip's requirement (`pinnedRequirement`): `tool[extra]==1.2.3`. */
    requirement: string;
    /** The distribution whose installed version is read (`importlib.metadata.version`). */
    distribution: string;
    /** The tool's version the product is made for: a check that finds another says so. */
    expectedVersion?: string;
    settingsNamespace: string;
    /**
     * The commands pip installs that the product starts. The first is run
     * (`--help`) to tell whether the tool is installed.
     */
    commands: readonly [PythonToolCommand, ...PythonToolCommand[]];
    /** Where the Python picked with Choose another Python is kept: the workspace's state, and its key. */
    chosenPython: { state: vscode.Memento; key: string };
    /** The oldest Python the tool runs on. */
    minimumPython?: { major: number; minor: number };
}

/** What running the tool's first command found. */
export interface PythonToolFound {
    command: string;
    /** The installed version, when the script names its interpreter. */
    version?: string;
}

/** How an install ended. */
export type PythonToolInstallOutcome =
    | { kind: 'installed'; found?: PythonToolFound }
    | { kind: 'failed' }
    | { kind: 'cancelled' };

interface PipOutcome {
    code: number | null;
    error?: NodeJS.ErrnoException;
    /** The terminal was closed before pip ended. */
    cancelled?: boolean;
}

function run(command: string, args: string[], timeoutMs = CHECK_TIMEOUT_MS): Promise<{ ok: boolean; stdout: string; error?: NodeJS.ErrnoException }> {
    return new Promise(resolve => {
        execFile(command, args, { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
            resolve({ ok: !error, stdout: String(stdout ?? ''), ...(error ? { error: error as NodeJS.ErrnoException } : {}) });
        });
    });
}

function firstFolder(): vscode.WorkspaceFolder | undefined {
    return vscode.workspace.workspaceFolders?.[0];
}

/** The interpreter the Python extension selected for the first folder, if it is installed and answers in time. */
async function selectedInterpreter(): Promise<string | undefined> {
    const extension = vscode.extensions.getExtension(PYTHON_EXTENSION);
    if (!extension) {
        return undefined;
    }
    const ask = (async () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const api: any = extension.isActive ? extension.exports : await extension.activate();
        const resource = firstFolder()?.uri;
        const active = api?.environments?.getActiveEnvironmentPath?.(resource);
        if (active) {
            const resolved = await api.environments.resolveEnvironment?.(active);
            const executable: string | undefined = resolved?.executable?.uri?.fsPath ?? active.path;
            // With nothing selected the extension answers its default, a bare
            // `python` that may not exist (Linux with only python3): that is
            // no selection, and the setting or python3 comes next.
            if (executable && path.isAbsolute(executable)) {
                return executable;
            }
        }
        // The older API.
        const details = api?.settings?.getExecutionDetails?.(resource);
        const exec: unknown = details?.execCommand;
        return Array.isArray(exec) && exec.length === 1 && typeof exec[0] === 'string' && path.isAbsolute(exec[0]) ? exec[0] : undefined;
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), PYTHON_API_TIMEOUT_MS);
    });
    try {
        return await Promise.race([ask, late]);
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
    }
}

/** The folders pip writes the interpreter's console scripts to (`SCRIPTS_DIRS_PROGRAM`). */
async function scriptsDirs(python: string): Promise<string[]> {
    const answer = await run(python, ['-c', SCRIPTS_DIRS_PROGRAM]);
    return answer.ok ? parseScriptsDirs(answer.stdout) : [];
}

/**
 * pip in a terminal of its own, its output as it comes; resolves with pip's
 * exit code, or the error that kept it from starting. The terminal stays
 * open to be read, and closes on a key.
 */
function pipInTerminal(name: string, done: string, python: string, args: string[]): Promise<PipOutcome> {
    return new Promise(resolve => {
        const write = new vscode.EventEmitter<string>();
        const close = new vscode.EventEmitter<number | void>();
        let child: ChildProcess | undefined;
        let ended = false;
        /** Ctrl+C was pressed: pip's end is a cancel, not a failure. */
        let interrupted = false;
        const crlf = (text: string) => text.replace(/\r?\n/g, '\r\n');
        const finish = (outcome: PipOutcome, line: string) => {
            if (ended) {
                return;
            }
            ended = true;
            write.fire(`\r\n${line}\r\n\r\nPress any key to close this terminal.\r\n`);
            resolve(outcome);
        };
        const pty: vscode.Pseudoterminal = {
            onDidWrite: write.event,
            onDidClose: close.event,
            open() {
                write.fire(`${python} ${args.map(a => (/[\s"[\]]/.test(a) ? `"${a}"` : a)).join(' ')}\r\n\r\n`);
                child = spawn(python, args, { windowsHide: true, env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
                child.stdout?.on('data', data => write.fire(crlf(String(data))));
                child.stderr?.on('data', data => write.fire(crlf(String(data))));
                child.on('error', error => finish({ code: null, error }, `Could not start ${python}: ${error.message}`));
                child.on('close', code => interrupted && code !== 0
                    ? finish({ code, cancelled: true }, 'pip was stopped.')
                    : finish({ code }, code === 0 ? done : `pip ended with exit code ${code}.`));
            },
            close() {
                if (!ended) {
                    // Closed by the person while pip ran: no error to report.
                    ended = true;
                    child?.kill();
                    resolve({ code: null, cancelled: true });
                }
                write.dispose();
                close.dispose();
            },
            handleInput(data) {
                if (!ended) {
                    if (data === '\x03') {
                        interrupted = true;
                        child?.kill('SIGINT');
                    }
                    return;
                }
                close.fire();
            }
        };
        vscode.window.createTerminal({ name, pty }).show();
    });
}

/**
 * A product's Python tool: whether it runs, installing it with pip, and the
 * Python pip runs with. Messages name the tool and the product from the
 * config, and nothing else of either.
 */
export class PythonToolInstaller implements vscode.Disposable {
    private readonly checked = new vscode.EventEmitter<PythonToolFound | undefined>();
    /** Told what each check found: the tool, or `undefined` when its first command does not run. */
    readonly onDidCheck = this.checked.event;
    private found: PythonToolFound | undefined;
    private checking: Promise<PythonToolFound | undefined> | undefined;
    private checkAgain: Promise<PythonToolFound | undefined> | undefined;

    constructor(private readonly config: PythonToolInstallConfig) {}

    /** The last check found the tool. */
    get installed(): boolean {
        return this.found !== undefined;
    }

    /** The requirement pip installs, and the command that installs it by hand. */
    get manualCommand(): string {
        return manualInstallCommand(this.config.requirement);
    }

    dispose(): void {
        this.checked.dispose();
    }

    private settings(): vscode.WorkspaceConfiguration {
        return vscode.workspace.getConfiguration(this.config.settingsNamespace, firstFolder()?.uri);
    }

    private settingName(command: PythonToolCommand): string {
        return `${this.config.settingsNamespace}.${command.settingKey}`;
    }

    /** What the setting of `command` says, its script name when it is blank. */
    configured(command: PythonToolCommand = this.config.commands[0]): string {
        return this.settings().get<string>(command.settingKey, command.script)?.trim() || command.script;
    }

    /** Whether the person set the setting of `command` anywhere, rather than leaving its default. */
    private setByHand(command: PythonToolCommand): boolean {
        const seen = this.settings().inspect<string>(command.settingKey);
        return seen !== undefined && [seen.globalValue, seen.workspaceValue, seen.workspaceFolderValue].some(v => v !== undefined);
    }

    /** The interpreter the command runs the tool with: itself in the module form, else the one its script's first lines name. */
    private interpreterOf(command: string, moduleForm: boolean): string | undefined {
        if (moduleForm) {
            return command;
        }
        const script = path.isAbsolute(command) ? command : onPath(command, process.env.PATH, process.platform, fs.existsSync);
        if (!script || process.platform === 'win32') {
            return undefined;
        }
        try {
            return scriptInterpreter(fs.readFileSync(script, 'utf8').split('\n', 2).join('\n'));
        } catch {
            return undefined;
        }
    }

    /** The tool's version installed for `command`, read through the interpreter that runs it. */
    private async installedVersion(command: string, moduleForm: boolean): Promise<string | undefined> {
        const python = this.interpreterOf(command, moduleForm);
        if (!python) {
            return undefined;
        }
        const answer = await run(python, ['-c', `import importlib.metadata as m; print(m.version(${JSON.stringify(this.config.distribution)}))`]);
        return answer.ok ? answer.stdout.trim() || undefined : undefined;
    }

    private async find(): Promise<PythonToolFound | undefined> {
        const command = this.configured();
        const args = checkArgs(command, this.config.commands[0].pythonModule);
        const answer = await run(command, args);
        if (!answer.ok) {
            return undefined;
        }
        return { command, version: await this.installedVersion(command, args.length > 1) };
    }

    /**
     * Runs the tool's first command and tells `onDidCheck`. A check asked
     * while one runs (a setting just changed) is answered by one more check
     * after it, since the running one may have read the old setting.
     */
    check(): Promise<PythonToolFound | undefined> {
        if (this.checking) {
            this.checkAgain ??= this.checking.catch(() => undefined).then(() => {
                this.checkAgain = undefined;
                return this.check();
            });
            return this.checkAgain;
        }
        this.checking = this.find().then(found => {
            this.found = found;
            this.checked.fire(found);
            return found;
        }).finally(() => {
            this.checking = undefined;
        });
        return this.checking;
    }

    /**
     * Checks again when the first command's setting changes, and, while the
     * tool is not found, when the window gets the focus or a terminal closes
     * (it was installed by hand, outside VS Code or inside it).
     */
    watch(): vscode.Disposable {
        const first = this.settingName(this.config.commands[0]);
        return vscode.Disposable.from(
            vscode.workspace.onDidChangeConfiguration(event => {
                if (event.affectsConfiguration(first)) {
                    void this.check();
                }
            }),
            vscode.window.onDidChangeWindowState(state => {
                if (state.focused && !this.installed) {
                    void this.check();
                }
            }),
            vscode.window.onDidCloseTerminal(() => {
                if (!this.installed) {
                    void this.check();
                }
            })
        );
    }

    private versionNote(found: PythonToolFound): string {
        const { toolName, productName, expectedVersion } = this.config;
        return found.version && expectedVersion && found.version !== expectedVersion
            ? ` It is ${toolName} ${found.version}, and this ${productName} is made for ${toolName} ${expectedVersion}: Install ${toolName} installs that one.`
            : '';
    }

    /** Checks, and says what it found; when the tool does not run, offers to install it. */
    async checkAndReport(): Promise<void> {
        const { toolName } = this.config;
        const found = await this.check();
        if (found) {
            void vscode.window.showInformationMessage(`${toolName}${found.version ? ` ${found.version}` : ''} runs as ${found.command}.${this.versionNote(found)}`);
            return;
        }
        const installNow = `Install ${toolName}`;
        const choice = await vscode.window.showWarningMessage(
            `${toolName} does not run as ${this.configured()}. Install it, or give its full path in ${this.settingName(this.config.commands[0])}. By hand: ${this.manualCommand}`,
            installNow
        );
        if (choice === installNow) {
            await this.install();
        }
    }

    private async interpreter(): Promise<{ command: string; from: InterpreterSource }> {
        const chosen = this.config.chosenPython.state.get<string>(this.config.chosenPython.key);
        const defaultInterpreterPath = vscode.workspace.getConfiguration('python', firstFolder()?.uri).get<string>('defaultInterpreterPath');
        return chooseInterpreter({ chosen, selected: chosen ? undefined : await selectedInterpreter(), defaultInterpreterPath, platform: process.platform });
    }

    private pythonFloor(): string {
        const floor = this.config.minimumPython;
        return floor ? `Python ${floor.major}.${floor.minor} or later` : 'Python';
    }

    /**
     * After pip put the tool into `python`: make the product start that one,
     * unless the person named another. Returns what was changed, to be said.
     */
    private async useInstalled(python: string, startedMs: number): Promise<string | undefined> {
        const { commands, toolName } = this.config;
        const modified = (file: string): number | undefined => {
            try {
                return fs.statSync(file).mtimeMs;
            } catch {
                return undefined;
            }
        };
        const dir = installedScriptsDir(
            (await scriptsDirs(python)).map(candidate => ({ dir: candidate, modifiedMs: modified(scriptPath(candidate, commands[0].script, process.platform)) })),
            startedMs
        );
        if (!dir) {
            return undefined;
        }
        // A command whose script pip did not install (an extra not asked for) keeps its setting.
        const missing = commands.filter(command => !fs.existsSync(scriptPath(dir, command.script, process.platform)));
        const installed = commands.filter(command => !missing.includes(command)).map(command => {
            const configured = this.configured(command);
            // The module form of the interpreter pip installed into names it as well.
            const moduleForm = command.pythonModule !== undefined && isPythonInterpreter(configured)
                && path.isAbsolute(configured) && path.isAbsolute(python) && path.resolve(configured) === path.resolve(python);
            return { command, configured, installed: moduleForm ? configured : scriptPath(dir, command.script, process.platform), setByHand: this.setByHand(command) };
        });
        const notInstalled = missing.length > 0
            ? ` No ${listed(missing.map(command => command.script))} was installed there, so ${listed(missing.map(command => this.settingName(command)))} ${missing.length === 1 ? 'is' : 'are'} left as ${missing.length === 1 ? 'it is' : 'they are'}.`
            : '';
        const { kind, change } = settingsChange({
            commands: installed,
            firstOnPath: onPath(commands[0].script, process.env.PATH, process.platform, fs.existsSync)
        });
        if (kind === 'keep') {
            return notInstalled.trim() || undefined;
        }
        const names = change.map(entry => this.settingName(entry.command));
        if (kind === 'ask') {
            const replace = `Use the Installed ${toolName}`;
            const byHand = change.filter(entry => entry.setByHand).map(entry => this.settingName(entry.command));
            const choice = await vscode.window.showInformationMessage(
                `${toolName} is installed in ${dir}, and ${listed(byHand)} name${byHand.length === 1 ? 's' : ''} another. Start the installed one?`,
                replace
            );
            if (choice !== replace) {
                return notInstalled.trim() || undefined;
            }
        }
        const target = firstFolder() ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        const settings = this.settings();
        for (const entry of change) {
            await settings.update(entry.command.settingKey, entry.installed, target);
        }
        const where = target === vscode.ConfigurationTarget.Workspace ? 'workspace' : 'user';
        return `${listed(names)} now name${names.length === 1 ? 's' : ''} ${dir}, which is not on the PATH VS Code started with (${where} settings).${notInstalled}`;
    }

    /**
     * Installs the tool with pip, in a terminal, into the Python of the
     * workspace (`chooseInterpreter`), then points the settings at it when
     * the `PATH` does not find it, checks it, and says what came of it.
     */
    async install(): Promise<PythonToolInstallOutcome> {
        const { toolName, requirement, commands } = this.config;
        const python = await this.interpreter();
        const startedMs = Date.now();
        const outcome = await pipInTerminal(`Install ${toolName}`, `${toolName} is installed.`, python.command, pipInstallArgs(requirement));
        if (outcome.cancelled) {
            void this.check();
            return { kind: 'cancelled' };
        }
        if (outcome.error || outcome.code !== 0) {
            const select = 'Select Interpreter';
            const again = 'Try Again';
            const why = outcome.error?.code === 'ENOENT'
                ? `No Python was found as ${python.command}. Install ${this.pythonFloor()}, or select an interpreter.`
                : `pip could not install ${requirement} into ${python.command}; the terminal says why. `
                    + 'If pip says the environment is externally managed, create a virtual environment, select it, and install again.';
            const choice = await vscode.window.showErrorMessage(why, select, again);
            if (choice === select) {
                return this.selectInterpreter();
            }
            if (choice === again) {
                return this.install();
            }
            return { kind: 'failed' };
        }
        const pointed = await this.useInstalled(python.command, startedMs);
        const found = await this.check();
        if (found) {
            void vscode.window.showInformationMessage(`${toolName}${found.version ? ` ${found.version}` : ''} is installed.${pointed ? ` ${pointed}` : ''}`);
        } else {
            const names = commands.map(command => this.settingName(command));
            void vscode.window.showWarningMessage(
                `pip installed ${requirement} into ${python.command}, but ${names[0]} (${this.configured()}) does not run. `
                + `Give the full path${commands.length > 1 ? 's' : ''} of ${listed(commands.map(command => command.script))} in ${listed(names)}.`
            );
        }
        return { kind: 'installed', found };
    }

    /**
     * Chooses the Python to install into. With the Python extension, its own
     * interpreter picker; a pick there replaces a Python picked here before.
     * Without it, `python.defaultInterpreterPath` is not a registered
     * setting, so neither the Settings editor nor an extension can set it:
     * the executable is picked with a file dialog and kept for the
     * workspace, or the Python extension is shown to be installed. After a
     * pick, offers the install; resolves with how it ended, `cancelled` when
     * none was run.
     */
    async selectInterpreter(): Promise<PythonToolInstallOutcome> {
        const { toolName, chosenPython } = this.config;
        if (vscode.extensions.getExtension(PYTHON_EXTENSION)) {
            const before = await selectedInterpreter();
            await vscode.commands.executeCommand('python.setInterpreter');
            const after = await selectedInterpreter();
            // Escape, or the one selected already: nothing was picked.
            if (!after || after === before) {
                return { kind: 'cancelled' };
            }
            await chosenPython.state.update(chosenPython.key, undefined);
            return this.offerInstallInto(after, false);
        }
        const pickFile = { label: 'Choose a Python Executable...', detail: `${toolName} is installed into it, for this workspace` };
        const getExtension = { label: 'Get the Python Extension', detail: 'Its interpreter picker finds virtual environments and conda' };
        const picked = await vscode.window.showQuickPick([pickFile, getExtension], { title: `Choose the Python to Install ${toolName} Into` });
        if (picked === getExtension) {
            await vscode.commands.executeCommand('workbench.extensions.search', PYTHON_EXTENSION);
            return { kind: 'cancelled' };
        }
        if (picked !== pickFile) {
            return { kind: 'cancelled' };
        }
        const folder = firstFolder()?.uri;
        const venvBin = folder && vscode.Uri.joinPath(folder, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin');
        const files = await vscode.window.showOpenDialog({
            title: `The Python to Install ${toolName} Into`,
            openLabel: 'Use This Python',
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            defaultUri: venvBin && fs.existsSync(venvBin.fsPath) ? venvBin : folder,
            filters: process.platform === 'win32' ? { Python: ['exe'] } : undefined
        });
        const python = files?.[0]?.fsPath;
        return python ? this.offerInstallInto(python, true) : { kind: 'cancelled' };
    }

    /** Says which Python the tool will go into (and whether it is too old), and offers the install; `keep` keeps it for the workspace. */
    private async offerInstallInto(python: string, keep: boolean): Promise<PythonToolInstallOutcome> {
        const { toolName, chosenPython } = this.config;
        const answer = await run(python, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])']);
        const version = answer.stdout.trim();
        if (!answer.ok || !/^\d+\.\d+$/.test(version)) {
            void vscode.window.showErrorMessage(`${python} does not run as Python.`);
            return { kind: 'cancelled' };
        }
        if (keep) {
            await chosenPython.state.update(chosenPython.key, python);
        }
        const [major, minor] = version.split('.').map(Number);
        const floor = this.config.minimumPython;
        const tooOld = floor !== undefined && (major < floor.major || (major === floor.major && minor < floor.minor));
        const installNow = `Install ${toolName}`;
        const choice = await (tooOld ? vscode.window.showWarningMessage : vscode.window.showInformationMessage)(
            `${toolName} will be installed into ${python} (Python ${version}).${tooOld ? ` ${toolName} needs ${this.pythonFloor()}.` : ''}`,
            installNow
        );
        return choice === installNow ? this.install() : { kind: 'cancelled' };
    }
}
