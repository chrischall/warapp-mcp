import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { highestRead, leaderClaim, leaderFloor, leaderNote, leaderRead, leaderReadFor, leaderText, leaderUncertain, leaderView, loggedLeader, tierOf, type LeaderReadInput } from '../../src/analysis/leader-read.js';
import type { ObservedTurn, OpponentTrack } from '../../src/analysis/opponents.js';
import type { EnemyDeployEstimate } from '../../src/analysis/plan/shared.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, neutral } from './helpers.js';

// #1089, report only: which opponent leads on income, and how sure that is. Three tiers, measured on finished
// free-for-alls; the estimates themselves are not touched.

const ME = 1;

/** Twenty territories in a line; bonus n (+5 each) = four territories, 1-4, 5-8, 9-12, 13-16, 17-20; bonus 6 pays -3. */
const map: GameMap = {
  id: 1,
  name: 'Line',
  territories: Array.from({ length: 20 }, (_, i) => i + 1).map((id) => ({ id, name: `T${id}`, connectedTo: [id - 1, id + 1].filter((x) => x >= 1 && x <= 20) })),
  bonuses: [
    ...[0, 1, 2, 3, 4].map((n) => ({ id: n + 1, name: `B${n + 1}`, value: 5, territoryIds: [1, 2, 3, 4].map((k) => n * 4 + k), bonusIds: [] })),
    { id: 6, name: 'Cost', value: -3, territoryIds: [20], bonusIds: [] },
  ],
  distributionModes: [],
};
const graph = buildGraph(map);
const held = (id: number, playerId: number): TerritoryState => ({ territoryId: id, owner: { kind: 'player', playerId }, armies: 3 });
const est = (playerId: number, estimate: number, over: Partial<EnemyDeployEstimate> = {}): EnemyDeployEstimate =>
  ({ playerId, estimate, base: 5, bonusIncome: 0, source: 'visible', observed: null, tracked: null, prior: null, held: 1, ...over }) as EnemyDeployEstimate;
const turn = (from: number, over: Partial<ObservedTurn> = {}) => ({ from, low: 0, observed: 0, measured: 0, ...over }) as ObservedTurn;
const track = (playerId: number, turns: ObservedTurn[], incomeTurns = turns.map((t) => t.from)) => ({ playerId, turns, incomeTurns }) as OpponentTrack;

/** The first `shown` territories in view (T1 mine, then players 2.. one each, the rest neutral), the others fogged. */
const viewOf = (shown: number, players: readonly number[]) =>
  board(Array.from({ length: 20 }, (_, i) => i + 1).map((id) => (id > shown ? fogged(id) : id === 1 ? held(1, ME) : players[id - 2] !== undefined ? held(id, players[id - 2]!) : neutral(id, 2))));

const input = (over: Partial<LeaderReadInput> = {}): LeaderReadInput => ({
  graph,
  board: viewOf(15, [2, 3, 4]),
  me: ME,
  format: 'ffa',
  estimates: [est(2, 20), est(3, 12), est(4, 8)],
  playing: [2, 3, 4],
  seats: 4,
  tracks: [],
  settings: {},
  ...over,
});

describe('leaderRead: the tier (#1089)', () => {
  it('reads nothing outside a free-for-all, or with fewer than two opponents playing', () => {
    expect(leaderRead(input({ format: 'teams' }))).toBeNull();
    expect(leaderRead(input({ format: '1v1' }))).toBeNull();
    expect(leaderRead(input({ playing: [2], estimates: [est(2, 20)] }))).toBeNull();
  });

  it('leads: every opponent in view and under half the map hidden', () => {
    const r = leaderRead(input())!;
    expect(r).toMatchObject({ tier: 'leads', playerId: 2, income: 20, floor: 5, outOfView: [], hiddenShare: 0.25, why: [] });
  });

  it('exactly half hidden is not under half', () => {
    expect(leaderRead(input({ board: viewOf(10, [2, 3, 4]) }))!.tier).toBe('probably');
  });

  it('leads on a mostly hidden map of 3-6 seats when the proven floor covers every other income; one short is probably', () => {
    const b = viewOf(6, [2, 3, 4]);
    expect(leaderRead(input({ board: b, estimates: [est(2, 20, { bonusIncome: 7 }), est(3, 12), est(4, 8)] }))!.tier).toBe('leads');
    expect(leaderRead(input({ board: b, estimates: [est(2, 20, { bonusIncome: 6 }), est(3, 12), est(4, 8)] }))!.tier).toBe('probably');
  });

  it('never leads with 7 or more seats: what would be is probably', () => {
    expect(leaderRead(input({ seats: 7 }))!.tier).toBe('probably');
    expect(leaderRead(input({ seats: 6 }))!.tier).toBe('leads');
    // Over half hidden there, the floor proves nothing either.
    expect(leaderRead(input({ seats: 8, board: viewOf(8, [2, 3, 4]), estimates: [est(2, 20, { bonusIncome: 15 }), est(3, 12), est(4, 8)] }))).toMatchObject({
      tier: 'unknown',
      why: ['large-game-hidden'],
    });
  });

  it('unknown while an opponent still playing has no estimate', () => {
    const r = leaderRead(input({ playing: [2, 3, 4, 9, 5], seats: 6 }))!;
    expect(r).toMatchObject({ tier: 'unknown', playerId: 2, outOfView: [5, 9], why: ['out-of-view'] });
  });

  it("unknown when the top figure is the fog prior's, however much of the map shows; not when another's is", () => {
    const b = viewOf(6, [2, 3, 4]);
    expect(leaderRead(input({ board: b, estimates: [est(2, 20, { source: 'prior' }), est(3, 12)], playing: [2, 3] }))).toMatchObject({ tier: 'unknown', why: ['prior'] });
    expect(leaderRead(input({ board: b, estimates: [est(2, 20), est(3, 12, { source: 'prior' })], playing: [2, 3] }))!.tier).toBe('probably');
    expect(leaderRead(input({ estimates: [est(2, 20, { source: 'prior' }), est(3, 12), est(4, 8)] }))).toMatchObject({ tier: 'unknown', why: ['prior'] });
  });

  it('unknown with nobody named on a tie for first, or with no estimate at all', () => {
    expect(leaderRead(input({ estimates: [est(2, 20), est(3, 20), est(4, 8)] }))).toMatchObject({ tier: 'unknown', playerId: null, income: 20, floor: null, tied: [2, 3], why: ['tie'] });
    expect(leaderRead(input({ estimates: [] }))).toMatchObject({ tier: 'unknown', playerId: null, income: null, floor: null, outOfView: [2, 3, 4], why: ['out-of-view'] });
  });

  it('ranks on income: the card armies are left out', () => {
    const r = leaderRead(input({ estimates: [est(2, 20, { card: { armies: 10 } as never }), est(3, 12), est(4, 8)] }))!;
    expect(r).toMatchObject({ playerId: 3, income: 12, sum: 30 });
  });
});

describe('leaderRead: the proven floor', () => {
  it('is the visible income, or what its deploy orders in view prove over the income window; a capture or a repelled attack may be card armies', () => {
    expect(leaderFloor(est(2, 40, { bonusIncome: 9 }), undefined)).toBe(14);
    expect(leaderFloor(est(2, 40), track(2, [turn(4, { ordersFloor: 11 }), turn(5, { captureFloor: 17 }), turn(6, { repelledFloor: 13 })]))).toBe(11);
  });

  it('is never shown above the estimate: a proof from before a bonus broke is out of date', () => {
    const r = leaderRead(input({ tracks: [track(2, [turn(5, { ordersFloor: 90 })])] }))!;
    expect(r).toMatchObject({ income: 20, floor: 20 });
  });

  it("never reads the tracker's low, observed or measured figures, nor a turn outside the window", () => {
    expect(leaderFloor(est(2, 400), track(2, [turn(5, { low: 300, observed: 310, measured: 320, ordersFloor: 100 } as never)]))).toBe(100);
    expect(leaderFloor(est(2, 400), track(2, [turn(1, { ordersFloor: 90 }), turn(5, { ordersFloor: 30 })], [5]))).toBe(30);
  });
});

describe('leaderRead: what the board can pay', () => {
  it('sums the positive bonuses one opponent could still hold, and the base income of each with an estimate', () => {
    // Mine in bonus 1, players 2 and 3 in bonus 1 too; 5-15 neutral; 16-20 hidden. Bonus 5 (17-20) alone is open.
    const r = leaderRead(input({ estimates: [est(2, 20), est(3, 12)], playing: [2, 3] }))!;
    expect(r).toMatchObject({ budget: 5 + 2 * 5, sum: 32, overBudget: true });
  });

  it('leaves out a bonus two players share, and keeps one a single opponent shows', () => {
    const b = board(
      map.territories.map(({ id }) => (id === 1 ? held(1, ME) : id === 5 ? held(5, 2) : id === 9 ? held(9, 2) : id === 10 ? held(10, 3) : id === 13 ? neutral(13, 2) : fogged(id))),
    );
    // 1 mine, 13 neutral, 9/10 two players: bonuses 2 (one opponent) and 5 (all hidden) stay.
    expect(leaderRead(input({ board: b, estimates: [est(2, 8), est(3, 6)], playing: [2, 3] }))).toMatchObject({ budget: 10 + 10, sum: 14, overBudget: false });
  });

  it('is not judged with per-territory income, or when every owner shows', () => {
    expect(leaderRead(input({ settings: { bonusArmyPer: 3 } }))!.budget).toBeNull();
    expect(leaderRead(input({ board: viewOf(20, [2, 3, 4]) }))).toMatchObject({ budget: null, overBudget: false });
  });
});

describe('leaderView (#1089)', () => {
  it('carries the read, who is in view fewest first, and its line', () => {
    const b = board(map.territories.map(({ id }) => (id === 1 ? held(1, ME) : id <= 4 ? held(id, 2) : id === 5 ? held(5, 3) : id <= 7 ? held(id, 4) : id <= 15 ? neutral(id, 2) : fogged(id))));
    const v = leaderView(leaderRead(input({ board: b, playing: [2, 3, 4, 7] }))!);
    expect(v).toMatchObject({ tier: 'unknown', player: 2, income: 20, floor: 5, outOfView: { count: 1, ids: [7] }, inView: { count: 3, players: [[3, 1], [4, 2], [2, 3]] }, why: ['out-of-view'] });
    expect(Object.keys(v)[0]).toBe('tier');
    expect(v.text).toBe(leaderText(leaderRead(input({ board: b, playing: [2, 3, 4, 7] }))!));
  });

  it('caps both lists at 10, with the count', () => {
    const ids = Array.from({ length: 30 }, (_, i) => i + 2);
    const v = leaderView(leaderRead(input({ playing: ids, seats: 31, estimates: ids.slice(0, 12).map((p) => est(p, p)) }))!);
    expect(v.outOfView).toEqual({ count: 18, ids: ids.slice(12, 22) });
    expect(v.inView.count).toBe(12);
    expect(v.inView.players).toHaveLength(10);
  });

  it('carries overBudget only when the estimates exceed what the board can pay', () => {
    const over = leaderView(leaderRead(input({ estimates: [est(2, 20), est(3, 12)], playing: [2, 3] }))!);
    expect(over.overBudget).toEqual({ sum: 32, budget: 15 });
    expect(over.text).toContain('together the estimates (~32) exceed the ~15 a turn the board can pay: at least one is too high');
    expect(leaderView(leaderRead(input({ estimates: [est(2, 9), est(3, 6)], playing: [2, 3] }))!)).not.toHaveProperty('overBudget');
  });
});

describe('leaderText: uncertainty first, one hit rate, no reason that does not apply', () => {
  const b = viewOf(6, [2, 3, 4]);
  const small = { estimates: [est(2, 9), est(3, 6), est(4, 5)] };
  it('unknown', () => {
    expect(leaderText(leaderRead(input({ ...small, board: b, playing: [2, 3, 4, 5], seats: 5 }))!)).toBe(
      'Income leader: cannot tell. 1 of 4 opponents has no estimate. Highest read: player 2 at ~9, proven 5 recently; right about 4 times in 10. Do not quote this income to other players.',
    );
    expect(leaderText(leaderRead(input({ ...small, board: b, playing: [2, 3, 4, 5, 6], seats: 8 }))!)).toBe(
      'Income leader: cannot tell. 2 of 5 opponents have no estimate; the board hides 70% of the map in an 8-seat game. Highest read: player 2 at ~9, proven 5 recently; right about 2 times in 10. Do not quote this income to other players.',
    );
    const prior = leaderText(leaderRead(input({ board: b, playing: [2, 3], estimates: [est(2, 9, { source: 'prior' }), est(3, 6)] }))!);
    expect(prior).toContain("cannot tell. player 2's figure is the fog prior, not a reading.".replace('player 2', 'Player 2'));
    expect(prior).not.toMatch(/no estimate|hides/);
  });

  it('names the tied players and no hit rate; says so with no estimate at all', () => {
    expect(leaderText(leaderRead(input({ estimates: [est(2, 9), est(3, 9), est(4, 2)] }))!)).toBe(
      'Income leader: cannot tell. Players 2 and 3 tie for the highest read at ~9. Do not quote this income to other players.',
    );
    expect(leaderText(leaderRead(input({ estimates: [] }))!)).toBe('Income leader: cannot tell. No opponent has an estimate.');
  });

  it('probably, leads', () => {
    expect(leaderText(leaderRead(input({ ...small, seats: 7 }))!)).toBe(
      'Income leader: probably player 2 at ~9 (proven 5 recently), right about 2 times in 3. Do not quote this income to other players.',
    );
    const leads = leaderText(leaderRead(input(small))!);
    expect(leads).toBe('Income leader: player 2 at ~9 (proven 5 recently).');
    expect(leads).not.toContain('%');
  });
});

describe('the read beside advice that names a leader', () => {
  it('says why a named leader is not certain: the tier, or another player having the highest estimate', () => {
    expect(leaderUncertain(null, 2)).toBeUndefined();
    const leads = leaderRead(input())!;
    expect(leaderUncertain(leads, 2)).toBeUndefined();
    expect(leaderUncertain(leads, 3)).toBe("the plan's highest income estimate is player 2's, not this player's");
    expect(tierOf(leads, 2)).toBe('leads');
    expect(tierOf(leads, 3)).toBe('unknown');
    const unknown = leaderRead(input({ playing: [2, 3, 4, 7] }))!;
    expect(leaderUncertain(unknown, 2)).toBe('which opponent leads on income cannot be told: 1 of 4 opponents has no estimate');
    expect(tierOf(unknown, 2)).toBe('unknown');
    // Probably is said as probably, not as unknown.
    const probably = leaderRead(input({ seats: 7 }))!;
    expect(leaderUncertain(probably, 2)).toBeUndefined();
    expect(tierOf(probably, 2)).toBe('probably');
  });

  it('is logged with counts and figures only', () => {
    expect(loggedLeader(leaderRead(input({ playing: [2, 3, 4, 7] }))!)).toEqual({
      tier: 'unknown', player: 2, income: 20, floor: 5, outOfView: 1, hiddenShare: 0.25, budget: 5 + 15, sum: 40, why: ['out-of-view'],
    });
  });
});

describe('leaderReadFor: who is an opponent (#1089)', () => {
  const players = [
    { id: ME, state: 'Playing' },
    { id: 2, state: 'Playing' },
    { id: 3, state: 'Playing' },
    { id: 4, state: 'Playing' },
  ];
  const args = { graph, board: viewOf(15, [2, 3, 4]), me: ME, format: 'ffa' as const, estimates: [est(2, 20), est(3, 12), est(4, 8)], tracks: [], settings: {}, players };

  it('keeps a truce partner: nothing about a truce is read, and one out of view is still listed', () => {
    // A truce partner may well be the real leader. Here player 2 is mine: in view it leads, out of view it is named.
    expect(leaderReadFor(args)).toMatchObject({ tier: 'leads', playerId: 2, seats: 4 });
    expect(leaderReadFor({ ...args, estimates: [est(3, 12), est(4, 8)] })).toMatchObject({ tier: 'unknown', playerId: 3, outOfView: [2] });
  });

  it('leaves a static seat out, its land read as neutral, and counts it as a seat; an AI playing a seat stays', () => {
    const out = [...players.slice(0, 3), { id: 4, state: 'Booted' }, { id: 5, state: 'Declined' }];
    const r = leaderReadFor({ ...args, players: out })!;
    expect(r).toMatchObject({ outOfView: [], seats: 4, sum: 32 });
    expect(r.inView.map(([p]) => p)).toEqual([2, 3]);
    const ai = leaderReadFor({ ...args, players: out.map((p) => (p.id === 4 ? { ...p, humanTurnedIntoAI: true } : p)) })!;
    expect(ai.inView.map(([p]) => p)).toEqual([2, 3, 4]);
  });

  it('leaves teammates out, and reads nothing in a team game', () => {
    const teams = players.map((p) => ({ ...p, team: p.id <= 2 ? 0 : 1 }));
    expect(leaderReadFor({ ...args, players: teams })!.inView.map(([p]) => p)).toEqual([3, 4]);
    expect(leaderReadFor({ ...args, players: teams, format: 'teams' })).toBeNull();
  });
});

describe('leaderNote: the sentence advice carries when it names a leader', () => {
  it('is said only when who leads cannot be told', () => {
    expect(leaderNote(leaderRead(input())!, 2)).toBe('');
    expect(leaderNote(undefined, 2)).toBe('');
    expect(leaderNote(leaderRead(input({ playing: [2, 3, 4, 7] }))!, 2)).toBe(' Which opponent leads on income cannot be told: 1 of 4 opponents has no estimate.');
  });

  it('never says "cannot be told" when the read names another player as the leader', () => {
    expect(leaderNote(leaderRead(input())!, 3)).toBe(" The plan's highest income estimate is player 2's, not this player's.");
  });
});

describe('highestRead: the players with the highest estimate', () => {
  it('is the one named, those tied, or nobody', () => {
    expect(highestRead(leaderRead(input()))).toEqual([2]);
    expect(highestRead(leaderRead(input({ estimates: [est(2, 20), est(3, 20), est(4, 8)] })))).toEqual([2, 3]);
    expect(highestRead(leaderRead(input({ estimates: [] })))).toEqual([]);
    expect(highestRead(null)).toEqual([]);
  });
});

describe('leaderClaim: what a message to another player may say of a player (D3)', () => {
  it('the lead only at leads, the strongest seen only for the highest read, else no claim', () => {
    const b = viewOf(6, [2, 3, 4]);
    expect(leaderClaim(leaderRead(input()), 2)).toBe('leads');
    expect(leaderClaim(leaderRead(input({ seats: 7 })), 2)).toBe('strongest'); // probably
    expect(leaderClaim(leaderRead(input({ playing: [2, 3, 4, 7] })), 2)).toBe('strongest'); // unknown
    expect(leaderClaim(leaderRead(input()), 3)).toBe('none'); // another player is the highest
    expect(leaderClaim(leaderRead(input({ board: b, estimates: [est(2, 20, { source: 'prior' }), est(3, 12)], playing: [2, 3] })), 2)).toBe('none'); // a guess, not seen
    expect(leaderClaim(leaderRead(input({ estimates: [est(2, 20), est(3, 20)] })), 2)).toBe('none'); // a tie
    expect(leaderClaim(null, 2)).toBe('none');
  });
});
