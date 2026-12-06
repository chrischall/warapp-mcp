// #505: on turns 1–4 (or while #319 fires), orders that drop a capture the default plan makes toward the
// nearest bonus are told when that bonus now finishes — rule 4f's turns-to-finish on the board after each
// set of orders. Advice only. Synthetic maps and boards only.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { BONUS_DELAY_LAST_TURN, bonusDelay, bonusDelayWarning } from '../../src/analysis/bonus-delay.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planCloseness, planTurn, type PlanInput } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';

const ME = 1001;
const FOE = 1002;

// A line 1-2-3-4-5-6-7-8: bonus West = {1,2,3} worth 3, bonus East = {6,7,8} worth 3.
const MAP: GameMap = {
  id: 77,
  name: 'line',
  territories: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, name: `t${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 8) })),
  bonuses: [
    { id: 100, name: 'West', value: 3, territoryIds: [1, 2, 3], bonusIds: [] },
    { id: 200, name: 'East', value: 3, territoryIds: [6, 7, 8], bonusIds: [] },
  ],
  distributionModes: [],
};
const G = buildGraph(MAP);
const t = (territoryId: number, owner: number | 'neutral', armies: number): TerritoryState => ({
  territoryId,
  owner: owner === 'neutral' ? { kind: 'neutral' } : { kind: 'player', playerId: owner },
  armies,
});
const BOARD: BoardState = {
  source: 'gamefeed',
  verified: false,
  territories: [t(1, ME, 5), t(2, 'neutral', 2), t(3, 'neutral', 2), t(4, 'neutral', 2), t(5, 'neutral', 2), t(6, 'neutral', 2), t(7, 'neutral', 2), t(8, FOE, 5)],
};
const input = (turn: number): PlanInput => ({
  graph: G,
  board: BOARD,
  me: ME,
  income: 5,
  settings: { baseIncome: 5, luckModifier: 0, roundingMode: 'StraightRound', offensiveKillRate: 60, defensiveKillRate: 70 },
  turn,
  game: { players: [{ id: ME, state: 'Playing' }, { id: FOE, state: 'Playing' }], turn, fog: 'NoFog' },
});

describe('planCloseness (#505)', () => {
  it("keeps rule 4f's nearest bonus and each bonus's turns to finish beside the plan, without changing the plan", () => {
    const plan = planTurn(input(1));
    const c = planCloseness(plan)!;
    expect(c.nearest).toBe(100);
    expect(c.spread).toBe(false);
    expect(c.turns.get(100)).toBeGreaterThanOrEqual(1);
    expect(c.remaining.get(100)).toEqual([2, 3]);
    expect(JSON.stringify(plan)).not.toContain('closeness');
  });
});

describe('bonusDelay (#505)', () => {
  it('says when orders that drop the plan\'s capture toward the nearest bonus finish it later', () => {
    const i = input(1);
    const plan = planTurn(i);
    // The default plan attacks into West this turn.
    expect(plan.moves.some((m) => m.to === 2)).toBe(true);
    const d = bonusDelay({ input: i, plan, given: { deploys: [{ territoryId: 1, armies: 5 }], moves: [] } })!;
    expect(d).toMatchObject({ bonusId: 100, bonus: 'West', dropped: [2] });
    expect(d.givenTurn).toBeGreaterThan(d.plannedTurn);
    const w = bonusDelayWarning(d)!;
    expect(w).toContain(`These orders finish bonus West on turn ${d.givenTurn} instead of turn ${d.plannedTurn}`);
    expect(w).toContain('territory 2');
    expect(w).not.toMatch(/refus|blocked/i);
  });

  it('says nothing when the orders keep the plan\'s captures, after turn 4 without #319, or with no delay', () => {
    const i = input(1);
    const plan = planTurn(i);
    const same = { deploys: plan.deploys.map((x) => ({ territoryId: x.territoryId, armies: x.armies })), moves: plan.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })) };
    expect(bonusDelay({ input: i, plan, given: same })).toBeUndefined();
    const late = input(BONUS_DELAY_LAST_TURN + 1);
    expect(bonusDelay({ input: late, plan: planTurn(late), given: { deploys: [{ territoryId: 1, armies: 5 }], moves: [] } })).toBeUndefined();
    expect(bonusDelayWarning(undefined)).toBeUndefined();
    expect(BONUS_DELAY_LAST_TURN).toBe(4);
  });
});

// Two bonuses two captures deep off one hub: South America = {2,3} (1-2-3) and Scandinavia = {4,5} (1-4-5).
// The hub's 6 armies take one 3-army neutral a turn, so the default plan advances the nearest (South America:
// done turn 2, Scandinavia turn 3) and orders that go north instead swap the two (Scandinavia turn 2, South
// America turn 3).
const RACE = (southAmerica: number): PlanInput => {
  const map: GameMap = {
    id: 78,
    name: 'race',
    territories: [
      { id: 1, name: 'hub', connectedTo: [2, 4, 6] },
      { id: 2, name: 's1', connectedTo: [1, 3] },
      { id: 3, name: 's2', connectedTo: [2] },
      { id: 4, name: 'n1', connectedTo: [1, 5] },
      { id: 5, name: 'n2', connectedTo: [4] },
      { id: 6, name: 'e1', connectedTo: [1, 7] },
      { id: 7, name: 'e2', connectedTo: [6, 8] },
      { id: 8, name: 'e3', connectedTo: [7, 9] },
      { id: 9, name: 'e4', connectedTo: [8] },
    ],
    bonuses: [
      { id: 100, name: 'South America', value: southAmerica, territoryIds: [2, 3], bonusIds: [] },
      { id: 200, name: 'Scandinavia', value: 3, territoryIds: [4, 5], bonusIds: [] },
    ],
    distributionModes: [],
  };
  const board: BoardState = {
    source: 'gamefeed',
    verified: false,
    territories: [t(1, ME, 1), ...[2, 3, 4, 5, 6, 7, 8].map((id) => t(id, 'neutral', 3)), t(9, FOE, 5)],
  };
  return {
    graph: buildGraph(map),
    board,
    me: ME,
    income: 5,
    settings: { baseIncome: 5, luckModifier: 0, roundingMode: 'StraightRound', offensiveKillRate: 60, defensiveKillRate: 70 },
    turn: 1,
    game: { players: [{ id: ME, state: 'Playing' }, { id: FOE, state: 'Playing' }], turn: 1, fog: 'NoFog' },
  };
};
const NORTH = { deploys: [{ territoryId: 1, armies: 5 }], moves: [{ from: 1, to: 4, armies: 5 }] };

describe('bonusDelay weighs every bonus the orders finish (#505)', () => {
  it('the race: the default plan advances South America, the nearest', () => {
    const plan = planTurn(RACE(3));
    expect(planCloseness(plan)!.nearest).toBe(100);
    expect(plan.moves.map((m) => m.to)).toEqual([2]);
  });

  it('says nothing when the bonus finished sooner earns as much as the one delayed', () => {
    const i = RACE(3);
    expect(bonusDelay({ input: i, plan: planTurn(i), given: NORTH })).toBeUndefined();
  });

  it('names both sides and the net when the delayed bonus is worth more', () => {
    const i = RACE(5);
    const d = bonusDelay({ input: i, plan: planTurn(i), given: NORTH })!;
    expect(d).toMatchObject({ bonusId: 100, bonus: 'South America', plannedTurn: 2, givenTurn: 3, dropped: [2], horizon: 5 });
    expect(d.delays).toEqual([{ bonusId: 100, bonus: 'South America', value: 5, plannedTurn: 2, givenTurn: 3 }]);
    expect(d.gains).toEqual([{ bonusId: 200, bonus: 'Scandinavia', value: 3, plannedTurn: 3, givenTurn: 2 }]);
    // By turn 5: South America pays 2 turns instead of 3 (−5), Scandinavia 3 instead of 2 (+3).
    expect(d.net).toBe(-2);
    const w = bonusDelayWarning(d)!;
    expect(w).toContain(
      'These orders finish bonus South America on turn 3 instead of turn 2, but bonus Scandinavia on turn 2 instead of turn 3 (#505); net −2 armies of bonus income by turn 5',
    );
    expect(w).toContain('territory 2 toward bonus South America');
    expect(w).not.toMatch(/refus|blocked/i);
  });

  it('a delay alone warns as before, with no gains and a negative net', () => {
    const i = input(1);
    const plan = planTurn(i);
    const d = bonusDelay({ input: i, plan, given: { deploys: [{ territoryId: 1, armies: 5 }], moves: [] } })!;
    expect(d.gains).toEqual([]);
    expect(d.delays.map((x) => x.bonusId)).toEqual([100]);
    expect(d.net).toBeLessThan(0);
    const w = bonusDelayWarning(d)!;
    expect(w).toMatch(/^These orders finish bonus West on turn \d+ instead of turn \d+ \(#505\): they drop the default plan's capture of territory 2 toward it/);
    expect(w).not.toContain('but bonus');
    expect(w).not.toContain('net ');
  });

  it('leaves the default plan unchanged', () => {
    const i = RACE(5);
    const plan = planTurn(i);
    const before = JSON.stringify(plan);
    bonusDelay({ input: i, plan, given: NORTH });
    expect(JSON.stringify(plan)).toBe(before);
    expect(JSON.stringify(planTurn(RACE(5)))).toBe(before);
  });
});
