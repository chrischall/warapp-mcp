// Issue #664: on a count-based bonus map a district pays by how many of its territories I hold,
// through overlapping bonuses — a positive bonus per pair, a negative "full" bonus and a positive
// district bonus. The planner valued the district bonus by its own value plus the negative bonuses
// its completion triggers, not the positive pairs the same captures complete, so a whole district
// read as a loss and was skipped. Synthetic map only: made-up ids and names.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(ids: number[], edges: [number, number][], bonuses: [number, string, number, number[]][]): GameMap {
  return {
    id: 1,
    name: 'Synthetic districts',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, name, value, territoryIds]) => ({ id, name, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}

/**
 * Land 1 (mine) borders the four territories 21–24 of a district and the two of a +3 bonus (2, 3).
 * The district: +1 for each of its six pairs (801–806), −6 for holding all four (810, the "full"
 * bonus) and +4 for the district (800). Held 2 / 3 / 4 it pays +1 / +3 / +4, so all four from
 * none is worth +4 — the district bonus's own value — not +4 − 6 = −2.
 */
const DISTRICT = [21, 22, 23, 24];
const pairs = DISTRICT.flatMap((a, i) => DISTRICT.slice(i + 1).map((b) => [a, b]));
const G = buildGraph(
  makeMap(
    [1, 2, 3, ...DISTRICT],
    [[1, 2], [1, 3], [2, 3], ...DISTRICT.map((t) => [1, t] as [number, number]), [21, 22], [22, 23], [23, 24]],
    [
      [800, 'District', 4, DISTRICT],
      ...pairs.map(([a, b], i) => [801 + i, `District pair ${a}+${b}`, 1, [a!, b!]] as [number, string, number, number[]]),
      [810, 'District full', -6, DISTRICT],
      [700, 'Land', 3, [2, 3]],
    ],
  ),
);

describe('count-based districts are valued by every bonus their captures complete (#664)', () => {
  it('a whole district (+4 in all) outranks a +3 bonus of the same cost, and is not called a loss', () => {
    // District members hold 1 (2 to take, 8 in all); land members hold 3 (4 to take, 8 in all).
    // Income 8 pays for one of the two: +4 for 8 beats +3 for 8.
    const p = planTurn({
      graph: G,
      board: board([mine(1, 1), neutral(2, 3), neutral(3, 3), ...DISTRICT.map((t) => neutral(t, 1))]),
      me: ME,
      income: 8,
      settings: { ...STD, baseIncome: 8 },
    });
    expect(p.rationale.some((l) => /Skip bonus District \(#800\)/.test(l))).toBe(false);
    expect(
      p.moves
        .filter((m) => m.kind === 'attack')
        .map((m) => m.to)
        .sort(),
    ).toEqual(DISTRICT);
    expect(p.expected.nextIncome).toBe(12);
  });

  it('the rationale states the district worth with the positive bonuses it completes', () => {
    const p = planTurn({
      graph: G,
      board: board([mine(1, 1), neutral(2, 3), neutral(3, 3), ...DISTRICT.map((t) => neutral(t, 1))]),
      me: ME,
      income: 8,
      settings: { ...STD, baseIncome: 5 },
    });
    const line = p.rationale.find((l) => /Bonus District \(#800\)/.test(l));
    expect(line).toMatch(/worth \+4 net once complete/);
    expect(line).toMatch(/6 other positive bonuses \(\+6\)/);
    expect(line).toMatch(/1 negative bonus \(-6\)/);
  });

  it('from three held, the last member is worth +1, not −2', () => {
    // 21–23 mine: base 5 + three pairs = 8. Taking 24 completes three more pairs (+3), the full
    // −6 and the district +4: +1.
    const p = planTurn({
      graph: G,
      board: board([mine(1, 1), mine(21, 1), mine(22, 1), mine(23, 1), neutral(2, 40), neutral(3, 40), neutral(24, 1)]),
      me: ME,
      income: 8,
      settings: { ...STD, baseIncome: 5 },
    });
    expect(p.rationale.some((l) => /Skip bonus District \(#800\)/.test(l))).toBe(false);
    expect(p.moves.some((m) => m.kind === 'attack' && m.to === 24)).toBe(true);
    expect(p.expected.nextIncome).toBe(9);
  });
});
