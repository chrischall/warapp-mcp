// The players I have a private conversation with in a game (#1109): their in-game ids, newest first, so a chat read asks
// their private history first. war.app's GameRefresh leaves out private messages it counts as seen, and the history
// read is one request per counterpart (RetrievePrivateMessageHistory): in a game of hundreds of seats only a few can
// be asked per read, and asking the lowest ids missed every real conversation. Local only, at
// `<dataDir>/chat/<gameId>-private.json`, name-free: ids only, never a message or a name. Keyed to the account (its
// GameFeed id). Best effort: the store never throws.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { updateJson } from './map-store.js';
import { isRecord } from './scalars.js';

/** The most counterparts kept per game. */
export const MAX_KEPT_COUNTERPARTS = 64;

export const privateCounterpartsPath = (dir: string, gameId: number) => join(dir, 'chat', `${gameId}-private.json`);

interface Stored {
  gameId: number;
  playerId: number;
  counterparts: number[];
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

function storedOf(v: unknown, gameId: number, playerId: number): number[] | undefined {
  if (!isRecord(v) || v.gameId !== gameId || v.playerId !== playerId || !Array.isArray(v.counterparts)) return undefined;
  return v.counterparts.filter(isId);
}

/** The counterparts kept for `gameId` as `playerId` (in-game ids, newest first); `[]` when none or unreadable. */
export async function readPrivateCounterparts(dir: string, gameId: number, playerId: number): Promise<number[]> {
  try {
    return storedOf(JSON.parse(await readFile(privateCounterpartsPath(dir, gameId), 'utf8')), gameId, playerId) ?? [];
  } catch {
    return [];
  }
}

/**
 * Keep `ids` as the newest counterparts of `gameId` as `playerId` (in-game ids; the first is the newest), before those
 * already kept, at most {@link MAX_KEPT_COUNTERPARTS}. Nothing written when nothing changes. `true` when written.
 */
export async function rememberPrivateCounterparts(dir: string, gameId: number, playerId: number, ids: readonly number[]): Promise<boolean> {
  const fresh = ids.filter(isId);
  if (!fresh.length) return false;
  try {
    let wrote = false;
    await updateJson(privateCounterpartsPath(dir, gameId), join(dir, 'chat'), (current) => {
      const kept = storedOf(current, gameId, playerId) ?? [];
      const next = [...new Set([...fresh, ...kept])].slice(0, MAX_KEPT_COUNTERPARTS);
      if (next.length === kept.length && next.every((id, i) => id === kept[i])) return undefined;
      wrote = true;
      const out: Stored = { gameId, playerId, counterparts: next };
      return out;
    });
    return wrote;
  } catch {
    return false;
  }
}
