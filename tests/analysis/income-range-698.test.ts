// #698: the low end of next income — the conceded borders and those the headroom table says fall to less than
// their opponent's own estimate, taken off the plan's best case by the one income rule.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import type { HeadroomRow } from '../../src/analysis/headroom.js';
import { nextIncomeLow } from '../../src/analysis/income-range.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
// 1-2-3-4-5 in a line; bonus A (+3) is 1 and 2, bonus B (+2) is 3 and 4.
const MAP: GameMap = {
  id: 1,
  name: 'Line',
  territories: [1, 2, 3, 4, 5].map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 5) })),
  bonuses: [
    { id: 100, name: 'A', value: 3, territoryIds: [1, 2], bonusIds: [] },
    { id: 200, name: 'B', value: 2, territoryIds: [3, 4], bonusIds: [] },
  ],
  distributionModes: [],
};
const graph = buildGraph(MAP);
const rules = { base: 5, per: 0 };
const b = board([mine(1, 5, ME), mine(2, 5, ME), mine(3, 5, ME), neutral(4, 2), mine(5, 5, FOE)]);
const row = (territory: number, deploy: number | null): HeadroomRow => ({
  territory,
  armies: 3,
  opponent: FOE,
  from: 5,
  deploy,
  bonuses: [],
  behind: [],
  behindIncome: 0,
  breach: { territories: [], income: 0 },
});
const base = { graph, rules, board: b, me: ME, captures: [4], nextIncome: 10, estimateOf: (p: number) => (p === FOE ? 6 : undefined) };

describe('nextIncomeLow (#698)', () => {
  it('takes off what a border falling below its opponent estimate costs', () => {
    // Taking 4 completes B: best case 5 + 3 + 2 = 10. 3 falls to a deploy of 4 < 6, breaking B.
    expect(nextIncomeLow({ ...base, conceded: [], headroom: [row(3, 4)] })).toEqual({ low: 8, falls: [3], belowEstimate: [3] });
  });

  it('counts a conceded border and a falling one together, once', () => {
    expect(nextIncomeLow({ ...base, conceded: [1], headroom: [row(3, 4), row(1, 0)] })).toEqual({ low: 5, falls: [1, 3], belowEstimate: [3] });
  });

  it('leaves a border that holds against the estimate, or whose fall costs nothing', () => {
    expect(nextIncomeLow({ ...base, conceded: [], headroom: [row(3, 6), row(3, null)] })).toBeUndefined();
    // 5 is not mine: its row says nothing of my income.
    expect(nextIncomeLow({ ...base, conceded: [], headroom: [row(5, 0)] })).toBeUndefined();
    // No estimate for the opponent: not counted.
    expect(nextIncomeLow({ ...base, conceded: [], headroom: [row(3, 4)], estimateOf: () => undefined })).toBeUndefined();
  });

  it('works from the best case given, so an army cap already in it stays, and never goes below 0', () => {
    expect(nextIncomeLow({ ...base, nextIncome: 7, conceded: [], headroom: [row(3, 4)] })!.low).toBe(5);
    expect(nextIncomeLow({ ...base, nextIncome: 1, conceded: [], headroom: [row(3, 4)] })!.low).toBe(0);
  });
});
