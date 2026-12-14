import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import type { LeaderRead } from '../../src/analysis/leader-read.js';
import { gameOutlook, type GameOutlook } from '../../src/analysis/outlook.js';
import { planTurn } from '../../src/analysis/planner.js';
import type { TurnBoard } from '../../src/analysis/opponents.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral } from './helpers.js';
import { loggedPlanIncomes, type DecisionLog } from '../../src/decision-log.js';
import { planIncomesFor } from '../../src/tools/turn.js';

// #753: the logged outlook read `even` while the plan's own income estimates put the leader at 2–5× my income
// (a 6-seat free-for-all: 1632–2001 against my 306–367). The outlook judged incomes on its own tracker alone; given
// the plan's estimates (`planIncomes`, by turn and opponent) it reads them as a floor on its estimate, so the two
// agree. And a run whose leans are behind and unknown reads unknown, never even.

const ME = 10;
const FOE = 20;

/** T1–T8 in a line; bonus 1 = T1–T3 (+5), bonus 2 = T6–T8 (+15), bonus 3 = T4 alone (+2). */
const map: GameMap = {
  id: 1,
  name: 'Line',
  territories: Array.from({ length: 8 }, (_, i) => i + 1).map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 8),
  })),
  bonuses: [
    { id: 1, name: 'West', value: 5, territoryIds: [1, 2, 3], bonusIds: [] },
    { id: 2, name: 'East', value: 15, territoryIds: [6, 7, 8], bonusIds: [] },
    { id: 3, name: 'Middle', value: 2, territoryIds: [4], bonusIds: [] },
  ],
  distributionModes: [],
};
const foe = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: FOE }, armies });
const game = { players: [{ id: ME }, { id: FOE }] };
/** Me on T1–T2 (income 5); the foe in view on T4 (+2) and T6, T7–T8 fogged: it visibly earns 7, and could earn 22. */
const b = () => board([mine(1, 10), mine(2, 10), neutral(3, 2), foe(4, 10), neutral(5, 2), foe(6, 10), fogged(7), fogged(8)]);
/** The same with T3 mine too: my income 10 (bonus 1), above the foe's 7. */
const bWest = () => board([mine(1, 10), mine(2, 10), mine(3, 2), foe(4, 10), neutral(5, 2), foe(6, 10), fogged(7), fogged(8)]);
const boards = (): TurnBoard[] => [4, 5, 6].map((turn) => ({ turn, board: b() }));
const plans = (figure: number, ts = [4, 5, 6]) => new Map(ts.map((t) => [t, new Map([[FOE, figure]])]));

describe("the outlook reads the plan's own income estimates (#753)", () => {
  it('reads even on its own tracker at 5 against 7', () => {
    const o = gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game });
    const inc = o.turns.at(-1)!.income!;
    expect(inc.mine).toBe(5);
    expect(inc.theirs.estimate).toBe(7);
    expect(inc.lean).toBe('even');
    expect(o.lean).toBeUndefined();
  });

  it("reads behind once the plan's estimate puts the leader at twice my income or more", () => {
    const o = gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game, planIncomes: plans(20) });
    const inc = o.turns.at(-1)!.income!;
    expect(inc.theirs.estimate).toBe(20);
    expect(inc.planned).toBe(true);
    expect(inc.lean).toBe('behind');
    expect(o.state).toBe('even');
    expect(o.lean).toBe('behind');
    expect(o.basis).toMatch(/the plan's own estimate/);
  });

  it('never reads past what the opponent could earn, nor below its own figure on a lower plan estimate', () => {
    const high = gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game, planIncomes: plans(500) });
    expect(high.turns.at(-1)!.income!.theirs.estimate).toBe(22);
    const low = gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game, planIncomes: plans(3) });
    expect(low.turns.at(-1)!.income!.theirs.estimate).toBe(7);
    expect(low.turns.at(-1)!.income!.planned).toBeUndefined();
  });

  it("keeps the calibrated-only rule: a plan figure above a tracked figure that does not have me under it reads unknown", () => {
    const o = gameOutlook({
      graph: buildGraph(map),
      me: ME,
      boards: [
        { turn: 4, board: bWest() },
        { turn: 5, board: b() },
        { turn: 6, board: b() },
      ],
      game,
      planIncomes: plans(20),
    });
    expect(o.turns.map((t) => t.income!.lean)).toEqual(['unknown', 'behind', 'behind']);
    // Behind and unknown: not even. The run reads unknown (no turn read even, none ahead).
    expect(o.state).toBe('even');
    expect(o.lean).toBe('unknown');
  });

  it('a run with an even turn in it still reads even', () => {
    // Turn 4 has no plan figure: 5 against the tracked 7 reads even there.
    const o = gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game, planIncomes: plans(20, [5, 6]) });
    expect(o.turns.map((t) => t.income!.lean)).toEqual(['even', 'behind', 'behind']);
    expect(o.lean).toBeUndefined();
  });

  it("report-only: the plan's orders are the same whatever the outlook's lean", () => {
    const g = buildGraph(map);
    const plan = (outlook: Pick<GameOutlook, 'state' | 'turns'>) =>
      planTurn({
        graph: g,
        board: b(),
        me: ME,
        income: 5,
        settings: { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true },
        game: { players: game.players, turn: 6 },
        options: { adapt: true, outlook },
      });
    const without = gameOutlook({ graph: g, me: ME, boards: boards(), game });
    const withPlan = gameOutlook({ graph: g, me: ME, boards: boards(), game, planIncomes: plans(20) });
    expect(withPlan.state).toBe(without.state);
    const a = plan(without);
    const c = plan(withPlan);
    expect({ deploys: c.deploys, moves: c.moves, rationale: c.rationale }).toEqual({ deploys: a.deploys, moves: a.moves, rationale: a.rationale });
  });
});

describe('the plan incomes warapp_plan_turn passes the outlook (#753)', () => {
  it("reads every logged turn's estimates before this turn, card armies out, and this turn's own", () => {
    const stages = (card: number) => ({ visible: 5, observed: null, tracked: null, prior: null, stated: null, blend: null, thin: null, known: null, card });
    const est = (player: number, estimate: number, card = 0) => ({ player, estimate, source: 'tracked', coverage: 0.4, thin: true, stages: stages(card) });
    const log = {
      turns: {
        '3': {},
        '4': { decision: { estimates: [est(FOE, 30, 5)] } },
        '5': { decision: { estimates: [est(FOE, 40)] } },
        '6': { decision: { estimates: [est(FOE, 99)] } },
      },
    } as unknown as Pick<DecisionLog, 'turns'>;
    const flat = (m: Map<number, Map<number, number>>) => [...m].map(([t, x]) => [t, [...x]]);
    expect(flat(loggedPlanIncomes(log))).toEqual([
      [4, [[FOE, 25]]],
      [5, [[FOE, 40]]],
      [6, [[FOE, 99]]],
    ]);
    // This turn (6) is the plan's own, not an earlier plan of it the log kept.
    const now = planIncomesFor(log, 6, [{ playerId: FOE, estimate: 52, card: { armies: 2, due: 0 } }]);
    expect(flat(now)).toEqual([
      [4, [[FOE, 25]]],
      [5, [[FOE, 40]]],
      [6, [[FOE, 50]]],
    ]);
    expect(planIncomesFor(undefined, 6, []).size).toBe(0);
  });
});

// #1089: the surrender line judges against the highest estimate; when who leads cannot be told it says so. Text only.
describe('the surrender line and the leader read (#1089)', () => {
  const read = (over: Partial<LeaderRead> = {}): LeaderRead => ({
    tier: 'leads', playerId: FOE, income: 20, floor: 7, outOfView: [], inView: [[FOE, 2], [30, 1]], hiddenShare: 0.2, seats: 4, budget: null, sum: 30, overBudget: false, why: [], ...over,
  });
  const at = (leaderRead?: LeaderRead | null) => gameOutlook({ graph: buildGraph(map), me: ME, boards: boards(), game, planIncomes: plans(22), ...(leaderRead !== undefined ? { leaderRead } : {}) });
  const strip = ({ basis: _b, surrenderLine, leader: _l, ...o }: GameOutlook) => ({ ...o, surrenderLine: { ...surrenderLine, advice: '' } });

  it('names the highest estimate, and says when the leader cannot be told; every figure and count stays', () => {
    const plain = at();
    expect(plain.surrenderLine).toBeDefined();
    expect(plain).not.toHaveProperty('leader');
    expect(at(null).surrenderLine!.advice).toBe(plain.surrenderLine!.advice);
    const sure = at(read());
    expect(sure.surrenderLine!.advice).toContain("the highest estimate, player 20's ~22");
    expect(sure.surrenderLine!.advice).not.toContain('cannot be told');
    expect(sure.leader).toEqual({ tier: 'leads', player: FOE });
    const unknown = at(read({ tier: 'unknown', outOfView: [40], why: ['out-of-view'] }));
    expect(unknown.surrenderLine!.advice).toContain('Which opponent leads on income cannot be told: 1 of 3 opponents has no estimate.');
    expect(unknown.basis).toContain('against the highest estimate, player 20, at');
    expect(unknown.leader).toEqual({ tier: 'unknown', player: FOE });
    // Another player is the plan's highest: the judged one is not called that (a large game judges the near ones).
    const other = at(read({ playerId: 30 }));
    expect(`${other.surrenderLine!.advice} ${other.basis}`).not.toContain('the highest estimate');
    expect(other.surrenderLine!.advice).toContain("The plan's highest income estimate is player 30's, not this player's.");
    for (const o of [sure, unknown, other]) expect(strip(o)).toEqual(strip(plain));
  });
});
