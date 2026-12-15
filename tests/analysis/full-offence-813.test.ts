// #813 (owner-approved 2026-12-15): in a free-for-all with two or more opponents left, #167's lead lever starts at
// any army lead (FFA_LEAD_FROM, 1×), not SECOND_FRONT_LEAD (3×), me first on strength. `full-offence-<N>` in
// `PlanOptions.experiments` sets another N (3: the rule before). Every map, id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { fullOffenceLead } from '../../src/analysis/plan/estimates.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine } from './helpers.js';

const ME = 10;
const EDGES: [number, number][] = [[1, 2], [1, 11], [1, 12], [1, 13], [11, 14], [14, 15]];
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [1, 2, 11, 12, 13, 14, 15].map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: EDGES.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
  })),
  bonuses: [{ id: 901, name: 'B901', value: 2, territoryIds: [1, 2], bonusIds: [] }],
  distributionModes: [],
};
const g = buildGraph(map);
const enemy = (territoryId: number, armies: number, playerId: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });
/** My stack on T1 beside player 20's T11–T13 (3 each); player 20 has `back` on T14 behind them, player 30 has `third` on T15. */
const plan = (o: { stack: number; back: number; third?: number; experiments?: string[]; duel?: boolean; goal?: 'siege' | 'balanced' }): TurnPlan =>
  planTurn({
    graph: g,
    board: board([mine(1, o.stack), mine(2, 1), enemy(11, 3, 20), enemy(12, 3, 20), enemy(13, 3, 20), enemy(14, o.back, 20), enemy(15, o.third ?? 3, o.duel ? 20 : 30)]),
    me: ME,
    income: 10,
    settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
    game: { players: [ME, 20, ...(o.duel ? [] : [30])].map((id) => ({ id })), turn: 12 },
    options: { adapt: true, sureStrikes: false, enemyDeploy: 24, ...(o.experiments ? { experiments: o.experiments } : {}), ...(o.goal ? { goal: o.goal } : {}) },
  } satisfies PlanInput);
const struck = (p: TurnPlan) => p.moves.filter((m) => m.kind === 'attack' && [11, 12, 13].includes(m.to)).length;
const text = (p: TurnPlan) => [...p.rationale, ...p.warnings].join('\n');
const orders = (p: TurnPlan) => ({ deploys: p.deploys, moves: p.moves });

const OLD = ['full-offence-3'];

describe('#813: full offence from any army lead in a free-for-all', () => {
  it('reads N from the experiment, and only a positive number', () => {
    expect(fullOffenceLead(undefined)).toBeNull();
    expect(fullOffenceLead(['weak-cleanup'])).toBeNull();
    expect(fullOffenceLead(['full-offence-1.5'])).toBe(1.5);
    for (const bad of ['full-offence-', 'full-offence-0', 'full-offence--1', 'full-offence-x']) expect(fullOffenceLead([bad])).toBeNull();
  });

  it('at about twice the largest opponent the lead strikes run by default, and say their threshold', () => {
    const old = plan({ stack: 80, back: 30, experiments: OLD });
    expect(text(old)).not.toMatch(/FFA army lead: my/);
    const now = plan({ stack: 80, back: 30 });
    expect(text(now)).toMatch(/FFA army lead: .*\(more than 1×\)/);
    expect(struck(now)).toBeGreaterThan(struck(old));
  });

  it('another N sets another threshold', () => {
    expect(text(plan({ stack: 80, back: 30, experiments: ['full-offence-1.5'] }))).toMatch(/FFA army lead: .*\(more than 1\.5×\)/);
    expect(text(plan({ stack: 80, back: 60, experiments: ['full-offence-1.5'] }))).not.toMatch(/FFA army lead: my/);
  });

  it('changes nothing without an army lead, when another player is stronger, or in a 1v1', () => {
    for (const o of [{ stack: 40, back: 70 }, { stack: 80, back: 30, third: 200 }, { stack: 80, back: 30, duel: true }]) {
      expect(text(plan(o))).not.toMatch(/FFA army lead: my/);
      expect(orders(plan(o))).toEqual(orders(plan({ ...o, experiments: OLD })));
    }
  });

  it('keeps the 3× threshold under an explicit siege (not measured in the arena)', () => {
    const o = { stack: 80, back: 30, goal: 'siege' as const };
    expect(text(plan(o))).not.toMatch(/FFA army lead: my/);
    expect(orders(plan(o))).toEqual(orders(plan({ ...o, experiments: OLD })));
  });
});
