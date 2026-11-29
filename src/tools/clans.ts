// The clan reads (#639): warapp_list_clans (GetClans 208 / GetOpenClans 226), warapp_get_clan (GetClan 211),
// warapp_get_clan_wars (GetClanWars 324 / GetClanWar 313) and warapp_get_clan_war_games (GetClanWarGames 316).
// Read-only; read from the 6.09 client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, "Clans").
//
// The parsers (src/clans.ts) project an allowlist: a member is an id, a name, a level, a clan title and a manager
// flag, never a last-seen time or anything else the record carries. Names, titles, taglines, bios and links are the
// clans' and players' own words, cleaned through untrustedText / untrustedBody.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { type ClanDetail, type ClanSummary, readClan, readClans, readClanWar, readClanWarGames, readClanWars, readOpenClans } from '../clans.js';
import { inGameOf } from '../live.js';
import { Method, writeClanIdParams, writeGetClanWarGamesParams, writeGetClanWarParams } from '../protocol/methods.js';
import { readAnnotations, respond, untrustedBody, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import type { LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';

/** Every answer says so: nothing here has been checked against a real reply. */
export const CLANS_UNVERIFIED =
  "Read from war.app's client code, UNVERIFIED live: the clan and clan-war requests and replies have not been checked " +
  'against war.app yet.';

const DEFAULT_CLANS = 50;
const MAX_CLANS = 200;
const DEFAULT_WAR_GAMES = 25;
const MAX_WAR_GAMES = 100;

const clanIdArg = z.number().int().positive().describe('The clan id (the number after ID= in war.app/Clans/?ID=<n>).');
const name = (v: string | null) => (v === null ? null : untrustedText(v));
const text = (v: string | null) => (v === null || v === '' ? null : untrustedBody(v));

const shownClan = (c: ClanSummary) => ({
  clanId: c.clanId,
  name: name(c.name),
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  open: c.openUntil !== null,
  openUntil: c.openUntil,
});

/** Read one clan's page (GetClan); `null` when war.app sent none. */
export async function fetchClan(ctx: LiveContext, clanId: number): Promise<ClanDetail | null> {
  const env = await ctx.rpc.call('GetClan', Method.GetClan, (w) => writeClanIdParams(w, clanId));
  return readClan(await ctx.bundle(), env.body);
}

/** Where the signed-in account (GameFeed id `me`) stands in a clan: a member, a manager, invited. */
export function myClanStanding(clan: ClanDetail, me: number): { inGameId: number | null; member: boolean; manager: boolean; invited: boolean } {
  const inGameId = inGameOf({ id: me }) ?? null;
  if (inGameId === null) return { inGameId, member: false, manager: false, invited: false };
  return {
    inGameId,
    member: clan.members.some((m) => m.playerId === inGameId),
    manager: clan.managers.includes(inGameId),
    invited: clan.invited.includes(inGameId),
  };
}

export function registerClanTools(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_list_clans',
    {
      title: 'List war.app clans',
      description: untrustedDescription(
        "war.app (Warzone) clans: every clan (war.app's GetClans), or with `open: true` only the clans open for anyone " +
          'to join (GetOpenClans, with each one\'s member count; war.app caps a clan at 50). Each is `clanId`, `name` ' +
          '(delimited), `createdBy` (a player id), `createdAt`, `open` and `openUntil`. `query` keeps the clans whose ' +
          'name contains it (any case); `offset`/`limit` page the list (default 50, at most 200), `total` counts the ' +
          `matches. ${BRIDGE_NOTE} Read-only. ${CLANS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['war.app clans', 'list clans', 'open clans', 'find a clan']),
      annotations: readAnnotations('List war.app clans'),
      inputSchema: z.object({
        open: z.boolean().optional().describe('true for only the clans open to join (default false: every clan).'),
        query: z.string().max(100).optional().describe('Keep the clans whose name contains this text (any case).'),
        offset: z.number().int().min(0).optional().describe('Skip this many matches (default 0).'),
        limit: z.number().int().min(1).max(MAX_CLANS).optional().describe(`How many to return (default ${DEFAULT_CLANS}).`),
      }),
    },
    async ({ open, query, offset, limit }) => {
      const bundle = await ctx.bundle();
      const all = open
        ? readOpenClans(bundle, (await ctx.rpc.call('GetOpenClans', Method.GetOpenClans)).body)
        : readClans(bundle, (await ctx.rpc.call('GetClans', Method.GetClans)).body);
      const q = query?.trim().toLowerCase();
      const matched = q ? all.filter((c) => (c.name ?? '').toLowerCase().includes(q)) : all;
      const from = offset ?? 0;
      const page = matched.slice(from, from + (limit ?? DEFAULT_CLANS));
      return respond(undefined, ['compact'], () => ({
        source: open ? 'open' : 'all',
        total: matched.length,
        offset: from,
        clans: page.map((c) => ({ ...shownClan(c), ...('members' in c ? { members: c.members } : {}) })),
        ...(from + page.length < matched.length ? { next: from + page.length } : {}),
        unverified: CLANS_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_clan',
    {
      title: "Read a war.app clan's page",
      description: untrustedDescription(
        "One war.app (Warzone) clan's page (war.app's GetClan): its name, creator, creation time, whether it is open to " +
          'join, its tagline, bio and link (the clan\'s own words, delimited), its members — each `playerId` (the in-game ' +
          'id), `name`, `level`, `title` (the clan\'s title for them) and `manager`, nothing else about them — its final ' +
          'rank per clan-war season, and `me` (whether the signed-in account is a member, a manager or invited: answer an ' +
          `invite with warapp_answer_clan_invite). ${BRIDGE_NOTE} Read-only. ${CLANS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['war.app clan', 'clan members', 'my clan', 'clan invite']),
      annotations: readAnnotations("Read a war.app clan's page"),
      inputSchema: z.object({ clan_id: clanIdArg }),
    },
    async ({ clan_id }) => {
      const clan = await fetchClan(ctx, clan_id);
      if (clan === null) {
        return respond(undefined, ['compact'], () => ({ clanId: clan_id, found: false, unverified: CLANS_UNVERIFIED }));
      }
      const me = await ctx.myInviteToken({ fresh: false }).catch(() => undefined);
      const standing = me === undefined ? null : myClanStanding(clan, me);
      return respond(undefined, ['compact'], () => ({
        found: true,
        ...shownClan(clan),
        tagline: text(clan.tagline),
        bio: text(clan.bio),
        link: text(clan.link),
        memberCount: clan.members.length,
        members: clan.members.map((m) => ({ playerId: m.playerId, name: name(m.name), level: m.level, title: m.title === null ? null : untrustedText(m.title), manager: m.manager })),
        warRanks: clan.warRanks,
        me: standing && { member: standing.member, manager: standing.manager, invited: standing.invited },
        ...(standing ? {} : { meNote: 'The signed-in war.app account could not be read, so `me` is unknown.' }),
        unverified: CLANS_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_clan_wars',
    {
      title: 'Read war.app clan wars',
      description: untrustedDescription(
        "war.app (Warzone) clan wars. With no `war_id` and no `current`: every season (war.app's GetClanWars), newest " +
          'first, each `warId`, `inProgress` and the `winner` (clan id and name). With `war_id`, or `current: true` for ' +
          "the season running now: that war (GetClanWar) — `finished`, `ended` and the `standings` (rank, clan id and " +
          'name, points, and the points, wins and participants of the day so far, final rank once it has ended), at most `limit` (default 50). ' +
          `Its games are warapp_get_clan_war_games. ${BRIDGE_NOTE} Read-only. ${CLANS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['clan war', 'clan war standings', 'clan war seasons']),
      annotations: readAnnotations('Read war.app clan wars'),
      inputSchema: z.object({
        war_id: z.number().int().positive().optional().describe('The war (season) id; omit for the list of seasons.'),
        current: z.boolean().optional().describe('true for the war running now (ignored with `war_id`).'),
        limit: z.number().int().min(1).max(MAX_CLANS).optional().describe(`How many standings to return (default ${DEFAULT_CLANS}).`),
      }),
    },
    async ({ war_id, current, limit }) => {
      const bundle = await ctx.bundle();
      if (war_id === undefined && !current) {
        const seasons = readClanWars(bundle, (await ctx.rpc.call('GetClanWars', Method.GetClanWars)).body);
        return respond(undefined, ['compact'], () => ({
          seasons: seasons.map((s) => ({ ...s, winner: s.winner && { clanId: s.winner.clanId, name: name(s.winner.name) } })),
          count: seasons.length,
          unverified: CLANS_UNVERIFIED,
        }));
      }
      const env = await ctx.rpc.call('GetClanWar', Method.GetClanWar, (w) => writeGetClanWarParams(w, war_id));
      const war = readClanWar(bundle, env.body);
      if (war === null) {
        return respond(undefined, ['compact'], () => ({ warId: war_id ?? null, found: false, unverified: CLANS_UNVERIFIED }));
      }
      const shown = war.standings.slice(0, limit ?? DEFAULT_CLANS);
      return respond(undefined, ['compact'], () => ({
        found: true,
        warId: war.warId,
        finished: war.finished,
        ended: war.ended,
        clans: war.standings.length,
        standings: shown.map((s, i) => ({ rank: i + 1, ...s, name: name(s.name) })),
        unverified: CLANS_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_clan_war_games',
    {
      title: "Read a war.app clan war's games",
      description: untrustedDescription(
        "The games of a war.app (Warzone) clan war (war.app's GetClanWarGames), every clan's or one clan's (`clan_id`), " +
          'paged (`offset`, `limit`: default 25, at most 100; `total` counts them all). Each game: `gameId` (the war.app ' +
          'game, `null` for a free win), `day`, `template` (id and name), `sides` (per clan, its players by id and name) ' +
          `and \`winnerClanId\`. ${BRIDGE_NOTE} Read-only. ${CLANS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['clan war games', 'clan war results']),
      annotations: readAnnotations("Read a war.app clan war's games"),
      inputSchema: z.object({
        war_id: z.number().int().positive().describe('The war (season) id, from warapp_get_clan_wars.'),
        clan_id: clanIdArg.optional().describe("Only this clan's games (default: every clan's)."),
        offset: z.number().int().min(0).optional().describe('The first game to return, 0-based (default 0).'),
        limit: z.number().int().min(1).max(MAX_WAR_GAMES).optional().describe(`How many games (default ${DEFAULT_WAR_GAMES}).`),
      }),
    },
    async ({ war_id, clan_id, offset, limit }) => {
      const from = offset ?? 0;
      const count = limit ?? DEFAULT_WAR_GAMES;
      const env = await ctx.rpc.call('GetClanWarGames', Method.GetClanWarGames, (w) =>
        writeGetClanWarGamesParams(w, { warId: war_id, clanId: clan_id, offset: from, count }),
      );
      const page = readClanWarGames(await ctx.bundle(), env.body);
      return respond(undefined, ['compact'], () => ({
        warId: war_id,
        clanId: clan_id ?? null,
        total: page.total,
        offset: from,
        games: page.games.map((g) => ({
          ...g,
          template: { id: g.template.id, name: name(g.template.name) },
          sides: g.sides.map((s) => ({ clanId: s.clanId, players: s.players.map((p) => ({ playerId: p.playerId, name: name(p.name) })) })),
        })),
        ...(page.total !== null && from + page.games.length < page.total && page.games.length > 0 ? { next: from + page.games.length } : {}),
        unverified: CLANS_UNVERIFIED,
      }));
    },
  );
}
