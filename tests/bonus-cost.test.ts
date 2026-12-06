// #952: orders that complete a bonus worth 0 or less are warned of (report only, never refused): one shared pure check,
// used by warapp_check_plan and warapp_submit_turn's preview; the free captures say what such a capture costs. Synthetic
// map; pure, no war.app traffic.
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../src/analysis/graph.js';
import type { GameMap } from '../src/normalize.js';
import { bonusCostWarnings, bonusCosts, bonusRiskWarnings, bonusRisks, simulateMyOrders } from '../src/tools/bonus-cost.js';
import { freeCapturesView } from '../src/tools/plan-brief.js';
import { board, mine, neutral } from './analysis/helpers.js';

const ME = 10;
// 1 (mine) beside 2 (mine), 3, 4 and 5; 2 beside 3; 6 far off.
// 500 (−4) = {2, 3}; 501 (0) = {4}; 502 (+3) = {5}; 503 (−2) = {3, 6}; 504 (−1) = {1}, mine from the start.
const MAP: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [
    { id: 1, name: 'T1', connectedTo: [2, 3, 4, 5] },
    { id: 2, name: 'T2', connectedTo: [1, 3] },
    { id: 3, name: 'T3', connectedTo: [1, 2] },
    { id: 4, name: 'T4', connectedTo: [1] },
    { id: 5, name: 'T5', connectedTo: [1] },
    { id: 6, name: 'T6', connectedTo: [] },
  ],
  bonuses: [
    { id: 500, name: 'Neg"Four', value: -4, territoryIds: [2, 3], bonusIds: [] },
    { id: 501, name: 'Zero', value: 0, territoryIds: [4], bonusIds: [] },
    { id: 502, name: 'Plus', value: 3, territoryIds: [5], bonusIds: [] },
    { id: 503, name: 'Far', value: -2, territoryIds: [3, 6], bonusIds: [] },
    { id: 504, name: 'Home', value: -1, territoryIds: [1], bonusIds: [] },
  ],
  distributionModes: [],
};
const graph = buildGraph(MAP);
const settings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const start = board([mine(1, 12), mine(2, 6), neutral(3, 2), neutral(4, 2), neutral(5, 2), neutral(6, 2)]);

/** Two deploys come first in the given list, so move i is order i + 3. */
function run(moves: { from: number; to: number; armies: number }[]) {
  const sim = simulateMyOrders({ graph, board: start, me: ME, deploys: [], moves, settings });
  return bonusCosts({ graph, board: start, me: ME, after: sim.territories, log: sim.log, orderNumber: (i) => i + 3 });
}

describe('bonusCosts (#952)', () => {
  it('names the order, the territory and the bonus of each completion worth 0 or less; a positive one is not listed', () => {
    const costs = run([
      { from: 2, to: 3, armies: 5 },
      { from: 1, to: 4, armies: 5 },
      { from: 1, to: 5, armies: 5 },
    ]);
    expect(costs).toEqual([
      { order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 3 },
      { order: 4, bonus: 501, name: 'Zero', value: 0, territory: 4 },
    ]);
  });

  it('a capture that does not complete the bonus is not listed (503 still lacks 6), nor one held from the start (504)', () => {
    const costs = run([{ from: 2, to: 3, armies: 5 }]);
    expect(costs.map((c) => c.bonus)).toEqual([500]);
  });

  it('a failed attack completes nothing', () => {
    expect(run([{ from: 2, to: 3, armies: 1 }])).toEqual([]);
  });

  it('the order is the last capture of a member, in the order the turn ran them', () => {
    // 2 is not mine here: 1 takes 3, then 2 — the second capture completes 500.
    const b = board([mine(1, 12), neutral(2, 1), neutral(3, 1), neutral(4, 2), neutral(5, 2), neutral(6, 2)]);
    const sim = simulateMyOrders({
      graph,
      board: b,
      me: ME,
      deploys: [{ territoryId: 1, armies: 2 }],
      moves: [
        { from: 1, to: 3, armies: 5 },
        { from: 1, to: 2, armies: 5 },
      ],
      settings,
    });
    const costs = bonusCosts({ graph, board: b, me: ME, after: sim.territories, log: sim.log, orderNumber: (i) => i + 2 });
    expect(costs).toEqual([{ order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 2 }]);
  });
});

/** The attacks that, if they land, complete a bonus worth 0 or less; two deploys first, so move i is order i + 3. */
function risks(moves: { from: number; to: number; armies: number; mode?: 'attack-only' | 'transfer-only' }[], b = start) {
  const sim = simulateMyOrders({ graph, board: b, me: ME, deploys: [], moves, settings });
  return bonusRisks({ graph, board: b, me: ME, after: sim.territories, moves, orderNumber: (i) => i + 3 });
}

describe('bonusRisks: an attack that would complete a bonus worth 0 or less if it lands', () => {
  it('an attack the simulation scores as failing is named, with the bonus, its value and the target', () => {
    expect(risks([{ from: 2, to: 3, armies: 1 }])).toEqual([{ order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 3 }]);
  });

  it('a bonus worth 0 is named; a positive one is not', () => {
    expect(
      risks([
        { from: 1, to: 4, armies: 1 },
        { from: 1, to: 5, armies: 1 },
      ]),
    ).toEqual([{ order: 3, bonus: 501, name: 'Zero', value: 0, territory: 4 }]);
  });

  it('an attack that lands in the simulation is left to bonusCosts (never two lines for one order)', () => {
    const moves = [{ from: 2, to: 3, armies: 5 }];
    expect(risks(moves)).toEqual([]);
    expect(run(moves).map((c) => c.order)).toEqual([3]);
  });

  it('a bonus still missing a member nobody attacks is not named (503 lacks 6)', () => {
    expect(risks([{ from: 2, to: 3, armies: 1 }]).map((r) => r.bonus)).toEqual([500]);
  });

  it('a chain: the targets of my other attacks count as held, so an attack from a territory not yet taken is named too', () => {
    const b = board([mine(1, 12), neutral(2, 4), neutral(3, 2), neutral(4, 2), neutral(5, 2), neutral(6, 2)]);
    expect(
      risks(
        [
          { from: 1, to: 2, armies: 1 },
          { from: 2, to: 3, armies: 3 },
        ],
        b,
      ),
    ).toEqual([
      { order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 2 },
      { order: 4, bonus: 500, name: 'Neg"Four', value: -4, territory: 3 },
    ]);
  });

  it('a transfer-only order, or a move between my own territories, is no attack', () => {
    expect(risks([{ from: 2, to: 3, armies: 1, mode: 'transfer-only' }])).toEqual([]);
    expect(risks([{ from: 1, to: 2, armies: 1 }])).toEqual([]);
  });
});

describe('bonusRiskWarnings', () => {
  it('one line per order: what a negative bonus would cost, that a 0 bonus would pay nothing; names through untrustedText', () => {
    expect(
      bonusRiskWarnings([
        { order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 3 },
        { order: 4, bonus: 501, name: 'Zero', value: 0, territory: 4 },
      ]),
    ).toEqual([
      'Order 3 attacks territory 3: if it lands it completes bonus 500 ⟦NegʺFour⟧ worth −4: it would cost 4 income a turn.',
      'Order 4 attacks territory 4: if it lands it completes bonus 501 ⟦Zero⟧ worth 0: it would pay nothing in this game.',
    ]);
  });
  it('says nothing for none', () => {
    expect(bonusRiskWarnings([])).toEqual([]);
  });
});

describe('bonusCostWarnings (#952)'
, () => {
  it('says what a negative bonus costs and that a 0 bonus pays nothing, names through untrustedText', () => {
    expect(
      bonusCostWarnings([
        { order: 3, bonus: 500, name: 'Neg"Four', value: -4, territory: 3 },
        { order: 4, bonus: 501, name: 'Zero', value: 0, territory: 4 },
      ]),
    ).toEqual([
      'Order 3 completes bonus 500 ⟦NegʺFour⟧ worth −4 (territory 3): it costs 4 income a turn.',
      'Order 4 completes bonus 501 ⟦Zero⟧ (territory 4): it pays nothing in this game.',
    ]);
  });
  it('says nothing for no completion', () => {
    expect(bonusCostWarnings([])).toEqual([]);
  });
});

describe('freeCapturesView: a capture completing a bonus worth 0 or less (#952)', () => {
  const row = (value: number) => ({
    territory: 3,
    owner: 'neutral' as const,
    defenders: 2,
    attackers: 4,
    from: 2,
    movable: 5,
    deploy: 0,
    bonuses: [{ id: 500, value, missingAfter: 0 }],
    exposes: [],
  });
  const view = (value: number) => freeCapturesView([row(value)] as never, MAP).freeCaptures[0]!.bonuses[0]!;
  it('a negative bonus says what it costs, never a silent false', () => {
    expect(view(-4)).toEqual({ id: 500, name: 'Neg"Four', value: -4, missingAfter: 0, completes: false, costs: 4 });
  });
  it('a 0 bonus says it pays nothing', () => {
    expect(view(0)).toEqual({ id: 500, name: 'Neg"Four', value: 0, missingAfter: 0, completes: false, paysNothing: true });
  });
  it('a positive completion is unchanged', () => {
    expect(view(2)).toEqual({ id: 500, name: 'Neg"Four', value: 2, missingAfter: 0, completes: true });
  });
  it('a bonus still missing members has neither field', () => {
    const v = freeCapturesView([{ ...row(-4), bonuses: [{ id: 500, value: -4, missingAfter: 1 }] }] as never, MAP).freeCaptures[0]!.bonuses[0]!;
    expect(v).toEqual({ id: 500, name: 'Neg"Four', value: -4, missingAfter: 1, completes: false });
  });
});
