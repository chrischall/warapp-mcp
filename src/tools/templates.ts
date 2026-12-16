// warapp_list_templates, warapp_get_template and warapp_create_game (#635): war.app's game templates
// (GetTemplates 135, GetTemplatesByID 136, GetTemplate 139), the member free-mod-game status
// (GetFreeModGameStatus 268, new in 6.09) and creating a game from a template (CreateGame 34, with
// CreateGameInviteCode 296 for a game joined by an invite link). Every layout is read from the client bundle
// and golden-pinned, UNVERIFIED live (docs/WEB-PROTOCOL.md "Templates and creating games").
//
// A game is created only from a template, with only its name changed: the template's settings are sent as the
// bytes war.app gave them (src/templates.ts), never re-encoded, so no custom setting is offered. Template, game
// and owner names are their creators' words: shown through `untrustedText`, never as instructions. Creating a
// game invites the players named (each gets an invitation), so it is confirm-gated; the preview names everyone
// by id. AddToInviteList / RemoveFromInviteList (56/57) are not used: the web client never sends them, so there
// is no writer to read, and they are the account's own invite list, not a game's invitations.
import { CONFIRM_INJECTION_RULE, McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { holdsSeat } from '../player-states.js';
import {
  AI_INVITE,
  FREE_MOD_GAME_STATE,
  INVITE_CODE,
  MAX_TEMPLATE_IDS,
  Method,
  OPEN_SEAT_INVITE,
  readCreateGameReturn,
  readFreeModGameStatus,
  readGameInviteCode,
  TEMPLATE_NOT_FOUND,
  writeCreateGameInviteCodeParams,
  writeCreateGameParams,
  writeGetTemplateParams,
  writeGetTemplatesByIdParams,
  writeGetTemplatesParams,
  type CreateGameReturn,
  type PlayerInviteParam,
} from '../protocol/methods.js';
import { WarappServerError } from '../protocol/rpc.js';
import {
  buildStartSettings,
  checkGameName,
  createRefusals,
  MAX_GAME_NAME,
  readTemplateInfos,
  templateView,
  verifyStartSettings,
  walkTemplate,
  type StartSettingsInput,
  type WalkedTemplate,
} from '../templates.js';
import { inGameId } from '../live.js';
import { readAnnotations, respond, UNTRUSTED_PREVIEW_NOTE, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { failureText, requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { accountUnknown, defineGatedWrite, refuse, sendAndVerify } from './write-kit.js';

/** Every answer says so: nothing here has been checked against a real reply. */
export const TEMPLATES_UNVERIFIED =
  "Read from war.app's client code, UNVERIFIED live: the template reads, the free-mod-game status and creating a " +
  'game have not been checked against a real reply yet.';

/** The most seats one create invites here (war.app's own cap is in the template's settings; it refuses more). */
export const MAX_CREATE_SEATS = 40;
/** The most characters of a template description shown. */
const DESCRIPTION_MAX = 500;

/** Read one template: refused when war.app holds none by that id. */
export async function readTemplate(ctx: LiveContext, templateId: number): Promise<WalkedTemplate> {
  let walked: WalkedTemplate | null;
  try {
    const env = await ctx.rpc.call('GetTemplate', Method.GetTemplate, (w) => writeGetTemplateParams(w, templateId));
    walked = walkTemplate(await ctx.bundle(), env.body);
  } catch (e) {
    if (e instanceof WarappServerError && TEMPLATE_NOT_FOUND.has(e.code)) walked = null;
    else throw e;
  }
  if (walked === null) {
    refuse(`war.app holds no template ${templateId} (it may have been deleted by its creator).`, 'List your templates with warapp_list_templates.');
  }
  return walked;
}

/** The free-mod-game status, shown as the client words it; `null` when the read failed (`error` says why). */
async function freeModGame(ctx: LiveContext): Promise<Record<string, unknown>> {
  try {
    const env = await ctx.rpc.call('GetFreeModGameStatus', Method.GetFreeModGameStatus);
    const s = readFreeModGameStatus(env.body);
    if (!s) return { status: null };
    return {
      state: FREE_MOD_GAME_STATE[s.state] ?? String(s.state),
      coinsPerPlayer: s.coinsPerPlayer,
      gameId: s.gameId,
      gameName: s.gameName === null ? null : untrustedText(s.gameName),
      availableAgain: s.availableAgain?.toISOString() ?? null,
    };
  } catch (e) {
    return { status: null, error: failureText(e) };
  }
}

/** A template as a tool shows it: its creator's words delimited. */
function shownTemplate(w: WalkedTemplate) {
  const v = templateView(w);
  return {
    ...v,
    templateName: v.templateName === null ? null : untrustedText(v.templateName),
    description: v.description === null ? null : untrustedText(v.description, DESCRIPTION_MAX),
    gameName: v.gameName === null ? null : untrustedText(v.gameName),
  };
}

const modsOf = (w: WalkedTemplate): number => (Array.isArray(w.settings.Mods) ? w.settings.Mods.length : 0);

const templateIdArg = z.coerce.number().int().min(1).max(2_147_483_647).describe('The template id (warapp_list_templates lists yours).');
const playerIdArg = z.union([z.string().regex(/^\d{5,20}$/), z.number().int().positive()]);

interface CreateState {
  me: number;
  templateId: number;
  name: string;
  teamsOf: number;
  players: PlayerInviteParam[];
  inviteLink: boolean;
  /** The template as walked: its settings run is sent as it is (only the name replaced). */
  walked: WalkedTemplate;
}

export function registerTemplateTools(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_list_templates',
    {
      title: 'List war.app game templates',
      description: untrustedDescription(
        "War.app (Warzone) game templates: your own saved templates (war.app's GetTemplates, the client's \"My " +
          'Templates"), or the templates with the given `ids` (GetTemplatesByID). Each: `id` (what warapp_get_template ' +
          'and warapp_create_game take), `name` and `description` (their creators\' words, delimited), `mapId`, ' +
          '`category` and `fog`. `free_mod_game: true` also reads your free-mod-game status (GetFreeModGameStatus: a ' +
          "member's one mod game a week that non-members join free — `Available`, `Reserved` (held by a game that has not " +
          'started, and given back if that game is deleted or starts with only members) or `Used`; `availableAgain` is when ' +
          'the next comes, a week after that game was created — and any other costs its creator ' +
          `\`coinsPerPlayer\` per player invited). Read-only. ${TEMPLATES_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['my templates', 'game templates', 'warzone templates', 'free mod game']),
      annotations: readAnnotations('List war.app game templates'),
      inputSchema: z.object({
        ids: z.array(templateIdArg).min(1).max(MAX_TEMPLATE_IDS).optional().describe('Template ids to read (default: your own saved templates).'),
        free_mod_game: z.boolean().optional().describe('Also read your free-mod-game status (default false).'),
      }),
    },
    async ({ ids, free_mod_game }) => {
      const env = ids
        ? await ctx.rpc.call('GetTemplatesByID', Method.GetTemplatesByID, (w) => writeGetTemplatesByIdParams(w, ids))
        : await ctx.rpc.call('GetTemplates', Method.GetTemplates, (w) => writeGetTemplatesParams(w));
      const templates = readTemplateInfos(await ctx.bundle(), env.body).map((t) => ({
        ...t,
        name: t.name === null ? null : untrustedText(t.name),
        description: t.description === null ? null : untrustedText(t.description, DESCRIPTION_MAX),
      }));
      const mod = free_mod_game ? await freeModGame(ctx) : undefined;
      return respond(undefined, ['compact'], () => ({
        source: ids ? 'ids' : 'mine',
        templates,
        count: templates.length,
        ...(mod ? { freeModGame: mod } : {}),
        unverified: TEMPLATES_UNVERIFIED,
      }));
    },
  );

  server.registerTool(
    'warapp_get_template',
    {
      title: 'Show a war.app game template',
      description: untrustedDescription(
        "One war.app (Warzone) game template with its settings (war.app's GetTemplate): the map, the game name it " +
          'gives, teams, and the settings read by the same normalizer GameFeed\'s are (kill rates, luck, fog, move ' +
          'order, distribution, base income, cards in play, the army cap, Local Deployment, Commanders, mods, ' +
          'overridden bonuses), boot times, real time, ranked, a coin entry fee, a custom scenario, open-seat rules; ' +
          '`cannotCreate` says what stops warapp_create_game using it (a custom scenario, a coin fee, a single-player ' +
          'template). A template with mods also shows your free-mod-game status. Names and the description are their ' +
          `creators' words, delimited. Read-only. ${TEMPLATES_UNVERIFIED}`,
      ),
      _meta: mintMeta('lookup', ['template settings', 'show template', 'what does this template use']),
      annotations: readAnnotations('Show a war.app game template'),
      inputSchema: z.object({ template_id: templateIdArg }),
    },
    async ({ template_id }) => {
      const walked = await readTemplate(ctx, template_id);
      const mod = modsOf(walked) > 0 ? await freeModGame(ctx) : undefined;
      return respond(undefined, ['compact'], () => ({
        template: shownTemplate(walked),
        ...(mod ? { freeModGame: mod } : {}),
        unverified: TEMPLATES_UNVERIFIED,
      }));
    },
  );

  defineGatedWrite(
    server,
    {
      title: 'Create a war.app game from a template',
      _meta: mintMeta('change', ['create game', 'new game from template', 'start a game', 'invite players to a game']),
    },
    {
      name: 'warapp_create_game',
      description:
        "Create a war.app (Warzone) game from a template (war.app's CreateGame), with its settings exactly as the " +
        'template has them — only the game `name` can be changed (1–50 characters; default the template\'s); no ' +
        'other setting can be customised here. The game invites you, the `invite` players (GameFeed player ids, ' +
        'each with an optional `team`), `open_seats` open seats and `ai_seats` AIs (at least two seats in all); or, ' +
        'with `invite_link: true`, none of them: war.app makes an invite code (CreateGameInviteCode) that anyone ' +
        'given it joins by, returned as `inviteCode`. Every invited player gets an invitation, and the name shows to ' +
        'them. Refuses a template with a custom scenario, a coin entry fee or prize, or a single-player level. The ' +
        'preview spells out the settings and names every seat by id. Always as the signed-in war.app account; ' +
        'reports `created` with the new `gameId` once GameFeed shows you seated in it, `unconfirmed` when war.app ' +
        'gave an id it does not show yet, or `unknown` when war.app did not answer (check warapp_my_games: never ' +
        `create again blindly). ${TEMPLATES_UNVERIFIED} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Create a war.app game',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        template_id: templateIdArg,
        name: z.string().min(1).max(200).optional().describe(`The game's name (1–${MAX_GAME_NAME} characters). Default: the template's.`),
        invite: z
          .array(z.object({ player: playerIdArg.describe('A GameFeed player id (invite token).'), team: z.number().int().min(-1).max(100).optional() }))
          .max(MAX_CREATE_SEATS)
          .optional()
          .describe('Players to invite, by GameFeed player id, each with an optional team (default -1: none).'),
        open_seats: z.number().int().min(0).max(MAX_CREATE_SEATS).optional().describe('Open seats anyone may take (default 0).'),
        ai_seats: z.number().int().min(0).max(MAX_CREATE_SEATS).optional().describe('AI seats (default 0).'),
        my_team: z.number().int().min(-1).max(100).optional().describe('Your own team (default -1: none).'),
        invite_link: z
          .boolean()
          .optional()
          .describe('Create the game joined by an invite code instead of an invite list (default false). Takes no invite, open or AI seats.'),
      }),
      async plan({ template_id, name, invite, open_seats, ai_seats, my_team, invite_link }) {
        const identity = await ctx.myIdentity({ fresh: true });
        if (identity === undefined) throw accountUnknown(ctx);
        const { token: me, inGameId: myInGame } = identity;
        const inviteLink = invite_link ?? false;
        if (inviteLink && (invite?.length || open_seats || ai_seats)) {
          refuse('An invite-link game takes no invite list, open seats or AIs (war.app sends none with a code), so nothing was sent.', 'Pass either invite_link or the seats.');
        }
        const walked = await readTemplate(ctx, template_id);
        const refusals = createRefusals(walked);
        if (refusals.length) {
          refuse(`Template ${template_id} uses ${refusals.join(', ')}, which this tool cannot create a game with, so nothing was sent.`, 'Create it in war.app instead.');
        }
        const view = templateView(walked);
        let gameName: string;
        try {
          gameName = checkGameName(name ?? view.gameName ?? '');
        } catch (e) {
          refuse(`${(e as Error).message} Nothing was sent.`, `Pass a \`name\` of 1–${MAX_GAME_NAME} characters.`);
        }
        const players: PlayerInviteParam[] = [];
        if (!inviteLink) {
          players.push({ invite: String(myInGame), team: my_team ?? -1 });
          const seen = new Set<number>([myInGame]);
          for (const i of invite ?? []) {
            const feed = String(i.player);
            const id = inGameId({ id: Number(feed), feedId: feed });
            if (seen.has(id)) refuse(`Player ${feed} is listed twice (or is you), so nothing was sent.`, 'List each player once; you are always seated.');
            seen.add(id);
            players.push({ invite: String(id), team: i.team ?? -1 });
          }
          for (let k = 0; k < (open_seats ?? 0); k++) players.push({ invite: OPEN_SEAT_INVITE, team: -1 });
          for (let k = 0; k < (ai_seats ?? 0); k++) players.push({ invite: AI_INVITE, team: -1 });
          if (players.length < 2) refuse('A game needs at least two seats (you and one more), so nothing was sent.', 'Pass `invite`, `open_seats`, `ai_seats` or `invite_link: true`.');
          if (players.length > MAX_CREATE_SEATS) refuse(`At most ${MAX_CREATE_SEATS} seats can be created here, so nothing was sent.`, 'Invite fewer players.');
        }
        const teamsOf = typeof walked.template.AtStartDivideIntoTeamsOf === 'number' ? walked.template.AtStartDivideIntoTeamsOf : 0;
        // Built and decoded again by the bundle's own reader now, so a template this server would send wrongly is
        // refused before the preview (the invite code, made at execute, is re-checked there).
        const input: StartSettingsInput = { templateId: template_id, name: gameName, inviteCode: null };
        verifyStartSettings(await ctx.bundle(), buildStartSettings(walked, input), walked, input);
        const mod = modsOf(walked) > 0 ? await freeModGame(ctx) : undefined;
        const feedOf = new Map((invite ?? []).map((i) => [String(inGameId({ id: Number(i.player), feedId: String(i.player) })), String(i.player)]));
        const seats = players.map((p) => ({
          seat: p.invite === OPEN_SEAT_INVITE ? 'open' : p.invite === AI_INVITE ? 'AI' : p.invite === String(myInGame) ? 'you' : 'player',
          ...(feedOf.has(p.invite) ? { player: feedOf.get(p.invite) } : p.invite === String(myInGame) ? { player: String(me) } : {}),
          team: p.team,
        }));
        const invited = seats.filter((s) => s.seat === 'player').map((s) => s.player);
        const shown = shownTemplate(walked);
        return {
          gate: {
            action: 'warapp.create_game',
            summary:
              `Create a war.app game from template ${template_id} on map ${view.mapId ?? 'unknown'}` +
              (inviteLink
                ? ', joined by an invite code war.app makes'
                : `, seating you${invited.length ? ` and inviting players ${invited.join(', ')}` : ''}` +
                  `${open_seats ? `, with ${open_seats} open seat(s)` : ''}${ai_seats ? `, with ${ai_seats} AI(s)` : ''}`),
            account: writeAccount(me),
            target: template_id,
            payload: { method: 'CreateGame', templateId: template_id, players, teamsOf, inviteLink, name: gameName },
            willSend: { template: template_id, name: untrustedText(gameName), seats: players.length, inviteLink },
            preview: {
              warning:
                'This creates a real war.app game: every invited player gets an invitation and sees its name, and you ' +
                'are expected to play it. The settings are the template\'s, unchanged but for the name.' +
                (modsOf(walked) > 0 ? " The template uses mods: non-members can join a member's one free mod game a week, and any other costs its creator coins per player invited (see freeModGame)." : ''),
              account: String(me),
              name: untrustedText(gameName),
              seats,
              ...(inviteLink ? { inviteLink: true } : {}),
              teamsOf,
              template: shown,
              ...(mod ? { freeModGame: mod } : {}),
              unverified: TEMPLATES_UNVERIFIED,
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            me,
            templateId: template_id,
            name: gameName,
            teamsOf,
            players,
            inviteLink,
            walked,
          } satisfies CreateState,
        };
      },
      async execute(state: CreateState) {
        await requireApprovedAccount(ctx, writeAccount(state.me));
        const { walked } = state;
        let inviteCode: string | null = null;
        if (state.inviteLink) {
          try {
            const env = await ctx.rpc.call('CreateGameInviteCode', Method.CreateGameInviteCode, (w) => writeCreateGameInviteCodeParams(w));
            inviteCode = readGameInviteCode(env.body)?.code ?? null;
          } catch (e) {
            throw new McpToolError(`war.app did not give an invite code (${failureText(e)}), so no game was created.`, {
              kind: 'unknown',
              hint: 'Retry, or create the game in war.app.',
            });
          }
          if (inviteCode === null || !INVITE_CODE.test(inviteCode)) {
            throw new McpToolError('war.app answered with no usable invite code, so no game was created.', { kind: 'unknown', hint: 'Retry, or create the game in war.app.' });
          }
        }
        const input: StartSettingsInput = { templateId: state.templateId, name: state.name, inviteCode };
        const settings = buildStartSettings(walked, input);
        verifyStartSettings(await ctx.bundle(), settings, walked, input);
        let ret: CreateGameReturn | undefined;
        const code = inviteCode ? { inviteCode } : {};
        const check = 'Check warapp_my_games before creating the game again.';
        return sendAndVerify({
          send: async () => {
            const env = await ctx.rpc.call('CreateGame', Method.CreateGame, (w) =>
              writeCreateGameParams(w, { players: state.inviteLink ? [] : state.players, teamsOf: state.teamsOf, settings }),
            );
            try {
              ret = readCreateGameReturn(env.body);
            } catch {
              // An unreadable reply: the game is looked for below.
            }
          },
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            ...code,
            warning: `war.app did not confirm the game (${failure}), so it may have been created. ${check}`,
          }),
          readBack: async () => {
            if (!ret) throw new Error('war.app gave no game id');
            const game = await ctx.client.getGame(ret.gameId, { map: false });
            return game.players.some((p) => p.id === state.me && holdsSeat(p.state));
          },
          unreadable: (failure) => ({
            status: 'unconfirmed' as const,
            outcome: 'unconfirmed' as const,
            ...(ret ? { gameId: ret.gameId } : {}),
            ...code,
            warning: `war.app accepted the request, but the game could not be read back (${failure}). ${check}`,
          }),
          classify: (seated) =>
            seated
              ? {
                  status: 'created' as const,
                  outcome: 'confirmed' as const,
                  gameId: ret!.gameId,
                  ...code,
                  ...(ret!.vacationEnded ? { vacationEnded: true } : {}),
                }
              : {
                  status: 'unconfirmed' as const,
                  outcome: 'unconfirmed' as const,
                  gameId: ret!.gameId,
                  ...code,
                  warning: `war.app answered with game ${ret!.gameId}, but GameFeed does not show you seated in it yet. ${check}`,
                },
        });
      },
    },
  );
}
