// Every mod's settings and public data, and the events and custom units mods leave, for the tools (#860). Generic: no
// code here branches on a mod id. What the protocol carries and where: src/mod-state.ts. UNVERIFIED live.
//
// A game whose GameFeed settings list no mod costs nothing: no request. A game with mods costs one GameRefresh (the
// stored data, as the Diplomacy 2 reader reads it) and one GetGameSettings (the settings) per view; a failed or
// unreadable read is said (`settingsRead`/`publicDataRead` false with the reason), never an error.

import type { Game, Player } from '../normalize.js';
import { KNOWN_MODS } from '../known-mods.js';
import { modTableView, parseModTable } from '../mod-data.js';
import {
  MAX_EVENT_SHAPES,
  MAX_MOD_EVENTS,
  modEventsIn,
  modTurnSummary,
  NUMBER_PLACEHOLDER,
  readModData,
  readModSettings,
  TERRITORY_PLACEHOLDER,
  type ModDataRead,
} from '../mod-state.js';
import { FOG_LEVEL_YOU, playersByInGameId, previousStandingFromInfo, type LiveTerritory } from '../live.js';
import { Method, writeGameRefreshParams, writeGetGameSettingsParams } from '../protocol/methods.js';
import { untrustedText } from './common.js';
import { failureText, readLatestBoard, type LiveContext } from './live-context.js';

/** How long one mod-table string shows at most. */
const MOD_TEXT_MAX = 120;
const text = (s: string) => untrustedText(s, MOD_TEXT_MAX);

/** How every result that shows mods' settings and data says where they come from. */
export const MODS_NOTE =
  "Each mod's settings (the host's configuration, the client's Mod.Settings: read with GetGameSettings) and public data " +
  "(Mod.PublicGameData: the game details) as the mod's own keys and values, bounded (a `…` entry says what was left out); " +
  'text is the mod author\'s or the host\'s. UNVERIFIED live: read from the client bundle, not yet checked against a live ' +
  "game. A mod's private data is not visible. `known` is this server's note on a mod whose source was read.";

/** The mods a game runs (GameFeed: ids and names), ascending by id. */
function modsOf(game: Pick<Game, 'settings'>): { id: number; name: string | null }[] {
  const ids = game.settings?.modIds ?? [];
  const raw = game.settings?.raw as { Mods?: unknown } | undefined;
  const names = new Map<number, string>();
  if (Array.isArray(raw?.Mods))
    for (const m of raw.Mods as unknown[]) {
      const r = m as { ModID?: unknown; Name?: unknown } | null;
      const id = Number(r?.ModID);
      if (Number.isInteger(id) && typeof r?.Name === 'string') names.set(id, r.Name);
    }
  return ids.map((id) => ({ id, name: names.get(id) ?? null }));
}

/** Every mod's stored data: one GameRefresh (details, no chat). Throws on a failed request; `undefined` when unreadable. */
export async function fetchModData(ctx: Pick<LiveContext, 'rpc' | 'bundle'>, gameId: number): Promise<ModDataRead | undefined> {
  const env = await ctx.rpc.call('GameRefresh', Method.GameRefresh, (w) =>
    writeGameRefreshParams(w, { gameId, chat: false, nonChat: true, lobby: false }),
  );
  return readModData(await ctx.bundle(), env.body);
}

/** Every mod's settings text: one GetGameSettings. Throws on a failed request; `undefined` when unreadable. */
export async function fetchModSettings(ctx: Pick<LiveContext, 'rpc' | 'bundle'>, gameId: number): Promise<Map<number, string> | undefined> {
  const env = await ctx.rpc.call('GetGameSettings', Method.GetGameSettings, (w) => writeGetGameSettingsParams(w, gameId));
  return readModSettings(await ctx.bundle(), env.body);
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };
async function attempt<T>(f: () => Promise<T | undefined>, what: string): Promise<Read<T>> {
  try {
    const value = await f();
    return value === undefined ? { ok: false, reason: `the ${what} arrived in a shape this server does not understand` } : { ok: true, value };
  } catch (e) {
    return { ok: false, reason: failureText(e) };
  }
}

/** One mod table's text as a view: `{}` for none stored, `null` when the text does not parse. */
function tableView(xml: string | undefined, anyRoot: boolean): unknown {
  if (xml === undefined) return {};
  const t = parseModTable(xml, { anyRoot });
  return t ? modTableView(t, text) : null;
}

/**
 * #860: the `mods` block of warapp_get_game and warapp_plan_turn — per mod (GameFeed's list), its name, this server's note
 * when known, its settings and its public data as plain keys and values. `{}` (no request) for a game without mods.
 * Never throws.
 */
export async function readModsView(ctx: Pick<LiveContext, 'rpc' | 'bundle'>, game: Pick<Game, 'id' | 'settings'>): Promise<Record<string, unknown>> {
  const mods = modsOf(game);
  if (!mods.length) return {};
  const [settings, data] = await Promise.all([
    attempt(() => fetchModSettings(ctx, game.id), 'game settings'),
    attempt(() => fetchModData(ctx, game.id), 'game details'),
  ]);
  return {
    mods: mods.map((m) => {
      const known = KNOWN_MODS.get(m.id);
      return {
        id: m.id,
        name: m.name === null ? null : untrustedText(m.name),
        ...(known ? { known: { name: known.name, changesTurnRules: known.turnRules, note: known.note } } : {}),
        settings: settings.ok ? tableView(settings.value.get(m.id), true) : null,
        publicData: data.ok ? tableView(data.value.public.get(m.id), false) : null,
      };
    }),
    ...(settings.ok ? {} : { settingsUnread: settings.reason }),
    ...(data.ok ? {} : { publicDataUnread: data.reason }),
    modsNote: MODS_NOTE,
  };
}

/** At most this many custom units are listed (a meteor storm can leave an alien on hundreds of territories). */
export const MAX_CUSTOM_UNITS = 100;

/** How the mod events in warapp_recent_events say where they come from. */
export const MOD_EVENTS_NOTE =
  "The last resolved turn's events (war.app's GameOrderEvent: what a mod posts in a turn, with the territory changes it " +
  `made), at most ${MAX_MOD_EVENTS}: those changing a territory of yours first, then the rest in the order they ran ` +
  '(`eventsOmitted` counts the rest). `eventCounts` counts every event by the shape of its message — territory names ' +
  `and numbers replaced by ${TERRITORY_PLACEHOLDER} and ${NUMBER_PLACEHOLDER} — most first, at most ${MAX_EVENT_SHAPES} ` +
  '(`eventCountsOther` counts the rest). `mine` says, from the events\' territory changes alone, what they did to each ' +
  'territory of yours: how many changed it, its armies at the start of the turn when read (`armiesBefore`), after the ' +
  'events (`armiesAfter`, or the net `armiesAdded`) and the owner it went to (`lostTo`). The custom units (a mod\'s ' +
  `special units) on the live board, at most ${MAX_CUSTOM_UNITS}: those on or next to your territories first ` +
  '(`nearMe`), each group by `health` where it reads, then in board order (`customUnitsOmitted` counts the rest). ' +
  "Messages and names are the mod's or the map's text. UNVERIFIED live: read from the client bundle; which events a " +
  'mod shows you depends on the mod. Players are GameFeed ids (`null`: not a player here; `neutral`: no owner).';

/** What `mineBasis` says about which territories count as mine. */
const MINE_BASIS_NOTE = {
  'turn-start':
    "Your territories are those the board's previous standing shows as yours (the start of the turn; which turn that " +
    'standing shows is UNVERIFIED live).',
  now:
    'The board carried no previous standing, so your territories are those you hold now plus any an event filed under ' +
    'you changed: a territory an event took from you is missed unless you hold it now, and no `armiesBefore` is read.',
} as const;

/** What `unitsNearBasis` says about "near". */
const NEAR_BASIS_NOTE = {
  map: 'Near: on a territory of yours or next to one (the map).',
  'on-my-territories': 'The map could not be read, so near is on a territory of yours only.',
} as const;

/** warapp_recent_events' `modActivity` when the game itself could not be read (#862). */
export const MODS_UNKNOWN_NOTE =
  'The game could not be read from GameFeed, so whether it runs mods could not be read and nothing more was asked. ' +
  'Retry warapp_recent_events with game_id.';

/** #862: the `modActivity` for a game whose GameFeed read failed. */
export function modsUnknown(gameId: number, e: unknown): { unread: string; note: string } {
  return { unread: `Game ${gameId} could not be read, so whether it runs mods is not known: ${failureText(e)}`, note: MODS_UNKNOWN_NOTE };
}

/**
 * The custom units on a board: name, owner (GameFeed id, `neutral` or null), territory, mod, health — at most
 * {@link MAX_CUSTOM_UNITS}, `omitted` counting the rest. With `near`, those on a territory in `near.mine` or next to one
 * (by `near.neighbours`, when given) come first, flagged `nearMe`; within each group the units whose health reads go
 * first, highest first, then the rest in board order.
 */
export function customUnitsOn(
  territories: readonly LiveTerritory[],
  players: readonly Player[],
  near?: { mine: ReadonlySet<number>; neighbours?: (territoryId: number) => readonly number[] },
) {
  const byInGame = playersByInGameId(players);
  const nearSet = new Set(near?.mine ?? []);
  if (near?.neighbours) for (const m of near.mine) for (const n of near.neighbours(m)) nearSet.add(n);
  const all = territories.flatMap((t) =>
    (t.specialUnits ?? []).filter((u) => u.kind === 'custom').map((u) => ({ u, territoryId: t.territoryId, near: nearSet.has(t.territoryId) })),
  );
  const health = (x: (typeof all)[number]) => x.u.health ?? -Infinity;
  const ordered = all
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => Number(b.near) - Number(a.near) || (health(b) === health(a) ? a.i - b.i : health(b) - health(a)));
  const units = ordered.slice(0, MAX_CUSTOM_UNITS).map(({ u, territoryId, near: isNear }) => ({
    name: u.name === undefined ? null : untrustedText(u.name),
    owner: u.owner === 0 ? ('neutral' as const) : (byInGame.get(u.owner)?.id ?? null),
    territoryId,
    ...(u.mod !== undefined ? { mod: u.mod } : {}),
    ...(u.health !== undefined ? { health: u.health } : {}),
    ...(isNear ? { nearMe: true as const } : {}),
  }));
  return { units, omitted: all.length - units.length, nearBasis: near?.neighbours ? ('map' as const) : ('on-my-territories' as const) };
}

/** The in-game id most of these territories' owners share (my territories are the board's fog level You). */
function commonOwner(territories: readonly LiveTerritory[]): number | undefined {
  const n = new Map<number, number>();
  for (const t of territories) n.set(t.owner, (n.get(t.owner) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

/**
 * #860: the `modActivity` of warapp_recent_events for one game — the last turn's events (mine first, counted by shape,
 * and what they did to my territories) and the custom units on the board (near me first), from one live board read and,
 * when the game was read without its map and there is something to show, one GameFeed read for it. My territories are
 * the board's own (fog level You): no account read. `undefined` (no request) for a game without mods. Never throws.
 */
export async function readModActivity(
  ctx: LiveContext,
  game: Pick<Game, 'id' | 'settings' | 'players' | 'map'>,
): Promise<Record<string, unknown> | undefined> {
  if (!modsOf(game).length) return undefined;
  try {
    const { info, territories } = await readLatestBoard(ctx, game.id);
    const turn = modEventsIn(info, game.players);
    const hasUnits = territories?.some((t) => t.specialUnits?.some((u) => u.kind === 'custom')) ?? false;
    let map = game.map;
    let mapUnread: string | undefined;
    if (!map && (turn?.events.length || hasUnits)) {
      try {
        map = (await ctx.client.getGame(game.id, { settings: true })).map;
        if (!map) mapUnread = 'GameFeed sent no map';
      } catch (e) {
        mapUnread = failureText(e);
      }
    }

    const prev = previousStandingFromInfo(info);
    const mineNow = (territories ?? []).filter((t) => t.fogLevel === FOG_LEVEL_YOU);
    const minePrev = prev?.filter((t) => t.fogLevel === FOG_LEVEL_YOU);
    const myInGame = commonOwner(minePrev?.length ? minePrev : mineNow);
    const me = myInGame === undefined ? null : (playersByInGameId(game.players).get(myInGame)?.id ?? null);
    const basis: keyof typeof MINE_BASIS_NOTE = prev ? 'turn-start' : 'now';
    const heldBefore = new Set((minePrev ?? mineNow).map((t) => t.territoryId));
    if (!prev && me !== null)
      for (const e of turn?.events ?? []) if (e.player === me) for (const c of e.changes ?? []) heldBefore.add(c.territoryId);
    const names = map ? new Map(map.territories.map((t) => [t.id, t.name] as [number, string])) : undefined;

    const summary = turn
      ? modTurnSummary({
          events: turn.events,
          heldBefore,
          me,
          ...(names ? { names } : {}),
          ...(minePrev ? { armiesBefore: new Map(minePrev.map((t) => [t.territoryId, t.armies] as [number, number | null])) } : {}),
        })
      : undefined;

    const neighbours = map ? new Map(map.territories.map((t) => [t.id, t.connectedTo] as [number, number[]])) : undefined;
    const units = territories
      ? customUnitsOn(territories, game.players, {
          mine: new Set(mineNow.map((t) => t.territoryId)),
          ...(neighbours ? { neighbours: (id: number) => neighbours.get(id) ?? [] } : {}),
        })
      : null;

    return {
      ...(turn && summary
        ? {
            turn: turn.turn,
            events: summary.events.map((e) => ({ ...e, message: e.message === null ? null : untrustedText(e.message, 400) })),
            ...(summary.omitted ? { eventsOmitted: summary.omitted } : {}),
            ...(turn.unread ? { eventsUnread: turn.unread } : {}),
            eventCounts: summary.counts.map((c) => ({ shape: c.shape === null ? null : untrustedText(c.shape, 200), count: c.count })),
            ...(summary.countsOther ? { eventCountsOther: summary.countsOther } : {}),
            mine: summary.mine.map((m) => (m.name === undefined ? m : { ...m, name: untrustedText(m.name) })),
            ...(summary.mineOmitted ? { mineOmitted: summary.mineOmitted } : {}),
            mineBasis: basis,
          }
        : { events: null, eventsNote: 'The board carries no resolved turn (none played yet, or not sent).' }),
      customUnits: units ? units.units : null,
      ...(units?.omitted ? { customUnitsOmitted: units.omitted } : {}),
      ...(units ? { unitsNearBasis: units.nearBasis } : {}),
      ...(mapUnread ? { mapUnread } : {}),
      note: [MOD_EVENTS_NOTE, ...(turn ? [MINE_BASIS_NOTE[basis]] : []), ...(units ? [NEAR_BASIS_NOTE[units.nearBasis]] : [])].join(' '),
    };
  } catch (e) {
    return { unread: failureText(e), note: MOD_EVENTS_NOTE };
  }
}
