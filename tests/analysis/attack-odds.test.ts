import { describe, expect, it } from 'vitest';
import { attackOdds, LEAN_ODDS_MAX, leanAttackOdds } from '../../src/analysis/attack-odds.js';
import type { BoardState } from '../../src/board.js';

const ME = 10;
const BOB = 20;
const t = (territoryId: number, owner: number | 'n', armies: number | null) => ({
  territoryId,
  owner: owner === 'n' ? { kind: 'neutral' as const } : { kind: 'player' as const, playerId: owner },
  armies,
});
const board = { territories: [t(1, ME, 50), t(2, BOB, 6), t(3, BOB, 6), t(4, 'n', 2), t(5, BOB, null)] } as unknown as BoardState;
const hit = (to: number, armies: number, winChance = 1) => ({ from: 1, to, armies, kind: 'attack' as const, winChance });
const odds = (moves: ReturnType<typeof hit>[], estimates = new Map([[BOB, 20]])) => attackOdds({ board, moves, estimates });

describe('attackOdds (#1144): an attack on a player counts what its owner may add', () => {
  it('an attack that only just takes the defenders seen is far from certain', () => {
    const o = odds([hit(2, 10)]).get(2)!;
    expect(o).toMatchObject({ owner: BOB, winChance: 1 });
    expect(o.likelyChance).toBeGreaterThan(0.3);
    expect(o.likelyChance).toBeLessThan(0.6);
  });

  it('rises with armies to spare, and with more of the owner\'s territories attacked', () => {
    const chance = (n: number) => odds([hit(2, n)]).get(2)!.likelyChance;
    expect(chance(15)).toBeGreaterThan(chance(10));
    expect(chance(50)).toBeGreaterThan(0.93);
    expect(odds([hit(2, 10), hit(3, 10)]).get(2)!.likelyChance).toBeGreaterThan(chance(10));
  });

  it('counts every attack on one target together, and never exceeds the plan\'s own chance', () => {
    expect(odds([hit(2, 5, 0), hit(2, 20, 0.6)]).get(2)!.likelyChance).toBeCloseTo(0.6 * odds([hit(2, 25)]).get(2)!.likelyChance, 6);
  });

  it('leaves out neutrals, hidden armies, an owner with no estimate and an attack not meant to take it', () => {
    expect(odds([hit(4, 10), hit(5, 10), hit(2, 1, 0)]).size).toBe(0);
    expect(odds([hit(2, 10)], new Map()).size).toBe(0);
    expect(odds([{ ...hit(2, 10), kind: 'transfer' as never }]).size).toBe(0);
  });

  it('leanAttackOdds: the count, how many to expect, and the least likely first', () => {
    const many = new Map(Array.from({ length: 8 }, (_, i) => [i + 1, { owner: BOB, winChance: 1, likelyChance: 0.9 - i / 10 }]));
    const v = leanAttackOdds(many, (id) => `#${id}`)!;
    expect(v).toMatchObject({ targets: 8, likelyTaken: 4.4 });
    expect(v.least).toHaveLength(LEAN_ODDS_MAX);
    expect(v.least[0]).toEqual({ to: '#8', likelyChance: 0.2 });
    expect(leanAttackOdds(new Map(), String)).toBeUndefined();
  });
});
