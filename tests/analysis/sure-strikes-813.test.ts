// #813 (from #815's strike options): the planner strikes an enemy stack beside my land that it beats for sure even
// if its owner moves its stacks beside it in first and deploys its share there, funded before plain expansion but
// after my held bonuses' holds and my commander's hold. `experiments: ['legacy-no-sure-strikes']` turns it off.
// Synthetic maps, made-up ids.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { armiesForChance } from '../../src/analysis/combat.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, planningInput, type PlanInput, type TurnPlan } from '../../src/analysis/planner.js';
import { planContext } from '../../src/analysis/plan/estimates.js';
import { chooseSureStrikes, MAX_SURE_STRIKES } from '../../src/analysis/plan/sure-strikes.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const OTHER = 30;
const RATES = { offensiveKillRate: 60, defensiveKillRate: 70 };
const sure = (d: number) => armiesForChance(d, 1, RATES)!;
const LEGACY = ['legacy-no-sure-strikes'];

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

//   5 (n) ─ 1 (me 14) ─ 2 (foe 4) ─ 3 (foe 3) ─ 7 (foe 2)
//            │
//            4 (me 2) ─ 6 (n) ─ 8 (n)
// Bonus 100 (+3): 4, 6, 8.  Bonus 200 (+2): 2, 3, 7 (the foe's, held).
const EDGES: [number, number][] = [[1, 2], [2, 3], [1, 4], [1, 5], [4, 6], [3, 7], [6, 8]];
const BONUSES: [number, number, number[]][] = [[100, 3, [4, 6, 8]], [200, 2, [2, 3, 7]]];
const CELLS = (): TerritoryState[] => [
  mine(1, 14),
  mine(2, 4, FOE),
  mine(3, 3, FOE),
  mine(4, 2),
  neutral(5, 2),
  neutral(6, 2),
  mine(7, 2, FOE),
  neutral(8, 2),
];

function input(over: Partial<PlanInput> = {}, cells = CELLS(), edges = EDGES, bonuses = BONUSES, n = 8): PlanInput {
  return {
    graph: buildGraph(makeMap(n, edges, bonuses)),
    board: board(cells),
    me: ME,
    income: 6,
    turn: 6,
    settings: RATES,
    game: { players: [{ id: ME }, { id: FOE }], turn: 6 },
    ...over,
    options: { adapt: true, enemyDeploy: 5, ...over.options },
  };
}
const legacy = (i: PlanInput): PlanInput => ({ ...i, options: { ...i.options, experiments: LEGACY } });
const sureLines = (p: TurnPlan) => p.rationale.filter((r) => r.includes('(#813)'));
const attackOn = (p: TurnPlan, to: number) => p.moves.filter((m) => m.kind === 'attack' && m.to === to);
const orders = (p: TurnPlan) => JSON.stringify({ d: p.deploys, m: p.moves.map((m) => [m.from, m.to, m.armies, m.kind]) });

describe('sure strikes in the plan (#813)', () => {
  // The foe's 2 (4) can be joined by 3's 2 movable and a share of its deploy of 5 (two fronts? one: only 2 borders
  // mine), so the sure size is sure(4 + 2 + 5).
  const reinforced = sure(4 + 2 + 5);

  it('strikes an enemy stack at the size that wins even if its owner reinforces it', () => {
    const before = planTurn(legacy(input()));
    // The plan without the rule attacks it, but at a size its owner's reinforcement beats.
    expect(attackOn(before, 2).reduce((n, m) => n + m.armies, 0)).toBeLessThan(reinforced);
    expect(sureLines(before)).toEqual([]);

    const p = planTurn(input());
    const hit = attackOn(p, 2);
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ from: 1, armies: reinforced, winChance: 1 });
    // The deploy that makes the size is on the source.
    expect(p.deploys.find((d) => d.territoryId === 1)!.armies).toBeGreaterThanOrEqual(reinforced - 13);
    expect(p.deploys.reduce((n, d) => n + d.armies, 0)).toBe(6);
    expect(p.expected.captures).toContain(2);
    expect(sureLines(p)).toHaveLength(1);
    expect(sureLines(p)[0]).toMatch(/T2 \(#2\).*T1 \(#1\)/);
    // #829 item 8: a 1v1 opponent can put its whole deploy on the stack struck, and the line says so.
    expect(sureLines(p)[0]).toContain('it deploys its whole deploy of 5 there first');
  });

  it('is off with experiments: legacy-no-sure-strikes (the plan before the rule)', () => {
    const p = planTurn(legacy(input()));
    expect(sureLines(p)).toEqual([]);
  });

  it('runs only when adapting (as warapp_plan_turn plans), and sureStrikes: false turns it off', () => {
    for (const options of [{ adapt: false }, { sureStrikes: false }]) {
      const p = planTurn(input({ options }));
      expect(sureLines(p)).toEqual([]);
      expect(orders(p)).toBe(orders(planTurn(legacy(input({ options })))));
    }
  });

  it('never strikes a territory whose capture lowers my income (a negative bonus)', () => {
    const p = planTurn(input({}, CELLS(), EDGES, [...BONUSES, [300, -4, [2]]]));
    expect(sureLines(p)).toEqual([]);
  });

  it('in a free-for-all, strikes only without fog (the arena: more eliminations of mine under fog)', () => {
    const ffa = (fog: string) => input({ game: { players: [{ id: ME }, { id: FOE }, { id: OTHER }], turn: 6, fog } });
    expect(sureLines(planTurn(ffa('NoFog')))).toHaveLength(1);
    expect(sureLines(planTurn(ffa('Foggy')))).toEqual([]);
    expect(orders(planTurn(ffa('Foggy')))).toBe(orders(planTurn(legacy(ffa('Foggy')))));
    // A 1v1 under fog still strikes.
    expect(sureLines(planTurn(input({ game: { players: [{ id: ME }, { id: FOE }], turn: 6, fog: 'Foggy' } })))).toHaveLength(1);
  });

  it("never strikes a target beside an owner's stack whose armies are hidden, in a 1v1 too (#829 item 7)", () => {
    // 9 (the foe's 6, in view) beside 2 makes the strike: with 3's armies shown the foe's gather counts both.
    const game = { players: [{ id: ME }, { id: FOE }], turn: 6, fog: 'Foggy' };
    const edges: [number, number][] = [...EDGES, [2, 9]];
    const big = (cells: TerritoryState[]) => cells.map((t) => (t.territoryId === 1 ? mine(1, 24) : t));
    const seen = planTurn(input({ game }, big([...CELLS(), mine(9, 6, FOE)]), edges, BONUSES, 9));
    expect(sureLines(seen)).toHaveLength(1);
    // 3's armies hidden: the gather it may add is unknown, so the strike is not sure (before #829 it read 0 there).
    const cells = [...CELLS().map((t) => (t.territoryId === 3 ? { ...t, armies: null } : t)), mine(9, 6, FOE)];
    const p = planTurn(input({ game }, big(cells), edges, BONUSES, 9));
    expect(sureLines(p)).toEqual([]);
  });

  it('never strikes a territory the plan is told to avoid', () => {
    const p = planTurn(input({ options: { avoid: { territories: [2] } } }));
    expect(attackOn(p, 2)).toEqual([]);
    expect(sureLines(p)).toEqual([]);
  });

  it("never strikes a truce partner's covered territory (free-for-all)", () => {
    const players = { players: [{ id: ME }, { id: FOE }, { id: OTHER }], turn: 6 };
    const truce = { player: FOE, coveredMine: [1], coveredTheirs: [2], state: 'active' as const, trust: 'clear' as const };
    const p = planTurn(input({ game: players, relations: [truce] }));
    expect(attackOn(p, 2)).toEqual([]);
    expect(sureLines(p)).toEqual([]);
  });

  it("never strikes a teammate's territory", () => {
    const players = { players: [{ id: ME, team: 1 }, { id: FOE, team: 1 }, { id: OTHER, team: 2 }], turn: 6 };
    const p = planTurn(input({ game: players }));
    expect(attackOn(p, 2)).toEqual([]);
    expect(sureLines(p)).toEqual([]);
  });

  it('is not tried under Local Deployment, No-Split or a possible Bomb (rules strikes.ts does not model)', () => {
    for (const over of [
      { settings: { ...RATES, localDeployments: true } },
      { settings: { ...RATES, noSplit: true } },
      { options: { opponentsMayHoldBomb: true } },
    ] as Partial<PlanInput>[]) {
      const p = planTurn(input(over));
      expect(sureLines(p)).toEqual([]);
      expect(orders(p)).toBe(orders(planTurn(legacy(input(over)))));
    }
  });

  it('does not strike from a source whose fall then costs a held bonus the strike does not outweigh', () => {
    // 9 (mine) makes bonus 300 (+3) with 1; the foe's 10 (6) beside 1 takes it once the strike leaves 1 on 1 armies.
    const edges: [number, number][] = [...EDGES, [1, 9], [1, 10]];
    const bonuses: [number, number, number[]][] = [...BONUSES, [300, 3, [1, 9]]];
    const cells = [...CELLS(), mine(9, 1), mine(10, 6, FOE)];
    const i = input({}, cells, edges, bonuses, 10);
    const p = planTurn(i);
    expect(sureLines(p)).toEqual([]);
    expect(orders(p)).toBe(orders(planTurn(legacy(i))));
  });

  it("keeps a held bonus's hold ahead of a strike", () => {
    // Bonus 100 (+3) held: 4, 6, 8 mine; the foe's 11 (8) beside 8 presses it. Every army the plan without the rule
    // deploys on the bonus is still deployed there.
    const edges: [number, number][] = [...EDGES, [8, 11]];
    const cells = CELLS().map((t) => (t.territoryId === 6 || t.territoryId === 8 ? mine(t.territoryId, 2) : t));
    const i = input({}, [...cells, mine(9, 1, FOE), mine(10, 1, FOE), mine(11, 8, FOE)], [...edges, [9, 10]], BONUSES, 11);
    const onBonus = (p: TurnPlan) => p.deploys.filter((d) => [4, 6, 8].includes(d.territoryId)).reduce((n, d) => n + d.armies, 0);
    const base = planTurn(legacy(i));
    const p = planTurn(i);
    expect(onBonus(p)).toBeGreaterThanOrEqual(onBonus(base));
    expect(p.conceded.filter((t) => [4, 6, 8].includes(t))).toEqual(base.conceded.filter((t) => [4, 6, 8].includes(t)));
  });

  it("keeps the struck stack a threat for the rest of the plan: a held bonus beside it keeps its hold (#829 item 1)", () => {
    //   7 (n) ─ 1 (me 30) ─ 3 (foe 10) ─ 2 (me 3) ─ 5 (me 1)      Bonus 100 (+5): 2, 5.  Bonus 200 (+3): 7.
    //                          │
    //                          4 (foe 5) ─ 6 (foe 1)
    // The foe's 3 is struck from 1 (it gathers 4's 4 and the foe's deploy of 5); moving first, 3 can still attack 2
    // before the strike lands, so the plan keeps deploying on 2 what the plan without the rule deploys there.
    const edges: [number, number][] = [[1, 3], [2, 3], [3, 4], [2, 5], [4, 6], [1, 7]];
    const cells = [mine(1, 30), mine(2, 3), mine(3, 10, FOE), mine(4, 5, FOE), mine(5, 1), mine(6, 1, FOE), neutral(7, 2)];
    const i = input({ income: 8 }, cells, edges, [[100, 5, [2, 5]], [200, 3, [7]]], 7);
    const onMember = (p: TurnPlan) => p.deploys.filter((d) => d.territoryId === 2).reduce((n, d) => n + d.armies, 0);
    const base = planTurn(legacy(i));
    expect(onMember(base)).toBe(6);
    const p = planTurn(i);
    expect(onMember(p)).toBe(6);
    expect(p.conceded).not.toContain(2);
    // The strike is still made, from what the hold leaves.
    expect(sureLines(p)).toHaveLength(1);
    expect(attackOn(p, 3)[0]).toMatchObject({ from: 1, armies: sure(10 + 4 + 5) });
  });

  it('tries at most MAX_SURE_STRIKES strikes, so the plans it makes to cut them are bounded (#829 item 16)', () => {
    // Six pairs: my 20 on k beside the foe's 2 on k + 6, each pair alone.
    const edges: [number, number][] = [1, 2, 3, 4, 5, 6].map((k) => [k, k + 6]);
    const cells = [1, 2, 3, 4, 5, 6].flatMap((k) => [mine(k, 20), mine(k + 6, 2, FOE)]);
    const i = planningInput(input({ income: 30 }, cells, edges, [], 12));
    const all = chooseSureStrikes(i, planContext(i), 30);
    expect(all).toHaveLength(MAX_SURE_STRIKES);
  });
});
