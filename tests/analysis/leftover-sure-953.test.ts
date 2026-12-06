// Issue #953 (owner request 2026-12-06): the leftover goes to sure captures before it idles. Live, turn agents
// overrode the planner three times in a day: an FFA's 18 spare armies deployed where no enemy was in reach, a 1v1's
// whole income put on a border stack that could not hold either way, and 9 left idle on an interior territory beside
// a stack that was going to fall. Synthetic maps only: every id and name here is made up.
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
  turn: number;
  players: number[];
  settings?: PlannerSettings;
}

const cell = (id: number, s: string): TerritoryState => {
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? 20 : 30;
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

function input(sc: Scenario, legacy = false): PlanInput {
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
    name: 'Leftover',
    territories: [...ids].sort((a, b) => a - b).map((id) => ({ id, name: `T${id}`, connectedTo: [...(adj.get(id) ?? [])].sort((a, b) => a - b) })),
    bonuses: (sc.bonuses ?? []).map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
  return {
    graph: buildGraph(map),
    board: board(Object.entries(sc.cells).map(([id, s]) => cell(Number(id), s)), true),
    me: ME,
    income: sc.income,
    settings: sc.settings ?? STD,
    options: { adapt: true, sureStrikes: false, ...(legacy ? { experiments: ['legacy-leftover'] } : {}) },
    game: { players: sc.players.map((id) => ({ id })), turn: sc.turn, fog: 'NoFog' },
    turn: sc.turn,
  };
}

const attacked = (p: TurnPlan, to: number) => p.moves.some((m) => m.kind === 'attack' && m.to === to);
const why = (p: TurnPlan) => p.rationale.join('\n');
const deployedOn = (p: TurnPlan, id: number) => p.deploys.find((d) => d.territoryId === id)?.armies ?? 0;

describe('#953 the leftover takes sure captures before it idles on a stack with no enemy in reach (FFA)', () => {
  // Turn 4 of a 3-player FFA. My T1 (20) is a dead corner behind my T2 (3); player 20 is far off. T3 and T4, 2-army
  // neutrals beside T2, are the cheap members of bonuses B100 and B101 (+2 each), whose other members hold 30: too
  // costly to finish, so pass 3 leaves them. T5 (2) leads on toward the enemy. Before #953 the plan took T5 alone and
  // deployed the other 17 on T2, the stack working on it.
  const sc: Scenario = {
    edges: '1-2 2-3 2-4 2-5 3-6 4-7 5-8 8-9 9-10',
    cells: { 1: 'M20', 2: 'M3', 3: 'n2', 4: 'n2', 5: 'n2', 6: 'n30', 7: 'n30', 8: 'n2', 9: 'n2', 10: 'E10' },
    bonuses: [
      [100, 2, [3, 6]],
      [101, 2, [4, 7]],
      [102, 1, [1, 2]],
    ],
    income: 18,
    turn: 4,
    players: [ME, 20, 30],
  };

  it('legacy: one capture, the rest idles on the expansion stack', () => {
    const p = planTurn(input(sc, true));
    expect(p.expected.captures).toEqual([5]);
    expect(why(p)).toMatch(/Deploy the leftover 17 to T2 \(#2\): the stack working on the top expansion/);
  });

  it('takes the sure steps into the positive bonuses with the leftover, and says why', () => {
    const p = planTurn(input(sc));
    expect([...p.expected.captures].sort((a, b) => a - b)).toEqual([3, 4, 5]);
    expect(why(p)).toMatch(/Attack T3 \(#3\) from T2 \(#2\) with 3 \(deploy 3 there\): a sure capture the leftover pays for before it idles \(#953\): a step into bonus B100 \(#100\) \(\+2\)/);
    // Every attack wins for certain.
    expect(p.moves.filter((m) => m.kind === 'attack').every((m) => (m.winChance ?? 1) >= 1)).toBe(true);
  });

  it('never steps into a bonus worth less than 0', () => {
    const p = planTurn(input({ ...sc, bonuses: [[100, -2, [3]], [101, 0, [4, 7]], [102, 1, [1, 2]]] }));
    expect(attacked(p, 3)).toBe(false);
    // A bonus worth 0 is no progress: T4 is judged as plain expansion (a 2-army neutral loses 1: taken).
    expect(why(p)).not.toMatch(/step into bonus B101/);
  });

  it('is off with the legacy-leftover experiment', () => {
    expect(why(planTurn(input(sc, true)))).not.toMatch(/#953/);
  });
});

describe('#953 a stack that is going to fall takes sure neutrals with the leftover (1v1)', () => {
  // Turn 14 of a 1v1. My T1 (8) faces player 20's 30 on T9: conceded (it cannot be held economically). Four 2-army
  // neutrals stand beside it. Before #953 T1's own armies took two of them and the whole income of 9 went idle onto
  // T2, my interior stack.
  const sc: Scenario = {
    edges: '1-9 1-2 1-3 1-4 1-6 1-7 2-5 9-8 3-11 4-12',
    cells: { 1: 'M8', 2: 'M3', 3: 'n2', 4: 'n2', 5: 'M2', 6: 'n2', 7: 'n2', 8: 'E5', 9: 'E30', 11: 'n2', 12: 'n2' },
    bonuses: [
      [100, 3, [3, 4, 11, 12]],
      [101, 3, [8, 9]],
    ],
    income: 9,
    turn: 14,
    players: [ME, 20],
  };

  it('legacy: two captures, 9 idle on the interior stack', () => {
    const p = planTurn(input(sc, true));
    expect(p.expected.captures.length).toBe(2);
    expect(deployedOn(p, 2)).toBe(9);
  });

  it('funds sure captures from the conceded border: the deploy leaves with the attacks', () => {
    const p = planTurn(input(sc));
    expect(p.conceded).toContain(1);
    for (const t of [3, 4, 6, 7]) expect(attacked(p, t)).toBe(true);
    expect(deployedOn(p, 1)).toBe(6);
    expect(deployedOn(p, 2)).toBe(3);
    expect(why(p)).toMatch(/T1 \(#1\) is conceded, but the deploy there leaves with the attack on T6 \(#6\): a sure capture the leftover pays for may be funded on a conceded source.*\(#953\)/);
  });

  // The same border at 3 against player 20's 12, with my 20 idle on T2 beside it: conceded (it protects nothing), but
  // the whole leftover and the idle stack beside it could still make it hold, so it is not a stack that is going to
  // fall, and nothing attacks out of it here.
  it('leaves a conceded border that some spend could still hold', () => {
    const holdable = { ...sc, cells: { ...sc.cells, 1: 'M3', 2: 'M20', 9: 'E12' } };
    const p = planTurn(input(holdable));
    expect(p.conceded).toContain(1);
    expect(p.moves.some((m) => m.kind === 'attack' && m.from === 1)).toBe(false);
    expect(p.moves).toEqual(planTurn(input(holdable, true)).moves);
  });
});

describe('#953 leaves the holds it must not touch', () => {
  // My T1 (10) is a border of B102 (+2), a bonus I hold in full, facing player 20's 25: rule 1h decides what stays
  // there (its garrison kept), and the sure neutrals beside it are not taken from it.
  const held: Scenario = {
    edges: '1-9 1-2 1-3 1-4 2-5 9-8 2-13 13-14',
    cells: { 1: 'M10', 2: 'M3', 3: 'n2', 4: 'n2', 5: 'M2', 8: 'E5', 9: 'E25', 13: 'M3', 14: 'n8' },
    bonuses: [
      [100, 2, [3, 4]],
      [101, 3, [8, 9]],
      [102, 2, [1, 2, 5, 13]],
    ],
    income: 9,
    turn: 13,
    players: [ME, 20],
  };

  it('a border of a bonus held in full at the start (rule 1h) sends nothing to a sure capture', () => {
    const now = planTurn(input(held));
    const legacy = planTurn(input(held, true));
    expect(now.moves).toEqual(legacy.moves);
    expect(now.deploys).toEqual(legacy.deploys);
  });
});
