// Mods' units, wards and splash damage in the turn resolver, the shared battle check and the planner. Synthetic maps only;
// the rules are read from the mods' published sources, UNVERIFIED live.
import { describe, expect, it } from 'vitest';
import type { TerritoryState, TerritoryWards, UnitCombat } from '../../src/board.js';
import { breaksLuckFree } from '../../src/analysis/chains.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { simulateTurn, type SimOrder } from '../../src/analysis/turn-sim.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const A = 10;
const B = 20;
const MAP: GameMap = {
  id: 1, name: 'Line', bonuses: [], distributionModes: [],
  territories: [1, 2, 3, 4].map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 4) })),
};
const DRAGON: UnitCombat = { attack: 120, defence: 80, toughness: 100, wears: true };
const own = (id: number, armies: number, player: number, over: { unit?: UnitCombat; wards?: TerritoryWards } = {}): TerritoryState => ({
  ...mine(id, armies, player),
  ...(over.unit ? { specialUnits: [{ kind: 'custom' as const, id: `u${id}`, playerId: player, combat: over.unit }] } : {}),
  ...(over.wards ? { wards: over.wards } : {}),
});
const run = (entries: TerritoryState[], orders: SimOrder[]) =>
  simulateTurn({
    graph: buildGraph(MAP), board: board(entries), deploys: [], orders: [{ player: A, orders }], moveOrder: [A, B],
    settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: false },
  }).territories;

describe("a mod's unit in a battle", () => {
  it('attacks alone, takes the territory and stands there', () => {
    const t = run([own(1, 3, A, { unit: DRAGON }), own(2, 50, B)], [{ from: 1, to: 2, armies: 0, withUnits: true }]);
    expect(t.get(2)).toMatchObject({ owner: A, armies: 0, units: [expect.objectContaining({ id: 'u1', owner: A })] });
    expect(t.get(1)).toMatchObject({ owner: A, armies: 3 });
  });

  it('stays at home when the order does not take it', () => {
    const t = run([own(1, 3, A, { unit: DRAGON }), own(2, 50, B)], [{ from: 1, to: 2, armies: 3 }]);
    expect(t.get(2)).toMatchObject({ owner: B });
    expect(t.get(1)!.units).toHaveLength(1);
  });

  it('defends by its own power', () => {
    const t = run([own(1, 40, A), own(2, 1, B, { unit: DRAGON })], [{ from: 1, to: 2, armies: 40 }]);
    expect(t.get(2)).toMatchObject({ owner: B });
    expect(t.get(2)!.units).toHaveLength(1);
  });

  it('its breath burns the territories next to the target, not mine', () => {
    const t = run([own(1, 3, A, { unit: { ...DRAGON, splash: 5 } }), own(2, 2, B), own(3, 8, B), own(4, 8, B)], [{ from: 1, to: 2, armies: 0, withUnits: true }]);
    expect([t.get(1)!.armies, t.get(3)!.armies, t.get(4)!.armies]).toEqual([3, 3, 8]);
  });
});

describe('a warded territory', () => {
  const attack: SimOrder[] = [{ from: 1, to: 2, armies: 50 }];
  it('a fort stops one attack and is gone', () => {
    const t = run([own(1, 50, A), own(2, 3, B, { wards: { forts: 1 } })], attack);
    expect(t.get(2)).toMatchObject({ owner: B, armies: 3 });
    expect(t.get(2)!.wards).toBeUndefined();
  });

  it('a Shield stops all damage, the attackers\' too', () => {
    const t = run([own(1, 50, A), own(2, 3, B, { wards: { noDamage: true } })], attack);
    expect(t.get(1)!.armies).toBe(50);
    expect(t.get(2)).toMatchObject({ owner: B, armies: 3, wards: { noDamage: true } });
  });

  it('a Monolith keeps the owner, though the armies die', () => {
    const t = run([own(1, 50, A), own(2, 3, B, { wards: { noCapture: true } })], attack);
    expect(t.get(2)).toMatchObject({ owner: B, armies: 0 });
  });

  it('never breaks in the shared check', () => {
    const rates = { offensiveKillRate: 60, defensiveKillRate: 70 };
    expect(breaksLuckFree(50, false, { owner: B, armies: 3 }, rates)).toBe(true);
    expect(breaksLuckFree(50, false, { owner: B, armies: 3, wards: { forts: 1 } }, rates)).toBe(false);
    expect(breaksLuckFree(0, false, { owner: B, armies: 50 }, rates, [DRAGON])).toBe(true);
  });
});
