// A conceded border keeps its armies when the expected attack cannot take it (live: 446 armies withdrawn
// from a territory facing 8 enemy armies, conceded on a speculative #164 lost stack, with Order Priority
// advised for it). Synthetic map; every id and name is made up.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { OpponentTrack } from '../../src/analysis/opponents.js';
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

function track(lostStacks: OpponentTrack['lostStacks']): OpponentTrack {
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
    expect(plan.rationale.join('\n')).toMatch(/Keep the \d+ movable armies on T1 \(#1\) \(not withdrawn\): it is conceded on the worst case, but the expected ~12 attack \(the stacks in view \+ deploy estimate\) cannot take it: its 446 armies need 743 to take\./);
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
});
