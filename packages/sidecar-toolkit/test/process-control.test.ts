import type * as cp from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    requestWorkflowStop,
    requestWorkflowStopByStages,
    spawnWorkflowProcess,
    stopsByStages,
    usableStopStages,
    WORKFLOW_STOP_GRACE_PERIOD_MS,
    type ManagedWorkflowRun,
    type WorkflowOutputLike,
    type WorkflowStopStages
} from '../src/process-control';

describe('workflow process control', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('spawns workflow runs in a dedicated process group on posix', () => {
        const spawnProcess = vi.fn(() => ({}) as cp.ChildProcessWithoutNullStreams);

        spawnWorkflowProcess(
            {
                cmd: 'wfpy',
                args: ['run', '/tmp/example.py'],
                cwd: '/tmp'
            },
            spawnProcess
        );

        expect(spawnProcess).toHaveBeenCalledWith(
            'wfpy',
            ['run', '/tmp/example.py'],
            expect.objectContaining({
                cwd: '/tmp',
                env: process.env,
                stdio: ['ignore', 'pipe', 'pipe'],
                detached: true
            })
        );
    });

    it('spawns workflow runs without detached mode on Windows', () => {
        const spawnProcess = vi.fn(() => ({}) as cp.ChildProcessWithoutNullStreams);

        spawnWorkflowProcess(
            {
                cmd: 'wfpy',
                args: ['run', 'workflow.py'],
                cwd: 'C:/tmp'
            },
            spawnProcess,
            'win32'
        );

        expect(spawnProcess).toHaveBeenCalledWith(
            'wfpy',
            ['run', 'workflow.py'],
            expect.objectContaining({
                detached: false
            })
        );
    });

    it('signals the full process group when stopping a workflow run', () => {
        vi.useFakeTimers();

        const kill = vi.fn(() => true);
        const child = {
            pid: 4242,
            killed: false,
            kill
        } as unknown as cp.ChildProcessWithoutNullStreams;
        const output: WorkflowOutputLike = {
            appendLine: vi.fn()
        };
        const activeRun: ManagedWorkflowRun = {
            child,
            output,
            stopRequested: false
        };
        const killProcess = vi.spyOn(process, 'kill').mockImplementation(() => true);

        requestWorkflowStop(activeRun, () => true, setTimeout, 'darwin', killProcess);

        expect(activeRun.stopRequested).toBe(true);
        expect(killProcess).toHaveBeenCalledWith(-4242, 'SIGTERM');
        expect(kill).not.toHaveBeenCalled();

        vi.advanceTimersByTime(WORKFLOW_STOP_GRACE_PERIOD_MS);

        expect(killProcess).toHaveBeenLastCalledWith(-4242, 'SIGKILL');
    });

    it('falls back to direct child termination when process-group signaling fails', () => {
        vi.useFakeTimers();

        const kill = vi.fn(() => true);
        const child = {
            pid: 777,
            killed: false,
            kill
        } as unknown as cp.ChildProcessWithoutNullStreams;
        const activeRun: ManagedWorkflowRun = {
            child,
            output: {
                appendLine: vi.fn()
            },
            stopRequested: false
        };
        const killProcess = vi.fn(() => {
            throw new Error('group kill unavailable');
        });

        requestWorkflowStop(activeRun, () => true, setTimeout, 'darwin', killProcess);

        expect(kill).toHaveBeenCalledWith('SIGTERM');

        vi.advanceTimersByTime(WORKFLOW_STOP_GRACE_PERIOD_MS);

        expect(kill).toHaveBeenLastCalledWith('SIGKILL');
    });

    it('skips escalation once the workflow is no longer active', () => {
        vi.useFakeTimers();

        const kill = vi.fn(() => true);
        const child = {
            pid: 313,
            killed: false,
            kill
        } as unknown as cp.ChildProcessWithoutNullStreams;
        const output: WorkflowOutputLike = {
            appendLine: vi.fn()
        };
        const activeRun: ManagedWorkflowRun = {
            child,
            output,
            stopRequested: false
        };
        const killProcess = vi.spyOn(process, 'kill').mockImplementation(() => true);

        requestWorkflowStop(activeRun, () => false, setTimeout, 'darwin', killProcess);

        vi.advanceTimersByTime(WORKFLOW_STOP_GRACE_PERIOD_MS);

        expect(killProcess).toHaveBeenCalledTimes(1);
        expect(output.appendLine).not.toHaveBeenCalledWith('[wf-lang] Process still running after SIGTERM. Sending SIGKILL...');
    });
});
/** A run as the stop sees it: a child that records its own kills, and the lines said. */
function stagedRun(pid: number | undefined = 4242): { run: ManagedWorkflowRun; kill: ReturnType<typeof vi.fn>; lines: string[] } {
    const kill = vi.fn(() => true);
    const lines: string[] = [];
    const run: ManagedWorkflowRun = {
        child: { pid, killed: false, kill } as unknown as cp.ChildProcessWithoutNullStreams,
        output: { appendLine: (line: string) => void lines.push(line) },
        stopRequested: false
    };
    return { run, kill, lines };
}

const TWICE: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'] };

describe('a stop by stages', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('sends the first signal to the process group on the first press, with no kill timer', () => {
        vi.useFakeTimers();
        const { run, kill, lines } = stagedRun();
        const killProcess = vi.fn(() => true);

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess);

        expect(press).toEqual({ signal: 'SIGINT', sent: true, press: 1, kill: false, next: 'Stop at once' });
        expect(killProcess.mock.calls).toEqual([[-4242, 'SIGINT']]);
        expect(kill).not.toHaveBeenCalled();
        expect(run.stopRequested).toBe(true);
        expect(run.stopPresses).toBe(1);
        expect(lines).toEqual([
            "[wf-lang] Stop requested (1 of 2). Sending SIGINT to the run's process group...",
            '[wf-lang] The run is stopping, with no kill timer; the next press of Stop: Stop at once.'
        ]);

        // A run that waits for its work in progress for minutes is not killed.
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(killProcess).toHaveBeenCalledTimes(1);
    });

    it('sends the second signal on the second press, and kills the group only on a further press', () => {
        vi.useFakeTimers();
        const { run, lines } = stagedRun();
        const killProcess = vi.fn(() => true);
        const stop = () => requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'darwin', killProcess);

        stop();
        const second = stop();
        expect(second).toEqual({ signal: 'SIGINT', sent: true, press: 2, kill: false, next: 'Kill the run' });
        vi.advanceTimersByTime(60 * 60 * 1000);
        expect(killProcess.mock.calls).toEqual([[-4242, 'SIGINT'], [-4242, 'SIGINT']]);

        const third = stop();
        expect(third).toEqual({ signal: 'SIGKILL', sent: true, press: 3, kill: true, next: 'Kill the run' });
        expect(killProcess.mock.calls.at(-1)).toEqual([-4242, 'SIGKILL']);
        expect(lines.slice(2)).toEqual([
            "[wf-lang] Stop requested (2 of 2). Sending SIGINT to the run's process group...",
            '[wf-lang] The run is stopping, with no kill timer; the next press of Stop: Kill the run.',
            "[wf-lang] Stop requested again. Sending SIGKILL to the run's process group..."
        ]);
    });

    it('says the product\'s words for what the next press does', () => {
        const { run } = stagedRun();
        const stages: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'], offers: ['Halt now', ' '] };
        const killProcess = vi.fn(() => true);

        expect(requestWorkflowStopByStages(run, stages, () => true, setTimeout, 'linux', killProcess)?.next).toBe('Halt now');
        // An empty word is the platform's.
        expect(requestWorkflowStopByStages(run, stages, () => true, setTimeout, 'linux', killProcess)?.next).toBe('Kill the run');
    });

    it('kills the group after the bound the product gives, counted from the last signal, while the run goes on', () => {
        vi.useFakeTimers();
        const { run, lines } = stagedRun();
        const killProcess = vi.fn(() => true);
        const stages: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'], killAfterMs: 5000 };
        const stop = () => requestWorkflowStopByStages(run, stages, () => true, setTimeout, 'linux', killProcess);

        stop();
        vi.advanceTimersByTime(60 * 1000);
        expect(killProcess).toHaveBeenCalledTimes(1);

        stop();
        expect(lines.at(-1)).toBe('[wf-lang] The run is stopping. It is killed if it still runs 5000 ms from now; the next press of Stop: Kill the run.');
        vi.advanceTimersByTime(4999);
        expect(killProcess).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(1);
        expect(killProcess.mock.calls.at(-1)).toEqual([-4242, 'SIGKILL']);
        expect(lines.at(-1)).toBe('[wf-lang] Process still running 5000 ms after SIGINT. Sending SIGKILL...');
    });

    it('does not kill after the bound a run that has ended, or one a further press killed', () => {
        vi.useFakeTimers();
        const stages: WorkflowStopStages = { signals: ['SIGINT'], killAfterMs: 1000 };

        const ended = stagedRun();
        const killEnded = vi.fn(() => true);
        requestWorkflowStopByStages(ended.run, stages, () => false, setTimeout, 'linux', killEnded);
        vi.advanceTimersByTime(1000);
        expect(killEnded.mock.calls).toEqual([[-4242, 'SIGINT']]);

        const pressed = stagedRun();
        const killPressed = vi.fn(() => true);
        requestWorkflowStopByStages(pressed.run, stages, () => true, setTimeout, 'linux', killPressed);
        requestWorkflowStopByStages(pressed.run, stages, () => true, setTimeout, 'linux', killPressed);
        vi.advanceTimersByTime(1000);
        expect(killPressed.mock.calls).toEqual([[-4242, 'SIGINT'], [-4242, 'SIGKILL']]);
    });

    it('signals the child itself when the group cannot be signalled', () => {
        const { run, kill } = stagedRun();
        const killProcess = vi.fn(() => {
            throw new Error('group kill unavailable');
        });

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess);

        expect(press?.sent).toBe(true);
        expect(kill).toHaveBeenCalledWith('SIGINT');
    });

    it('says so when the signal cannot be sent', () => {
        const { run, kill, lines } = stagedRun();
        kill.mockImplementation(() => false);
        const killProcess = vi.fn(() => {
            throw new Error('no such process group');
        });

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess);

        expect(press).toMatchObject({ signal: 'SIGINT', sent: false, press: 1 });
        expect(lines.at(-1)).toBe('[wf-lang] Could not send SIGINT (process may have already exited).');
    });

    it('is the stop of every other run on Windows: SIGTERM to the child, then SIGKILL after the grace period', () => {
        vi.useFakeTimers();
        const { run, kill, lines } = stagedRun();
        const killProcess = vi.fn(() => true);

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'win32', killProcess);

        expect(press).toBeUndefined();
        expect(killProcess).not.toHaveBeenCalled();
        expect(kill).toHaveBeenCalledWith('SIGTERM');
        expect(run.stopPresses).toBeUndefined();
        vi.advanceTimersByTime(WORKFLOW_STOP_GRACE_PERIOD_MS);
        expect(kill).toHaveBeenLastCalledWith('SIGKILL');
        expect(lines[0]).toBe('[wf-lang] Stop requested. Sending SIGTERM...');
        expect(stopsByStages(TWICE, 'win32')).toBe(false);
        expect(stopsByStages(TWICE, 'linux')).toBe(true);
        expect(stopsByStages(TWICE, 'darwin')).toBe(true);
    });

    it('is the stop of every other run for stages that cannot be used', () => {
        vi.useFakeTimers();
        for (const stages of [
            { signals: [] },
            { signals: ['SIGNOPE'] },
            { signals: 'SIGINT' },
            undefined
        ] as unknown as WorkflowStopStages[]) {
            const { run } = stagedRun();
            const killProcess = vi.fn(() => true);
            expect(usableStopStages(stages)).toBeUndefined();
            expect(stopsByStages(stages, 'linux')).toBe(false);
            expect(requestWorkflowStopByStages(run, stages, () => true, setTimeout, 'linux', killProcess)).toBeUndefined();
            expect(killProcess.mock.calls).toEqual([[-4242, 'SIGTERM']]);
            vi.advanceTimersByTime(WORKFLOW_STOP_GRACE_PERIOD_MS);
            expect(killProcess.mock.calls.at(-1)).toEqual([-4242, 'SIGKILL']);
        }
        // A bound that is no number of milliseconds is none.
        expect(usableStopStages({ signals: ['SIGINT'], killAfterMs: -1 })).toEqual({ signals: ['SIGINT'] });
        expect(usableStopStages({ signals: ['SIGINT'], killAfterMs: Number.NaN })).toEqual({ signals: ['SIGINT'] });
    });
});
