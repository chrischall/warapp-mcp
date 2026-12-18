// #1117: my private notes on players, shown as context by the tools that advise on them — the truce advice, the
// diplomacy board, chat, warapp_plan_turn's full view, the turn queue and the opponent profiles. Synthetic pages, ids,
// names and notes; no war.app traffic beyond the stubs.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newAgreement } from '../src/analysis/relations.js';
import { cachedPlayerNote, playerNotesDir } from '../src/player-note-store.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { writeLedger } from '../src/relations-store.js';
import { collectExport } from '../src/state-bundle.js';
import { MAX_NOTE_PAGES, NOTE_EXCERPT_MAX, noteHintTiming } from '../src/tools/player-note-hints.js';
import { fitBrief, MAX_BRIEF_CHARS } from '../src/tools/turn-queue.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { notesPage } from './player-notes-page.js';
import { writeGameDetailsAndChat, writeSendChatReply, type SyntheticMessage } from './protocol/chat-bundle.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
const BUDGET = noteHintTiming.budgetMs;
afterEach(async () => {
  vi.restoreAllMocks();
  noteHintTiming.budgetMs = BUDGET;
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const CAT = { feed: '5523456788', inGame: 234567 };
const ME = Number(ANN.feed);
const BOB_ID = Number(BOB.feed);
const CAT_ID = Number(CAT.feed);
const INVITE = 'https://war.app/InviteToken';
const SIGNED_IN = { [INVITE]: `<p>Your invite token is ${ANN.feed}</p>` };
const notesUrl = (bare: number) => `https://war.app/Discussion/Notes?p=${bare}`;
const NOTE = 'ZEBRAFISH keeps truces, hits back hard';
const LONG = `ZEBRAFISH ${'x'.repeat(NOTE_EXCERPT_MAX)} TAILWORD`;
const PAGES = { ...SIGNED_IN, [notesUrl(BOB.inGame)]: notesPage({ raw: NOTE }), [notesUrl(CAT.inGame)]: notesPage({ raw: '' }) };

/** Extra seats nobody borders, with synthetic ids. */
const extraSeat = (i: number) => ({ feed: `44${300000 + i}55`, inGame: 300000 + i });

/** A free-for-all of Ann, Bob, Cat and `extra` more seats on turn `turns + 1`. */
function game(o: { extra?: number; turns?: string; patch?: Record<string, Record<string, string>>; chat?: unknown[] } = {}): Record<string, unknown> {
  const f = lobbyFixture();
  const base = (f.players as Array<Record<string, string>>)[0]!;
  const seats = [
    { id: ANN.feed, name: 'Ann' },
    { id: BOB.feed, name: 'Bob' },
    { id: CAT.feed, name: 'Cat' },
    ...Array.from({ length: o.extra ?? 0 }, (_, i) => ({ id: extraSeat(i).feed, name: `Seat ${i}` })),
  ];
  return {
    ...f,
    id: String(GAME),
    state: 'Playing',
    numberOfTurns: o.turns ?? '2',
    players: seats.map((s) => ({ ...base, state: 'Playing', ...s, ...o.patch?.[s.name] })),
    ...(o.chat ? { chat: o.chat } : {}),
  };
}

// Ann holds 159 and 161; Bob's 158 borders both. 157 neutral, 135 fogged.
const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];
const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 10, min));
const CHAT: SyntheticMessage[] = [
  { id: 1, date: at(1), from: BOB.inGame, text: 'income check?', privateTo: ANN.inGame, turn: 2 },
  { id: 2, date: at(2), from: CAT.inGame, text: 'income check?', turn: 2 },
];
const seat = (p: { inGame: number }, name: string, committed: boolean) => ({ id: p.inGame, name, state: 2, committed });
const LIST: SyntheticGame[] = [
  {
    id: GAME,
    name: 'Synthetic',
    lastTurn: 2,
    state: 3,
    players: [seat(ANN, 'Ann', false), seat(BOB, 'Bob', true), seat(CAT, 'Cat', true)],
    bootTimeMs: 72 * 3_600_000,
    unread: { public: true, team: false, private: true, group: false },
  },
];
const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
  if (req.method === Method.GetMyGames) return { body: (w) => writeMyGamesReturn(w, LIST) };
  if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
  if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, CHAT, [{ id: ANN.inGame }, { id: BOB.inGame }, { id: CAT.inGame }]) };
  if (req.method === Method.RetrieveChat || req.method === Method.RetrievePrivateMessageHistory || req.method === Method.RetrieveGameGroupMessageHistory)
    return { body: (w) => writeSendChatReply(w, []) };
  throw new Error(`unexpected method ${req.method}`);
};

const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-note-hints-'));
const start = async (o: { dir?: string; feed?: Record<string, unknown>; pages?: Record<string, string>; env?: Record<string, string> } = {}) => {
  h = await liveHarness({
    feed: [o.feed ?? game()],
    warapp,
    pages: o.pages ?? PAGES,
    ...(o.dir ? { dataDir: o.dir } : {}),
    ...(o.env ? { env: o.env } : {}),
  });
  return h;
};
const reopen = async (o: Parameters<typeof start>[0]) => {
  await h?.harness.close();
  return start(o);
};
/** A note already in the cache, as a read on `turn` would have left it. */
const keep = (dir: string, bare: number, text: string, turn = 3, account = ME) =>
  cachedPlayerNote(dir, account, bare, { game: { id: GAME, turn }, read: async () => text });
const noteReads = () => h!.bridge.requests.filter((r) => r.path.includes('/Discussion/Notes')).map((r) => Number(/p=(\d+)/.exec(r.path)![1]));
/** Make the bridge's GETs of a page whose path holds `part` behave as `on` says (`undefined`: as usual); the rest are served as usual. */
function onPage(part: string, on: () => Promise<never> | undefined): void {
  const real = h!.bridge.server.request.bind(h!.bridge.server);
  h!.bridge.server.request = (async (m: string, path: string, o: never) =>
    (path.includes(part) ? on() : undefined) ?? (real as (...a: unknown[]) => unknown)(m, path, o)) as Harness['bridge']['server']['request'];
}
const onNotes = (on: () => Promise<never>): void => onPage('/Notes', on);

type Note = { text: string; cut?: true; readAt: string };
type Advice = {
  neighbours: Array<{ player: { id: number }; verdict: string; price?: unknown; yourNote?: Note }>;
  offer?: { yourNote?: Note };
  yourNotes?: { leftOut?: number; unread?: number; about: string };
};
const advise = async (args: Record<string, unknown> = {}) => payload<Advice>(await h!.call('warapp_advise_diplomacy', { game_id: GAME, ...args }));
const plan = async (args: Record<string, unknown> = {}) => payload<Record<string, unknown>>(await h!.call('warapp_plan_turn', { game_id: GAME, ...args }));
type PlanNotes = { players?: Array<{ player: { id: number; name: string }; side: string; yourNote: Note }>; leftOut?: number; unread?: number; about: string };

describe('warapp_advise_diplomacy', () => {
  it("shows my note beside the counterpart, marked as mine, and changes no price or verdict", async () => {
    await start({ pages: SIGNED_IN });
    const without = await advise();
    expect(without.neighbours[0]).not.toHaveProperty('yourNote');
    await reopen({});
    const p = await advise();
    const { yourNote, ...rest } = p.neighbours[0]!;
    expect(yourNote).toMatchObject({ text: `⟦${NOTE}⟧` });
    expect(p.yourNotes?.about).toMatch(/own words/);
    expect(rest).toEqual(without.neighbours[0]);
    // Cat shares no border, so no page of hers is read.
    expect(noteReads()).toEqual([BOB.inGame]);
  });

  it('shows it beside an offer too, and reads each page once per turn', async () => {
    await start();
    expect((await advise({ offer: { with: 'Bob' } })).offer?.yourNote?.text).toContain('ZEBRAFISH');
    await advise();
    expect(noteReads()).toEqual([BOB.inGame]);
  });

  it('shows nothing for a player with no note', async () => {
    await start({ pages: { ...PAGES, [notesUrl(BOB.inGame)]: notesPage({ raw: '' }) } });
    const p = await advise();
    expect(p.neighbours[0]).not.toHaveProperty('yourNote');
    expect(p).not.toHaveProperty('yourNotes');
  });

  it('cuts a long note to an excerpt and says so', async () => {
    await start({ pages: { ...PAGES, [notesUrl(BOB.inGame)]: notesPage({ raw: LONG }) } });
    const note = (await advise()).neighbours[0]!.yourNote!;
    expect(note.cut).toBe(true);
    expect([...note.text].length).toBeLessThanOrEqual(NOTE_EXCERPT_MAX + 3);
    expect(note.text).not.toContain('TAILWORD');
  });

  it('reads nothing when the seat planned for is not the signed-in account', async () => {
    await start({ pages: { ...PAGES, [INVITE]: '<p>Your invite token is 4412345677</p>' } });
    expect((await advise({ player: 'Ann' })).neighbours[0]).not.toHaveProperty('yourNote');
    expect(noteReads()).toEqual([]);
  });
});

describe('a read that fails or is slow', () => {
  it('never fails the tool, says the note was not read, shows the last one kept and is not retried at once', async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, 'older words', 1);
    await start({ dir });
    onNotes(() => Promise.reject(new Error(`the page said ${NOTE}`)));
    for (let i = 0; i < 2; i++) {
      const res = await h!.call('warapp_advise_diplomacy', { game_id: GAME });
      expect(res.isError).toBeFalsy();
      const p = payload<Advice>(res);
      expect(p.yourNotes).toMatchObject({ unread: 1 });
      expect(p.neighbours[0]!.yourNote?.text).toBe('⟦older words⟧');
      expect(textOf(res)).not.toContain('ZEBRAFISH');
    }
  });

  it('a failed page is asked for once, not on every call', async () => {
    await start();
    let asked = 0;
    onNotes(() => {
      asked++;
      return Promise.reject(new Error('down'));
    });
    await advise();
    await advise();
    expect(asked).toBe(1);
  });

  it('a page that never answers holds the tool back for the notes budget at most', async () => {
    noteHintTiming.budgetMs = 30;
    await start();
    onNotes(() => new Promise<never>(() => {}));
    const p = await plan({ view: 'full' });
    expect(Array.isArray(p.orders)).toBe(true);
    // Bob's page and Cat's: in a small game everyone's is asked for.
    expect(p.yourNotes).toMatchObject({ unread: 2 });
  });
});

describe('a signed-in account that cannot be read, or changes', () => {
  it('says the notes were not read when the account page fails', async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, NOTE);
    await start({ dir });
    onPage('/InviteToken', () => Promise.reject(new Error('down')));
    const p = await advise({ player: 'Ann' });
    expect(p.neighbours[0]).not.toHaveProperty('yourNote');
    expect(p.yourNotes).toMatchObject({ unread: 1 });
    expect(noteReads()).toEqual([]);
  });

  it('says so when the account page never answers', async () => {
    noteHintTiming.budgetMs = 30;
    const dir = tmp();
    await keep(dir, BOB.inGame, NOTE);
    await start({ dir });
    // The first read is the team lookup's, which must not hold the tool; the notes' own read gets no answer.
    let reads = 0;
    onPage('/InviteToken', () => (++reads > 1 ? new Promise<never>(() => {}) : Promise.reject(new Error('down'))));
    const p = await advise({ player: 'Ann' });
    expect(p.neighbours[0]).not.toHaveProperty('yourNote');
    expect(p.yourNotes).toMatchObject({ unread: 1 });
  });

  it('counts only the players still in the game as not read', async () => {
    await start({ feed: game({ patch: { Cat: { state: 'Eliminated' } } }) });
    onPage('/InviteToken', () => Promise.reject(new Error('down')));
    expect((await plan({ view: 'full', player: 'Ann' })).yourNotes).toMatchObject({ unread: 1 });
  });

  /** The account reads before the notes' fresh one: the seat's and the team lookup's. The next follows the notes page. */
  const BEFORE_FRESH = 2;
  /** Ann's kept note on Bob is from an earlier turn, and the account page names someone else after `mine` reads. */
  const switched = async (mine: number) => {
    const dir = tmp();
    await keep(dir, BOB.inGame, 'older words', 1);
    const pages: Record<string, string> = { ...PAGES };
    await start({ dir, pages });
    let reads = 0;
    onPage('/InviteToken', () => {
      if (++reads > mine) pages[INVITE] = '<p>Your invite token is 4412345677</p>';
      return undefined;
    });
    const p = await advise();
    expect(reads).toBe(mine + 1);
    return p;
  };

  it('shows no kept note when the fresh read names another account', async () => {
    const p = await switched(BEFORE_FRESH);
    expect(p.neighbours[0]).not.toHaveProperty('yourNote');
    expect(p).not.toHaveProperty('yourNotes');
    expect(noteReads()).toEqual([]);
  });

  it('nor when the account changes while a page is read', async () => {
    const p = await switched(BEFORE_FRESH + 1);
    expect(p.neighbours[0]).not.toHaveProperty('yourNote');
    expect(p).not.toHaveProperty('yourNotes');
    expect(noteReads()).toEqual([BOB.inGame]);
  });

  it('still shows the kept note, and says it was not read again, when the fresh read fails', async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, 'older words', 1);
    await start({ dir });
    let reads = 0;
    onPage('/InviteToken', () => (++reads > BEFORE_FRESH ? Promise.reject(new Error('down')) : undefined));
    const p = await advise();
    expect(p.neighbours[0]!.yourNote?.text).toBe('⟦older words⟧');
    expect(p.yourNotes).toMatchObject({ unread: 1 });
  });
});

describe('a big game', () => {
  it('reads the neighbour only, and counts the players left out', async () => {
    await start({ feed: game({ extra: MAX_NOTE_PAGES }) });
    const notes = (await plan({ view: 'full' })).yourNotes as PlanNotes;
    expect(noteReads()).toEqual([BOB.inGame]);
    expect(notes.players?.map((p) => p.player.id)).toEqual([BOB_ID]);
    expect(notes.leftOut).toBe(MAX_NOTE_PAGES + 1);
  });

  it('never reads more than the cap, open proposals first', async () => {
    const dir = tmp();
    const n = MAX_NOTE_PAGES + 2;
    await writeLedger(dir, {
      gameId: GAME,
      playerId: ME,
      agreements: Array.from({ length: n }, (_, i) => newAgreement(`a${i}`, Number(extraSeat(i).feed), 'proposed-by-me', 2, { scope: 'all', noticeTurns: 1 })),
      usage: {},
    });
    await start({ dir, feed: game({ extra: n }) });
    const notes = (await plan({ view: 'full' })).yourNotes as PlanNotes;
    expect(noteReads().sort()).toEqual(Array.from({ length: MAX_NOTE_PAGES }, (_, i) => extraSeat(i).inGame));
    expect(notes.unread).toBe(MAX_NOTE_PAGES);
    // Bob, Cat and the proposals past the cap.
    expect(notes.leftOut).toBe(2 + n - MAX_NOTE_PAGES);
  });
});

describe('warapp_plan_turn', () => {
  it('lists the opponents and allies with a note in the full view only, and the orders are the same with and without one', async () => {
    await start({ pages: SIGNED_IN });
    const bare = { full: await plan({ view: 'full' }), lean: await plan(), structured: await plan({ structured: true }) };
    await reopen({});
    const full = await plan({ view: 'full' });
    const notes = full.yourNotes as PlanNotes;
    expect(notes.players).toEqual([{ player: { id: BOB_ID, name: '⟦Bob⟧' }, side: 'opponent', yourNote: { text: `⟦${NOTE}⟧`, readAt: expect.any(String) } }]);
    expect(notes.about).toMatch(/no order/i);
    const lean = await plan();
    const structured = await plan({ structured: true });
    expect(lean).not.toHaveProperty('yourNotes');
    expect(structured).not.toHaveProperty('yourNotes');
    expect((full.orders as unknown[]).length).toBeGreaterThan(0);
    expect(full.orders).toEqual(bare.full.orders);
    expect(lean.orders).toEqual(bare.lean.orders);
    expect(structured.orders).toEqual(bare.structured.orders);
  });

  it('marks a truce partner as an ally', async () => {
    const dir = tmp();
    await writeLedger(dir, {
      gameId: GAME,
      playerId: ME,
      agreements: [{ ...newAgreement('a1', BOB_ID, 'proposed-by-me', 1, { scope: 'all', noticeTurns: 1 }), status: 'agreed', agreedTurn: 2 }] as never,
      usage: {},
    });
    await start({ dir });
    expect(((await plan({ view: 'full' })).yourNotes as PlanNotes).players?.[0]).toMatchObject({ player: { id: BOB_ID }, side: 'ally' });
  });

  it('marks a partner who broke the truce as an opponent', async () => {
    const dir = tmp();
    await writeLedger(dir, {
      gameId: GAME,
      playerId: ME,
      agreements: [{ ...newAgreement('a1', BOB_ID, 'proposed-by-me', 1, { scope: 'all', noticeTurns: 1 }), status: 'broken-by-them', agreedTurn: 2, endedTurn: 2 }] as never,
      usage: {},
    });
    await start({ dir });
    expect(((await plan({ view: 'full' })).yourNotes as PlanNotes).players?.[0]).toMatchObject({ player: { id: BOB_ID }, side: 'opponent' });
  });
});

describe('the list views read the cache only', () => {
  it('warapp_turn_queue names the opponents with a note, without its text', async () => {
    const dir = tmp();
    await start({ dir });
    const brief = async () => payload<{ games: Array<Record<string, unknown>> }>(await h!.call('warapp_turn_queue', { include_orders: true })).games[0]!;
    const before = await brief();
    expect(before.status).toBe('planned');
    expect(before).not.toHaveProperty('yourNotes');
    expect(noteReads()).toEqual([]);
    await keep(dir, BOB.inGame, NOTE);
    await keep(dir, CAT.inGame, '');
    const after = await brief();
    expect(after.yourNotes).toEqual({ players: [{ name: '⟦Bob⟧', side: 'opponent' }] });
    expect((after.plan as { orders: unknown }).orders).toEqual((before.plan as { orders: unknown }).orders);
    expect(JSON.stringify(after)).not.toContain('ZEBRAFISH');
    expect(noteReads()).toEqual([]);
  });

  it('warapp_turn_queue marks a truce partner as an ally, a leading 0 lost from its id included', async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, NOTE);
    await keep(dir, CAT.inGame, NOTE);
    const agreed = (id: string, who: number) => ({ ...newAgreement(id, who, 'proposed-by-me', 1, { scope: 'all', noticeTurns: 1 }), status: 'agreed', agreedTurn: 2 });
    await writeLedger(dir, { gameId: GAME, playerId: ME, agreements: [agreed('a1', Number(`01${CAT.inGame}88`))] as never, usage: {} });
    await start({ dir });
    const q = payload<{ games: Array<{ yourNotes: unknown }> }>(await h!.call('warapp_turn_queue', {}));
    expect(q.games[0]!.yourNotes).toEqual({ players: [{ name: '⟦Bob⟧', side: 'opponent' }, { name: '⟦Cat⟧', side: 'ally' }] });
  });

  it('a brief over its cap cuts the list of notes and counts the rest', () => {
    const players = Array.from({ length: 5 }, (_, i) => ({ name: `⟦${'n'.repeat(60)}${i}⟧`, side: 'opponent' }));
    const b = fitBrief({ id: 1, pad: 'y'.repeat(MAX_BRIEF_CHARS - 150), yourNotes: { players, more: 1 } });
    expect(JSON.stringify(b).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    const kept = b.yourNotes as { players: unknown[]; more: number };
    expect(kept.players.length + kept.more).toBe(6);
    expect(b.cut).toContain('yourNotes');
  });

  it('warapp_diplomacy_board shows the excerpt beside the counterpart', async () => {
    const dir = tmp();
    await writeLedger(dir, {
      gameId: GAME,
      playerId: ME,
      agreements: [newAgreement('a1', BOB_ID, 'proposed-by-them', 2, { scope: 'all', noticeTurns: 1 })],
      usage: {},
    });
    await start({ dir });
    const board = async () => payload<{ data: { games: Array<Record<string, unknown>>; yourNotesAbout?: string } }>(await h!.call('warapp_diplomacy_board', {})).data;
    const before = await board();
    expect(before.games[0]).not.toHaveProperty('yourNotes');
    expect(before).not.toHaveProperty('yourNotesAbout');
    await keep(dir, BOB.inGame, NOTE);
    const after = await board();
    const { yourNotes, ...rest } = after.games[0]!;
    expect(yourNotes).toEqual({ [BOB_ID]: { text: `⟦${NOTE}⟧`, readAt: expect.any(String) } });
    expect(rest).toEqual(before.games[0]);
    expect(after.yourNotesAbout).toMatch(/own words/);
    expect(noteReads()).toEqual([]);
  });

  it('warapp_chat_inbox points the advice at the note, never its text', async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, NOTE);
    await start({ dir });
    const res = await h!.call('warapp_chat_inbox', { game_ids: [GAME] });
    const msgs = payload<{ games: Array<{ messages: Array<{ fromId: number; advice?: Record<string, unknown> }> }> }>(res).games[0]!.messages;
    expect(msgs.find((m) => m.fromId === BOB_ID)!.advice).toMatchObject({ yourNoteOn: BOB_ID });
    expect(msgs.find((m) => m.fromId === CAT_ID)!.advice).not.toHaveProperty('yourNoteOn');
    expect(textOf(res)).not.toContain('ZEBRAFISH');
    expect(noteReads()).toEqual([]);
  });

  it("never shows another account's note", async () => {
    const dir = tmp();
    await keep(dir, BOB.inGame, NOTE, 3, 4412345677);
    await start({ dir, pages: SIGNED_IN });
    const res = await h!.call('warapp_chat_inbox', { game_ids: [GAME] });
    expect(textOf(res)).not.toContain('yourNoteOn');
  });
});

describe('chat advice', () => {
  const messages = async () => payload<{ messages: Array<{ fromId: number; advice?: Record<string, unknown> }> }>(await h!.call('warapp_get_chat', { game_id: GAME })).messages;

  it('warapp_get_chat points at the note of a sender with one; the draft and the send block are the same without it', async () => {
    const env = { WARAPP_CHAT_AUTOMATION: 'on' };
    await start({ pages: SIGNED_IN, env });
    await plan();
    const without = await messages();
    const dir = h!.dataDir;
    await reopen({ dir, env });
    const withNote = await messages();
    // Nothing about the pages that failed to read is kept, so the new server reads Bob's and Cat's.
    expect(noteReads().sort()).toEqual([CAT.inGame, BOB.inGame].sort());
    const bob = withNote.find((m) => m.fromId === BOB_ID)!.advice!;
    expect(bob.yourNoteOn).toBe(BOB_ID);
    const { yourNoteOn: _on, ...rest } = bob;
    expect(rest).toEqual(without.find((m) => m.fromId === BOB_ID)!.advice);
    expect(withNote.find((m) => m.fromId === CAT_ID)).toEqual(without.find((m) => m.fromId === CAT_ID));
    expect(JSON.stringify(withNote)).not.toContain('ZEBRAFISH');
  });

  it("warapp_plan_turn's full view points at it too", async () => {
    await start({ feed: game({ chat: [{ playerID: BOB.inGame, message: 'income check?', turn: 2 }] }) });
    const chat = (await plan({ view: 'full' })).chat as { messages: Array<{ fromId: number; advice: Record<string, unknown> }> };
    expect(chat.messages.find((m) => m.fromId === BOB_ID)!.advice.yourNoteOn).toBe(BOB_ID);
    expect(JSON.stringify(chat)).not.toContain('ZEBRAFISH');
  });
});

describe('warapp_profile_opponents', () => {
  it("keeps my note beside the profile, as my words, apart from what was counted", async () => {
    await start({ pages: SIGNED_IN });
    type Profile = { opponents: Array<Record<string, unknown> & { player: { id: number } }>; yourNotes?: { about: string } };
    const read = async () => payload<Profile>(await h!.call('warapp_profile_opponents', { game_id: GAME }));
    const without = await read();
    await reopen({});
    const p = await read();
    const { yourNote, ...rest } = p.opponents.find((o) => o.player.id === BOB_ID)!;
    expect(yourNote).toMatchObject({ text: `⟦${NOTE}⟧` });
    expect(rest).toEqual(without.opponents.find((o) => o.player.id === BOB_ID));
    expect(p.opponents.find((o) => o.player.id === CAT_ID)).not.toHaveProperty('yourNote');
    expect(p.yourNotes?.about).toMatch(/own words/);
  });
});

/** Every file under `dir` holding `text`, as relative paths. */
function holding(dir: string, text: string, sub = ''): string[] {
  return readdirSync(join(dir, sub)).flatMap((n) => {
    const rel = sub ? `${sub}/${n}` : n;
    if (statSync(join(dir, rel)).isDirectory()) return holding(dir, text, rel);
    return readFileSync(join(dir, rel), 'utf8').includes(text) ? [rel] : [];
  });
}

describe('where a note may go', () => {
  it('not to a player, the decision log, the profiles, the logs or an export, whichever tool read it', async () => {
    const lines: string[] = [];
    const take = (chunk: unknown) => (lines.push(String(chunk)), true);
    vi.spyOn(process.stderr, 'write').mockImplementation(take as never);
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a) => void take(a.join(' ')));
    await start({ env: { WARAPP_CALL_LOG: 'on', WARAPP_CHAT_AUTOMATION: 'on' } });
    for (const [tool, args] of [
      ['warapp_plan_turn', { view: 'full' }],
      ['warapp_plan_turn', {}],
      ['warapp_advise_diplomacy', {}],
      ['warapp_profile_opponents', {}],
      ['warapp_get_chat', {}],
    ] as const) {
      const res = await h!.call(tool, { game_id: GAME, ...args });
      expect(res.isError, tool).toBeFalsy();
      for (const m of textOf(res).matchAll(/"(?:draft|message)":"([^"]*)"/g)) expect(m[1], tool).not.toContain('ZEBRAFISH');
    }
    const queue = await h!.call('warapp_turn_queue', {});
    expect(queue.isError).toBeFalsy();
    mkdirSync(join(h!.dataDir, 'relations'), { recursive: true });
    writeFileSync(join(h!.dataDir, 'relations', 'players.salt'), 'a'.repeat(32));
    const out = await collectExport(h!.dataDir, { account: ME });
    vi.restoreAllMocks();

    expect(holding(h!.dataDir, 'ZEBRAFISH')).toEqual([`player-notes/${ME}-${BOB.inGame}.json`]);
    expect(readdirSync(playerNotesDir(h!.dataDir)).sort()).toEqual([`${ME}-${CAT.inGame}.json`, `${ME}-${BOB.inGame}.json`].sort());
    expect(out.files.length).toBeGreaterThan(0);
    expect(out.files.some((f) => f.path.startsWith('player-notes') || f.bytes.includes('ZEBRAFISH'))).toBe(false);
    expect(lines.join('\n')).not.toContain('ZEBRAFISH');
    const sent = h!.bridge.requests.filter((r) => r.method !== 'GET');
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toContain('ZEBRAFISH');
  });
});
