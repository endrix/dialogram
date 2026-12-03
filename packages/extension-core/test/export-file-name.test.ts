/**
 * The name an export is offered under (export-file-name.ts): the diagram's
 * own, else its source file's, else `diagram`.
 */
import { describe, expect, it } from 'vitest';
import { exportBaseName } from '../src/extension/diagram/export-file-name';

describe('the name an export is offered under', () => {
    it('is the name the diagram gave', () => {
        expect(exportBaseName('top', 'file:///work/designs/picorv32.v')).toBe('top');
    });

    it('is the source file without its extension when the diagram gave none', () => {
        expect(exportBaseName(undefined, 'file:///work/ws/fir.mlir')).toBe('fir');
        expect(exportBaseName('', 'file:///work/ws/Top_SW_array.llvm.mlir')).toBe('Top_SW_array.llvm');
        expect(exportBaseName(undefined, 'file:///work/my%20designs/a%20b.sv')).toBe('a_b');
        expect(exportBaseName(undefined, 'untitled:Untitled-1')).toBe('Untitled-1');
    });

    it('is `diagram` when neither says anything', () => {
        expect(exportBaseName(undefined, 'not a uri')).toBe('diagram');
        expect(exportBaseName(42, 'file:///')).toBe('diagram');
    });
});
