// A conceded border keeps its armies when the expected attack cannot take it (live: 446 armies withdrawn
// from a territory facing 8 enemy armies, conceded on a speculative #164 lost stack, with Order Priority
// advised for it). Synthetic map; every id and name is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { OpponentTrack } from '../../src/analysis/opponents.js';
import { armiesToTake } from '../../src/analysis/combat.js';
import { planTurn, type PlannerSettings, type TurnPlan } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';

const ME = 10;
const FOE = 20;
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const WITHDRAWS = 'withdraws from a conceded border';

function makeMap(bonuses: [number, number, number[]][] = []): GameMap {
  // 1 (my stack) borders 2 (the enemy), 3 (fog) and 4 (mine); 4 borders the neutral 5.
  const edges: [number, number][] = [[1, 2], [1, 3], [1, 4], [4, 5]];
  return {
    id: 1,
    name: 'Holdfast',
    territories: [1, 2, 3, 4, 5].map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}
const foe = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });

function track(lostStacks: OpponentTrack['lostStacks'], topUp?: number): OpponentTrack {
  const income = 5;
  const turn = { from: 0, to: 1, observed: income, raw: income, cap: income, counted: [], captured: [], fromFog: [], reveals: [], visibleIncome: income, earned: income, net: 0, losses: 0, fogArmies: 0, measured: 0, broken: [], brokenValue: 0, low: income, high: income, reinforced: [], grewFromFog: [], emptied: [], combat: 0 };
  return {
    playerId: FOE,
    firstSeen: 1,
    lastTurn: 3,
    turns: [
      { ...turn, from: 1, to: 2 },
      { ...turn, from: 2, to: 3 },
    ],
    base: income,
    bonusIncome: 0,
    visibleIncome: income,
    income,
    incomeTurns: [1, 2],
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
    lostStacks,
    ...(topUp === undefined ? {} : { topUp }),
  };
}

const out = (p: TurnPlan, from: number) => p.moves.filter((m) => m.from === from && m.reason === WITHDRAWS);

describe('a conceded border keeps its armies when the expected attack cannot take it', () => {
  it('my 446 beside an enemy 8, conceded on a lost stack of 800 beside the fog: kept, no Order Priority', () => {
    const g = buildGraph(makeMap());
    const now = board([mine(1, 446), foe(2, 8), fogged(3), mine(4, 5), neutral(5, 2)]);
    const plan = planTurn({
      graph: g,
      board: now,
      me: ME,
      income: 10,
      settings: STD,
      turn: 4,
      game: { turn: 4 },
      tracks: [track([{ territoryId: 3, turn: 3, armies: 800 }])],
      options: { holdsOrderPriority: true },
    });
    // The lost stack makes the worst case take it: conceded.
    expect(plan.conceded).toContain(1);
    expect(out(plan, 1)).toEqual([]);
    expect(plan.cardAdvice).not.toBe('order-priority');
    expect(plan.rationale.join('\n')).toMatch(/Keep the \d+ movable armies on T1 \(#1\) \(not withdrawn\): it is conceded on the worst case, but the expected ~12 attack \(the stacks in view \+ its whole deploy estimate\) cannot take it: its 446 armies need 743 to take\./);
  });

  it('control: a 3-stack beside 40 still withdraws', () => {
    const g = buildGraph(makeMap());
    const now = board([mine(1, 3), foe(2, 40), neutral(3, 2), mine(4, 5), neutral(5, 2)]);
    const plan = planTurn({ graph: g, board: now, me: ME, income: 5, settings: STD, turn: 4, game: { turn: 4 }, options: { holdsOrderPriority: true } });
    expect(plan.conceded).toContain(1);
    expect(out(plan, 1)).toEqual([expect.objectContaining({ from: 1, to: 4, kind: 'transfer' })]);
  });

  it('a border of a fully held bonus keeps its #59 judgement and line', () => {
    const g = buildGraph(makeMap([[101, 3, [1, 4]]]));
    const now = board([mine(1, 446), foe(2, 8), fogged(3), mine(4, 5), neutral(5, 2)]);
    const plan = planTurn({
      graph: g,
      board: now,
      me: ME,
      income: 10,
      settings: STD,
      turn: 4,
      game: { turn: 4 },
      tracks: [track([{ territoryId: 3, turn: 3, armies: 800 }])],
      options: { holdsOrderPriority: true },
    });
    expect(out(plan, 1)).toEqual([]);
    expect(plan.cardAdvice).not.toBe('order-priority');
    expect(plan.rationale.join('\n')).toMatch(/T1 \(#1\) \(not withdrawn\): it is a border of held bonus B101/);
  });

  it('a border conceded on a visible Multi-Attack chain still withdraws: the chain is part of the expected attack', () => {
    // 5 ─ 1 ─ 2 ─ 3 ─ 4: my 2 (6 armies) touches no enemy stack, but the enemy's 40 on 4 can take the
    // neutral 3 and go on into 2 in one turn.
    const edges: [number, number][] = [[5, 1], [1, 2], [2, 3], [3, 4]];
    const map: GameMap = {
      id: 1,
      name: 'Chainway',
      territories: [1, 2, 3, 4, 5].map((id) => ({
        id,
        name: `T${id}`,
        connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
      })),
      bonuses: [],
      distributionModes: [],
    };
    const plan = planTurn({
      graph: buildGraph(map),
      board: board([mine(1, 3), mine(2, 6), neutral(3, 1), foe(4, 40), neutral(5, 2)]),
      me: ME,
      income: 3,
      settings: { ...STD, multiAttack: true },
      options: { enemyDeploy: 4, holdsOrderPriority: true },
    });
    expect(plan.conceded).toContain(2);
    expect(out(plan, 2)).toEqual([expect.objectContaining({ from: 2, to: 1, armies: 5, kind: 'transfer' })]);
    expect(plan.rationale.join('\n')).not.toMatch(/T2 \(#2\) \(not withdrawn\)/);
  });

  it("a border other than the opponent's most valuable one is kept only if it holds against its whole deploy too", () => {
    // 5 - 4 - 1 - 2, 1 - 3 (fog), 4 - 6 - 7: my 1 (12 armies) faces the opponent's 20 on 2 and a lost
    // stack of 800 beside the fog on 3; my 6 (+5 bonus B101) faces its 2 on 7, so 6 is its most valuable
    // border and #603 sizes 1 at its stack alone. 19 movable cannot take 12 (it needs 20), but 19 + its ~5
    // deploy can: 1 falls to the expected attack and withdraws.
    expect(armiesToTake(12, { offensiveKillRate: 60, defensiveKillRate: 70 })).toBe(20);
    const edges: [number, number][] = [[1, 2], [1, 3], [1, 4], [4, 5], [4, 6], [6, 7]];
    const map: GameMap = {
      id: 1,
      name: 'Twofront',
      territories: [1, 2, 3, 4, 5, 6, 7].map((id) => ({
        id,
        name: `T${id}`,
        connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
      })),
      bonuses: [{ id: 101, name: 'B101', value: 5, territoryIds: [6], bonusIds: [] }],
      distributionModes: [],
    };
    const plan = planTurn({
      graph: buildGraph(map),
      board: board([mine(1, 12), foe(2, 20), fogged(3), mine(4, 5), neutral(5, 2), mine(6, 5), foe(7, 2)]),
      me: ME,
      income: 5,
      settings: STD,
      turn: 5,
      game: { turn: 5 },
      tracks: [track([{ territoryId: 3, turn: 4, armies: 800 }], 0)],
      options: { holdsOrderPriority: true },
    });
    expect(plan.rationale.join('\n')).toMatch(/full deploy is sized only on its most valuable border, T6 \(#6\)/);
    expect(plan.conceded).toContain(1);
    expect(out(plan, 1)).toEqual([expect.objectContaining({ from: 1, to: 4, kind: 'transfer' })]);
    expect(plan.rationale.join('\n')).not.toMatch(/T1 \(#1\) \(not withdrawn\)/);
  });

  it('in a team game a kept border must hold against the enemy team combined', () => {
    // 2v2: my teammate 11 holds 7; the enemy team is 20 and 21. My 1 (20 armies) faces 20's 20 on 2 and
    // 21's 20 on 6, plus a lost stack of 800 beside the fog on 3. Either one alone (19 + its ~5 deploy)
    // cannot take 20 armies; the two together can, so 1 falls to the expected attack and withdraws.
    const take = armiesToTake(20, { offensiveKillRate: 60, defensiveKillRate: 70 })!;
    expect(take).toBeGreaterThan(24);
    expect(take).toBeLessThanOrEqual(48);
    const edges: [number, number][] = [[1, 2], [1, 3], [1, 4], [1, 6], [4, 5], [5, 7]];
    const map: GameMap = {
      id: 1,
      name: 'Pairs',
      territories: [1, 2, 3, 4, 5, 6, 7].map((id) => ({
        id,
        name: `T${id}`,
        connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
      })),
      bonuses: [],
      distributionModes: [],
    };
    const other = (territoryId: number, armies: number, playerId: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });
    const plan = planTurn({
      graph: buildGraph(map),
      board: board([mine(1, 20), foe(2, 20), fogged(3), mine(4, 5), neutral(5, 2), other(6, 20, 21), other(7, 3, 11)]),
      me: ME,
      income: 5,
      settings: STD,
      turn: 5,
      game: {
        turn: 5,
        players: [
          { id: ME, team: 0 },
          { id: 11, team: 0 },
          { id: FOE, team: 1 },
          { id: 21, team: 1 },
        ],
      },
      tracks: [track([{ territoryId: 3, turn: 4, armies: 800 }])],
      options: { holdsOrderPriority: true },
    });
    expect(plan.conceded).toContain(1);
    expect(out(plan, 1)).toEqual([expect.objectContaining({ from: 1, to: 4, kind: 'transfer' })]);
    expect(plan.rationale.join('\n')).not.toMatch(/T1 \(#1\) \(not withdrawn\)/);
  });
});
