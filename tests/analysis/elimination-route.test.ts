// #818: a multi-turn elimination route — the turns and armies to take every territory of a weak player in view, at my
// income and its, and this turn's first step. Synthetic maps only.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { armiesForChance, straightKills } from '../../src/analysis/combat.js';
import { eliminationRoute, weakestNeighbours, type EliminationInput } from '../../src/analysis/elimination-route.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const BIG = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const take = (d: number) => armiesForChance(d, 1, STD)!;
const left = (d: number) => take(d) - straightKills(d, 70);

function line(n: number, extra: [number, number][] = []): GameMap {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  const edges: [number, number][] = [...ids.slice(1).map((id): [number, number] => [id - 1, id]), ...extra];
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: [],
    distributionModes: [],
  };
}

const foe = (id: number, armies: number, player = FOE): TerritoryState => mine(id, armies, player);
const hidden = (id: number, player = FOE): TerritoryState => ({ territoryId: id, owner: { kind: 'player', playerId: player }, armies: null });

function input(map: GameMap, entries: TerritoryState[], over: Partial<EliminationInput> = {}): EliminationInput {
  return { graph: buildGraph(map), board: board(entries), me: ME, target: FOE, income: 5, targetIncome: 2, settings: STD, ...over };
}

describe('eliminationRoute (#818)', () => {
  // 1 ─ 2 ─ 3 ─ 4: me on 1 (10), the foe on 2 (2), 3 (1), 4 (1); it earns 2 and lands it on its stack beside me.
  const MAP = line(4);
  const ENTRIES = [mine(1, 10), foe(2, 2), foe(3, 1), foe(4, 1)];

  it('walks the line one territory a turn, the foe deploying on the stack I threaten, and gives the first step as orders', () => {
    const r = eliminationRoute(input(MAP, ENTRIES))!;
    expect(r.territories).toBe(3);
    expect(r.armies).toBe(4);
    // Turn 1: 2 + 2 deployed = 4 defenders, taken from 1 with no deploy.
    expect(r.turns[0]!.takes).toEqual([{ territory: 2, defenders: 4, attackers: take(4), from: 1, deploy: 0 }]);
    // Turn 2: the survivors on 2 (less the guard) plus a deploy take 3 (1 + 2 deployed).
    const surv2 = left(4);
    expect(r.turns[1]!.takes).toEqual([{ territory: 3, defenders: 3, attackers: take(3), from: 2, deploy: take(3) - (surv2 - 1) }]);
    expect(r.turns[2]!.takes.map((t) => t.territory)).toEqual([4]);
    expect(r.eliminatedOn).toBe(3);
    expect(r.turns).toHaveLength(3);
    expect(r.turns[2]!.left).toBe(0);
    expect(r.attackers).toBe(take(4) + take(3) + take(3));
    expect(r.incomeSpent).toBe(r.turns.reduce((s, t) => s + t.deploy, 0));
    expect(r.firstStep).toEqual({ deploys: [], moves: [{ from: 1, to: 2, armies: take(4) }] });
    expect(r.fogged).toEqual([]);
    expect(r.mayHoldMore).toBe(0);
    expect(r.wholeInView).toBe(true);
    expect(r.reliable).toBe(true);
  });

  it('is not within the horizon against a stack my armies and income cannot reach', () => {
    const r = eliminationRoute(input(line(2), [mine(1, 3), foe(2, 60)], { income: 3 }))!;
    expect(r.eliminatedOn).toBeNull();
    expect(r.turns).toHaveLength(4);
    expect(r.turns.every((t) => t.takes.length === 0)).toBe(true);
    // Short every turn: the income is staged beside it, so the stack grows.
    expect(r.turns[0]!.deploy).toBe(3);
    expect(r.firstStep.moves).toEqual([]);
    expect(r.firstStep.deploys).toEqual([{ territoryId: 1, armies: 3 }]);
  });

  it('takes the cheapest first when the income cannot pay for everything at once', () => {
    // 2 and 3 both beside 1: 3 is cheap, 2 is not; the income pays for one of them this turn.
    const map = line(3, [[1, 3]]);
    const r = eliminationRoute(input(map, [mine(1, 4), foe(2, 6), foe(3, 1)], { income: 3, targetIncome: 0 }))!;
    expect(r.turns[0]!.takes.map((t) => t.territory)).toEqual([3]);
    expect(r.eliminatedOn).toBeGreaterThan(1);
  });

  it('flags its territories whose armies are hidden and the fog beside its land', () => {
    // 1 mine, 2 the foe's, 3 the foe's with its armies hidden, 4 in the fog beside 3.
    const r = eliminationRoute(input(line(4), [mine(1, 20), foe(2, 1), hidden(3), fogged(4)]))!;
    expect(r.fogged).toEqual([3]);
    expect(r.mayHoldMore).toBe(1);
    expect(r.wholeInView).toBe(false);
    // #829 item 12: a route under fog is not to be trusted (some assumptions err short).
    expect(r.reliable).toBe(false);
    expect(r.territories).toBe(2);
  });

  it('is undefined for me, a teammate, or a player with nothing in view', () => {
    expect(eliminationRoute(input(MAP, ENTRIES, { target: ME }))).toBeUndefined();
    expect(eliminationRoute(input(MAP, ENTRIES, { friends: new Set([FOE]) }))).toBeUndefined();
    expect(eliminationRoute(input(MAP, ENTRIES, { target: 99 }))).toBeUndefined();
  });

  it('takes its land from two stacks of mine at once, the first step deploying on each in id order', () => {
    // 4 ─ 3 ─ 2 ─ 1 laid as a line: 1 and 4 mine (1 army each), 2 and 3 its (2 each).
    const r = eliminationRoute(input(line(4), [mine(4, 1), foe(3, 2), foe(2, 2), mine(1, 1)], { income: 20, targetIncome: 0 }))!;
    expect(r.eliminatedOn).toBe(1);
    expect(r.firstStep.deploys).toEqual([
      { territoryId: 1, armies: take(2) },
      { territoryId: 4, armies: take(2) },
    ]);
    expect(r.firstStep.moves.map((m) => [m.from, m.to]).sort()).toEqual([
      [1, 2],
      [4, 3],
    ]);
  });

  it('never spends more than the income in a turn, and is deterministic', () => {
    const map = line(6, [[1, 3], [1, 4]]);
    const entries = [mine(1, 6), foe(2, 3), foe(3, 2), foe(4, 2), foe(5, 1), neutral(6, 2)];
    const a = eliminationRoute(input(map, entries, { income: 4 }))!;
    const b = eliminationRoute(input(map, entries, { income: 4 }))!;
    expect(a).toEqual(b);
    for (const t of a.turns) expect(t.deploy).toBeLessThanOrEqual(4);
  });
});

describe('weakestNeighbours (#818)', () => {
  // 1 mine (20); 2 a weak foe beside me; 3 a strong player beside me; 5 a weak one not beside me.
  const MAP = line(5);
  const ENTRIES = [foe(3, 30, BIG), mine(1, 20), foe(2, 2), neutral(4, 2), foe(5, 1, 40)];

  it('lists the players beside my land my strength beats by 2.4× even at their likely high, weakest first', () => {
    const rows = weakestNeighbours({
      graph: buildGraph(MAP),
      board: board(ENTRIES),
      me: ME,
      income: 5,
      incomes: new Map([
        [FOE, { estimate: 3, high: 4 }],
        [BIG, { estimate: 10 }],
        [40, { estimate: 1 }],
      ]),
    });
    expect(rows.map((r) => r.player)).toEqual([FOE]);
    expect(rows[0]!.ratio).toBeCloseTo((20 + 5) / (2 + 4), 2);
  });

  it('ranks two weak neighbours, the one I beat by most first', () => {
    // 2 ─ 1 ─ 3: me on 1 (20), FOE on 2 (2), player 40 on 3 (1).
    const map = line(3, [[1, 3]]);
    const rows = weakestNeighbours({
      graph: buildGraph(map),
      board: board([mine(1, 20), foe(2, 2), foe(3, 1, 40)]),
      me: ME,
      income: 5,
      incomes: new Map([
        [FOE, { estimate: 3 }],
        [40, { estimate: 2 }],
      ]),
    });
    expect(rows.map((r) => r.player)).toEqual([40, FOE]);
  });

  it('leaves a neighbour out when its likely high closes the gap', () => {
    const rows = weakestNeighbours({
      graph: buildGraph(MAP),
      board: board(ENTRIES),
      me: ME,
      income: 5,
      incomes: new Map([[FOE, { estimate: 3, high: 9 }]]),
    });
    expect(rows).toEqual([]);
  });
});
