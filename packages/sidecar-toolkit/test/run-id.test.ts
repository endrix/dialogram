// The id the driver gives a run it starts (`run-id.ts`): in the form a tool
// gives its own runs, the time first, but with a random part twice as long,
// so that no id a tool makes is ever one the driver made, and two windows that
// start a run in the same millisecond draw two different ids.
import { describe, expect, it } from 'vitest';
import { newRunId } from '../src/run-id';

describe('the id the driver gives a run', () => {
    it('is the start time in UTC, then 16 hex digits, in characters a folder name keeps', () => {
        const id = newRunId(new Date('2026-12-25T17:46:43.460Z'));
        expect(id).toMatch(/^2026-12-25T17-46-43-460Z_[0-9a-f]{16}$/);
        expect(id.replace(/[^a-zA-Z0-9_-]/g, '-')).toBe(id);
    });

    it('is never one in the form a tool makes for itself, whose random part has 8 hex digits', () => {
        const toolsForm = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f]{8}$/;
        expect(toolsForm.test(newRunId())).toBe(false);
    });

    it('differs for runs started in the same millisecond', () => {
        const at = new Date('2026-12-25T17:46:43.460Z');
        const ids = new Set(Array.from({ length: 1000 }, () => newRunId(at)));
        expect(ids.size).toBe(1000);
    });
});
