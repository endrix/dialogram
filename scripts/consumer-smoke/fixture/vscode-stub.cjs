// `vscode` outside VS Code: every property, call and construction gives the stub back.
const handler = {
    get: (target, key) => (key === '__esModule' ? false : typeof key === 'symbol' ? undefined : stub),
    apply: () => stub,
    construct: () => stub
};
const stub = new Proxy(function vscode() {}, handler);
module.exports = stub;
