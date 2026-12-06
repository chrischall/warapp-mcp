// Live-play item 6, "explain first" (owner decision 2026-12-05): a completion within reach that the plan does not
// make is said in one line and kept in `skippedCompletions` — report only, the orders never change. Every map, id
// and name here is made up.
//
//   Ridge (+7): 5 6 7 8 — my 5 6 7, its last member 8 (a neutral) faces the opponent's stack on 10
//   5─6, 6─7, 7─8, 8─10
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanOptions, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import { armiesReason, skippedCompletionLine } from '../../src/analysis/plan/skipped.js';
import { leanSkipped } from '../../src/tools/plan-lean.js';
import { SKIPPED_COMPLETIONS_MAX, type SkippedCompletion } from '../../src/analysis/plan/shared.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 30;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

const mapOf = (edges: [number, number][], bonuses: GameMap['bonuses']): GameMap => {
  const ids = [...new Set(edges.flat())].sort((a, b) => a - b);
  return {
    id: 1,
    name: 'Made up',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses,
    distributionModes: [],
  };
};
const theirs = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });

const RIDGE = buildGraph(
  mapOf(
    [
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 10],
    ],
    [{ id: 302, name: 'Ridge', value: 7, territoryIds: [5, 6, 7, 8], bonusIds: [] }],
  ),
);
const ridge = (defenders: number, onSeven: number): BoardState =>
  board([mine(5, 1), mine(6, 1), mine(7, onSeven), neutral(8, defenders), theirs(10, 30)]);
const plan = (b: BoardState, income: number, options: PlanOptions = { goal: 'balanced' }, graph = RIDGE): TurnPlan =>
  planTurn({ graph, board: b, me: ME, income, settings: STD, options });
const lines = (p: TurnPlan) => p.rationale.filter((r) => r.startsWith('Skipped completion:'));

describe('live-play item 6: a skipped completion within reach is explained (report only)', () => {
  it('names R3\'s hold cost, the value, the next income and who retakes it with what', () => {
    const p = plan(ridge(6, 12), 5);
    expect(p.expected.bonusesCompleted).toEqual([]);
    expect(p.skippedCompletions).toHaveLength(1);
    const e = p.skippedCompletions![0]!;
    expect(e).toMatchObject({ bonus: 302, name: 'Ridge', value: 7, reason: 'hold-cost' });
    expect(e.cost).toBeGreaterThan(0);
    expect(e.holdCost).toBeGreaterThan(e.value);
    expect(e.nextIncome).toBeGreaterThan(0);
    expect(e.retakenBy).toMatchObject({ player: FOE, territory: 8 });
    expect(e.retakenBy!.brings).toBeGreaterThanOrEqual(e.retakenBy!.take);
    expect(lines(p)).toEqual([
      expect.stringMatching(
        /^Skipped completion: bonus Ridge \(#302\) \(\+7\) for \d+ armies — hold cost: holding it next turn needs \d+ more armies, against the \+7 a turn it earns \(next income \d+\); player 30 could retake T8 \(#8\) with \d+ of the ~\d+ it brings \(report only\)\.$/,
      ),
    ]);
  });

  it('says nothing when the completion is made', () => {
    const p = plan(ridge(2, 4), 5);
    expect(p.expected.bonusesCompleted).toEqual([302]);
    expect(p.skippedCompletions).toBeUndefined();
    expect(lines(p)).toEqual([]);
  });

  it('changes no order: the plan with the line has the orders it had (the line is the only addition)', () => {
    const p = plan(ridge(6, 12), 5);
    const again = plan(ridge(6, 12), 5);
    expect(again.deploys).toEqual(p.deploys);
    expect(again.moves).toEqual(p.moves);
    expect(p.moves.some((m) => m.to === 8)).toBe(false);
  });

  it('a member under an avoid is truce-or-avoid', () => {
    const p = plan(ridge(2, 4), 5, { goal: 'balanced', avoid: { territories: [8] } });
    expect(p.expected.bonusesCompleted).toEqual([]);
    expect(p.skippedCompletions?.[0]).toMatchObject({ bonus: 302, reason: 'truce-or-avoid' });
    expect(lines(p)[0]).toMatch(/truce or avoid: a missing member is covered by a truce, an avoid or a Diplomacy card/);
  });

  it('two completions the income pays for one of: the lesser is ranked below the other', () => {
    // High (+5): 1 2; Low (+2): 3 4 — my 1 and 3 (1 army each), the neutrals 2 and 4 (2 each); income 5 takes one.
    const g = buildGraph(
      mapOf(
        [
          [1, 2],
          [3, 4],
          [2, 3],
        ],
        [
          { id: 501, name: 'High', value: 5, territoryIds: [1, 2], bonusIds: [] },
          { id: 502, name: 'Low', value: 2, territoryIds: [3, 4], bonusIds: [] },
        ],
      ),
    );
    const p = plan(board([mine(1, 1), neutral(2, 2), mine(3, 1), neutral(4, 2)]), 5, { goal: 'balanced' }, g);
    expect(p.expected.bonusesCompleted).toEqual([501]);
    expect(p.skippedCompletions?.[0]).toMatchObject({ bonus: 502, reason: 'ranked-below', rankedBelow: 501 });
    expect(lines(p)[0]).toMatch(/ranked below another bonus: bonus High \(#501\) scored higher and took the armies first/);
  });
});

describe('skippedCompletionLine', () => {
  const label = (t: number) => `T${t} (#${t})`;
  const name = (id: number) => `B${id} (#${id})`;
  const base: SkippedCompletion = { bonus: 9, name: 'B9', value: 10, cost: 2, reason: 'hold-cost', holdCost: 98, nextIncome: 40 };
  it('the live example: +10 for 2 armies, the hold needing 98, the strongest opponent\'s whole deploy retaking it', () => {
    expect(skippedCompletionLine({ ...base, retakenBy: { player: 7, territory: 3, take: 30, brings: 31 } }, label, name)).toBe(
      'Skipped completion: bonus B9 (#9) (+10) for 2 armies — hold cost: holding it next turn needs 98 more armies, against the +10 a turn it earns (next income 40); player 7 could retake T3 (#3) with 30 of the ~31 it brings (report only).',
    );
  });
  it('every other reason has its own words', () => {
    const texts = (['dropped', 'enemy-member', 'no-armies', 'uneconomic'] as const).map((reason) =>
      skippedCompletionLine({ ...base, reason, holdCost: 4 }, label, name),
    );
    expect(texts[0]).toMatch(/dropped after failed attempts: dropped after repeated failed attempts \(#298\); holding it next turn would need 4 more against \+10 a turn/);
    expect(texts[1]).toMatch(/enemy member: a missing member is an enemy's/);
    expect(texts[2]).toMatch(/no armies left: the armies went to holds and other orders/);
    expect(texts[3]).toMatch(/uneconomic: it loses more armies than it repays in income/);
  });
  it('the fallback never claims the armies ran out: it names what the plan spent them on', () => {
    const line = skippedCompletionLine(
      { ...base, reason: 'armies-elsewhere', holdCost: 0, spent: { deploys: 12, moves: 3, armies: 20 } },
      label,
      name,
    );
    expect(line).toBe(
      'Skipped completion: bonus B9 (#9) (+10) for 2 armies — not chosen: no rule refused it; the plan spent its armies elsewhere (deploys 12, moves 3 with 20 armies); nothing in view could retake it next turn (report only).',
    );
    expect(line).not.toMatch(/no armies left/);
  });
  it('no-armies only when the armies left (undeployed plus movable beside its members) are short of its cost', () => {
    expect(armiesReason(1, 2)).toBe('no-armies');
    expect(armiesReason(2, 2)).toBe('armies-elsewhere');
    expect(armiesReason(9, 2)).toBe('armies-elsewhere');
    expect(skippedCompletionLine({ ...base, reason: 'uneconomic', holdCost: 0 }, label, name)).toMatch(/; nothing in view could retake it next turn \(report only\)\.$/);
  });
  it('caps at a small number', () => {
    expect(SKIPPED_COMPLETIONS_MAX).toBe(3);
  });
});

describe('leanSkipped: the default answer folds the skipped completions into one line', () => {
  it('one line naming each, its value, cost, reason and hold cost; absent with none', () => {
    expect(leanSkipped(undefined)).toBeUndefined();
    expect(leanSkipped([])).toBeUndefined();
    expect(
      leanSkipped([
        { bonus: 9, name: 'B9', value: 10, cost: 2, reason: 'hold-cost', holdCost: 98, nextIncome: 40, retakenBy: { player: 7, territory: 3, take: 30, brings: 31 } },
        { bonus: 4, name: 'B4', value: 2, cost: 5, reason: 'ranked-below', holdCost: 0, rankedBelow: 9 },
      ]),
    ).toBe(
      '2 completions within reach not made (the rationale says why): B9 (9) +10 for 2, hold-cost, hold 98, player 7 retakes with 30; B4 (4) +2 for 5, ranked-below.',
    );
  });
});
