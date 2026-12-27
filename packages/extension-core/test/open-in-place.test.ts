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
});
