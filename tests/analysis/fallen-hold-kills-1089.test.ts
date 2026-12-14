// Issue #1089: what a hold of mine killed as it fell was read as the attacker's deploy. My orders say how many
// defenders stood there, so the tracker adds what they killed back to the attacker's armies. That is right while the
// stacks that attacked are in view (the board shows their shrink, and the kills cancel it), and wrong once they are
// hidden: losing the hold took my sight of them, no shrink was read, and the dead became new income (a lost
// free-for-all read 348 from a player who deployed 203). The survivors were already charged to those stacks
// (arrivals, #271); now the kills are too, as far as the stacks reach.
// Synthetic maps and made-up ids.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { type MyOrders, type SeenDeploys, trackOpponents } from '../../src/analysis/opponents.js';
import type { PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

const ME = 10;
const A = 20;
const enemy = (territoryId: number, armies: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId: A }, armies });

// My T1 is beside player A's T2 and T3 and my T4. A's T5 is beside my T4, so it stays in view. T6 is fog, in a bonus
// large enough that the could-earn cap never decides.
const ids = [1, 2, 3, 4, 5, 6];
const edges: [number, number][] = [
  [1, 2],
  [1, 3],
  [1, 4],
  [4, 5],
  [2, 6],
  [3, 6],
];
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: ids.map((id) => ({
    id,
    name: `T${id}`,
    connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
  })),
  bonuses: [{ id: 901, name: 'B901', value: 900, territoryIds: [6], bonusIds: [] }],
  distributionModes: [],
};
const g = buildGraph(map);
const S: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true, baseIncome: 5 };
/** 110 deployed on T1 beside the 300 standing there: 410 defenders, who kill 287 (one of them priced at the guard). */
const orders: MyOrders = { deploys: [{ territoryId: 1, armies: 110 }], moves: [], sent: [], cards: [] };
const KILLS = 286;
/** What the board reading prices the capture at: the one army I may have left there (#123). */
const GUARD_KILL = 1;

const before = (t2: number, t3: number) => board([mine(1, 300), enemy(2, t2), enemy(3, t3), mine(4, 50), enemy(5, 20), fogged(6)]);
const fell = (...sources: TerritoryState[]) => board([enemy(1, 250), ...sources, mine(4, 50), enemy(5, 20), fogged(6)]);
const read = (b: BoardState, a: BoardState, seenDeploys?: SeenDeploys[]) =>
  trackOpponents(
    g,
    [
      { turn: 7, board: b, orders, ...(seenDeploys ? { seenDeploys } : {}) },
      { turn: 8, board: a },
    ],
    ME,
    S,
  ).find((t) => t.playerId === A)!;

describe('what a fallen hold of mine killed is charged to the stacks that left view (#1089)', () => {
  it('stacks that held the survivors and the dead: no deploy is proven', () => {
    const t = read(before(400, 200), fell(fogged(2), fogged(3)));
    const turn = t.turns[0]!;
    expect(turn.arrivals).toBe(250);
    expect(turn.absorbed).toBe(KILLS);
    expect(turn.measured).toBe(0);
    expect(turn.low).toBe(GUARD_KILL);
    expect(turn.observed).toBe(GUARD_KILL);
    expect(t.income).toBe(5);
  });

  it('had those stacks stayed put, the dead were deployed: the high reading keeps them', () => {
    const turn = read(before(400, 200), fell(fogged(2), fogged(3))).turns[0]!;
    expect(turn.high).toBeGreaterThanOrEqual(250 + KILLS);
  });

  it('its deploy orders in view set the reading', () => {
    const t = read(before(400, 200), fell(fogged(2), fogged(3)), [{ playerId: A, armies: 203, card: 0, plays: 0 }]);
    expect(t.turns[0]).toMatchObject({ low: 203, observed: 203, ordersFloor: 203 });
    expect(t.income).toBe(203);
  });

  it('only as far as they reach: the survivors first, then the dead, the rest a deploy', () => {
    // 199 + 99 could move: 250 survived, so 48 of the dead came from them and 238 can only be new.
    const turn = read(before(200, 100), fell(fogged(2), fogged(3))).turns[0]!;
    expect(turn.absorbed).toBe(48);
    expect(turn.measured).toBe(KILLS - 48);
    expect(turn.low).toBe(KILLS - 48 + GUARD_KILL);
  });

  // The stacks answer for each army once, over every capture of the turn (review of #1090).
  describe('several captures share the stacks that left view', () => {
    const graphOf = (links: [number, number][]) => {
      const at = [...new Set(links.flat())].sort((a, b) => a - b);
      return buildGraph({
        ...map,
        territories: at.map((id) => ({ id, name: `T${id}`, connectedTo: links.filter((l) => l.includes(id)).map(([a, b]) => (a === id ? b : a)) })),
        bonuses: [{ id: 901, name: 'B901', value: 2000, territoryIds: [9], bonusIds: [] }],
      });
    };
    const none: MyOrders = { deploys: [], moves: [], sent: [], cards: [] };
    const readOn = (links: [number, number][], b: BoardState, a: BoardState) =>
      trackOpponents(graphOf(links), [{ turn: 7, board: b, orders: none }, { turn: 8, board: a }], ME, S).find((t) => t.playerId === A)!.turns[0]!;
    // A's T3 is beside T1 and T2; its T5 stays in view beside my T4.
    const shared: [number, number][] = [[1, 3], [2, 3], [1, 4], [2, 4], [4, 5], [3, 9]];

    it.each([
      [501, 420],
      [701, 220],
      [921, 2], // all of it explained, but for the guard kill each capture is priced at
    ])('two holds of mine fall to one stack of %i: %i proven', (stack, proven) => {
      // 250 stand on each and each killed 210: 920 needed.
      const turn = readOn(
        shared,
        board([mine(1, 300), mine(2, 300), enemy(3, stack), mine(4, 50), enemy(5, 20), fogged(9)]),
        board([enemy(1, 250), enemy(2, 250), fogged(3), mine(4, 50), enemy(5, 20), fogged(9)]),
      );
      expect(turn.low).toBe(proven);
      expect(turn.observed).toBe(proven);
    });

    it('a neutral it took as well uses the stack up too', () => {
      // 200 + 210 for my hold, 250 + 70 for the neutral, less the 500 that could move.
      const neutral: TerritoryState = { territoryId: 2, owner: { kind: 'neutral' }, armies: 100 };
      const turn = readOn(
        shared,
        board([mine(1, 300), neutral, enemy(3, 501), mine(4, 50), enemy(5, 20), fogged(9)]),
        board([enemy(1, 200), enemy(2, 250), fogged(3), mine(4, 50), enemy(5, 20), fogged(9)]),
      );
      expect(turn.low).toBe(230);
    });

    it('a source in view pays for the survivors first, so the hidden one is free for the dead', () => {
      // 300 moved out of T2 in view and 200 out of T3: 500 for the 460 needed.
      const turn = readOn(
        [[1, 2], [1, 3], [1, 4], [2, 4], [4, 5], [3, 9]],
        board([mine(1, 300), enemy(2, 301), enemy(3, 201), mine(4, 50), enemy(5, 20), fogged(9)]),
        board([enemy(1, 250), enemy(2, 1), fogged(3), mine(4, 50), enemy(5, 20), fogged(9)]),
      );
      expect(turn.low).toBe(0);
      expect(turn.observed).toBe(0);
    });
  });

  it('a stack still in view shows its own shrink: every kill counts, as before', () => {
    const turn = read(before(400, 200), fell(enemy(2, 1), enemy(3, 1))).turns[0]!;
    expect(turn.absorbed).toBeUndefined();
    expect(turn.measured).toBe(KILLS);
  });

  it('no note says the capture was priced at the guard when my orders measured it', () => {
    const measured = read(before(400, 200), fell(fogged(2), fogged(3)));
    expect(measured.notes.join('\n')).toContain('#1089');
    expect(measured.notes.join('\n')).not.toMatch(/priced at/);
  });
});
