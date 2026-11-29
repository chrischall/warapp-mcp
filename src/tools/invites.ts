// Invitations (#633). `warapp_accept_invite` accepts a game the signed-in account is invited to with the web
// client's AcceptGame (61), gated on the user's confirmation; `warapp_get_game_by_invite_code` reads a game by its
// invite code with GetGameByInviteCode (295), read-only. Both read from the client bundle, UNVERIFIED live
// (docs/WEB-PROTOCOL.md "Invitations and invite codes").
//
// An invited game is in GetMyGames' list (my seat `Invited`), as a GameInfo — the record the open-games page
// carries — so it is read the way warapp_list_open_games reads a lobby (src/open-games.ts `openGameOf`) and checked
// against the same joining policy warapp_join_game applies. An invitation is the owner's choice, so a break is
// reported in the preview, never refused. Declining an invitation is warapp_leave_game (DeclineGame, #652): the
// client's lobby sends the same call from the same Decline button for an invited seat as for a seated one.
//
// Joining a game through its invite code is not built: the client joins such a game from its lobby with
// AcceptOpenSeat and team -1, but only after reading the lobby (its players' colours, its settings, a scenario
// slot), which neither the code's reply nor any read this server has for a game it is not in carries.
import { CONFIRM_INJECTION_RULE, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseGameId } from '../client.js';
import { INVITE_CODE_NOT_FOUND, readGameInviteCode, type GameInviteCode } from '../invite-code.js';
import { chooseJoinColor, readAccountColors, STANDARD_COLORS, type JoinColor } from '../join-color.js';
import { attendedGames, gameOf, readMyGameInfos } from '../my-games.js';
import {
  joiningPolicy,
  openGameOf,
  parseOpenGamesPage,
  seatIn,
  type JoinAccount,
  type OpenGame,
  type OpenLobby,
} from '../open-games.js';
import type { DecodedRecord } from '../protocol/decoded.js';
import {
  GAME_COLOR_COUNT,
  MAX_INVITE_CODE_LENGTH,
  Method,
  readAcceptGameReturn,
  writeAcceptGameParams,
  writeGetGameByInviteCodeParams,
  writeGetMyGamesParams,
} from '../protocol/methods.js';
import { WarappServerError } from '../protocol/rpc.js';
import { holdsSeat } from '../player-states.js';
import type { JoinContext } from '../decision-log.js';
import { gameIdArg, readAnnotations, respond, UNTRUSTED_PREVIEW_NOTE, untrustedDescription, untrustedText } from './common.js';
import { captureJoin, joinContextLog } from './decision-capture.js';
import { lookupMeta, mintMeta } from './hints.js';
import { ALREADY_JOINED, confirmSeated, joinErrorWording, lobbyScreen } from './join-game.js';
import { requireApprovedAccount, writeAccount, type LiveContext } from './live-context.js';
import { listMyGames } from './my-games.js';
import { markLotteries, openGamesPage } from './open-games.js';
import { noBrowserNote } from './session.js';
import { accountUnknown, defineGatedWrite, refuse, sendAndVerify } from './write-kit.js';

/** Every GameInfo record GetMyGames lists (the whole list, widened as warapp_my_games widens it). */
async function myGameInfos(ctx: LiveContext): Promise<DecodedRecord[]> {
  const { games } = await listMyGames(async (filters) => {
    const env = await ctx.rpc.call('GetMyGames', Method.GetMyGames, (w) => writeGetMyGamesParams(w, filters));
    return readMyGameInfos(await ctx.bundle(), env.body);
  });
  return games;
}

/** The record of game `gameId` in `infos`, or undefined. */
function infoOf(infos: readonly DecodedRecord[], gameId: number): DecodedRecord | undefined {
  return infos.find((r) => openGameOf(r)?.game.id === gameId);
}

/** The account's colours from a war.app page carrying the client's startup parameters; undefined when unread. */
async function accountColors(ctx: LiveContext) {
  try {
    return readAccountColors(await openGamesPage(ctx), await ctx.bundle());
  } catch {
    return undefined;
  }
}

type InviteColor = JoinColor | { color: null; source: 'locked' };

/**
 * The colour to accept with, as the lobby does (read from the bundle): none when the host locked my colour in; else
 * the one asked for (refused when another player has it), else my preferred, else my secondary — each only when no
 * player in the game has it — else the first standard colour still free (where the client would ask).
 */
async function inviteColor(ctx: LiveContext, requested: number | undefined, locked: boolean, lobby: OpenLobby, gameId: number): Promise<InviteColor> {
  if (locked) {
    if (requested !== undefined) {
      refuse(`The host locked in your colour in game ${gameId}, so none can be chosen.`, 'Leave color out.');
    }
    return { color: null, source: 'locked' };
  }
  const taken = lobby.colorsTaken;
  if (requested !== undefined) {
    if (taken.includes(requested)) {
      refuse(`Colour ${requested} is taken by a player in game ${gameId}.`, 'Pass another color, or leave it out to let this tool pick one.');
    }
    return { color: requested, source: 'requested' };
  }
  const chosen = chooseJoinColor(await accountColors(ctx), taken);
  if (!chosen) {
    refuse(
      `Every standard colour is taken in game ${gameId}.`,
      `Pass color: a war.app colour index (${STANDARD_COLORS}–${GAME_COLOR_COUNT - 1}) your account has unlocked.`,
    );
  }
  return chosen;
}

interface AcceptState {
  gameId: number;
  name: string;
  url: string;
  color: number | null;
  /** The account the plan checked and the gate bound (its GameFeed id). */
  account: string;
  join?: JoinContext;
}

const POLICY_REPORTED_NOTE =
  "An invitation is the owner's choice, so a joining-policy break is reported here, never refused: confirming " +
  'accepts the game whatever `policy` says.';

export function registerAcceptInviteTool(server: McpServer, ctx: LiveContext): void {
  defineGatedWrite(
    server,
    {
      title: 'Accept a war.app game invitation',
      _meta: mintMeta('change', ['accept invitation', 'accept invite', 'join invited game', 'game invite']),
    },
    {
      name: 'warapp_accept_invite',
      description:
        'Accept an invitation to a war.app (Warzone) game: a game warapp_my_games lists with your seat Invited ' +
        "(war.app's AcceptGame, the lobby's Join button for an invited seat; read from the client bundle, UNVERIFIED " +
        "live). The game is re-read from your games list first and refused unless your seat is still Invited; mod " +
        'games are refused (a mod can hook the accept), and a coin entry fee unless accept_entry_fee. The preview ' +
        "shows the game as warapp_list_open_games does and `policy`: the joining policy warapp_join_game applies (no " +
        'Commerce, mods or custom scenarios; a cheap neutral; at most four seats; a boot time of at least 12 hours; no ' +
        'lottery; no Local Deployment, Commanders, No-Split, army cap, Multi-Attack or non-default kill rates; at most ' +
        "15 games at once; no negative bonus) — each rule the game breaks is reported, never refused: an invitation " +
        "is the owner's choice. It accepts with your preferred colour, else your secondary, else a free standard " +
        "colour (or the color you pass); none when the host locked your colour in. Reported `accepted` only once " +
        'GameFeed or your games list shows you seated. Decline an invitation with warapp_leave_game.' +
        `${noBrowserNote(ctx.hosted)} ${CONFIRM_INJECTION_RULE}`,
      annotations: toolAnnotations({
        title: 'Accept a war.app game invitation',
        readOnly: false,
        destructive: true,
        idempotent: false,
        openWorld: true,
      }),
      inputSchema: z.object({
        game_id: gameIdArg,
        accept_entry_fee: z.boolean().optional().describe('Allow paying a coin entry fee (default false: only free games).'),
        color: z
          .number()
          .int()
          .min(0)
          .max(GAME_COLOR_COUNT - 1)
          .optional()
          .describe(
            `The colour to play as: a war.app colour index (0–${STANDARD_COLORS - 1} are the standard colours). ` +
              'Default: your preferred colour, else your secondary, else the first standard colour no player has. ' +
              'Refused when the host locked your colour in.',
          ),
      }),
      async plan({ game_id, accept_entry_fee, color: requested }) {
        const gameId = parseGameId(game_id);
        const me = await ctx.myIdentity({ fresh: true });
        if (me === undefined) throw accountUnknown(ctx);
        const { token, inGameId: myId } = me;
        const infos = await myGameInfos(ctx);
        const record = infoOf(infos, gameId);
        const read = record ? openGameOf(record) : undefined;
        if (!record || !read) {
          refuse(
            `Game ${gameId} is not in your war.app games list, so there is no invitation to accept.`,
            'warapp_my_games lists the games you are invited to (your seat Invited).',
          );
        }
        const seat = seatIn(record, myId);
        if (!seat) refuse(`You are not a player in game ${gameId}, so there is no invitation to accept.`, 'Check the game id with warapp_my_games.');
        if (seat.state !== 'Invited') {
          refuse(
            holdsSeat(seat.state)
              ? `You have already accepted game ${gameId} (your seat is ${seat.state}).`
              : `Your invitation to game ${gameId} is no longer open (your seat is ${seat.state}).`,
            'warapp_my_games shows your seat in each game.',
          );
        }
        if (read.game.rules.includes('Mods')) {
          refuse(`Game ${gameId} uses mods, which can hook the accept in ways this tool cannot reproduce.`, 'Accept it from war.app instead.');
        }
        if (read.game.entryFeeCoins > 0 && accept_entry_fee !== true) {
          refuse(`Game ${gameId} costs ${read.game.entryFeeCoins} coins to join.`, 'Pass accept_entry_fee: true to pay it.');
        }
        const { color, source } = await inviteColor(ctx, requested, seat.colorLocked === true, read.lobby, gameId);
        const screened = await lobbyScreen(ctx, gameId);
        const [game] = (await markLotteries(ctx, [read.game])) as [OpenGame];
        let attended: number | undefined;
        try {
          attended = attendedGames(infos.map(gameOf), myId);
        } catch {
          attended = undefined;
        }
        const account: JoinAccount = { attendedGames: attended, negativeBonus: screened.negativeBonus };
        const policy = joiningPolicy(game, screened.screen, account);
        return {
          gate: {
            action: 'warapp.accept_invite',
            summary: `Accept the invitation to war.app game ${gameId} (${game.pace}, ${game.seats} seats)`,
            account: writeAccount(token),
            target: gameId,
            payload: { method: 'AcceptGame', gameId, color },
            willSend: { game: gameId, color: color ?? 'locked by the host' },
            preview: {
              game: {
                id: game.id,
                name: untrustedText(game.name),
                url: game.url,
                pace: game.pace,
                ...(game.bootTime ? { bootTime: game.bootTime } : {}),
                players: game.players,
                openSeats: game.openSeats,
                seats: game.seats,
                teamGame: game.teamGame,
                entryFeeCoins: game.entryFeeCoins,
                prizeCoins: game.prizeCoins,
                rules: game.rules,
                ...(game.lottery !== undefined ? { lottery: game.lottery, lotteryBasis: game.lotteryBasis } : {}),
                plannerGaps: [...game.plannerGaps, ...screened.gaps],
              },
              screen: screened.screen,
              ...(screened.note ? { screenNote: screened.note } : {}),
              policy,
              ...(policy.passes === false ? { policyBreaks: policy.breaks } : {}),
              policyNote: POLICY_REPORTED_NOTE,
              ...(attended !== undefined ? { attendedGames: attended } : {}),
              color: { index: color, source },
              account: String(token),
              note: 'Accepting makes you a player who must take turns until the game ends. AcceptGame is UNVERIFIED live.',
              untrusted: UNTRUSTED_PREVIEW_NOTE,
            },
          },
          state: {
            gameId,
            name: game.name,
            url: game.url,
            color,
            account: String(token),
            join: joinContextLog(game, screened.game, screened.screen, undefined, account),
          } satisfies AcceptState,
        };
      },
      async execute({ gameId, name, url, color, account, join }: AcceptState) {
        await requireApprovedAccount(ctx, account);
        const game = { id: gameId, name: untrustedText(name), url };
        let vacationEnded = false;
        const extra = () => (vacationEnded ? { vacationEnded: true } : {});
        const notShown = () => ({
          status: 'unconfirmed' as const,
          outcome: 'unconfirmed' as const,
          game,
          ...extra(),
          warning:
            'war.app took the accept, but neither GameFeed nor your games list shows you seated yet, so this could ' +
            'not confirm it. Check warapp_my_games shortly.',
        });
        const result = await sendAndVerify({
          send: async () => {
            const env = await ctx.rpc.call('AcceptGame', Method.AcceptGame, (w) => writeAcceptGameParams(w, { gameId, color }));
            vacationEnded = readAcceptGameReturn(env.body) ?? false;
          },
          // "Already in the game": the client treats it as a successful join.
          refused: (e) => {
            if (e.code === ALREADY_JOINED) return 'ignore';
            const wording = joinErrorWording(e);
            return wording ? new WarappServerError(e.code, `${wording} (war.app error ${e.code})`) : undefined;
          },
          unanswered: (failure) => ({
            status: 'unknown' as const,
            outcome: 'unknown' as const,
            game,
            warning: `war.app did not confirm the accept (${failure}), so you may already be seated. Check warapp_my_games before trying again.`,
          }),
          readBack: () => confirmSeated(ctx, gameId),
          unreadable: () => notShown(),
          classify: (seated) => (seated ? { status: 'accepted' as const, outcome: 'confirmed' as const, game, ...extra() } : notShown()),
        });
        if (result.outcome === 'confirmed' && join) await captureJoin(ctx, gameId, Number(account), join);
        return result;
      },
    },
  );
}

/** What the invite-code read shows of the game the code names. */
interface CodeGame extends OpenGame {
  policyBreaks?: string[];
  policyWarnings?: string[];
  /** My seat there (`Invited`: accept it with warapp_accept_invite). */
  mySeat?: string;
}

/** The game `gameId` as the open-games list shows it, from that list, else my games list; undefined when neither has it. */
async function findGame(ctx: LiveContext, gameId: number): Promise<{ game: CodeGame; source: 'open-games' | 'my-games' } | undefined> {
  const bundle = await ctx.bundle();
  let listed: OpenGame | undefined;
  let source: 'open-games' | 'my-games' = 'open-games';
  let seat: string | undefined;
  const myId = await ctx.myInGameId().catch(() => undefined);
  try {
    listed = parseOpenGamesPage(await openGamesPage(ctx), bundle).games.find((g) => g.id === gameId);
  } catch {
    listed = undefined;
  }
  if (!listed && myId !== undefined) {
    try {
      const record = infoOf(await myGameInfos(ctx), gameId);
      if (record) {
        listed = openGameOf(record)?.game;
        seat = seatIn(record, myId)?.state;
        source = 'my-games';
      }
    } catch {
      listed = undefined;
    }
  }
  if (!listed) return undefined;
  const [marked] = (await markLotteries(ctx, [listed])) as [OpenGame];
  const { breaks, warnings } = joiningPolicy(marked, null);
  return {
    game: {
      ...marked,
      ...(breaks.length ? { policyBreaks: breaks } : {}),
      ...(warnings ? { policyWarnings: warnings } : {}),
      ...(seat ? { mySeat: seat } : {}),
    },
    source,
  };
}

const CODE_NOTE =
  "Read with war.app's GetGameByInviteCode (read from the client bundle, UNVERIFIED live). The game is shown as " +
  "warapp_list_open_games shows it when war.app's open-games list or your games list carries it; policyBreaks is " +
  'advisory, and the neutral cost is not checked here. Joining through an invite code is not built: join a listed ' +
  'game with warapp_join_game, accept an invitation with warapp_accept_invite, or open the url in war.app.';

export function registerInviteCodeTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_get_game_by_invite_code',
    {
      title: 'Read a war.app game by invite code',
      description: untrustedDescription(
        "Read the war.app (Warzone) game an invite code names (war.app's GetGameByInviteCode, the client's Game " +
          'Invite Code screen; read from the client bundle, UNVERIFIED live). Returns `found: false` for a code ' +
          "war.app does not know; `gameId: null` while the code's creator has not made the game yet (war.app's " +
          'waiting screen); else the game id, its url, the code\'s player cap (`maxPlayers`) and, when war.app\'s ' +
          'open-games list or your games list carries the game, `game` as warapp_list_open_games shows it (pace, boot ' +
          'time, seats, team game, entry fee, cards, rules, plannerGaps, lottery, policyBreaks, policyWarnings) with ' +
          '`source` saying which list, and `mySeat` when you are in it (Invited: accept with warapp_accept_invite). ' +
          `Joining through a code is not built.${noBrowserNote(ctx.hosted)} Read-only.`,
      ),
      _meta: lookupMeta(['invite code', 'game code', 'game invite code', 'join by code']),
      annotations: readAnnotations('Read a war.app game by invite code'),
      inputSchema: z.object({
        code: z
          .string()
          .trim()
          .min(1)
          .max(MAX_INVITE_CODE_LENGTH)
          // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing control characters is the point.
          .regex(/^[^\u0000-\u001f\u007f]+$/, 'no control characters')
          .describe('The invite code, as war.app gave it.'),
      }),
    },
    async ({ code }) => {
      let read: GameInviteCode | undefined;
      try {
        const env = await ctx.rpc.call('GetGameByInviteCode', Method.GetGameByInviteCode, (w) => writeGetGameByInviteCodeParams(w, code));
        read = readGameInviteCode(await ctx.bundle(), env.body);
      } catch (e) {
        if (e instanceof WarappServerError && e.code === INVITE_CODE_NOT_FOUND) {
          return respond(undefined, ['compact'], () => ({ found: false, reason: 'war.app does not know this invite code ("Invalid code!").' }));
        }
        throw e;
      }
      if (!read) {
        return respond(undefined, ['compact'], () => ({ found: false, reason: 'war.app answered with no invite-code record.' }));
      }
      const base = { found: true, code: untrustedText(read.code ?? code), gameId: read.gameId, maxPlayers: read.maxPlayers };
      if (read.gameId === null) {
        return respond(undefined, ['compact'], () => ({
          ...base,
          game: null,
          waiting: "The code's creator has not made its game yet (war.app shows a waiting screen); read it again later.",
        }));
      }
      const url = `https://war.app/MultiPlayer?GameID=${read.gameId}`;
      const found = await findGame(ctx, read.gameId);
      return respond(undefined, ['compact'], () => ({
        ...base,
        url,
        ...(found
          ? { game: found.game, source: found.source }
          : { game: null, gameNote: "Neither war.app's open-games list nor your games list carries this game, so its settings were not read." }),
        codeNote: CODE_NOTE,
      }));
    },
  );
}
