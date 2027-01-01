/**
 * M4-1 · state machine — full legal-transition matrix + ordinal priority.
 *
 * The M2 suite (A-M2-01) already walks every pair once. This file is the
 * contract: it pins the states / legal edges / rejected edges as INDEPENDENT
 * hand-written expectations (not derived from the implementation), and covers
 * the M4 additions (ordinal priority, matrix view, predicates).
 *
 * D-383: the 7 original states and their 13 edges are ALL preserved verbatim;
 * three pause edges were appended (Running->Paused, Paused->ReadyWithInfo,
 * Paused->Canceled) → 8 states, 16 legal edges, 48 rejected edges (8x8=64).
 */
import { describe, it, expect } from 'vitest';
import {
  TASK_STATES, LEGAL_TRANSITIONS, STATE_ORDINAL,
  canTransition, assertTransition, allTransitions, legalTargets,
  transitionMatrix, statePriority, compareStatePriority,
  isActive, isSettled, isTerminal, isRestartable, stateLabelKey,
  IllegalTaskTransitionError,
} from '@ytvdlt/core';
import type { TaskState } from '@ytvdlt/shared';

/** Hand-written expectation: exactly these 16 edges are legal (13 + 3 D-383 pause edges). */
const EXPECTED_LEGAL: ReadonlyArray<readonly [TaskState, TaskState]> = [
  ['Idle', 'FetchingInfo'],
  ['FetchingInfo', 'ReadyWithInfo'],
  ['FetchingInfo', 'Error'],
  ['FetchingInfo', 'Canceled'],
  ['ReadyWithInfo', 'Running'],
  ['ReadyWithInfo', 'Canceled'],
  ['Running', 'Completed'],
  ['Running', 'Error'],
  ['Running', 'Canceled'],
  ['Error', 'ReadyWithInfo'],
  ['Error', 'Idle'],
  ['Canceled', 'ReadyWithInfo'],
  ['Canceled', 'Idle'],
  // D-383: pause / resume / cancel-while-paused.
  ['Running', 'Paused'],
  ['Paused', 'ReadyWithInfo'],
  ['Paused', 'Canceled'],
];

/** Hand-written expectation: the 8 ordinals (Idle lowest, Paused highest — appended by D-383). */
const EXPECTED_ORDINAL: Readonly<Record<TaskState, number>> = {
  Idle: 0, FetchingInfo: 1, ReadyWithInfo: 2, Running: 3,
  Completed: 4, Error: 5, Canceled: 6, Paused: 7,
};

const key = (pair: readonly [TaskState, TaskState]): string => `${pair[0]}->${pair[1]}`;

describe('M4-1 · eight states (7 original + D-383 Paused)', () => {
  it('exposes exactly the 8 documented states in order', () => {
    expect([...TASK_STATES]).toEqual([
      'Idle', 'FetchingInfo', 'ReadyWithInfo', 'Running', 'Completed', 'Error', 'Canceled', 'Paused',
    ]);
    expect(TASK_STATES).toHaveLength(8);
    expect(new Set(TASK_STATES).size).toBe(8);
  });

  it('the 16 legal edges match the hand-written matrix exactly (no extra, no missing)', () => {
    expect(LEGAL_TRANSITIONS).toHaveLength(16);
    expect(new Set(LEGAL_TRANSITIONS.map(key))).toEqual(new Set(EXPECTED_LEGAL.map(key)));
    expect(EXPECTED_LEGAL.every(([from, to]) => canTransition(from, to))).toBe(true);
  });

  it('D-383 keeps all 13 original edges untouched and appends exactly 3 pause edges', () => {
    const original13 = EXPECTED_LEGAL.slice(0, 13);
    for (const [from, to] of original13) expect(canTransition(from, to)).toBe(true);
    const pauseEdges = LEGAL_TRANSITIONS.filter(([from, to]) => from === 'Paused' || to === 'Paused');
    expect(new Set(pauseEdges.map(key)))
      .toEqual(new Set(['Running->Paused', 'Paused->ReadyWithInfo', 'Paused->Canceled']));
  });

  it('Completed is terminal: zero legal outbound edges', () => {
    expect(isTerminal('Completed')).toBe(true);
    expect(legalTargets('Completed')).toHaveLength(0);
    for (const to of TASK_STATES) {
      expect(canTransition('Completed', to)).toBe(false);
      expect(isTerminal(to)).toBe(to === 'Completed');
    }
  });
});

describe('M4-1 · legal transition matrix (8x8 = 64)', () => {
  it('transitionMatrix() has 16 true cells and 48 false cells', () => {
    const matrix = transitionMatrix();
    expect(matrix).toHaveLength(8);
    for (const row of matrix) expect(row).toHaveLength(8);
    let legal = 0;
    for (const [i, from] of TASK_STATES.entries()) {
      for (const [j, to] of TASK_STATES.entries()) {
        const expected = EXPECTED_LEGAL.some(([f, t]) => f === from && t === to);
        expect(matrix[i]?.[j]).toBe(expected);
        if (matrix[i]?.[j] === true) legal += 1;
      }
    }
    expect(legal).toBe(16);
    expect(64 - legal).toBe(48);
  });

  it('every one of the 48 illegal pairs is rejected individually', () => {
    let rejected = 0;
    for (const [from, to] of allTransitions()) {
      if (EXPECTED_LEGAL.some(([f, t]) => f === from && t === to)) continue;
      expect(() => assertTransition(from, to), `${from}->${to}`).toThrow(IllegalTaskTransitionError);
      rejected += 1;
    }
    expect(rejected).toBe(48);
  });

  it('rejections carry the exact from/to pair (for diagnostics + UI copy)', () => {
    for (const [from, to] of allTransitions()) {
      if (canTransition(from, to)) continue;
      try {
        assertTransition(from, to);
        expect.unreachable(`${from}->${to} must throw`);
      } catch (error) {
        expect(error).toBeInstanceOf(IllegalTaskTransitionError);
        const illegal = error as IllegalTaskTransitionError;
        expect(illegal.from).toBe(from);
        expect(illegal.to).toBe(to);
        expect(illegal.message).toBe(`illegal task transition: ${from} -> ${to}`);
        expect(illegal.name).toBe('IllegalTaskTransitionError');
      }
    }
  });

  it('legalTargets() equals the matrix row for every state', () => {
    for (const from of TASK_STATES) {
      const expected = TASK_STATES.filter((to) => EXPECTED_LEGAL.some(([f, t]) => f === from && t === to));
      expect([...legalTargets(from)].sort()).toEqual([...expected].sort());
    }
  });

  it('self-loops are illegal for all 8 states', () => {
    for (const state of TASK_STATES) {
      expect(canTransition(state, state)).toBe(false);
      expect(() => assertTransition(state, state)).toThrow(IllegalTaskTransitionError);
    }
  });
});

describe('M4-1 · ordinal priority', () => {
  it('pins the 8 ordinals to unique 0…7 values (the original 0…6 unchanged)', () => {
    expect(STATE_ORDINAL).toEqual(EXPECTED_ORDINAL);
    const values = Object.values(STATE_ORDINAL);
    expect(new Set(values).size).toBe(8);
    expect(Math.min(...values)).toBe(0);
    expect(Math.max(...values)).toBe(7);
  });

  it('statePriority() and compareStatePriority() agree with the ordinal', () => {
    for (const state of TASK_STATES) expect(statePriority(state)).toBe(EXPECTED_ORDINAL[state]);
    for (const a of TASK_STATES) {
      for (const b of TASK_STATES) {
        const diff = statePriority(a) - statePriority(b);
        const forward = compareStatePriority(a, b);
        const backward = compareStatePriority(b, a);
        expect(Math.sign(forward)).toBe(Math.sign(diff));
        // `Object.is(-0, 0)` is false, so assert zero-antisymmetry explicitly.
        expect(forward === 0 ? backward === 0 : Math.sign(backward) === -Math.sign(forward)).toBe(true);
      }
    }
  });

  it('sorting by priority is stable and total (no two states tie)', () => {
    const shuffled: TaskState[] = ['Error', 'Idle', 'Canceled', 'Running', 'Completed', 'ReadyWithInfo', 'FetchingInfo', 'Paused'];
    const sorted = [...shuffled].sort(compareStatePriority);
    expect(sorted).toEqual(['Idle', 'FetchingInfo', 'ReadyWithInfo', 'Running', 'Completed', 'Error', 'Canceled', 'Paused']);
    expect(compareStatePriority('Running', 'ReadyWithInfo')).toBeGreaterThan(0);
    expect(compareStatePriority('Completed', 'Running')).toBeGreaterThan(0);
  });
});

describe('M4-1 · state predicates + UI label keys', () => {
  it('isActive covers exactly the two in-flight states (Paused holds no slot)', () => {
    const active = TASK_STATES.filter(isActive);
    expect(active).toEqual(['FetchingInfo', 'Running']);
    expect(isActive('Paused')).toBe(false);
  });

  it('isSettled covers exactly Completed / Error / Canceled (Paused is a resting state, not settled)', () => {
    const settled = TASK_STATES.filter(isSettled);
    expect(settled).toEqual(['Completed', 'Error', 'Canceled']);
    expect(isSettled('Paused')).toBe(false);
  });

  it('isRestartable is the subset of settled states with a legal restart edge', () => {
    for (const state of TASK_STATES) {
      const restartable = isRestartable(state);
      expect(restartable).toBe(state === 'Error' || state === 'Canceled');
      if (restartable) {
        expect(canTransition(state, 'ReadyWithInfo') || canTransition(state, 'Idle')).toBe(true);
      }
    }
  });

  it('every state has a deterministic i18n key', () => {
    for (const state of TASK_STATES) expect(stateLabelKey(state)).toBe(`task.state.${state}`);
    expect(stateLabelKey('ReadyWithInfo')).toBe('task.state.ReadyWithInfo');
  });
});
