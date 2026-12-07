// #978 (a follow-up of #969 / #977): an exposed capture (#969: no bonus progress, no break, an enemy stack beside it can
// take it back next turn) is not taken when both hold: the stacks beside it retake it for free (their movable armies
// alone win for sure, no deploy) and the armies it would send would otherwise idle (no deploy; the source faces no
// player or fog, is not my commander's nor a held bonus's member). Synthetic maps only: every id and name is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { idleSource } from '../../src/analysis/plan/exposed.js';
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
    name: 'Skip',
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
const skipLine = (p: TurnPlan) => p.rationale.find((l) => l.includes('(#978)'));
const LEGACY = { experiments: ['legacy-exposed-skip'] };

describe('#978: an exposed capture a stack retakes for free, its armies otherwise idle, is not taken', () => {
  // My T1 (10) stands inside: beside it only my T2 and the neutral T6 (2). T6 is in no bonus and beside player 30's 6 on
  // T13 (5 movable). T1's own armies take T6 with no deploy (3 sent, 2 land); player 30's 5 retake it for sure.
  // Player 20's 3 on T9 faces my T2: the income goes to its hold, so no leftover rides with the capture of T6.
  const sc: Scenario = {
    edges: '1-2 1-6 2-9 6-13',
    cells: { 1: 'M10', 2: 'M4', 6: 'n2', 9: 'E3', 13: 'F6' },
    income: 5,
  };

  it('legacy (#969 alone): T1 takes T6', () => {
    expect(attacked(planTurn(input(sc, LEGACY)), 6)).toBe(true);
  });

  it('skips T6 and says why', () => {
    const p = planTurn(input(sc));
    expect(attacked(p, 6)).toBe(false);
    expect(skipLine(p)).toMatch(/^Do not take T6 \(#6\): player 30's stacks beside it retake it for free next turn/);
  });

  it('is off with PlanOptions.exposedSkip false, as with the legacy experiment', () => {
    const off = planTurn(input(sc, { exposedSkip: false }));
    const legacy = planTurn(input(sc, LEGACY));
    expect(off.moves).toEqual(legacy.moves);
    expect(off.deploys).toEqual(legacy.deploys);
    expect(off.rationale).toEqual(legacy.rationale);
  });

  it('is off under the expand goal, which ignores defence', () => {
    expect(attacked(planTurn(input(sc, { goal: 'expand' })), 6)).toBe(true);
  });

  it('is off with #969 off: nothing is exposed', () => {
    expect(attacked(planTurn(input(sc, { exposedLast: false })), 6)).toBe(true);
  });

  it('(a) a retake that is no sure win keeps the capture', () => {
    // T6 holds 3: 5 sent, 3 land. Player 30's 5 on T13 move 4: more than 3, so #969 ranks it last, but 4 attackers kill
    // 2 of 3 defenders: no sure win.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 6: 'n3', 13: 'F5' } }));
    expect(attacked(p, 6)).toBe(true);
    expect(skipLine(p)).toBeUndefined();
  });

  it('(a) judged on the finished plan: a capture the leftover rides with (#288) until no free retake is left is kept', () => {
    // Player 20's 4 on T9: T2 is conceded, so the leftover 5 rides with the attack on T6 (8 sent) and 5 cannot retake it.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 9: 'E4' } }));
    expect(p.moves.find((m) => m.kind === 'attack' && m.to === 6)?.armies).toBe(8);
    expect(skipLine(p)).toBeUndefined();
  });

  it('(b) a source beside the fog keeps the capture', () => {
    const fog: PlanInput = input({ ...sc, edges: `${sc.edges} 1-7` });
    fog.board = board([...fog.board.territories, { territoryId: 7, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' }], true);
    const p = planTurn(fog);
    expect(attacked(p, 6)).toBe(true);
    expect(skipLine(p)).toBeUndefined();
  });

  it('(b) a capture that takes a deploy keeps it: the deploy would go elsewhere', () => {
    // T1 holds 3: it sends 2 of its own and needs a deploy of 1.
    const p = planTurn(input({ ...sc, cells: { ...sc.cells, 1: 'M3' } }));
    expect(attacked(p, 6)).toBe(true);
    expect(skipLine(p)).toBeUndefined();
  });

  it('(b) a source in a bonus I hold keeps the capture', () => {
    // B100 (+2): T1 and T2, both mine.
    const p = planTurn(input({ ...sc, bonuses: [[100, 2, [1, 2]]] }));
    expect(attacked(p, 6)).toBe(true);
    expect(skipLine(p)).toBeUndefined();
  });
});

describe('#978: idleSource, the territories whose armies would otherwise idle', () => {
  // T1 mine beside my T2 and the neutral T3; T4 mine beside player 20's T5; T6 mine, my commander's; T7 and T8 mine,
  // bonus B100 (+2) held in full; T9 mine beside a fogged T10.
  const sc: Scenario = {
    edges: '1-2 1-3 4-5 6-1 7-8 9-10',
    cells: { 1: 'M3', 2: 'M3', 3: 'n2', 4: 'M3', 5: 'E3', 6: 'M3', 7: 'M3', 8: 'M3', 9: 'M3' },
    bonuses: [[100, 2, [7, 8]]],
    income: 5,
  };
  const inp = input(sc);
  const territories = new Map(inp.board.territories.map((t) => [t.territoryId, t]));
  territories.set(10, { territoryId: 10, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' });
  const mineSet = new Set([1, 2, 4, 6, 7, 8, 9]);
  const pc = {
    g: inp.graph,
    myCommanders: new Set([6]),
    territories,
    mineSet,
    bonusesWith: new Map([
      [7, [100]],
      [8, [100]],
    ]),
    bonusTs: new Map([[100, [7, 8]]]),
    heldAtStart: mineSet,
  };
  const idle = (x: number, captured: number[] = []) => idleSource(pc, new Set(captured), x);

  it('an interior territory beside mine and neutrals only is idle; so is one beside a capture of this turn', () => {
    expect(idle(1)).toBe(true);
    expect(idle(2)).toBe(true);
  });

  it('beside a player, beside the fog, my commander, or a held bonus member: not idle', () => {
    expect(idle(4)).toBe(false);
    expect(idle(4, [5])).toBe(true);
    expect(idle(9)).toBe(false);
    expect(idle(6)).toBe(false);
    expect(idle(7)).toBe(false);
  });
});
