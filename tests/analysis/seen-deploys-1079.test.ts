// #1079: an opponent's deploy orders in view add up to a floor on what it deployed that turn, whatever the boards read:
// armies that read as walking out of the fog were deploys when its own orders say so. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { createTracker, incomeJumpText, trackOpponents, type SeenDeploys, type TurnBoard } from '../../src/analysis/opponents.js';
import { enemyDeployEstimates, type PlannerSettings } from '../../src/analysis/planner.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine } from './helpers.js';

const ME = 10;
const ENEMY = 20;
const foe = (territoryId: number, armies: number, playerId: number): TerritoryState => ({ territoryId, owner: { kind: 'player', playerId }, armies });
const STD: PlannerSettings = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };
const edges: [number, number][] = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [1, 11]];
// The enemy's T3–T5 in view, the fog behind them; a fogged +60 bonus on T8 it could hold: it could earn 65.
const map: GameMap = {
  id: 1,
  name: 'Synthetic',
  territories: [1, 2, 3, 4, 5, 6, 7, 8, 9, 11].map((id) => ({ id, name: `T${id}`, connectedTo: edges.filter((e) => e.includes(id)).map(([a, b]) => (a === id ? b : a)) })),
  bonuses: [
    { id: 901, name: 'B901', value: 3, territoryIds: [1, 2], bonusIds: [] },
    { id: 907, name: 'B907', value: 60, territoryIds: [8], bonusIds: [] },
  ],
  distributionModes: [],
};
const g = buildGraph(map);
const at = (t3: number, t4 = 2, t5 = 2): BoardState =>
  board([mine(1, 5), mine(2, 5), foe(3, t3, ENEMY), foe(4, t4, ENEMY), foe(5, t5, ENEMY), fogged(6), fogged(7), fogged(8), fogged(9), fogged(11)]);
const seen = (armies: number, over: Partial<SeenDeploys> = {}): SeenDeploys[] => [{ playerId: ENEMY, armies, card: 0, plays: 0, ...over }];
const on = (turn: number, b: BoardState, s?: SeenDeploys[]): TurnBoard => ({ turn, board: b, ...(s ? { seenDeploys: s } : {}) });
const trackOf = (boards: TurnBoard[]) => trackOpponents(g, boards, ME, STD).find((t) => t.playerId === ENEMY)!;

describe('deploy orders in view are a floor on the observed deploy (#1079)', () => {
  // T5 beside the fog grows by 50 on turn 5: read as a stack walking in, but for its orders.
  const quiet = [on(3, at(5)), on(4, at(10))];
  const without = trackOf([...quiet, on(5, at(15)), on(6, at(15, 2, 52))]);
  const withOrders = trackOf([...quiet, on(5, at(15), seen(50)), on(6, at(15, 2, 52))]);

  it('raises the observed deploy, the raw and the low reading; without the orders the turn reads low', () => {
    expect(without.turns.at(-1)!.observed).toBeLessThan(50);
    expect(withOrders.turns.at(-1)).toMatchObject({ from: 5, observed: 50, raw: 50, low: 50, ordersFloor: 50 });
    expect(withOrders.turns.at(-1)!.high).toBeGreaterThanOrEqual(50);
    expect(withOrders.income).toBe(50);
  });
  it('is only a floor: a higher reading of the boards stands', () => {
    const t = trackOf([on(3, at(5), seen(2)), on(4, at(10))]);
    expect(t.turns[0]).toMatchObject({ observed: 5, raw: 5, ordersFloor: 2 });
  });
  it('never reads more than it could earn', () => {
    const x = trackOf([...quiet, on(5, at(15), seen(90)), on(6, at(15, 2, 92))]).turns.at(-1)!;
    expect(x).toMatchObject({ raw: 90, observed: x.cap });
    expect(x.cap).toBeLessThan(90);
  });
  it('leaves the card armies out', () => {
    const x = trackOf([...quiet, on(5, at(15), seen(50, { card: 12, plays: 1 })), on(6, at(15, 2, 52))]).turns.at(-1)!;
    expect(x.ordersFloor).toBe(38);
    expect(trackOf([on(3, at(5), seen(5, { card: 12, plays: 1 })), on(4, at(10))]).turns[0]).not.toHaveProperty('ordersFloor');
  });
  it("another player's orders, or none, change nothing", () => {
    const boards = [...quiet, on(5, at(15)), on(6, at(15, 2, 52))];
    const other = boards.map((b) => ({ ...b, seenDeploys: [{ playerId: 99, armies: 50, card: 0, plays: 0 }] }));
    expect(trackOf(other)).toEqual(without);
    expect(trackOf(boards.map((b) => ({ ...b, seenDeploys: [] })))).toEqual(without);
  });
  it('confirms the income it reaches: a later turn that shows less does not take it back', () => {
    const later = [on(7, at(16, 2, 52)), on(8, at(17, 2, 52)), on(9, at(18, 2, 52)), on(10, at(19, 2, 52))];
    expect(trackOf([...quiet, on(5, at(15), seen(50)), on(6, at(15, 2, 52)), ...later]).income).toBe(50);
  });
  it('says so in the notes, with what was left out for a card', () => {
    const note = (s: SeenDeploys[]) => trackOf([...quiet, on(5, at(15), s), on(6, at(15, 2, 52))]).notes.filter((n) => n.includes('#1079')).join('\n');
    expect(note(seen(50))).toContain('Turn 5: its deploy orders in view add up to 50');
    expect(note(seen(50))).not.toContain('card');
    expect(note(seen(50, { card: 12, plays: 1 }))).toContain('less 12 for the Reinforcement card it played');
    expect(note(seen(50, { card: 12, hidden: true }))).toContain('less 12 for a Reinforcement card it may have played out of sight');
    // A progressive card: the most it can be worth.
    expect(note(seen(50, { card: 12, plays: 1, upTo: true }))).toContain('less up to 12 for the Reinforcement card it played');
    expect(withOrders.notes.join()).toContain('#1079');
    // A floor the boards already passed set nothing.
    expect(trackOf([on(3, at(5), seen(2)), on(4, at(10))]).notes.join()).not.toContain('#1079');
  });
  it('settles the jump: confirmed by its orders, never old armies revealed', () => {
    const j = withOrders.incomeJump!;
    expect(j).toMatchObject({ turn: 5, observed: 50, verdict: 'supported', ordered: 50 });
    const text = incomeJumpText(j, withOrders.income!, withOrders.turns.slice(0, -1));
    expect(text).toContain('confirmed — its deploy orders in view come to 50 from income; do not lower it');
    expect(text).not.toMatch(/not confirmed|revealed|banked;/);
  });
  it('an allowance for a hidden card is not proof: two cards could have been played out of sight', () => {
    const t = trackOf([...quiet, on(5, at(15), seen(50, { card: 12, hidden: true })), on(6, at(15, 2, 52))]);
    expect(t.incomeJump).toMatchObject({ ordered: 38, orderedHidden: true });
    const text = incomeJumpText(t.incomeJump!, t.income!, t.turns.slice(0, -1));
    expect(text).toContain('kept — its deploy orders in view come to 38 from income, unless it played two or more cards out of sight');
    expect(text).not.toMatch(/confirmed|do not lower/);
    // Every card in view: the wording stays.
    expect(withOrders.incomeJump).not.toHaveProperty('orderedHidden');
  });
  it('a tracker fed one board at a time reads the same', () => {
    const boards = [...quiet, on(5, at(15), seen(50)), on(6, at(15, 2, 52), seen(7)), on(7, at(16, 2, 52))];
    const tracker = createTracker(g, ME, STD);
    boards.forEach((b, i) => {
      tracker.add(b);
      expect(tracker.tracks()).toEqual(trackOpponents(g, boards.slice(0, i + 1), ME, STD));
    });
  });
});

describe('a card play in a turn its orders floor (#1079, #427)', () => {
  it('takes the card off once: never below the floor, which already leaves it out', () => {
    // Turn 5: 50 deployed, 12 of them a card seen played; the floor is 38.
    const boards = [on(3, at(5)), on(4, at(10)), on(5, at(15), seen(50, { card: 12, plays: 1 })), on(6, at(15, 2, 52))];
    const tracks = trackOpponents(g, boards, ME, STD);
    const est = enemyDeployEstimates(g, boards[3]!.board, ME, STD, undefined, tracks, undefined, {
      turn: 6,
      fog: 'Foggy',
      reinforcement: { firstTurn: 4, armies: 12, turnsPerCard: 3 },
      plays: { read: [3, 4, 5], plays: [{ player: ENEMY, turn: 5 }] },
    }).find((e) => e.playerId === ENEMY)!;
    expect(tracks[0]!.income).toBe(38);
    expect(est.estimate).toBeGreaterThanOrEqual(38);
  });
});
