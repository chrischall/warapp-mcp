// warapp_scout_player: an opponent's public stats and my head-to-head record
// with them, from war.app's Profile and CommonGames pages (GETs through the
// signed-in tab). Only allowlisted fields leave src/scout.ts — never location
// or any other personal detail.
import { McpToolError, type EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { commonGamesUrl, isProfile, parseCommonGames, parseProfile, profileUrl } from '../scout.js';
import { gameIdArg, readAnnotations, respond, untrustedDescription } from './common.js';
import { lookupMeta } from './hints.js';
import type { LiveContext } from './live-context.js';
import { metRead } from './profile-reads.js';
import { resolvePlayer } from './resolve.js';
import { captureOpponentRead, turnOfGame } from './decision-capture.js';
import { decisionLogOwner, decisionLogPath, readDecisionLog, type DecisionLog } from '../decision-log.js';
import type { Game } from '../normalize.js';

/**
 * The player's invite token (= GameFeed player id), looked up in a game or given raw, and the numeric
 * id the profile store keys it by (a raw token read as GameFeed ids are).
 */
async function tokenOf(
  ctx: LiveContext,
  gameId: string | number | undefined,
  player: string | number,
): Promise<{ token: string; id: number; game?: Game }> {
  const raw = String(player).trim();
  if (gameId === undefined) {
    if (/^\d{5,20}$/.test(raw)) return { token: raw, id: Number(raw) };
    throw new McpToolError(`Pass game_id to look up ${JSON.stringify(raw)} by name, or pass the player's id.`, {
      hint: 'warapp_get_game lists each player with their id; warapp_my_games lists game ids.',
    });
  }
  const game = await ctx.client.getGame(gameId, { map: false });
  const p = resolvePlayer(game.players, raw);
  return { token: p.feedId ?? String(p.id), id: p.id, game };
}

async function page(ctx: LiveContext, url: string, what: string): Promise<string> {
  try {
    return await ctx.fetchPage(url);
  } catch (e) {
    throw new McpToolError(`Could not read the player's ${what} page: ${e instanceof Error ? e.message : String(e)}`, {
      kind: 'unknown',
      hint: 'Make sure a signed-in war.app tab is open and paired (reload or focus it if it is frozen), then retry.',
      cause: e,
    });
  }
}

export function registerScoutTool(server: McpServer, ctx: LiveContext, opts: { env?: EnvSource } = {}): void {
  const env = opts.env ?? process.env;
  server.registerTool(
    'warapp_scout_player',
    {
      title: 'Scout a war.app player',
      description: untrustedDescription(
        'Scout a war.app (Warzone) player: name, level, multi-player games played and real-time share, when last ' +
          'seen, boot count and boot rate, ranked totals and per-format records ({format, wins, games, pct}), and your ' +
          'head-to-head — the games you share with them (id, name, started, teams, your state) with your wins, ' +
          'losses (games without teams only: in a team game they may have been your teammate, so those are counted ' +
          'as `teamGames`) and games in progress. Name the player with game_id + player (name or id), or pass just their ' +
          'player id. Reads war.app pages through your signed-in tab (ContextMint Bridge). Fields a new player ' +
          'lacks are null. When your earlier finished games with them are in the opponent-profile record (WARAPP_PLAYER_PROFILE), ' +
          '`met` gives how many you met them in and the read from those games (each habit with its value, n, confidence and ' +
          'basis, and the labels): a likelihood, never a certainty, and never to be quoted to them. Read-only.',
      ),
      _meta: lookupMeta(['scout player', 'opponent stats', 'warzone player', 'head to head', 'who am i playing']),
      annotations: readAnnotations('Scout a war.app player'),
      inputSchema: z.object({
        game_id: gameIdArg.optional(),
        player: z
          .union([z.string(), z.number()])
          .describe('The player: a name (or part of one) in game_id, or their player id (GameFeed id / invite token).'),
      }),
    },
    async ({ game_id, player }) => {
      const { token, id, game } = await tokenOf(ctx, game_id, player);
      const [profileHtml, commonHtml] = await Promise.all([
        page(ctx, profileUrl(token), 'profile'),
        page(ctx, commonGamesUrl(token), 'common games'),
      ]);
      const profile = parseProfile(profileHtml);
      if (!isProfile(profile)) {
        throw new McpToolError(`war.app's page for player ${token} is not a player profile.`, {
          kind: 'unknown',
          hint:
            'Either the war.app tab is signed out (sign in, or reload or focus the tab if it is frozen) or no ' +
            'player has this id — check it with warapp_get_game.',
        });
      }
      const headToHead = parseCommonGames(commonHtml);
      const { name, ...stats } = profile;
      // Part D (docs/PLAN-PROFILES.md section 11): the cross-game read, when the record has the player.
      const met = await metRead(ctx.dataDir, env, id).catch(() => undefined);
      // #437: with a game, what was read goes into its decision log (the log's own account; none: nothing kept).
      if (game && ctx.dataDir) {
        const owner = await decisionLogOwner(decisionLogPath(ctx.dataDir, game.id), game.id);
        if (owner !== undefined && owner !== id && game.players.some((p) => p.id === owner)) {
          await captureOpponentRead(ctx, game.id, owner, id, {
            turn: turnOfGame(game),
            level: stats.level,
            ranked: stats.ranked,
            bootRatePct: stats.bootRatePct,
          });
        }
      }
      return respond(undefined, ['compact'], () => ({
        player: { id: token, name },
        profile: stats,
        headToHead,
        ...(met ? { met } : {}),
      }));
    },
  );
}

/** Seats in a game whose opponents are read at first contact (the joining policy's largest). */
export const FIRST_CONTACT_MAX_SEATS = 4;

/**
 * Data audit 2026-12-01: at a planned turn, the Profile page of ONE opponent the game's decision log holds no level
 * for yet (level, ranked record and boot rate, kept on the log's `opponents` as warapp_scout_player with a game does),
 * in a game of at most {@link FIRST_CONTACT_MAX_SEATS} seats: one page read per opponent per game. Never throws.
 */
export async function scoutAtFirstContact(
  ctx: LiveContext,
  game: Pick<Game, 'id' | 'players' | 'numberOfTurns'>,
  me: number,
  opts: { log?: Promise<DecisionLog | undefined> } = {},
): Promise<boolean> {
  try {
    if (!ctx.dataDir) return false;
    const seated = game.players.filter((p) => p.state === 'Playing' || p.state === 'Won');
    if (seated.length > FIRST_CONTACT_MAX_SEATS) return false;
    // The log the caller read (warapp_plan_turn's, before its own write), else read now: a log that call started is read.
    const log = (await opts.log) ?? (await readDecisionLog(ctx.dataDir, game.id, me));
    if (!log) return false;
    const next = seated.find((p) => p.id !== me && !p.isAI && log.opponents?.[String(p.id)]?.level === undefined);
    if (!next) return false;
    const profile = parseProfile(await ctx.fetchPage(profileUrl(String(next.id))));
    if (!isProfile(profile)) return false;
    await captureOpponentRead(ctx, game.id, me, next.id, { turn: turnOfGame(game), level: profile.level, ranked: profile.ranked, bootRatePct: profile.bootRatePct });
    return true;
  } catch {
    return false;
  }
}
