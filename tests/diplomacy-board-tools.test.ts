// #817: warapp_diplomacy_board — open proposals, what binds this turn, partners' timing statements, their moves last
// turn and my orders checked against all of it, across games. Synthetic ids and names only; nothing is sent.
import { utimes } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { newAgreement, transitionAgreement, type Agreement } from '../src/analysis/relations.js';
import type { BoardState } from '../src/board.js';
import { normalizeMap } from '../src/normalize.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { relationsPath, writeLedger } from '../src/relations-store.js';
import { untrustedText } from '../src/tools/common.js';
import { writeBoardCache } from '../src/trend.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticOrder, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const OTHER_GAME = 22345678;
const ME = { feed: 3312345644, inGame: 123456 };
const PAL = { feed: 7176543229, inGame: 765432 };
const FOE = { feed: 5524681357, inGame: 246813 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.feed}</p>` };
const map = normalizeMap(lobbyFixture().map);
const NAME = (id: number) => untrustedText(map.territories.find((t) => t.id === id)!.name);
const data = (r: unknown) => payload<{ data: Record<string, unknown> }>(r).data;

function game(id = GAME, opts: { state?: string; chat?: unknown[] } = {}): Record<string, unknown> {
  const base = { isAI: 'False', humanTurnedIntoAI: 'False', state: 'Playing', hasCommittedOrders: 'True' };
  return {
    ...lobbyFixture(),
    id: String(id),
    name: 'Synthetic Skirmish',
    state: opts.state ?? 'Playing',
    numberOfTurns: '9',
    players: [
      { ...base, id: String(ME.feed), name: 'Me' },
      { ...base, id: String(PAL.feed), name: 'Pal' },
      { ...base, id: String(FOE.feed), name: 'Foe' },
      { ...base, id: '9912121299', name: 'Fourth' },
    ],
    chat: opts.chat ?? [
      { playerID: PAL.inGame, message: 'I will leave Bolton Moors this turn, move 4 or earlier', turn: 9 },
      { playerID: PAL.inGame, message: 'hello', turn: 9 },
      { playerID: FOE.inGame, message: 'move 2 next turn', turn: 9 },
    ],
  };
}

// Live board, turn 10: Pal now holds 157 (mine on turn 9's board) and 158; Foe holds 2.
const LIVE: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ME.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ME.inGame, armies: 5 },
  { id: 157, fogLevel: 1, owner: PAL.inGame, armies: 3 },
  { id: 158, fogLevel: 1, owner: PAL.inGame, armies: 2 },
  { id: 2, fogLevel: 1, owner: FOE.inGame, armies: 2 },
];
const own = (id: number, playerId: number | 'neutral', armies = 2) => ({
  territoryId: id,
  owner: playerId === 'neutral' ? ({ kind: 'neutral' } as const) : ({ kind: 'player', playerId } as const),
  armies,
});
const TURN9: BoardState = {
  source: 'browser',
  verified: true,
  territories: [own(159, ME.feed), own(161, ME.feed), own(157, ME.feed), own(158, PAL.feed), own(2, FOE.feed)],
};
// Move 1 attacks Pal (the truce), move 2 attacks Foe's 2 (promised and coordinated).
const ORDERS: SyntheticOrder[] = [
  { kind: 'deploy', territory: 159, armies: 5 },
  { kind: 'move', from: 159, to: 158, armies: 10 },
  { kind: 'move', from: 161, to: 2, armies: 4 },
];
const latest = (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method !== Method.GetLatestGameInfo) throw new Error(`unexpected method ${req.method}`);
  return {
    body: (w) =>
      writeLatestGameInfo(w, LIVE, [ME.inGame, PAL.inGame, FOE.inGame], {}, undefined, undefined, undefined, { player: ME.inGame, orders: ORDERS }),
  };
};

const truce = (): Agreement =>
  (transitionAgreement(newAgreement('a1', PAL.feed, 'proposed-by-me', 4, { scope: 'all', noticeTurns: 1 }), 'agreed', 5) as { agreement: Agreement }).agreement;

async function seed(dir: string): Promise<void> {
  await writeLedger(dir, {
    gameId: GAME,
    playerId: ME.feed,
    agreements: [truce(), newAgreement('a2', 9912121299, 'proposed-by-me', 8, { scope: 'all', noticeTurns: 1 })],
    usage: {},
    commitments: [{ id: 'c1', sentTurn: 9, kind: 'will-attack', territory: 2, turn: 10 }],
    coordination: [{ id: 'k1', with: PAL.feed, target: FOE.feed, mine: [2], theirs: [], turn: 10, recordedTurn: 9 }],
  });
  // A game whose ledger holds nothing open: not on the board.
  await writeLedger(dir, {
    gameId: OTHER_GAME,
    playerId: ME.feed,
    agreements: [{ ...truce(), status: 'ended', endedTurn: 6 }],
    usage: {},
  });
  await writeBoardCache(dir, GAME, ME.feed, 9, TURN9);
}

describe('warapp_diplomacy_board', () => {
  it('is read-only and says it sends nothing', async () => {
    h = await liveHarness();
    const tool = (await h.harness.client.listTools()).tools.find((t) => t.name === 'warapp_diplomacy_board')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true });
    expect(tool.description).toMatch(/sends nothing/);
  });

  it('lists proposals, what is due, a partner timing statement, last turn and checks my orders, for the ledger games', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [game()], warapp: latest });
    await seed(h.dataDir);
    const r = await h.call('warapp_diplomacy_board', {});
    expect(payload(r).untrusted_content).toBe(true);
    const p = data(r);
    const games = p.games as Record<string, unknown>[];
    expect(games.map((g) => g.id)).toEqual([GAME]);
    const g = games[0]!;
    expect(g.turn).toBe(10);
    expect(g.proposals).toEqual([{ id: 'a2', by: 'me', with: [9912121299], sinceTurn: 8, ageTurns: 2 }]);
    expect(g.due).toEqual([
      { kind: 'truce', agreement: 'a1', with: PAL.feed, state: 'active', scope: 'all' },
      { kind: 'will-attack', commitment: 'c1', territory: 2 },
      { kind: 'coordination', id: 'k1', with: PAL.feed, target: FOE.feed, mine: [2], theirs: [], turn: 10 },
    ]);
    const statements = g.statements as Record<string, unknown>[];
    // The partner's line first; another player's timing ("next turn") after it (#829 item 11). "move 2" there is no
    // move number: no preposition, no "or earlier" (#829 item 2).
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatchObject({ from: PAL.feed, partner: true, sentTurn: 10, forTurn: 10, territories: [158], unverified: true });
    expect(statements[1]).toMatchObject({ from: FOE.feed, partner: false, forTurn: 11, timings: [{ kind: 'turn', offset: 1 }] });
    expect(String(statements[0]!.text)).toContain('move 4 or earlier');
    expect(g.lastTurn).toEqual([{ with: PAL.feed, kind: 'took-from-me', territories: [157] }]);
    expect(g.orders).toEqual({
      source: 'committed',
      checks: [
        { item: 'a1', verdict: 'breaks', orders: [1] },
        { item: 'c1', verdict: 'honours', orders: [2] },
        { item: 'k1', verdict: 'honours', orders: [2] },
        { item: 'line 0', verdict: 'timing', orders: [1], theirMove: 4, runs: ['before'] },
      ],
    });
    const names = g.names as { players: Record<string, string>; territories: Record<string, string> };
    expect(names.players[String(PAL.feed)]).toBe(untrustedText('Pal'));
    expect(names.territories['157']).toBe(NAME(157));
    // Read-only: one game read and one board read; nothing sent.
    expect(h.calls).toHaveLength(1);
    expect(h.exchanges.map((e) => e.path)).not.toContainEqual(expect.stringMatching(/Send|Commit/));
    // Compact enough to read every turn.
    expect(JSON.stringify(p).length).toBeLessThan(4000);
  });

  it('with orders: false reads no live board', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [game()], warapp: latest });
    await seed(h.dataDir);
    const p = data(await h.call('warapp_diplomacy_board', { orders: false }));
    const g = (p.games as Record<string, unknown>[])[0]!;
    expect(g.orders).toBeUndefined();
    expect(g.lastTurn).toBeUndefined();
    expect(h.exchanges.filter((e) => /GetLatestGameInfo/i.test(String(e.path)))).toHaveLength(0);
  });

  it('skips a game not in play, and says when the ledger has nothing open', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [game(OTHER_GAME, { state: 'Finished' })], warapp: latest });
    const p = data(await h.call('warapp_diplomacy_board', { game_ids: [OTHER_GAME] }));
    expect(p.games).toEqual([]);
    expect(p.skipped).toEqual([{ id: OTHER_GAME, skipped: 'game state Finished' }]);
    const q = data(await h.call('warapp_diplomacy_board', {}));
    expect(String(q.empty)).toMatch(/anything open/);
    // The game list could not be read here: said, and the ledger alone is used.
    expect(String(q.warnings)).toMatch(/game list/);
  });

  it('#829 item 15: one bad game_ids entry is skipped with its reason; the rest are read', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [game()], warapp: latest });
    const p = data(await h.call('warapp_diplomacy_board', { game_ids: ['not-a-game', GAME], orders: false }));
    expect((p.games as Record<string, unknown>[]).map((g) => g.id)).toEqual([GAME]);
    const skipped = p.skipped as { id: unknown; skipped: string }[];
    expect(skipped).toHaveLength(1);
    expect(String(skipped[0]!.id)).toContain('not-a-game');
    expect(skipped[0]!.skipped).toMatch(/positive whole number/);
  });

  it('#829 item 11: with no game_ids, covers my games in play (waiting on me first), so a timing in a game with nothing recorded shows', async () => {
    const seat = (committed: boolean) => ({ id: ME.inGame, name: 'Me', state: 2, committed });
    const others = [PAL, FOE].map((p) => ({ id: p.inGame, name: 'X', state: 2, committed: true }));
    const list: SyntheticGame[] = [
      { id: OTHER_GAME, name: 'Quiet one', lastTurn: 8, state: 3, players: [seat(true), ...others] },
      { id: GAME, name: 'Waiting', lastTurn: 8, state: 3, players: [seat(false), ...others] },
    ];
    // GAME (waiting on me) is read first, then OTHER_GAME; no ledger at all.
    const feed = [
      game(GAME, { chat: [{ playerID: FOE.inGame, message: 'I hit Bolton Moors on move 2', turn: 9 }] }),
      game(OTHER_GAME, { chat: [{ playerID: PAL.inGame, message: 'hello', turn: 9 }] }),
    ];
    h = await liveHarness({
      pages: SIGNED_IN,
      feed,
      warapp: (req) => (req.method === Method.GetMyGames ? { body: (w) => writeMyGamesReturn(w, list) } : latest(req)),
    });
    const p = data(await h.call('warapp_diplomacy_board', {}));
    const games = p.games as Record<string, unknown>[];
    expect(games.map((g) => g.id)).toEqual([GAME]);
    const st = (games[0]!.statements as Record<string, unknown>[])[0]!;
    expect(st).toMatchObject({ from: FOE.feed, partner: false, timings: [{ kind: 'move', move: 2 }], territories: [158] });
    // Checked against my orders: my move 1 attacks 158, before their move 2.
    expect((games[0]!.orders as { checks: unknown[] }).checks).toEqual([{ item: 'line 0', verdict: 'timing', orders: [1], theirMove: 2, runs: ['before'] }]);
    // A game with nothing to show is named only, and costs no board read.
    expect(p.quiet).toEqual([OTHER_GAME]);
    expect(h.exchanges.filter((e) => /GetLatestGameInfo/i.test(String(e.path)))).toHaveLength(1);
    expect(p).not.toHaveProperty('empty');
  });

  it('finds the ledger games with only a coordination or a promise open, the most recently written first', async () => {
    const THIRD = 32345678;
    h = await liveHarness({ pages: SIGNED_IN, feed: [game(OTHER_GAME), game(GAME)], warapp: latest });
    const over = { ...truce(), status: 'ended' as const, endedTurn: 6 };
    // GAME: every agreement over, one open coordination. OTHER_GAME: a promise only. THIRD: a coordination done.
    await writeLedger(h.dataDir, {
      gameId: GAME,
      playerId: ME.feed,
      agreements: [over],
      usage: {},
      coordination: [{ id: 'k1', with: PAL.feed, target: FOE.feed, mine: [2], theirs: [], recordedTurn: 9 }],
    });
    await writeLedger(h.dataDir, { gameId: OTHER_GAME, playerId: ME.feed, agreements: [], usage: {}, commitments: [{ id: 'c1', sentTurn: 9, kind: 'no-attack', with: FOE.feed, scope: 'all', fromTurn: 9, toTurn: 12 }] });
    await writeLedger(h.dataDir, {
      gameId: THIRD,
      playerId: ME.feed,
      agreements: [over],
      usage: {},
      coordination: [{ id: 'k1', with: PAL.feed, target: FOE.feed, mine: [2], theirs: [], recordedTurn: 5, doneTurn: 6 }],
    });
    await utimes(relationsPath(h.dataDir, GAME, ME.feed), 1_000, 1_000);
    await utimes(relationsPath(h.dataDir, OTHER_GAME, ME.feed), 2_000, 2_000);
    const p = data(await h.call('warapp_diplomacy_board', { orders: false }));
    expect((p.games as Record<string, unknown>[]).map((g) => g.id)).toEqual([OTHER_GAME, GAME]);
  });

  it('#837 item 3: pages past MAX_BOARD_GAMES with `next`, passed back as `cursor`', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => 40000001 + i);
    h = await liveHarness({ pages: SIGNED_IN, feed: ids.map((id) => game(id)), warapp: latest });
    for (const [i, id] of ids.entries()) {
      await writeLedger(h.dataDir, {
        gameId: id,
        playerId: ME.feed,
        agreements: [],
        usage: {},
        commitments: [{ id: 'c1', sentTurn: 9, kind: 'no-attack', with: FOE.feed, scope: 'all', fromTurn: 9, toTurn: 12 }],
      });
      // Newest file first: the lowest id is the newest here.
      await utimes(relationsPath(h.dataDir, id, ME.feed), 10_000 - i, 10_000 - i);
    }
    const p = data(await h.call('warapp_diplomacy_board', { orders: false }));
    expect((p.games as Record<string, unknown>[]).map((g) => g.id)).toEqual(ids.slice(0, 8));
    expect(p).toMatchObject({ more: 2, remaining: 2, next: String(ids[7]) });
    const q = data(await h.call('warapp_diplomacy_board', { orders: false, cursor: p.next }));
    expect((q.games as Record<string, unknown>[]).map((g) => g.id)).toEqual(ids.slice(8));
    expect(q).not.toHaveProperty('next');
    expect(q).not.toHaveProperty('more');
    // #844 item 3: the cursor is a game id, not a place in a list: past every game, nothing more is read.
    const r = data(await h.call('warapp_diplomacy_board', { orders: false, cursor: '99999999' }));
    expect(h.calls).toHaveLength(10);
    expect(r.games).toEqual([]);
    expect(String(r.warnings)).not.toMatch(/cursor/);
  });

  it('#844 item 3: pages in ascending game id, so a game whose priority changes between calls is neither skipped nor read twice', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => 50000001 + i);
    const seat = (committed: boolean) => ({ id: ME.inGame, name: 'Me', state: 2, committed });
    const others = [PAL, FOE].map((p) => ({ id: p.inGame, name: 'X', state: 2, committed: true }));
    // First call: the two highest ids wait on me. Second call: the two lowest do instead.
    let listCall = 0;
    const listOf = (waiting: number[]): SyntheticGame[] =>
      ids.map((id) => ({ id, name: 'G', lastTurn: 8, state: 3, players: [seat(!waiting.includes(id)), ...others] }));
    const chat = [{ playerID: FOE.inGame, message: 'move 2 next turn', turn: 9 }];
    h = await liveHarness({
      pages: SIGNED_IN,
      feed: ids.map((id) => game(id, { chat })),
      warapp: (req) => {
        if (req.method !== Method.GetMyGames) return latest(req);
        listCall++;
        const list = listOf(listCall === 1 ? ids.slice(-2) : ids.slice(0, 2));
        return { body: (w) => writeMyGamesReturn(w, list) };
      },
    });
    const p = data(await h.call('warapp_diplomacy_board', { orders: false }));
    const first = p.games as Record<string, unknown>[];
    // The first page is the eight lowest ids; none of them waits on me, so they keep id order.
    expect(first.map((g) => g.id)).toEqual(ids.slice(0, 8));
    expect(first.some((g) => 'priority' in g)).toBe(false);
    expect(p).toMatchObject({ next: String(ids[7]), more: 4 });
    const q = data(await h.call('warapp_diplomacy_board', { orders: false, cursor: p.next }));
    const second = q.games as Record<string, unknown>[];
    expect(second.map((g) => g.id).sort()).toEqual(ids.slice(8));
    // Every game read once across the two pages, though the two lowest now wait on me.
    const read = h.calls.map((c) => Number(new URL(c.url).searchParams.get('GameID')));
    expect(read).toEqual(ids);
    expect(q).not.toHaveProperty('next');
  });

  it('#844 item 3: within a page, the games waiting on me come first, named by `priority`', async () => {
    const ids = [60000001, 60000002, 60000003];
    const seat = (committed: boolean) => ({ id: ME.inGame, name: 'Me', state: 2, committed });
    const others = [PAL, FOE].map((p) => ({ id: p.inGame, name: 'X', state: 2, committed: true }));
    const list: SyntheticGame[] = ids.map((id) => ({ id, name: 'G', lastTurn: 8, state: 3, players: [seat(id !== ids[2]), ...others] }));
    const chat = [{ playerID: FOE.inGame, message: 'move 2 next turn', turn: 9 }];
    h = await liveHarness({
      pages: SIGNED_IN,
      feed: ids.map((id) => game(id, { chat })),
      warapp: (req) => (req.method === Method.GetMyGames ? { body: (w) => writeMyGamesReturn(w, list) } : latest(req)),
    });
    const games = data(await h.call('warapp_diplomacy_board', { orders: false })).games as Record<string, unknown>[];
    expect(games.map((g) => [g.id, g.priority])).toEqual([
      [ids[2], 'waiting-on-me'],
      [ids[0], undefined],
      [ids[1], undefined],
    ]);
  });

  it('#844 nit: with game_ids, the skipped entries show on the first page only', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => 70000001 + i);
    h = await liveHarness({ pages: SIGNED_IN, feed: [...ids, GAME].map((id) => game(id)), warapp: latest });
    const p = data(await h.call('warapp_diplomacy_board', { game_ids: ['nope', ...ids.slice(4), GAME, ...ids.slice(0, 4)].slice(0, 8), orders: false }));
    expect(p.skipped).toHaveLength(1);
    const listedIds = [...ids.slice(4), GAME, ...ids.slice(0, 2)].sort((a, b) => a - b);
    // Paged in ascending id: all seven fit one page.
    expect(h.calls.map((c) => Number(new URL(c.url).searchParams.get('GameID')))).toEqual(listedIds);
    const q = data(await h.call('warapp_diplomacy_board', { game_ids: ['nope', ...ids.slice(0, 7)], orders: false, cursor: String(ids[3]) }));
    expect(q).not.toHaveProperty('skipped');
    expect(h.calls.slice(7).map((c) => Number(new URL(c.url).searchParams.get('GameID')))).toEqual(ids.slice(4, 7));
  });

  it('#837 item 4: a truce due this turn shows who else knows it (knownTo), compactly, with names once in `names`', async () => {
    h = await liveHarness({ pages: SIGNED_IN, feed: [game()], warapp: latest });
    await writeLedger(h.dataDir, { gameId: GAME, playerId: ME.feed, agreements: [{ ...truce(), knownTo: [FOE.feed] }], usage: {} });
    const p = data(await h.call('warapp_diplomacy_board', { game_ids: [GAME], orders: false }));
    const g = (p.games as Record<string, unknown>[])[0]!;
    expect((g.due as Record<string, unknown>[])[0]).toMatchObject({ kind: 'truce', agreement: 'a1', knownTo: [FOE.feed] });
    expect((g.names as { players: Record<string, string> }).players[String(FOE.feed)]).toContain('Foe');
    expect(String(p.note)).toMatch(/knownTo/);
    expect(String(p.note)).toMatch(/plain warapp_send_chat never/);
  });

  it('refuses when the signed-in account cannot be read', async () => {
    h = await liveHarness({ feed: [game()], warapp: latest });
    const r = (await h.call('warapp_diplomacy_board', {})) as { isError?: boolean };
    expect(r.isError).toBe(true);
    expect(h.calls).toHaveLength(0);
  });
});
