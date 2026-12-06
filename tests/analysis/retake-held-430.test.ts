// #430: a member of a bonus I held in full last turn (`previousBoard`), now an opponent's, is a bonus
// target in every format under `balanced` — not only for the 1v1 strike stack — when every missing
// member is in view and beside mine, their capture costs together are at most RETAKE_VALUE_TURNS (5) ×
// the bonus's value (owner decision of 2026-11-22) — behind (the profile's standing), at most 1 × it, a
// retake that repays within a turn (#661). Stronger holds still fund first: the
// retake is a completion in rule 4a's greedy step, ranked as one. Synthetic map, made-up ids.
//
//   9 ─ 1 ─ 2 ─ 3 ─ 4        Fen (+5): 1, 2, 3 — I held all three last turn; player 20 took 3
//                            4 player 20's stack behind it; 9 a far neutral of no bonus
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { planTurn, type PlanInput, type TurnPlan } from '../../src/analysis/planner.js';
import { RETAKE_BEHIND_VALUE_TURNS, RETAKE_VALUE_TURNS } from '../../src/analysis/plan/targets.js';
import type { GameMap } from '../../src/normalize.js';
import { board, mine, neutral, noCheapCompletions } from './helpers.js';

const ME = 10;
const A = 20;
const B = 30;
const FEN = 501;

const held = (territoryId: number, armies: number, playerId: number): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId },
  armies,
});

const edges: [number, number][] = [
  [9, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
];
const map = (value = 5): GameMap => ({
  id: 1,
  name: 'Retake',
  territories: [1, 2, 3, 4, 5, 9].map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
  })),
  bonuses: [{ id: FEN, name: 'Fen', value, territoryIds: [1, 2, 3], bonusIds: [] }],
  distributionModes: [],
});

/** This turn: player 20 took 3 from me (2 there), its 4 and player 30's 5 behind. */
const now = (a3 = 2, a4 = 4): BoardState => board([mine(1, 3), mine(2, 8), held(3, a3, A), held(4, a4, A), held(5, 4, B), neutral(9, 6)]);
/** Last turn: Fen all mine. */
const before = (): BoardState => board([mine(1, 3), mine(2, 6), mine(3, 3), held(4, 6, A), held(5, 4, B), neutral(9, 6)]);

function input(over: Partial<PlanInput> = {}, value = 5): PlanInput {
  return {
    graph: buildGraph(map(value)),
    board: now(),
    previousBoard: before(),
    me: ME,
    income: 8,
    settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
    game: { players: [ME, A, B].map((id) => ({ id, state: 'Playing' })), turn: 12 },
    turn: 12,
    options: { goal: 'balanced', minWinChance: 1 },
    ...over,
  };
}
const attacksOn = (p: TurnPlan, t: number) => p.moves.filter((m) => m.kind === 'attack' && m.to === t);
const said = (p: TurnPlan) => p.rationale.join('\n');

describe('#430: retake a lost held-bonus member', () => {
  it('an FFA: the member taken from a bonus I held last turn is retaken, completing it again', () => {
    const p = planTurn(input());
    expect(p.profile.format).toBe('ffa');
    expect(attacksOn(p, 3)).toHaveLength(1);
    expect(p.expected.bonusesCompleted).toContain(FEN);
    expect(said(p)).toMatch(/Retake T3 \(#3\): .*Fen.*held in full last turn.*\(#430\)/);
  });

  it('no previous board, or a bonus I did not hold in full last turn: no retake (an enemy member stays no target)', () => {
    // #954 off: T3 would otherwise be a cheap completion (it repays within a turn), held last turn or not.
    expect(attacksOn(planTurn(noCheapCompletions(input({ previousBoard: undefined }))), 3)).toEqual([]);
    const notHeld = board([mine(1, 3), mine(2, 6), held(3, 2, A), held(4, 6, A), held(5, 4, B), neutral(9, 6)]);
    expect(attacksOn(planTurn(noCheapCompletions(input({ previousBoard: notHeld }))), 3)).toEqual([]);
  });

  it('a retake costing more than RETAKE_VALUE_TURNS × the value is not made (5×, not PAYBACK_TURNS 10×)', () => {
    expect(RETAKE_VALUE_TURNS).toBe(5);
    // +1: 5 armies at most. 3 on 4 costs 6 to take: within 10× (the draft's cap), over 5×.
    const p = planTurn(input({ board: now(4) }, 1));
    expect(attacksOn(p, 3)).toEqual([]);
    expect(said(p)).not.toMatch(/#430/);
    // +2: 10 at most, so the same 6 is retaken.
    expect(said(planTurn(input({ board: now(4) }, 2)))).toMatch(/Retake T3 \(#3\): .*for 6 armies \(at most 5 × its value\)/);
  });

  it('behind (the profile standing): no retake costing more than RETAKE_BEHIND_VALUE_TURNS × the value', () => {
    expect(RETAKE_BEHIND_VALUE_TURNS).toBe(1);
    // Player 20 earns far more than my 8 (a visible stack and a big tracked deploy): standing behind.
    // 4 on T3 costs 6 to take: within 5 × the +5, over 1 ×.
    const p = planTurn(
      input({ board: now(4), income: 3, deployEstimates: [{ playerId: A, estimate: 20 }, { playerId: B, estimate: 5 }] } as Partial<PlanInput>),
    );
    expect(p.profile.standing).toBe('behind');
    expect(attacksOn(p, 3)).toEqual([]);
    expect(said(p)).not.toMatch(/#430/);
  });

  it('#661: behind, a cheap retake (at most 1 × the value) is still made — it repays within a turn', () => {
    // 2 on T3 costs 4 for the +5: the turn's own income back by next turn.
    const p = planTurn(input({ income: 3, deployEstimates: [{ playerId: A, estimate: 20 }, { playerId: B, estimate: 5 }] } as Partial<PlanInput>));
    expect(p.profile.standing).toBe('behind');
    expect(attacksOn(p, 3)).toHaveLength(1);
    expect(p.expected.bonusesCompleted).toContain(FEN);
    expect(said(p)).toMatch(/Retake T3 \(#3\): .*Fen.*held in full last turn.*behind, only a retake that repays within a turn.*\(#430, #661\)/);
  });

  it('#661: a 1v1, behind, the opponent breaks my +4 and leaves 1 army: my neighbour retakes it', () => {
    // The issue's shape: income 19 against ~24, a member of my +4 taken and left on 1, my
    // neighbour beside it with armies to spare; my other border faces the opponent's stack.
    //   1 ─ 2 ─ 3      Horn (+4): 1, 2, 3 — player 20 took 3, left 1 there
    //       │   │
    //       5 ─ 4 ─ 6 ─ 7   4, 6, 7 player 20's; 5 mine, a border facing its stack on 4
    //   8 ─ 1              8 a neutral of no bonus: something else to capture, so rule 4e's fallback does not run
    const hornEdges: [number, number][] = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 2], [4, 6], [6, 7], [8, 1]];
    const hornMap: GameMap = {
      id: 2,
      name: 'Horn',
      territories: [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({
        id,
        name: `T${id}`,
        connectedTo: hornEdges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
      })),
      bonuses: [{ id: 601, name: 'Horn', value: 4, territoryIds: [1, 2, 3], bonusIds: [] }],
      distributionModes: [],
    };
    const nowB = board([mine(1, 2), mine(2, 4), held(3, 1, A), held(4, 12, A), mine(5, 10), held(6, 5, A), held(7, 5, A), neutral(8, 1)]);
    const beforeB = board([mine(1, 2), mine(2, 4), mine(3, 3), held(4, 10, A), mine(5, 10), held(6, 5, A), held(7, 5, A), neutral(8, 1)]);
    const p = planTurn({
      graph: buildGraph(hornMap),
      board: nowB,
      previousBoard: beforeB,
      me: ME,
      income: 19,
      settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
      game: { players: [ME, A].map((id) => ({ id, state: 'Playing' })), turn: 15 },
      turn: 15,
      deployEstimates: [{ playerId: A, estimate: 24 }],
      options: { goal: 'balanced', minWinChance: 1 },
    } as PlanInput);
    expect(p.profile.format).toBe('1v1');
    expect(p.profile.standing).toBe('behind');
    expect(attacksOn(p, 3)).toHaveLength(1);
    expect(p.expected.bonusesCompleted).toContain(601);
    expect(said(p)).not.toMatch(/T3 \(#3\)[^\n]*breaks no bonus/);
  });

  it('starves no stronger hold: a held +10 whose border needs the turn is funded first, the retake waits', () => {
    // Big (+10) is T6 alone, mine, beside player 30's 5: holding it takes the deploy the retake would use.
    const big: GameMap = {
      ...map(),
      territories: [...map().territories.map((t) => (t.id === 5 ? { ...t, connectedTo: [...t.connectedTo, 6] } : t)), { id: 6, name: 'T6', connectedTo: [5] }],
      bonuses: [...map().bonuses, { id: 502, name: 'Big', value: 10, territoryIds: [6], bonusIds: [] }],
    };
    // T1 and T2 stand on 1 each: the retake needs deploys the hold takes.
    const thin = (t: TerritoryState) => (t.territoryId === 1 || t.territoryId === 2 ? mine(t.territoryId, 1) : t);
    const withBig = (b: BoardState) => board([...b.territories.map((t) => (t.territoryId === 5 ? held(5, 7, B) : thin(t))), mine(6, 2)]);
    const p = planTurn(input({ graph: buildGraph(big), board: withBig(now()), previousBoard: withBig(before()) }));
    expect(said(p)).toMatch(/Retake T3 \(#3\)/);
    expect(p.deploys.filter((d) => d.territoryId === 6).reduce((n, d) => n + d.armies, 0)).toBeGreaterThanOrEqual(7);
    expect(attacksOn(p, 3)).toEqual([]);
  });

  it('not under `expand` or `defend`: those goals take no enemy territory', () => {
    expect(attacksOn(planTurn(input({ options: { goal: 'expand', minWinChance: 1 } })), 3)).toEqual([]);
    expect(attacksOn(planTurn(input({ options: { goal: 'defend', minWinChance: 1 } })), 3)).toEqual([]);
  });
});
