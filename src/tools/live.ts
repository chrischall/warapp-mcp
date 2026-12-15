// Live-game tools over the web-client protocol (through the user's signed-in
// war.app tab): the current board, the player's territory picks, and — gated
// on the user's confirmation — submitting picks.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { clientPickLimits } from '../analysis/picks.js';
import { isTeamGame, teammatesOf } from '../teams.js';
import { teammateOrdersOf } from '../team-orders.js';
import { parseGameId } from '../client.js';
import {
  FOG_LEVEL_NAMES,
  inGameId,
  OWNER_NEUTRAL,
  OWNER_PICKABLE,
  playersByInGameId,
  type LiveTerritory,
} from '../live.js';
import type { Game, GameMap, Player } from '../normalize.js';
import { pickingNeutrals, writePickable, writePickList } from '../pick-list.js';
import { Method, writeSendTerritoryPicksParams } from '../protocol/methods.js';
import {
  currentTurn,
  gameIdArg,
  graphOf,
  namer,
  readAnnotations,
  respond,
  shownAccount,
  turnsCompleted,
  UNTRUSTED_PREVIEW_NOTE,
  untrustedDescription,
  UNTRUSTED_LIST_MAX,
  untrustedList,
  untrustedText,
  viewArg,
} from './common.js';
import { lookupMeta, mintMeta } from './hints.js';
import { loadLiveGame, loadLiveTerritories, loadPicks, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { notTeammateWarning, readTeammatePicks } from './team.js';
import { mapOf } from './map.js';
import { resolvePlayer, resolveTerritory } from './resolve.js';
import { defineGatedWrite, requireMySeat, sendAndVerify } from './write-kit.js';
import { resolveTeamsFor } from './team-source.js';
import { capturePicksSent } from './decision-capture.js';

const VIEWS = ['compact', 'full'] as const;
const MAX_PICK_ARGS = 200;
/** The most rows `mine: true` lists by default (the rest counted): bounded, unlike the full view (105 KB on a big map). */
export const MINE_DEFAULT_LIMIT = 100;

export const BRIDGE_NOTE =
  'Reads through your signed-in war.app tab (ContextMint Bridge), so it sees exactly what you see — fog included.';

export const playerArg = z
  .union([z.string(), z.number()])
  .optional()
  .describe('You in this game: your war.app name (or part of it) or GameFeed player id. Omit to use the signed-in account.');

/** `player` when given; else the signed-in account (its invite token is its GameFeed id). */
export async function resolveMe(
  ctx: LiveContext,
  players: readonly Player[],
  input: string | number | undefined,
  opts: { fresh?: boolean } = {},
): Promise<Player> {
  if (input === undefined || String(input).trim() === '') {
    const token = await ctx.myInviteToken(opts);
    const me = token === undefined ? undefined : players.find((p) => p.id === token);
    if (me) return me;
  }
  return resolvePlayer(players, input);
}

/** A territory's owner as a person reads it. */
function ownerLabel(t: LiveTerritory, byInGame: ReadonlyMap<number, Player>): string {
  if (t.fogged) return 'fogged';
  if (t.owner === OWNER_NEUTRAL) return 'neutral';
  if (t.owner === OWNER_PICKABLE) return 'pickable';
  if (t.owner > 0) return byInGame.get(t.owner)?.name ?? `player ${t.owner}`;
  return 'unknown';
}

/** A unit owner's name, as {@link ownerLabel} names a territory's player owner. */
function playerLabel(id: number, byInGame: ReadonlyMap<number, Player>): string {
  return byInGame.get(id)?.name ?? `player ${id}`;
}

/** The cities and mods' structures (by name, untrusted) on a territory; nothing where there are none. */
const builtOn = (t: LiveTerritory): { cities?: number; structures?: Record<string, number> } => ({
  ...(t.cities ? { cities: t.cities } : {}),
  ...(t.structures ? { structures: Object.fromEntries(Object.entries(t.structures).map(([k, n]) => [untrustedText(k), n])) } : {}),
});

/** The commander(s) on a territory, by owner name; `undefined` when there is none. */
function commanderOn(t: LiveTerritory, byInGame: ReadonlyMap<number, Player>): string | undefined {
  const owners = (t.specialUnits ?? []).filter((u) => u.kind === 'commander').map((u) => playerLabel(u.owner, byInGame));
  return owners.length ? owners.join(', ') : undefined;
}

const nameIn = (map: GameMap) => {
  const name = namer(map);
  return (id: number) => name(id).name;
};


/**
 * The most territory picks war.app's client lets a player list (players × territories per
 * player, #129), when the settings say; `pickable` (the live board's count) can lower it.
 */
export function maxPicks(game: Game, pickable?: number): number | null {
  return clientPickLimits({ territoryLimit: game.settings?.territoryLimit, players: game.players.length, pickable })?.max ?? null;
}

/** Which territories warapp_get_live_board lists, and which page of them (#130). */
interface BoardSelection {
  /** Only these territory ids. */
  ids?: ReadonlySet<number>;
  /** Only territories with this owner (an in-game id, or OWNER_NEUTRAL / OWNER_PICKABLE). */
  owner?: number;
  offset?: number;
  limit?: number;
}

/** The selected territories of `list`, and the page block when paged. */
function select<T extends LiveTerritory>(list: readonly T[], sel: BoardSelection) {
  const matched = list.filter(
    (t) => (sel.ids === undefined || sel.ids.has(t.territoryId)) && (sel.owner === undefined || (!t.fogged && t.owner === sel.owner)),
  );
  if (sel.limit === undefined && sel.offset === undefined) return { shown: matched };
  const offset = sel.offset ?? 0;
  const limit = sel.limit ?? matched.length;
  const shown = matched.slice(offset, offset + limit);
  const next = offset + shown.length;
  return { shown, page: { offset, limit, matched: matched.length, nextOffset: next < matched.length ? next : null } };
}

function liveBoardView(game: Game, territories: LiveTerritory[], rung: string, sel: BoardSelection = {}) {
  const map = mapOf(game);
  const name = nameIn(map);
  const byInGame = playersByInGameId(game.players);
  const stats = new Map<number, { territories: number; armies: number }>();
  for (const t of territories) {
    if (t.fogged || t.owner <= 0) continue;
    const s = stats.get(t.owner) ?? { territories: 0, armies: 0 };
    s.territories++;
    s.armies += t.armies ?? 0;
    stats.set(t.owner, s);
  }
  const header = {
    game: { id: game.id, name: game.name ?? null, state: game.state, turn: currentTurn(game), turnsCompleted: turnsCompleted(game) },
    map: { id: map.id, name: map.name },
  };
  const players = game.players.map((p) => {
    let id: number | null = null;
    try {
      id = inGameId(p);
    } catch {
      // not a wrapped id
    }
    const s = id === null ? undefined : stats.get(id);
    const row: Record<string, unknown> = {
      id: p.id,
      name: p.name,
      visibleTerritories: s?.territories ?? 0,
      visibleArmies: s?.armies ?? 0,
    };
    if (rung === 'full') row.inGameId = id;
    return row;
  });
  const pickable = territories.filter((t) => !t.fogged && t.owner === OWNER_PICKABLE).length;
  if (rung === 'full') {
    const { shown, page } = select(territories, sel);
    return {
      ...header,
      players,
      ...(page ? { page } : {}),
      territories: shown.map((t) => ({
        id: t.territoryId,
        name: name(t.territoryId),
        owner: ownerLabel(t, byInGame),
        ownerId: t.owner,
        armies: t.armies,
        fogged: t.fogged,
        fogLevel: FOG_LEVEL_NAMES[t.fogLevel] ?? t.fogLevel,
        specialUnits: (t.specialUnits ?? []).map((u) => ({
          kind: u.kind,
          ...(u.type ? { type: u.type } : {}),
          id: u.id,
          owner: playerLabel(u.owner, byInGame),
          ownerId: u.owner,
          ...(u.name !== undefined ? { name: untrustedText(u.name) } : {}),
          ...(u.mod !== undefined ? { mod: u.mod } : {}),
          ...(u.health !== undefined ? { health: u.health } : {}),
          ...(u.combat ? { combat: u.combat } : {}),
        })),
        ...builtOn(t),
      })),
    };
  }
  const visible = territories.filter((t) => !t.fogged);
  const { shown, page } = select(visible, sel);
  return {
    ...header,
    players,
    ...(page ? { page } : {}),
    territories: shown.map((t) => {
      const commander = commanderOn(t, byInGame);
      return {
        id: t.territoryId,
        name: name(t.territoryId),
        owner: ownerLabel(t, byInGame),
        armies: t.armies,
        ...(commander ? { commander } : {}),
        ...builtOn(t),
      };
    }),
    counts: { territories: territories.length, visible: visible.length, fogged: territories.length - visible.length, pickable },
  };
}

/**
 * `mine: true`: my territories only, most armies first (then id), each with whether it borders an enemy — a player
 * neither me nor a known teammate, by GameFeed id — or the fog, my commander on it, and the bonuses it is in. At most
 * `limit` rows, the rest counted (`mine.omitted`). No other player's land, no player table.
 */
function mineView(game: Game, territories: readonly LiveTerritory[], me: Player, teammates: ReadonlySet<number>, limit: number) {
  const map = mapOf(game);
  const graph = graphOf(map);
  const name = nameIn(map);
  const byInGame = playersByInGameId(game.players);
  const myInGame = inGameId(me);
  const at = new Map(territories.map((t) => [t.territoryId, t]));
  const bonusesOf = new Map<number, number[]>();
  for (const b of map.bonuses) for (const t of b.territoryIds) bonusesOf.set(t, [...(bonusesOf.get(t) ?? []), b.id]);
  const rows = territories
    .filter((t) => !t.fogged && t.owner === myInGame)
    .map((t) => {
      const enemies = new Set<number>();
      // The largest enemy stack in view beside it (#883 review: what sizes a garrison); null when every enemy beside it
      // hides its count (owner-only land, Light Fog).
      let enemyArmies: number | null = null;
      let fog = false;
      for (const n of graph.neighbors.get(t.territoryId) ?? []) {
        const o = at.get(n);
        if (!o) continue;
        if (o.fogged) fog = true;
        else if (o.owner > 0 && o.owner !== myInGame) {
          const p = byInGame.get(o.owner);
          if (!p || !teammates.has(p.id)) {
            enemies.add(p?.id ?? o.owner);
            if (o.armies !== null) enemyArmies = Math.max(enemyArmies ?? 0, o.armies);
          }
        }
      }
      const commander = (t.specialUnits ?? []).some((u) => u.kind === 'commander' && u.owner === myInGame);
      const bonuses = [...new Set(bonusesOf.get(t.territoryId) ?? [])].sort((a, b) => a - b);
      return {
        id: t.territoryId,
        name: name(t.territoryId),
        armies: t.armies,
        bordersEnemy: enemies.size > 0,
        ...(enemies.size ? { enemies: [...enemies].sort((a, b) => a - b), enemyArmiesAdjacent: enemyArmies } : {}),
        ...(fog ? { bordersFog: true as const } : {}),
        ...(commander ? { commander: true as const } : {}),
        ...(bonuses.length ? { bonuses } : {}),
      };
    })
    .sort((a, b) => (b.armies ?? 0) - (a.armies ?? 0) || a.id - b.id);
  const shown = rows.slice(0, limit);
  return {
    game: { id: game.id, name: game.name ?? null, state: game.state, turn: currentTurn(game), turnsCompleted: turnsCompleted(game) },
    map: { id: map.id, name: map.name },
    mine: {
      player: me.id,
      territories: rows.length,
      armies: rows.reduce((n, r) => n + (r.armies ?? 0), 0),
      bordersEnemy: rows.filter((r) => r.bordersEnemy).length,
      shown: shown.length,
      ...(rows.length > shown.length ? { omitted: rows.length - shown.length } : {}),
    },
    territories: shown,
  };
}

const FALLBACK_NOTE =
  "Decoded by a cached copy of war.app's client: the current version could not be looked up (a frozen or " +
  'signed-out tab?). Reload or focus a war.app tab; warapp_session_status shows the decoder.';

export function registerLiveTools(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_get_live_board',
    {
      title: 'Get the live board of a war.app game',
      description: untrustedDescription(
        'The current board of a war.app (Warzone) game as the web client shows it: every territory by name with ' +
          'its owner (a player name, "neutral", or "pickable" while territories are being picked), its armies, ' +
          'whether it is fogged and, in a Commanders game, whose commander stands on it (losing your commander ' +
          'eliminates you); plus each player\'s visible territory and army totals. Works in the pick ' +
          'phase and mid-game, where GameFeed has no board. On a large map, narrow it with `owner`, `territories` or ' +
          '`limit`/`offset` paging (the counts stay whole-board), or ask `mine: true` for a small view of your own ' +
          'territories: most armies first, each with `bordersEnemy` (and `enemies`, their GameFeed ids, and ' +
          '`enemyArmiesAdjacent`, the largest enemy stack in view beside it, null when hidden), `bordersFog`, ' +
          `\`commander\` and the \`bonuses\` it is in, at most \`limit\` rows (default ${MINE_DEFAULT_LIMIT}). Read-only.`,
      ),
      _meta: lookupMeta(['warzone board', 'live board', 'who owns what', 'pickable territories', 'where is my commander']),
      annotations: readAnnotations('Get a war.app live board'),
      inputSchema: z.object({
        game_id: gameIdArg,
        view: viewArg(
          VIEWS,
          'compact (default) lists the territories you can see (owner by name, armies, `commander` naming the owner of ' +
            'a commander standing there) with counts of fogged and pickable ones; "full" lists every territory with raw ' +
            'owner ids, fog flags and fog levels, its special units (commanders, bosses, a mod\'s custom units) with owners — a custom unit also with its `name`, ' +
            '`mod`, `health` and `combat` numbers (attack and defence power) — and in-game player ids.',
        ),
        owner: z
          .union([z.string(), z.number()])
          .optional()
          .describe('Only territories owned by: "me", "neutral", "pickable", or a player (name or GameFeed id).'),
        territories: z
          .array(z.union([z.string(), z.number()]))
          .min(1)
          .max(MAX_PICK_ARGS)
          .optional()
          .describe('Only these territories (ids or names).'),
        limit: z.coerce.number().int().min(1).max(5000).optional().describe('Page size; omit for every match.'),
        offset: z.coerce.number().int().min(0).optional().describe('Skip this many matches (from a previous `page.nextOffset`).'),
        mine: z
          .boolean()
          .optional()
          .describe(
            'Only your territories, most armies first, each flagged `bordersEnemy` (with the enemies beside it by GameFeed ' +
              'id, and `enemyArmiesAdjacent`, the largest enemy stack in view beside it, null when hidden), `bordersFog`, ' +
              `\`commander\`, and its \`bonuses\`; at most \`limit\` rows (default ${MINE_DEFAULT_LIMIT}). ` +
              'Not with `owner`, `territories`, `offset` or `view`.',
          ),
      }),
    },
    async ({ game_id, view, owner, territories: only, limit, offset, mine }) => {
      if (mine && (owner !== undefined || only !== undefined || offset !== undefined || view !== undefined)) {
        throw new McpToolError('`mine: true` is a view of its own: it takes no `owner`, `territories`, `offset` or `view`.', {
          hint: 'Ask `mine: true` with `limit` alone, or the other filters without it.',
        });
      }
      const game = await ctx.client.getGame(game_id, { settings: true });
      if (mine) {
        const me = await resolveMe(ctx, game.players, undefined);
        // Teammates are not enemies: the one team source (GameFeed's, else the game list's).
        const teams = await resolveTeamsFor(ctx, game, me);
        const teammates = new Set(teammatesOf(teams.game.players, teams.me).map((p) => p.id));
        const territories = await loadLiveTerritories(ctx, game);
        return respond(undefined, ['compact'], () => ({
          ...mineView(teams.game, territories, teams.me, teammates, limit ?? MINE_DEFAULT_LIMIT),
          ...(teams.known ? {} : { teamsUnknown: true, teamsNote: 'The teams could not be read: an enemy listed may be a teammate.' }),
        }));
      }
      const sel: BoardSelection = {
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      };
      if (only) sel.ids = new Set(only.map((t) => resolveTerritory(mapOf(game), t).id));
      if (owner !== undefined && String(owner).trim() !== '') {
        const o = String(owner).trim().toLowerCase();
        sel.owner =
          o === 'neutral'
            ? OWNER_NEUTRAL
            : o === 'pickable'
              ? OWNER_PICKABLE
              : inGameId(await resolveMe(ctx, game.players, o === 'me' ? undefined : owner));
      }
      const territories = await loadLiveTerritories(ctx, game);
      const decoder = ctx.decoderReport();
      return respond(view, VIEWS, (rung) => {
        const out = liveBoardView(game, territories, rung, sel);
        // What the decoding rests on (#148): always on full; on compact only when a stand-in decoded it.
        if (!decoder || (rung !== 'full' && !decoder.fallback)) return out;
        return {
          ...out,
          decoder:
            rung === 'full'
              ? decoder
              : { bundleVersion: decoder.bundleVersion, fallback: true, note: FALLBACK_NOTE },
        };
      });
    },
  );

  server.registerTool(
    'warapp_get_my_picks',
    {
      title: 'Get my territory picks in a war.app game',
      description: untrustedDescription(
        'The territory picks you have submitted for a war.app (Warzone) game in manual distribution, in priority ' +
          "order and by name, with the most war.app's client lets a player list (players × the territory limit). " +
          `Read-only; use warapp_submit_picks to change them.`,
      ),
      _meta: lookupMeta(['my picks', 'territory picks', 'what did i pick']),
      annotations: readAnnotations('Get my war.app picks'),
      inputSchema: z.object({ game_id: gameIdArg, player: playerArg }),
    },
    async ({ game_id, player }) => {
      const game = await ctx.client.getGame(game_id, { settings: true });
      const me = await resolveMe(ctx, game.players, player);
      const picks = await loadPicks(ctx, game.id, inGameId(me));
      // Kept while territories are being distributed, so the award can be read from it later (#166):
      // only for the signed-in account (no `player` given), the one war.app answers for.
      if (ctx.dataDir && player === undefined && game.state === 'DistributingTerritories' && picks.length)
        await writePickList(ctx.dataDir, game.id, me.id, picks);
      const name = nameIn(mapOf(game));
      return respond(undefined, ['compact'], () => ({
        game: { id: game.id, state: game.state },
        player: { id: me.id, name: me.name },
        picks: picks.map((id, i) => ({ priority: i + 1, id, name: name(id) })),
        count: picks.length,
        maxPicks: maxPicks(game),
      }));
    },
  );

  const submitSchema = z.object({
    game_id: gameIdArg,
    player: playerArg,
    territories: z
      .array(z.union([z.string(), z.number()]))
      .min(1)
      .max(MAX_PICK_ARGS)
      .describe('Your picks in priority order (first = most wanted): territory ids or names. Replaces any picks already submitted.'),
    without_teammate_list: z
      .boolean()
      .optional()
      .describe(
        "Team games only (#435): submit even though a teammate's list could not be read (unknown, not empty). " +
          'Default false: the submit is refused until it can be read, since a pick you both list goes to one of you. ' +
          'Set it only when waiting is worse, e.g. the pick deadline is close.',
      ),
  });

  interface PicksState {
    gameId: number;
    playerId: number;
    picks: Array<{ id: number; name: string }>;
    /** The account the plan checked and the gate bound (its GameFeed id). */
    me: number;
  }

  defineGatedWrite(
    server,
    {
      title: 'Submit territory picks in a war.app game',
      _meta: mintMeta('change', ['submit my picks', 'pick territories', 'choose starting territories']),
    },
    {
      name: 'warapp_submit_picks',
      description:
        'Submit your territory picks for a war.app (Warzone) game in manual distribution, in priority order — ' +
        'they replace any picks you submitted before. Every territory must be pickable on the live board; a list ' +
        "longer than war.app's client allows (players × territories per player) or shorter than the territories " +
        'each player is granted is warned about in the preview. In a team game it is refused while a teammate\'s pick ' +
        'list cannot be read (unknown, not empty) unless `without_teammate_list: true` is passed (#435). After sending, the picks are read back and ' +
        `reported verified only if they match exactly. ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Submit war.app picks',
        readOnly: false,
        destructive: true,
        idempotent: true,
        openWorld: true,
      }),
      inputSchema: submitSchema,
      async plan({ game_id, player, territories, without_teammate_list }) {
        const feed = await ctx.client.getGame(parseGameId(game_id), { settings: true });
        const map = mapOf(feed);
        // A write through the bridge always acts as the signed-in account, whatever `player` says
        // (issue #7): a different player, an unknown account and an account without a seat are refused.
        const seat = await requireMySeat(ctx, feed, { player, playing: false });
        // The teams (the team-game warning): GameFeed's, else the game list's (asked once per game, kept).
        const { game, me } = await resolveTeamsFor(ctx, feed, seat);
        const picks = territories.map((t) => resolveTerritory(map, t));
        const seen = new Set<number>();
        for (const t of picks) {
          if (seen.has(t.id)) {
            throw new McpToolError(`${untrustedText(t.name)} (${t.id}) is listed twice.`, { hint: 'List each territory once.' });
          }
          seen.add(t.id);
        }
        const { territories: board, info } = await loadLiveGame(ctx, game);
        const owner = new Map(board.map((t) => [t.territoryId, t]));
        const unpickable = picks.filter((t) => {
          const s = owner.get(t.id);
          return !s || s.fogged || s.owner !== OWNER_PICKABLE;
        });
        if (unpickable.length) {
          throw new McpToolError(
            `Not pickable on the live board: ${untrustedList(unpickable, UNTRUSTED_LIST_MAX, (t) => `${untrustedText(t.name)} (${t.id})`)}.`,
            {
              hint:
                game.state === 'DistributingTerritories'
                  ? 'Pick only territories warapp_get_live_board lists as "pickable".'
                  : `Picks are only open while the game distributes territories (game state: ${game.state}).`,
            },
          );
        }
        // The list's length is checked against the client's own bounds (#129) as a warning:
        // its picking UI stops at the maximum, and its validation rejects a list shorter
        // than the minimum, but neither is verified against the server.
        const pickable = board.filter((t) => !t.fogged && t.owner === OWNER_PICKABLE).map((t) => t.territoryId);
        const pickableCount = pickable.length;
        // Kept for the turns to come: where a player could have started (warapp_locate_opponents).
        // #201: with the picking board's neutrals, so a fogged one keeps its size later.
        if (ctx.dataDir) await writePickable(ctx.dataDir, game.id, me.id, pickable, pickingNeutrals(board));
        const bounds = clientPickLimits({
          territoryLimit: game.settings?.territoryLimit,
          players: game.players.length,
          pickable: pickableCount,
        });
        const lengthWarnings: string[] = [];
        if (bounds && picks.length > bounds.max)
          lengthWarnings.push(
            `war.app's client lets a player list at most ${bounds.max} picks here (${game.players.length} players × ${bounds.perPlayer} territories each); got ${picks.length}. The extra picks may be ignored.`,
          );
        // A team game (C2): my list and my teammate's are not agreed, so a pick we both list goes to one of
        // us; a list as long as the client allows (starts × all players) is the one that cannot run out.
        if (bounds && isTeamGame(game.players) && picks.length < bounds.max)
          lengthWarnings.push(
            `In a team game your list and your teammate's are not agreed: a pick you both list goes to one of you. ` +
              `A list of ${bounds.max} picks (${game.players.length} players × ${bounds.perPlayer} each) cannot run out; got ${picks.length}. ` +
              "A shorter list is safe only when no teammate lists any of its picks (warapp_plan_picks shortens it only then).",
          );
        if (bounds && picks.length < bounds.min)
          lengthWarnings.push(
            `war.app expects at least ${bounds.min} picks here (the territories each player is granted); got ${picks.length}, which it may reject.`,
          );
        // #435 (bug): a team game's picks went in while a teammate's list was unread (null), so an
        // overlap could not be seen (45731288: my second pick went to my teammate). Each teammate still
        // playing has its list read as warapp_plan_picks reads it (V5 teammate orders, else V6
        // GetTerritoryPicks); an unread one refuses the submit unless the caller says to go without it.
        // An empty list read is no refusal: the teammate has not picked yet, and picks around mine.
        // V6 (verified live 2026-11-22): a refusal that never lifts (187: war.app calls the player an opponent;
        // 188: automatic distribution) is no unread list — it would hold every submit for good — so it does not
        // refuse; 187 is named in the preview, as the team read may be wrong.
        const unread: number[] = [];
        const notMates: number[] = [];
        if (isTeamGame(game.players)) {
          const entries = teammateOrdersOf(info, game.players);
          for (const mate of teammatesOf(game.players, me).filter((p) => (p.state ?? 'Playing') === 'Playing')) {
            const read = await readTeammatePicks(ctx, game.id, mate, entries?.find((e) => e.playerId === mate.id));
            if (read === null) unread.push(mate.id);
            else if (read.refused === 'not-teammate') notMates.push(mate.id);
          }
        }
        if (notMates.length) lengthWarnings.push(notTeammateWarning(notMates));
        if (unread.length && without_teammate_list !== true)
          throw new McpToolError(
            `Your teammate's list (player ${unread.join(', ')}) could not be read, so an overlap with yours cannot be seen: a pick you both list goes to one of you.`,
            {
              hint:
                "Nothing was sent. Wait until it can be read (warapp_get_team, warapp_plan_picks show it), agree a list in team chat, " +
                'or pass without_teammate_list: true to submit anyway when the pick deadline is close.',
            },
          );
        if (unread.length)
          lengthWarnings.push(
            `Your teammate's list (player ${unread.join(', ')}) was not read: submitted without it (without_teammate_list), so an overlap cannot be seen.`,
          );
        const playerId = inGameId(me);
        const territoryIds = picks.map((t) => t.id);
        const named = picks.map((t) => ({ id: t.id, name: t.name }));
        return {
          gate: {
            action: 'warapp.submit_picks',
            // By id only: player and territory names are other people's words and go,
            // delimited, in labelled fields.
            summary: `Submit ${picks.length} territory pick${picks.length === 1 ? '' : 's'} for player ${me.id} in game ${game.id}`,
            account: writeAccount(me.id),
            target: game.id,
            payload: { method: 'SendTerritoryPicks', gameId: game.id, playerId, territoryIds },
            willSend: {
              game: game.id,
              player: untrustedText(me.name),
              picksInPriorityOrder: named.map((t) => ({ id: t.id, name: untrustedText(t.name) })),
            },
            preview: {
              account: shownAccount(me.name, me.id),
              note: 'Replaces any picks already submitted for this game.',
              untrusted: UNTRUSTED_PREVIEW_NOTE,
              ...(lengthWarnings.length ? { warnings: lengthWarnings } : {}),
            },
          },
          state: { gameId: game.id, playerId, picks: named, me: me.id } satisfies PicksState,
        };
      },
      async execute({ gameId, playerId, picks, me }: PicksState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const ids = picks.map((p) => p.id);
        const base = { game: gameId, picks };
        const result = await sendAndVerify({
          send: async () => {
            await ctx.rpc.call('SendTerritoryPicks', Method.SendTerritoryPicks, (w) =>
              writeSendTerritoryPicksParams(w, gameId, ids),
            );
          },
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            verified: false,
            ...base,
            readBack: null,
            warning:
              `war.app did not confirm the picks (${failure}), so they may already have been saved. ` +
              'Check warapp_get_my_picks before resubmitting.',
          }),
          readBack: () => loadPicks(ctx, gameId, playerId),
          // The send went through: a failed read-back must not hide that (#130).
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            sent: true,
            verified: false,
            ...base,
            readBack: null,
            readBackError: failure,
            warning: 'war.app accepted the picks, but reading them back failed. Check warapp_get_my_picks before resubmitting.',
          }),
          classify: async (readBack) => {
            // What war.app holds is the list the award will use: kept to read the award from (#166).
            if (ctx.dataDir && readBack.length) await writePickList(ctx.dataDir, gameId, me, readBack);
            const verified = readBack.length === ids.length && readBack.every((id, i) => id === ids[i]);
            return verified
              ? { status: 'verified' as const, outcome: 'confirmed' as const, sent: true, verified, ...base, readBack }
              : {
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  sent: true,
                  verified,
                  ...base,
                  readBack,
                  warning: 'war.app did not read back exactly these picks. Check warapp_get_my_picks before resubmitting.',
                };
          },
        });
        // #437 task 3: what was sent and read back into the game's decision log (ids only; the latest send wins).
        await capturePicksSent(ctx, gameId, me, {
          sent: ids,
          readBack: result.readBack ?? null,
          verified: result.verified,
          outcome: result.outcome,
        });
        return result;
      },
    },
  );
}
