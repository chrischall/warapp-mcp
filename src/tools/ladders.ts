// Ladders (#637): warapp_get_ladders, warapp_get_ladder and warapp_get_ladder_player (read-only), and
// warapp_join_ladder and warapp_leave_ladder (confirm-gated). Methods and layouts read from the 6.09 client bundle,
// UNVERIFIED live (docs/WEB-PROTOCOL.md, Ladders).
//
// Player data goes through src/ladders.ts' allowlist (ids, names, rank, rating, league, games at once, record), and
// every name through untrustedText. Joining commits the account to ladder games war.app creates on its own; the
// preview says what (the games at once, the seasonal ladder's pace and game count, the template id the games use).
// Leaving is not a loss: war.app's own help (in the client) says it keeps every ladder game already running, which
// still counts toward the rating, and only stops new ones — so the leave is not marked destructive.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  LADDER_KEYS,
  LADDERS,
  type LadderGameView,
  type LadderKey,
  type LadderSeasonInfo,
  type LadderSeasonPage,
  type LadderStanding,
  readJoinLadderResult,
  readLadderGames,
  readLadderPlayer,
  readLadderPlayers,
  readLadderSeason,
  readLadderSeasons,
  readLadderStats,
} from '../ladders.js';
import { inGameId } from '../live.js';
import { templateView } from '../templates.js';
import type { Reader, Writer } from '../protocol/codec.js';
import {
  LADDER_PAGE,
  Method,
  writeGetLadderGamesParams,
  writeGetLadderPlayerParams,
  writeGetLadderPlayersParams,
  writeGetLadderSeasonParams,
  writeJoinLadderParams,
  writeLeaveLadderParams,
} from '../protocol/methods.js';
import { WarappServerError } from '../protocol/rpc.js';
import { readAnnotations, respond, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { failureText, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { readTemplate } from './templates.js';
import { defineGatedWrite, refuse, requireMe, sendAndVerify, worded } from './write-kit.js';

/** Every answer says so: nothing here has been checked against a real reply. */
export const LADDERS_UNVERIFIED =
  "Read from war.app's client code, UNVERIFIED live: the ladder methods and their replies have not been checked against war.app yet.";

/** The ladder refusals, worded from the codes' names in the client (UNVERIFIED live). */
const LADDER_ERRORS: Readonly<Record<number, string>> = {
  280: 'war.app does not know that ladder (LadderKeyNotFound).',
  281: 'That player is not on this ladder season (LadderPlayerKeyNotFound).',
  286: 'The account is not on that ladder (CannotSetSimultaneousGamesIfNotInLadder).',
  289: 'war.app will not let this account join ladders yet (CannotJoinLadderIfNotSignedUp): it must be a fully signed-up account.',
  295: 'This ladder is locked for the account (JoiningThisLadderLocked): it has not unlocked it yet (war.app\'s help gives the level each ladder needs).',
  306: 'That needs a team ladder (RequiresTeamLadder).',
  340: 'That ladder season does not exist (LadderSeasonKeyNotFound).',
  570: 'A teammate is on vacation, so the team cannot join the ladder yet (CannotJoinLadderWhileTeammateOnVacation).',
};

/** CannotLeaveLadderNotIn: the client treats it as already left. */
const NOT_IN_LADDER = 287;

const ladderArg = z.enum(LADDER_KEYS).describe('The ladder: `1v1`, `2v2`, `3v3` or `seasonal`.');
const seasonArg = z
  .number()
  .int()
  .min(0)
  .describe('A ladder season id (the seasonal ladder has one per season, from warapp_get_ladders; the others one each: 1v1 0, 2v2 1, 3v3 4).');

const shownName = (name: string | null) => (name === null ? null : untrustedText(name));
const standingView = (p: LadderStanding) => ({ ...p, name: shownName(p.name) });
const gameView = (g: LadderGameView) => ({ ...g, players: g.players.map((p) => ({ ...p, name: shownName(p.name) })) });
const seasonView = (s: LadderSeasonInfo) => ({
  ...s,
  template: shownName(s.template),
  ...(s.winners ? { winners: s.winners.map((w) => ({ ...w, name: shownName(w.name) })) } : {}),
});
const ladderInfo = (key: LadderKey) => {
  const { id, name, seasonId, teamSize, gamesAtOnce, minLevel } = LADDERS[key];
  return { ladder: key, id, name, seasonId, teamSize, gamesAtOnce, minLevel };
};

/** One ladder read, a refusal worded where the client names its code. */
async function ladderCall<T>(
  ctx: LiveContext,
  name: keyof typeof Method,
  write: ((w: Writer) => void) | undefined,
  read: (body: Reader) => T | Promise<T>,
): Promise<T> {
  try {
    const env = await ctx.rpc.call(name, Method[name], write);
    return await read(env.body);
  } catch (e) {
    if (e instanceof WarappServerError && LADDER_ERRORS[e.code]) throw new WarappServerError(e.code, `${LADDER_ERRORS[e.code]} (war.app error ${e.code})`);
    throw e;
  }
}

const readSeasons = async (ctx: LiveContext) => {
  const bundle = await ctx.bundle();
  return ladderCall(ctx, 'GetLadderSeasons', undefined, (body) => readLadderSeasons(bundle, body));
};

const readSeasonPage = async (ctx: LiveContext, seasonId: number): Promise<LadderSeasonPage> => {
  const bundle = await ctx.bundle();
  return ladderCall(ctx, 'GetLadderSeason', (w) => writeGetLadderSeasonParams(w, { seasonId }), (body) => readLadderSeason(bundle, body));
};

/** The seasonal ladder's season now: the one in progress, else the first war.app lists. */
function currentSeasonal(seasons: LadderSeasonInfo[]): LadderSeasonInfo | undefined {
  return seasons.find((s) => s.state === 'in-progress') ?? seasons[0];
}

/** The season a call names: `season_id`, else the ladder's own (the seasonal ladder's current). */
async function resolveSeason(ctx: LiveContext, ladder: LadderKey | undefined, seasonId: number | undefined): Promise<number> {
  if (seasonId !== undefined) return seasonId;
  if (ladder === undefined) refuse('Name a ladder (`ladder`) or a season (`season_id`), so nothing was read.', 'warapp_get_ladders lists them.');
  const own = LADDERS[ladder].seasonId;
  if (own !== null) return own;
  const current = currentSeasonal(await readSeasons(ctx));
  if (!current) refuse('war.app listed no season of the seasonal ladder, so there is none to read.', 'Check warapp_get_ladders.');
  return current.seasonId;
}

/** The signed-in account's in-game id (its GameFeed id without the check digits). */
const myInGameId = async (ctx: LiveContext): Promise<number> => inGameId({ id: await requireMe(ctx, { consequence: 'nothing was read' }) });

export function registerLadderTools(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_get_ladders',
    {
      title: 'List the war.app ladders and my standings',
      description: untrustedDescription(
        'The war.app (Warzone) ladders — 1v1, 2v2, 3v3 and seasonal — and your standing on each you have played ' +
          "(war.app's GetLadderStats: rank, rating, best rank and rating, league, games held at once, `participating`), plus the " +
          "seasonal ladder's seasons (war.app's GetLadderSeasons: id, number, state, template, start and end, games per season, " +
          'winners by id and name). Each ladder lists its season id, team size, games-at-once range and the level war.app\'s help ' +
          `gives for joining it. Ids and names only; nothing else about a player is read out. Read-only. ${LADDERS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['war.app ladders', 'my ladder rank', 'ladder rating', 'seasonal ladder']),
      annotations: readAnnotations('List war.app ladders and my standings'),
      inputSchema: z.object({}),
    },
    async () => {
      const bundle = await ctx.bundle();
      const mine = await ladderCall(ctx, 'GetLadderStats', undefined, (body) => readLadderStats(bundle, body));
      let seasons: LadderSeasonInfo[] | null = null;
      let seasonsNote: string | undefined;
      try {
        seasons = await readSeasons(ctx);
      } catch (e) {
        seasonsNote = `The seasonal ladder's seasons could not be read (${failureText(e)}).`;
      }
      const current = seasons ? currentSeasonal(seasons) : undefined;
      return respond(undefined, ['compact'], () => ({
        ladders: LADDER_KEYS.map((k) => ({ ...ladderInfo(k), ...(k === 'seasonal' ? { seasonId: current?.seasonId ?? null } : {}) })),
        myStandings: mine.map((s) => ({ ...s, standing: s.standing ? standingView(s.standing) : null })),
        seasonal: seasons ? { current: current?.seasonId ?? null, seasons: seasons.map(seasonView) } : null,
        ...(seasonsNote ? { seasonsNote } : {}),
        unverified: LADDERS_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_ladder',
    {
      title: 'Read a war.app ladder season',
      description: untrustedDescription(
        'One war.app (Warzone) ladder season. `view: "overview"` (default; war.app\'s GetLadderSeason): the season (state, ' +
          'template, dates), how many players take part, the top players, the players ranked around you, your own standing ' +
          '(`me`, null when you are not on it) and its recent games. `view: "players"` (GetLadderPlayers): the standings, ' +
          `${LADDER_PAGE} a page from \`start\`. \`view: "games"\` (GetLadderGames): the games, ${LADDER_PAGE} a page from \`start\`, ` +
          "only `player_id`'s when given. Name the season by `ladder` (the seasonal ladder: its current season) or `season_id`. " +
          'Players are in-game ids (a GameFeed id without its check digits) and delimited names, with rank, rating, league and ' +
          `games at once; each game lists its players by team and the winners once finished. Read-only. ${LADDERS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['ladder standings', 'ladder leaderboard', 'ladder games']),
      annotations: readAnnotations('Read a war.app ladder season'),
      inputSchema: z.object({
        ladder: ladderArg.optional(),
        season_id: seasonArg.optional(),
        view: z.enum(['overview', 'players', 'games']).optional().describe('What to read (default `overview`).'),
        start: z.number().int().min(0).optional().describe(`Where a players or games page starts (default 0; pages of ${LADDER_PAGE}).`),
        player_id: z.number().int().positive().optional().describe('The games view only: just this player\'s games (in-game id).'),
      }),
    },
    async ({ ladder, season_id, view, start, player_id }) => {
      const seasonId = await resolveSeason(ctx, ladder, season_id);
      const bundle = await ctx.bundle();
      const at = start ?? 0;
      if ((view ?? 'overview') === 'overview') {
        const page = await readSeasonPage(ctx, seasonId);
        return respond(undefined, ['compact'], () => ({
          seasonId,
          season: seasonView(page.season),
          playerCount: page.playerCount,
          me: page.me ? standingView(page.me) : null,
          top: page.top.map(standingView),
          aroundMe: page.aroundMe.map(standingView),
          recentGames: page.games.map(gameView),
          unverified: LADDERS_UNVERIFIED,
        }));
      }
      if (view === 'players') {
        const p = await ladderCall(ctx, 'GetLadderPlayers', (w) => writeGetLadderPlayersParams(w, { seasonId, start: at }), (body) =>
          readLadderPlayers(bundle, body),
        );
        return respond(undefined, ['compact'], () => ({
          seasonId,
          start: at,
          total: p.total,
          players: p.players.map(standingView),
          ...(p.total !== null && at + LADDER_PAGE < p.total ? { next: at + LADDER_PAGE } : {}),
          unverified: LADDERS_UNVERIFIED,
        }));
      }
      const g = await ladderCall(
        ctx,
        'GetLadderGames',
        (w) => writeGetLadderGamesParams(w, { seasonId, start: at, ...(player_id !== undefined ? { playerId: player_id } : {}) }),
        (body) => readLadderGames(bundle, body),
      );
      return respond(undefined, ['compact'], () => ({
        seasonId,
        start: at,
        ...(player_id !== undefined ? { playerId: player_id } : {}),
        total: g.total,
        games: g.games.map(gameView),
        ...(g.total !== null && at + LADDER_PAGE < g.total ? { next: at + LADDER_PAGE } : {}),
        unverified: LADDERS_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_ladder_player',
    {
      title: "Read a player's war.app ladder record",
      description: untrustedDescription(
        "One player's page on a war.app (Warzone) ladder season (war.app's GetLadderPlayer): their standing (rank, rating, best " +
          'rank and rating, league, games at once, TrueSkill), teammates on a team ladder, notable wins, the newest rating ' +
          'points, their recent ladder games and the `record` (wins, losses, in progress) over the games listed. `player_id` is ' +
          'the in-game id (a GameFeed id without its check digits; default you). Name the season by `ladder` or `season_id`. ' +
          `Ids, names and ladder figures only. Read-only. ${LADDERS_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['ladder player', 'ladder record', 'ladder rating history']),
      annotations: readAnnotations("Read a player's war.app ladder record"),
      inputSchema: z.object({
        ladder: ladderArg.optional(),
        season_id: seasonArg.optional(),
        player_id: z.number().int().positive().optional().describe('The player (in-game id); default the signed-in account.'),
      }),
    },
    async ({ ladder, season_id, player_id }) => {
      const seasonId = await resolveSeason(ctx, ladder, season_id);
      const playerId = player_id ?? (await myInGameId(ctx));
      const bundle = await ctx.bundle();
      const p = await ladderCall(ctx, 'GetLadderPlayer', (w) => writeGetLadderPlayerParams(w, { seasonId, playerId }), (body) =>
        readLadderPlayer(bundle, body, playerId),
      );
      return respond(undefined, ['compact'], () => ({
        seasonId,
        season: seasonView(p.season),
        player: standingView(p.player),
        teammates: p.teammates.map(standingView),
        record: p.record,
        notableWins: p.notableWins.map((n) => ({ ...n, opponent: n.opponent ? standingView(n.opponent) : null })),
        ratingHistory: p.ratingHistory,
        recentGames: p.games.map(gameView),
        unverified: LADDERS_UNVERIFIED,
      }));
    },
  );

  registerJoinLadder(server, ctx);
  registerLeaveLadder(server, ctx);
}

interface LadderWriteState {
  ladder: LadderKey;
  seasonId: number;
  me: number;
  gamesAtOnce?: number;
}

/**
 * The mod ids the season's template uses ([] none), null when the template does not read. Since client 6.10 a seasonal
 * ladder season can use a template with mods, and a ladder game cannot be declined: so the preview says it.
 */
async function templateMods(ctx: LiveContext, templateId: number | null): Promise<number[] | null> {
  if (templateId === null) return null;
  try {
    return templateView(await readTemplate(ctx, templateId)).settings.modIds ?? null;
  } catch {
    return null;
  }
}

/** What joining commits the account to, from the ladder and its season (in our words). */
function joinCommitments(ladder: LadderKey, gamesAtOnce: number, page: LadderSeasonPage, mods: number[] | null): string[] {
  const out: string[] = [];
  if (ladder === 'seasonal') {
    const n = page.season.gamesInSeason;
    out.push(
      `war.app creates your seasonal ladder games itself: one game every 3 days until you have played ${n ?? 'the season\'s'} game${n === 1 ? '' : 's'}, the most the season gives.`,
    );
  } else {
    out.push(
      `war.app creates your ladder games itself and keeps ${gamesAtOnce} running at once, starting a new one as each finishes; the first usually comes within a few hours.`,
    );
  }
  out.push('Ladder games are created for you: war.app does not let you decline one, and every one counts toward your ladder rating.');
  const template = page.season.templateId;
  out.push(
    `The games use the season's template${template !== null ? ` (template ${template})` : ''}: its boot time and settings apply, so check them before joining${template !== null ? ' (warapp_get_template)' : ''}.`,
  );
  out.push(
    mods === null
      ? "The template's mods could not be read: the games may use mods."
      : mods.length
        ? `The template uses mods (mod ids ${mods.join(', ')}): every game of the season is a mod game.`
        : 'The template uses no mods.',
  );
  if (LADDERS[ladder].teamSize > 1) out.push('You join by yourself (team proposals are not supported here).');
  out.push('Joining ends a vacation if you are on one: you become bootable an hour later.');
  return out;
}

function registerJoinLadder(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Join a war.app ladder',
      _meta: mintMeta('change', ['join ladder', 'enter ladder']),
    },
    {
      name: 'warapp_join_ladder',
      description:
        "Join a war.app (Warzone) ladder (war.app's JoinLadder): war.app then creates ladder games for you on its own, which you " +
        'cannot decline and which count toward your rating. `ladder`: `1v1`, `2v2`, `3v3` (you join by yourself) or `seasonal`. ' +
        '`games_at_once`: how many ladder games to hold at once — 1v1 3 to 5, 2v2 and 3v3 2 to 5, default the lowest; the ' +
        'seasonal ladder sends one game every 3 days up to its season\'s game count and takes none. The preview says what joining ' +
        'commits you to (games at once, the seasonal pace and game count, the template the games use and the mods it has; its boot time is the ' +
        "template's). Refuses a ladder you are already on. war.app refuses a ladder the account has not unlocked. Always as the " +
        'signed-in war.app account; read back from the season page (`joined` → `confirmed`, else `unconfirmed`); no answer is ' +
        `\`unknown\` — never resend blindly. Read from war.app's client code, UNVERIFIED live. ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({ title: 'Join a war.app ladder', readOnly: false, destructive: true, idempotent: false, openWorld: true }),
      inputSchema: z.object({
        ladder: ladderArg,
        games_at_once: z.number().int().positive().optional().describe('Ladder games to hold at once (not the seasonal ladder). Default the lowest allowed.'),
      }),
      async plan({ ladder, games_at_once }) {
        const info = LADDERS[ladder];
        let gamesAtOnce: number;
        if (info.gamesAtOnce === null) {
          if (games_at_once !== undefined && games_at_once !== 1) {
            refuse('The seasonal ladder takes no games-at-once choice (war.app sends one game every 3 days), so nothing was sent.', 'Leave out `games_at_once`.');
          }
          gamesAtOnce = 1;
        } else {
          gamesAtOnce = games_at_once ?? info.gamesAtOnce.min;
          if (gamesAtOnce < info.gamesAtOnce.min || gamesAtOnce > info.gamesAtOnce.max) {
            refuse(
              `The ${ladder} ladder takes ${info.gamesAtOnce.min} to ${info.gamesAtOnce.max} games at once, not ${gamesAtOnce}, so nothing was sent.`,
              `Pass \`games_at_once\` from ${info.gamesAtOnce.min} to ${info.gamesAtOnce.max}.`,
            );
          }
        }
        const me = await requireMe(ctx);
        const seasonId = await resolveSeason(ctx, ladder, undefined);
        const page = await readSeasonPage(ctx, seasonId);
        if (page.me?.participating) {
          refuse(
            `You are already on the ${ladder} ladder (${page.me.gamesAtOnce} game${page.me.gamesAtOnce === 1 ? '' : 's'} at once), so nothing was sent.`,
            'warapp_get_ladder shows your standing; leave with warapp_leave_ladder first to join again.',
          );
        }
        const mods = await templateMods(ctx, page.season.templateId);
        return {
          gate: {
            action: 'warapp.join_ladder',
            summary: `Join the war.app ${ladder} ladder (season ${seasonId}) with ${gamesAtOnce} game${gamesAtOnce === 1 ? '' : 's'} at once`,
            account: writeAccount(me),
            target: `ladder:${info.id}`,
            payload: { method: 'JoinLadder', ladder: info.id, gamesAtOnce },
            willSend: { ladder, ladderId: info.id, gamesAtOnce },
            preview: {
              warning: `This joins the ${ladder} ladder: war.app starts creating games for you that you cannot decline.`,
              account: shownAccount(undefined, me),
              ladder: ladderInfo(ladder),
              season: { id: seasonId, number: page.season.number, state: page.season.state, templateId: page.season.templateId, template: shownName(page.template), templateMods: mods, gamesInSeason: page.season.gamesInSeason },
              gamesAtOnce,
              commitsTo: joinCommitments(ladder, gamesAtOnce, page, mods),
              playerCount: page.playerCount,
              untrusted: UNTRUSTED_PREVIEW_NOTE,
              unverified: LADDERS_UNVERIFIED,
            },
          },
          state: { ladder, seasonId, me, gamesAtOnce } satisfies LadderWriteState,
        };
      },
      async execute({ ladder, seasonId, me, gamesAtOnce }: LadderWriteState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const info = LADDERS[ladder];
        const base = { ladder, seasonId, gamesAtOnce };
        let vacationEnded: boolean | null = null;
        return sendAndVerify({
          send: async () => {
            const env = await ctx.rpc.call('JoinLadder', Method.JoinLadder, (w) => writeJoinLadderParams(w, { ladder: info.id, gamesAtOnce: gamesAtOnce ?? 1 }));
            vacationEnded = readJoinLadderResult(env.body);
          },
          refused: worded(LADDER_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the join (${failure}), so you may be on the ladder already. Check with warapp_get_ladder before trying again.`,
          }),
          readBack: async () => (await readSeasonPage(ctx, seasonId)).me,
          unreadable: (failure) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: `The join was sent, but the ladder could not be read back (${failure}).` }),
          classify: (after) =>
            after?.participating
              ? {
                  status: 'joined' as const,
                  outcome: 'confirmed' as const,
                  ...base,
                  readBack: { gamesAtOnce: after.gamesAtOnce, rank: after.rank, rating: after.rating },
                  ...(vacationEnded ? { vacationEnded: true, vacationNote: 'Joining ended your vacation: you become bootable in an hour, so take your turns.' } : {}),
                }
              : {
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  ...base,
                  warning: 'war.app accepted the join, but the season page does not show you on the ladder yet. Check with warapp_get_ladder before trying again.',
                },
        });
      },
    },
  );
}

/** What leaving does (war.app's own help, in the client; in our words). */
const LEAVE_EFFECTS = [
  'Leaving is not counted as a loss: every ladder game you are already in keeps going, and you still play it out.',
  'Those games still count toward your ladder rating; war.app only stops creating new ones.',
  "Weekly rank rewards go only to players on the ladder the whole week before they are given out: leaving (and rejoining) costs you that week's.",
];

function registerLeaveLadder(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Leave a war.app ladder',
      _meta: mintMeta('change', ['leave ladder', 'quit ladder']),
    },
    {
      name: 'warapp_leave_ladder',
      description:
        "Leave a war.app (Warzone) ladder (war.app's LeaveLadder): war.app stops creating ladder games for you. It is not a loss — " +
        'war.app keeps every ladder game you are in, you play them out and they still count toward your rating — but leaving costs ' +
        "that week's rank reward. `ladder`: `1v1`, `2v2`, `3v3` or `seasonal`. Refuses a ladder you are not on. Always as the " +
        'signed-in war.app account; read back from the season page (`left` → `confirmed`, else `unconfirmed`); war.app saying you ' +
        'are not on it is read back too; no answer is `unknown` — never resend blindly. Read from war.app\'s client code, UNVERIFIED ' +
        `live. ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({ title: 'Leave a war.app ladder', readOnly: false, destructive: false, idempotent: true, openWorld: true }),
      inputSchema: z.object({ ladder: ladderArg }),
      async plan({ ladder }) {
        const info = LADDERS[ladder];
        const me = await requireMe(ctx);
        const seasonId = await resolveSeason(ctx, ladder, undefined);
        const page = await readSeasonPage(ctx, seasonId);
        if (!page.me?.participating) {
          refuse(`You are not on the ${ladder} ladder, so there is nothing to leave and nothing was sent.`, 'warapp_get_ladders shows your standings.');
        }
        return {
          gate: {
            action: 'warapp.leave_ladder',
            summary: `Leave the war.app ${ladder} ladder (season ${seasonId})`,
            account: writeAccount(me),
            target: `ladder:${info.id}`,
            payload: { method: 'LeaveLadder', ladder: info.id },
            willSend: { ladder, ladderId: info.id },
            preview: {
              warning: `This leaves the ${ladder} ladder: war.app stops creating new ladder games for you.`,
              account: shownAccount(undefined, me),
              ladder: ladderInfo(ladder),
              standing: { rank: page.me.rank, rating: page.me.rating, gamesAtOnce: page.me.gamesAtOnce },
              effects: LEAVE_EFFECTS,
              countsAsLoss: false,
              unverified: LADDERS_UNVERIFIED,
            },
          },
          state: { ladder, seasonId, me } satisfies LadderWriteState,
        };
      },
      async execute({ ladder, seasonId, me }: LadderWriteState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const info = LADDERS[ladder];
        const base = { ladder, seasonId };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('LeaveLadder', Method.LeaveLadder, (w) => writeLeaveLadderParams(w, { ladder: info.id }));
          },
          // CannotLeaveLadderNotIn: the client treats it as already left; read back like an accepted leave.
          refused: (e) => (e.code === NOT_IN_LADDER ? 'ignore' : worded(LADDER_ERRORS)(e)),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the leave (${failure}), so you may already be off the ladder. Check with warapp_get_ladder before trying again.`,
          }),
          readBack: async () => (await readSeasonPage(ctx, seasonId)).me,
          unreadable: (failure) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: `The leave was sent, but the ladder could not be read back (${failure}).` }),
          classify: (after, ignored) =>
            !after?.participating
              ? {
                  status: 'left' as const,
                  outcome: 'confirmed' as const,
                  ...base,
                  ...(ignored ? { alreadyOff: true, alreadyOffNote: 'war.app said you were not on the ladder (error 287): nothing changed.' } : {}),
                  detail: 'Off the ladder: no new ladder games; the ones you are in keep going and still count.',
                }
              : {
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  ...base,
                  warning: 'war.app accepted the leave, but the season page still shows you on the ladder. Check with warapp_get_ladder before trying again.',
                },
        });
      },
    },
  );
}
