// The cache of the owner's private notes on players (src/player-notes.ts), so a run over many games does not fetch a
// page per seat per call. Per account and player, at `<dataDir>/player-notes/<accountId>-<bare playerId>.json`
// (`{ version: 1, accountId, playerId, text, truncated, readAt, games }`), 0600 in a 0700 folder, written atomically
// under the in-process path lock, as src/game-note-store.ts is. `text` is '' for a player with no note: that is an
// answer, and cached. `games` is the turn of each game the note was read for: within that turn it is not read again.
// Without a game a read stands for NO_GAME_MAX_AGE_MS. A read that fails is thrown to the caller and nothing is kept,
// so "could not be read" never becomes "no note".
// The owner's words about other people: never in a log, the decision log or the state export (src/state-bundle.ts
// exports an allowlist without this folder), and never a planner input.
// Bounded: the text at most MAX_PLAYER_NOTE_CHARS, a file at most MAX_PLAYER_NOTE_BYTES, MAX_PLAYER_NOTES files.
import { chmod, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanNoteText, pruneNoteFiles } from './game-note-store.js';
import { writeJsonAtomic } from './map-store.js';
import { withPathLock } from './path-lock.js';
import { isRecord, isSafeInt } from './scalars.js';

/** The most characters (code points) of a note that are kept; the rest is cut and `truncated` says so. */
export const MAX_PLAYER_NOTE_CHARS = 4000;
/** A bigger cache file is not read. Well over the largest one written. */
export const MAX_PLAYER_NOTE_BYTES = 64 * 1024;
/** The most notes kept, across accounts; the least recently written go first. */
export const MAX_PLAYER_NOTES = 500;
/** The most games one note remembers its read turn for; the lowest (oldest) game ids go first. */
export const MAX_PLAYER_NOTE_GAMES = 50;
/** How long a read stands for a caller that names no game in play. */
export const NO_GAME_MAX_AGE_MS = 10 * 60_000;

const VERSION = 1;

export const playerNotesDir = (dir: string) => join(dir, 'player-notes');
export const playerNotePath = (dir: string, accountId: number, playerId: number) => join(playerNotesDir(dir), `${accountId}-${playerId}.json`);

export interface KeptPlayerNote {
  /** The note, cleaned; '' when the player has none. */
  text: string;
  /** The note was longer than is kept. */
  truncated: boolean;
  /** When the page was read (ISO). */
  readAt: string;
  /** Game id → the turn the note was last read for. */
  games: Record<string, number>;
}

export interface PlayerNote extends Omit<KeptPlayerNote, 'games'> {
  /** Answered from the cache, with no page read. */
  cached: boolean;
}

/** What is kept on `playerId` as `accountId`; `undefined` when nothing, or nothing usable. Never throws. */
export async function readPlayerNote(dir: string, accountId: number, playerId: number): Promise<KeptPlayerNote | undefined> {
  try {
    const path = playerNotePath(dir, accountId, playerId);
    if ((await stat(path)).size > MAX_PLAYER_NOTE_BYTES) return undefined;
    const c: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!isRecord(c) || c.version !== VERSION || c.accountId !== accountId || c.playerId !== playerId) return undefined;
    if (typeof c.text !== 'string' || typeof c.readAt !== 'string' || Number.isNaN(Date.parse(c.readAt)) || !isRecord(c.games)) return undefined;
    const games: Record<string, number> = {};
    for (const [id, turn] of Object.entries(c.games)) if (/^\d+$/.test(id) && isSafeInt(turn)) games[id] = turn;
    return { text: c.text, truncated: c.truncated === true, readAt: c.readAt, games };
  } catch {
    return undefined;
  }
}

/** Whether a kept note answers this call without a page read. */
export function noteStands(kept: KeptPlayerNote, game: { id: number; turn: number } | undefined, now: Date): boolean {
  if (game) return (kept.games[String(game.id)] ?? -1) >= game.turn;
  const age = now.getTime() - Date.parse(kept.readAt);
  return age >= 0 && age < NO_GAME_MAX_AGE_MS;
}

/**
 * The note on `playerId` as `accountId`: the kept one when it stands, else `read()` (the raw note, '' for none), cleaned,
 * capped and kept. `read` throws when the page could not be read; that is thrown on and the cache stays as it was. A
 * cache that cannot be written still answers.
 */
export async function cachedPlayerNote(
  dir: string | undefined,
  accountId: number,
  playerId: number,
  opts: { game?: { id: number; turn: number }; now?: Date; read: () => Promise<string> },
): Promise<PlayerNote> {
  const now = opts.now ?? new Date();
  const fetched = async (): Promise<PlayerNote> => {
    const chars = [...cleanNoteText(await opts.read())];
    return { text: chars.slice(0, MAX_PLAYER_NOTE_CHARS).join(''), truncated: chars.length > MAX_PLAYER_NOTE_CHARS, readAt: now.toISOString(), cached: false };
  };
  if (!dir) return fetched();
  const path = playerNotePath(dir, accountId, playerId);
  // The page read is inside the lock, so overlapping calls on one player make one read.
  return withPathLock(path, async () => {
    const kept = await readPlayerNote(dir, accountId, playerId);
    if (kept && noteStands(kept, opts.game, now)) return { text: kept.text, truncated: kept.truncated, readAt: kept.readAt, cached: true };
    const note = await fetched();
    try {
      const folder = playerNotesDir(dir);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await chmod(folder, 0o700);
      const { cached: _cached, ...body } = note;
      await writeJsonAtomic(path, folder, { version: VERSION, accountId, playerId, ...body, games: gamesWith(kept?.games ?? {}, opts.game) });
      await pruneNoteFiles(folder, MAX_PLAYER_NOTES);
    } catch {
      // Not kept: the next call reads again.
    }
    return note;
  });
}

/** `games` with this one's turn, at most {@link MAX_PLAYER_NOTE_GAMES}: the lowest other ids go first. */
function gamesWith(games: Record<string, number>, game: { id: number; turn: number } | undefined): Record<string, number> {
  if (!game) return games;
  const others = Object.entries(games)
    .filter(([id]) => id !== String(game.id))
    .sort(([a], [b]) => Number(b) - Number(a))
    .slice(0, MAX_PLAYER_NOTE_GAMES - 1);
  return { ...Object.fromEntries(others), [game.id]: game.turn };
}
