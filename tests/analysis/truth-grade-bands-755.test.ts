// #755: the finished-game grader called a 1v1 at half the opponent's income "even": it graded each turn by the
// outlook's held reading (OUTLOOK_TURNS in a row), so a slide even, even, behind read `even`. The truth of a turn
// is now that turn's own reading on the true figures, with the outlook's own bands (behind at most
// INCOME_BEHIND_RATIO, ahead at least INCOME_AHEAD_RATIO). Synthetic map and boards only.
import { describe, expect, it } from 'vitest';
import { decisionTruth, type LoggedTurn } from '../../src/analysis/decision-truth.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { INCOME_AHEAD_RATIO, INCOME_BEHIND_RATIO } from '../../src/analysis/outlook.js';
import type { BoardState, TerritoryState } from '../../src/board.js';
import type { GameMap } from '../../src/normalize.js';

const ME = 1001;
const FOE = 1002;

// A line 1…8. I start on 1 (bonus A +7: 12 with the base 5), FOE on 7 (bonus B +7: 12). On the last board I
// may take 2 (bonus D, +d) and FOE 8 (bonus C, +c).
const mapOf = (d: number, c: number): GameMap => ({
  id: 78,
  name: 'line',
  territories: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id, name: `t${id}`, connectedTo: [id - 1, id + 1].filter((n) => n >= 1 && n <= 8) })),
  bonuses: [
    { id: 1, name: 'A', value: 7, territoryIds: [1], bonusIds: [] },
    { id: 2, name: 'D', value: d, territoryIds: [2], bonusIds: [] },
    { id: 7, name: 'B', value: 7, territoryIds: [7], bonusIds: [] },
    { id: 8, name: 'C', value: c, territoryIds: [8], bonusIds: [] },
  ],
  distributionModes: [],
});

const t = (territoryId: number, owner: number | 'neutral', armies: number): TerritoryState => ({
  territoryId,
  owner: owner === 'neutral' ? { kind: 'neutral' } : { kind: 'player', playerId: owner },
  armies,
});
const board = (mine2: boolean, foe8: boolean): BoardState => ({
  source: 'gamefeed',
  verified: false,
  territories: [
    t(1, ME, 20),
    t(2, mine2 ? ME : 'neutral', mine2 ? 3 : 2),
    t(3, 'neutral', 2),
    t(4, 'neutral', 2),
    t(5, 'neutral', 2),
    t(6, 'neutral', 2),
    t(7, FOE, 20),
    t(8, foe8 ? FOE : 'neutral', foe8 ? 3 : 2),
  ],
});

/**
 * Turn 4's truth, the last board with my income 12 + d and FOE's 12 + c: after three even turns (a slide), or
 * `steady` with every board the same, so no income trend tips the lean (the outlook's #436 trend rule).
 */
const truthAt4 = (d: number, c: number, steady = false) => {
  const history = [0, 1, 2].map((turn) => ({ turn, board: steady ? board(d > 0, c > 0) : board(false, false) }));
  history.push({ turn: 3, board: board(d > 0, c > 0) });
  const logged = new Map<number, LoggedTurn>([[4, { board: history[3]!.board, outlook: 'even', estimates: [], myIncome: 12 + d }]]);
  return decisionTruth({
    graph: buildGraph(mapOf(d, c)),
    me: ME,
    opponents: [FOE],
    history,
    numberOfTurns: 4,
    incomeSettings: { minimumArmyBonus: 5, bonusArmyPer: 0 } as never,
    plannerSettings: {},
    game: { players: [{ id: ME }, { id: FOE }] },
    logged,
  }).accuracy.get(4)!.outlook.truth;
};

describe('the truth grade uses the outlook bands on the turn graded (#755)', () => {
  it('a 1v1 at 12 against 24 income is behind, not even, though the turns before it were even', () => {
    expect(truthAt4(0, 12)).toBe('behind');
  });

  it('behind at exactly the 2/3 band (12 against 18), even just above it (12 against 17)', () => {
    expect(12 / 18).toBeLessThanOrEqual(INCOME_BEHIND_RATIO);
    expect(truthAt4(0, 6, true)).toBe('behind');
    expect(truthAt4(0, 5, true)).toBe('even');
  });

  it('ahead at exactly the 1.5 band (18 against 12), even just under it (17 against 12)', () => {
    expect(18 / 12).toBeGreaterThanOrEqual(INCOME_AHEAD_RATIO);
    expect(truthAt4(6, 0, true)).toBe('ahead');
    expect(truthAt4(5, 0, true)).toBe('even');
  });

  it('the turn graded, on the same bands: a slide to 12 against 17 reads behind by the trend, as the outlook reads it', () => {
    expect(truthAt4(0, 5)).toBe('behind');
  });

  it('an even turn is still even', () => {
    expect(truthAt4(0, 0)).toBe('even');
    expect(truthAt4(0, 0, true)).toBe('even');
  });
});
