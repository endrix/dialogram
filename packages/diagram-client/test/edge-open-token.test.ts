/**
 * An edge offers Open for a last token that is a file. A token carried as
 * text ('plan', a sentence) opened as a path was a file that does not exist.
 */
import { describe, expect, it } from 'vitest';
import { fileUriFromFsPath, openableTokenPath } from '../src/edge-open-mouse-listener';

describe('openableTokenPath', () => {
    it('opens an absolute path, a Windows path, a share and a file URI', () => {
        expect(openableTokenPath('/w/wf-out/r1/work/edge-tokens/q__0.json')).toBe('/w/wf-out/r1/work/edge-tokens/q__0.json');
        expect(openableTokenPath('C:\\runs\\r1\\report.html')).toBe('C:\\runs\\r1\\report.html');
        expect(openableTokenPath('c:/runs/r1/report.html')).toBe('c:/runs/r1/report.html');
        expect(openableTokenPath('\\\\server\\share\\out.md')).toBe('\\\\server\\share\\out.md');
        expect(openableTokenPath('file:///w/out.md')).toBe('file:///w/out.md');
        expect(openableTokenPath('https://ci.example/run/42/report')).toBe('https://ci.example/run/42/report');
        expect(openableTokenPath('//server/share/out.md')).toBe('//server/share/out.md');
        expect(openableTokenPath('/home/u/My Docs/out.md')).toBe('/home/u/My Docs/out.md');
        expect(openableTokenPath('C:\\Program Files\\out.md')).toBe('C:\\Program Files\\out.md');
        expect(openableTokenPath('  /w/out.md  ')).toBe('/w/out.md');
    });

    it('opens the last of a list, as before', () => {
        expect(openableTokenPath(['/w/a.md', '/w/b.md'])).toBe('/w/b.md');
        expect(openableTokenPath(['/w/a.md', 'plan'])).toBeUndefined();
    });

    it('offers nothing for a token carried as text', () => {
        expect(openableTokenPath('plan')).toBeUndefined();
        expect(openableTokenPath('dataflow workflows')).toBeUndefined();
        expect(openableTokenPath('report.html')).toBeUndefined();
        expect(openableTokenPath('/w/a.md\nand more')).toBeUndefined();
        expect(openableTokenPath('')).toBeUndefined();
        expect(openableTokenPath(3)).toBeUndefined();
        expect(openableTokenPath({ path: '/w/a.md' })).toBeUndefined();
        expect(openableTokenPath(undefined)).toBeUndefined();
        expect(openableTokenPath('/ 2')).toBeUndefined();
        expect(openableTokenPath('/plan the next step')).toBeUndefined();
        expect(openableTokenPath('C:/ is full')).toBeUndefined();
        expect(openableTokenPath('https:// later')).toBeUndefined();
        expect(openableTokenPath('file:')).toBeUndefined();
        expect(openableTokenPath('\\\\ x')).toBeUndefined();
    });
});

describe('fileUriFromFsPath', () => {
    it('makes a file URI of each kind of absolute path, a # or ? kept in its name', () => {
        expect(fileUriFromFsPath('/w/wf-out/r1/report.md')).toBe('file:///w/wf-out/r1/report.md');
        expect(fileUriFromFsPath('/w/wf-out/r#1/a b?.md')).toBe('file:///w/wf-out/r%231/a%20b%3F.md');
        expect(fileUriFromFsPath('/w/back\\slash.md')).toBe('file:///w/back%5Cslash.md');
        expect(fileUriFromFsPath('C:\\runs\\r1\\report.html')).toBe('file:///C:/runs/r1/report.html');
        expect(fileUriFromFsPath('c:/runs/r1/report.html')).toBe('file:///c:/runs/r1/report.html');
        expect(fileUriFromFsPath('\\\\server\\share\\out.md')).toBe('file://server/share/out.md');
        expect(fileUriFromFsPath('file:///w/out.md')).toBe('file:///w/out.md');
        expect(fileUriFromFsPath('//server/share/out.md')).toBe('file://server/share/out.md');
        expect(fileUriFromFsPath('https://ci.example/run/42/report')).toBe('https://ci.example/run/42/report');
    });
});
