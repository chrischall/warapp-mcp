// The persistent map store: GameFeed maps by map id, so a known map is not downloaded again after a
// restart and the cached boards (`<dataDir>/boards/`) can be replayed offline (src/replay.ts).
//
// - `<dataDir>/maps/<mapId>.json`: `{ version: 1, storedAt, map }`, the map exactly as `MapCache` holds
//   it (normalized: territories with adjacency, bonuses with their BASE values — overrides are per game
//   and applied by `mapOf`). Maps are public data. At most MAX_STORED_MAPS files; the least recently
//   used (file mtime, touched on every read and on every memory hit in `MapCache`) is evicted on a
//   write.
//   A mode may carry `territories` (#328: the ids war.app's map details list for it, src/map-details.ts),
//   added by `writeStoredModeTerritories` with the map's `storedAt` unchanged; a mode without them reads
//   as not read yet (never as empty), and a file written before them reads as it did (same version).
//   `MapCache.store` carries them onto a fresh download of the map (src/client.ts) under the stored copy's
//   `storedAt`, so ids read from war.app never gain a new 30 days; a mode whose ids are not all territories
//   of the fresh map is not carried (it is read again).
//   A map maker can publish an edit under the same map id and GameFeed sends no map version, so a
//   stored map is trusted for MAX_MAP_AGE_MS after `storedAt` (the download time, epoch ms) and then
//   reads as absent: the game is fetched with its map again and the fresh copy replaces it (sooner when
//   a feed standing names land the map lacks: src/client.ts `getGame`). A file with
//   no readable `storedAt` is stale. Offline replay (src/replay.ts) reads a map whatever its age.
// - `<dataDir>/maps/games.json`: `{ version: 1, games: [[gameId, mapId], …] }`, newest last, at most
//   MAX_GAME_INDEX entries — which map a game is on, so a game seen before a restart is still asked
//   `GetMap=false`.
// - `<dataDir>/maps/pinned.json` (#586): `{ version: 1, pins: [[gameId, mapId], …] }`, newest last, at most
//   MAX_PINNED_GAMES entries — the maps of games with a decision log (src/decision-log.ts), pinned when a turn
//   is planned and unpinned when the log is pruned. A pinned map is never evicted and does not count toward
//   MAX_STORED_MAPS, so a logged game can still be replayed offline after many other maps were used.
//
// Files are 0600 in a 0700 folder and written atomically; every read is loose (a bad file is ignored,
// and replaced by the next write) and nothing here throws. Another process sharing the data directory
// may lose an index entry to a concurrent write, which only costs one map download.

import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Bonus, DistributionMode, GameMap, Territory } from './normalize.js';
import { readStoredText, writePackedJson } from './packed-file.js';
import { withPathLock } from './path-lock.js';
import { isInt, isIntArray, isRecord } from './scalars.js';

/** Maps kept on disk; the least recently used goes first. */
export const MAX_STORED_MAPS = 40;
/** How long a stored map is trusted before it is downloaded again (30 days). */
export const MAX_MAP_AGE_MS = 30 * 24 * 60 * 60 * 1000;
/** Game → map entries kept in the index; the oldest goes first. */
export const MAX_GAME_INDEX = 500;
/** #586: games whose map is pinned; the oldest pin goes first. As many as the decision log keeps games (1000). */
export const MAX_PINNED_GAMES = 1000;

const VERSION = 1;
const MAP_FILE = /^\d+\.json$/;

export const mapsDir = (dir: string) => join(dir, 'maps');
export const mapStorePath = (dir: string, mapId: number) => join(mapsDir(dir), `${mapId}.json`);
const indexPath = (dir: string) => join(mapsDir(dir), 'games.json');
const pinsPath = (dir: string) => join(mapsDir(dir), 'pinned.json');

/** Write `body` as JSON at `path` atomically (0600; folder 0700). */
export async function writeJsonAtomic(path: string, folder: string, body: unknown): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  // Unique per write: two writers of one path never share (and race on) a temp file.
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, JSON.stringify(body), { mode: 0o600 });
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/**
 * Read a JSON store (the lessons, map records and profile stores): `missing` when there is no file, the parsed
 * object, or `unreadable` (it exists but cannot be read, is not JSON or is not an object).
 */
export async function readJsonStore(path: string): Promise<Record<string, unknown> | 'missing' | 'unreadable'> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable';
  }
  try {
    const v: unknown = JSON.parse(text);
    return isRecord(v) ? v : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

export interface UpdateJsonOptions {
  /**
   * A file that exists but does not parse (or cannot be read) is left as it is and nothing is written
   * (the call returns `undefined`). Without it, such a file reads as absent and the change replaces it.
   */
  keepUnreadable?: boolean;
  /** Stored packed (src/packed-file.ts), for the big per-game files. A packed file is read either way. */
  packed?: boolean;
}

/**
 * Read-modify-write the JSON file at `path` under its in-process path lock (src/path-lock.ts): `mutate`
 * gets the parsed file (`undefined` when absent, or unreadable without `keepUnreadable`) and returns the
 * body to write, or `undefined` to write nothing. The body goes through {@link writeJsonAtomic} (a unique
 * temp file, 0600 in a 0700 `folder`); the result is the body written, else `undefined`. Overlapping
 * updates of one path in this process run one after the other, so none loses another's change; another
 * process sharing the data directory is not covered (the later writer wins, never a torn file). A failed
 * write throws: the stores that promise never to throw catch it.
 */
export async function updateJson<T>(
  path: string,
  folder: string,
  mutate: (current: unknown) => T | undefined | Promise<T | undefined>,
  opts: UpdateJsonOptions = {},
): Promise<T | undefined> {
  return withPathLock(path, async () => {
    let current: unknown;
    try {
      current = JSON.parse(await readStoredText(path));
    } catch (e) {
      if (opts.keepUnreadable && (e as NodeJS.ErrnoException).code !== 'ENOENT') return undefined;
      current = undefined;
    }
    const next = await mutate(current);
    if (next === undefined) return undefined;
    if (opts.packed) await writePackedJson(path, next);
    else await writeJsonAtomic(path, folder, next);
    return next;
  });
}

function territoryOf(t: unknown): Territory | undefined {
  if (!isRecord(t) || !isInt(t.id) || typeof t.name !== 'string' || !isIntArray(t.connectedTo)) return undefined;
  const out: Territory = { id: t.id, name: t.name, connectedTo: t.connectedTo };
  if (isRecord(t.coords) && typeof t.coords.x === 'number' && typeof t.coords.y === 'number') out.coords = { x: t.coords.x, y: t.coords.y };
  return out;
}

function bonusOf(b: unknown): Bonus | undefined {
  if (!isRecord(b) || !isInt(b.id) || typeof b.name !== 'string' || !isInt(b.value)) return undefined;
  if (!isIntArray(b.territoryIds) || !isIntArray(b.bonusIds)) return undefined;
  const out: Bonus = { id: b.id, name: b.name, value: b.value, territoryIds: b.territoryIds, bonusIds: b.bonusIds };
  if (isIntArray(b.unknownIds) && b.unknownIds.length) out.unknownIds = b.unknownIds;
  return out;
}

function modeOf(d: unknown): DistributionMode | undefined {
  if (!isRecord(d) || !isInt(d.id) || typeof d.name !== 'string') return undefined;
  const out: DistributionMode = { id: d.id, name: d.name };
  if (typeof d.type === 'string') out.type = d.type;
  // #328: only a non-empty list of ids is kept knowledge; anything else (absent, null, [], junk) reads as not read yet.
  if (isIntArray(d.territories) && d.territories.length) out.territories = d.territories;
  return out;
}

/** Every element of `xs` read by `f`, or `undefined` when any is unreadable. */
function all<T>(xs: unknown, f: (x: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(xs)) return undefined;
  const out: T[] = [];
  for (const x of xs) {
    const v = f(x);
    if (v === undefined) return undefined;
    out.push(v);
  }
  return out;
}

export interface ReadStoredMapOptions {
  /** The clock, epoch ms (tests). Default `Date.now()`. */
  now?: number;
  /** The oldest copy accepted, ms since `storedAt`. Default {@link MAX_MAP_AGE_MS}; `Infinity` takes any age. */
  maxAgeMs?: number;
}

/** A stored map, read strictly enough that the planner can trust it; `undefined` when anything is off or it is too old. */
function storedMapOf(raw: unknown, mapId: number, now: number, maxAgeMs: number): GameMap | undefined {
  if (!isRecord(raw) || raw.version !== VERSION || !isRecord(raw.map)) return undefined;
  if (maxAgeMs !== Number.POSITIVE_INFINITY) {
    const at = raw.storedAt;
    if (typeof at !== 'number' || !Number.isFinite(at) || now - at > maxAgeMs) return undefined;
  }
  const m = raw.map;
  if (m.id !== mapId || typeof m.name !== 'string') return undefined;
  const territories = all(m.territories, territoryOf);
  const bonuses = all(m.bonuses, bonusOf);
  const distributionModes = all(m.distributionModes, modeOf);
  if (!territories || !bonuses || !distributionModes) return undefined;
  return { id: mapId, name: m.name, territories, bonuses, distributionModes };
}

/**
 * The map stored for `mapId`, marking it recently used; `undefined` when absent, unusable or older
 * than `maxAgeMs` ({@link MAX_MAP_AGE_MS} by default). Never throws.
 */
export async function readStoredMap(dir: string, mapId: number, opts: ReadStoredMapOptions = {}): Promise<GameMap | undefined> {
  return (await readStoredMapEntry(dir, mapId, opts))?.map;
}

/** A stored map with its `storedAt` (`undefined` only when read at any age without one). */
export interface StoredMapEntry {
  map: GameMap;
  storedAt: number | undefined;
}

/** {@link readStoredMap} with the copy's `storedAt`. Never throws. */
export async function readStoredMapEntry(dir: string, mapId: number, opts: ReadStoredMapOptions = {}): Promise<StoredMapEntry | undefined> {
  const path = mapStorePath(dir, mapId);
  try {
    const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
    const map = storedMapOf(raw, mapId, opts.now ?? Date.now(), opts.maxAgeMs ?? MAX_MAP_AGE_MS);
    if (!map) return undefined;
    const now = new Date();
    await utimes(path, now, now).catch(() => {});
    const at = isRecord(raw) ? raw.storedAt : undefined;
    return { map, storedAt: typeof at === 'number' && Number.isFinite(at) ? at : undefined };
  } catch {
    return undefined;
  }
}

/**
 * Delete the least recently used maps beyond {@link MAX_STORED_MAPS}, keeping `keep` and every pinned map (#586),
 * which do not count toward the cap. Best effort.
 */
async function evictMaps(dir: string, keep: number): Promise<void> {
  const folder = mapsDir(dir);
  const pinned = new Set((await readPins(dir)).map(([, m]) => `${m}.json`));
  const files: { name: string; at: number }[] = [];
  for (const name of await readdir(folder)) {
    if (!MAP_FILE.test(name) || pinned.has(name)) continue;
    try {
      files.push({ name, at: (await stat(join(folder, name))).mtimeMs });
    } catch {
      // Gone already.
    }
  }
  const excess = files.length - MAX_STORED_MAPS;
  if (excess <= 0) return;
  const victims = files.filter((f) => f.name !== `${keep}.json`).sort((a, b) => a.at - b.at || a.name.localeCompare(b.name));
  for (const f of victims.slice(0, excess)) await unlink(join(folder, f.name)).catch(() => {});
}

/** Store `map` (its base values) stamped `storedAt`, then evict beyond the cap. `true` when written; never throws. */
export async function writeStoredMap(dir: string, map: GameMap, storedAt: number = Date.now()): Promise<boolean> {
  try {
    const path = mapStorePath(dir, map.id);
    // Under the path lock `writeStoredModeTerritories` takes, so a fresh copy never lands inside its read-modify-write.
    await withPathLock(path, () => writeJsonAtomic(path, mapsDir(dir), { version: VERSION, storedAt, map }));
    await evictMaps(dir, map.id).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Keep the territories read for the stored map's distribution modes (#328, by mode id) in its file,
 * leaving its `storedAt` alone: they came from war.app's map details for the same map, so they age out
 * with the GameFeed copy (a fresh download replaces the file, and they are read again). Only a stored
 * map still trusted is updated; a mode not in `byMode` keeps what it had. `true` when written; never throws.
 */
export async function writeStoredModeTerritories(dir: string, mapId: number, byMode: ReadonlyMap<number, readonly number[]>): Promise<boolean> {
  const path = mapStorePath(dir, mapId);
  try {
    return await withPathLock(path, async () => {
      const raw: unknown = JSON.parse(await readFile(path, 'utf8'));
      if (!storedMapOf(raw, mapId, Date.now(), MAX_MAP_AGE_MS) || !isRecord(raw) || !isRecord(raw.map) || !Array.isArray(raw.map.distributionModes)) {
        return false;
      }
      raw.map.distributionModes = raw.map.distributionModes.map((d: unknown) =>
        isRecord(d) && isInt(d.id) && byMode.get(d.id)?.length ? { ...d, territories: [...byMode.get(d.id)!] } : d,
      );
      await writeJsonAtomic(path, mapsDir(dir), raw);
      return true;
    });
  } catch {
    return false;
  }
}

/**
 * Mark the stored copy of `map` recently used, storing it when its file has gone. A map served from
 * memory is otherwise never read from disk, so the map of a game played all session long would age
 * out of the store and leave its replay without a map. Never throws.
 */
export async function touchStoredMap(dir: string, map: GameMap): Promise<void> {
  const now = new Date();
  try {
    await utimes(mapStorePath(dir, map.id), now, now);
  } catch {
    await writeStoredMap(dir, map);
  }
}

/** The index entries, loosely: unusable entries are dropped. */
async function readIndex(dir: string): Promise<[number, number][]> {
  try {
    const raw: unknown = JSON.parse(await readFile(indexPath(dir), 'utf8'));
    if (!isRecord(raw) || raw.version !== VERSION || !Array.isArray(raw.games)) return [];
    return raw.games.filter((e): e is [number, number] => Array.isArray(e) && e.length === 2 && isInt(e[0]) && isInt(e[1]));
  } catch {
    return [];
  }
}

/** The map id stored for `gameId`; `undefined` when not known. Never throws. */
export async function readGameMapId(dir: string, gameId: number): Promise<number | undefined> {
  const hit = (await readIndex(dir)).reverse().find(([g]) => g === gameId);
  return hit?.[1];
}

/** Remember that `gameId` is on `mapId` (newest kept, {@link MAX_GAME_INDEX} at most). `true` when written; never throws. */
export async function rememberGameMap(dir: string, gameId: number, mapId: number): Promise<boolean> {
  try {
    return await withPathLock(indexPath(dir), async () => {
      const games = (await readIndex(dir)).filter(([g]) => g !== gameId);
      games.push([gameId, mapId]);
      await writeJsonAtomic(indexPath(dir), mapsDir(dir), { version: VERSION, games: games.slice(-MAX_GAME_INDEX) });
      return true;
    });
  } catch {
    return false;
  }
}

/** #586: the pins, loosely: unusable entries are dropped. */
async function readPins(dir: string): Promise<[number, number][]> {
  try {
    const raw: unknown = JSON.parse(await readFile(pinsPath(dir), 'utf8'));
    if (!isRecord(raw) || raw.version !== VERSION || !Array.isArray(raw.pins)) return [];
    return raw.pins.filter((e): e is [number, number] => Array.isArray(e) && e.length === 2 && isInt(e[0]) && isInt(e[1]));
  } catch {
    return [];
  }
}

/** #586: the map ids pinned by a game's decision log. Never throws. */
export async function pinnedMapIds(dir: string): Promise<Set<number>> {
  return new Set((await readPins(dir)).map(([, m]) => m));
}

/**
 * #586: pin `mapId` for `gameId` (a game with a decision log), so the stored map is never evicted while the log is
 * kept; an existing pin for the game is moved to the newest. `true` when written (`false` when already pinned so,
 * or on failure); never throws.
 */
export async function pinStoredMap(dir: string, mapId: number, gameId: number): Promise<boolean> {
  try {
    return await withPathLock(pinsPath(dir), async () => {
      const pins = await readPins(dir);
      if (pins.some(([g, m]) => g === gameId && m === mapId)) return false;
      const next = pins.filter(([g]) => g !== gameId);
      next.push([gameId, mapId]);
      await writeJsonAtomic(pinsPath(dir), mapsDir(dir), { version: VERSION, pins: next.slice(-MAX_PINNED_GAMES) });
      return true;
    });
  } catch {
    return false;
  }
}

/** #586: drop the pins of `gameIds` (their decision logs were pruned). `true` when written; never throws. */
export async function unpinGames(dir: string, gameIds: readonly number[]): Promise<boolean> {
  if (!gameIds.length) return false;
  const gone = new Set(gameIds);
  try {
    return await withPathLock(pinsPath(dir), async () => {
      const pins = await readPins(dir);
      const next = pins.filter(([g]) => !gone.has(g));
      if (next.length === pins.length) return false;
      await writeJsonAtomic(pinsPath(dir), mapsDir(dir), { version: VERSION, pins: next });
      return true;
    });
  } catch {
    return false;
  }
}
