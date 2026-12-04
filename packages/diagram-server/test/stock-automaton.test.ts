/**
 * An automaton in the stock look for a product's own server
 * (stock-automaton.ts): the graph source's states and transitions under the
 * product's ids, placed by the engine's own placement (automaton-layout.ts),
 * which a product calls for an automaton in a frame of its own.
 */
import { describe, expect, it } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { WorkflowDiagramConstants, WorkflowDiagramMetadata, WorkflowDiagramTypes, overlapArea, stateWidth } from '@dialogram/shared';
import { stockAutomaton, type StockTransition } from '../src/model/stock-automaton';
import { automatonDrawingBox, placeAutomatonStates } from '../src/server/automaton-layout';

/** A fetch loop as an `ats.fsm` names its states: by its ops' ids, not by their names. */
const STATES = [
    { id: 'op:fsm#s0', name: 'fetch', initial: true },
    { id: 'op:fsm#s1', name: 'exec' },
    { id: 'op:fsm#s2', name: 'trap' }
];
const t = (id: string, from: string, to: string, label: string): StockTransition => ({ id, from: `op:fsm#${from}`, to: `op:fsm#${to}`, label });
const TRANSITIONS = [
    t('c0', 's0', 's0', 'take_irq'),
    t('c1', 's0', 's0', 'boot'),
    t('c2', 's0', 's1', 'launch'),
    t('c3', 's1', 's0', 'exec_done'),
    t('c4', 's1', 's2', 'to_trap'),
    t('c5', 's2', 's2', 'trap_halt'),
    t('c6', 's2', 'gone', 'nowhere')
];

describe('a stock automaton for a product', () => {
    const { states, transitions } = stockAutomaton(STATES, TRANSITIONS);

    it("makes each state a pill under the product's id, as wide as its name, the initial one marked", () => {
        expect(states.map(state => state.id)).toEqual(['op:fsm#s0', 'op:fsm#s1', 'op:fsm#s2']);
        for (const [n, state] of states.entries()) {
            expect(state.type).toBe(WorkflowDiagramTypes.NODE_STATE);
            expect(state.size).toEqual({ width: stateWidth(STATES[n].name), height: WorkflowDiagramConstants.STATE_HEIGHT_PX });
            expect(state.args?.[WorkflowDiagramMetadata.ENTITY_NAME]).toBe(STATES[n].name);
            expect(state.args?.[WorkflowDiagramMetadata.AST_PATH]).toBe(state.id);
            expect(state.args?.['wf:scope']).toBeUndefined();
        }
        expect(states[0].args?.[WorkflowDiagramMetadata.STATE_INITIAL]).toBe(true);
        expect(states[1].args?.[WorkflowDiagramMetadata.STATE_INITIAL]).toBeUndefined();
    });

    it('keeps every transition between two states given, a loop and two the same way among them, under its id', () => {
        expect(transitions.map(edge => edge.id)).toEqual(['c0', 'c1', 'c2', 'c3', 'c4', 'c5']);
        for (const edge of transitions) {
            expect(edge.type).toBe(WorkflowDiagramTypes.EDGE_TRANSITION);
            expect(edge.args?.[WorkflowDiagramMetadata.AST_PATH]).toBe(edge.id);
        }
        const launch = transitions.find(edge => edge.id === 'c2')!;
        expect([launch.sourceId, launch.targetId]).toEqual(['op:fsm#s0', 'op:fsm#s1']);
        expect(launch.args?.[WorkflowDiagramMetadata.EDGE_LABEL]).toBe('launch');
        expect(launch.args?.['wf:from']).toBe('fetch');
        expect(launch.args?.['wf:to']).toBe('exec');
        expect(launch.args?.[WorkflowDiagramMetadata.TRANSITION_LABEL_WIDTH]).toBeGreaterThan(0);
    });

    it('is placed by the placement a product calls, the states apart and inside what is drawn', async () => {
        const placement = await placeAutomatonStates(new ELK(), states, transitions);
        expect(placement?.transitions).toBe(6);
        const boxes = states.map(state => ({ ...state.position!, ...state.size! }));
        for (const [n, a] of boxes.entries()) {
            for (const b of boxes.slice(n + 1)) {
                expect(overlapArea(a, b)).toBe(0);
            }
        }
        const drawn = automatonDrawingBox(states, transitions)!;
        for (const box of boxes) {
            expect(box.x).toBeGreaterThanOrEqual(drawn.x);
            expect(box.y).toBeGreaterThanOrEqual(drawn.y);
            expect(box.x + box.width).toBeLessThanOrEqual(drawn.x + drawn.width);
            expect(box.y + box.height).toBeLessThanOrEqual(drawn.y + drawn.height);
        }
    });

    it('folds no run and draws no toggle: every state and every transition of a chain is kept', () => {
        const chain = ['a', 'b', 'c', 'd', 'e'].map((name, n) => ({ id: `op:${name}`, name, initial: n === 0 }));
        const ways = chain.map((state, n) => ({
            id: `w${n}`, from: state.id, to: chain[(n + 1) % chain.length].id, label: `to_${chain[(n + 1) % chain.length].name}`
        }));
        const drawn = stockAutomaton(chain, ways);
        expect(drawn.states.map(state => state.id)).toEqual(chain.map(state => state.id));
        expect(drawn.transitions.map(edge => [edge.sourceId, edge.targetId])).toEqual(ways.map(way => [way.from, way.to]));
        for (const state of drawn.states) {
            expect(state.args?.[WorkflowDiagramMetadata.STATE_RUN]).toBeUndefined();
            expect(state.args?.[WorkflowDiagramMetadata.STATE_RUN_OPEN]).toBeUndefined();
            expect(state.args?.[WorkflowDiagramMetadata.STATE_STEPS]).toBeUndefined();
        }
    });

    it('makes the ways into a hub stubs, as every producer\'s automaton does', () => {
        const spokes = ['s1', 's2', 's3', 's4', 's5'];
        const hub = stockAutomaton(
            [{ id: 'hub', name: 'hub', initial: true }, ...spokes.map(id => ({ id, name: id }))],
            spokes.flatMap(id => [{ id: `out_${id}`, from: 'hub', to: id, label: `go_${id}` }, { id: `back_${id}`, from: id, to: 'hub', label: `back_${id}` }])
        );
        const back = hub.transitions.filter(edge => edge.id.startsWith('back_'));
        expect(back).toHaveLength(5);
        expect(back.every(edge => edge.args?.[WorkflowDiagramMetadata.TRANSITION_STUB] === true)).toBe(true);
        expect(back.every(edge => edge.targetId === 'hub')).toBe(true);
    });

    it('places nothing when there is no state', async () => {
        expect(await placeAutomatonStates(new ELK(), [], [])).toBeUndefined();
    });
});
