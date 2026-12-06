// #953 follow-up (play-session review of #966, owner go-ahead 2026-12-06): the leftover's sure captures also take an
// opponent's territory beside mine left on 0 or 1 army, sized to land even if its owner deploys there first (its share
// over its territories beside mine in a free-for-all, its whole deploy in a 1v1), ranked with neutral bonus progress
// (first when it breaks the owner's bonus), and only under the `balanced` goal. Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board } from './helpers.js';

const ME = 10;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

interface Scenario {
  edges: string;
  bonuses?: Array<[number, number, number[]]>;
  /** 'M5' mine 5, 'n2' neutral 2, 'E3' player 20 with 3, 'F3' player 30 with 3. */
  cells: Record<number, string>;
  income: number;
  players: number[];
}

const cell = (id: number, s: string): TerritoryState => {
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? 20 : 30;
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

function input(sc: Scenario, experiments: string[] = []): PlanInput {
  const adj = new Map<number, Set<number>>();
  const ids = new Set(Object.keys(sc.cells).map(Number));
  for (const e of sc.edges.split(/\s+/).filter(Boolean)) {
    const [a, b] = e.split('-').map(Number) as [number, number];
    ids.add(a);
    ids.add(b);
    (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b);
    (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a);
  }
  const map: GameMap = {
    id: 1,
    name: 'Thin',
    territories: [...ids].sort((a, b) => a - b).map((id) => ({ id, name: `T${id}`, connectedTo: [...(adj.get(id) ?? [])].sort((a, b) => a - b) })),
    bonuses: (sc.bonuses ?? []).map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
  return {
    graph: buildGraph(map),
    board: board(Object.entries(sc.cells).map(([id, s]) => cell(Number(id), s)), true),
    me: ME,
    income: sc.income,
    settings: STD,
    options: { adapt: true, sureStrikes: false, ...(experiments.length ? { experiments } : {}) },
    game: { players: sc.players.map((id) => ({ id })), turn: 9, fog: 'NoFog' },
    turn: 9,
  };
}

const attackOn = (p: TurnPlan, to: number) => p.moves.find((m) => m.kind === 'attack' && m.to === to);
const thin = (p: TurnPlan) => p.moves.filter((m) => m.kind === 'attack' && /player \d+ left it on/.test(m.reason ?? ''));

describe('#953 follow-up: the leftover takes an opponent territory left on 1 army (FFA)', () => {
  // Turn 9 of a 3-player FFA. My T1 and T2 (8 each) face player 20's T4–T7, 1 army each, in no bonus; its T8 (2)
  // stands behind them, its T10 (12) beside T1 makes it a front (rule 0p.2), and player 30 is far off. Before, the
  // leftover stayed on my borders while T4–T7 stood on 1 army beside them.
  const sc: Scenario = {
    edges: '1-2 1-4 1-5 2-6 2-7 4-8 5-8 6-8 7-8 8-9 1-10',
    cells: { 1: 'M8', 2: 'M8', 4: 'E1', 5: 'E1', 6: 'E1', 7: 'E1', 8: 'E2', 9: 'F5', 10: 'E12' },
    income: 10,
    players: [10, 20, 30],
  };

  it('legacy: no thin enemy territory is a sure capture', () => {
    expect(thin(planTurn(input(sc, ['legacy-sure-enemies'])))).toEqual([]);
  });

  it('takes them, each sized for its stacks moving in and its owner deploying its share there first, and says so', () => {
    const p = planTurn(input(sc));
    const taken = thin(p);
    expect(taken.length).toBeGreaterThan(0);
    for (const m of taken) {
      expect(m.reason).toMatch(
        /^a sure capture the leftover pays for before it idles: player 20 left it on 1, sized to land even if its stacks beside it move 1 in and it deploys its ~1 there first \(#953\)/,
      );
      // 1 defender + 1 moved in from T8 (2, less its guard) + a share of 1 (its ~5 over its 5 territories beside mine):
      // 3 defenders fall to 5 attackers at 60%.
      expect(m.armies).toBeGreaterThanOrEqual(5);
      expect(m.winChance ?? 1).toBe(1);
    }
  });

  it('is off with PlanOptions.sureEnemies false, as with the legacy experiment', () => {
    const base = input(sc);
    const off = planTurn({ ...base, options: { ...base.options, sureEnemies: false } });
    const legacy = planTurn(input(sc, ['legacy-sure-enemies']));
    expect(off.moves).toEqual(legacy.moves);
    expect(off.deploys).toEqual(legacy.deploys);
  });

  it('never a territory on 2 armies', () => {
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 5: 'E2', 6: 'E2', 7: 'E2' } }));
    for (const t of [5, 6, 7]) expect(attackOn(p, t)?.reason ?? '').not.toMatch(/left it on/);
  });

  it('never a territory a truce covers or I am told to avoid', () => {
    const base = input(sc);
    const truce = planTurn({ ...base, relations: [{ player: 20, coveredMine: [], coveredTheirs: [5, 6, 7], state: 'active', trust: 'clear' }] });
    const avoid = planTurn({ ...base, options: { ...base.options, avoid: { territories: [5, 6, 7] } } });
    for (const p of [truce, avoid]) for (const t of [5, 6, 7]) expect(attackOn(p, t)).toBeUndefined();
  });

  it('never beside a stack of its owner that can move in and outgrow the leftover (#593 bait)', () => {
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 8: 'E30' } }));
    expect(thin(p)).toEqual([]);
  });

  it('never beside a territory whose owner the fog hides', () => {
    const base = input(sc);
    const fogged = base.board.territories.map((x) => (x.territoryId === 8 ? { ...x, owner: { kind: 'unknown' as const }, armies: null } : x));
    expect(thin(planTurn({ ...base, board: { ...base.board, territories: fogged } }))).toEqual([]);
  });

  it('never from a held bonus border', () => {
    const p = planTurn(input({ ...sc, bonuses: [[101, 2, [1, 2]]] }));
    expect(thin(p)).toEqual([]);
  });
});

describe('#953 follow-up: in a 1v1 the owner can put its whole deploy there', () => {
  // Turn 9 of a 1v1. My T1 (14) faces player 20's T4 (1) and T5 (1); its T6 (6) stands behind. Its deploy is ~5.
  const sc: Scenario = {
    edges: '1-2 1-4 1-5 4-6 5-6 2-3',
    cells: { 1: 'M14', 2: 'M2', 3: 'M2', 4: 'E1', 5: 'E1', 6: 'E6' },
    income: 12,
    players: [10, 20],
  };

  it('sizes the capture for the whole deploy', () => {
    // The 1v1 strike stack takes them first here, at the same size: nothing is taken smaller.
    const p = planTurn(input(sc));
    for (const t of [4, 5]) expect(attackOn(p, t)?.armies ?? 10).toBeGreaterThanOrEqual(10);
    for (const m of thin(p)) {
      expect(m.reason).toMatch(/sized to land even if it deploys its ~5 there first/);
      // 1 + 5 defenders take 10 attackers at 60%.
      expect(m.armies).toBeGreaterThanOrEqual(10);
    }
  });
});
