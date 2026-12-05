// warapp_trade_view: "what could I trade to player X" in one call — my territories bordering X's (cheapest to give
// first: outside a bonus I hold, fewest armies), each with its bonuses, what giving it would cost and who else it
// touches; mirrored, X's territories bordering me that would complete a bonus of mine. One GameFeed read (with the
// map) and one live-board read; read-only, nothing kept. `tradeView` is pure.
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { MapGraph } from '../analysis/index.js';
import { bonusTerritories } from '../analysis/bonuses.js';
import { parseGameId } from '../client.js';
import { FOG_LEVEL_OWNER_ONLY, OWNER_NEUTRAL, OWNER_PICKABLE, inGameOf, playersByInGameId, type LiveTerritory } from '../live.js';
import type { Player } from '../normalize.js';
import { carriesTeam } from '../teams.js';
import { currentTurn, gameIdArg, graphOf, readAnnotations, respond, untrustedDescription, untrustedText } from './common.js';
import { lookupMeta } from './hints.js';
import { loadLiveTerritories, type LiveContext } from './live-context.js';
import { mapOf } from './map.js';
import { resolveTeamsFor } from './team-source.js';
import { requirePlayingSeat } from './turn.js';
import { accountUnknown } from './write-kit.js';

export const DEFAULT_TRADE_ROWS = 15;
export const MAX_TRADE_ROWS = 50;

/** A neighbour that is neither mine nor X's: its owner's GameFeed id, or what the board says instead. */
export type OtherOwner = number | 'neutral' | 'pickable' | 'fog' | 'unknown';

export interface GiveRow {
  territory: { id: number; name: string };
  armies: number | null;
  /** `missing`: its members not mine now (0 when I hold it whole). */
  bonuses: Array<{ id: number; name: string; value: number; iHold: boolean; missing: number; wouldLose: number }>;
  /** In any bonus worth more than 0. */
  paying: boolean;
  /** The income lost by giving it: the value of every bonus of it I hold whole now. */
  wouldLose: number;
  /** In a paying bonus I am one capture from holding (one member not mine): giving it costs a bonus about to be mine. */
  nearlyHeld: boolean;
  /** X's territories (in view) it borders. */
  borders: number[];
  otherNeighbours: Array<{ id: number; owner: OtherOwner }>;
  /** `null` when the only other neighbours are fogged or off the board: unknown. */
  onlyTouchesXAndMe: boolean | null;
}

export interface TakeRow {
  territory: { id: number; name: string };
  /** X's armies there; `null` when the board shows the owner only. */
  armies: number | null;
  bonus: { id: number; name: string; value: number };
  /** Members I would still miss after taking it (0: it completes the bonus). */
  missing: number;
  completes: boolean;
}

/** Free rows first, then rows that cost a bonus about to be mine, then rows that cost a bonus I hold. */
const giveTier = (r: GiveRow): number => (r.wouldLose > 0 ? 2 : r.nearlyHeld ? 1 : 0);

/** At most this many fogged ids are listed; the rest are counted. */
export const MAX_FOGGED_LISTED = 20;

/**
 * The fogged territories beside mine, those bordering the player's visible land first (the likeliest to hide a give
 * row), then by id, at most `MAX_FOGGED_LISTED`, with the whole count: a large map listed well over 100.
 */
export function capFogged(ids: readonly number[], nearX: (id: number) => boolean): { foggedBesideMe: number[]; foggedBesideMeCount: number } {
  const sorted = [...ids].sort((a, b) => Number(nearX(b)) - Number(nearX(a)) || a - b);
  return { foggedBesideMe: sorted.slice(0, MAX_FOGGED_LISTED), foggedBesideMeCount: ids.length };
}

/** Pure: the give rows (and, with `mirror`, the take rows) for me against `x`, both sorted, uncut. */
export function tradeView(
  g: MapGraph,
  board: readonly LiveTerritory[],
  players: readonly Player[],
  me: Player,
  x: Player,
  opts: { mirror?: boolean } = {},
) {
  const byInGame = playersByInGameId(players);
  const cells = new Map(board.map((t) => [t.territoryId, t]));
  const meIn = inGameOf(me);
  const xIn = inGameOf(x);
  const ownedBy = (id: number, who: number | undefined) => {
    const t = cells.get(id);
    return who !== undefined && !!t && !t.fogged && t.owner === who;
  };
  const mine = (id: number) => ownedBy(id, meIn);
  const xs = (id: number) => ownedBy(id, xIn);
  const name = (id: number) => ({ id, name: g.territoryById.get(id)?.name ?? String(id) });
  const neighbours = (id: number) => g.neighbors.get(id) ?? [];
  const bonusesOf = new Map<number, number[]>();
  const membersOf = new Map<number, readonly number[]>();
  for (const b of g.map.bonuses) {
    const members = bonusTerritories(g, b.id);
    membersOf.set(b.id, members);
    for (const t of members) bonusesOf.set(t, [...(bonusesOf.get(t) ?? []), b.id]);
  }
  const iHold = (bonusId: number) => {
    const m = membersOf.get(bonusId) ?? [];
    return m.length > 0 && m.every(mine);
  };
  const bonus = (id: number) => g.bonusById.get(id)!;
  const ownerOf = (id: number): OtherOwner => {
    const t = cells.get(id);
    if (!t) return 'unknown';
    if (t.fogged) return 'fog';
    if (t.owner === OWNER_NEUTRAL) return 'neutral';
    if (t.owner === OWNER_PICKABLE) return 'pickable';
    return t.owner > 0 ? (byInGame.get(t.owner)?.id ?? 'unknown') : 'unknown';
  };
  const armiesOf = (t: LiveTerritory | undefined) => (!t || t.fogged || t.fogLevel === FOG_LEVEL_OWNER_ONLY ? null : t.armies);

  const myIds = board.filter((t) => mine(t.territoryId)).map((t) => t.territoryId);
  const give: GiveRow[] = [];
  const foggedBesideMe = new Set<number>();
  for (const id of myIds) {
    const around = neighbours(id);
    for (const n of around) if (ownerOf(n) === 'fog' || ownerOf(n) === 'unknown') foggedBesideMe.add(n);
    const borders = around.filter(xs);
    if (!borders.length) continue;
    const bonuses = (bonusesOf.get(id) ?? []).map((b) => {
      const held = iHold(b);
      const value = bonus(b).value;
      const missing = (membersOf.get(b) ?? []).filter((m) => !mine(m)).length;
      return { id: b, name: bonus(b).name, value, iHold: held, missing, wouldLose: held && value > 0 ? value : 0 };
    });
    const otherNeighbours = around.filter((n) => !mine(n) && !xs(n)).map((n) => ({ id: n, owner: ownerOf(n) }));
    const known = otherNeighbours.filter((o) => o.owner !== 'fog' && o.owner !== 'unknown');
    give.push({
      territory: name(id),
      armies: armiesOf(cells.get(id)),
      bonuses,
      paying: bonuses.some((b) => b.value > 0),
      wouldLose: bonuses.reduce((s, b) => s + b.wouldLose, 0),
      nearlyHeld: bonuses.some((b) => b.value > 0 && !b.iHold && b.missing === 1),
      borders,
      otherNeighbours,
      onlyTouchesXAndMe: known.length ? false : otherNeighbours.length ? null : true,
    });
  }
  give.sort(
    (a, b) =>
      giveTier(a) - giveTier(b) ||
      (a.armies ?? Infinity) - (b.armies ?? Infinity) ||
      a.wouldLose - b.wouldLose ||
      a.territory.id - b.territory.id,
  );

  let take: TakeRow[] | undefined;
  if (opts.mirror) {
    take = [];
    const theirs = board.filter((t) => xs(t.territoryId) && neighbours(t.territoryId).some(mine));
    for (const t of theirs) {
      for (const b of bonusesOf.get(t.territoryId) ?? []) {
        const bn = bonus(b);
        if (bn.value <= 0) continue;
        const missing = (membersOf.get(b) ?? []).filter((m) => m !== t.territoryId && !mine(m)).length;
        take.push({ territory: name(t.territoryId), armies: armiesOf(t), bonus: { id: b, name: bn.name, value: bn.value }, missing, completes: missing === 0 });
      }
    }
    take.sort(
      (a, b) =>
        Number(b.completes) - Number(a.completes) ||
        b.bonus.value - a.bonus.value ||
        a.missing - b.missing ||
        a.territory.id - b.territory.id ||
        a.bonus.id - b.bonus.id,
    );
  }
  const nearX = (id: number) => neighbours(id).some(xs);
  return { give, ...(take ? { take } : {}), ...capFogged([...foggedBesideMe], nearX) };
}

const FOG_NOTE =
  "Only the player's territories in view count: a fogged territory beside yours (`foggedBesideMe`) may be theirs too, " +
  'so `give` may be missing rows. Your own territories and armies are always in view, so `iHold`, `wouldLose` and ' +
  "`missing` are exact; an owner of \"fog\" is unknown, and `onlyTouchesXAndMe` is null when only fog decides it.";

function playerArg(raw: number | string): number {
  const n = Number(String(raw).trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new McpToolError(`${JSON.stringify(String(raw))} is not a GameFeed player id.`, { hint: 'warapp_get_game lists each player\'s id.' });
  }
  return n;
}

export function registerTradeViewTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_trade_view',
    {
      title: 'What could I trade to a war.app player',
      description: untrustedDescription(
        'What you could trade to one player in a war.app (Warzone) game, in one call: `give` lists your territories ' +
          'bordering theirs, cheapest first (outside a bonus you hold or are one capture from completing, then fewest armies), each with its armies, its ' +
          'bonuses (value, whether you hold it, the income giving it would lose), and its other neighbours (owner as ' +
          'a GameFeed id, "neutral" or "fog"). `mirror: true` adds `take`: their territories bordering you that would ' +
          'complete a bonus of yours, completes first. Fog included: says what is unknown. One GameFeed read and one ' +
          'live-board read. Read-only.',
      ),
      _meta: lookupMeta(['trade territories', 'what can i give', 'territory swap', 'border with player']),
      annotations: readAnnotations('What could I trade to a war.app player'),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: z.union([z.number(), z.string()]).describe("The other player's GameFeed id (as warapp_get_game lists it)."),
        mirror: z.boolean().optional().describe('Also list their territories bordering you that would complete a bonus of yours (default false).'),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_TRADE_ROWS)
          .optional()
          .describe(`Max rows in each list (default ${DEFAULT_TRADE_ROWS}).`),
      }),
    },
    async ({ game_id, player, mirror, limit }) => {
      const gameId = parseGameId(game_id);
      const xId = playerArg(player);
      const token = await ctx.myInviteToken().catch(() => undefined);
      if (token === undefined) throw accountUnknown(ctx, 'what you could trade cannot be read');
      const feed = await ctx.client.getGame(gameId, { settings: true });
      if (feed.state !== 'Playing') {
        throw new McpToolError(`Game ${feed.id} is not being played (game state: ${feed.state}), so there is nothing to trade.`, {
          hint: 'A trade view needs a game in its turns: warapp_my_games lists yours.',
        });
      }
      const seat = feed.players.find((p) => p.id === token);
      if (!seat) throw new McpToolError(`The signed-in war.app account is not a player in game ${feed.id}.`, { hint: 'Check the game id with warapp_my_games.' });
      if (xId === seat.id) {
        throw new McpToolError(`Player ${xId} is you (the signed-in account): name another player.`, { hint: 'warapp_get_game lists the players and their ids.' });
      }
      if (!feed.players.some((p) => p.id === xId)) {
        throw new McpToolError(`Player ${xId} is not a player in game ${feed.id}.`, { hint: 'warapp_get_game lists the players and their ids.' });
      }
      requirePlayingSeat(feed, seat);
      const { game, me, known } = await resolveTeamsFor(ctx, feed, seat);
      const x = game.players.find((p) => p.id === xId)!;
      if (carriesTeam(me.team) && x.team === me.team) {
        throw new McpToolError(`${untrustedText(x.name)} (${x.id}) is your teammate in game ${game.id}: there is nothing to trade with a teammate.`, {
          hint: 'warapp_team_brief covers coordinating with a teammate.',
        });
      }
      const map = mapOf(game);
      const g = graphOf(map);
      const territories = await loadLiveTerritories(ctx, game);
      const view = tradeView(g, territories, game.players, me, x, { mirror: mirror === true });
      const cap = limit ?? DEFAULT_TRADE_ROWS;
      const others = new Set<number>();
      for (const r of view.give) for (const o of r.otherNeighbours) if (typeof o.owner === 'number') others.add(o.owner);
      const names = Object.fromEntries(
        [...others].sort((a, b) => a - b).map((id) => [String(id), untrustedText(game.players.find((p) => p.id === id)?.name ?? String(id))]),
      );
      const warnings: string[] = [];
      if (!known) warnings.push(`The teams in game ${game.id} could not be read: ${untrustedText(x.name)} may be your teammate.`);
      if (x.state !== undefined && x.state !== 'Playing') warnings.push(`${untrustedText(x.name)} is no longer playing (state: ${x.state}).`);
      return respond(undefined, ['compact'], () => ({
        game: { id: game.id, turn: currentTurn(game), turnsCompleted: game.numberOfTurns ?? null },
        me: { id: me.id, name: untrustedText(me.name) },
        player: { id: x.id, name: untrustedText(x.name) },
        give: view.give.slice(0, cap),
        giveShown: `${Math.min(cap, view.give.length)} of ${view.give.length}`,
        ...(view.take
          ? { take: view.take.slice(0, cap), takeShown: `${Math.min(cap, view.take.length)} of ${view.take.length}` }
          : {}),
        names,
        fog: { foggedBesideMe: view.foggedBesideMe, foggedBesideMeCount: view.foggedBesideMeCount, note: FOG_NOTE },
        ...(warnings.length ? { warnings } : {}),
      }));
    },
  );
}
