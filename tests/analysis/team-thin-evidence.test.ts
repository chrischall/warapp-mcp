// Thin evidence in a team game. Synthetic map, made-up ids only.
// In a team game no fog prior applies, so thin evidence's upper bound fell to the most an opponent could
// earn: its base plus every positive bonus no other player visibly holds — under team fog nearly the whole
// map's bonuses, never shared among the enemy seats. A 3v3 read one opponent tracked at 13 at ~342 (range
// 13–3248, 40% of its frontier read), and #753 carried that plan figure into the outlook as a floor.
// Now: (1) in a team game thin evidence's upper bound is an even share, among the enemy seats still playing,
// of what the board hides (priorCap's shape), bonuses another player visibly holds part of left out;
// (2) a plan estimate resting on thin evidence with no prior (weight > 0) is no floor for the outlook, in any
// format, unless the team share bounds it.
// A free-for-all and a 1v1 are unchanged.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { ObservedTurn, OpponentTrack } from '../../src/analysis/opponents.js';
import { enemyDeployEstimates, planEnemyEstimates, planTurn, type PlannerSettings } from '../../src/analysis/planner.js';
import { estimateStages, loggedPlanIncomes, type DecisionLog } from '../../src/decision-log.js';
import { planIncomesFor } from '../../src/tools/turn.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const MATE1 = 11;
const MATE2 = 12;
const A = 20;
const B = 21;
const C = 22;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true, baseIncome: 5 };

function makeMap(ids: number[], edges: [number, number][], bonuses: [number, number, number[]][]): GameMap {
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}

const owned = (territoryId: number, armies: number, playerId: number): TerritoryState => ({
  territoryId,
  owner: { kind: 'player', playerId },
  armies,
});

function track(playerId: number, income: number, share: number): OpponentTrack {
  const end = 9;
  const readings = [income, income, income, income];
  const list: ObservedTurn[] = readings.map((r, i) => ({
    from: end - readings.length + i,
    to: end - readings.length + i + 1,
    observed: r,
    raw: r,
    cap: 2000,
    counted: [],
    captured: [],
    fromFog: [],
    reveals: [],
    visibleIncome: 5,
    earned: r,
    net: 0,
    losses: 0,
    fogArmies: 0,
    measured: 0,
    broken: [],
    brokenValue: 0,
    low: r,
    high: r,
    reinforced: [],
    grewFromFog: [],
    emptied: [],
    combat: 0,
    coverage: { inView: Math.round(share * 10), frontier: 10, share, hiddenBonuses: 0 },
  }));
  return {
    playerId,
    firstSeen: 1,
    lastTurn: end,
    turns: list,
    base: 5,
    bonusIncome: 0,
    visibleIncome: 5,
    income,
    incomeTurns: list.slice(-3).map((x) => x.from),
    observedRange: { min: income, max: income },
    incomeMethod: 'max-observed',
    incomeLowered: 0,
    unexplained: 0,
    inferred: null,
    visible: 1,
    turnsUnseen: 0,
    turnsUnseenAtLeast: false,
    earnedAtLeast: null,
    warnings: [],
    notes: [],
  };
}

// My T1–T4 in a line, my teammates' T7 and T8 beside them. Opponent A's T5 sits beside my T4 and the
// fogged T40; its teammate B's T6 beside my T1 and the fogged T48. T40–T63 are fogged: six +20 bonuses
// of four territories each — but B visibly holds T6, a member of bonus 906, so that one is out for A.
const fogIds = Array.from({ length: 24 }, (_, i) => 40 + i);
const ids = [1, 2, 3, 4, 5, 6, 7, 8, 30, ...fogIds];
const edges: [number, number][] = [
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 40],
  [5, 30],
  [1, 6],
  [6, 48],
  [2, 7],
  [3, 8],
  ...fogIds.slice(1).map((t): [number, number] => [t - 1, t]),
];
const bonuses: [number, number, number[]][] = [
  [901, 3, [1, 2]],
  [902, 20, [40, 41, 42, 43]],
  [903, 20, [44, 45, 46, 47]],
  [904, 20, [48, 49, 50, 51]],
  [905, 20, [52, 53, 54, 55]],
  [907, 20, [56, 57, 58, 59]],
  [906, 20, [60, 61, 62, 6]],
];
const g = buildGraph(makeMap(ids, edges, bonuses));
const fog = fogIds.map((t) => fogged(t));
const s: BoardState = board([
  mine(1, 20),
  mine(2, 3),
  mine(3, 3),
  mine(4, 20),
  owned(5, 15, A),
  owned(6, 15, B),
  owned(7, 5, MATE1),
  owned(8, 5, MATE2),
  neutral(30, 2),
  ...fog,
]);
const threeVsThree = [
  { id: ME, team: 0 },
  { id: MATE1, team: 0 },
  { id: MATE2, team: 0 },
  { id: A, team: 1 },
  { id: B, team: 1 },
  { id: C, team: 1 },
];
const est = (players: { id: number; team?: number; state?: string }[], share = 0.4, extra: { symmetricStart?: boolean } = {}) =>
  planEnemyEstimates({
    graph: g,
    board: s,
    me: ME,
    income: 13,
    settings: STD,
    game: { players, turn: 9, symmetricStart: extra.symmetricStart ?? true },
    turn: 9,
    tracks: [track(A, 13, share)],
  }).estimates.find((e) => e.playerId === A)!;

// A could earn its base 5 plus the five +20 bonuses nobody else visibly holds: 105. Shared evenly among the
// three enemy seats still playing: 5 + ceil(100 / 3) = 39.
const COULD_EARN = 5 + 100;
const EVEN_SHARE = 5 + Math.ceil(100 / 3);

describe('thin evidence in a team game is capped at an even share of the hidden board', () => {
  it('3v3, tracked 13 from 40% of its frontier: the upper bound is the even share, the estimate near the track', () => {
    const e = est(threeVsThree);
    expect(e.couldEarn).toBe(COULD_EARN);
    expect(e.prior).toBeNull();
    // Lower 13, upper 39: midpoint 13 + 13 = 26; weight 1 − 0.4 / 0.5 = 0.2 → 13 + ceil(0.2 × 13) = 16.
    expect(e.thinEvidence).toMatchObject({ lower: 13, upper: EVEN_SHARE, midpoint: 26, toward: 13, figure: 16, teamShare: { seats: 3, cap: EVEN_SHARE } });
    expect(e.thinEvidence!.upper).toBeLessThan(COULD_EARN);
    expect(e.estimate).toBe(16);
  });

  it('a bonus a visible teammate of the opponent holds part of never counts toward its upper bound', () => {
    // Bonus 906 (+20) has B's T6 in it: with it, the even share would be 5 + ceil(120 / 3) = 45.
    expect(est(threeVsThree).thinEvidence!.upper).toBe(EVEN_SHARE);
  });

  it('only enemy seats still playing share it: an eliminated enemy leaves two', () => {
    const players = threeVsThree.map((p) => (p.id === C ? { ...p, state: 'Eliminated' } : p));
    const e = est(players);
    expect(e.thinEvidence).toMatchObject({ upper: 5 + Math.ceil(100 / 2), teamShare: { seats: 2 } });
  });

  it('the plan warning names the even share as the upper bound', () => {
    const p = planTurn({
      graph: g,
      board: s,
      me: ME,
      income: 13,
      settings: STD,
      turn: 9,
      game: { players: threeVsThree, turn: 9, symmetricStart: true },
      tracks: [track(A, 13, 0.4)],
      options: { adapt: true, sureStrikes: false },
    });
    expect(p.warnings.join('\n')).toMatch(
      new RegExp(`Enemy deploy estimate for player ${A}: ~16 \\(thin evidence: .*the upper bound ~${EVEN_SHARE} \\(an even share among the 3 enemy seats still playing of what the board hides, in a team game\\)`),
    );
  });
});

describe('free-for-all and 1v1 are unchanged', () => {
  it('a free-for-all with no prior (uneven start) still tops thin evidence at what it could earn', () => {
    const ffa = [{ id: ME }, { id: MATE1 }, { id: MATE2 }, { id: A }, { id: B }, { id: C }];
    const e = est(ffa, 0.4, { symmetricStart: false });
    expect(e.prior).toBeNull();
    expect(e.thinEvidence).toMatchObject({ upper: COULD_EARN });
    expect(e.thinEvidence!.teamShare).toBeUndefined();
  });

  it('a 1v1 with no player list reads as before', () => {
    const one = board([mine(1, 20), mine(2, 3), mine(3, 3), mine(4, 20), owned(5, 15, A), neutral(6, 2), neutral(30, 2), ...fog]);
    const e = enemyDeployEstimates(g, one, ME, STD, undefined, [track(A, 13, 0.4)], { myIncome: 13 }).find((x) => x.playerId === A)!;
    // Prior 13 = the track: no range above it, and no team share.
    expect(e.thinEvidence?.teamShare).toBeUndefined();
    const none = enemyDeployEstimates(g, one, ME, STD, undefined, [track(A, 13, 0.4)]).find((x) => x.playerId === A)!;
    // No prior: couldEarn 5 + 100 (the neutral T6 keeps bonus 906 out): midpoint 13 + 46 = 59 → 13 + ceil(0.2 × 46) = 23.
    expect(none.thinEvidence).toMatchObject({ upper: COULD_EARN, midpoint: 59, figure: 23 });
    expect(none.thinEvidence!.teamShare).toBeUndefined();
  });
});

describe('#753: a thin, prior-less plan estimate is no floor for the outlook, unless the team share bounds it', () => {
  const one = board([mine(1, 20), mine(2, 3), mine(3, 3), mine(4, 20), owned(5, 15, A), neutral(6, 2), neutral(30, 2), ...fog]);
  const ffaPlayers = [{ id: ME }, { id: MATE1 }, { id: MATE2 }, { id: A }, { id: B }, { id: C }];
  const logOf = (estimates: { player: number; estimate: number; stages: unknown }[]) =>
    ({ turns: { '8': { decision: { estimates } } } }) as unknown as Pick<DecisionLog, 'turns'>;

  it('this turn: a team-share estimate still floors the outlook (the cap bounds it)', () => {
    const team = est(threeVsThree);
    expect(team.thinEvidence).toMatchObject({ prior: null, teamShare: { seats: 3 } });
    expect(team.thinEvidence!.weight).toBeGreaterThan(0);
    expect(planIncomesFor(undefined, 9, [team]).get(9)?.get(A)).toBe(team.estimate);
  });

  it('this turn: an uneven-start free-for-all estimate on thin evidence with no prior is no floor', () => {
    const ffa = est(ffaPlayers, 0.4, { symmetricStart: false });
    expect(ffa.thinEvidence).toMatchObject({ prior: null, upper: COULD_EARN });
    expect(ffa.thinEvidence!.teamShare).toBeUndefined();
    expect(planIncomesFor(undefined, 9, [ffa]).get(9)?.has(A)).toBe(false);
  });

  it('this turn: one with a prior is kept', () => {
    const withPrior = enemyDeployEstimates(g, one, ME, STD, undefined, [track(A, 13, 0.4)], { myIncome: 40 }).find((x) => x.playerId === A)!;
    expect(withPrior.thinEvidence!.prior).not.toBeNull();
    expect(planIncomesFor(undefined, 9, [withPrior]).get(9)?.get(A)).toBe(withPrior.estimate);
  });

  it('the logged turns: a team-share estimate is kept, a prior-less free-for-all one left out', () => {
    const team = estimateStages(est(threeVsThree));
    expect(team).toMatchObject({ prior: null, teamShare: EVEN_SHARE });
    expect(team.thinWeight).toBeCloseTo(0.2);
    const ffa = estimateStages(est(ffaPlayers, 0.4, { symmetricStart: false }));
    expect(ffa.teamShare).toBeUndefined();
    const read = loggedPlanIncomes(
      logOf([
        { player: A, estimate: 120, stages: team },
        { player: B, estimate: 300, stages: ffa },
        { player: C, estimate: 30, stages: { ...ffa, thin: null } },
      ]),
    );
    expect(read.get(8)?.get(A)).toBe(120);
    expect(read.get(8)?.has(B)).toBe(false);
    expect(read.get(8)?.get(C)).toBe(30);
  });
});
