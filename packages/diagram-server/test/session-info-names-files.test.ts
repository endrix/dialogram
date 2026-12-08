import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import type { SessionInfoRow } from '@eclipse-glsp/server-mcp';
import { FileNamingSessionInfoMcpToolHandler, sessionFile } from '../src/server/session-info-names-files';

/**
 * `session-info` names the file of each session. The stock summary gave an id
 * and a diagram type only, the file was in `structuredContent` alone, and an
 * agent asked to edit its chat's file, with another diagram open, could not
 * tell which session was the file's: it answered that it had no session for it.
 */
const row = (sessionId: string, sourceUri: string, flags: Partial<SessionInfoRow> = {}): SessionInfoRow => ({
    sessionId,
    diagramType: 'workflow-diagram',
    sourceUri,
    readOnly: false,
    dirty: false,
    ...flags
});

function summary(rows: SessionInfoRow[]): string {
    const handler = new FileNamingSessionInfoMcpToolHandler();
    return (handler as unknown as { summarizeSessions(rows: SessionInfoRow[]): string }).summarizeSessions(rows);
}

describe('session-info names the file of each session', () => {
    it('gives each line its file, as a path', () => {
        const text = summary([
            row('workflow-diagram_1', 'file:///w/examples/15_report_pipeline.py'),
            row('workflow-diagram_2', 'file:///w/examples/14_html_report.py', { readOnly: true, dirty: true })
        ]);
        expect(text).toContain('- workflow-diagram_1: /w/examples/15_report_pipeline.py (workflow-diagram)');
        expect(text).toContain('- workflow-diagram_2: /w/examples/14_html_report.py (workflow-diagram, read-only, dirty)');
        expect(text.split('\n')[0]).toMatch(/^2 session\(s\)/);
    });

    it('says when a session has no file, and when there is no session', () => {
        expect(summary([row('d_3', '')])).toContain('- d_3: (no file) (workflow-diagram)');
        expect(summary([])).toBe('No active sessions.');
        // No type and no flag: no empty parentheses.
        expect(summary([row('d_4', 'file:///w/a.py', { diagramType: '' })]).split('\n')[1]).toBe('- d_4: /w/a.py');
    });

    it('keeps a URI that is not a file as written', () => {
        expect(sessionFile('untitled:Untitled-1')).toBe('untitled:Untitled-1');
        expect(sessionFile('file:///a%20b/c.py')).toBe('/a b/c.py');
    });
});
