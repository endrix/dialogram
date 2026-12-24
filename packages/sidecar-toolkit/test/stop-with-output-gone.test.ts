/**
 * A stop whose output is gone: in an extension host that is shutting down
 * (the window closed, reloaded, VS Code quit, the extension disabled or
 * updated), the run's output channel is closed before the run's stop is
 * asked for, and its `appendLine` throws `Channel has been closed`. The
 * signal is sent first and counted, and nothing said, nor a timer that
 * cannot be set, costs it.
 */
import type * as cp from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import {
    requestWorkflowStop,
    requestWorkflowStopByStages,
    sayToRunOutput,
    type ManagedWorkflowRun,
    type WorkflowStopStages
} from '../src/process-control';

const TWICE: WorkflowStopStages = { signals: ['SIGINT', 'SIGINT'] };
const closed = (): never => {
    throw new Error('Channel has been closed');
};

/** A run whose output throws from its first line, and the order in which signals and lines came. */
function runWithOutputGone(): { run: ManagedWorkflowRun; order: string[]; killProcess: ReturnType<typeof vi.fn> } {
    const order: string[] = [];
    const run: ManagedWorkflowRun = {
        child: { pid: 4242, killed: false, kill: vi.fn(() => true) } as unknown as cp.ChildProcessWithoutNullStreams,
        output: {
            appendLine: (line: string) => {
                order.push(`line ${line.slice(0, 30)}`);
                closed();
            }
        },
        stopRequested: false
    };
    const killProcess = vi.fn((pid: number, signal?: string | number) => {
        order.push(`signal ${pid} ${String(signal)}`);
        return true;
    });
    return { run, order, killProcess };
}

let clock = 0;
const later = (): number => (clock += 1000);

describe('a press of a stop by stages with its output gone', () => {
    it('sends the signal before it says anything, counts the press, and throws nothing', () => {
        const { run, order, killProcess } = runWithOutputGone();

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess as any, later);

        expect(press).toMatchObject({ signal: 'SIGINT', sent: true, press: 1 });
        expect(order[0]).toBe('signal -4242 SIGINT');
        expect(order.slice(1).every(entry => entry.startsWith('line '))).toBe(true);
        expect(run.stopPresses).toBe(1);
        expect(run.stopRequested).toBe(true);
        expect(run.stopSignalsSent).toEqual(['SIGINT']);
    });

    it('sends the next signal on the next press, and the kill after the last', () => {
        const { run, killProcess } = runWithOutputGone();
        for (let i = 0; i < 3; i++) {
            requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess as any, later);
        }
        expect(killProcess.mock.calls).toEqual([[-4242, 'SIGINT'], [-4242, 'SIGINT'], [-4242, 'SIGKILL']]);
        expect(run.stopSignalsSent).toEqual(['SIGINT', 'SIGINT', 'SIGKILL']);
    });

    it('is not counted, and throws nothing, when the signal cannot be sent', () => {
        const { run } = runWithOutputGone();
        const gone = vi.fn(() => {
            throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        });
        (run.child as any).kill = vi.fn(() => false);

        const press = requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', gone as any, later);

        expect(press).toMatchObject({ sent: false, press: 0 });
        expect(run.stopPresses).toBeUndefined();
    });

    it('sends the last signal when the kill timer cannot be set, and the kill when its timer fires', () => {
        const stages: WorkflowStopStages = { signals: ['SIGINT'], killAfterMs: 10 };
        const { run, killProcess } = runWithOutputGone();
        const cannotSchedule = vi.fn(() => closed()) as unknown as typeof setTimeout;

        expect(requestWorkflowStopByStages(run, stages, () => true, cannotSchedule, 'linux', killProcess as any, later)).toMatchObject({ sent: true });
        expect(killProcess.mock.calls).toEqual([[-4242, 'SIGINT']]);

        const second = runWithOutputGone();
        let fire: (() => void) | undefined;
        const schedule = vi.fn((callback: () => void) => {
            fire = callback;
            return 0;
        }) as unknown as typeof setTimeout;
        requestWorkflowStopByStages(second.run, stages, () => true, schedule, 'linux', second.killProcess as any, later);
        expect(() => fire!()).not.toThrow();
        expect(second.killProcess.mock.calls).toEqual([[-4242, 'SIGINT'], [-4242, 'SIGKILL']]);
        expect(second.run.stopSignalsSent).toEqual(['SIGINT', 'SIGKILL']);
    });

    it('ignores a double-click without throwing', () => {
        const { run, killProcess } = runWithOutputGone();
        let now = 5000;
        requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess as any, () => now);
        now += 10;
        expect(requestWorkflowStopByStages(run, TWICE, () => true, setTimeout, 'linux', killProcess as any, () => now)).toMatchObject({ ignored: true });
        expect(killProcess).toHaveBeenCalledTimes(1);
    });
});

describe('the stop as before, with its output gone', () => {
    it('still sends SIGTERM, and the kill after the grace period', () => {
        vi.useFakeTimers();
        try {
            const { run, killProcess } = runWithOutputGone();
            expect(requestWorkflowStop(run, () => true, setTimeout, 'linux', killProcess as any)).toBe(true);
            vi.runAllTimers();
            expect(killProcess.mock.calls).toEqual([[-4242, 'SIGTERM'], [-4242, 'SIGKILL']]);
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('a line for a run\'s output', () => {
    it('is written when the output takes it, and dropped when it throws', () => {
        const lines: string[] = [];
        sayToRunOutput({ appendLine: line => void lines.push(line) }, 'one');
        expect(lines).toEqual(['one']);
        expect(() => sayToRunOutput({ appendLine: closed }, 'two')).not.toThrow();
    });
});
