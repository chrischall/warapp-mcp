// #791 item 8: warapp_set_game_note keeps the model's own running intent per game in this server's data, and
// warapp_plan_turn (every view) and warapp_my_games' triage rows read it back. Never a planner input. Synthetic board
// on the anonymized lobby fixture's map; no war.app traffic beyond the stubs.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DecodedRequest, ReplyFrame, Writer } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { MAX_GAME_NOTE_CHARS, readGameNote, writeGameNote } from '../src/game-note-store.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';
import { writeLatestGameInfo, type SyntheticTerritory } from './protocol/live-bundle.js';
import { writeGameDetailsAndChat } from './protocol/chat-bundle.js';
import { writeMyGamesReturn, type SyntheticGame } from './protocol/my-games-bundle.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const GAME = 12345678;
const ANN = { feed: '3312345644', inGame: 123456 };
const BOB = { feed: '7176543229', inGame: 765432 };
const SIGNED_IN = { 'https://war.app/InviteToken': `<p>Your invite token is ${ANN.feed}</p>` };

function game(state = 'Playing'): Record<string, unknown> {
  const f = lobbyFixture();
  const players = (f.players as Array<Record<string, string>>).map((p, i) =>
    i === 0 ? { ...p, id: ANN.feed, name: 'Ann' } : i === 1 ? { ...p, id: BOB.feed, name: 'Bob' } : p,
  );
  return { ...f, state, numberOfTurns: '2', players };
}

const BOARD: SyntheticTerritory[] = [
  { id: 159, fogLevel: 1, owner: ANN.inGame, armies: 6 },
  { id: 161, fogLevel: 1, owner: ANN.inGame, armies: 3 },
  { id: 157, fogLevel: 2, owner: 0, armies: 2 },
  { id: 158, fogLevel: 1, owner: BOB.inGame, armies: 7 },
  { id: 135, fogLevel: 4, owner: -1, armies: 0, fogged: true },
];

async function harness(dataDir: string, state = 'Playing'): Promise<Harness> {
  return liveHarness({
    feed: [game(state)],
    pages: SIGNED_IN,
    dataDir,
    warapp: (req: DecodedRequest): Partial<ReplyFrame> => {
      if (req.method === Method.GetLatestGameInfo) return { body: (w) => writeLatestGameInfo(w, BOARD, [ANN.inGame]) };
      if (req.method === Method.GameRefresh) return { body: (w) => writeGameDetailsAndChat(w, null, [{ id: ANN.inGame }, { id: BOB.inGame }]) };
      throw new Error(`unexpected method ${req.method}`);
    },
  });
}

const tmp = () => mkdtempSync(join(tmpdir(), 'warapp-note-'));
const plan = async (args: Record<string, unknown> = {}) => h!.call('warapp_plan_turn', { structured: false, game_id: GAME, ...args });
const NOTE = 'South written off; expand via the east.\nAlly with player 7176543229 until turn 9.';

describe('warapp_set_game_note (#791 item 8)', () => {
  it('keeps the note for the signed-in account, with the turn, and reports it; nothing goes to war.app', async () => {
    const dir = tmp();
    h = await harness(dir);
    const before = h.exchanges.length;
    const p = payload<Record<string, unknown>>(await h.call('warapp_set_game_note', { game_id: GAME, note: NOTE }));
    expect(p).toMatchObject({ game: { id: GAME, turn: 3 }, player: { id: Number(ANN.feed) }, status: 'written', gameNote: { text: NOTE, turn: 3 } });
    // No /Services request: only the GameFeed read and the account's invite-token page.
    expect(h.exchanges.length).toBe(before);
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toMatchObject({ text: NOTE, turn: 3 });
  });

  it('an empty note clears it', async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, Number(ANN.feed), { text: 'old', turn: 1 });
    h = await harness(dir);
    const p = payload<Record<string, unknown>>(await h.call('warapp_set_game_note', { game_id: GAME, note: '' }));
    expect(p).toMatchObject({ status: 'cleared' });
    expect(p).not.toHaveProperty('gameNote');
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toBeUndefined();
  });

  it('strips control characters and refuses a note over the cap', async () => {
    const dir = tmp();
    h = await harness(dir);
    const p = payload<{ gameNote: { text: string } }>(await h.call('warapp_set_game_note', { game_id: GAME, note: 'hold\u0007 the east‮' }));
    expect(p.gameNote.text).toBe('hold the east');
    const res = await h.call('warapp_set_game_note', { game_id: GAME, note: 'x'.repeat(MAX_GAME_NOTE_CHARS + 1) });
    expect(res.isError).toBe(true);
  });

  it('#808: counts the cap as the store does (NFKC code points), so nothing is cut silently', async () => {
    const dir = tmp();
    h = await harness(dir);
    // U+FDFA is one code point that NFKC expands to 18: 1,990 + 18 is over the cap once stored, so it is refused.
    const expands = await h.call('warapp_set_game_note', { game_id: GAME, note: `${'x'.repeat(MAX_GAME_NOTE_CHARS - 10)}\uFDFA` });
    expect(expands.isError).toBe(true);
    expect(textOf(expands)).toMatch(/2,?008/);
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toBeUndefined();
    // An astral character is two UTF-16 units but one code point: the full cap of them is kept whole.
    const astral = '\u{1F600}'.repeat(MAX_GAME_NOTE_CHARS);
    const ok = payload<{ gameNote: { text: string } }>(await h.call('warapp_set_game_note', { game_id: GAME, note: astral }));
    expect(ok.gameNote.text).toBe(astral);
  });

  it('refuses a finished game: nothing written', async () => {
    const dir = tmp();
    h = await harness(dir, 'Finished');
    const res = await h.call('warapp_set_game_note', { game_id: GAME, note: NOTE });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Finished/);
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toBeUndefined();
  });
});

describe('warapp_plan_turn gameNote (#791 item 8)', () => {
  it('leads every view with the note, and never changes the plan', async () => {
    const dir = tmp();
    h = await harness(dir);
    const without = payload<{ orders: unknown[] }>(await plan());
    const withoutStructured = payload<{ orders: unknown[] }>(await plan({ structured: true }));
    expect(without).not.toHaveProperty('gameNote');
    await h.call('warapp_set_game_note', { game_id: GAME, note: NOTE });
    for (const args of [{}, { view: 'full' }, { structured: true }]) {
      const p = payload<Record<string, unknown>>(await plan(args));
      expect(p.gameNote, JSON.stringify(args)).toMatchObject({ text: NOTE, turn: 3 });
      expect(typeof (p.gameNote as { updatedAt: unknown }).updatedAt).toBe('string');
      // At the top: right after the game and the player.
      expect(Object.keys(p).indexOf('gameNote'), JSON.stringify(args)).toBe(Object.keys(p).indexOf('player') + 1);
    }
    expect(payload<{ orders: unknown[] }>(await plan()).orders).toEqual(without.orders);
    expect(payload<{ orders: unknown[] }>(await plan({ structured: true })).orders).toEqual(withoutStructured.orders);
  });

  it("reads only the planning account's note", async () => {
    const dir = tmp();
    await writeGameNote(dir, GAME, Number(BOB.feed), { text: 'not mine', turn: 1 });
    h = await harness(dir);
    expect(payload<Record<string, unknown>>(await plan())).not.toHaveProperty('gameNote');
  });
});

describe('warapp_my_games triage note (#791 item 8)', () => {
  const ME = { token: '4412345677', inGame: 123456 };
  const seat = (committed: boolean, state = 2) => ({ id: ME.inGame, name: 'Ann', state, committed });
  const other = (id: number) => ({ id, name: `P${id}`, state: 2, committed: true });
  const GAMES: SyntheticGame[] = [
    { id: 3001, name: 'Mine to move', lastTurn: 6, state: 3, players: [seat(false), other(700001)] },
    { id: 3003, name: 'Quiet', lastTurn: 9, state: 3, players: [seat(true), other(700004)] },
    { id: 3009, name: 'Over', lastTurn: 20, state: 4, players: [seat(true, 3), other(700009)] },
  ];

  it("shows the first 80 characters on the game's row, and drops the notes of finished games", async () => {
    const dir = tmp();
    const me = Number(ME.token);
    await writeGameNote(dir, 3001, me, { text: `Expand east.\n${'y'.repeat(200)}`, turn: 7 });
    await writeGameNote(dir, 3009, me, { text: 'game over', turn: 20 });
    await writeGameNote(dir, 3003, me, { ownerApproves: true, turn: 9 });
    h = await liveHarness({
      pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME.token}</p>` },
      dataDir: dir,
      warapp: (req) => {
        if (req.method === Method.GetMyGames) return { body: (w: Writer) => writeMyGamesReturn(w, GAMES) };
        if (req.method === Method.GameRefresh) return { error: { code: 17, message: 'no' } };
        throw new Error(`unexpected method ${req.method}`);
      },
    });
    const rows = payload<{ games: Array<Record<string, unknown>>; triageNote: string }>(await h.call('warapp_my_games', { view: 'triage' }));
    const row = rows.games.find((g) => g.id === 3001)!;
    expect(row.note).toBe(`Expand east. ${'y'.repeat(66)}…`);
    expect([...(row.note as string)].length).toBe(80);
    expect(rows.games.find((g) => g.id === 3003)).not.toHaveProperty('note');
    // The owner-approves flag shows on its row, with no note text.
    expect(rows.games.find((g) => g.id === 3003)!.ownerApproves).toBe(true);
    expect(row).not.toHaveProperty('ownerApproves');
    expect(rows.triageNote).toMatch(/note/);
    // The finished game's note is gone; the game in play keeps its note.
    expect(await readGameNote(dir, 3009, me)).toBeUndefined();
    expect(await readGameNote(dir, 3001, me)).toBeDefined();
  });
});
