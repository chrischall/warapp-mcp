// Every mod's settings and public data, and the events and custom units mods leave, for the tools (#860). Generic: no
// code here branches on a mod id. What the protocol carries and where: src/mod-state.ts. UNVERIFIED live.
//
// A game whose GameFeed settings list no mod costs nothing: no request. A game with mods costs one GameRefresh (the
// stored data, as the Diplomacy 2 reader reads it; shared within a plan or check call) and one GetGameSettings (the
// settings; once per process for a started game, `gameFacts`) per view; a failed or
// unreadable read is said (`settingsRead`/`publicDataRead` false with the reason), never an error.

import { CARD_TYPES } from '../cards.js';
import type { Game, Player } from '../normalize.js';
import { modPlugin } from '../mod-host/registry.js';
import { modTableView, parseModTable, type ModTable } from '../mod-data.js';
import type { ModPlugin } from '../mod-sdk.js';
import {
  MAX_EVENT_SHAPES,
  MAX_MOD_EVENTS,
  modEventsIn,
  modTurnSummary,
  NUMBER_PLACEHOLDER,
  readModData,
  readModSettings,
  TERRITORY_PLACEHOLDER,
  type GameModSettings,
  type ModDataRead,
  type ModEvent,
  type UnitBefore,
} from '../mod-state.js';
import { FOG_LEVEL_YOU, playersByInGameId, previousStandingFromInfo, type LiveTerritory } from '../live.js';
import { readBoardCache, readCachedOrders } from '../trend.js';
import { readSeenTurn } from '../turn-orders.js';
import { Method, writeGetGameSettingsParams } from '../protocol/methods.js';
import { requestGameDetails } from './game-refresh.js';
import { gameStarted } from './game-facts.js';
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
  "game. A mod's private data is not visible. `known` is this server's note on a mod whose source was read; " +
  '`actions` is what you can do with it, sent as a `mod` order of warapp_submit_turn (a card needs that card in your hand: ' +
  '`cards` names the card types it added).';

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
  const env = await requestGameDetails(ctx, gameId);
  return readModData(await ctx.bundle(), env.body);
}

/** Every mod's settings text and added cards: one GetGameSettings. Throws on a failed request; `undefined` when unreadable. */
export async function fetchModSettings(ctx: Pick<LiveContext, 'rpc' | 'bundle'>, gameId: number): Promise<GameModSettings | undefined> {
  const env = await ctx.rpc.call('GetGameSettings', Method.GetGameSettings, (w) => writeGetGameSettingsParams(w, gameId));
  return readModSettings(await ctx.bundle(), env.body);
}

/**
 * {@link fetchModSettings}, remembered per game once the game has started (its settings are fixed then): asked once per
 * process for a game in play or finished, every time for a lobby or a picking game. A failed or unreadable read is not kept.
 */
export async function modSettingsOf(ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>, game: Pick<Game, 'id' | 'state'>): Promise<GameModSettings | undefined> {
  const facts = gameStarted(game.state) ? ctx.gameFacts : undefined;
  const kept = facts?.modSettings.get(game.id);
  if (kept) return kept;
  const read = await fetchModSettings(ctx, game.id);
  if (read && facts) facts.modSettings.set(game.id, read);
  return read;
}

/**
 * Cards as they are, those a mod added named by the game's settings (delimited: the host's mod wrote the name) instead of
 * `Card <type id>`. No request in a game without mods or when every card is war.app's own; settings that cannot be read leave the number. Never throws.
 */
export async function nameModCards<C extends { type: number; name: string }>(
  ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>,
  game: Pick<Game, 'id' | 'state' | 'settings'>,
  cards: readonly C[],
): Promise<C[]> {
  if (!modsOf(game).length || cards.every((c) => CARD_TYPES[c.type] !== undefined)) return [...cards];
  const read = await attempt(() => modSettingsOf(ctx, game), 'game settings');
  if (!read.ok) return [...cards];
  const names = new Map(read.value.cards.map((c) => [c.id, untrustedText(c.name)]));
  return cards.map((c) => (CARD_TYPES[c.type] === undefined && names.has(c.type) ? { ...c, name: names.get(c.type)! } : c));
}

/** Sets `splash` on the units whose mod says they do extra damage; its settings unread, they go without. No request when no such unit is on the board. */
export async function readSplash(ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>, game: Pick<Game, 'id' | 'state'>, territories: readonly LiveTerritory[]): Promise<void> {
  const units = territories.flatMap((t) => (t.specialUnits ?? []).filter((u) => u.name !== undefined && u.mod !== undefined && modPlugin(u.mod)?.splash));
  if (!units.length) return;
  const read = await attempt(() => modSettingsOf(ctx, game), 'game settings');
  if (!read.ok) return;
  for (const u of units) {
    const table = settingsTable(read.value, u.mod!);
    const splash = table ? modPlugin(u.mod!)!.splash!(table, u.name!) : 0;
    if (splash > 0) u.splash = splash;
  }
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

/** A mod's settings as its plugin reads them: empty when it stored none, `undefined` when they do not parse. */
export function settingsTable(read: GameModSettings, mod: number): ModTable | undefined {
  const xml = read.xml.get(mod);
  return xml === undefined ? new Map() : parseModTable(xml, { anyRoot: true });
}

/** What I can do with a mod in this game, as a `mod` order names it. */
function actionsView(plugin: ModPlugin, read: GameModSettings) {
  const table = settingsTable(read, plugin.id);
  if (!table) return [];
  return (plugin.actions ?? [])
    .filter((a) => a.enabled?.(table) ?? true)
    .map((a) => ({
      action: a.name,
      what: a.description,
      target: a.target,
      ...(a.options ? { options: a.options(table).map((o) => ({ option: o.id, name: text(o.name), detail: o.detail })) } : {}),
      ...(a.takesGold ? { gold: 'you name how much' } : {}),
    }));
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
export async function readModsView(
  ctx: Pick<LiveContext, 'rpc' | 'bundle' | 'gameFacts'>,
  game: Pick<Game, 'id' | 'settings' | 'state'>,
): Promise<Record<string, unknown>> {
  const mods = modsOf(game);
  if (!mods.length) return {};
  const [settings, data] = await Promise.all([
    attempt(() => modSettingsOf(ctx, game), 'game settings'),
    attempt(() => fetchModData(ctx, game.id), 'game details'),
  ]);
  return {
    mods: mods.map((m) => {
      const known = modPlugin(m.id);
      const cards = settings.ok ? settings.value.cards.filter((c) => c.mod === m.id) : [];
      const actions = known && settings.ok ? actionsView(known, settings.value) : [];
      return {
        id: m.id,
        name: m.name === null ? null : untrustedText(m.name),
        ...(known ? { known: { name: known.name, changesTurnRules: known.turnRules, note: known.note } } : {}),
        ...(cards.length ? { cards: cards.map((c) => ({ cardType: c.id, name: untrustedText(c.name) })) } : {}),
        ...(actions.length ? { actions } : {}),
        settings: settings.ok ? tableView(settings.value.xml.get(m.id), true) : null,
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
  '(`eventCountsOther` counts the rest). `mine` says what the events did to each territory of yours — held at the ' +
  'start of the turn, or taken in the turn\'s orders (`capturedThisTurn`; a mod\'s end-of-turn effects run after every ' +
  'order) — those lost first, then by the armies the events took: how many events changed it, its armies at the start ' +
  'of the turn (`armiesBefore`), after the turn (`armiesAfter`; `armiesAfterBasis`: `board` the board\'s figure, ' +
  '`events` the last SetArmiesTo plus later AddArmies, `ended-neutral` 0 inferred for land an event turned neutral), ' +
  'the net AddArmies when no event set its armies (`armiesAdded`: relative to the armies it had after the turn\'s ' +
  'orders, NOT to `armiesBefore`, so the two do not add up), the owner it went to (`lostTo`; on an `attempted` capture ' +
  '`ownerAfterEvents` instead, sorted last: it may never have been yours) and the special units the events put on it ' +
  '(`unitsAdded`; `unitsArrivedWithLoss` on land it lost) or took off it (`unitsRemoved`; `myUnitsRemoved` and ' +
  '`commanderRemoved` for yours on the turn-start standing). A unit of yours removed and added again in the same change ' +
  '(same kind and name, still yours) was damaged, not lost: `myUnitsDamaged`, with the copies\' health as ' +
  '`damagedHealthAfter`, and in none of the counts above. An event\'s change shows the units it added (`unitsAdded`, the ' +
  'first few as `addedUnits`, with `health` where it reads) ' +
  'and how many it removed (`unitsRemoved`). The custom units (a mod\'s ' +
  `special units) on the live board, at most ${MAX_CUSTOM_UNITS}: those on or next to your territories first ` +
  '(`nearMe`), each group by `health` where it reads, then in board order (`customUnitsOmitted` counts the rest). ' +
  "Messages and names are the mod's or the map's text. UNVERIFIED live: read from the client bundle; which events a " +
  'mod shows you depends on the mod. Players are GameFeed ids (`null`: not a player here; `neutral`: no owner).';

/** What `mineBasis` says about which territories count as mine. */
const MINE_BASIS_NOTE = {
  'turn-start':
    "Your territories are those the board's previous standing shows as yours (the start of the turn; which turn that " +
    'standing shows is UNVERIFIED live).',
  'cached-board':
    'The board carried no previous standing, so your territories are those on the board warapp_plan_turn cached for the ' +
    'start of this turn (read from disk, no request).',
  now:
    'The board carried no previous standing and no board was cached for the start of this turn, so your territories are ' +
    'those you hold now plus any an event filed under you changed: land a mod took from you is missed (a mod files its ' +
    'events under no player), no `armiesBefore` is read and no removed unit can be told as yours. Run warapp_plan_turn ' +
    'each turn to cache the board.',
} as const;

/** What `capturesBasis` says about the territories taken in the turn's orders. */
const CAPTURES_BASIS_NOTE = {
  'turn-orders': "The territories you took this turn are read from the resolved turn's orders and their results.",
  'cached-orders':
    "The resolved turn's orders carried no results, so the territories you attacked this turn are read from the orders " +
    'this server sent for it: `capturedThisTurn: "attempted"` says the attack was sent, not that it succeeded, so such a ' +
    'territory carries the owner the events gave it as `ownerAfterEvents`, never `lostTo`, and is listed after the rest.',
  none: 'Neither the resolved turn nor this server\'s own orders said what you took this turn, so no capture is counted.',
} as const;
type CapturesBasis = keyof typeof CAPTURES_BASIS_NOTE;

/**
 * The territories I took in the resolved turn's orders and did not hold before it. From the turn's own orders when my
 * moves there carry their results (the last successful attack on a territory decides it); else from the orders this
 * server cached for that turn (`attempted`: sent, not known to succeed); else none. Never invents a capture.
 */
async function capturesThisTurn(
  ctx: LiveContext,
  game: Pick<Game, 'id' | 'players'>,
  info: unknown,
  me: number,
  turn: number,
  heldBefore: ReadonlySet<number>,
): Promise<{ basis: CapturesBasis; captured: Map<number, true | 'attempted'>; read?: CapturesRead }> {
  const captured = new Map<number, true | 'attempted'>();
  const seen = readSeenTurn(info, game.players);
  const moves = seen?.orders.filter((o) => o.kind === 'move') ?? [];
  const mine = moves.filter((o) => o.player === me);
  if (seen && (mine.length === 0 || mine.some((o) => o.result))) {
    const owner = new Map<number, number | null>();
    for (const o of moves) if (o.result?.attack && o.result.success && o.to !== undefined) owner.set(o.to, o.player);
    for (const [t, p] of owner) if (p === me && !heldBefore.has(t)) captured.set(t, true);
    const won = [...new Set(mine.filter((o) => o.result?.attack && o.result.success && o.to !== undefined).map((o) => o.to!))];
    const read: CapturesRead = {
      myMoves: mine.length,
      withResult: mine.filter((o) => o.result).length,
      attacksWon: won.sort((x, y) => x - y).slice(0, MAX_CAPTURE_IDS),
      capturedIds: [...captured.keys()].sort((x, y) => x - y).slice(0, MAX_CAPTURE_IDS),
    };
    return { basis: 'turn-orders', captured, read };
  }
  const orders = ctx.dataDir ? (await readCachedOrders(ctx.dataDir, game.id, me)).get(turn) : undefined;
  if (!orders) return { basis: 'none', captured };
  for (const m of orders.sent ?? orders.moves) if (!('transferOnly' in m && m.transferOnly) && !heldBefore.has(m.to)) captured.set(m.to, 'attempted');
  return { basis: 'cached-orders', captured };
}

/** The most territory ids `capturesRead` lists in each list. */
const MAX_CAPTURE_IDS = 20;

/**
 * #860 live check (a capture of mine missing from `mine`): what the resolved turn's orders gave — my moves, how many
 * carried a result, the territories my won attacks entered, and the captures kept (won, the last attack there mine, not
 * held at the start). Ids only.
 */
interface CapturesRead {
  myMoves: number;
  withResult: number;
  attacksWon: number[];
  capturedIds: number[];
}

/** My territories at the start of the resolved turn, their armies and every special unit then, and where that came from. */
interface HeldBefore {
  basis: keyof typeof MINE_BASIS_NOTE;
  held: Set<number>;
  armies?: Map<number, number | null>;
  units?: Map<string, UnitBefore>;
}

/**
 * The turn-start standing (#860): the info's previous standing; else the board warapp_plan_turn cached for this game,
 * this account and exactly the resolved turn (read from disk); else what I hold now plus what events filed under me
 * changed.
 */
async function heldBeforeTurn(
  ctx: LiveContext,
  game: Pick<Game, 'id' | 'players'>,
  prev: readonly LiveTerritory[] | null,
  mineNow: readonly LiveTerritory[],
  me: number | null,
  turn: { turn: number; events: readonly ModEvent[] } | undefined,
): Promise<HeldBefore> {
  const byInGame = playersByInGameId(game.players);
  if (prev) {
    const mine = prev.filter((t) => t.fogLevel === FOG_LEVEL_YOU);
    const units = new Map<string, UnitBefore>();
    for (const t of prev) for (const u of t.specialUnits ?? []) units.set(u.id, { kind: u.kind, player: byInGame.get(u.owner)?.id ?? null, ...(u.name !== undefined ? { name: u.name } : {}) });
    return {
      basis: 'turn-start',
      held: new Set(mine.map((t) => t.territoryId)),
      armies: new Map(mine.map((t) => [t.territoryId, t.armies] as [number, number | null])),
      units,
    };
  }
  const cached = turn && me !== null && ctx.dataDir ? await readBoardCache(ctx.dataDir, game.id, me, turn.turn) : undefined;
  if (cached && me !== null) {
    const mine = cached.territories.filter((t) => t.owner.kind === 'player' && t.owner.playerId === me);
    const units = new Map<string, UnitBefore>();
    for (const t of cached.territories) for (const u of t.specialUnits ?? []) units.set(u.id, { kind: u.kind, player: u.playerId });
    return {
      basis: 'cached-board',
      held: new Set(mine.map((t) => t.territoryId)),
      armies: new Map(mine.map((t) => [t.territoryId, t.armies] as [number, number | null])),
      units,
    };
  }
  const held = new Set(mineNow.map((t) => t.territoryId));
  if (me !== null) for (const e of turn?.events ?? []) if (e.player === me) for (const c of e.changes ?? []) held.add(c.territoryId);
  return { basis: 'now', held };
}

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
 * The custom units on a board: name, owner (GameFeed id, `neutral` or null), territory, mod, health, combat numbers — at most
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
    ...(u.combat ? { combat: u.combat } : {}),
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
    const before = await heldBeforeTurn(ctx, game, prev, mineNow, me, turn);
    const captures =
      turn && me !== null ? await capturesThisTurn(ctx, game, info, me, turn.turn, before.held) : { basis: 'none' as const, captured: new Map() };
    const names = map ? new Map(map.territories.map((t) => [t.id, t.name] as [number, string])) : undefined;
    const armiesNow = new Map(
      (territories ?? []).filter((t) => t.armies !== null).map((t) => [t.territoryId, t.armies] as [number, number]),
    );

    const summary = turn
      ? modTurnSummary({
          events: turn.events,
          heldBefore: before.held,
          captured: captures.captured,
          me,
          armiesNow,
          ...(names ? { names } : {}),
          ...(before.armies ? { armiesBefore: before.armies } : {}),
          ...(before.units ? { unitsBefore: before.units } : {}),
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
            events: summary.events.map((e) => ({
              ...e,
              message: e.message === null ? null : untrustedText(e.message, 400),
              ...(e.changes
                ? {
                    changes: e.changes.map((c) =>
                      c.addedUnits ? { ...c, addedUnits: c.addedUnits.map((u) => (u.name === undefined ? u : { ...u, name: untrustedText(u.name) })) } : c,
                    ),
                  }
                : {}),
            })),
            ...(summary.omitted ? { eventsOmitted: summary.omitted } : {}),
            ...(turn.unread ? { eventsUnread: turn.unread } : {}),
            eventCounts: summary.counts.map((c) => ({ shape: c.shape === null ? null : untrustedText(c.shape, 200), count: c.count })),
            ...(summary.countsOther ? { eventCountsOther: summary.countsOther } : {}),
            mine: summary.mine.map((m) => (m.name === undefined ? m : { ...m, name: untrustedText(m.name) })),
            ...(summary.mineOmitted ? { mineOmitted: summary.mineOmitted } : {}),
            mineBasis: before.basis,
            capturesBasis: captures.basis,
            ...('read' in captures && captures.read ? { capturesRead: captures.read } : {}),
          }
        : { events: null, eventsNote: 'The board carries no resolved turn (none played yet, or not sent).' }),
      customUnits: units ? units.units : null,
      ...(units?.omitted ? { customUnitsOmitted: units.omitted } : {}),
      ...(units ? { unitsNearBasis: units.nearBasis } : {}),
      ...(mapUnread ? { mapUnread } : {}),
      note: [
        MOD_EVENTS_NOTE,
        ...(turn ? [MINE_BASIS_NOTE[before.basis], CAPTURES_BASIS_NOTE[captures.basis]] : []),
        ...(units ? [NEAR_BASIS_NOTE[units.nearBasis]] : []),
      ].join(' '),
    };
  } catch (e) {
    return { unread: failureText(e), note: MOD_EVENTS_NOTE };
  }
}
