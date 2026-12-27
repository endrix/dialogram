import { describe, expect, it } from 'vitest';
import { nodeArgsOf } from '@dialogram/shared';

describe('a placement\'s node arguments', () => {
    const args = { type: 'Text', placedFromCatalog: true, 'nodeArg:definedIn': '/ws/pkg/a.py', 'nodeArg:blank': ' ', 'nodeArg:': 'x', 'nodeArg:n': 3 };

    it('are passed only where the placement names a feature and the producer declares it', () => {
        const needing = { ...args, nodeArgsFeature: 'createNodeDefinedIn' };
        expect(nodeArgsOf(needing, { createNodeDefinedIn: true })).toEqual({ definedIn: '/ws/pkg/a.py' });
        expect(nodeArgsOf(needing, { createNodeDefinedIn: false })).toEqual({});
        expect(nodeArgsOf(needing, {})).toEqual({});
        expect(nodeArgsOf(needing, undefined)).toEqual({});
    });

    it('are none where the placement names no feature, whatever the producer declares', () => {
        expect(nodeArgsOf(args, undefined)).toEqual({});
        expect(nodeArgsOf(args, { createNodeDefinedIn: true })).toEqual({});
        expect(nodeArgsOf(undefined, { createNodeDefinedIn: true })).toEqual({});
    });

    it('never take a reserved name', () => {
        const needing = { nodeArgsFeature: 'f', 'nodeArg:definedIn': 'a.py', 'nodeArg:type': 'Other', 'nodeArg:expressions': 'x' };
        expect(nodeArgsOf(needing, { f: true }, ['type', 'expressions'])).toEqual({ definedIn: 'a.py' });
    });
});
