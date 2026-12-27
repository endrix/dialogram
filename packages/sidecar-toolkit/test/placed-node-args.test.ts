import { describe, expect, it } from 'vitest';
import { nodeArgsOf } from '@dialogram/shared';

describe('a placement\'s node arguments', () => {
    const args = { type: 'Text', placedFromCatalog: true, 'nodeArg:definedIn': '/ws/pkg/a.py', 'nodeArg:blank': ' ', 'nodeArg:': 'x', 'nodeArg:n': 3 };

    it('are its `nodeArg:` strings, by their names, where it needs no feature', () => {
        expect(nodeArgsOf(args, undefined)).toEqual({ definedIn: '/ws/pkg/a.py' });
        expect(nodeArgsOf(undefined, undefined)).toEqual({});
    });

    it('are passed only where the producer declares the feature they need', () => {
        const needing = { ...args, nodeArgsFeature: 'createNodeDefinedIn' };
        expect(nodeArgsOf(needing, { createNodeDefinedIn: true })).toEqual({ definedIn: '/ws/pkg/a.py' });
        expect(nodeArgsOf(needing, { createNodeDefinedIn: false })).toEqual({});
        expect(nodeArgsOf(needing, {})).toEqual({});
        expect(nodeArgsOf(needing, undefined)).toEqual({});
    });
});
