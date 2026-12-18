// #791 item 8: the model's own running strategy note per game (its intent: "the south written off; expand via the
// east", "ally X; promised Y"), so a later call or another session reads it instead of re-deriving it. Per game and
// account, at `<dataDir>/game-notes/<gameId>-<playerId>.json` (`{ version: 1, gameId, playerId, text, turn, updatedAt,
// ownerApproves? }`: the owner-approves flag, gameplay review of #886, kept with the note and set on its own;
// the siege store's naming), 0600 in a 0700 folder, written atomically under the in-process path lock. Written only by
// warapp_set_game_note (this server's own data: nothing reaches war.app or a player); read by warapp_plan_turn (every
// view, `gameNote`) and warapp_my_games' triage rows (`note`, the first 80 characters). Never a planner input.
// Bounded: the text at most MAX_GAME_NOTE_CHARS, cleaned of control characters on write and on read; at most
// MAX_GAME_NOTES files, the least recently written dropped; an account's notes of its finished games are dropped by
// warapp_my_games (`dropGameNotes`). Reads are loose: an unusable file is no note; nothing here throws.
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonAtomic } from './map-store.js';
import { withPathLock } from './path-lock.js';
import { isRecord, isSafeInt } from './scalars.js';

/** The most characters a note keeps (an ellipsis marks a cut). */
export const MAX_GAME_NOTE_CHARS = 2000;
/** The most note files kept, across games and accounts. */
export const MAX_GAME_NOTES = 200;
/** The most characters of a note a triage row shows. */
export const NOTE_PREVIEW_CHARS = 80;

const VERSION = 1;
const NOTE_FILE = /^\d+-\d+\.json$/;

export const gameNotesDir = (dir: string) => join(dir, 'game-notes');
export const gameNotePath = (dir: string, gameId: number, playerId: number) => join(gameNotesDir(dir), `${gameId}-${playerId}.json`);

export interface GameNote {
  text: string;
  /** The turn being played when it was written (`null`: not known). */
  turn: number | null;
  /** When it was written (ISO; `null`: not known). */
  updatedAt: string | null;
  /** The owner approves this game's turns himself (gameplay review of #886): kept with the note, set on its own. */
  ownerApproves: boolean;
}

const cap = (s: string, max: number): string => {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s;
};

/**
 * A note made safe to store and show: NFKC, line breaks kept (as `\n`, at most one blank line in a row), every other
 * control, format or default-ignorable character dropped (tabs become spaces), runs of spaces collapsed, each line
 * trimmed, capped at {@link MAX_GAME_NOTE_CHARS}.
 */
export function cleanNote(raw: unknown): string {
  return cap(cleanNoteText(raw), MAX_GAME_NOTE_CHARS);
}

/** #808: a note's length as the store counts it (code points after {@link cleanNote}'s cleaning, before the cap). */
export function noteLength(raw: unknown): number {
  return [...cleanNoteText(raw)].length;
}

/** {@link cleanNote} without the cap (shared with the private notes on players, src/player-notes.ts). */
export function cleanNoteText(raw: unknown): string {
  let s: string;
  try {
    s = String(raw ?? '');
  } catch {
    s = '';
  }
  return s
    .normalize('NFKC')
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
    .replace(/[\t\v\f]/g, ' ')
    .replace(/[^\S\n]*\n[^\S\n]*/g, '\n')
    .replace(/(?!\n)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '')
    .replace(/ {2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** A note on one line, at most {@link NOTE_PREVIEW_CHARS} characters. */
export const notePreview = (text: string): string => cap(text.replace(/\s+/g, ' ').trim(), NOTE_PREVIEW_CHARS);

/** The note kept for `gameId` as `playerId`; `undefined` when none or unusable. Never throws. */
export async function readGameNote(dir: string, gameId: number, playerId: number): Promise<GameNote | undefined> {
  try {
    const c: unknown = JSON.parse(await readFile(gameNotePath(dir, gameId, playerId), 'utf8'));
    if (!isRecord(c) || c.gameId !== gameId || c.playerId !== playerId || typeof c.text !== 'string') return undefined;
    const text = cleanNote(c.text);
    const ownerApproves = c.ownerApproves === true;
    if (!text && !ownerApproves) return undefined;
    return {
      text,
      turn: isSafeInt(c.turn) ? c.turn : null,
      updatedAt: typeof c.updatedAt === 'string' && !Number.isNaN(Date.parse(c.updatedAt)) ? c.updatedAt : null,
      ownerApproves,
    };
  } catch {
    return undefined;
  }
}

export type NoteWrite = 'written' | 'cleared' | 'failed';

/**
 * Keep the note, atomically, 0600; then bound the folder. `text` and `ownerApproves` each replace the kept value only
 * when given (an empty text clears the text, never the flag); with neither text nor flag left the file is deleted.
 * Never throws.
 */
export async function writeGameNote(
  dir: string,
  gameId: number,
  playerId: number,
  note: { text?: string; ownerApproves?: boolean; turn: number | null; now?: Date },
): Promise<NoteWrite> {
  const path = gameNotePath(dir, gameId, playerId);
  return withPathLock(path, async (): Promise<NoteWrite> => {
    try {
      const prev = note.text === undefined || note.ownerApproves === undefined ? await readGameNote(dir, gameId, playerId) : undefined;
      const text = note.text !== undefined ? cleanNote(note.text) : (prev?.text ?? '');
      const ownerApproves = note.ownerApproves ?? prev?.ownerApproves ?? false;
      if (!text && !ownerApproves) {
        await rm(path, { force: true });
        return 'cleared';
      }
      const now = (note.now ?? new Date()).toISOString();
      // The turn and time say when the text was written: a flag-only change keeps them.
      const turn = note.text === undefined && prev ? prev.turn : note.turn;
      const updatedAt = note.text === undefined && prev?.updatedAt ? prev.updatedAt : now;
      await writeJsonAtomic(path, gameNotesDir(dir), { version: VERSION, gameId, playerId, text, turn, updatedAt, ...(ownerApproves ? { ownerApproves: true } : {}) });
      await pruneNoteFiles(gameNotesDir(dir), MAX_GAME_NOTES).catch(() => undefined);
      return 'written';
    } catch {
      return 'failed';
    }
  });
}

/** Delete `playerId`'s notes of `gameIds` (games that finished). How many went; never throws. */
export async function dropGameNotes(dir: string, playerId: number, gameIds: readonly number[]): Promise<number> {
  let dropped = 0;
  for (const g of new Set(gameIds)) {
    const path = gameNotePath(dir, g, playerId);
    const gone = await withPathLock(path, async () => {
      try {
        await stat(path);
      } catch {
        return false;
      }
      try {
        await rm(path, { force: true });
        return true;
      } catch {
        return false;
      }
    });
    if (gone) dropped++;
  }
  return dropped;
}

/** Keep at most `max` note files in `folder`, the least recently written dropped (shared with src/player-note-store.ts). */
export async function pruneNoteFiles(folder: string, max: number): Promise<void> {
  const names = (await readdir(folder).catch(() => [] as string[])).filter((n) => NOTE_FILE.test(n));
  if (names.length <= max) return;
  const withTimes = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(folder, n)).catch(() => undefined))?.mtimeMs ?? 0 })));
  withTimes.sort((a, b) => a.t - b.t);
  for (const { n } of withTimes.slice(0, names.length - max)) await rm(join(folder, n), { force: true }).catch(() => undefined);
}
