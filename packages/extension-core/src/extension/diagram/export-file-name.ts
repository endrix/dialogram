import * as path from 'path';

/**
 * The name an export is offered under, before its extension: the name the
 * diagram gave, else the name of its source file without the extension
 * (`fir` for `fir.mlir`, `fir.llvm` for `fir.llvm.mlir`), else `diagram`.
 * A product whose diagram has no name of its own would otherwise have
 * every export offered as `diagram.svg`.
 *
 * The source is the file the editor was opened on. A view opened in place
 * of another file's is named after the editor's file unless it has a name
 * of its own, as a product's navigation gives it.
 *
 * Either name is cleaned as the client cleans one (`svgFileName`): no
 * folder, no character a file system refuses, no leading dot that would
 * hide the file, at most 80 characters.
 */
export function exportBaseName(name: unknown, documentUri: string): string {
    const given = typeof name === 'string' ? cleaned(name) : '';
    if (given.length > 0) {
        return given;
    }
    let sourcePath = '';
    try {
        sourcePath = decodeURIComponent(new URL(documentUri).pathname);
    } catch {
        sourcePath = '';
    }
    const fromSource = cleaned(path.posix.parse(sourcePath).name);
    return fromSource.length > 0 ? fromSource : 'diagram';
}

function cleaned(raw: string): string {
    return raw
        .replace(/[^\w.-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[_.]+|_+$/g, '')
        .slice(0, 80);
}
