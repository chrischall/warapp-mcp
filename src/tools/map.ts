import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { analyzeBonuses, applyBonusOverrides, findChokepoints, type BonusAnalysis, type MapGraph } from '../analysis/index.js';
import { bonusTerritories } from '../analysis/bonuses.js';
import { gameBaseIncome } from '../analysis/player.js';
import type { WarappClient } from '../client.js';
import { OWNER_NEUTRAL, OWNER_PICKABLE, playersByInGameId, type LiveTerritory } from '../live.js';
import type { Game, GameMap, GameSettings } from '../normalize.js';
import {
  gameIdArg,
  graphOf,
  mapSummary,
  readAnnotations,
  respond,
  round2,
  untrustedDescription,
  untrustedList,
  untrustedText,
  viewArg,
} from './common.js';
import { lookupMeta } from './hints.js';
import { failureText, loadLiveTerritories, type LiveContext } from './live-context.js';
import { modeRow, withModeTerritories } from './map-details.js';
import { bonusNamed, suggestNames, territoryMissed, type NameSuggestion } from './name-match.js';
import { resolveTerritory } from './resolve.js';

const VIEWS = ['compact', 'full'] as const;
const DEFAULT_LIMIT = 25;
const COMPACT_CHOKEPOINTS = 20;
/** The most territories one `neighbours_of` list may name. */
export const MAX_NEIGHBOURS_OF = 20;
/** The most member territories a bonus-name miss lists in its error text (its entry in a list lists all). */
const MISS_MEMBERS_SHOWN = 30;

type Sort = 'easiest' | 'value' | 'name';

const SORTS: Record<Sort, (a: BonusAnalysis, b: BonusAnalysis) => number> = {
  easiest: (a, b) =>
    b.score - a.score || b.value - a.value || a.territoryIds.length - b.territoryIds.length || a.bonusId - b.bonusId,
  value: (a, b) => b.value - a.value || b.score - a.score || a.bonusId - b.bonusId,
  name: (a, b) => a.name.localeCompare(b.name) || a.bonusId - b.bonusId,
};

/**
 * The game's map with the game's bonus values (its `OverriddenBonuses` applied —
 * load the game with `settings: true`), or a clear error when the feed did not send one.
 */
export function mapOf(game: Game): GameMap {
  if (game.map) return applyBonusOverrides(game.map, game.settings);
  throw new McpToolError(`war.app sent no map for game ${game.id}.`, {
    hint: 'Try again in a moment; if it persists the game may not have a map assigned yet.',
  });
}

const named = (g: MapGraph, ids: readonly number[]) =>
  ids.map((id) => ({ id, name: g.territoryById.get(id)?.name ?? String(id) }));

const row = (b: BonusAnalysis) => ({
  bonusId: b.bonusId,
  name: b.name,
  value: b.value,
  territories: b.territoryIds.length,
  borders: b.borderTerritoryIds.length,
  entryPoints: b.entryPointIds.length,
  valuePerTerritory: round2(b.valuePerTerritory),
  score: round2(b.score),
});

function detail(g: MapGraph, b: BonusAnalysis) {
  const out: Record<string, unknown> = {
    bonusId: b.bonusId,
    name: b.name,
    value: b.value,
    territories: named(g, b.territoryIds),
    borders: named(g, b.borderTerritoryIds),
    entryPoints: named(g, b.entryPointIds),
    valuePerTerritory: round2(b.valuePerTerritory),
    valuePerBorder: round2(b.valuePerBorder),
    score: round2(b.score),
  };
  if (b.isSuperbonus) {
    out.memberBonuses = b.memberBonusIds.map((id) => ({ id, name: g.bonusById.get(id)?.name ?? String(id) }));
  }
  return out;
}

/**
 * The income map (mega-game spec part 3): only the bonuses that pay in this game (value > 0 after its
 * `OverriddenBonuses`), each with its size and member territories (a superbonus's flattened), highest
 * value first (then the smaller, then by id), and the base income every player gets on top. A bonus
 * worth 0 or less is left out — it pays nothing here, though its territories can still be crossed.
 */
export function incomeMap(g: MapGraph, settings: GameSettings | undefined, opts: { bonus?: string; limit?: number } = {}) {
  const paying = g.map.bonuses.filter((b) => b.value > 0);
  const q = opts.bonus?.trim().toLowerCase();
  const rows = paying
    .filter((b) => !q || b.name.toLowerCase().includes(q))
    .map((b) => ({ b, members: bonusTerritories(g, b.id) }))
    .sort((x, y) => y.b.value - x.b.value || x.members.length - y.members.length || x.b.id - y.b.id);
  const shown = opts.limit === undefined ? rows : rows.slice(0, opts.limit);
  const per = settings?.bonusArmyPer ?? 0;
  return {
    baseIncome: gameBaseIncome(settings),
    ...(per > 0 ? { territoriesPerArmy: per } : {}),
    paying: paying.length,
    notPaying: g.map.bonuses.length - paying.length,
    bonusesShown: `${shown.length} of ${rows.length}`,
    bonuses: shown.map(({ b, members }) => ({
      bonusId: b.id,
      name: b.name,
      value: b.value,
      size: members.length,
      territories: named(g, members),
      ...(b.bonusIds.length ? { memberBonuses: b.bonusIds.map((id) => ({ id, name: g.bonusById.get(id)?.name ?? String(id) })) } : {}),
    })),
    note:
      `Income each turn is the base income (${gameBaseIncome(settings)}${per > 0 ? `, or 1 per ${per} territor${per === 1 ? 'y' : 'ies'} held when that is more` : ''}) ` +
      "plus every bonus listed here held whole, at the game's values (its overridden bonuses applied). Every other bonus pays nothing in this game; its territories can still be crossed.",
  };
}

/** #791: the game states whose live board `neighbours_of` reads (a lobby or a finished game has none to read). */
const BOARD_STATES: ReadonlySet<string> = new Set(['Playing', 'DistributingTerritories']);

/** #791: a territory's owner and armies on the live board (as warapp_get_live_board names them); unknown when not on it. */
function boardCell(t: LiveTerritory | undefined, byInGame: ReturnType<typeof playersByInGameId>) {
  if (!t) return { owner: null, ownerId: null, armies: null };
  if (t.fogged) return { owner: 'fogged', ownerId: null, armies: null, fogged: true };
  const player = t.owner > 0 ? byInGame.get(t.owner) : undefined;
  const owner =
    t.owner === OWNER_NEUTRAL ? 'neutral' : t.owner === OWNER_PICKABLE ? 'pickable' : t.owner > 0 ? (player?.name ?? `player ${t.owner}`) : 'unknown';
  return { owner, ownerId: player?.id ?? null, armies: t.armies };
}

/**
 * #791: `territoryId`'s neighbours (ascending id), each with its name and the bonuses it is a direct member of, and with a
 * board (the live territories) each one's owner and armies under fog. Pure.
 */
export function neighboursOf(g: MapGraph, game: Pick<Game, 'players'>, territoryId: number, board?: readonly LiveTerritory[]) {
  const bonusIds = (id: number) => g.map.bonuses.filter((b) => b.territoryIds.includes(id)).map((b) => b.id);
  const cells = board ? new Map(board.map((t) => [t.territoryId, t])) : undefined;
  const byInGame = playersByInGameId(game.players);
  const row = (id: number) => ({
    id,
    name: g.territoryById.get(id)?.name ?? String(id),
    bonusIds: bonusIds(id),
    ...(cells ? boardCell(cells.get(id), byInGame) : {}),
  });
  return { territory: row(territoryId), neighbours: (g.neighbors.get(territoryId) ?? []).map(row) };
}

type Wanted = string | number;

/** A `neighbours_of` input that names no territory: the closest names and, when it names a bonus, that bonus's members. */
interface Miss {
  error: string;
  hint: string;
  bonus?: { id: number; name: string; territories: Array<{ id: number; name: string }> };
  suggestions: NameSuggestion[];
}

function missOf(g: MapGraph, input: Wanted): Miss {
  const raw = String(input).trim();
  const b = bonusNamed(g.map, raw);
  const bonus = b ? { id: b.id, name: b.name, territories: named(g, bonusTerritories(g, b.id)) } : undefined;
  const suggestions = suggestNames(g.map, raw).filter((s) => !(b && s.kind === 'bonus' && s.id === b.id));
  // Map names are map-maker text: delimited, since an error sits outside the untrusted envelope.
  const parts = [`No territory matches ${JSON.stringify(raw)}.`];
  if (bonus) {
    parts.push(
      `${untrustedText(bonus.name)} is a bonus (id ${bonus.id}), not a territory; its territories: ` +
        `${untrustedList(bonus.territories, MISS_MEMBERS_SHOWN, (t) => `${untrustedText(t.name)} (${t.id})`)}.`,
    );
  }
  if (suggestions.length) {
    parts.push(`Closest names: ${suggestions.map((s) => `${untrustedText(s.name)} (${s.kind} ${s.id})`).join(', ')}.`);
  }
  const hint = bonus ? 'Pass one of its territories (id or name).' : "Use the territory's id, or part of its name as spelled in the game.";
  return { error: parts.join(' '), hint, ...(bonus ? { bonus } : {}), suggestions };
}

/** One `neighbours_of` input: its territory id, or why it names none (a miss, or a part of several names). */
function resolveWanted(g: MapGraph, input: Wanted): { id: number } | { miss: Miss } | { error: string } {
  if (territoryMissed(g.map, input)) return { miss: missOf(g, input) };
  try {
    return { id: resolveTerritory(g.map, input).id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function chokepoints(g: MapGraph, limit?: number) {
  const all = findChokepoints(g);
  const bonusName = (id: number | null) => (id === null ? null : (g.bonusById.get(id)?.name ?? String(id)));
  return (limit === undefined ? all : all.slice(0, limit)).map((c) => ({
    territoryId: c.territoryId,
    name: c.name,
    degree: c.degree,
    reasons: c.reasons,
    bonus: bonusName(c.bonusId),
    connects: c.connectsBonusIds.map((id) => bonusName(id)),
  }));
}

export function registerMapTool(server: McpServer, client: WarappClient, live: LiveContext): void {
  server.registerTool(
    'warapp_get_map',
    {
      title: 'Get a war.app game map: bonuses and chokepoints',
      description: untrustedDescription(
        'Analyze the map of a war.app (Warzone) game: a bonus table ranked easiest-to-take first (army value, ' +
          'territory count, border territories to defend, entry points, value per territory, ease score) and the ' +
          'map\'s chokepoints (articulation points, bridges between regions, narrow connectors). Filter with ' +
          '`bonus` (part of a bonus name) to see one bonus\'s territories, borders and entry points by name. ' +
          'View "full" also lists the map\'s distribution modes with the territories each lets a player start on ' +
          '(read once from war.app\'s map details through the web-client channel (direct or bridge), then kept with the map; unknown is null). ' +
          '`income_map: true` answers only the income map instead: the bonuses that pay in this game (value above 0 after the game\'s ' +
          'overridden bonus values; a bonus overridden to 0 pays nothing but can still be crossed), each with its value, size and member ' +
          'territories, highest value first, and the base income (MinimumArmyBonus) every player gets on top. ' +
          'Every view uses the game\'s overridden bonus values, not the map\'s defaults. ' +
          `\`neighbours_of\` (a territory id or name, or a list of up to ${MAX_NEIGHBOURS_OF} answered as \`results\`, one entry each) ` +
          'answers only that territory and its neighbours, each with its id, name and the ' +
          'ids of the bonuses it is a direct member of, and — in a game being played or picked, unless `board: false` — its owner ' +
          '(a player name, "neutral", "pickable" or "fogged"; null when the board does not list it), the owner\'s GameFeed id and ' +
          'its armies from the live board as you see it, fog included (one live-board read through the web-client channel). ' +
          'Map-only otherwise — needs no board, so it works in a lobby. Read-only.',
      ),
      _meta: lookupMeta(['warzone map', 'best bonuses', 'easiest bonus', 'chokepoints']),
      annotations: readAnnotations('Get a war.app map'),
      inputSchema: z.object({
        game_id: gameIdArg,
        bonus: z.string().optional().describe('Only bonuses whose name contains this (case-insensitive); rows list member territories by name.'),
        sort: z
          .enum(['easiest', 'value', 'name'])
          .optional()
          .describe('Bonus order: "easiest" (default — ease score = value / (territories + borders)), "value", or "name".'),
        income_map: z
          .boolean()
          .optional()
          .describe("Only the income map: the bonuses that pay at this game's values, with members and size, and the base income (default false)."),
        limit: z.coerce.number().int().min(1).max(1000).optional().describe(`Max bonus rows (default ${DEFAULT_LIMIT} on compact; all on full).`),
        neighbours_of: z
          .union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))])
          .optional()
          .describe(
            `Only this territory (id or name), or a list of up to ${MAX_NEIGHBOURS_OF} (one entry each, one board read), and its neighbours, ` +
              'with bonus ids, and owners and armies from the live board in a game in play. A name that misses suggests the closest ' +
              'territory and bonus names; a bonus name lists its territories.',
          ),
        board: z
          .boolean()
          .optional()
          .describe('With neighbours_of: read the live board for owners and armies (default true in a game being played or picked).'),
        view: viewArg(
          VIEWS,
          `compact (default) keeps positive-value bonuses as one-line rows (counts, value per territory, score) and the top ${COMPACT_CHOKEPOINTS} chokepoints; ` +
            '"full" lists every bonus (zero and negative included) with member, border and entry-point territories by name, every chokepoint, ' +
            'and each distribution mode with its starting territory count and ids.',
        ),
      }),
    },
    async ({ game_id, bonus, sort, limit, view, income_map, neighbours_of, board }) => {
      // Settings carry the game's overridden bonus values, which the bonus table reports.
      const game = await client.getGame(game_id, { settings: true });
      const map = mapOf(game);
      const g = graphOf(map);
      const wanted = Array.isArray(neighbours_of) ? neighbours_of : undefined;
      if (wanted) {
        if (!wanted.length) throw new McpToolError('`neighbours_of` is an empty list.', { hint: 'Name at least one territory (id or name).' });
        if (wanted.length > MAX_NEIGHBOURS_OF) {
          throw new McpToolError(`\`neighbours_of\` names ${wanted.length} territories; at most ${MAX_NEIGHBOURS_OF} per call.`, {
            hint: `Split the list into calls of ${MAX_NEIGHBOURS_OF} or fewer.`,
          });
        }
      }
      const single = !wanted && neighbours_of !== undefined && String(neighbours_of).trim() !== '' ? (neighbours_of as Wanted) : undefined;
      if (wanted || single !== undefined) {
        const resolved = (wanted ?? [single as Wanted]).map((input) => ({ input, r: resolveWanted(g, input) }));
        if (single !== undefined) {
          const r = resolved[0]!.r;
          if ('miss' in r) throw new McpToolError(r.miss.error, { hint: r.miss.hint });
          if ('error' in r) resolveTerritory(map, single); // throws the resolver's own refusal (a part of several names)
        }
        // #791: one live-board read for the whole batch, and none when nothing resolved.
        let territories: LiveTerritory[] | undefined;
        let boardUnread: string | undefined;
        if (board !== false && BOARD_STATES.has(game.state) && resolved.some(({ r }) => 'id' in r)) {
          try {
            territories = await loadLiveTerritories(live, game);
          } catch (e) {
            boardUnread = failureText(e);
          }
        }
        const boardFields = {
          board: territories ? 'live' : boardUnread !== undefined ? 'unread' : 'none',
          ...(boardUnread !== undefined ? { boardUnread } : {}),
        };
        if (single !== undefined) {
          const id = (resolved[0]!.r as { id: number }).id;
          return respond(undefined, ['compact'], () => ({ map: mapSummary(map), ...neighboursOf(g, game, id, territories), ...boardFields }));
        }
        return respond(undefined, ['compact'], () => ({
          map: mapSummary(map),
          ...boardFields,
          results: resolved.map(({ input, r }) =>
            'id' in r
              ? { input, found: true, ...neighboursOf(g, game, r.id, territories) }
              : 'miss' in r
                ? { input, found: false, error: r.miss.error, ...(r.miss.bonus ? { bonus: r.miss.bonus } : {}), suggestions: r.miss.suggestions }
                : { input, found: false, error: r.error },
          ),
        }));
      }
      if (income_map) {
        return respond(undefined, ['compact'], () => ({
          map: mapSummary(map),
          incomeMap: incomeMap(g, game.settings, { ...(bonus ? { bonus } : {}), ...(limit !== undefined ? { limit } : {}) }),
        }));
      }
      // #328: only the full table lists the modes' starting territories, so only it may ask war.app for them.
      const modes = view === 'full' && !bonus?.trim() ? await withModeTerritories(live, map) : undefined;
      const order = SORTS[sort ?? 'easiest'];
      return respond(view, VIEWS, (rung) => {
        const all = analyzeBonuses(g);
        if (bonus?.trim()) {
          const q = bonus.trim().toLowerCase();
          const hits = all.filter((b) => b.name.toLowerCase().includes(q)).sort(order);
          if (!hits.length) {
            // The map name is map-maker text: delimited, since errors sit outside the untrusted envelope.
            throw new McpToolError(`No bonus on map ${map.id} (${untrustedText(map.name)}) matches ${JSON.stringify(bonus)}.`, {
              hint: 'Use part of the bonus name as the game spells it, or omit `bonus` to list the ranked table.',
            });
          }
          const shown = hits.slice(0, limit ?? DEFAULT_LIMIT);
          return { map: mapSummary(map), bonuses: shown.map((b) => detail(g, b)), bonusesShown: `${shown.length} of ${hits.length}` };
        }
        if (rung === 'full') {
          const sorted = all.sort(order);
          const shown = limit === undefined ? sorted : sorted.slice(0, limit);
          return {
            map: mapSummary(map),
            bonuses: shown.map((b) => detail(g, b)),
            bonusesShown: `${shown.length} of ${sorted.length}`,
            chokepoints: chokepoints(g),
            distributionModes: (modes?.map ?? map).distributionModes.map(modeRow),
            ...(modes?.warnings.length ? { warnings: modes.warnings } : {}),
          };
        }
        const positive = all.filter((b) => b.value >= 1).sort(order);
        const shown = positive.slice(0, limit ?? DEFAULT_LIMIT);
        const hidden = all.length - positive.length;
        return {
          map: mapSummary(map),
          bonuses: shown.map(row),
          bonusesShown: `${shown.length} of ${positive.length}`,
          // #70: say what compact leaves out (the turn planner always counts every bonus).
          ...(hidden
            ? {
                bonusesHidden: `${hidden} zero- or negative-value bonuses not listed (view "full" or a \`bonus\` filter shows them; the turn planner counts every bonus)`,
              }
            : {}),
          chokepoints: chokepoints(g, COMPACT_CHOKEPOINTS),
        };
      });
    },
  );
}
