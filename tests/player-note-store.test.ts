// The cache of the owner's private notes on players: per account and player, refreshed at most once per game turn.
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_PLAYER_NOTE_BYTES,
  MAX_PLAYER_NOTE_CHARS,
  MAX_PLAYER_NOTE_GAMES,
  MAX_PLAYER_NOTES,
  NO_GAME_MAX_AGE_MS,
  cachedPlayerNote,
  playerNotePath,
  playerNotesDir,
  readPlayerNote,
} from '../src/player-note-store.js';

const ME = 3312345644;
const BOB = 765432;
const T0 = Date.parse('2026-12-18T10:00:00Z');
const fresh = () => mkdtempSync(join(tmpdir(), 'player-note-'));
const reader = (...texts: string[]) => {
  let i = 0;
  return vi.fn(async () => texts[Math.min(i++, texts.length - 1)]!);
};
const at = (min = 0) => new Date(T0 + min * 60_000);

describe('player note cache', () => {
  it('keeps a note 0600 in a 0700 folder, keyed by account and player', async () => {
    const dir = fresh();
    const read = reader('keeps truces');
    const got = await cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 3 }, now: at(), read });
    expect(got).toEqual({ text: 'keeps truces', truncated: false, readAt: at().toISOString(), cached: false });
    const path = playerNotePath(dir, ME, BOB);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
    expect(readdirSync(playerNotesDir(dir))).toEqual([`${ME}-${BOB}.json`]);
    expect(await readPlayerNote(dir, ME + 1, BOB)).toBeUndefined();
    expect(await readPlayerNote(dir, ME, BOB + 1)).toBeUndefined();
  });

  it('reads at most once per game turn, and again on the next turn', async () => {
    const dir = fresh();
    const read = reader('one', 'two');
    const ask = (turn: number, min: number) => cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn }, now: at(min), read });
    await ask(3, 0);
    expect(await ask(3, 5000)).toMatchObject({ text: 'one', cached: true, readAt: at().toISOString() });
    expect(await ask(4, 5001)).toMatchObject({ text: 'two', cached: false });
    // A game read that lags a turn behind does not bring the page read back.
    expect(await ask(3, 5002)).toMatchObject({ text: 'two', cached: true });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('two games sharing a player do not undo each other', async () => {
    const dir = fresh();
    const read = reader('x');
    for (let i = 0; i < 3; i++) for (const id of [7, 8]) await cachedPlayerNote(dir, ME, BOB, { game: { id, turn: 3 }, now: at(i), read });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('overlapping calls in one turn make one read', async () => {
    const dir = fresh();
    const read = reader('x');
    const all = await Promise.all([1, 2, 3].map(() => cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 3 }, now: at(), read })));
    expect(read).toHaveBeenCalledTimes(1);
    expect(all.map((a) => a.text)).toEqual(['x', 'x', 'x']);
  });

  it('without a game, a read stands for a short time only', async () => {
    const dir = fresh();
    const read = reader('one', 'two', 'three');
    const ask = (ms: number) => cachedPlayerNote(dir, ME, BOB, { now: new Date(T0 + ms), read });
    await ask(0);
    expect(await ask(NO_GAME_MAX_AGE_MS - 1)).toMatchObject({ text: 'one', cached: true });
    expect(await ask(NO_GAME_MAX_AGE_MS)).toMatchObject({ text: 'two', cached: false });
    // A clock set back does not keep it for ever.
    expect(await ask(-1)).toMatchObject({ text: 'three', cached: false });
  });

  it('keeps that there is no note, and replaces an old note with it', async () => {
    const dir = fresh();
    const read = reader('old', '');
    await cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 3 }, now: at(), read });
    expect(await cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 4 }, now: at(), read })).toMatchObject({ text: '', cached: false });
    expect(await cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 4 }, now: at(), read })).toMatchObject({ text: '', cached: true });
    expect(readFileSync(playerNotePath(dir, ME, BOB), 'utf8')).not.toContain('old');
  });

  it('a read that fails is thrown and keeps nothing: the next call reads again', async () => {
    const dir = fresh();
    const bad = async () => {
      throw new Error('unreadable');
    };
    const opts = { game: { id: 7, turn: 3 }, now: at() };
    await expect(cachedPlayerNote(dir, ME, BOB, { ...opts, read: bad })).rejects.toThrow('unreadable');
    expect(await readPlayerNote(dir, ME, BOB)).toBeUndefined();
    await cachedPlayerNote(dir, ME, BOB, { ...opts, read: reader('x') });
    await expect(cachedPlayerNote(dir, ME, BOB, { game: { id: 7, turn: 4 }, now: at(), read: bad })).rejects.toThrow('unreadable');
    expect(await readPlayerNote(dir, ME, BOB)).toMatchObject({ text: 'x', games: { 7: 3 } });
  });

  it('cleans and caps the text, and says when it was cut', async () => {
    const dir = fresh();
    const long = await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('y'.repeat(MAX_PLAYER_NOTE_CHARS + 1)) });
    expect([...long.text]).toHaveLength(MAX_PLAYER_NOTE_CHARS);
    expect(long.truncated).toBe(true);
    expect(await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('never') })).toMatchObject({ truncated: true, cached: true });
    const odd = await cachedPlayerNote(dir, ME, BOB + 1, { now: at(), read: reader('a\u0007\u202e\r\nb') });
    expect(odd).toMatchObject({ text: 'a\nb', truncated: false });
  });

  it('the largest note it writes is one it reads back', async () => {
    const dir = fresh();
    await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('"\u{1F600}'.repeat(MAX_PLAYER_NOTE_CHARS)) });
    expect(statSync(playerNotePath(dir, ME, BOB)).size).toBeLessThan(MAX_PLAYER_NOTE_BYTES);
    expect(await readPlayerNote(dir, ME, BOB)).toBeDefined();
  });

  it('an unusable or oversized file is no cache, and is replaced', async () => {
    const good = { version: 1, accountId: ME, playerId: BOB, text: 'x', truncated: false, readAt: at().toISOString(), games: {} };
    for (const body of ['{ not json', '[]', JSON.stringify({ ...good, accountId: 1 }), JSON.stringify({ ...good, readAt: 'never' }), JSON.stringify({ ...good, text: undefined }), JSON.stringify({ ...good, version: 2 }), JSON.stringify({ ...good, pad: 'p'.repeat(MAX_PLAYER_NOTE_BYTES) })]) {
      const dir = fresh();
      mkdirSync(playerNotesDir(dir));
      writeFileSync(playerNotePath(dir, ME, BOB), body);
      expect(await readPlayerNote(dir, ME, BOB)).toBeUndefined();
      expect(await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('new') })).toMatchObject({ text: 'new', cached: false });
      expect(await readPlayerNote(dir, ME, BOB)).toMatchObject({ text: 'new' });
    }
  });

  it('bounds the games it remembers per note and the notes it keeps', async () => {
    const dir = fresh();
    for (let g = 1; g <= MAX_PLAYER_NOTE_GAMES + 3; g++) await cachedPlayerNote(dir, ME, BOB, { game: { id: g, turn: 1 }, now: at(g), read: reader('x') });
    const games = (await readPlayerNote(dir, ME, BOB))!.games;
    expect(Object.keys(games)).toHaveLength(MAX_PLAYER_NOTE_GAMES);
    expect(games).toHaveProperty(String(MAX_PLAYER_NOTE_GAMES + 3));

    const full = fresh();
    mkdirSync(playerNotesDir(full), { mode: 0o700 });
    for (let i = 1; i <= MAX_PLAYER_NOTES; i++) {
      const p = playerNotePath(full, ME, i);
      writeFileSync(p, '{}');
      utimesSync(p, 1000 + i, 1000 + i);
    }
    await cachedPlayerNote(full, ME, BOB, { now: at(), read: reader('x') });
    const names = readdirSync(playerNotesDir(full));
    expect(names).toHaveLength(MAX_PLAYER_NOTES);
    expect(names).not.toContain(`${ME}-1.json`);
    expect(names).toContain(`${ME}-${BOB}.json`);
  });

  it('an unwritable or missing data directory still answers', async () => {
    const dir = fresh();
    writeFileSync(playerNotesDir(dir), 'a file where the folder goes');
    expect(await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('x') })).toMatchObject({ text: 'x', cached: false });
    expect(await cachedPlayerNote(undefined, ME, BOB, { now: at(), read: reader('y') })).toMatchObject({ text: 'y', cached: false });
  });

  it('a folder left open to others is closed', async () => {
    const dir = fresh();
    mkdirSync(playerNotesDir(dir));
    chmodSync(playerNotesDir(dir), 0o755);
    await cachedPlayerNote(dir, ME, BOB, { now: at(), read: reader('x') });
    expect(statSync(playerNotesDir(dir)).mode & 0o777).toBe(0o700);
  });
});
