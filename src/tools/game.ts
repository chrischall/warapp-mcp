import type { EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { WarappClient } from '../client.js';
import { leavers, type Game, type GameSettings } from '../normalize.js';
import type { SeatClock } from '../boot-clock.js';
import type { DetailsSeat } from '../surrender-pending.js';
import { callScoped } from './game-refresh.js';
import { isStaticSeat } from '../analysis/static-seats.js';
import { recordFinalResult } from '../outlook-log.js';
import { historyWindow, type HistoryWindow } from '../history-window.js';
import { historyReport, readCachedPlayer } from '../trend.js';
import { currentTurn, gameIdArg, mapSummary, readAnnotations, respond, turnsCompleted, untrustedDescription, viewArg } from './common.js';
import { resolveView } from '@chrischall/mcp-utils';
import type { CardStateRead } from './card-state-view.js';
import { lookupMeta } from './hints.js';
import { lossReport } from './how-lost.js';
import { collectedOf, END_STATS_NOTE, endOfGame, finishedAccount, gameStanding, type EndOfGameResult } from './end-of-game.js';
import { foldFinished, type FinishedFold } from './profile-hook.js';
import { NO_BOOT_MINUTES } from './boot-player.js';
import { leaverClocks } from './leaver-clocks.js';
import { readDecisionLog } from '../decision-log.js';
import { compactTurnOrder, MAX_TURN_ORDER_IDS, turnOrderFor } from './turn-order.js';

const VIEWS = ['compact', 'full', 'raw'] as const;

function settingsDigest(s: GameSettings | undefined): Omit<GameSettings, 'raw'> | null {
  if (!s) return null;
  const { raw: _raw, ...digest } = s;
  return digest;
}

/**
 * At most this many leavers are listed in `warapp_get_game` (a 200-seat game listed every uncommitted seat: 63 KB, past a
 * client's tool-result limit). The soonest boots come first; `omitted` counts the rest, and `waitingOn` still names
 * every human the game waits on.
 */
export const MAX_LEAVERS = 20;

/** Minutes to a player's first boot (automatic or direct), for ordering. */
function soonestBoot(p: { autoBootInMinutes?: number; directBootInMinutes?: number }): number {
  return Math.min(p.autoBootInMinutes ?? Number.POSITIVE_INFINITY, p.directBootInMinutes ?? Number.POSITIVE_INFINITY);
}

/**
 * Above this many seats `warapp_get_game` compact lists only the seats still playing, the first this many in the game's
 * order (my own seat always listed), and counts the rest (`playersOmitted`: by state, and the AIs among them). A
 * 200-seat game listed every seat: 16 KB. `waitingOn` still names every human the game waits on.
 */
export const MAX_LISTED_PLAYERS = 40;

function playerRow(p: Game['players'][number], endRules: Game['endRules']): Record<string, unknown> {
  const row: Record<string, unknown> = { id: p.id, name: p.name, state: p.state ?? null, committed: p.hasCommittedOrders };
  if (p.isAI) row.ai = true;
  if (p.humanTurnedIntoAI) row.turnedIntoAI = true;
  // #971 (#270): out and no AI plays the seat: its armies stand still, and every turn tool reads its land as neutral.
  if (isStaticSeat(p, endRules)) row.staticSeat = true;
  return row;
}

/** `players` (and, past {@link MAX_LISTED_PLAYERS} seats, `playersOmitted`). `me`: the decision log's account, when known. */
function listedPlayers(game: Game, me: number | undefined): Record<string, unknown> {
  if (game.players.length <= MAX_LISTED_PLAYERS) return { players: game.players.map((p) => playerRow(p, game.endRules)) };
  const listed = game.players.filter((p) => p.state === 'Playing').slice(0, MAX_LISTED_PLAYERS);
  const mine = me === undefined ? undefined : game.players.find((p) => p.id === me);
  if (mine && !listed.includes(mine)) listed.push(mine);
  const omitted = game.players.filter((p) => !listed.includes(p));
  const byState: Record<string, number> = {};
  for (const p of omitted) byState[p.state ?? 'unknown'] = (byState[p.state ?? 'unknown'] ?? 0) + 1;
  return {
    players: listed.map((p) => playerRow(p, game.endRules)),
    playersOmitted: {
      count: omitted.length,
      byState,
      ai: omitted.filter((p) => p.isAI).length,
      note:
        `Over ${MAX_LISTED_PLAYERS} seats: only the first ${MAX_LISTED_PLAYERS} still playing are listed (mine too); ` +
        'waitingOn names every human still to commit, and view "full" lists every seat.',
    },
  };
}

/** #1088: my seat's states that keep me in a game: playing, or invited to a lobby. */
const SEAT_IN_STATES: ReadonlySet<string> = new Set(['Playing', 'Invited']);

/** #1088: where a game stands for me (as warapp_my_games' `phase`). */
export type SeatPhase = 'lobby' | 'playing' | 'out' | 'ended';

/**
 * #1088: my seat in `game` (`me`, a GameFeed id): its state and the game's phase for me — `ended` once the game is over,
 * `out` when my seat has left (surrendered, booted, eliminated…) while the others play on, else `lobby` or `playing`.
 * `undefined` when my seat is not known or not in the game.
 */
export function mySeatOf(game: Pick<Game, 'state' | 'players'>, me: number | undefined): { id: number; state: string | null; phase: SeatPhase; note?: string } | undefined {
  if (me === undefined) return undefined;
  const seat = game.players.find((p) => p.id === me);
  if (!seat) return undefined;
  const state = seat.state ?? null;
  if (game.state === 'Finished') return { id: me, state, phase: 'ended' };
  if (state !== null && !SEAT_IN_STATES.has(state))
    return {
      id: me,
      state,
      phase: 'out',
      note:
        `My seat is out (${state}) while the others play on: nothing here waits on me, and \`waitingOn\` names only the ` +
        'players still in. No turn of mine comes in this game.',
    };
  return { id: me, state, phase: game.state === 'WaitingForPlayers' ? 'lobby' : 'playing' };
}

function compact(game: Game, me?: number, clockOf?: (playerId: number) => SeatClock | undefined, clockUnread?: string) {
  const out: Record<string, unknown> = {
    game: {
      id: game.id,
      name: game.name ?? null,
      state: game.state,
      // #130: the turn being played, as every turn tool reports it; the completed count apart.
      turn: currentTurn(game),
      turnsCompleted: turnsCompleted(game),
      created: game.created ?? null,
      lastTurnTime: game.lastTurnTime ?? null,
    },
    ...listedPlayers(game, me),
    // Humans still to commit orders this turn (only meaningful while playing).
    waitingOn:
      game.state === 'Playing'
        ? game.players.filter((p) => p.state === 'Playing' && !p.isAI && !p.hasCommittedOrders).map((p) => p.name)
        : [],
    settings: settingsDigest(game.settings),
    // #178: how the game ends and what a leaver's seat becomes.
    endRules: game.endRules ?? null,
    map: game.map ? mapSummary(game.map) : null,
    boardAvailable: game.standing !== undefined,
  };
  // #178: humans who have not committed, with the time left to each boot (lastTurnTime UNVERIFIED).
  // Only where a boot setting exists: without AutoBoot or DirectBoot nobody is close to a boot, and
  // the list would repeat `waitingOn`.
  const l = leavers(game, Date.now(), clockOf ? { clockOf } : {});
  const booted = l.players
    .filter((p) => p.autoBootInMinutes !== undefined || p.directBootInMinutes !== undefined)
    .sort((a, b) => soonestBoot(a) - soonestBoot(b));
  if (booted.length) {
    // #632: past the direct-boot time the others may boot the player (warapp_boot_player).
    const direct = game.endRules?.directBootMinutes;
    const directOn = direct !== undefined && direct > 0 && direct < NO_BOOT_MINUTES;
    const players = booted.slice(0, MAX_LEAVERS).map(({ playerId, ...rest }) => ({
      id: playerId,
      name: game.players.find((p) => p.id === playerId)?.name ?? null,
      ...rest,
      ...(directOn && rest.directBootInMinutes !== undefined ? { canBootNow: rest.directBootInMinutes === 0 } : {}),
    }));
    out.leavers = {
      players,
      ...(booted.length > MAX_LEAVERS ? { omitted: booted.length - MAX_LEAVERS } : {}),
      unverified: l.unverified,
      ...(clockUnread ? { clockUnread } : {}),
      ...(players.some((p) => p.canBootNow === true)
        ? {
            bootNote:
              'A player with canBootNow true has run past the direct-boot time: any other player still in may boot it with ' +
              'warapp_boot_player (confirm-gated). Banked boot time and vacations are not counted, so war.app may still refuse.',
          }
        : {}),
    };
  }
  // The raw history stays out of compact: it is every board and order of every turn (3.6 MB for a 29-turn game on a
  // 2,000-territory map; a longer one overflows a hosted reply). Compact reports `historyRead`; view "full" carries it.
  if (game.chat !== undefined) out.chat = game.chat;
  return out;
}

/**
 * `dir` is the data directory: a finished game this server planned gets its final result in the
 * outlook log (#178), and its opponent profile is folded into the cross-game stores (B2,
 * docs/PLAN-PROFILES.md; off with `WARAPP_PLAYER_PROFILE=off` in `env`): the per-game file kept while it
 * was played, else, once, its cached boards (#264's backfill), reported as `profileFold`. A finished game
 * the cached account did not win says how (`howLost`, #274, src/tools/how-lost.ts), as does (#283) a game
 * still playing once that account's seat is out. A finished game of mine gets its end-of-game pass once
 * (`endOfGame`, #312, src/tools/end-of-game.ts): the account is the board cache's, else `identity` (the
 * signed-in account).
 */

/**
 * #1088: my GameFeed id in `game`: the decision log's account, else the board cache's, else the signed-in account (one
 * InviteToken read at most, usually cached) — only when that account holds a seat here. Never throws.
 */
async function seatAccount(
  game: Pick<Game, 'id' | 'players'>,
  logged: number | undefined,
  dir: (() => string) | undefined,
  identity: (() => Promise<number | undefined>) | undefined,
): Promise<number | undefined> {
  const seated = (id: number | undefined) => (id !== undefined && game.players.some((p) => p.id === id) ? id : undefined);
  if (seated(logged) !== undefined) return logged;
  const cached = dir ? await readCachedPlayer(dir(), game.id).catch(() => undefined) : undefined;
  if (seated(cached) !== undefined) return cached;
  return seated(identity ? await identity().catch(() => undefined) : undefined);
}

export function registerGameTool(
  server: McpServer,
  client: WarappClient,
  dir?: () => string,
  env?: EnvSource,
  identity?: () => Promise<number | undefined>,
  /** My card state from the live board (src/tools/card-state-view.ts); absent: not read. */
  cards?: (game: Game) => Promise<CardStateRead>,
  /** #860: every mod's settings and public data (src/tools/mod-state.ts); `{}` for a game without mods; absent: not read. */
  mods?: (game: Game) => Promise<Record<string, unknown>>,
  /** #983: the game details' seats (their boot clocks); `undefined` when unread; absent: not read. */
  seats?: (game: Game) => Promise<readonly DetailsSeat[] | undefined>,
): void {
  server.registerTool(
    'warapp_get_game',
    {
      title: 'Get a war.app (Warzone) game',
      description: untrustedDescription(
        'Look up one war.app (Warzone) multiplayer game by id: its state (lobby, distributing, playing, finished), ' +
          'the turn being played (`turn`; `turnsCompleted` counts the finished ones), my seat (`mySeat`, #1088: its state and ' +
          '`phase` — `playing`, `lobby`, `out` when my seat has left (surrendered, booted, eliminated) while the others play on, ' +
          'so nothing waits on me and `waitingOn` names only them, or `ended` with `collected`: its history and stats kept on ' +
          'this machine), the players (`staticSeat`: out, no AI on the seat, its land read as neutral) and who has committed orders (who the game is waiting on; ' +
          `over ${MAX_LISTED_PLAYERS} seats compact lists the first ${MAX_LISTED_PLAYERS} still playing, mine too, and \`playersOmitted\` counts the rest by state, ` +
          '`waitingOn` still naming every human to commit), and a digest of ' +
          'its settings — fog, kill rates, luck, rounding, base income, army cap, enabled cards — plus which map it ' +
          'is on and whether the board is available for warapp_analyze_board; the end-of-game, boot and AI settings ' +
          '(`endRules`) and the humans who have not committed with the time left to each boot (`leavers`, #983: from the turn start and banked time of each player in the game details, one more read, as the Clock dialog of the client works it out — `basis: clock`, with its turn clock and bank left — else from lastTurnTime with the bank not counted, `clockUnread` saying why; when the game boots: ' +
          `${MAX_LEAVERS} at most, the soonest boots first, \`omitted\` counting the rest; ` +
          '`canBootNow` true once past the direct-boot time, when warapp_boot_player may boot them; from ' +
          'lastTurnTime, whose meaning is unverified). Optional game history and chat. ' +
          'A game I lost says how (`howLost`), once finished or, while the others play on, once my seat is out (eliminated, ' +
          'booted or surrendered): a surrender or boot by my state, with the last turn played here and the last logged outlook ' +
          '(its state and `held`, the turns in a row the decision log shows that state on and what came before them; my income and ' +
          'armies against the strongest opponent\'s estimated or tracked income, frontier read and calibrated range when logged, ' +
          'beside its armies in view and the income its land in view pays (`income`: a floor under fog); and the strongest on income ' +
          'when another opponent); an elimination from the boards ' +
          'this server cached while it played — the turn (certain only when it is the newest completed turn), my commander\'s territory ' +
          'that fell with what it held, the attackers that needed and who bordered it (at a commander walk\'s destination, ' +
          'which may instead have fallen before the walk ran), or else my last territories (inferred, never seen). ' +
          'A finished game is folded once into the opponent profiles (`profileFold`; from the turns kept while it was played, ' +
          'else from the boards cached then — a backfill; no other request), as warapp_profile_opponents reads them. ' +
          'A finished game of mine also gets its end-of-game pass once (`endOfGame`: its history read once — one more ' +
          'request — and kept name-free for later games: the outcome, my picks, every player\'s income and bonuses by turn, ' +
          'what stood where my attacks failed, and every player\'s end-of-game screen (`endOfGame.stats`: armies produced, lost ' +
          'and killed, highest income, cards, and the All Graphs series — armies, territories, income, deployed and luck per ' +
          'turn; shown on every later read) — then folded into the opponent profiles, the map\'s record and the lessons ' +
          '(`endOfGame.processed`); a failed read is recorded and not retried, except by a call with ' +
          '`include_history`, which re-runs it from that read and adds the stats to a game processed before them ' +
          '(`backfilled`). To take a finished game off the app\'s My Games use warapp_close_finished_game. ' +
          'While the game is played or picked with a card in play, `cards` is my hand from the live board (one more ' +
          'request): `held` (each card type with `count`), `total`, `maxCardsHold`, and `pieces` (per card in play, the ' +
          'pieces toward the next one, `of` how many make one, `turnsAway` — capturing turns to the next, `guaranteed` and ' +
          '`fastest`, assuming a capture every turn — `firstPlayableTurn`, and `odds` — the chance it completes `within1`/`2`/`3` ' +
          'capturing turns, from a guessed draw model; read by shape, UNVERIFIED live; `null` when unread; `turnsAwayNote` ' +
          'and `oddsNote` say what they assume, or why they are null), and ' +
          '`settings` (each card in play with a `duration`, and Sanctions\' `percentage` — negative raises the target\'s income — ' +
          'with its `effect` and `targets`: opponents, or your side when negative) — a ' +
          'failed read is `cardsUnread`, never an error. #997: `activeCards` lists every card in effect on the board — card, ' +
          '`playedBy`, the `players` a Diplomacy card keeps apart or the Sanctions `target` (GameFeed ids), `fromTurn`/`untilTurn`, ' +
          '`onMe`, and `relied` when the plan acts on it — absent when none. ' +
          'While the game is played and this server kept turns of it, `turnOrder` (#693) says who moves before me: per ' +
          'turn (the last turns read, this one and the next five) the order when known, else `beforeMe`/`afterMe`/`unknown` by ' +
          'player id, each row `known` (read from that turn) or `projected` (Cycle: the order reverses every turn); ' +
          '`perOpponent` for this turn; `firstMover` only when every opponent agrees; Random games project nothing. ' +
          `In compact a list of more than ${MAX_TURN_ORDER_IDS} ids is counted instead (\`unknownCount\`, \`beforeMeCount\`, ` +
          '`afterMeCount`; a known whole `order` stays), and so are opponents not yet read (`perOpponentUnknown`, ' +
          'leaving `perOpponent` the known ones); view "full" lists them all. ' +
          'A game with mods also gets `mods` (#860; two more requests, none without mods): per mod its name, this ' +
          'server\'s note when its source was read (`known`), and its `settings` (the host\'s configuration) and ' +
          '`publicData` as the mod\'s own keys and values, bounded; a failed read is `settingsUnread`/`publicDataUnread`, ' +
          'never an error (UNVERIFIED live). ' +
          'For the map\'s bonuses and chokepoints use warapp_get_map. Read-only.',
      ),
      _meta: lookupMeta(['warzone game', 'war.app game', 'whose turn is it', 'game status']),
      annotations: readAnnotations('Get a war.app game'),
      inputSchema: z.object({
        game_id: gameIdArg,
        include_history: z
          .boolean()
          .optional()
          .describe(
            'Also fetch past turns (GetHistory; war.app documents it for finished games). The result then says ' +
              'whether the history read (`historyRead`: boards, first and last turn, layout) or why not ' +
              '(`historyUnreadable`: reason and the reply\'s top-level key names); the turns themselves only in ' +
              'view "raw", for an analysis of your own, bounded (#709): whole turns, oldest first, while they fit in about 2.5 MB, with ' +
              '`historyWindow` saying which turns came and, when more did not fit, `next` to pass as `history_from`; `history_player` ' +
              'keeps one player\'s orders and `history_boards: false` leaves the boards out. Default false.',
          ),
        include_chat: z.boolean().optional().describe('Also fetch the game chat (GetChat). Default false.'),
        history_from: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe('With include_history in view "raw": the first turn of history to include (default the first; #709).'),
        history_to: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe('With include_history in view "raw": the last turn of history to include (default the last).'),
        history_player: z.coerce
          .number()
          .int()
          .positive()
          .optional()
          .describe('With include_history in view "raw": only this player\'s orders (GameFeed id); the boards stay whole.'),
        history_boards: z
          .boolean()
          .optional()
          .describe('With include_history in view "raw": false leaves out the per-turn boards, the orders alone (default true).'),
        view: viewArg(
          VIEWS,
          'compact (default) keeps the game state and turn, players with committed flags, a settings digest and a map ' +
            'summary; "full" is every normalized field (all settings as sent, the board standing) with the map ' +
            'summarized; "raw" is the whole normalized game including the full map.',
        ),
      }),
    },
    // #983: the mods view and the boot clocks read the same game details: asked once per call.
    callScoped(async ({ game_id, include_history, include_chat, view, history_from, history_to, history_player, history_boards }) => {
      const game = await client.getGame(game_id, {
        settings: true,
        ...(include_history ? { history: true } : {}),
        ...(include_chat ? { chat: true } : {}),
      });
      let fold: FinishedFold | undefined;
      let lost: Record<string, unknown> | undefined;
      let end: EndOfGameResult | undefined;
      let finishedMe: number | undefined;
      if (dir) {
        await recordFinalResult(dir(), game);
        // #274: a game I lost says how, from the boards cached while it was played.
        lost = await lossReport(dir(), game);
        // The first read that shows the game finished folds its opponent profile, or backfills it from
        // the cached boards once (#264; best effort, no request).
        if (game.state === 'Finished') fold = await foldFinished(dir(), env ?? process.env, game);
        // #312: once per finished game of mine, its history read once and kept name-free; an explicit
        // `include_history` re-runs a failed pass from this read.
        if (game.state === 'Finished') {
          const me = await finishedAccount(dir(), env ?? process.env, game.id, identity);
          finishedMe = me;
          end = await endOfGame({ client, dataDir: dir(), env: env ?? process.env }, game.id, me, game, include_history ? { history: game, retry: true } : {});
        }
      }
      const cardRead = cards ? await cards(game) : {};
      const modsRead = mods ? await mods(game) : {};
      // #983: only the compact view lists leavers, so only it pays the details read for their clocks.
      const clocks = resolveView(view, VIEWS) === 'compact' ? await leaverClocks(game, seats) : {};
      // #693: the move order this turn and the next ones, from the turns this server kept (no request). The account is
      // the decision log's own.
      const log = dir && game.state === 'Playing' ? await readDecisionLog(dir(), game.id).catch(() => undefined) : undefined;
      const turnOrder = log ? await turnOrderFor({ dataDir: dir!(), game, me: log.playerId, log }) : undefined;
      // #1088: my seat and where the game stands for me, so a game my seat has left never reads as waiting on others.
      // A finished game's account is the end-of-game pass's (finishedAccount: never read with profiling off, asked at most
      // once per game); only a game still on asks the signed-in account here.
      const seat = mySeatOf(game, finishedMe ?? (await seatAccount(game, log?.playerId, dir, game.state === 'Finished' ? undefined : identity)));
      const collected =
        seat?.phase === 'ended' && dir ? collectedOf(await gameStanding({ dataDir: dir(), env: env ?? process.env }, seat.id, game.id)) : undefined;
      const mySeat = seat ? { mySeat: { ...seat, ...(collected !== undefined ? { collected } : {}) } } : {};
      const folded = {
        ...mySeat,
        ...cardRead,
        ...modsRead,
        ...(turnOrder ? { turnOrder } : {}),
        ...(fold && fold.status !== 'off' ? { profileFold: fold } : {}),
        ...(lost ? { howLost: lost } : {}),
        ...(end && end.status !== 'off' ? { endOfGame: end } : {}),
      };
      // #302: with the history asked for, whether it read, and if not why (key names and counts only).
      const report = include_history ? historyReport(game) : undefined;
      const historyRead = report ? ('read' in report ? { historyRead: report.read } : { historyUnreadable: report.unreadable }) : {};
      // #709: the raw turns bounded to a window a client can read in one message.
      const bounded = (): { game: Game; historyWindow?: HistoryWindow } => {
        if (game.history === undefined) return { game };
        const w = historyWindow(game.history, {
          ...(history_from !== undefined ? { from: history_from } : {}),
          ...(history_to !== undefined ? { to: history_to } : {}),
          // The history names players by in-game id: the GameFeed id less two check digits each end.
          ...(history_player !== undefined ? { player: String(history_player).slice(2, -2) } : {}),
          ...(history_boards === false ? { boards: false } : {}),
        });
        return { game: { ...game, history: w.history }, ...(w.window ? { historyWindow: w.window } : {}) };
      };
      return respond(view, VIEWS, (rung) => {
        // A mega game's unknown turn order is counted, not listed (compactTurnOrder); view "full" keeps it whole.
        if (rung === 'compact') {
          const { game: head, ...rest } = compact(game, log?.playerId, clocks.clockOf, clocks.unread);
          // #1088: my seat right after the game, before the players and `waitingOn`.
          return { game: head, ...mySeat, ...rest, ...folded, ...(turnOrder ? { turnOrder: compactTurnOrder(turnOrder) } : {}), ...historyRead };
        }
        // The history is for the server to store and analyse (the end-of-game pass reads it whole); the model gets its
        // summary (`historyRead`) unless it asks for the turns themselves with view "raw" (owner, 2026-12-01).
        if (rung === 'full') {
          const { history: _h, ...rest } = game;
          // The stats' definitions whole here; the default view keeps a pointer (END_STATS_POINTER).
          const eog = folded.endOfGame;
          const endOfGameFull = eog && 'stats' in eog && eog.stats ? { endOfGame: { ...eog, stats: { ...eog.stats, note: END_STATS_NOTE } } } : {};
          return { game: { ...rest, map: game.map ? mapSummary(game.map) : undefined }, ...folded, ...endOfGameFull, ...historyRead };
        }
        const b = bounded();
        return { game: b.game, ...(b.historyWindow ? { historyWindow: b.historyWindow } : {}) };
      });
    }),
  );
}
