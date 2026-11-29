// Quickmatch (#638): read my quickmatch settings, the templates and their votes, and the leaderboards; change which
// templates I play and how many multi-day games war.app may start for me, and vote for templates — the last two
// confirm-gated. Read from the 6.09 client bundle, UNVERIFIED live (docs/WEB-PROTOCOL.md, "Quickmatch").
//
// The real-time queue (QuickmatchRTRequest 275, StillWaiting 278, Cancel 279) is left out: the owner plays
// multi-day only. CheckQuickmatchMD (270) has no writer in the client, so it is never sent.
//
// Multi-day quickmatch is a standing commitment: with a game count above 0, war.app starts multi-day games for me
// on its own, on the templates I marked, with no further confirmation. The settings write's preview says how many
// games that is and where it is turned off.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  Method,
  QUICKMATCH_LEADERBOARD_PAGE,
  QUICKMATCH_TEMPLATE_SETTINGS,
  type QuickmatchTemplateSetting,
  writeGetQuickmatchLeaderboardsParams,
  writeGetQuickmatchTemplatesParams,
  writeGetQuickmatchTemplateVotesParams,
  writeGetTemplateLengthsParams,
  writeSetQuickmatchSettingsParams,
  writeSetQuickmatchTemplateVotesParams,
} from '../protocol/methods.js';
import {
  QUICKMATCH_SPEEDS,
  type QuickmatchSettings,
  type QuickmatchSettingsRead,
  type QuickmatchTemplatesRead,
  readLeaderboard,
  readQuickmatchSettings,
  readQuickmatchTemplates,
  readTemplateLengths,
  readTemplateVoters,
  settingName,
  settingPlays,
} from '../quickmatch.js';
import { inGameId } from '../live.js';
import { readAnnotations, respond, shownAccount, UNTRUSTED_PREVIEW_NOTE, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { failureText, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';
import { defineGatedWrite, refuse, requireMe, sendAndVerify, worded } from './write-kit.js';

/** Every answer says so: nothing here has been checked against a real reply. */
export const QUICKMATCH_UNVERIFIED =
  "Read from war.app's client code, UNVERIFIED live: the quickmatch calls and their layouts have not been checked against " +
  'a real reply yet.';

/** Where multi-day quickmatch is turned off. */
export const QUICKMATCH_OFF =
  'Turn it off with warapp_set_quickmatch_settings and multi_day_games: 0, or on war.app under Multiplayer → Quickmatch ' +
  '(https://war.app/MultiPlayer?Quickmatch=1) by unticking "Invite me to games".';

/** The most multi-day games the client lets the count reach. */
export const MAX_MULTI_DAY_GAMES = 10;

/** The client's refusals for quickmatch calls, worded from the codes' names (read from the bundle, UNVERIFIED live). */
const QUICKMATCH_ERRORS: Readonly<Record<number, string>> = {
  603: "war.app has no quickmatch settings for this account yet (QuickmatchPlayerSettingsKeyNotFound): open war.app's Quickmatch page once.",
  606: 'war.app found no vote of yours on that template (QuickmatchTemplateVoteKeyNotFound).',
  607: 'war.app has no quickmatch template with that id (QuickmatchTemplateKeyNotFound).',
  608: 'war.app says that quickmatch template is locked or no longer valid (QuickmatchTemplateLockedOrInvalid).',
  614: "You don't have enough quickmatch votes available for that (NotEnoughQuickmatchVotes): nothing changed.",
};

const SETTING_KEYS = Object.keys(QUICKMATCH_TEMPLATE_SETTINGS) as [QuickmatchTemplateSetting, ...QuickmatchTemplateSetting[]];

async function readSettings(ctx: LiveContext): Promise<QuickmatchSettingsRead> {
  const env = await ctx.rpc.call('GetQuickmatchSettings', Method.GetQuickmatchSettings);
  return readQuickmatchSettings(await ctx.bundle(), env.body);
}

async function readTemplates(ctx: LiveContext): Promise<QuickmatchTemplatesRead> {
  const env = await ctx.rpc.call('GetQuickmatchTemplates', Method.GetQuickmatchTemplates, (w) => writeGetQuickmatchTemplatesParams(w));
  return readQuickmatchTemplates(await ctx.bundle(), env.body);
}

/** The settings must be the signed-in account's own, or nothing is changed. */
function requireOwnSettings(settings: QuickmatchSettings, me: number): void {
  const mine = inGameId({ id: me });
  if (settings.playerId !== mine) {
    refuse(
      `war.app answered with quickmatch settings for in-game player ${settings.playerId}, not the signed-in account (in-game ` +
        `player ${mine}, GameFeed id ${me}), so nothing was sent.`,
      'Check which account the war.app tab or session is signed in to.',
    );
  }
}

const shownName = (name: string | null | undefined) => (name === null || name === undefined ? null : untrustedText(name));

/** A template's setting as reported: the setting, and whether it plays real-time and multi-day games. */
function templateView(setting: number) {
  return { setting: settingName(setting) ?? 'off', realTime: settingPlays(setting, true), multiDay: settingPlays(setting, false) };
}

function settingsView(s: QuickmatchSettings) {
  return {
    wins: s.wins,
    templateRank: s.templateRank,
    votesUnlocked: s.votesUnlocked,
    multiDay: { games: s.multiDayGames, on: s.multiDayGames > 0 },
    coins: s.coins,
    newTemplatesOnByDefault: s.newTemplatesOnByDefault,
    speed: QUICKMATCH_SPEEDS[s.speed] ?? s.speed,
    ratings: s.ratings,
  };
}

function registerSettingsRead(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_quickmatch_settings',
    {
      title: 'Read my war.app quickmatch settings',
      description: untrustedDescription(
        "Your war.app (Warzone) quickmatch settings (war.app's GetQuickmatchSettings): quickmatch wins, templates and votes " +
          'unlocked, `multiDay.games` — how many multi-day quickmatch games war.app may start for you on its own (0: off) — the ' +
          'coin wager range, the real-time speed and your ratings (global, real-time, multi-day, 1v1, team, free-for-all and per ' +
          'template; never the per-country one). `templates` lists the templates you have unlocked by id, name (delimited) and ' +
          'map id, each with its `setting` (`on`, `off`, `real_time_only`, `multi_day_only`); `lengths: true` adds each one\'s ' +
          `average game length in minutes (war.app's GetTemplateLengths). ${BRIDGE_NOTE} Read-only. ${QUICKMATCH_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['quickmatch settings', 'my quickmatch templates', 'multi-day quickmatch', 'quickmatch rating']),
      annotations: readAnnotations('Read war.app quickmatch settings'),
      inputSchema: z.object({
        lengths: z.boolean().optional().describe("true to add each template's average game length (one more request); default false."),
      }),
    },
    async ({ lengths }) => {
      const { settings, unlocked } = await readSettings(ctx);
      let minutes: Map<number, number> | undefined;
      let lengthsNote: string | undefined;
      if (lengths === true && unlocked.length > 0) {
        try {
          const env = await ctx.rpc.call('GetTemplateLengths', Method.GetTemplateLengths, (w) =>
            writeGetTemplateLengthsParams(w, unlocked.map((t) => t.id)),
          );
          minutes = readTemplateLengths(env.body);
        } catch (e) {
          lengthsNote = `The template lengths could not be read (${failureText(e)}).`;
        }
      }
      const templates = unlocked.map((t) => ({
        id: t.id,
        name: shownName(t.name),
        mapId: t.mapId,
        ...templateView(settings.templates.get(t.id) ?? QUICKMATCH_TEMPLATE_SETTINGS.off),
        ...(minutes ? { averageMinutes: minutes.has(t.id) ? Math.round(minutes.get(t.id)!) : null } : {}),
      }));
      return respond(undefined, ['compact'], () => ({
        ...settingsView(settings),
        templates,
        ...(lengthsNote ? { lengthsNote } : {}),
        multiDayNote:
          settings.multiDayGames > 0
            ? `war.app may start up to ${settings.multiDayGames} multi-day quickmatch game(s) for you on its own. ${QUICKMATCH_OFF}`
            : 'Multi-day quickmatch is off: war.app starts no quickmatch games for you.',
        unverified: QUICKMATCH_UNVERIFIED,
      }));
    },
  );
}

const SORTS = ['rank', 'votes', 'newest'] as const;

function registerTemplatesRead(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_quickmatch_templates',
    {
      title: 'List war.app quickmatch templates and votes',
      description: untrustedDescription(
        "The war.app (Warzone) quickmatch templates players vote on (war.app's GetQuickmatchTemplates): each template's id, " +
          'name (delimited), map id, votes, rank (`fixedRank` when war.app set it, which votes do not move) and `myVotes`; and ' +
          'your votes unlocked, used and available. `sort`: `rank` (default: ranked first, then by votes), `votes` or `newest`; ' +
          "`limit` (default 25, max 100) and `offset` page the list. `template_id` also lists who voted for that template " +
          "(war.app's GetQuickmatchTemplateVotes: player ids, names delimited, votes). " +
          `${BRIDGE_NOTE} Read-only. ${QUICKMATCH_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['quickmatch templates', 'quickmatch votes', 'vote for template', 'who voted']),
      annotations: readAnnotations('List war.app quickmatch templates'),
      inputSchema: z.object({
        sort: z.enum(SORTS).optional().describe('`rank` (default), `votes` or `newest`.'),
        limit: z.number().int().min(1).max(100).optional().describe('Templates per page (default 25, max 100).'),
        offset: z.number().int().min(0).optional().describe('Templates to skip (default 0).'),
        template_id: z.number().int().positive().optional().describe('A template id: also list who voted for it.'),
      }),
    },
    async ({ sort, limit, offset, template_id }) => {
      const read = await readTemplates(ctx);
      const mine = new Map(read.myVotes.map((v) => [v.templateId, v.votes]));
      const used = read.myVotes.reduce((n, v) => n + v.votes, 0);
      const order = sort ?? 'rank';
      const list = [...read.templates].sort((a, b) =>
        order === 'newest'
          ? b.templateId - a.templateId
          : order === 'votes'
            ? b.votes - a.votes
            : a.rank !== null && b.rank !== null
              ? a.rank - b.rank
              : a.rank !== null || b.rank !== null
                ? a.rank !== null
                  ? -1
                  : 1
                : b.votes - a.votes,
      );
      const start = offset ?? 0;
      const page = list.slice(start, start + (limit ?? 25)).map((t) => {
        const info = read.info.get(t.templateId);
        return {
          id: t.templateId,
          name: shownName(info?.name),
          mapId: info?.mapId ?? null,
          votes: t.votes,
          rank: t.rank,
          fixedRank: t.fixedRank,
          myVotes: mine.get(t.templateId) ?? 0,
        };
      });
      let voters: unknown;
      if (template_id !== undefined) {
        const env = await ctx.rpc.call('GetQuickmatchTemplateVotes', Method.GetQuickmatchTemplateVotes, (w) =>
          writeGetQuickmatchTemplateVotesParams(w, template_id),
        );
        voters = {
          templateId: template_id,
          players: readTemplateVoters(await ctx.bundle(), env.body).map((v) => ({ ...v, name: shownName(v.name) })),
        };
      }
      const unlocked = read.settings?.votesUnlocked ?? null;
      return respond(undefined, ['compact'], () => ({
        templates: page,
        count: page.length,
        total: list.length,
        ...(start + page.length < list.length ? { next: start + page.length } : {}),
        votes: { unlocked, used, available: unlocked === null ? null : Math.max(0, unlocked - used) },
        ...(voters ? { voters } : {}),
        unverified: QUICKMATCH_UNVERIFIED,
      }));
    },
  );
}

const CATEGORIES = { global: 'Global', real_time: 'RT', multi_day: 'MD', '1v1': '1v1', team: 'Team', ffa: 'FFA' } as const;
const CATEGORY_KEYS = Object.keys(CATEGORIES) as [keyof typeof CATEGORIES, ...Array<keyof typeof CATEGORIES>];

function registerLeaderboardRead(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_quickmatch_leaderboard',
    {
      title: 'Read a war.app quickmatch leaderboard',
      description: untrustedDescription(
        "A war.app (Warzone) quickmatch leaderboard (war.app's GetQuickmatchLeaderboards), 50 players a page: each row's " +
          'rank, player id, name (delimited) and rating, nothing else about them, and `total`. `category`: `global` (default), ' +
          '`real_time`, `multi_day`, `1v1`, `team` or `ffa`; or `template_id` for one template\'s board. `start` is the ' +
          `0-based rank to start from (\`next\` gives the next page). ${BRIDGE_NOTE} Read-only. ${QUICKMATCH_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['quickmatch leaderboard', 'quickmatch ranking', 'top quickmatch players']),
      annotations: readAnnotations('Read a war.app quickmatch leaderboard'),
      inputSchema: z.object({
        category: z.enum(CATEGORY_KEYS).optional().describe('The board: `global` (default), `real_time`, `multi_day`, `1v1`, `team`, `ffa`.'),
        template_id: z.number().int().positive().optional().describe("A template id: that template's board (instead of `category`)."),
        start: z.number().int().min(0).optional().describe('The 0-based rank to start from (default 0).'),
      }),
    },
    async ({ category, template_id, start }) => {
      const name = template_id !== undefined ? `Template ${template_id}` : CATEGORIES[category ?? 'global'];
      const from = start ?? 0;
      const env = await ctx.rpc.call('GetQuickmatchLeaderboards', Method.GetQuickmatchLeaderboards, (w) =>
        writeGetQuickmatchLeaderboardsParams(w, name, from),
      );
      const board = readLeaderboard(await ctx.bundle(), env.body);
      const rows = board.rows.map((r) => ({ ...r, name: shownName(r.name) }));
      return respond(undefined, ['compact'], () => ({
        category: template_id !== undefined ? { templateId: template_id } : (category ?? 'global'),
        rows,
        total: board.total,
        ...(from + QUICKMATCH_LEADERBOARD_PAGE < board.total && rows.length > 0 ? { next: from + QUICKMATCH_LEADERBOARD_PAGE } : {}),
        unverified: QUICKMATCH_UNVERIFIED,
      }));
    },
  );
}

interface SettingsState {
  me: number;
  multiDayGames: number;
  /** Template id → setting, as sent (off templates left out, as the client does). */
  templates: Array<[number, number]>;
  coins: { min: number; max: number };
  newTemplatesOnByDefault: boolean;
  speed: number;
}

function registerSettingsWrite(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Change my war.app quickmatch settings',
      _meta: mintMeta('change', ['quickmatch settings', 'turn on multi-day quickmatch', 'turn off quickmatch', 'quickmatch templates']),
    },
    {
      name: 'warapp_set_quickmatch_settings',
      description:
        "Change your war.app (Warzone) quickmatch settings (war.app's SetQuickmatchSettings): `multi_day_games` (0–10) is how " +
        'many multi-day quickmatch games war.app may start for you ON ITS OWN, joined with no further confirmation (0 turns ' +
        'multi-day quickmatch off), and `templates` sets the templates you play by id (`on`, `off`, `real_time_only`, ' +
        '`multi_day_only`; only templates warapp_quickmatch_settings lists as unlocked). Everything else (coin wager, ' +
        "speed, new-templates default) is re-sent as war.app has it. As the client does, it refuses settings that leave no " +
        'template on, none for real-time or none for multi-day. The preview says how many games could start and where to ' +
        'turn them off. Always as the signed-in war.app account; read back with GetQuickmatchSettings (`saved` → ' +
        "`confirmed`); no answer is `unknown` — never resend blindly. Read from war.app's client code, UNVERIFIED live. " +
        `${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Change war.app quickmatch settings',
        readOnly: false,
        destructive: true,
        idempotent: true,
        openWorld: true,
      }),
      inputSchema: z.object({
        multi_day_games: z
          .number()
          .int()
          .min(0)
          .max(MAX_MULTI_DAY_GAMES)
          .optional()
          .describe('How many multi-day quickmatch games war.app may start for you on its own (0: off; at most 10).'),
        templates: z
          .array(
            z.object({
              template_id: z.number().int().positive().describe('An unlocked template id (warapp_quickmatch_settings).'),
              setting: z.enum(SETTING_KEYS).describe('`on` (real-time and multi-day), `off`, `real_time_only` or `multi_day_only`.'),
            }),
          )
          .max(200)
          .optional()
          .describe('The templates to change; templates not named keep their setting.'),
      }),
      async plan({ multi_day_games, templates }) {
        if (multi_day_games === undefined && (templates === undefined || templates.length === 0)) {
          refuse('Nothing to change: give `multi_day_games`, `templates`, or both. Nothing was sent.', 'Read the current settings with warapp_quickmatch_settings.');
        }
        const me = await requireMe(ctx);
        const { settings, unlocked } = await readSettings(ctx);
        requireOwnSettings(settings, me);
        const known = new Map(unlocked.map((t) => [t.id, t]));
        const next = new Map(settings.templates);
        const changes: Array<{ templateId: number; name: string | null; from: string; to: string }> = [];
        for (const t of templates ?? []) {
          if (!known.has(t.template_id)) {
            refuse(
              `Template ${t.template_id} is not one of the quickmatch templates you have unlocked, so nothing was sent.`,
              'List them with warapp_quickmatch_settings.',
            );
          }
          const from = next.get(t.template_id) ?? QUICKMATCH_TEMPLATE_SETTINGS.off;
          const to = QUICKMATCH_TEMPLATE_SETTINGS[t.setting];
          next.set(t.template_id, to);
          if (from !== to) {
            changes.push({ templateId: t.template_id, name: shownName(known.get(t.template_id)?.name), from: settingName(from) ?? 'off', to: t.setting });
          }
        }
        const sent = [...next].filter(([, v]) => v !== QUICKMATCH_TEMPLATE_SETTINGS.off).sort((a, b) => a[0] - b[0]);
        // The client's own checks before it saves (QuickmatchScene).
        if (sent.length === 0) refuse('war.app needs at least one quickmatch template on, so nothing was sent.', 'Set at least one template `on`.');
        if (!sent.some(([, v]) => settingPlays(v, true))) {
          refuse(
            'war.app needs at least one template on for real-time (the client refuses to save without one), so nothing was sent.',
            'Set one template `on` or `real_time_only`; real-time games start only when you press Play Now on war.app.',
          );
        }
        if (!sent.some(([, v]) => settingPlays(v, false))) {
          refuse('war.app needs at least one template on for multi-day (the client refuses to save without one), so nothing was sent.', 'Set one template `on` or `multi_day_only`.');
        }
        const games = multi_day_games ?? settings.multiDayGames;
        const multiDayTemplates = sent.filter(([, v]) => settingPlays(v, false)).map(([id]) => id);
        const commitment =
          games > 0
            ? `war.app may then start up to ${games} multi-day quickmatch game(s) for you at a time on its own, on template(s) ` +
              `${multiDayTemplates.join(', ')}, each joined with no further confirmation and played to the end or surrendered. ` +
              QUICKMATCH_OFF
            : 'Multi-day quickmatch will be off: war.app starts no quickmatch games for you.';
        const state: SettingsState = {
          me,
          multiDayGames: games,
          templates: sent,
          coins: { min: settings.coins.min, max: Math.max(settings.coins.max, settings.coins.min) },
          newTemplatesOnByDefault: settings.newTemplatesOnByDefault,
          speed: settings.speed,
        };
        return {
          gate: {
            action: 'warapp.set_quickmatch_settings',
            // By id only: template names are their makers' words and go, delimited, in labelled fields.
            summary: `Set war.app quickmatch to ${games} multi-day game(s) and ${sent.length} template(s) on`,
            account: writeAccount(me),
            target: `quickmatch:${me}`,
            payload: {
              method: 'SetQuickmatchSettings',
              multiDayGames: state.multiDayGames,
              templates: state.templates,
              coins: state.coins,
              newTemplatesOnByDefault: state.newTemplatesOnByDefault,
              speed: state.speed,
            },
            willSend: { multiDayGames: games, templates: Object.fromEntries(sent.map(([id, v]) => [id, settingName(v)])) },
            preview: {
              warning: commitment,
              account: shownAccount(undefined, me),
              multiDay: {
                gamesBefore: settings.multiDayGames,
                gamesAfter: games,
                couldStartAtOnce: games,
                templates: multiDayTemplates,
                turnOff: QUICKMATCH_OFF,
              },
              templateChanges: changes,
              unchanged: 'The coin wager, the real-time speed and the new-templates default are re-sent as war.app has them.',
              note: 'Quickmatch games are set up by war.app from the templates: this server\'s joining policy does not check them.',
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state,
        };
      },
      async execute(state: SettingsState) {
        await requireApprovedAccount(ctx, writeAccount(state.me));
        const base = {
          multiDayGames: state.multiDayGames,
          templates: Object.fromEntries(state.templates.map(([id, v]) => [id, settingName(v)])),
        };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('SetQuickmatchSettings', Method.SetQuickmatchSettings, (w) =>
              writeSetQuickmatchSettingsParams(w, {
                multiDayGames: state.multiDayGames,
                minCoins: state.coins.min,
                maxCoins: state.coins.max,
                templates: state.templates,
                newTemplatesOnByDefault: state.newTemplatesOnByDefault,
                speed: state.speed,
              }),
            );
          },
          refused: worded(QUICKMATCH_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the change (${failure}), so it may have been saved. Read it with warapp_quickmatch_settings before changing again.`,
          }),
          readBack: async () => (await readSettings(ctx)).settings,
          unreadable: (failure) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: failure }),
          classify: (after) => {
            const mismatches: string[] = [];
            if (after.multiDayGames !== state.multiDayGames) mismatches.push(`multi-day games read ${after.multiDayGames}`);
            const want = new Map(state.templates);
            for (const id of new Set([...want.keys(), ...after.templates.keys()])) {
              const a = after.templates.get(id) ?? QUICKMATCH_TEMPLATE_SETTINGS.off;
              const b = want.get(id) ?? QUICKMATCH_TEMPLATE_SETTINGS.off;
              if (a !== b) mismatches.push(`template ${id} reads ${settingName(a) ?? a}`);
            }
            return mismatches.length === 0
              ? {
                  status: 'saved' as const,
                  outcome: 'confirmed' as const,
                  ...base,
                  detail:
                    state.multiDayGames > 0
                      ? `Saved: war.app may start up to ${state.multiDayGames} multi-day quickmatch game(s) for you. ${QUICKMATCH_OFF}`
                      : 'Saved: multi-day quickmatch is off.',
                }
              : { status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, mismatches, warning: 'war.app accepted the change, but the settings read back differ.' };
          },
        });
      },
    },
  );
}

interface VoteState {
  me: number;
  templateId: number;
  votes: number;
  before: number;
}

function registerVoteWrite(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Vote for a war.app quickmatch template',
      _meta: mintMeta('change', ['vote for quickmatch template', 'quickmatch votes', 'remove my vote']),
    },
    {
      name: 'warapp_vote_quickmatch_template',
      description:
        "Set how many of your quickmatch votes go to one war.app (Warzone) template (war.app's SetQuickmatchTemplateVotes): " +
        '`votes` 0–3 (0 takes your votes back). Refuses a template not on the voting list, one whose rank war.app fixed, no ' +
        'change, and more votes than you have available (warapp_quickmatch_templates shows them). Your votes show by name in ' +
        "the template's voter list. Always as the signed-in war.app account; read back with GetQuickmatchTemplates (`voted` " +
        "→ `confirmed`); no answer is `unknown` — never resend blindly. Read from war.app's client code, UNVERIFIED live. " +
        `${BRIDGE_NOTE} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Vote for a war.app quickmatch template',
        readOnly: false,
        destructive: false,
        idempotent: true,
        openWorld: true,
      }),
      inputSchema: z.object({
        template_id: z.number().int().positive().describe('The template id (warapp_quickmatch_templates).'),
        votes: z.number().int().min(0).max(3).describe('Your votes on it afterwards: 0 (none) to 3.'),
      }),
      async plan({ template_id, votes }) {
        const me = await requireMe(ctx);
        const read = await readTemplates(ctx);
        if (read.settings) requireOwnSettings(read.settings, me);
        const template = read.templates.find((t) => t.templateId === template_id);
        if (!template) {
          refuse(`Template ${template_id} is not on the quickmatch voting list, so nothing was sent.`, 'List the templates with warapp_quickmatch_templates.');
        }
        if (template.fixedRank) {
          refuse(`Template ${template_id}'s rank is set by war.app, and the client offers no vote on it: nothing was sent.`, 'Vote for another template.');
        }
        const before = read.myVotes.find((v) => v.templateId === template_id)?.votes ?? 0;
        if (before === votes) refuse(`You already have ${votes} vote(s) on template ${template_id}: nothing to change.`, 'Nothing to do.');
        const used = read.myVotes.reduce((n, v) => n + v.votes, 0);
        const unlocked = read.settings?.votesUnlocked;
        const available = unlocked === undefined ? null : Math.max(0, unlocked - used);
        if (available !== null && votes - before > available) {
          refuse(
            `That needs ${votes - before} more vote(s), and you have ${available} available, so nothing was sent.`,
            'Take votes back from another template first (votes: 0), or win more quickmatch games to unlock votes.',
          );
        }
        const info = read.info.get(template_id);
        return {
          gate: {
            action: 'warapp.vote_quickmatch_template',
            summary: `Set your quickmatch votes on template ${template_id} from ${before} to ${votes}`,
            account: writeAccount(me),
            target: `quickmatch-vote:${template_id}`,
            payload: { method: 'SetQuickmatchTemplateVotes', templateId: template_id, votes },
            willSend: { templateId: template_id, votes },
            preview: {
              warning: `This sets your votes on quickmatch template ${template_id} to ${votes}; they show by name in its voter list.`,
              account: shownAccount(undefined, me),
              template: { id: template_id, name: shownName(info?.name), votes: template.votes, rank: template.rank },
              myVotes: { before, after: votes },
              available: available === null ? null : { before: available, after: available - (votes - before) },
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: { me, templateId: template_id, votes, before } satisfies VoteState,
        };
      },
      async execute({ me, templateId, votes, before }: VoteState) {
        await requireApprovedAccount(ctx, writeAccount(me));
        const base = { templateId, votes, before };
        return sendAndVerify({
          send: async () => {
            await ctx.rpc.call('SetQuickmatchTemplateVotes', Method.SetQuickmatchTemplateVotes, (w) =>
              writeSetQuickmatchTemplateVotesParams(w, templateId, votes),
            );
          },
          refused: worded(QUICKMATCH_ERRORS),
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...base,
            warning: `war.app did not confirm the vote (${failure}), so it may have been saved. Read it with warapp_quickmatch_templates before voting again.`,
          }),
          readBack: async () => (await readTemplates(ctx)).myVotes.find((v) => v.templateId === templateId)?.votes ?? 0,
          unreadable: (failure) => ({ status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, warning: failure }),
          classify: (after) =>
            after === votes
              ? { status: 'voted' as const, outcome: 'confirmed' as const, ...base }
              : { status: 'unconfirmed' as const, outcome: 'unconfirmed' as const, ...base, readBack: after, warning: 'war.app accepted the vote, but your votes on the template read back differ.' },
        });
      },
    },
  );
}

/** The quickmatch tools (#638): three reads and two confirm-gated writes. */
export function registerQuickmatchTools(server: McpServer, ctx: LiveContext): void {
  registerSettingsRead(server, ctx);
  registerTemplatesRead(server, ctx);
  registerLeaderboardRead(server, ctx);
  registerSettingsWrite(server, ctx);
  registerVoteWrite(server, ctx);
}
