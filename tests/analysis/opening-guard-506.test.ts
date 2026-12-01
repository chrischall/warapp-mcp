// #506 (owner decision 2026-12-01): in a 1v1, on turns 1–4, a territory of mine beside a visible opponent keeps two
// armies whatever its orders — topped up first when it has one, never stripped to one by a move out. On 9 current-era
// 1v1s a one-army border there fell 7 times of 11 in the opening, one with two or more 2 of 23.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { OPENING_GUARD, OPENING_GUARD_LAST } from '../../src/analysis/plan/orders.js';
import { planTurn, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import { board, mine, neutral, tinyMap } from './helpers.js';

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
const standsOn3 = (p: TurnPlan, start: number) =>
  start + p.deploys.filter((d) => d.territoryId === 3).reduce((a, d) => a + d.armies, 0) - p.moves.filter((m) => m.from === 3).reduce((a, m) => a + m.armies, 0);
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
});
