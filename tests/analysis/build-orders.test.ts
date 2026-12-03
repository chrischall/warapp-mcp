// #814: orders built from intents (take / hold / strike / move / deploy), sized at the game's rates, within the
// income and the Local Deployment pools, guard kept, moved-in armies never moved on, late moves last. Synthetic maps.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { armiesForChance, armiesToTake, winChance } from '../../src/analysis/combat.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { buildOrders, type BuildInput } from '../../src/analysis/build-orders.js';
import { holdAgainst } from '../../src/analysis/turn-brief.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const MATE = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(n: number, edges: [number, number][], bonuses: [number, number, number[]][] = []): GameMap {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}
const foe = (id: number, armies: number, player = FOE): TerritoryState => mine(id, armies, player);

// 1 ─ 2 ─ 3      1 and 2 mine (bonus 200, +2), 3 the foe's stack of 6.
// │    └ 6       6 in the fog; 7 a teammate's beside 2.
// 4 ─ 5          4 a neutral of 2 (bonus 100, +3, with 1), 5 a foe territory beside no land of mine.
const MAP = makeMap(7, [[1, 2], [2, 3], [1, 4], [4, 5], [2, 6], [2, 7]], [[100, 3, [1, 4]], [200, 2, [1, 2]]]);
const ENTRIES = [mine(1, 5), mine(2, 3), foe(3, 6), neutral(4, 2), foe(5, 1), fogged(6), foe(7, 4, MATE)];

function input(over: Partial<BuildInput> = {}, entries: TerritoryState[] = ENTRIES, map: GameMap = MAP): BuildInput {
  return {
    graph: buildGraph(map),
    board: board(entries),
    me: ME,
    friends: new Set([MATE]),
    income: 5,
    estimateOf: () => 4,
    settings: STD,
    intents: [],
    ...over,
  };
}
const deployed = (r: ReturnType<typeof buildOrders>) => r.deploys.reduce((s, d) => s + d.armies, 0);

describe('buildOrders (#814)', () => {
  it('sizes a take at the kill rates from the best stack beside it, and deploys every army of the income', () => {
    const r = buildOrders(input({ intents: [{ kind: 'take', territory: 4 }] }));
    const need = armiesToTake(2, STD)!;
    expect(r.moves).toEqual([{ from: 1, to: 4, armies: need }]);
    expect(r.unfunded).toEqual([]);
    expect(deployed(r)).toBe(5);
    expect(r.rows[0]).toMatchObject({ status: 'ok', from: 1, armies: need, winChance: 1 });
  });

  it('deploys the shortfall on the source when the stack alone cannot take it', () => {
    // 3 holds 6: 10 to take; 2 can move 2, so 8 must be deployed — more than the income of 5.
    const r = buildOrders(input({ intents: [{ kind: 'take', territory: 3 }] }));
    expect(r.moves).toEqual([]);
    expect(r.unfunded).toEqual([expect.objectContaining({ intent: 0, kind: 'take', territory: 3, need: armiesToTake(6, STD), have: 2 + 5, short: armiesToTake(6, STD)! - 7 })]);
    const rich = buildOrders(input({ income: 12, intents: [{ kind: 'take', territory: 3 }] }));
    expect(rich.moves).toEqual([{ from: 2, to: 3, armies: 10 }]);
    expect(rich.deploys.find((d) => d.territory === 2)!.armies).toBeGreaterThanOrEqual(8);
    expect(deployed(rich)).toBe(12);
  });

  it('sizes a strike for the owner deploying its whole estimate there first, and a take at a win chance with luck', () => {
    const r = buildOrders(input({ income: 20, intents: [{ kind: 'strike', territory: 3 }] }));
    expect(r.moves).toEqual([{ from: 2, to: 3, armies: armiesToTake(6 + 4, STD) }]);
    const lucky = { ...STD, luckModifier: 0.16 };
    const l = buildOrders(input({ settings: lucky, income: 20, intents: [{ kind: 'take', territory: 3, winChance: 0.8 }] }));
    expect(l.moves[0]!.armies).toBe(armiesForChance(6, 0.8, { offensiveKillRate: 60, defensiveKillRate: 70, luck: 0.16 }));
    expect(l.rows[0]!.winChance).toBeGreaterThanOrEqual(0.8);
    // An explicit size is sent as given, its chance reported.
    const e = buildOrders(input({ income: 20, intents: [{ kind: 'take', territory: 3, armies: 9 }] }));
    expect(e.moves).toEqual([{ from: 2, to: 3, armies: 9 }]);
    expect(e.rows[0]!.winChance).toBe(winChance(9, 6, STD));
  });

  it('refuses what cannot be ordered: no stack beside it, my own land, a teammate, the fog, a neutral strike', () => {
    const r = buildOrders(
      input({
        intents: [
          { kind: 'take', territory: 5 },
          { kind: 'take', territory: 1 },
          { kind: 'take', territory: 7 },
          { kind: 'take', territory: 6 },
          { kind: 'strike', territory: 4 },
        ],
      }),
    );
    expect(r.moves).toEqual([]);
    expect(r.unfunded.map((u) => u.reason)).toEqual(['no-source', 'mine', 'teammate', 'fogged', 'not-enemy']);
  });

  it('holds a border against its stacks plus the deploy, and a later take leaves the hold standing', () => {
    // 2 faces 3's 5 movable (+4 deploy = 9 attackers).
    const need = holdAgainst(9, STD)!;
    const r = buildOrders(input({ income: 20, intents: [{ kind: 'hold', territory: 2 }, { kind: 'move', from: 2, to: 1, armies: 'all' }] }));
    expect(r.deploys.find((d) => d.territory === 2)!.armies).toBeGreaterThanOrEqual(need - 3);
    // Nothing moves out of 2: the hold reserves every army there.
    expect(r.unfunded).toEqual([expect.objectContaining({ intent: 1, reason: 'nothing-to-move' })]);
    const stacks = buildOrders(input({ income: 20, intents: [{ kind: 'hold', territory: 2, against: 'stacks' }] }));
    expect(stacks.rows[0]).toMatchObject({ status: 'ok', need: holdAgainst(5, STD) });
    const n = buildOrders(input({ income: 20, intents: [{ kind: 'hold', territory: 2, against: 30 }] }));
    expect(n.rows[0]).toMatchObject({ need: holdAgainst(30, STD) });
    const poor = buildOrders(input({ income: 1, intents: [{ kind: 'hold', territory: 2 }] }));
    expect(poor.unfunded).toEqual([expect.objectContaining({ kind: 'hold', territory: 2, need, have: 3 + 1, short: need - 4 })]);
  });

  it('an unfunded hold reserves nothing: a later move still sees the armies there (#824)', () => {
    // The hold on 2 is refused (income 1); its 3 armies, less the guard, are still free to move.
    const r = buildOrders(input({ income: 1, intents: [{ kind: 'hold', territory: 2 }, { kind: 'move', from: 2, to: 1, armies: 'all' }] }));
    expect(r.unfunded).toEqual([expect.objectContaining({ intent: 0, kind: 'hold', territory: 2 })]);
    expect(r.rows[1]).toMatchObject({ status: 'ok' });
    expect(r.moves).toEqual([expect.objectContaining({ from: 2, to: 1 })]);
    expect(r.moves[0]!.armies).toBeGreaterThanOrEqual(2);
  });

  it('never moves armies that moved in this turn (without Multi-Attack); under Multi-Attack they move on', () => {
    // 1 sends its 4 to 2; 2 then attacks 3 with 9: only 2's own 2 (and deploys) count.
    const intents = [
      { kind: 'move' as const, from: 1, to: 2, armies: 'all' as const },
      { kind: 'take' as const, territory: 3, armies: 9 },
    ];
    const r = buildOrders(input({ income: 5, intents }));
    expect(r.moves[0]).toEqual({ from: 1, to: 2, armies: 4 });
    // 9 − 2 = 7 > 5: short; with Multi-Attack 2 + 4 + 5 ≥ 9.
    expect(r.unfunded).toEqual([expect.objectContaining({ intent: 1, short: 2 })]);
    const ma = buildOrders(input({ income: 5, settings: { ...STD, multiAttack: true }, intents }));
    expect(ma.unfunded).toEqual([]);
    expect(ma.moves).toEqual([{ from: 1, to: 2, armies: 4 }, { from: 2, to: 3, armies: 9 }]);
    expect(ma.deploys.find((d) => d.territory === 2)!.armies).toBeGreaterThanOrEqual(3);
  });

  it('orders the moves: transfers first, sure captures, then attacks into stacks, `late` last', () => {
    const r = buildOrders(
      input({
        income: 20,
        intents: [
          { kind: 'take', territory: 3 },
          { kind: 'take', territory: 4 },
          { kind: 'move', from: 1, to: 2, armies: 1 },
        ],
      }),
    );
    expect(r.moves.map((m) => m.to)).toEqual([2, 4, 3]);
    const late = buildOrders(input({ income: 20, late: [4], intents: [{ kind: 'take', territory: 4 }, { kind: 'take', territory: 3 }] }));
    expect(late.moves.map((m) => m.to)).toEqual([3, 4]);
  });

  it('under No-Split a territory sends one order', () => {
    const r = buildOrders(input({ income: 20, settings: { ...STD, noSplit: true }, intents: [{ kind: 'take', territory: 4 }, { kind: 'move', from: 1, to: 2, armies: 1 }] }));
    expect(r.moves).toHaveLength(1);
    expect(r.unfunded).toEqual([expect.objectContaining({ intent: 1, reason: 'no-split' })]);
  });

  it('keeps each Local Deployment pool inside its bonus, and reports the shortfall the free income cannot cover', () => {
    // 1, 2 mine (bonus 300, +4); 3 mine, in no bonus; 4 a neutral of 4 beside 3 only.
    const map = makeMap(4, [[1, 2], [2, 3], [3, 4]], [[300, 4, [1, 2]]]);
    const entries = [mine(1, 2), mine(2, 2), mine(3, 1), neutral(4, 4)];
    const ld = { ...STD, localDeployments: true };
    const need = armiesToTake(4, STD)!;
    const r = buildOrders(input({ income: 6, settings: ld, intents: [{ kind: 'take', territory: 4 }] }, entries, map));
    // Only the 2 free armies may land on 3.
    expect(r.unfunded).toEqual([expect.objectContaining({ kind: 'take', need, have: 2, short: need - 2, reason: 'local-deployment' })]);
    // The pool's 4 still go inside the bonus.
    expect(r.deploys.filter((d) => d.territory === 1 || d.territory === 2).reduce((s, d) => s + d.armies, 0)).toBeGreaterThanOrEqual(4);
    expect(deployed(r)).toBe(6);
    const plain = buildOrders(input({ income: 6, settings: STD, intents: [{ kind: 'take', territory: 4 }] }, entries, map));
    expect(plain.unfunded).toEqual([]);
  });

  it('puts an explicit deploy first and the leftover where asked', () => {
    const r = buildOrders(input({ income: 5, leftover: 1, intents: [{ kind: 'deploy', territory: 2, armies: 2 }] }));
    expect(r.deploys).toEqual([{ territory: 2, armies: 2 }, { territory: 1, armies: 3 }]);
    expect(r.leftover).toEqual([{ territory: 1, armies: 3 }]);
    const over = buildOrders(input({ income: 5, intents: [{ kind: 'deploy', territory: 2, armies: 9 }] }));
    expect(over.unfunded).toEqual([expect.objectContaining({ kind: 'deploy', need: 9, have: 5, short: 4 })]);
  });

  describe('#829', () => {
    it('item 3: merges two intents on one source and target into one order, so no pair is listed twice', () => {
      // take 4 from 1, then move 1 → 4 (2 more): one attack of need + 2, never two 1 → 4 orders.
      const need = armiesToTake(2, STD)!;
      const r = buildOrders(input({ income: 10, intents: [{ kind: 'take', territory: 4 }, { kind: 'move', from: 1, to: 4, armies: 2 }] }));
      expect(r.moves).toEqual([{ from: 1, to: 4, armies: need + 2 }]);
      expect(r.unfunded).toEqual([]);
      expect(r.rows[1]).toMatchObject({ status: 'ok', from: 1, armies: 2, mergedWith: 0 });
      // Two takes of one target from the same best source: one order too.
      const twice = buildOrders(input({ income: 10, intents: [{ kind: 'take', territory: 4 }, { kind: 'take', territory: 4, armies: 1 }] }));
      expect(twice.moves).toEqual([{ from: 1, to: 4, armies: need + 1 }]);
      // Transfers merge the same way.
      const t = buildOrders(input({ income: 10, intents: [{ kind: 'move', from: 1, to: 2, armies: 1 }, { kind: 'move', from: 1, to: 2, armies: 2 }] }));
      expect(t.moves).toEqual([{ from: 1, to: 2, armies: 3 }]);
      const pairs = (rr: ReturnType<typeof buildOrders>) => new Set(rr.moves.map((m) => `${m.from}>${m.to}`)).size;
      for (const x of [r, twice, t]) expect(pairs(x)).toBe(x.moves.length);
    });

    it('#837 item 2: a merged order reports its own win chance, on every row that merged into it', () => {
      const need = armiesToTake(2, STD)!;
      const merged = winChance(need + 2, 2, STD);
      // A move too small to take 4 alone, then a take on the same pair: one order of need + 2.
      const moveFirst = buildOrders(input({ income: 10, intents: [{ kind: 'move', from: 1, to: 4, armies: 2 }, { kind: 'take', territory: 4, from: 1 }] }));
      expect(moveFirst.moves).toEqual([{ from: 1, to: 4, armies: need + 2 }]);
      expect(moveFirst.rows.map((r) => r.winChance)).toEqual([merged, merged]);
      // The take first, then the move: the same.
      const takeFirst = buildOrders(input({ income: 10, intents: [{ kind: 'take', territory: 4 }, { kind: 'move', from: 1, to: 4, armies: 2 }] }));
      expect(takeFirst.rows.map((r) => r.winChance)).toEqual([merged, merged]);
    });

    it('item 5: under No-Split an order moves the whole stack, and a hold and a move out of one territory are never both ok', () => {
      const ns = { ...STD, noSplit: true };
      // 1 holds 5, the income 5 lands where the take needs it or as leftover: the order carries all 1 has, less the guard.
      const r = buildOrders(input({ income: 5, leftover: 1, settings: ns, intents: [{ kind: 'take', territory: 4 }] }));
      const onOne = r.deploys.find((d) => d.territory === 1)?.armies ?? 0;
      expect(r.moves).toEqual([{ from: 1, to: 4, armies: 5 + onOne - 1 }]);
      expect(r.rows[0]).toMatchObject({ status: 'ok', armies: 5 + onOne - 1 });
      // A hold on 1, then a take from 1: the take would carry the held stack away.
      const held = buildOrders(input({ income: 20, settings: ns, intents: [{ kind: 'hold', territory: 1, against: 3 }, { kind: 'take', territory: 4, from: 1 }] }));
      expect(held.rows[0]).toMatchObject({ status: 'ok' });
      expect(held.unfunded).toEqual([expect.objectContaining({ intent: 1, kind: 'take', reason: 'no-split' })]);
      expect(held.moves).toEqual([]);
      // Unnamed, the take looks for another source and finds none beside 4.
      const auto = buildOrders(input({ income: 20, settings: ns, intents: [{ kind: 'hold', territory: 1, against: 3 }, { kind: 'take', territory: 4 }] }));
      expect(auto.unfunded).toEqual([expect.objectContaining({ intent: 1, reason: 'no-split' })]);
      // A take from 1, then a hold on 1: the stack has left, so the hold is refused.
      const after = buildOrders(input({ income: 20, settings: ns, intents: [{ kind: 'take', territory: 4 }, { kind: 'hold', territory: 1, against: 3 }] }));
      expect(after.rows[0]).toMatchObject({ status: 'ok' });
      expect(after.unfunded).toEqual([expect.objectContaining({ intent: 1, kind: 'hold', reason: 'no-split' })]);
      // Without No-Split nothing changes: the take sends its need.
      const plain = buildOrders(input({ income: 5, settings: STD, intents: [{ kind: 'take', territory: 4 }] }));
      expect(plain.moves).toEqual([{ from: 1, to: 4, armies: armiesToTake(2, STD) }]);
    });

    it('item 13: a Local Deployment deploy too big for its pool places what the pool allows and reports the rest', () => {
      // 1, 2 mine (bonus 300, +4); 3 mine, in no bonus: only the 2 free armies may land on 3.
      const map = makeMap(4, [[1, 2], [2, 3], [3, 4]], [[300, 4, [1, 2]]]);
      const entries = [mine(1, 2), mine(2, 2), mine(3, 1), neutral(4, 4)];
      const r = buildOrders(input({ income: 6, settings: { ...STD, localDeployments: true }, intents: [{ kind: 'deploy', territory: 3, armies: 5 }] }, entries, map));
      expect(r.deploys.find((d) => d.territory === 3)).toEqual({ territory: 3, armies: 2 });
      expect(r.unfunded).toEqual([expect.objectContaining({ kind: 'deploy', territory: 3, need: 5, have: 2, short: 3, deploy: 2, reason: 'local-deployment' })]);
      // The pool's 4 still go inside the bonus; nothing more lands on 3.
      expect(r.deploys.filter((d) => d.territory === 1 || d.territory === 2).reduce((s, d) => s + d.armies, 0)).toBe(4);
      expect(deployed(r)).toBe(6);
    });
  });
});
