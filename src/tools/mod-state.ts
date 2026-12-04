// Every mod's settings and public data, and the events and custom units mods leave, for the tools (#860). Generic: no
// code here branches on a mod id. What the protocol carries and where: src/mod-state.ts. UNVERIFIED live.
//
// A game whose GameFeed settings list no mod costs nothing: no request. A game with mods costs one GameRefresh (the
// stored data, as the Diplomacy 2 reader reads it) and one GetGameSettings (the settings) per view; a failed or
// unreadable read is said (`settingsRead`/`publicDataRead` false with the reason), never an error.

import type { Game, Player } from '../normalize.js';
import { KNOWN_MODS } from '../known-mods.js';
import { modTableView, parseModTable } from '../mod-data.js';
import { modEventsIn, readModData, readModSettings, type ModDataRead } from '../mod-state.js';
import { playersByInGameId, type LiveTerritory } from '../live.js';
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
  'made) and the custom units (a mod\'s special units) on the live board, as you can see them (the first ' +
  `${MAX_CUSTOM_UNITS}; ` +
  '`customUnitsOmitted` counts the rest). Messages and names are the ' +
  "mod's text. UNVERIFIED live: read from the client bundle; which events a mod shows you depends on the mod. Players are " +
  'GameFeed ids (`null`: not a player here; `neutral`: no owner).';

/**
 * The custom units on a board: name, owner (GameFeed id, `neutral` or null), territory, mod — the first
 * {@link MAX_CUSTOM_UNITS} in board order, `omitted` counting the rest.
 */
export function customUnitsOn(territories: readonly LiveTerritory[], players: readonly Player[]) {
  const byInGame = playersByInGameId(players);
  const all = territories.flatMap((t) =>
    (t.specialUnits ?? []).filter((u) => u.kind === 'custom').map((u) => ({ u, territoryId: t.territoryId })),
  );
  const units = all.slice(0, MAX_CUSTOM_UNITS).map(({ u, territoryId }) => ({
    name: u.name === undefined ? null : untrustedText(u.name),
    owner: u.owner === 0 ? ('neutral' as const) : (byInGame.get(u.owner)?.id ?? null),
    territoryId,
    ...(u.mod !== undefined ? { mod: u.mod } : {}),
  }));
  return { units, omitted: all.length - units.length };
}

/**
 * #860: the `modActivity` of warapp_recent_events for one game — the last turn's events and the custom units on the
 * board, from one live board read. `undefined` (no request) for a game without mods. Never throws.
 */
export async function readModActivity(ctx: LiveContext, game: Pick<Game, 'id' | 'settings' | 'players'>): Promise<Record<string, unknown> | undefined> {
  if (!modsOf(game).length) return undefined;
  try {
    const { info, territories } = await readLatestBoard(ctx, game.id);
    const turn = modEventsIn(info, game.players);
    const units = territories ? customUnitsOn(territories, game.players) : null;
    return {
      ...(turn
        ? {
            turn: turn.turn,
            events: turn.events.map((e) => ({ ...e, message: e.message === null ? null : untrustedText(e.message, 400) })),
            ...(turn.omitted ? { eventsOmitted: turn.omitted } : {}),
            ...(turn.unread ? { eventsUnread: turn.unread } : {}),
          }
        : { events: null, eventsNote: 'The board carries no resolved turn (none played yet, or not sent).' }),
      customUnits: units ? units.units : null,
      ...(units?.omitted ? { customUnitsOmitted: units.omitted } : {}),
      note: MOD_EVENTS_NOTE,
    };
  } catch (e) {
    return { unread: failureText(e), note: MOD_EVENTS_NOTE };
  }
}
