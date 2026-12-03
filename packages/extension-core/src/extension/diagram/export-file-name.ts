import * as path from 'path';

/**
 * The name an export is offered under, before its extension: the name the
 * diagram gave, else the name of its source file without the extension
 * (`fir` for `fir.mlir`, `fir.llvm` for `fir.llvm.mlir`), else `diagram`.
 * A product whose diagram has no name of its own would otherwise have
 * every export offered as `diagram.svg`.
 */
export function exportBaseName(name: unknown, documentUri: string): string {
    if (typeof name === 'string' && name.length > 0) {
        return name;
    }
    let sourcePath = '';
    try {
        sourcePath = decodeURIComponent(new URL(documentUri).pathname);
    } catch {
        sourcePath = '';
    }
    const base = path.posix
        .parse(sourcePath)
        .name.replace(/[^\w.-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '')
        .slice(0, 80);
    return base.length > 0 ? base : 'diagram';
}
