import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { openInPlaceOf } from '../src/extension/diagram/viewer-actions';

describe('what an open of a target opens (DiagramProfile.openTargetOf)', () => {
    const target = vscode.Uri.file('/w/run/report');

    it('is the file the product names in its place', async () => {
        const opened = await openInPlaceOf(target, async uri => uri === target.toString() ? vscode.Uri.file('/w/run/report/Report.md').toString() : undefined);
        expect(opened.toString()).toBe(vscode.Uri.file('/w/run/report/Report.md').toString());
    });

    it('is the target where the product has no rule, names nothing, or its rule fails', async () => {
        expect(await openInPlaceOf(target, undefined)).toBe(target);
        expect(await openInPlaceOf(target, async () => undefined)).toBe(target);
        expect(await openInPlaceOf(target, async () => ' ')).toBe(target);
        expect(await openInPlaceOf(target, async () => { throw new Error('no'); })).toBe(target);
    });

    it('is the target where the rule has not answered within the bound, and the answer that comes later is not taken', async () => {
        let answer: ((uri: string) => void) | undefined;
        const started = Date.now();
        const opened = await openInPlaceOf(target, () => new Promise<string>(resolve => { answer = resolve; }), 50);
        expect(opened).toBe(target);
        expect(Date.now() - started).toBeLessThan(2000);
        answer?.(vscode.Uri.file('/w/run/report/Report.md').toString());
    });

    it('is the target where the rule names anything but a file: URI', async () => {
        expect(await openInPlaceOf(target, async () => 'https://example.invalid/Report.md')).toBe(target);
        expect(await openInPlaceOf(target, async () => 'command:workbench.action.quit')).toBe(target);
        expect(await openInPlaceOf(target, async () => 'untitled:Report.md')).toBe(target);
    });
});
