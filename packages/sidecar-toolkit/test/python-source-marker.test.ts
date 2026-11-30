// A Python file that is a product's: an import of its package and one of its
// decorators, in the forms products' sources write them.
import { describe, expect, it } from 'vitest';
import { pythonDecoratorMarker } from '../src/python-source-marker.js';

const dataflow = pythonDecoratorMarker({ packages: ['lab.flow'], decorators: ['actor', 'network'] });
const steps = pythonDecoratorMarker({ packages: ['steps'], decorators: ['workflow', 'task', 'agent'] });
const is = (marker: (text: string, file: string) => boolean, text: string): boolean => marker(text, '/w/f.py');

describe('a Python file of the product', () => {
    it('takes a decorator imported from the package', () => {
        expect(is(dataflow, 'from lab.flow import actor, Port\n\n@actor\nclass A:\n    pass\n')).toBe(true);
        expect(is(steps, 'from steps import task\n\n@task(retries=2)\ndef t():\n    pass\n')).toBe(true);
    });

    it('takes the decorator through the module, under any name', () => {
        expect(is(dataflow, 'import lab.flow as lf\n\n@lf.network\ndef top():\n    pass\n')).toBe(true);
        expect(is(dataflow, 'import lab.flow\n\n@lab.flow.actor\nclass A: ...\n')).toBe(true);
        expect(is(dataflow, 'from lab import flow\n\n@flow.actor\nclass A: ...\n')).toBe(true);
        expect(is(steps, 'import steps\n\n@steps.agent\ndef a():\n    pass\n')).toBe(true);
    });

    it('takes a decorator imported under another name, by that name', () => {
        expect(is(steps, 'from steps import workflow as flow\n\n@flow\ndef main():\n    pass\n')).toBe(true);
    });

    it('reads an import list across lines, with comments in it', () => {
        const text = 'from lab.flow import (\n    Port,  # the ports\n    network,\n)\n\n@network\ndef top(): ...\n';
        expect(is(dataflow, text)).toBe(true);
    });

    it('takes a submodule of the package, and a decorator inside a class or behind another', () => {
        expect(is(dataflow, 'from lab.flow.types import Token\nfrom lab.flow import actor\n\nclass N:\n    @staticmethod\n    @actor\n    def a(): ...\n')).toBe(true);
    });

    it('takes CRLF line ends and a trailing comment after the decorator', () => {
        expect(is(steps, 'from steps import agent\r\n\r\n@agent  # the reviewer\r\ndef r():\r\n    pass\r\n')).toBe(true);
    });
});

describe('a Python file that is not the product\'s', () => {
    it('refuses the decorator name without the import', () => {
        expect(is(steps, 'from celery import Celery\napp = Celery()\n\n@app.task\ndef t(): ...\n')).toBe(false);
        expect(is(dataflow, '@actor\nclass A: ...\n')).toBe(false);
    });

    it('refuses the import without a decorator: token types, benches, scripts', () => {
        expect(is(dataflow, 'from lab.flow import Port\n\nTOKEN = Port(int)\n')).toBe(false);
        expect(is(steps, 'import steps\n\nsteps.run("main")\n')).toBe(false);
    });

    it('refuses a package that only starts with the same letters', () => {
        expect(is(steps, 'from stepsize import task\n\n@task\ndef t(): ...\n')).toBe(false);
        expect(is(dataflow, 'from lab.flowers import actor\n\n@actor\nclass A: ...\n')).toBe(false);
    });

    it('refuses a decorator whose name only starts with the same letters, or is an attribute of one', () => {
        expect(is(dataflow, 'from lab.flow import actor\n\n@actor_helper\ndef h(): ...\n')).toBe(false);
        expect(is(dataflow, 'from lab.flow import actor\n\n@actor.register\ndef h(): ...\n')).toBe(false);
    });

    it('refuses a commented-out import', () => {
        expect(is(steps, '# from steps import task\n\n@task\ndef t(): ...\n')).toBe(false);
    });

    it('refuses an empty file', () => {
        expect(is(steps, '')).toBe(false);
    });
});
