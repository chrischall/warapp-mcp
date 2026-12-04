// #791 item 8: the per-game strategy note on disk, per game and account.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_GAME_NOTE_CHARS,
  MAX_GAME_NOTES,
  cleanNote,
  dropGameNotes,
  gameNotePath,
  gameNotesDir,
  notePreview,
  readGameNote,
  writeGameNote,
} from '../src/game-note-store.js';

const NOW = new Date('2026-12-03T10:00:00Z');
const fresh = () => mkdtempSync(join(tmpdir(), 'game-note-'));

describe('#791 game note store', () => {
  it('round-trips a note, 0600 in a 0700 folder, keyed by game and account', async () => {
    const dir = fresh();
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    expect(await writeGameNote(dir, 7, 10, { text: 'South written off; expand via the east.', turn: 5, now: NOW })).toBe('written');
    expect(await readGameNote(dir, 7, 10)).toEqual({ text: 'South written off; expand via the east.', turn: 5, updatedAt: NOW.toISOString(), ownerApproves: false });
    expect(await readGameNote(dir, 7, 11)).toBeUndefined();
    expect(await readGameNote(dir, 8, 10)).toBeUndefined();
    expect(statSync(gameNotePath(dir, 7, 10)).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(gameNotePath(dir, 7, 10))).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(gameNotePath(dir, 7, 10), 'utf8'))).toEqual({
      version: 1,
      gameId: 7,
      playerId: 10,
      text: 'South written off; expand via the east.',
      turn: 5,
      updatedAt: NOW.toISOString(),
    });
    expect(readdirSync(gameNotesDir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('replaces the note on a second write, and an empty or blank note clears it', async () => {
    const dir = fresh();
    await writeGameNote(dir, 7, 10, { text: 'first', turn: 1, now: NOW });
    await writeGameNote(dir, 7, 10, { text: 'second', turn: 2, now: NOW });
    expect((await readGameNote(dir, 7, 10))?.text).toBe('second');
    expect(await writeGameNote(dir, 7, 10, { text: '  \n ', turn: 2, now: NOW })).toBe('cleared');
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    expect(await writeGameNote(dir, 7, 10, { text: '', turn: 2, now: NOW })).toBe('cleared');
  });

  it('strips control characters, keeps line breaks, caps the length', () => {
    expect(cleanNote('ally\u0007 X‮;\r\npromised​ Y\t ok')).toBe('ally X;\npromised Y ok');
    expect(cleanNote('a\n\n\n\n\nb')).toBe('a\n\nb');
    const long = cleanNote('x'.repeat(MAX_GAME_NOTE_CHARS + 50));
    expect([...long].length).toBe(MAX_GAME_NOTE_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  it('the preview is one line of at most 80 characters', () => {
    expect(notePreview('short\nnote')).toBe('short note');
    const p = notePreview('y'.repeat(200));
    expect([...p].length).toBe(80);
    expect(p.endsWith('…')).toBe(true);
  });

  it('reads loosely: a bad file, another game or account inside, or a wrong shape is no note', async () => {
    const dir = fresh();
    mkdirSync(gameNotesDir(dir), { recursive: true });
    writeFileSync(gameNotePath(dir, 7, 10), 'not json');
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    writeFileSync(gameNotePath(dir, 7, 10), JSON.stringify({ version: 1, gameId: 8, playerId: 10, text: 'x', turn: 1, updatedAt: NOW.toISOString() }));
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    writeFileSync(gameNotePath(dir, 7, 10), JSON.stringify({ version: 1, gameId: 7, playerId: 10, text: 5, turn: 1, updatedAt: NOW.toISOString() }));
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    // A file edited by hand is cleaned and capped on read.
    writeFileSync(gameNotePath(dir, 7, 10), JSON.stringify({ version: 1, gameId: 7, playerId: 10, text: 'a\u0000b', turn: 'x', updatedAt: 3 }));
    expect(await readGameNote(dir, 7, 10)).toEqual({ text: 'ab', turn: null, updatedAt: null, ownerApproves: false });
    // A bad file is replaced by the next write.
    expect(await writeGameNote(dir, 7, 10, { text: 'new', turn: 3, now: NOW })).toBe('written');
    expect((await readGameNote(dir, 7, 10))?.text).toBe('new');
  });

  it('never throws: an unwritable folder is a failed write', async () => {
    const dir = fresh();
    writeFileSync(gameNotesDir(dir), 'a file where the folder goes');
    expect(await writeGameNote(dir, 7, 10, { text: 'x', turn: 1, now: NOW })).toBe('failed');
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    await expect(dropGameNotes(dir, 10, [7])).resolves.toBe(0);
  });

  it(`keeps at most ${MAX_GAME_NOTES} notes, the least recently written dropped`, async () => {
    const dir = fresh();
    mkdirSync(gameNotesDir(dir), { recursive: true });
    for (let g = 1; g <= MAX_GAME_NOTES; g++) {
      const p = gameNotePath(dir, g, 10);
      writeFileSync(p, JSON.stringify({ version: 1, gameId: g, playerId: 10, text: 'n', turn: 1, updatedAt: NOW.toISOString() }));
      const when = new Date(Date.UTC(2026, 0, 1, 0, g));
      utimesSync(p, when, when);
    }
    await writeGameNote(dir, 9999, 10, { text: 'newest', turn: 1, now: NOW });
    const names = readdirSync(gameNotesDir(dir));
    expect(names.length).toBe(MAX_GAME_NOTES);
    expect(names).not.toContain('1-10.json');
    expect(names).toContain('2-10.json');
    expect(names).toContain('9999-10.json');
  });

  it("drops the account's notes of the games given (finished), never another account's", async () => {
    const dir = fresh();
    await writeGameNote(dir, 7, 10, { text: 'a', turn: 1, now: NOW });
    await writeGameNote(dir, 8, 10, { text: 'b', turn: 1, now: NOW });
    await writeGameNote(dir, 7, 11, { text: 'c', turn: 1, now: NOW });
    expect(await dropGameNotes(dir, 10, [7, 99])).toBe(1);
    expect(await readGameNote(dir, 7, 10)).toBeUndefined();
    expect((await readGameNote(dir, 8, 10))?.text).toBe('b');
    expect((await readGameNote(dir, 7, 11))?.text).toBe('c');
  });
});
