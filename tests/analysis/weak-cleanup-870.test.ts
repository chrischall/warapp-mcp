// #870 (research): cleaning up a weak free-for-all opponent, behind `PlanOptions.experiments` only.
// Synthetic maps only: every id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { ffaPairedSummary, signTestP, playArenaFfa, plannerBot, spreaderBot, type FfaArenaResult } from '../../src/analysis/arena.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board } from './helpers.js';

const ME = 10;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

interface Scenario {
  edges: string;
  bonuses?: Array<[number, number, number[]]>;
  /** 'M5' mine 5, 'n2' neutral 2, 'E3' player 20 with 3, 'F3' player 30 with 3, 'f' fogged. */
  cells: Record<number, string>;
  income: number;
  options?: PlanInput['options'];
  relations?: PlanInput['relations'];
  turn?: number;
}

const cell = (id: number, s: string): TerritoryState => {
  if (s === 'f') return { territoryId: id, owner: { kind: 'unknown' }, armies: null, fogLevel: 'Fogged' };
  const n = Number(s.slice(1));
  if (s[0] === 'n') return { territoryId: id, owner: { kind: 'neutral' }, armies: n };
  const playerId = s[0] === 'M' ? ME : s[0] === 'E' ? 20 : 30;
  // 'E?' player 20 with its armies hidden (owner in view, count fogged).
  if (s.slice(1) === '?') return { territoryId: id, owner: { kind: 'player', playerId }, armies: null };
  return { territoryId: id, owner: { kind: 'player', playerId }, armies: n };
};

function input(sc: Scenario): PlanInput {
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
    name: 'Weak',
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
    options: { adapt: true, ...(sc.options ?? {}) },
    ...(sc.relations ? { relations: sc.relations } : {}),
    game: { players: [ME, 20, 30].map((id) => ({ id })), turn: sc.turn ?? 12, fog: 'Foggy' },
  };
}
const attacks = (p: TurnPlan) => p.moves.filter((m) => m.kind === 'attack').map((m) => m.to).sort((a, b) => a - b);
const why = (p: TurnPlan) => p.rationale.join('\n');
const withFlags = (sc: Scenario, experiments: string[]): Scenario => ({ ...sc, options: { ...(sc.options ?? {}), experiments: [...(sc.options?.experiments ?? []), ...experiments] } });

// A 3-player FFA under fog, the 14-kingdoms shape of #870: my stacks on T1 and T2 face player 20's thin
// territories T4 (1) and T5 (1); player 20's land runs on into the fog. Player 30 is strong but far off.
// My land is a bonus B100 (T1, T2, T3) held in full; a neutral T7 beside T3 is ordinary expansion.
// The lead lever at its old 3× (#813): these test the clean-up rule alone.
const thin: Scenario = {
  edges: '1-2 2-3 1-3 1-4 2-5 4-5 4-6 5-6 6-8 3-7 7-9 9-10 10-11',
  bonuses: [[100, 3, [1, 2, 3]]],
  cells: { 1: 'M30', 2: 'M30', 3: 'M3', 4: 'E1', 5: 'E1', 6: 'E2', 7: 'n2', 8: 'f', 9: 'f', 10: 'f', 11: 'F60' },
  income: 12,
  options: { enemyDeploy: 4, experiments: ['full-offence-3'] },
};

describe('#870 (a) weak-cleanup: a weak opponent thin territories beside my stacks', () => {
  it('the default planner leaves them (enemy land outside a break is no pass 3 target under balanced)', () => {
    const p = planTurn(input(thin));
    expect(attacks(p)).not.toContain(4);
    expect(attacks(p)).not.toContain(5);
  });

  it('with the flag, both are taken, each sized for the owner moving in and its deploy share', () => {
    const p = planTurn(input(withFlags(thin, ['weak-cleanup'])));
    expect(attacks(p)).toEqual(expect.arrayContaining([4, 5]));
    expect(why(p)).toMatch(/player 20 is weak and left it thin: a clean-up capture \(#870\)/);
    // T4: 1 defender + T6's 1 movable + a 4 / 3 fronts share (2) = 4 defenders.
    const t4 = p.moves.find((m) => m.to === 4 && m.kind === 'attack')!;
    expect(t4.armies).toBeGreaterThanOrEqual(7);
  });

  it('never a truce partner (part 4)', () => {
    const p = planTurn(
      input({ ...withFlags(thin, ['weak-cleanup']), relations: [{ player: 20, coveredMine: [1, 2], coveredTheirs: [4, 5, 6], state: 'active', trust: 'clear' }] }),
    );
    expect(attacks(p)).not.toContain(4);
    expect(attacks(p)).not.toContain(5);
  });

  it('not when the opponent is strong (my armies and income do not beat its by OUTLOOK_RATIO)', () => {
    const p = planTurn(input(withFlags({ ...thin, cells: { ...thin.cells, 6: 'E80' } }, ['weak-cleanup'])));
    expect(why(p)).not.toMatch(/clean-up capture \(#870\)/);
  });

  it('not when any of its land in view hides its armies (#870 follow-up: a hidden count read as 0 made it look weak)', () => {
    const hiddenSc: Scenario = { ...thin, cells: { ...thin.cells, 8: 'E?' } };
    const p = planTurn(input(withFlags(hiddenSc, ['weak-cleanup'])));
    expect(why(p)).not.toMatch(/clean-up capture \(#870\)/);
    // The flag adds nothing: the plan is the default's, which leaves T4 and T5.
    expect(p).toEqual(planTurn(input(hiddenSc)));
    expect(attacks(p)).not.toContain(4);
    expect(attacks(p)).not.toContain(5);
  });

  it('not in a 1v1 (free-for-all only)', () => {
    const one = input(withFlags(thin, ['weak-cleanup']));
    one.game = { ...one.game!, players: [ME, 20].map((id) => ({ id })) };
    one.board = { ...one.board, territories: one.board.territories.map((t) => (t.territoryId === 11 ? { ...t, owner: { kind: 'neutral' as const }, armies: 2 } : t)) };
    expect(why(planTurn(one))).not.toMatch(/clean-up capture \(#870\)/);
  });
});

describe('#870 without an experiment, plans are unchanged', () => {
  it('an unknown experiment name changes nothing', () => {
    expect(planTurn(input(withFlags(thin, ['no-such-experiment'])))).toEqual(planTurn(input(thin)));
  });
});

describe('#870 the FFA arena', () => {
  it('plays a 3-player game deterministically and credits each elimination once', () => {
    const run = () => playArenaFfa({ seed: 4, bots: [plannerBot('a', { experiments: ['weak-cleanup'] }), spreaderBot('b'), spreaderBot('c')], maxTurns: 14, fog: true });
    const a = run();
    expect(a).toEqual(run());
    expect(a.seats).toHaveLength(3);
    const out = a.seats.filter((s) => s.eliminatedOn !== null).length;
    const credited = a.seats.reduce((n, s) => n + s.eliminations, 0);
    expect(credited).toBeLessThanOrEqual(out);
    expect(a.turns).toBeGreaterThan(0);
  }, 120_000);

  it('refuses fewer than three seats', () => {
    expect(() => playArenaFfa({ seed: 1, bots: [spreaderBot('a'), spreaderBot('b')] })).toThrow(/3 to 6 bots/);
  });
});

describe('#870 the FFA arena paired summary', () => {
  const seat = (o: Partial<FfaArenaResult['seats'][number]> = {}) => ({ eliminatedOn: null, eliminatedBy: null, eliminations: 0, income: 10, armies: 10, territories: 5, ...o });
  const game = (winner: number | null, seats: FfaArenaResult['seats']): FfaArenaResult => ({ winner, by: 'points', turns: 40, seats });
  const row = (seed: number, s: number, config: string, result: FfaArenaResult) => ({ players: 3, seed, seat: s, config, result });

  it('scores the variant seat against the same seat of the baseline game: outcome, then standing with income', () => {
    const rows = [
      // seed 1: the baseline seat 0 lost on points with income 10; the variant seat 0 also lost, income 14 -> standing better, outcome same.
      row(1, -1, 'base', game(1, [seat(), seat(), seat()])),
      row(1, 0, 'x', game(1, [seat({ income: 14 }), seat(), seat()])),
      // seed 2: baseline seat 0 won; the variant seat 0 was eliminated -> both worse.
      row(2, -1, 'base', game(0, [seat(), seat(), seat()])),
      row(2, 0, 'x', game(1, [seat({ eliminatedOn: 30, income: 0 }), seat(), seat()])),
      // seed 3: identical -> same on both.
      row(3, -1, 'base', game(2, [seat(), seat(), seat()])),
      row(3, 0, 'x', game(2, [seat(), seat(), seat()])),
      // seed 4: no baseline line -> skipped.
      row(4, 0, 'x', game(0, [seat(), seat(), seat()])),
    ];
    const [s] = ffaPairedSummary(rows);
    expect(s).toMatchObject({ config: 'x', players: 3, pairs: 3, unpaired: 1 });
    expect(s!.outcome).toMatchObject({ better: 0, worse: 1, same: 2 });
    expect(s!.standing).toMatchObject({ better: 1, worse: 1, same: 1 });
    expect(s!.standing.p).toBeCloseTo(1, 6);
    expect(s!.definitions.outcome).toMatch(/won, then alive, then others eliminated/);
    expect(s!.definitions.standing).toMatch(/won > alive > out, then final income/);
  });

  it('gives a two-sided sign-test p', () => {
    const rows = [];
    for (let seed = 1; seed <= 10; seed++) {
      rows.push(row(seed, -1, 'base', game(1, [seat(), seat(), seat()])));
      rows.push(row(seed, 0, 'x', game(1, [seat({ income: 20 }), seat(), seat()])));
    }
    const [s] = ffaPairedSummary(rows);
    expect(s!.standing).toMatchObject({ better: 10, worse: 0 });
    // 2 * 0.5^10
    expect(s!.standing.p).toBeCloseTo(2 / 1024, 6);
  });

  it('keeps p finite for large counts (log space)', () => {
    const p = signTestP(600, 500);
    expect(Number.isFinite(p)).toBe(true);
    expect(p).toBeGreaterThan(0.002);
    expect(p).toBeLessThan(0.004);
    expect(signTestP(0, 0)).toBe(1);
    expect(signTestP(5, 5)).toBe(1);
  });

  it('pairs only lines of the same turn limit and fog', () => {
    const rows = [
      { ...row(1, -1, 'base', game(1, [seat(), seat(), seat()])), turns: 40, fog: true },
      { ...row(1, 0, 'x', game(1, [seat({ income: 14 }), seat(), seat()])), turns: 40, fog: false },
    ];
    const [s] = ffaPairedSummary(rows);
    expect(s).toMatchObject({ pairs: 0, unpaired: 1 });
  });
});
