// Known to move first, only my first order runs before the opponent's first (the zigzag: my 1st,
// its 1st and 2nd, my 2nd, …). A withdrawal into a border is on time only when it is that first
// order: a second withdrawal (into the same border or another), or any withdrawal behind a strike,
// a kill or my commander's walk, lands after the opponent's first two attacks, so a hold must not
// count it. Every map, id and name here is made up.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { lateArrivals } from '../../src/analysis/plan/holds.js';
import { planTurn, type PlanInput, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { PlannedMove } from '../../src/analysis/plan/shared.js';
import { newPlanState, type PlanCtx } from '../../src/analysis/plan/state.js';
import { stressPlan } from '../../src/analysis/stress.js';
import type { GameMap } from '../../src/normalize.js';
import { board as boardOf } from './helpers.js';

const WITHDRAWS = 'withdraws from a conceded border';
const move = (from: number, to: number, armies: number, kind: 'attack' | 'transfer', reason: string, extra = {}): PlannedMove =>
  ({ from, to, armies, kind, reason, ...extra }) as PlannedMove;
const territories = new Map<number, TerritoryState>([[50, { territoryId: 50, owner: { kind: 'player', playerId: 20 }, armies: 3 }]]);
const ctx = (movesFirst?: boolean) =>
  ({ opts: movesFirst === undefined ? {} : { movesFirst }, territories }) as unknown as PlanCtx;

describe('lateArrivals: known to move first, only the withdrawal in my first slot is on time', () => {
  it('two withdrawals into one border: the smaller (my second order) is late', () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(2, 7, 3, 'transfer', WITHDRAWS));
    ps.incoming.set(7, 8);
    expect(lateArrivals(ctx(true), ps, 7)).toBe(3);
  });

  it('withdrawals into two borders: the first is on time, the other late', () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(2, 8, 3, 'transfer', WITHDRAWS));
    ps.incoming.set(7, 5);
    ps.incoming.set(8, 3);
    expect(lateArrivals(ctx(true), ps, 7)).toBe(0);
    expect(lateArrivals(ctx(true), ps, 8)).toBe(3);
  });

  it("a kill takes my first slot: every withdrawal is late", () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(9, 50, 6, 'attack', 'finishes player 20 off'));
    ps.incoming.set(7, 5);
    ps.firstSlot = { conceded: new Set([1]), finishedOff: new Set([20]), strikes: new Set(), struck: new Set() };
    expect(lateArrivals(ctx(true), ps, 7)).toBe(5);
  });

  it("a strike on a commander takes my first slot: every withdrawal is late", () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(9, 50, 12, 'attack', 'strikes a commander'));
    ps.incoming.set(7, 5);
    ps.firstSlot = { conceded: new Set([1]), finishedOff: new Set(), strikes: new Set([50]), struck: new Set([20]) };
    expect(lateArrivals(ctx(true), ps, 7)).toBe(5);
  });

  it("my commander's walk that must go first takes my first slot", () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(4, 6, 0, 'transfer', 'walks my commander', { commander: true }));
    ps.incoming.set(7, 5);
    ps.commanderWalkFirst = true;
    expect(lateArrivals(ctx(true), ps, 7)).toBe(5);
  });

  it('a larger move out of a conceded border takes my first slot', () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(2, 40, 9, 'attack', 'advances a bonus out of conceded T2'));
    ps.incoming.set(7, 5);
    ps.firstSlot = { conceded: new Set([1, 2]), finishedOff: new Set(), strikes: new Set(), struck: new Set() };
    expect(lateArrivals(ctx(true), ps, 7)).toBe(5);
  });

  it('unchanged when the first mover is not known: every withdrawal is late', () => {
    const ps = newPlanState();
    ps.moves.push(move(1, 7, 5, 'transfer', WITHDRAWS), move(2, 7, 3, 'transfer', WITHDRAWS));
    ps.incoming.set(7, 8);
    expect(lateArrivals(ctx(), ps, 7)).toBe(8);
  });
});

// The planner: worse-order-reserve-215's board (two copies, ids +100 for the second). Conceded T1
// withdraws 26 into T3 (my first order) and conceded T101 withdraws 7 into T103, which faces player
// 20's 20-stack (~23 with its deploy of 3). Moving first, the 7 land after player 20's first two
// attacks, so T103 needs 11 deployed whoever moves first; counted as on time, it got none and fell.
const ME = 10;
const FOE = 20;
const RATES: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: false };
const EDGES: [number, number][] = [
  [1, 2], [1, 3], [3, 6], [3, 4], [4, 5], [5, 7], [6, 8], [2, 8], [7, 9], [6, 9], [7, 10], [10, 11], [11, 8],
];
const BONUSES: [number, number, number[]][] = [
  [1, 1, [3, 4]],
  [2, 3, [5, 7]],
  [3, 5, [2, 8]],
  [4, 4, [10, 11]],
];
const IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const both = <T>(f: (k: number) => T[]): T[] => [...f(0), ...f(100)];
const edges = both((k) => EDGES.map(([a, b]) => [a + k, b + k] as [number, number]));
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: both((k) =>
    IDS.map((i) => {
      const id = i + k;
      return { id, name: `T${id}`, connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)) };
    }),
  ),
  bonuses: both((k) =>
    BONUSES.map(([id, value, ts]) => ({ id: id + k, name: `B${id + k}`, value: k && id === 1 ? 3 : value, territoryIds: ts.map((t) => t + k), bonusIds: [] })),
  ),
  distributionModes: [],
};
const graph = buildGraph(map);
const at = (territoryId: number, armies: number, who: number | 'neutral'): TerritoryState =>
  who === 'neutral' ? { territoryId, owner: { kind: 'neutral' }, armies } : { territoryId, owner: { kind: 'player', playerId: who }, armies };
const field: BoardState = boardOf(
  both((k) => [
    at(1 + k, k ? 8 : 27, ME),
    at(2 + k, 60, FOE),
    at(3 + k, k ? 4 : 10, ME),
    at(4 + k, 1, 'neutral'),
    at(5 + k, 6, ME),
    at(6 + k, k ? 20 : 28, FOE),
    at(7 + k, 10, ME),
    at(8 + k, 4, FOE),
    at(9 + k, 3, ME),
    at(10 + k, 2, FOE),
    at(11 + k, 2, FOE),
  ]),
);
const input = (income: number): PlanInput => ({
  graph,
  board: field,
  me: ME,
  income,
  settings: RATES,
  game: { players: [{ id: ME }, { id: FOE }], turn: 10 },
  options: { enemyDeploy: 3, movesFirst: true },
});
const deployedOn = (p: TurnPlan, id: number) => p.deploys.filter((d) => d.territoryId === id).reduce((n, d) => n + d.armies, 0);
const lostIfIMoveFirst = (p: TurnPlan) =>
  stressPlan({
    graph,
    board: field,
    me: ME,
    deploys: p.deploys,
    moves: p.moves,
    opponents: [{ id: FOE, deploy: 3 }],
    settings: RATES,
    firstMover: 'me',
    lookAhead: false,
  }).replies.flatMap((r) => r.lost);

describe('the planner, known to move first: a second withdrawal is not counted toward a hold', () => {
  it('holds T103, whose withdrawal is my second order, with its own deploy', () => {
    // 4 of the leftover as a member of B101 (completed this turn), then 7 for the late withdrawal.
    const p = planTurn(input(20));
    expect(p.moves[0]).toMatchObject({ from: 1, to: 3, armies: 26 });
    expect(p.moves.some((m) => m.from === 101 && m.to === 103 && m.reason === WITHDRAWS)).toBe(true);
    expect(deployedOn(p, 103)).toBe(11);
    expect(p.rationale.join('\n')).toMatch(
      /Deploy 7 to T103 \(#103\) so it holds \(protects \+3\): I move first, but the 7 withdrawn into it come after my first order, so they land after player 20's first attack/,
    );
    expect(lostIfIMoveFirst(p)).not.toContain(103);
    // T3's withdrawal is my first order: it lands in time, so T3 needs no deploy and no warning.
    expect(deployedOn(p, 3)).toBe(0);
    expect(lostIfIMoveFirst(p)).not.toContain(3);
    expect(p.warnings.join('\n')).not.toMatch(/T3 \(#3\) holds only if/);
  });

  it('names a border whose hold rests on a withdrawal that is not my first order', () => {
    // Income 16: after the captures' 3 on T7 the 13 left cannot pay T103's 11 and T107's 3, so the
    // 7 T103 needs for its late withdrawal are not deployed: the warning says it holds only if that
    // withdrawal went first.
    const p = planTurn(input(16));
    expect(p.warnings.join('\n')).toMatch(
      /T103 \(#103\) holds only if my first order is the 7 from T101 \(#101\): 7 of its armies are withdrawn into it this turn, and I move first, so only my first order runs before player 20's first attack \(~23\)\./,
    );
    expect(p.warnings.join('\n')).not.toMatch(/T3 \(#3\) holds only if/);
  });

  it('sizes the late withdrawal before reviving a conceded border', () => {
    // Income 23: moving first, T103 falls whoever moves first without its 7, exactly as conceded
    // T109 does, so the revival no longer goes ahead of it: T103 (protects +3) gets its 4 + 7 and
    // T109 (protects +0), which would need 12 more, stays conceded.
    const p = planTurn(input(23));
    expect(deployedOn(p, 103)).toBe(11);
    expect(deployedOn(p, 109)).toBe(0);
    expect(lostIfIMoveFirst(p)).not.toContain(103);
    expect(p.warnings.join('\n')).not.toMatch(/T103 \(#103\) holds only if/);
    expect(p.rationale.join('\n')).not.toMatch(/Hold T109 \(#109\) after all/);
  });

  it('holds T103 at every income from 17 to 26 when I move first', () => {
    // Below 17 the leftover cannot pay T103's 11 (plus T7's 3 and T107's 3 the captures take).
    const falls = [];
    for (let income = 17; income <= 26; income++)
      if (lostIfIMoveFirst(planTurn(input(income))).includes(103)) falls.push(income);
    expect(falls).toEqual([]);
  });

  it('unchanged when the first mover is not known: the revival still goes first', () => {
    const p = planTurn({ ...input(23), options: { enemyDeploy: 3 } });
    expect(p.rationale.join('\n')).toMatch(/Hold T109 \(#109\) after all/);
  });
});
