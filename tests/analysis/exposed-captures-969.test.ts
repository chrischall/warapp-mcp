// #969 (gameplay session 2026-12-06, a follow-up of the #966 review): in a 3-player FFA an opponent took 10 of my
// 1–2-army captures in one turn, each beside a large stack of his. A capture that brings no bonus progress and breaks
// no bonus now ranks after every such capture no enemy stack beside it can take back next turn (its movable armies
// above the survivors). Bonus progress and breaks keep their rank. Synthetic maps only: every id and name is made up.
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
}

const cell = (id: number, s: string): TerritoryState => {
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? 20 : 30;
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

function input(sc: Scenario, options: PlanInput['options'] = {}): PlanInput {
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
    name: 'Exposed',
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
    options: { adapt: true, sureStrikes: false, ...options },
    game: { players: [{ id: ME }, { id: 20 }, { id: 30 }], turn: 9, fog: 'NoFog' },
    turn: 9,
  };
}

const attacked = (p: TurnPlan, to: number) => p.moves.some((m) => m.kind === 'attack' && m.to === to);

describe('#969: the leftover takes a sure capture no stack can retake before one beside a stack (FFA)', () => {
  // Turn 9 of a 3-player FFA. My T1 (8) faces player 20's 30 on T9 and is conceded; T3 and T4 step into bonus B100
  // (+3). T6 and T7, 2-army neutrals in no bonus, stand beside T1: T6 also beside player 30's 6 on T13 (5 movable),
  // T7 beside nothing. The leftover pays for one of them, 3 armies, leaving 2: player 30 retakes T6 with its 5.
  const sc: Scenario = {
    edges: '1-9 1-2 1-3 1-4 1-6 1-7 2-5 9-8 3-11 4-12 6-13',
    cells: { 1: 'M8', 2: 'M3', 3: 'n2', 4: 'n2', 5: 'M2', 6: 'n2', 7: 'n2', 8: 'E5', 9: 'E30', 11: 'n2', 12: 'n2', 13: 'F6' },
    bonuses: [
      [100, 3, [3, 4, 11, 12]],
      [101, 3, [8, 9]],
    ],
    income: 5,
  };

  it('legacy: takes T6, beside the stack, first (by id)', () => {
    const p = planTurn(input(sc, { experiments: ['legacy-exposed'] }));
    expect(attacked(p, 6)).toBe(true);
    expect(attacked(p, 7)).toBe(false);
  });

  it('takes T7, which no stack can retake, before T6', () => {
    const p = planTurn(input(sc));
    expect(attacked(p, 7)).toBe(true);
    expect(attacked(p, 6)).toBe(false);
  });

  it('is off with PlanOptions.exposedLast false, as with the legacy experiment', () => {
    const off = planTurn(input(sc, { exposedLast: false }));
    const legacy = planTurn(input(sc, { experiments: ['legacy-exposed'] }));
    expect(off.moves).toEqual(legacy.moves);
    expect(off.deploys).toEqual(legacy.deploys);
    expect(off.rationale).toEqual(legacy.rationale);
  });

  it('ranked last, not skipped: with the armies for both it still takes T6; the exposed-skip research experiment does not', () => {
    const rich = { ...sc, income: 12 };
    // #978 (exposedSkip) drops T6 too, since player 30 retakes it for free: off here, to see #969's rank alone.
    const p = planTurn(input(rich, { exposedSkip: false }));
    expect(attacked(p, 6) && attacked(p, 7)).toBe(true);
    expect(attacked(planTurn(input(rich)), 6)).toBe(false);
    const skip = planTurn(input(rich, { experiments: ['exposed-skip'] }));
    expect(attacked(skip, 7)).toBe(true);
    expect(attacked(skip, 6)).toBe(false);
  });

  it('a capture that advances a bonus worth completing keeps its rank beside the stack', () => {
    // B103 (+4): T6 and T15 (2), 6 armies to finish.
    const withBonus: Scenario = { ...sc, cells: { ...sc.cells, 15: 'n2' }, edges: `${sc.edges} 6-15`, bonuses: [...sc.bonuses!, [103, 4, [6, 15]]] };
    const p = planTurn(input(withBonus));
    expect(attacked(p, 6)).toBe(true);
    expect(attacked(p, 7)).toBe(false);
  });

  it('a step into a bonus too costly to finish is no progress: it still ranks last', () => {
    // B103 (+2): T6 and T15 (30): far more to finish than it pays back.
    const costly: Scenario = { ...sc, cells: { ...sc.cells, 15: 'n30' }, edges: `${sc.edges} 6-15`, bonuses: [...sc.bonuses!, [103, 2, [6, 15]]] };
    expect(attacked(planTurn(input(costly, { experiments: ['legacy-exposed'] })), 6)).toBe(true);
    const p = planTurn(input(costly));
    expect(attacked(p, 7)).toBe(true);
    expect(attacked(p, 6)).toBe(false);
  });

  it('a stack whose movable armies do not exceed the survivors does not push it back', () => {
    // Player 30's 3 on T13 move 2: no more than the 2 the capture leaves.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 13: 'F3' } }));
    expect(attacked(p, 6)).toBe(true);
  });
});

describe('#969: ranking an exposed capture last does not move the leftover it rides with (#288)', () => {
  // Golden suite input 3655's shape. T1 (6) takes T2 (1), beside player 20's 6 on T5; T4 (6) takes T8 (2), beside
  // no stack. Both are plain captures; T2 ranked first before #969 and the leftover 7 rode with its attack (T1 has
  // nothing else left to attack): 9 land, more than the 5 player 20 can move back in. Ranked last, T2 must keep that
  // ride, not lose it to T8 by its place in the list (then 2 land, and player 20 retakes it).
  const fogged = (territoryId: number): TerritoryState => ({ territoryId, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' });
  const ride = (options: PlanInput['options'] = {}): PlanInput => {
    const links: Array<[number, number[]]> = [
      [1, [2]],
      [2, [1, 3, 4, 5, 6, 8, 9]],
      [3, [2, 5]],
      [4, [2, 8]],
      [5, [2, 3]],
      [6, [2, 7]],
      [7, [6, 8]],
      [8, [2, 4, 7, 9]],
      [9, [2, 8]],
    ];
    const map: GameMap = {
      id: 1,
      name: 'Ride',
      territories: links.map(([id, connectedTo]) => ({ id, name: `T${id}`, connectedTo })),
      bonuses: [
        { id: 100, name: 'B100', value: 2, territoryIds: [9], bonusIds: [] },
        { id: 101, name: 'B101', value: 1, territoryIds: [1, 9], bonusIds: [] },
        { id: 102, name: 'B102', value: 4, territoryIds: [1], bonusIds: [] },
      ],
      distributionModes: [],
    };
    return {
      graph: buildGraph(map),
      board: board([cell(1, 'M6'), cell(2, 'n1'), fogged(3), cell(4, 'M6'), cell(5, 'E6'), cell(6, 'n5'), fogged(7), cell(8, 'n2'), cell(9, 'M2')], true),
      me: ME,
      income: 9,
      settings: { ...STD, localDeployments: true },
      options: { goal: 'expand', reserve: 0, ...options },
    };
  };
  const sends = (p: TurnPlan, from: number, to: number) => p.moves.find((m) => m.kind === 'attack' && m.from === from && m.to === to)?.armies;
  const orders = (x: TurnPlan) =>
    JSON.stringify([[...x.deploys].sort((a, b) => a.territoryId - b.territoryId), [...x.moves].sort((a, b) => a.to - b.to)]);

  it('legacy: the leftover rides with the attack on T2', () => {
    const p = planTurn(ride({ experiments: ['legacy-exposed'] }));
    expect(sends(p, 1, 2)).toBe(9);
    expect(sends(p, 4, 8)).toBe(3);
  });

  it('T2 ranks last and keeps the ride: the same deploys and attacks as before', () => {
    const legacy = planTurn(ride({ experiments: ['legacy-exposed'] }));
    const p = planTurn(ride());
    expect(sends(p, 1, 2)).toBe(9);
    expect(sends(p, 4, 8)).toBe(3);
    expect(orders(p)).toBe(orders(legacy));
    expect(p.rationale.some((l) => l.startsWith('Deploy the leftover 7 to T1') && l.includes('the attack on T2'))).toBe(true);
  });
});
