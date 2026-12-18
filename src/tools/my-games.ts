// warapp_my_games: the signed-in account's games through the web client's
// GetMyGames, with which ones are waiting on me — the group's canonical
// "what's new" tool, so it also answers `view: 'brief'`.
//
// The whole list (#260): the client's default filters (`Default`, 10 games) are the dashboard's
// short list, so every caller asks `All` with a count, widened while war.app fills it
// (MY_GAMES_WINDOWS). The client itself never pages GetMyGames (its writer sends the int32 after
// the filters as a constant 0, and the one other list it asks takes `count` 100), so a wider
// count is how the whole list is read. UNVERIFIED live: that `All` lists lobbies and finished
// games together and that the server honours a count above 10.
import { mailSignal } from '../mail.js';
import { untrustedEnvelope, type EnvSource } from '@chrischall/mcp-utils';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { anyUnreadChat, BOOT_NOTE, briefGameLine, gameStateName, isFinished, readMyGames, summarizeMyGames, type MyGame, type RawMyGame } from '../my-games.js';
import { readOutlookLog, type OutlookLog } from '../outlook-log.js';
import { loggedHopeless, SURRENDER_TURNS, SURRENDER_TURNS_AI } from '../analysis/outlook.js';
import { dropGameNotes, notePreview, readGameNote } from '../game-note-store.js';
import { Method, MY_GAMES_DEFAULT_SORT, MyGamesFilterType, writeGetMyGamesParams, type MyGamesFilters } from '../protocol/methods.js';
import { readAnnotations, respond, untrustedDescription, untrustedText, WARAPP_UNTRUSTED_NOTE } from './common.js';
import { canonicalMeta } from './hints.js';
import { picksReader, type LiveContext } from './live-context.js';
import { holdsSeat, playerStateName } from '../player-states.js';
import { collectedOf, gameStanding, sweepFinished } from './end-of-game.js';
import { accountUnknown } from './write-kit.js';
import { SURRENDER_MEMO_TTL_MS, type GameFacts } from './game-facts.js';
import { rememberPace } from './pace.js';
import { endVotesOf, pendingSurrenders, surrenderOwed, teamSurrenderOf, type DetailsSeat } from '../surrender-pending.js';
import { readDetailsSeats, SURRENDER_PENDING_NOTE, surrenderMayBePending, type PendingSurrenderView } from './surrender-pending.js';

const VIEWS = ['compact', 'brief', 'triage'] as const;

/** #791: the unread channels of a game in the list, in a fixed order (empty when none, or the flags did not read). */
export const unreadChannels = (g: Pick<MyGame, 'unreadChat'>): string[] => {
  const u = g.unreadChat;
  return u ? (['private', 'team', 'group', 'public'] as const).filter((c) => u[c]) : [];
};

/** #986: why the outlook's strongest estimate may differ from the planner's figure for the same opponent. */
export const OUTLOOK_CALIBRATION_NOTE =
  "the outlook's own calibration: tracked ÷ its band's estimate ÷ truth, undamped (capped at what it could earn); opponents[].estimate damps the same factor (#568), so it reads lower";

/**
 * #791: what the last plan this server stored for a game said (the outlook log's newest turn, figures only): my income
 * against the strongest opponent side's by estimate, and the surrender line while under it. `undefined` without one.
 */
export function storedPlanOf(log: OutlookLog | undefined): Record<string, unknown> | undefined {
  const latest = log?.latest;
  if (!log || !latest || typeof latest.turn !== 'number') return undefined;
  const t = log.turns[String(latest.turn)];
  const out: Record<string, unknown> = {};
  if (t?.income) {
    const i = t.income;
    out.plan = {
      turn: latest.turn,
      myIncome: i.mine,
      strongest: {
        estimate: i.estimate,
        low: i.low,
        high: i.high,
        calibrated: i.calibrated,
        // #986: the basis, and that it is not opponents[].estimate (the planner damps the same factor).
        ...(i.calibration ? { calibration: { ...i.calibration }, calibrationNote: OUTLOOK_CALIBRATION_NOTE } : {}),
      },
    };
  } else if (t?.figures) {
    // Before #436 the log kept only the incomes in view.
    out.plan = { turn: latest.turn, myIncome: t.figures.mine.income, strongest: t.figures.strongest ? { inView: t.figures.strongest.income } : null };
  }
  if (latest.surrenderLine)
    out.surrenderLine = { crossed: latest.surrenderLine.crossed, turnsBelow: latest.surrenderLine.turnsBelow, ...(latest.surrenderLine.thin ? { thin: true } : {}), ...turnsAIReason(latest.surrenderLine) };
  // #1113: what my seat becomes if I surrender; a log that kept none beside its line says unknown, never neutral.
  if (latest.surrenderBecomes || latest.surrenderLine) out.surrenderBecomes = latest.surrenderBecomes ?? 'unknown';
  return Object.keys(out).length ? out : undefined;
}

/**
 * #852: the compact outlook of a game's newest planned turn — its state and lean, then {@link storedPlanOf}'s my income
 * against the strongest side's estimate (low–high), and the surrender line (advice only) with the turns it needs and its
 * level. One function for warapp_turn_queue (from the log on disk) and warapp_plan_turn's `structured` answer (from the
 * outlook just made, `outlookLogFrom`), so the two never differ. `undefined` without a latest outlook.
 */
export function compactOutlookOf(log: OutlookLog | undefined): Record<string, unknown> | undefined {
  const latest = log?.latest;
  const stored = storedPlanOf(log);
  if (!latest && !stored) return undefined;
  const line = latest?.surrenderLine;
  const hopeless = latest ? compactHopelessOf(log!.turns[String(latest.turn)]?.hopeless, latest.hopeless) : undefined;
  return {
    ...(latest ? { state: latest.state, ...(latest.lean ? { lean: latest.lean } : {}) } : {}),
    ...(stored ?? {}),
    ...(line
      ? { surrenderLine: { crossed: line.crossed, turnsBelow: line.turnsBelow, needed: SURRENDER_TURNS, line: line.line, ...(line.thin ? { thin: true } : {}), ...turnsAIReason(line) } }
      : {}),
    ...(hopeless ? { hopeless } : {}),
    // #1089: how sure that plan was of which opponent leads on income (free-for-alls).
    ...(latest?.leader ? { leader: latest.leader.tier } : {}),
  };
}

/** #1113: the reason a line never crosses or a streak is never met, when the log kept it. */
const turnsAIReason = (x: { reason?: unknown }): { reason?: typeof SURRENDER_TURNS_AI } =>
  x.reason === SURRENDER_TURNS_AI ? { reason: SURRENDER_TURNS_AI } : {};

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * #984: the newest turn's hopeless check (advice only), every turn it was made, not only once the 2/3 line crossed: my
 * side against the strongest side, the ratio, the read, whether below half, and the streak with the turns it needs and
 * whether it is met (`allied`: an active ally in the game, never a go). Ids and figures only; a bad entry is left out.
 */
export function compactHopelessOf(check: unknown, streak: unknown): Record<string, unknown> | undefined {
  const c = loggedHopeless(check);
  if (!c || typeof check !== 'object' || check === null) return undefined;
  const { mySide, theirSide, ratio } = check as Record<string, unknown>;
  if (!finite(mySide) || !finite(theirSide)) return undefined;
  const s = typeof streak === 'object' && streak !== null ? (streak as Record<string, unknown>) : undefined;
  const allied = Array.isArray(s?.allied) ? s.allied.filter(finite) : [];
  return {
    mySide,
    theirSide,
    ratio: finite(ratio) ? ratio : null,
    read: c.read,
    below: c.below,
    ...(s && finite(s.streak) && finite(s.needed)
      ? { streak: s.streak, needed: s.needed, met: s.hopeless === true, ...turnsAIReason(s), ...(allied.length ? { allied } : {}) }
      : {}),
  };
}

/** #791: one short triage row of a game, no names: what a caller choosing which game to open next needs. */
export function triageRow(
  g: MyGame & { surrenderPending: PendingSurrenderView[] | null },
  stored?: Record<string, unknown>,
  note?: string,
  ownerApproves?: boolean,
): Record<string, unknown> {
  const unread = unreadChannels(g);
  const left = g.boot?.leftMinutes;
  // #990: a game my seat has left: its stored plan is from before I left (`stale`), and nothing acts on its surrender line.
  if (g.out && stored) {
    const { surrenderLine: _line, surrenderBecomes: _becomes, plan, ...rest } = stored;
    stored = { ...rest, ...(plan && typeof plan === 'object' ? { plan: { ...(plan as Record<string, unknown>), stale: true } } : {}) };
  }
  return {
    id: g.id,
    turn: g.turn,
    ...(g.state !== 'Playing' ? { state: g.state } : {}),
    ...(g.out ? { out: g.out } : {}),
    // #1088: a lobby, a game my seat has left, or one that is over says so; a game I play in needs no word.
    ...(g.phase !== 'playing' ? { phase: g.phase } : {}),
    ...(g.ended ? { ended: g.ended } : {}),
    ...(g.waitingOnYou ? { waiting: true } : {}),
    ...(surrenderOwed(g.surrenderPending) ? { surrenderOwed: true } : {}),
    ...(left !== undefined && left !== null ? { bootMinutes: left, ...(g.boot?.soon ? { bootSoon: true } : {}) } : {}),
    left: g.players.filter((p) => p.state === 'Playing').length,
    ...(unread.length ? { unread } : {}),
    ...(stored ?? {}),
    ...(note ? { note: notePreview(note) } : {}),
    ...(ownerApproves ? { ownerApproves: true } : {}),
  };
}

/**
 * #1088: each ended game's `ended.collected` — its history and end-of-game stats kept on this machine — from this server's
 * state alone (no request); left as it is without a data directory or the account.
 */
export async function withCollected(games: MyGame[], dataDir: string | undefined, env: EnvSource, me: number | undefined): Promise<MyGame[]> {
  if (!dataDir || me === undefined || !games.some((g) => g.ended)) return games;
  return Promise.all(
    games.map(async (g) =>
      g.ended ? { ...g, ended: { ...g.ended, collected: collectedOf(await gameStanding({ dataDir, env }, me, g.id)) } } : g,
    ),
  );
}

/** The note the triage view carries. */
export const TRIAGE_NOTE =
  'One row per game: turn; waiting (your turn); surrenderOwed (a surrender waits on your acceptance); bootMinutes (your time ' +
  'left while the turn waits on you; bootSoon: close to a boot); left (players still playing); unread (the chat channels war.app ' +
  'flags unread: flags, not counts; warapp_chat_inbox reads them); plan (from the last turn this server planned for the game, kept ' +
  "on this machine: its turn, your income and the strongest opponent side's estimate with its range) and surrenderLine (on that " +
  'plan, under the advice-only surrender line: crossed, turns below, thin: a thin read, not judged; reason `surrender-turns-ai`: an AI takes the seat, so it never crosses — ' +
  'never surrender there) and surrenderBecomes (#1113, on that plan: what your seat becomes if you surrender, AI, neutral or ' +
  'unknown when the setting was not reported); note (the first 80 characters of your own strategy note ' +
  'for the game, warapp_set_game_note; warapp_plan_turn shows it whole); out (#990: my seat has left the game — its state; ' +
  'listed only with include_out, last, its plan `stale` and no surrenderLine); phase (#1088, when not `playing`: `lobby`, `out` — ' +
  'my seat has left while the others play on — or `ended`, with `ended.closed` and `ended.collected`). A field left out: none, or nothing stored.';

/** #791: whether a game passes `waiting_only` / `unread_only` (both given: either). No filter: every game. */
function passes(waiting: boolean, unread: boolean, waitingOnly?: boolean, unreadOnly?: boolean): boolean {
  if (!waitingOnly && !unreadOnly) return true;
  return (waitingOnly === true && waiting) || (unreadOnly === true && unread);
}

/** The note line a brief answer ends with when the list may be partial (a `-- ` line is never a game). */
const partialLine = (listed: number) =>
  `-- the list may be partial: war.app returned ${listed} games, the most this server asks for`;

function briefResult(games: readonly MyGame[], partialOf?: number, mailFlagged?: boolean | null): CallToolResult {
  const lines = games.length ? games.map(briefGameLine) : ['-- none'];
  if (partialOf !== undefined) lines.push(partialLine(partialOf));
  // #629: war.app's unread-mail check, from the list's own replies.
  if (mailFlagged === true) lines.push('-- war.app flags unread mail or notifications: read them with warapp_mail_inbox');
  return { content: [{ type: 'text', text: JSON.stringify(untrustedEnvelope(lines, { note: WARAPP_UNTRUSTED_NOTE })) }] };
}

/**
 * The counts GetMyGames is asked for, in turn (#260): a reply that fills its count may have left games out,
 * so the list is asked again with the next; one that fills the last is reported as possibly partial.
 */
export const MY_GAMES_WINDOWS: readonly number[] = [100, 400, 1600];

/** The game list GetMyGames gave, and whether games may be missing from it. */
export interface MyGamesList<T = RawMyGame> {
  games: T[];
  /** The last reply filled its count (or a wider read failed): games may be missing. */
  partial: boolean;
  /** GetMyGames requests made. */
  requests: number;
}

/**
 * Every game of the account through `read` (one GetMyGames request with these filters): `All` (lobbies, games
 * being picked or played, finished games), asked with each count of `windows` in turn until a reply does not
 * fill it. A failed first read throws; a failed wider read keeps the last list, as partial.
 */
export async function listMyGames<T = RawMyGame>(
  read: (filters: MyGamesFilters) => Promise<T[]>,
  windows: readonly number[] = MY_GAMES_WINDOWS,
): Promise<MyGamesList<T>> {
  let games: T[] = [];
  let requests = 0;
  for (const count of windows) {
    const filters = { filterType: MyGamesFilterType.All, count, sort: MY_GAMES_DEFAULT_SORT };
    requests++;
    if (requests === 1) games = await read(filters);
    else {
      try {
        games = await read(filters);
      } catch {
        return { games, partial: true, requests };
      }
    }
    if (games.length < count) return { games, partial: false, requests };
  }
  return { games, partial: true, requests };
}

/** The signed-in account's in-game id; refuses when it cannot be read. */
async function myInGameId(ctx: LiveContext): Promise<number> {
  const me = await ctx.myInGameId();
  if (me === undefined) {
    throw accountUnknown(ctx, 'its games cannot be listed');
  }
  return me;
}

/** The signed-in account's in-game id and every game of its, through GetMyGames ({@link listMyGames}). */
export async function fetchMyGames(ctx: LiveContext): Promise<{ me: number } & MyGamesList> {
  const read = async (filters: MyGamesFilters) => {
    const env = await ctx.rpc.call('GetMyGames', Method.GetMyGames, (w) => writeGetMyGamesParams(w, filters));
    return readMyGames(await ctx.bundle(), env.body);
  };
  const [me, list] = await Promise.all([myInGameId(ctx), listMyGames(read)]);
  // Pace: keep the boot clocks for warapp_session_status (no request of its own), also when the turn queue's derived context reads the list.
  rememberPace(ctx.origin ?? ctx, summarizeMyGames(list.games, me), Date.now());
  return { me, ...list };
}

/** #317: the most games whose details one call reads for a pending surrender (the rest are `null`). */
export const MAX_SURRENDER_READS = 20;
/** Details read at once. */
const SURRENDER_READ_BATCH = 4;

/**
 * #317: each game's pending surrenders, by game id: read for a game being played or picked where my seat
 * still plays (at most {@link MAX_SURRENDER_READS}, war.app's order; `null` when unreadable, and absent —
 * so `null` — past the bound); every other game is an empty list, read from nothing (#327: a lobby or a
 * finished game has none, and a game I am out of owes none from me).
 * GetMyGames carries no GameFeed id, so `player` is `null`; the name is the list's, untrusted.
 */
export async function myGamesSurrenders(
  ctx: Pick<LiveContext, 'rpc' | 'bundle'>,
  games: readonly RawMyGame[],
  me: number,
  opts: {
    /** #875 item 3: remember each game's seats for {@link SURRENDER_MEMO_TTL_MS} (absent: always read). */
    facts?: GameFacts;
    now?: () => number;
    read?: (ctx: Pick<LiveContext, 'rpc' | 'bundle'>, gameId: number) => Promise<DetailsSeat[] | undefined>;
  } = {},
): Promise<{ byGame: Map<number, PendingSurrenderView[] | null>; votes: Map<number, GameVotes>; skipped: number }> {
  const byGame = new Map<number, PendingSurrenderView[] | null>();
  const votes = new Map<number, GameVotes>();
  const eligible = games.filter((g) => {
    const mine = g.players.find((p) => p.id === me);
    return surrenderMayBePending(gameStateName(g.stateCode), mine ? playerStateName(mine.stateCode) : undefined);
  });
  for (const g of games) if (!eligible.includes(g)) byGame.set(g.id, []);
  const read = eligible.slice(0, MAX_SURRENDER_READS);
  const now = opts.now ?? Date.now;
  const memo = opts.facts?.surrenderSeats;
  // #875 item 3: a fresh read for this account on this turn of the list stands in; a failed read is never kept.
  const seatsOf = async (g: RawMyGame): Promise<readonly DetailsSeat[] | undefined> => {
    const kept = memo?.get(g.id);
    if (kept && kept.me === me && kept.lastTurn === g.lastTurn && now() - kept.at < SURRENDER_MEMO_TTL_MS) return kept.seats;
    const at = now();
    const s = await (opts.read ?? readDetailsSeats)(ctx, g.id);
    if (s && memo) memo.set(g.id, { me, lastTurn: g.lastTurn, at, seats: s });
    return s;
  };
  for (let i = 0; i < read.length; i += SURRENDER_READ_BATCH) {
    const batch = read.slice(i, i + SURRENDER_READ_BATCH);
    const seats = await Promise.all(batch.map((g) => seatsOf(g)));
    batch.forEach((g, j) => {
      const s = seats[j];
      const names = new Map(g.players.map((p) => [p.id, p.name]));
      byGame.set(
        g.id,
        s
          ? pendingSurrenders(s, me).map((p) => ({ ...p, name: names.has(p.inGameId) ? untrustedText(names.get(p.inGameId)) : null }))
          : null,
      );
      if (s) votes.set(g.id, gameVotes(s, me, names));
    });
  }
  return { byGame, votes, skipped: eligible.length - read.length };
}

/** #630/#631: what a game's details show of the team-surrender vote and the votes to end, by in-game id with the list's names. */
export interface GameVotes {
  /** An open team-surrender proposal on my team (absent when none is open or it did not read). */
  teamSurrender?: Record<string, unknown>;
  /** The votes to end the game (absent when no one voted or they did not read). */
  endVotes?: Record<string, unknown>;
}

/** The note `warapp_my_games` carries beside `teamSurrender` / `endVotes`. */
export const VOTES_NOTE =
  'teamSurrender (a team surrender proposed on your team: who proposed, voted yes or no, and who has still to vote; ' +
  'owedByMe true: your vote is awaited — warapp_team_surrender) and endVotes (who voted to end the game and who still ' +
  'plays without voting — warapp_vote_to_end) are read from the same game details, UNVERIFIED live; absent when there is ' +
  'none or they did not read.';

/** {@link GameVotes} from one game's details seats (`me`: my in-game id; `names`: the list's names by in-game id). */
export function gameVotes(seats: readonly DetailsSeat[], me: number, names: ReadonlyMap<number, string>): GameVotes {
  const view = (ids: readonly number[]) => ids.map((id) => ({ inGameId: id, name: names.has(id) ? untrustedText(names.get(id)) : null }));
  const out: GameVotes = {};
  const ts = teamSurrenderOf(seats, me);
  if (ts?.available && ts.open) {
    out.teamSurrender = {
      open: true,
      proposer: view([ts.proposer!])[0],
      yes: view(ts.yes),
      no: view(ts.no),
      waiting: view(ts.waiting),
      myVote: ts.myVote,
      owedByMe: ts.myVote === 'none',
    };
  }
  const ev = endVotesOf(seats, me);
  if (ev?.voted.length) out.endVotes = { voted: view(ev.voted), notYet: view(ev.notYet), myVote: ev.myVote };
  return out;
}

/**
 * The finished games of `me` (in-game id) in a GetMyGames list where its seat was held, newest first: the
 * end-of-game sweep's candidates (#312).
 */
export function finishedGamesOf(games: readonly RawMyGame[], me: number): number[] {
  return games
    .filter((g) => isFinished(g) && g.players.some((p) => p.id === me && holdsSeat(playerStateName(p.stateCode))))
    .map((g) => g.id)
    .sort((a, b) => b - a);
}

/**
 * Also the end-of-game sweep (#312, src/tools/end-of-game.ts): the account's finished games not yet
 * processed get their pass, at most `END_OF_GAME_PER_CALL` per call (`endOfGame` in the compact answer).
 */
export function registerMyGamesTool(server: McpServer, ctx: LiveContext, deps: { env?: EnvSource } = {}): void {
  const env = deps.env ?? process.env;
  server.registerTool(
    'warapp_my_games',
    {
      title: 'List my war.app games and which need me',
      description: untrustedDescription(
        'Your war.app (Warzone) games, games waiting on you first: each with its id, name, state ' +
          '(WaitingForPlayers, DistributingTerritories, Playing, Finished), turn, players (name, state, whether ' +
          'they have committed this turn) and waitingOnYou — true when the game is being played or distributing ' +
          'territories, you are still playing, and you have not committed — and surrenderPending: the surrenders other ' +
          'players asked for that are still pending, each with owedByMe (true: waiting for you to accept it), read from ' +
          'the game details (unverified live; null when not read or unreadable, never "none"; empty without a read ' +
          'for a lobby, a finished game or a game you no longer play in, where none can wait on you); the top-level ' +
          'surrenderPending counts the games where one waits on you, and those games come first too. ' +
          'From the same details read, a team surrender proposed on your team is `teamSurrender` (proposer, yes, no, still to vote, ' +
          '`owedByMe`; act with warapp_team_surrender) and a game someone voted to end carries `endVotes` (voted, not yet, `myVote`; ' +
          'warapp_vote_to_end); both unverified live and absent when there is none. ' +
          'Each game also carries unreadChat, from the game list itself (no extra request): whether war.app shows unread ' +
          'chat per channel (public, team, private, group) and toMe (unread private chat is addressed to you) — flags, ' +
          'not counts; null when they did not read. Games with unread private chat come right after the ones waiting on ' +
          'you, and the top-level unreadPrivateGames counts them; read them with warapp_chat_inbox. ' +
          'The top-level `mail` is war.app\'s unread-mail check from the list\'s own replies (`flagged`: either of its two flags ' +
          'set — war.app does not name which is mail and which the notifications badge; null when no reply carried it; ' +
          'unverified live); read mail with warapp_mail_inbox. ' +
          'A game being played or picked with your seat playing carries `boot` (pace, from the game list: its boot ' +
          'time, your banked time, their sum, and while it waits on you `leftMinutes`, the sum less how long your turn has ' +
          'run, with `soon` under 6 hours in a multi-day game; unverified live). #504: an opening turn (`opening`: picks, or ' +
          'turns 1 to 4, where a missed turn delays the first bonus) is also `soon` with a quarter of that time or less left, ' +
          'and then `openingSoon`: those games come first, soonest first, and `openingBootSoon` counts them; a real-time ' +
          'game (`realTime`) is `soon` only at a quarter or less. `bootSoon` counts the games close to a boot, and brief adds ' +
          '" — boot in …" (" — opening turn, boot in …") to them. ' +
          'Pending surrenders and votes come from each game\'s details, kept up to 60 s between calls (a push for the ' +
          'game or any write of yours reads them again); warapp_accept_surrender always reads fresh. ' +
          'A game your seat has left while it goes on (surrendered, booted, eliminated) carries `out` (your seat\'s state), ' +
          'comes last and is counted in `outGames`; triage leaves it out unless `include_out` (`outLeftOut`). ' +
          '#1088: every game carries `phase`, one of `lobby` (not started), `playing` (in play, my seat still in), `out` ' +
          '(my seat has left while the others play on: nothing waits on me) and `ended` (the game is over), and an ended game ' +
          '`ended`: `closed` (the app\'s My Games no longer shows it; warapp_close_finished_game closes it) and `collected` ' +
          '(its end-of-game pass kept its history and stats on this machine; null when that cannot be told). ' +
          'Finished games are left out unless ' +
          '`include_finished` (`finishedLeftOut` counts them). `listed` is how many games war.app returned and ' +
          '`complete` false (with a `warning`) means the list may be partial. Use the id with the other warapp tools. ' +
          'Each call also gives up to two of your newest 250 finished games not yet processed their end-of-game pass (`endOfGame`: ' +
          'each game\'s history read once from GameFeed and kept name-free for later games; `pending` counts the rest). ' +
          `Read-only.`,
      ),
      _meta: canonicalMeta('whats-new', ['my games', 'warzone', 'whose turn', 'games waiting on me', 'which games need me']),
      annotations: readAnnotations('List my war.app games'),
      inputSchema: z.object({
        view: z
          .enum(VIEWS)
          .optional()
          .describe(
            '"compact" (default): the games as described. "triage": one short row per game, no names (id, turn, waiting, ' +
              'surrenderOwed, bootMinutes/bootSoon, players left, unread channels, and from the last plan this server stored for ' +
              "the game, read from this machine with no war.app request, your income against the strongest opponent's estimate " +
              'and the surrender line, and the first 80 characters of your strategy note (warapp_set_game_note)), from the same reads as compact. "brief": one line per game — game id — name — "turn N" (or the ' +
              'state when not being played) — "waiting on you", "waiting on others", "you are out (<state>), others play on" or ' +
              '"ended" (", closed" once closed), then " — unread private" and ' +
              '" — unread public, team, group" when war.app shows unread chat there, inside the untrusted-data ' +
              'envelope as data: string[]; "-- none" when there are no games, and a last "-- the list may be ' +
              'partial…" line when it may be. Brief reads no game details, so it says nothing of pending surrenders.',
          ),
        include_finished: z
          .boolean()
          .optional()
          .describe('List finished games too (default false: lobbies and games being picked or played).'),
        waiting_only: z
          .boolean()
          .optional()
          .describe(
            'Only the games waiting on you: your turn, or (not in brief, which reads no details) a surrender waiting on your ' +
              'acceptance. With unread_only, a game passing either. Default false; the top-level counts still cover every game ' +
              'and `filteredOut` says how many were left out.',
          ),
        unread_only: z
          .boolean()
          .optional()
          .describe('Only the games where war.app flags unread chat on any channel. With waiting_only, a game passing either. Default false.'),
        include_out: z
          .boolean()
          .optional()
          .describe(
            'Triage only: list the games your seat has left (`out`: surrendered, booted, eliminated) too, last, their stored plan ' +
              'marked `stale`. Default false: left out and counted in `outLeftOut`. The compact view always lists them, last.',
          ),
      }),
    },
    async ({ view, include_finished, waiting_only, unread_only, include_out }) => {
      const { me, games: raw, partial } = await fetchMyGames(ctx);
      // #312: the end-of-game sweep, bounded per call; best effort, never throws.
      const token = ctx.dataDir ? await ctx.myInviteToken().catch(() => undefined) : undefined;
      const sweep =
        token !== undefined ? await sweepFinished({ client: ctx.client, dataDir: ctx.dataDir, env, picks: picksReader(ctx) }, token, finishedGamesOf(raw, me)) : undefined;
      const endOfGame = sweep && (sweep.processed.length || sweep.pending) ? { endOfGame: sweep } : {};
      // #791 item 8: a finished game's strategy note is done with (this server's data only; never throws).
      if (ctx.dataDir && token !== undefined) await dropGameNotes(ctx.dataDir, token, raw.filter(isFinished).map((g) => g.id));
      const kept = include_finished ? raw : raw.filter((g) => !isFinished(g));
      const summary = await withCollected(summarizeMyGames(kept, me), ctx.dataDir, env, token);
      // #629: the unread-mail check war.app piggybacked on the list's replies (no extra request).
      const mail = mailSignal(ctx.rpc.unreadMail);
      if (view === 'brief') {
        const shown = summary.filter((g) => passes(g.waitingOnYou, anyUnreadChat(g.unreadChat ?? undefined), waiting_only, unread_only));
        return briefResult(shown, partial ? raw.length : undefined, mail.flagged);
      }
      const finishedLeftOut = raw.length - kept.length;
      // #317: the surrenders pending in each game (the game details; null: not read or unreadable, never "none";
      // #327: [] without a read where none can wait on me).
      const { byGame, votes, skipped } = await myGamesSurrenders(ctx, kept, me, ctx.gameFacts ? { facts: ctx.gameFacts } : {});
      // #630/#631: an open team-surrender vote and the votes to end ride on the same details read.
      const withSurrenders = summary.map((g) => ({ ...g, surrenderPending: byGame.get(g.id) ?? null, ...(votes.get(g.id) ?? {}) }));
      // A game waiting on my acceptance waits on me too: it goes first with the turns waiting on me.
      const first = (g: (typeof withSurrenders)[number]) => g.waitingOnYou || surrenderOwed(g.surrenderPending);
      const all = [...withSurrenders.filter(first), ...withSurrenders.filter((g) => !first(g))];
      // #791: the filters keep the order; the top-level counts still cover every game.
      const games = all.filter((g) => passes(first(g), anyUnreadChat(g.unreadChat ?? undefined), waiting_only, unread_only));
      const filteredOut = all.length - games.length;
      const unread = all.filter((g) => g.surrenderPending === null && byGame.has(g.id)).length;
      if (view === 'triage') {
        // #990: a game my seat has left needs nothing from me: left out unless asked for.
        const outLeftOut = include_out ? 0 : games.filter((g) => g.out).length;
        const shown = include_out ? games : games.filter((g) => !g.out);
        // #791: the last stored plan per game, from this machine's outlook log as the signed-in account (no request).
        const dir = ctx.dataDir;
        const logs = dir && token !== undefined ? await Promise.all(shown.map((g) => readOutlookLog(dir, g.id, token))) : [];
        // #791 item 8: my own strategy note per game, as the signed-in account (a disk read).
        const notes = dir && token !== undefined ? await Promise.all(shown.map((g) => readGameNote(dir, g.id, token))) : [];
        return respond(undefined, ['compact'], () => ({
          games: shown.map((g, i) => triageRow(g, storedPlanOf(logs[i]), notes[i]?.text, notes[i]?.ownerApproves)),
          count: shown.length,
          ...(filteredOut ? { filteredOut } : {}),
          ...(outLeftOut ? { outLeftOut } : {}),
          waitingOnYou: all.filter((g) => g.waitingOnYou).length,
          unreadGames: all.filter((g) => anyUnreadChat(g.unreadChat ?? undefined)).length,
          surrenderPending: all.filter((g) => surrenderOwed(g.surrenderPending)).length,
          // #808: a game whose details were not read can owe a surrender that no row shows: say so, only then.
          ...(unread || skipped
            ? {
                surrenderNote:
                  [
                    ...(unread ? [`The details of ${unread} game(s) could not be read`] : []),
                    ...(skipped ? [`${skipped} more game(s) were not read (at most ${MAX_SURRENDER_READS} per call)`] : []),
                  ].join('; ') + ': a surrender waiting on your acceptance there shows no surrenderOwed.',
              }
            : {}),
          ...(all.some((g) => g.boot?.soon) ? { bootSoon: all.filter((g) => g.boot?.soon).length } : {}),
          ...(mail.flagged === true ? { mailFlagged: true } : {}),
          listed: raw.length,
          complete: !partial,
          ...endOfGame,
          triageNote: TRIAGE_NOTE,
          ...(partial ? { warning: `The list may be partial: war.app returned ${raw.length} games, the most this server asks for.` } : {}),
        }));
      }
      return respond(undefined, ['compact'], () => ({
        games,
        count: games.length,
        ...(filteredOut ? { filteredOut } : {}),
        // #990: games my seat has left (each marked `out`, listed last).
        ...(all.some((g) => g.out) ? { outGames: all.filter((g) => g.out).length } : {}),
        waitingOnYou: all.filter((g) => g.waitingOnYou).length,
        unreadPrivateGames: all.filter((g) => g.unreadChat?.private === true).length,
        mail,
        // Pace: games close to a boot (boot time plus bank, less my turn so far): under six hours in a multi-day game,
        // and (#504) an opening or real-time turn from a quarter of its time left.
        ...(all.some((g) => g.boot)
          ? {
              bootSoon: all.filter((g) => g.boot?.soon).length,
              ...(all.some((g) => g.boot?.openingSoon) ? { openingBootSoon: all.filter((g) => g.boot?.openingSoon).length } : {}),
              bootNote: BOOT_NOTE,
            }
          : {}),
        surrenderPending: all.filter((g) => surrenderOwed(g.surrenderPending)).length,
        surrenderNote:
          SURRENDER_PENDING_NOTE +
          (unread ? ` The details of ${unread} game(s) could not be read.` : '') +
          (skipped ? ` ${skipped} more game(s) were not read (at most ${MAX_SURRENDER_READS} per call).` : ''),
        ...(all.some((g) => 'teamSurrender' in g || 'endVotes' in g) ? { votesNote: VOTES_NOTE } : {}),
        listed: raw.length,
        ...(finishedLeftOut ? { finishedLeftOut } : {}),
        complete: !partial,
        ...endOfGame,
        ...(partial
          ? {
              warning:
                `The list may be partial: war.app returned ${raw.length} games, the most this server asks for. ` +
                'A game missing here can still be read by id with warapp_get_game.',
            }
          : {}),
      }));
    },
  );
}
