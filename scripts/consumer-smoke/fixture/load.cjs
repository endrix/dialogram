// Loads the host bundle of the fixture in Node, with the stub for `vscode`, and prints what
// `loaded()` says. Every module of the platform runs as the bundle loads: its decorators too.
const Module = require('node:module');
const path = require('node:path');
const stub = path.join(__dirname, 'vscode-stub.cjs');
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    return request === 'vscode' ? stub : resolve.call(this, request, ...rest);
};
const bundle = require(path.resolve(process.argv[2]));
process.stdout.write(JSON.stringify(bundle.loaded()));
