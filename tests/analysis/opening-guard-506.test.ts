// #506 (owner decisions 2026-12-01 and 2026-12-02): in a 1v1, on turns 1–4, a territory of mine beside a territory the
// opponent is seen to hold keeps two armies whatever its orders — topped up from the deploy budget when it has one, never
// stripped to one by a move out. On 9 current-era 1v1s a one-army border there fell 7 times of 11 in the opening, one with
// two or more 2 of 23. Precedence: a bonus completion first, then the guard, then every other capture; a budget short of
// every border tops up the cheapest first (then those facing the most enemy armies), and a warning names those left on one.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { OPENING_GUARD, OPENING_GUARD_FORMATS, OPENING_GUARD_LAST } from '../../src/analysis/planner-settings.js';
import { planTurn, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { TerritoryState } from '../../src/board.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral, tinyMap } from './helpers.js';

// tinyMap: 1─2, 1─3, 2─3, 3─4─5─6─7. Me (10) on 1–3; the opponent (20) on 4; 5–7 neutral.
const g = buildGraph(tinyMap());
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const ME = 10;
const FOE = 20;
const at3 = (armies: number) => board([mine(1, 8, ME), mine(2, 3, ME), mine(3, armies, ME), mine(4, 3, FOE), neutral(5, 2), neutral(6, 2), neutral(7, 2)]);
const plan = (o: { armies?: number; turn?: number; players?: number[]; openingGuard?: boolean } = {}) =>
  planTurn({
    graph: g,
    board: at3(o.armies ?? 1),
    me: ME,
    income: 5,
    settings: STD,
    turn: o.turn ?? 2,
    game: { players: (o.players ?? [ME, FOE]).map((id) => ({ id })), turn: o.turn ?? 2 },
    ...(o.openingGuard === false ? { options: { openingGuard: false } } : {}),
  });
/** What stands on territory 3 after the plan's deploys and moves out. */
const standsOn = (p: TurnPlan, id: number, start: number) =>
  start + p.deploys.filter((d) => d.territoryId === id).reduce((a, d) => a + d.armies, 0) - p.moves.filter((m) => m.from === id).reduce((a, m) => a + m.armies, 0);
const standsOn3 = (p: TurnPlan, start: number) => standsOn(p, 3, start);
const guardWarning = (p: TurnPlan) => p.warnings.find((w) => w.startsWith('Opening guard (#506)'));
/** A map from its edges (both ways) and bonuses. */
const mapOf = (ids: number[], edges: [number, number][], bonuses: GameMap['bonuses'] = []): GameMap => ({
  id: 1,
  name: 'Synthetic',
  distributionModes: [],
  territories: ids.map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
  })),
  bonuses,
});
const duel = (turn = 2) => ({ turn, game: { players: [{ id: ME }, { id: FOE }], turn } });
const guardLine = (p: TurnPlan) => p.rationale.find((r) => r.startsWith('Opening guard (#506)'));

describe('the 1v1 opening guard (#506)', () => {
  it(`tops a one-army border beside the opponent up to ${OPENING_GUARD} first, and says so`, () => {
    const p = plan();
    expect(standsOn3(p, 1)).toBeGreaterThanOrEqual(OPENING_GUARD);
    expect(guardLine(p)).toMatch(/T3 \(#3\) keeps 2 armies beside the opponent.*topped up first/);
  });

  it('never strips a stack beside the opponent below it with a move out', () => {
    for (const armies of [2, 3, 5]) expect(standsOn3(plan({ armies }), armies)).toBeGreaterThanOrEqual(OPENING_GUARD);
  });

  it(`is off past turn ${OPENING_GUARD_LAST}, in a free-for-all, and with the option off`, () => {
    expect(guardLine(plan({ turn: OPENING_GUARD_LAST + 1 }))).toBeUndefined();
    expect(guardLine(plan({ players: [ME, FOE, 30] }))).toBeUndefined();
    expect(guardLine(plan({ openingGuard: false }))).toBeUndefined();
    expect(guardLine(plan({ turn: OPENING_GUARD_LAST }))).toBeDefined();
  });

  it('is gated to the formats and turns planner-settings names', () => {
    expect(OPENING_GUARD).toBe(2);
    expect(OPENING_GUARD_LAST).toBe(4);
    expect(OPENING_GUARD_FORMATS).toEqual(['1v1']);
    expect(guardLine(plan({ turn: 1 }))).toBeDefined();
  });

  it('counts only a neighbour the opponent is seen to hold, never one the fog hides', () => {
    // 3's only foreign neighbour is 4: hidden by the fog, or shown under a fog level that hides its owner.
    const hidden = (t: TerritoryState) =>
      planTurn({
        graph: g,
        board: board([mine(1, 8, ME), mine(2, 3, ME), mine(3, 1, ME), t, neutral(5, 2), neutral(6, 2), neutral(7, 2)]),
        me: ME,
        income: 5,
        settings: STD,
        ...duel(),
      });
    expect(guardLine(hidden(fogged(4)))).toBeUndefined();
    expect(guardLine(hidden({ ...mine(4, 3, FOE), armies: null, fogLevel: 'Fogged' }))).toBeUndefined();
    // Owner shown, armies hidden (light fog): the opponent is seen to hold it.
    expect(guardLine(hidden({ ...mine(4, 3, FOE), armies: null, fogLevel: 'OwnerOnly' }))).toBeDefined();
  });

  describe('a deploy budget short of every border', () => {
    // Six borders of mine (1–6, a line), each beside one territory of the opponent (11–16); the stack facing 1 is the
    // smallest. Six owe one army each against an income of 5: the five facing the most enemy armies are topped up.
    const ids = [1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 15, 16];
    const edges: [number, number][] = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [1, 11], [2, 12], [3, 13], [4, 14], [5, 15], [6, 16], [11, 12], [12, 13], [13, 14], [14, 15], [15, 16]];
    const foeArmies = new Map([[11, 1], [12, 4], [13, 5], [14, 6], [15, 7], [16, 8]]);
    const p = planTurn({
      graph: buildGraph(mapOf(ids, edges)),
      board: board([...[1, 2, 3, 4, 5, 6].map((id) => mine(id, 1, ME)), ...[...foeArmies].map(([id, a]) => mine(id, a, FOE))]),
      me: ME,
      income: 5,
      settings: STD,
      ...duel(),
    });

    it('tops up the cheapest first, then those facing the most enemy armies', () => {
      for (const id of [2, 3, 4, 5, 6]) expect(standsOn(p, id, 1)).toBe(OPENING_GUARD);
      expect(standsOn(p, 1, 1)).toBe(1);
    });

    it('names the border left on one army in a warning', () => {
      expect(guardWarning(p)).toMatch(/T1 \(#1\)/);
      expect(guardWarning(p)).not.toMatch(/T2 \(#2\)/);
      expect(guardWarning(p)).toMatch(/budget/);
    });
  });

  describe('against a capture that completes a bonus', () => {
    // 1─2, 1─3, 2─4, 3─5. Bonus A (+3) is 1, 2, 3; I hold 1 and 2 on one army each, 3 is a neutral of 3 (five attackers
    // take it). 2 borders the opponent on 4. With 5 income the guard's army on 2 would leave 4: too few for 3.
    const bonusMap = mapOf([1, 2, 3, 4, 5], [[1, 2], [1, 3], [2, 4], [3, 5]], [{ id: 101, name: 'A', value: 3, territoryIds: [1, 2, 3], bonusIds: [] }]);
    const at = (income: number, openingGuard?: boolean) =>
      planTurn({
        graph: buildGraph(bonusMap),
        board: board([mine(1, 1, ME), mine(2, 1, ME), neutral(3, 3), mine(4, 2, FOE), neutral(5, 2)]),
        me: ME,
        income,
        settings: STD,
        ...duel(),
        ...(openingGuard === false ? { options: { openingGuard: false } } : {}),
      });

    it('the completion comes first: the guard yields when the budget cannot pay both, and says so', () => {
      expect(at(5, false).expected.bonusesCompleted).toEqual([101]);
      const p = at(5);
      expect(p.expected.bonusesCompleted).toEqual([101]);
      expect(standsOn(p, 2, 1)).toBe(1);
      expect(guardWarning(p)).toMatch(/T2 \(#2\).*bonus A \(#101\)/);
    });

    it('spare armies pay the guard first: with the budget for both, the border is topped up and the bonus completed', () => {
      const p = at(6);
      expect(p.expected.bonusesCompleted).toEqual([101]);
      expect(standsOn(p, 2, 1)).toBeGreaterThanOrEqual(OPENING_GUARD);
      expect(guardWarning(p)).toBeUndefined();
    });
  });
});
