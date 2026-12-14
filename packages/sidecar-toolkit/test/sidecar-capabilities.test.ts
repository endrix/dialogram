import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, it, expect } from 'vitest';
import { canonicalSidecarOp, getSidecarCapabilities, parseCapabilitiesDiagnostic } from '../src/sidecar-capabilities.js';

describe('parseCapabilitiesDiagnostic', () => {
  it('parses the v2 flat shape (wfpy) with bare canonical ops', () => {
    const caps = parseCapabilitiesDiagnostic(
      {
        protocolVersion: 2,
        supportedOps: ['exportGraph', 'createNode', 'connect', 'getCapabilities'],
        features: { sourceTruthEdits: true, controlFlow: true },
      },
      'wfpy'
    );
    expect(caps?.protocolVersion).toBe(2);
    expect(caps?.supportedOps.has('exportGraph')).toBe(true);
    expect(caps?.supportedOps.has('connect')).toBe(true);
    expect(caps?.features.controlFlow).toBe(true);
  });

  it('parses the calpy flat shape and folds legacy aliases to canonical', () => {
    const caps = parseCapabilitiesDiagnostic(
      {
        protocolVersion: 2,
        supportedOps: ['exportGraph', 'connect', 'createNode'],
        features: { sourceTruthEdits: false, stableIds: true },
        capabilities: { sidecarProtocolVersion: 1, supportedOps: ['calpy.connectPorts'] },
      },
      'calpy'
    );
    // Both lists are read; connect already canonical, connectPorts folds to it.
    expect(caps?.supportedOps.has('connect')).toBe(true);
    expect([...(caps?.supportedOps ?? [])].sort()).toEqual(['connect', 'createNode', 'exportGraph']);
    expect(caps?.features.stableIds).toBe(true);
  });

  it('falls back to the legacy nested shape and strips the prefix + folds aliases', () => {
    const caps = parseCapabilitiesDiagnostic(
      {
        capabilities: {
          sidecarProtocolVersion: 1,
          supportedOps: ['calpy.exportNetworkGraph', 'calpy.connectPorts', 'calpy.createNode', 'calpy.renameActor'],
        },
      },
      'calpy'
    );
    expect(caps?.protocolVersion).toBe(1);
    expect(caps?.supportedOps.has('exportGraph')).toBe(true); // exportNetworkGraph → exportGraph
    expect(caps?.supportedOps.has('connect')).toBe(true); // connectPorts → connect
    expect(caps?.supportedOps.has('renameNode')).toBe(true); // renameActor → renameNode
    expect(caps?.supportedOps.has('createNode')).toBe(true);
    expect(caps?.features).toEqual({});
  });

  it('returns undefined when no ops are advertised', () => {
    expect(parseCapabilitiesDiagnostic({}, 'wfpy')).toBeUndefined();
    expect(parseCapabilitiesDiagnostic(undefined, 'wfpy')).toBeUndefined();
  });

  it('gives the canonical name of an op, prefixed or bare', () => {
    expect(canonicalSidecarOp('ndf.createNode', 'ndf')).toBe('createNode');
    expect(canonicalSidecarOp('createNode', 'ndf')).toBe('createNode');
    expect(canonicalSidecarOp('calpy.connectPorts', 'calpy')).toBe('connect');
    expect(canonicalSidecarOp('exportWorkflowGraph')).toBe('exportGraph');
  });

  it('strips the prefixes of the product alone: another word before a dot is part of the name', () => {
    expect(canonicalSidecarOp('legacy.createNode', ['calpy', 'legacy'])).toBe('createNode');
    expect(canonicalSidecarOp('view.createNode', 'ndf')).toBe('view.createNode');
    expect(canonicalSidecarOp('ndf.view.export', 'ndf')).toBe('view.export');
    expect(canonicalSidecarOp('.createNode', '')).toBe('.createNode');
    const caps = parseCapabilitiesDiagnostic({ supportedOps: ['ndf.createNode', 'view.deleteNode'] }, 'ndf');
    expect([...(caps?.supportedOps ?? [])]).toEqual(['createNode', 'view.deleteNode']);
  });
});

describe('getSidecarCapabilities', () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  it('keeps an answer, and asks again after an ask that got none', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sidecar-caps-'));
    dirs.push(dir);
    const asks = path.join(dir, 'asks');
    const answer = path.join(dir, 'answer.json');
    const sidecar = path.join(dir, 'p-sidecar');
    // A sidecar that fails until its answer is there, and counts the asks.
    writeFileSync(sidecar, `#!/bin/sh\necho ask >> '${asks}'\ncat > /dev/null\ncat '${answer}'\n`, { mode: 0o755 });
    const file = path.join(dir, 'a.py');
    writeFileSync(file, '');
    const options = { sidecarCommand: sidecar, sidecarOperationPrefix: 'p' };
    const asked = () => readFileSync(asks, 'utf8').trim().split('\n').length;

    expect(await getSidecarCapabilities(file, options)).toBeUndefined();
    writeFileSync(answer, JSON.stringify({ status: 'ok', diagnostic: { supportedOps: ['p.createNode'] } }));
    expect([...((await getSidecarCapabilities(file, options))?.supportedOps ?? [])]).toEqual(['createNode']);
    expect(asked()).toBe(2);
    await getSidecarCapabilities(file, options);
    expect(asked()).toBe(2);
  });

  it('keeps the refusal of a sidecar that has no getCapabilities', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sidecar-caps-'));
    dirs.push(dir);
    const asks = path.join(dir, 'asks');
    const sidecar = path.join(dir, 'p-sidecar');
    writeFileSync(
      sidecar,
      `#!/bin/sh\necho ask >> '${asks}'\ncat > /dev/null\necho '{"status":"error","message":"unknown op"}'\n`,
      { mode: 0o755 }
    );
    const options = { sidecarCommand: sidecar, sidecarOperationPrefix: 'p' };
    expect(await getSidecarCapabilities(path.join(dir, 'a.py'), options)).toBeUndefined();
    expect(await getSidecarCapabilities(path.join(dir, 'b.py'), options)).toBeUndefined();
    expect(readFileSync(asks, 'utf8').trim().split('\n')).toHaveLength(1);
  });

  it('reads the ops under every prefix the product accepts', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sidecar-caps-'));
    dirs.push(dir);
    const sidecar = path.join(dir, 'p-sidecar');
    const answer = JSON.stringify({ status: 'ok', diagnostic: { supportedOps: ['p.createNode', 'q.deleteNode'] } });
    writeFileSync(sidecar, `#!/bin/sh\ncat > /dev/null\necho '${answer}'\n`, { mode: 0o755 });
    const options = { sidecarCommand: sidecar, sidecarOperationPrefix: 'p' };
    const opsOf = async (accepted?: string[]) =>
      [...((await getSidecarCapabilities(path.join(dir, 'a.py'), { ...options, acceptedOperationPrefixes: accepted }))?.supportedOps ?? [])];
    expect(await opsOf()).toEqual(['createNode', 'q.deleteNode']);
    expect(await opsOf(['p', 'q'])).toEqual(['createNode', 'deleteNode']);
  });
});
