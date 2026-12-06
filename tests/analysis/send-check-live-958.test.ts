// #958: the live case behind the arrival-guard rule (live play 2026-12-06). A territory of 3 armies took 1 more by a
// transfer earlier in the list, then was ordered to attack with 3, guard on, no Multi-Attack. war.app sent 2: the
// arrived army cannot move again and never stands guard, so the guard comes out of the territory's own 3.
import { describe, expect, it } from 'vitest';
import { sendCheck } from '../../src/analysis/send-check.js';

const armies = new Map([
  [1, 3],
  [2, 4],
]);
const base = {
  mine: (id: number) => armies.has(id),
  atMoves: (id: number) => armies.get(id) ?? 0,
  guard: true,
};
const transferIn = { from: 2, to: 1, armies: 1 };
const attack = { from: 1, to: 3, armies: 3 };

describe('sendCheck: the live arrival-guard case (#958)', () => {
  it('3 own + 1 transferred in, attack with 3: over-sends, at most 2, the arrival named', () => {
    const r = sendCheck({ ...base, moves: [transferIn, attack] });
    expect(r.over).toEqual({ index: 1, from: 1, armies: 3, max: 2, arrived: true });
  });

  it('the same attack with 2 passes', () => {
    expect(sendCheck({ ...base, moves: [transferIn, { ...attack, armies: 2 }] }).over).toBeUndefined();
  });

  it('with no transfer in, the attack with 3 over-sends without the arrival flag', () => {
    expect(sendCheck({ ...base, moves: [attack] }).over).toEqual({ index: 0, from: 1, armies: 3, max: 2, arrived: false });
  });

  it('under Multi-Attack the arrival counts toward the limit: 3 passes', () => {
    expect(sendCheck({ ...base, moves: [transferIn, attack], multiAttack: true }).over).toBeUndefined();
  });
});
