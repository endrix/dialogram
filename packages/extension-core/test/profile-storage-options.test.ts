/**
 * The palette-suppression flag reaches the server.
 *
 * `supportsElementCreation` sits on the profile ROOT — it says something about the
 * diagram, not about storage — but it is read on the server by the tool-palette
 * provider, which sees only the storage runtime options. This is the fold, and
 * these tests pin the part of it that is not a pass-through: a profile that
 * suppresses creation while carrying no storage options still needs something
 * bound for the flag to arrive on, and the synthesized carrier must not answer any
 * OTHER question differently from its own absence.
 */
import { describe, expect, it } from 'vitest';
import { composeStorageRuntimeOptions } from '../src/extension/diagram/profile-storage-options';
import * as nodeFs from 'node:fs/promises';
import * as nodeOs from 'node:os';
import * as nodePath from 'node:path';
import { WorkflowDiagramMetadata } from '@dialogram/shared';
import { GraphGModelSource } from '@dialogram/diagram-server/model/graph-gmodel-source';
import { WorkflowSourceModelStorage } from '@dialogram/diagram-server/server/source-model-storage';

describe('composeStorageRuntimeOptions', () => {
    it("carries the profile's storage options through unchanged", () => {
        const storageOptions = {
            settingsNamespace: 'demo',
            operationPrefix: 'demo.ops',
            entityPaletteItems: [{ elementTypeId: 'node:task', label: 'Extra', description: 'x' }]
        };

        expect(composeStorageRuntimeOptions({ storageOptions })).toEqual({
            ...storageOptions,
            supportsElementCreation: undefined
        });
    });

    it('folds the suppression flag onto them', () => {
        const composed = composeStorageRuntimeOptions({
            storageOptions: { settingsNamespace: 'demo', operationPrefix: 'demo.ops' },
            supportsElementCreation: false
        });

        expect(composed?.supportsElementCreation).toBe(false);
        expect(composed?.settingsNamespace, 'the fold overwrote a value it does not own').toBe('demo');
    });

    it('synthesizes a carrier when a suppressing profile has no storage options', () => {
        // The defaults repeat what every reader of these options already applies
        // when nothing is bound (`?? ''`), so the carrier is invisible except for
        // the flag it exists to deliver.
        expect(composeStorageRuntimeOptions({ supportsElementCreation: false })).toEqual({
            settingsNamespace: '',
            operationPrefix: '',
            supportsElementCreation: false
        });
    });

    it('binds nothing for a profile that says neither', () => {
        // The control. Without it the synthesis above could be handing storage
        // options to profiles that never had any.
        expect(composeStorageRuntimeOptions({})).toBeUndefined();
        expect(composeStorageRuntimeOptions({ supportsElementCreation: true })).toBeUndefined();
    });

    it('gives a node list the families the canvas colours by, and nothing else them', () => {
        const viewer = { annotation: 'viewer', color: '#49a6b8' };
        const nodeList = { family: 'viewer', title: 'Viewers' };
        const base = { settingsNamespace: 'wf', operationPrefix: 'wf' };
        // The client's families, which a product may give the client alone.
        expect(composeStorageRuntimeOptions({ storageOptions: { ...base, nodeList }, clientBehavior: { nodeFamilies: [viewer] } } as any))
            .toMatchObject({ nodeList, clientNodeFamilies: [viewer] });
        // Without, the server reads its own (`attachNodeList`).
        expect(composeStorageRuntimeOptions({ storageOptions: { ...base, nodeList, nodeFamilies: [viewer] } } as any))
            .not.toHaveProperty('clientNodeFamilies');
        // No list, no families folded in: the server's own stay as they were.
        expect(composeStorageRuntimeOptions({ storageOptions: base, clientBehavior: { nodeFamilies: [viewer] } } as any))
            .not.toHaveProperty('clientNodeFamilies');
    });

    it('carries a profile that keeps no layout record into the options the server is made with', () => {
        // The server's sessions read it there (server-module.ts); the host's
        // store of view options reads the profile (view-options-host.ts
        // `viewOptionsStoreOf`).
        const composed = composeStorageRuntimeOptions({ storageOptions: { settingsNamespace: 'demo', operationPrefix: 'demo', keepLayoutRecord: false } });
        expect(composed?.keepLayoutRecord).toBe(false);
        expect(composeStorageRuntimeOptions({ storageOptions: { settingsNamespace: 'demo', operationPrefix: 'demo' } })).not.toHaveProperty('keepLayoutRecord');
    });
});

// ── The families the pictures read ──────────────────────────────────────────

describe('a profile whose families are in its client behaviour, with pictures and no node list', () => {
    const families = [{ annotation: 'holder', color: '#4fa97a' }];
    const profile = {
        storageOptions: { nodePictures: [{ family: 'holder', from: 'argument' as const, argument: { annotation: 'holder', name: 'file' } }] },
        clientBehavior: { nodeFamilies: families }
    };

    it('hands the server the client\'s families', () => {
        expect(composeStorageRuntimeOptions(profile as any)?.clientNodeFamilies).toEqual(families);
        // Without pictures and without a node list, as before: none.
        expect(composeStorageRuntimeOptions({ storageOptions: {}, clientBehavior: { nodeFamilies: families } } as any)?.clientNodeFamilies).toBeUndefined();
    });

    it('draws a source of such a family with the room of its picture', async () => {
        const dir = await nodeFs.realpath(await nodeFs.mkdtemp(nodePath.join(nodeOs.tmpdir(), 'profile-pictures-')));
        try {
            const u32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
            await nodeFs.writeFile(nodePath.join(dir, 'photo.png'), new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...u32(512), ...u32(512), 8, 6, 0, 0, 0, 0, 0, 0, 0]));
            const options = composeStorageRuntimeOptions(profile as any)!;
            const storage: any = new (WorkflowSourceModelStorage as any)();
            storage.storageOptions = options;
            const doc: any = {
                version: '1',
                graph: {
                    id: 'g',
                    nodes: [{
                        id: 'n:photo', kind: 'task', label: 'photo', type: 'Photo', scope: 'root',
                        ports: [{ id: 'p:out', name: 'out', direction: 'out', type: 'File' }],
                        meta: { definitionAnnotations: [{ name: 'holder', arguments: [{ name: 'file', value: '"photo.png"' }] }] }
                    }],
                    edges: [],
                    subgraphs: [{ id: 'root', kind: 'workflow' }]
                }
            };
            const pictures = await storage.pictureOptionsOf(doc, nodePath.join(dir, 'flow.src'));
            const model: any = new GraphGModelSource(options as any).transform(doc, { pictures });
            const node = model.graph.children.find((child: any) => child.args?.[WorkflowDiagramMetadata.ENTITY_NAME] === 'photo');
            expect(node.args[WorkflowDiagramMetadata.PICTURE_ROOM]).toMatchObject({ path: nodePath.join(dir, 'photo.png') });
            expect(node.size.width).toBeGreaterThan(140);
        } finally {
            await nodeFs.rm(dir, { recursive: true, force: true });
        }
    });
});
