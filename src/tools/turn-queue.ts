// warapp_turn_queue (#816): one read-only call that briefs every game waiting on me, boot-soonest first, so a play loop
// spends one call per tick instead of the game list, a plan per game and a prompt restating each game.
//
// Each brief is built from what the other tools already compute: the game list (warapp_my_games' fetchMyGames: the
// boot clock, the unread flags), my strategy note (src/game-note-store.ts), warapp_plan_turn's own `structured: true`
// answer (`runPlanTurn`, so every side effect of a plan runs as it does for that tool), the outlook log that plan just
// wrote (`storedPlanOf`, as the triage rows read it) and, where war.app flags unread private, team or group chat, the
// unread messages of other players there (readChat + the chat cursor, never marked seen). Bounded: at most `max_games`
// plans per call, one game at a time, each under its own timeout and all under one time budget (the game list and the
// account read included, #829 item 14); a game that fails or times out is a partial result with its reason, never a
// failed call. #829 item 10: a plan past its timeout is stopped — it runs on a context whose war.app reads refuse once
// it is abandoned (runPlanTurn takes no AbortSignal, so a request already sent still finishes, and the local work
// between two requests runs to the next one) — and the chat read has its own timeout, so a slow chat read never
// discards a finished plan. Each brief is cut to MAX_BRIEF_CHARS, saying what was cut. #1048: planning is synchronous,
// so a timer cannot cut a plan short and a long one held up every other call (hosted, a healthcheck past 120 s): the
// plan now yields at checkpoints between its planner runs (src/plan-checkpoint.ts), so the game's timeout fires there
// and the abandoned plan stops at the next one; the queue yields between games and briefs no further game once the
// client cancels the call (`cancelled`); and a brief's plan leaves out the Airlift, Bomb and Blockade plans (up to 20
// more planner runs, never shown in a brief).
import type { McpServer } from '@modelcontextprotocol/server';
import type { EnvSource } from '@chrischall/mcp-utils';
import { z } from 'zod';
import { isFinished, PLAYER_PLAYING, summarizeMyGames, type MyGame, type RawMyGame } from '../my-games.js';
import { readOutlookLog } from '../outlook-log.js';
import { readGameNote } from '../game-note-store.js';
import { readPlayerNote } from '../player-note-store.js';
import { ledgerTruces, readLedger } from '../relations-store.js';
import { TERMINAL_STATUSES } from '../analysis/relations.js';
import { carriesTeam } from '../teams.js';
import { currentCallSignal, McpToolError, withTimeout } from '@chrischall/mcp-utils';
import { isRecord } from '../scalars.js';
import { playersByInGameId } from '../live.js';
import type { Game } from '../normalize.js';
import { readAnnotations, respond, untrustedDescription, untrustedText } from './common.js';
import { mintMeta } from './hints.js';
import { abandonableContext } from './abandonable-context.js';
import type { LiveContext } from './live-context.js';
import { BRIDGE_NOTE } from './live.js';
import { compactOutlookOf, fetchMyGames, unreadChannels } from './my-games.js';
import type { BackgroundJobs, JobHandle } from '../background-jobs.js';
import { backgroundArg, startJob } from './jobs.js';
import { runPlanTurn } from './turn.js';
import { chatMe, chatUnread, readChat, shown } from './chat.js';

/** The most games one call plans (and the default). */
export const MAX_QUEUE_GAMES = 10;
/** The most characters one game's brief takes as JSON (orders asked for with `include_orders` aside). */
export const MAX_BRIEF_CHARS = 2048;
/** The most rows each list of a brief keeps before it is cut further. */
export const QUEUE_LIST_MAX = 5;
/** The most unread diplomacy messages a brief shows, and the characters each keeps. */
export const MAX_DIPLOMACY_MESSAGES = 3;
export const DIPLOMACY_TEXT_MAX = 200;
/** The characters of my strategy note a brief keeps (the whole note is in warapp_plan_turn). */
export const QUEUE_NOTE_MAX = 600;
/** Defaults (seconds): one game's plan, its chat read (never past the plan's), and the whole call. */
export const QUEUE_GAME_TIMEOUT_S = 30;
export const QUEUE_CHAT_TIMEOUT_S = 15;
/** One game's plan in a background job, by default. */
export const QUEUE_JOB_GAME_TIMEOUT_S = 120;
export const QUEUE_TIME_BUDGET_S = 45;
/** The strike options a brief keeps (#829 item 9). */
export const QUEUE_STRIKES_MAX = 3;
/**
 * The length of a second, in ms, and the least time the game list and account reads get (real ms: the budget is at
 * least 10 s in use, so it binds only where tests shorten the second); tests change both.
 */
export const turnQueueTiming = { secondMs: 1000, minReadMs: 10_000 };

const PICKS_STATE = 'DistributingTerritories';

/** What `queueOrder` sorts on. */
interface Orderable {
  id: number;
  turn: number | null;
  boot?: { leftMinutes: number | null; opening?: true } | undefined;
}

/** The queue's order: the least boot time left first (unknown last), then opening turns, then by id. */
export function queueOrder<T extends Orderable>(games: readonly T[]): T[] {
  const left = (g: T) => {
    const m = g.boot?.leftMinutes;
    return m === undefined || m === null ? Number.POSITIVE_INFINITY : m;
  };
  return [...games].sort((a, b) => left(a) - left(b) || Number(b.boot?.opening === true) - Number(a.boot?.opening === true) || a.id - b.id);
}

/** The game's format from the list: teams when two or more teams show, 1v1 with two seats, else ffa. */
function formatOf(raw: RawMyGame | undefined): 'teams' | '1v1' | 'ffa' | null {
  if (!raw) return null;
  const teams = new Set(raw.players.map((p) => p.team).filter((t) => t !== undefined && t >= 0));
  if (teams.size >= 2) return 'teams';
  return raw.players.length === 2 ? '1v1' : 'ffa';
}

type Rec = Record<string, unknown>;
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRecord) : []);
const ref = (v: unknown): string | null => (isRecord(v) && typeof v.id === 'number' ? `${String(v.name ?? v.id)} (${v.id})` : null);

/** warapp_plan_turn's structured answer, compacted: figures and ids, the lists cut to `QUEUE_LIST_MAX`. */
export function compactPlan(s: Rec, includeOrders: boolean): Rec {
  const opponents = arr(s.opponents).map((o) => ({
    id: isRecord(o.player) ? o.player.id : null,
    estimate: o.estimate,
    source: o.source,
    ...(isRecord(o.range) ? { range: [o.range.low, o.range.high] } : {}),
    ...(o.coverage !== undefined ? { coverage: o.coverage } : {}),
    // #986: raised from this tracked figure by past games' calibration (damped; the outlook's is not).
    ...(isRecord(o.calibration) ? { calibratedFrom: o.calibration.from } : {}),
  }));
  // Only the borders that do not hold against the full deploy (or cannot be judged): the ones that need a decision.
  const weak = arr(s.borders).filter((b) => b.holdable !== true);
  const weakBorders = weak.map((b) => ({
    territory: ref(b.territory),
    armies: b.armies,
    opponent: b.opponent,
    short: b.shortVsDeploy,
    holdable: b.holdable,
  }));
  const captures = arr(s.freeCaptures).map((c) => {
    const completes = arr(c.bonuses).filter((b) => b.completes === true).map((b) => ref(b.bonus) ?? ref(b));
    return { territory: ref(c.territory), attackers: c.attackers, from: ref(c.from), ...(completes.length ? { completes } : {}) };
  });
  const holds = arr(s.bonusHolds).map((b) => ({ bonus: ref(b.bonus), value: b.value, status: b.status, holdable: b.holdable }));
  // #829 item 9: the strike options (#815), the figures that decide one; warapp_plan_turn has the sources and the rest.
  const strikes = arr(s.strikes).map((r) => ({
    territory: ref(r.territory),
    owner: r.owner,
    need: r.need,
    needIfReinforced: r.needIfReinforced,
    valuePerArmy: r.valuePerArmy,
    ...(r.eliminates !== undefined ? { eliminates: r.eliminates } : {}),
    // #837 item 1: an unsure strike says so, with how many neighbours the fog hides; a sure one carries neither field.
    ...(r.sure === false ? { sure: false } : {}),
    // #842 item 3: not sure as it stands, but sure with this deploy at one source.
    ...(typeof r.sureWithDeploy === 'number' ? { sureWithDeploy: r.sureWithDeploy } : {}),
    ...(Array.isArray(r.unseen) && r.unseen.length ? { unseen: r.unseen.length } : {}),
  }));
  const strikesMore = Math.max(0, strikes.length - QUEUE_STRIKES_MAX) + (typeof s.strikesMore === 'number' ? s.strikesMore : 0);
  const orders = Array.isArray(s.orders) ? s.orders : [];
  return {
    income: s.income,
    ...(s.cardArmies !== undefined ? { cardArmies: s.cardArmies } : {}),
    nextIncome: s.nextIncome,
    ...(s.nextIncomeLow !== undefined ? { nextIncomeLow: s.nextIncomeLow } : {}),
    ...(isRecord(s.firstMover) && s.firstMover.who !== undefined ? { firstMover: s.firstMover.who } : {}),
    // #1089: who leads the opponents on income, and how sure (free-for-alls); warapp_plan_turn has the proof and the reasons.
    ...(isRecord(s.incomeLeader)
      ? {
          incomeLeader: {
            tier: s.incomeLeader.tier,
            player: s.incomeLeader.player,
            income: s.incomeLeader.income,
            outOfView: isRecord(s.incomeLeader.outOfView) ? s.incomeLeader.outOfView.count : null,
          },
        }
      : {}),
    opponents,
    weakBorders: weakBorders.slice(0, QUEUE_LIST_MAX),
    ...(weakBorders.length > QUEUE_LIST_MAX ? { weakBordersMore: weakBorders.length - QUEUE_LIST_MAX } : {}),
    ...(typeof s.bordersMore === 'number' ? { bordersUnlisted: s.bordersMore } : {}),
    freeCaptures: captures.slice(0, QUEUE_LIST_MAX),
    ...(captures.length > QUEUE_LIST_MAX || typeof s.freeCapturesMore === 'number'
      ? { freeCapturesMore: Math.max(0, captures.length - QUEUE_LIST_MAX) + (typeof s.freeCapturesMore === 'number' ? s.freeCapturesMore : 0) }
      : {}),
    bonusHolds: holds.slice(0, QUEUE_LIST_MAX),
    ...(holds.length > QUEUE_LIST_MAX ? { bonusHoldsMore: holds.length - QUEUE_LIST_MAX } : {}),
    ...(strikes.length ? { strikes: strikes.slice(0, QUEUE_STRIKES_MAX) } : {}),
    ...(strikesMore ? { strikesMore } : {}),
    bonusesAtRisk: arr(s.bonusesAtRisk).map((b) => b.id),
    conceded: Array.isArray(s.conceded) ? s.conceded.length : 0,
    ...(isRecord(s.commander) ? { commander: s.commander } : {}),
    ...(typeof s.cardsNext === 'string' ? { cardsNext: s.cardsNext } : {}),
    ...(typeof s.activeCards === 'string' ? { activeCards: s.activeCards } : {}),
    warnings: s.warnings,
    orders: includeOrders ? orders : orders.length,
  };
}

/** One way a brief is cut: a list (in `plan`, `diplomacy` or `yourNotes`) down to `keep` rows, or the note down to `keep` code points. */
type Cut = { name: string; keep: number } & ({ list: string; in: 'plan' | 'diplomacy' | 'yourNotes'; more: string } | { list?: undefined });

/** The ways a brief is cut, in order, until it fits. */
const CUTS: readonly Cut[] = [
  { name: 'freeCaptures', in: 'plan', list: 'freeCaptures', more: 'freeCapturesMore', keep: 2 },
  { name: 'strikes', in: 'plan', list: 'strikes', more: 'strikesMore', keep: 1 },
  { name: 'bonusHolds', in: 'plan', list: 'bonusHolds', more: 'bonusHoldsMore', keep: 2 },
  { name: 'weakBorders', in: 'plan', list: 'weakBorders', more: 'weakBordersMore', keep: 2 },
  { name: 'diplomacy', in: 'diplomacy', list: 'messages', more: 'more', keep: 1 },
  { name: 'note', keep: 200 },
  { name: 'yourNotes', in: 'yourNotes', list: 'players', more: 'more', keep: 2 },
  { name: 'opponents', in: 'plan', list: 'opponents', more: 'opponentsMore', keep: 2 },
  { name: 'freeCaptures', in: 'plan', list: 'freeCaptures', more: 'freeCapturesMore', keep: 0 },
  { name: 'bonusHolds', in: 'plan', list: 'bonusHolds', more: 'bonusHoldsMore', keep: 0 },
  { name: 'weakBorders', in: 'plan', list: 'weakBorders', more: 'weakBordersMore', keep: 0 },
  { name: 'strikes', in: 'plan', list: 'strikes', more: 'strikesMore', keep: 0 },
  { name: 'diplomacy', in: 'diplomacy', list: 'messages', more: 'more', keep: 0 },
  { name: 'note', keep: 60 },
  { name: 'yourNotes', in: 'yourNotes', list: 'players', more: 'more', keep: 0 },
  { name: 'opponents', in: 'plan', list: 'opponents', more: 'opponentsMore', keep: 0 },
];

/** Apply one cut; false when it had nothing to cut. */
const applyCut = (b: Rec, c: Cut): boolean => (c.list === undefined ? cutNote(b, c.keep) : cutList(b[c.in], c.list, c.more, c.keep));

function cutList(owner: unknown, key: string, moreKey: string, keep: number): boolean {
  if (!isRecord(owner) || !Array.isArray(owner[key]) || (owner[key] as unknown[]).length <= keep) return false;
  const list = owner[key] as unknown[];
  owner[moreKey] = (typeof owner[moreKey] === 'number' ? (owner[moreKey] as number) : 0) + list.length - keep;
  owner[key] = list.slice(0, keep);
  return true;
}

function cutNote(b: Rec, keep: number): boolean {
  const n = b.note;
  if (!isRecord(n) || typeof n.text !== 'string') return false;
  const cps = [...n.text];
  if (cps.length <= keep) return false;
  n.text = `${cps.slice(0, keep).join('')}…`;
  n.cut = (typeof n.cut === 'number' ? n.cut : 0) + cps.length - keep;
  return true;
}

/** `brief` cut until its JSON (orders aside) is at most `max` characters; `cut` names what was cut. */
export function fitBrief(brief: Rec, max = MAX_BRIEF_CHARS): Rec {
  const plan = isRecord(brief.plan) ? brief.plan : undefined;
  const orders = plan && Array.isArray(plan.orders) ? plan.orders : undefined;
  if (plan && orders) plan.orders = orders.length;
  const cut = new Set<string>();
  for (const c of CUTS) {
    if (JSON.stringify(brief).length <= max) break;
    if (applyCut(brief, c)) cut.add(c.name);
  }
  if (cut.size) brief.cut = [...cut];
  if (plan && orders) plan.orders = orders;
  return brief;
}

/** Whether a GameFeed id (a number, so a leading 0 of its check digits is lost) is the player with this in-game id. */
const isSeat = (feedId: number, inGame: number): boolean => {
  const size = 10 ** String(inGame).length;
  return Math.floor(feedId / 100) % size === inGame && feedId < size * 10_000;
};

/**
 * #1117: the opponents and allies of a listed game I keep a private note on, by name (the list has no GameFeed ids), from
 * this machine's cache alone; never the note's text, which warapp_plan_turn's full view and warapp_player_notes show.
 */
async function notedIn(ctx: LiveContext, account: number | undefined, g: RawMyGame | undefined, me: number | undefined): Promise<Rec> {
  const dir = ctx.dataDir;
  if (!g || !dir || account === undefined) return {};
  const myTeam = g.players.find((p) => p.id === me)?.team;
  const others = g.players.filter((p) => p.id !== me && p.stateCode === PLAYER_PLAYING);
  const noted = (await Promise.all(others.map(async (p) => ((await readPlayerNote(dir, account, p.id))?.text ? [p] : [])))).flat();
  if (!noted.length) return {};
  const partners = ledgerTruces(await readLedger(dir, g.id, account)).filter((a) => !TERMINAL_STATUSES.has(a.status) && a.status !== 'proposed-by-me' && a.status !== 'proposed-by-them');
  const isAlly = (p: RawMyGame['players'][number]) => (carriesTeam(myTeam) && p.team === myTeam) || partners.some((a) => isSeat(a.with, p.id));
  const players = noted.slice(0, QUEUE_LIST_MAX).map((p) => ({ name: untrustedText(p.name), side: isAlly(p) ? 'ally' : 'opponent' }));
  return { yourNotes: { players, ...(noted.length > QUEUE_LIST_MAX ? { more: noted.length - QUEUE_LIST_MAX } : {}) } };
}

/** A per-game failure's reason, one line, bounded. */
const reasonOf = (e: unknown): string => {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/\s+/g, ' ').slice(0, 240);
};

class QueueTimeout extends Error {}

/**
 * mcp-utils' `withTimeout` options for a queue read: past the deadline `onTimeout` runs (it stops the work's further
 * requests) and the race rejects with {@link QueueTimeout}. The work's own later rejection is swallowed.
 */
const queueDeadline = (onTimeout: () => void) => ({ onTimeout, error: () => new QueueTimeout() });

/** The unread messages of other players on a game's private, team and group channels (cursor-new, never marked). */
async function readDiplomacy(ctx: LiveContext, feed: Promise<Game>): Promise<Rec> {
  // The plan's own GameFeed read of the game (chat included): one read serves both.
  const game = await feed;
  const me = await chatMe(ctx);
  const read = await readChat(ctx, game, me);
  if (!read) return { unread: 'unreadable' };
  const { fresh } = await chatUnread(ctx, game.id, me, read.lines);
  const byInGame = playersByInGameId(game.players);
  const lines = read.lines
    .map((line, i) => ({ line, i }))
    .filter(({ line, i }) => fresh[i] && line.channel !== 'public' && line.sender !== null && !(me && line.sender === me.inGameId));
  const newest = lines.slice(-MAX_DIPLOMACY_MESSAGES);
  const messages = newest.map(({ line }) => {
    const s = shown(line, true, game.players, byInGame, me);
    return {
      fromId: s.fromId,
      channel: s.channel,
      ...(s.group !== undefined ? { group: s.group } : {}),
      ...(s.toMe ? { toMe: true } : {}),
      turn: s.turn,
      text: untrustedText(line.text, DIPLOMACY_TEXT_MAX),
    };
  });
  return {
    messages,
    ...(lines.length > newest.length ? { more: lines.length - newest.length } : {}),
    ...(read.source === 'gamefeed' ? { source: 'gamefeed' } : {}),
  };
}

/** #1088: at most this many games my seat has left are listed in the queue's `out` (the rest counted in `outMore`). */
export const MAX_OUT_LISTED = 20;

/** #1088: why a game asked for by id is not in the queue. */
export type NotWaitingReason =
  | { phase: 'playing'; reason: 'committed' }
  | { phase: 'lobby' }
  | { phase: 'out'; state: string }
  | { phase: 'ended' }
  | { phase: 'not-listed' };

/**
 * #1088: per game id asked for and not waiting on me, where it stands: in play but committed (or not my turn), a lobby,
 * my seat out (its state) while the others play on, over, or not in the game list at all.
 */
export function notWaitingWhy(ids: readonly number[], summary: readonly MyGame[], rawById: ReadonlyMap<number, RawMyGame>): Record<string, NotWaitingReason> {
  const byId = new Map(summary.map((g) => [g.id, g]));
  const out: Record<string, NotWaitingReason> = {};
  for (const id of ids) {
    const g = byId.get(id);
    if (g?.phase === 'out') out[id] = { phase: 'out', state: g.out ?? 'left' };
    else if (g?.phase === 'lobby') out[id] = { phase: 'lobby' };
    else if (g) out[id] = { phase: 'playing', reason: 'committed' };
    else if (rawById.get(id) && isFinished(rawById.get(id)!)) out[id] = { phase: 'ended' };
    else out[id] = { phase: 'not-listed' };
  }
  return out;
}

/**
 * #1088: the games my seat has left (surrendered, booted, eliminated) while the others play on — never in the queue, so a
 * play loop reading only the queue would otherwise not see that it is out of them. `{}` when there are none.
 */
export function outGamesView(summary: readonly MyGame[]): Record<string, unknown> {
  const gone = summary.filter((g) => g.phase === 'out');
  if (!gone.length) return {};
  return {
    out: gone.slice(0, MAX_OUT_LISTED).map((g) => ({ id: g.id, turn: g.turn, state: g.out ?? 'left' })),
    ...(gone.length > MAX_OUT_LISTED ? { outMore: gone.length - MAX_OUT_LISTED } : {}),
    outNote:
      'Games my seat has left while the others play on (`state`: surrendered, booted, eliminated): no turn of mine comes in them, ' +
      'whoever the game still waits on. warapp_get_game says how (`howLost`).',
  };
}

/** The answer's one-line pointer to {@link QUEUE_NOTE}, which is in the description (owner, 2026-12-04: 1,811 characters, a third of each answer). */
export const QUEUE_NOTE_POINTER = "Each brief's fields are explained in this tool's description (its field guide).";

/** The note the answer carries — as its field guide in the tool's description, the answer holding {@link QUEUE_NOTE_POINTER}. */
export const QUEUE_NOTE =
  'One brief per game waiting on you, the least boot time left first (bootMinutes: boot + bank − your turn so far, ' +
  'UNVERIFIED live), then opening turns. status: planned (plan below), picks (territory picking: warapp_plan_picks), ' +
  'timeout / failed (reason; ask warapp_plan_turn for that game). plan: warapp_plan_turn `structured: true`, compacted — ' +
  'income, nextIncome(+Low), incomeLeader (free-for-alls: the highest income estimate among the opponents; tier: how sure it ' +
  'is the leader, leads, probably or unknown; outOfView: how many have no estimate), opponents (id, estimate, source, range under thin evidence), weakBorders (borders that do not ' +
  'hold against the full deploy, or cannot be judged), freeCaptures, bonusHolds, bonusesAtRisk (ids), conceded (count), ' +
  'warnings (count), orders (a count; include_orders gives them, exactly what warapp_submit_turn takes). Each plan runs as ' +
  'warapp_plan_turn does, side effects included: the board cache, the decision log, the outlook log, the move order and ' +
  'the fog history are written; a plan that timed out may have written some of them before it was stopped. outlook: what that plan logged ' +
  '(state, lean, your income against the strongest side\'s estimate, the advice-only surrender line, surrenderBecomes: what your seat ' +
  'becomes if you surrender — AI: never surrender there — leader: that tier). note: your ' +
  'strategy note (warapp_set_game_note). yourNotes: the opponents and allies (teammates, truce partners) the user keeps a private war.app note on, ' +
  'from this machine\'s cache only (a player whose note was never read here is not named): read it with warapp_player_notes, never quote it to a player. unread: the channels war.app flags; diplomacy: other players\' unread messages ' +
  'there (private, team, group), newest first cut, "unread" by THIS MACHINE\'s chat cursor (warapp_get_chat mark_seen), not ' +
  'war.app\'s read marks, never marked seen; the chat read has its own timeout, so a slow one leaves the plan intact ' +
  '(diplomacy.unread: unreadable). strikes: the strike options (territory, need, needIfReinforced, valuePerArmy, ' +
  `eliminates), at most ${QUEUE_STRIKES_MAX}. cardsNext: one line of the capturing turns to each next card from the pieces held (a ` +
  'capture every turn assumed; pieces UNVERIFIED live; warapp_get_game `cards.pieces` has the figures). A plan past its timeout is stopped: it starts no further war.app request (one already sent ' +
  'finishes). A brief over ' +
  `${MAX_BRIEF_CHARS} characters is cut (\`cut\` names the parts, each list's \`…More\` counts the rest). more: waiting ` +
  'games left for another call (pass them as game_ids). out (#1088): the games my seat has left (surrendered, booted, ' +
  'eliminated) while the others play on — no turn of mine comes there, whoever they wait on. notWaitingWhy: for each ' +
  'game_ids entry not in the queue, its phase (playing and committed, lobby, out with my state, ended, not-listed).';

const queueAnswer = (answer: Rec) => respond(undefined, ['compact'], () => answer);

export function registerTurnQueueTool(server: McpServer, ctx: LiveContext, opts: { env?: EnvSource; jobs?: BackgroundJobs } = {}): void {
  server.registerTool(
    'warapp_turn_queue',
    {
      title: 'Brief every war.app game waiting on me',
      description: untrustedDescription(
        'One call for a play loop: every war.app (Warzone) game waiting on your turn, the least boot time left first, each ' +
          'with a compact brief — id, name, format, turn, boot minutes left, the seconds it took, your strategy note, the plan as data ' +
          "(warapp_plan_turn's structured answer, compacted: incomes, opponents' estimates, weak borders, free captures, " +
          'bonus holds, warnings and orders counts), the outlook that plan logged (state, income against the strongest, ' +
          "surrender line) and other players' unread private, team or group messages where war.app flags them. Bounded: " +
          `at most \`max_games\` plans (default and most ${MAX_QUEUE_GAMES}), one game at a time, each under ` +
          `\`per_game_timeout_seconds\` (default ${QUEUE_GAME_TIMEOUT_S}) and all under \`time_budget_seconds\` (default ` +
          `${QUEUE_TIME_BUDGET_S}, the game list read included); a game that fails or times out carries its reason (a timed-out plan is ` +
          'stopped), the rest are named in `more` (with a cancelled queue, also the game it was planning); the chat read has its own timeout and never discards a finished plan. Each ' +
          `brief stays under ${MAX_BRIEF_CHARS} characters (\`cut\` says what was cut). Each plan runs exactly as ` +
          'warapp_plan_turn does, so it writes what that tool writes (board cache, decision log, outlook log) and nothing ' +
          `to war.app. Read-only on war.app; it never submits orders. Field guide: ${QUEUE_NOTE}`,
      ),
      _meta: mintMeta('whats-new', ['turn queue', 'brief my games', 'what needs my turn', 'plan all my games']),
      annotations: readAnnotations('Brief my waiting war.app games'),
      inputSchema: z.object({
        max_games: z
          .number()
          .int()
          .min(1)
          .max(MAX_QUEUE_GAMES)
          .optional()
          .describe(`The most games planned in this call (default ${MAX_QUEUE_GAMES}); the rest are named in \`more\`.`),
        game_ids: z
          .array(z.number().int().positive())
          .max(50)
          .optional()
          .describe('Only these games (still only those waiting on you), e.g. `more` from the last call.'),
        per_game_timeout_seconds: z
          .number()
          .int()
          .min(5)
          .max(120)
          .optional()
          .describe(`How long one game's plan may take (default ${QUEUE_GAME_TIMEOUT_S}); past it the game is \`timeout\`.`),
        time_budget_seconds: z
          .number()
          .int()
          .min(10)
          .max(600)
          .optional()
          .describe(
            `No new plan starts after this long (default ${QUEUE_TIME_BUDGET_S}: an MCP client may give up on a call after about a minute); ` +
              'the games left go to `more`.',
          ),
        include_orders: z
          .boolean()
          .optional()
          .describe('Give each plan\'s orders (exactly what warapp_submit_turn takes) instead of their count. Default false; the orders do not count toward the size cap.'),
        diplomacy: z
          .boolean()
          .optional()
          .describe('Read the unread private, team and group messages where war.app flags them (one chat read per such game). Default true.'),
        background: backgroundArg('the queue').describe(
          'true: run the queue as a background job and answer at once with its job id; warapp_job_status then shows each brief as it is done. ' +
            `There is no time budget unless you give one, and a game's plan may take ${QUEUE_JOB_GAME_TIMEOUT_S} s by default. Use it with several games on big maps.`,
        ),
      }),
    },
    async ({ background, ...args }) =>
      background && opts.jobs
        ? startJob(opts.jobs, 'turn-queue', args, (job) => runTurnQueue(abandonableContext(ctx, job.signal), opts, args, job))
        : queueAnswer(await runTurnQueue(ctx, opts, args)),
  );
}

/** warapp_turn_queue's arguments, `background` aside. */
interface TurnQueueArgs {
  max_games?: number | undefined;
  game_ids?: number[] | undefined;
  per_game_timeout_seconds?: number | undefined;
  time_budget_seconds?: number | undefined;
  include_orders?: boolean | undefined;
  diplomacy?: boolean | undefined;
}

/**
 * The queue itself, in the call or as a background `job` (#1048): a job reports each brief as it is done, has no time
 * budget of its own (no client is waiting on it) and gives a plan longer.
 */
async function runTurnQueue(ctx: LiveContext, opts: { env?: EnvSource }, args: TurnQueueArgs, job?: JobHandle): Promise<Rec> {
  const { max_games, game_ids, per_game_timeout_seconds, time_budget_seconds, include_orders, diplomacy } = args;
  const second = turnQueueTiming.secondMs;
  const started = Date.now();
  const budgetMs = job && time_budget_seconds === undefined ? Number.POSITIVE_INFINITY : (time_budget_seconds ?? QUEUE_TIME_BUDGET_S) * second;
  const perGameS = per_game_timeout_seconds ?? (job ? QUEUE_JOB_GAME_TIMEOUT_S : QUEUE_GAME_TIMEOUT_S);
  // With no budget given, the reads before the plans keep the default one in a job too (a timer takes no infinite wait).
  const remainingMs = () => Math.max(turnQueueTiming.minReadMs, (time_budget_seconds ?? QUEUE_TIME_BUDGET_S) * second - (Date.now() - started));
  // #829 item 14: the list read is bounded by the budget too; with no list there is nothing to brief.
  const listAbort = new AbortController();
  let listed: Awaited<ReturnType<typeof fetchMyGames>>;
  // #832: the wait is fixed before it starts, so the refusal names what was waited, not the floor left after it.
  const listWaitMs = remainingMs();
  try {
    listed = await withTimeout(fetchMyGames(abandonableContext(ctx, listAbort.signal)), listWaitMs, queueDeadline(() => listAbort.abort()));
  } catch (e) {
    if (!(e instanceof QueueTimeout)) throw e;
    throw new McpToolError(`The game list did not answer within ${Math.round(listWaitMs / second)} s, the time budget: nothing was planned.`, {
      hint: `Call again; a frozen war.app tab stalls bridged reads. ${BRIDGE_NOTE}`,
    });
  }
  const { me, games: raw, partial } = listed;
  const rawById = new Map(raw.map((g) => [g.id, g]));
  const summary = summarizeMyGames(
    raw.filter((g) => !isFinished(g)),
    me,
  );
  const wanted = game_ids ? new Set(game_ids) : undefined;
  const waiting = queueOrder(summary.filter((g) => g.waitingOnYou && (!wanted || wanted.has(g.id))));
  const notWaiting = game_ids ? game_ids.filter((id) => !waiting.some((g) => g.id === id)) : [];
  // #1088: why each asked-for game is not in the queue, and the games my seat has left while the others play on.
  const whyNot = notWaiting.length ? notWaitingWhy(notWaiting, summary, rawById) : undefined;
  const outView = outGamesView(summary);
  // The account read (usually cached by the list read) is bounded too: without it notes and outlooks are not read.
  const tokenAbort = new AbortController();
  const token = ctx.dataDir
    ? await withTimeout(abandonableContext(ctx, tokenAbort.signal).myInviteToken(), remainingMs(), queueDeadline(() => tokenAbort.abort())).catch(() => undefined)
    : undefined;
  const accountWarning = ctx.dataDir && token === undefined ? 'The signed-in account could not be read in time: notes and outlooks are left out.' : undefined;
  const limit = max_games ?? MAX_QUEUE_GAMES;
  const briefs: Rec[] = [];
  const more: number[] = [];
  let outOfTime = false;
  let cancelled = false;
  for (const g of waiting) {
    const plans = briefs.filter((b) => b.status !== 'picks').length;
    if (plans >= limit && g.state !== PICKS_STATE) {
      more.push(g.id);
      continue;
    }
    // The first game is always briefed: a call that answers with nothing is no use, however slow the list read was.
    if (briefs.length > 0 && Date.now() - started >= budgetMs) {
      outOfTime = true;
      more.push(g.id);
      continue;
    }
    // #1048: a turn for the loop between games; a call the client cancelled briefs no further game.
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (currentCallSignal()?.aborted) {
      cancelled = true;
      more.push(g.id);
      continue;
    }
    job?.progress({ done: briefs.length, total: waiting.length, game: g.id });
    const brief = await briefOf(g);
    // The game a cancel stopped is still to plan, not failed; one whose plan finished first keeps its brief.
    if (brief.status !== 'planned' && brief.status !== 'picks' && currentCallSignal()?.aborted) {
      cancelled = true;
      more.push(g.id);
      continue;
    }
    briefs.push(brief);
    // Before the part: that wakes a waiting warapp_job_status, whose count must include this brief.
    job?.progress({ done: briefs.length, total: waiting.length });
    job?.part(brief);
  }

  async function briefOf(g: MyGame): Promise<Rec> {
    const from = Date.now();
    const left = g.boot?.leftMinutes;
    const unread = unreadChannels(g);
    const note = ctx.dataDir && token !== undefined ? await readGameNote(ctx.dataDir, g.id, token) : undefined;
    const base: Rec = {
      id: g.id,
      name: untrustedText(g.name),
      format: formatOf(rawById.get(g.id)),
      turn: g.turn,
      ...(left !== undefined && left !== null ? { bootMinutes: left, ...(g.boot?.soon ? { bootSoon: true } : {}) } : {}),
      ...(g.boot?.opening ? { opening: true } : {}),
      ...(g.boot?.realTime ? { realTime: true } : {}),
      left: g.players.filter((p) => p.state === 'Playing').length,
      ...(unread.length ? { unread } : {}),
      ...(note?.ownerApproves ? { ownerApproves: true } : {}),
      ...(note?.text ? { note: { text: [...note.text].length > QUEUE_NOTE_MAX ? `${[...note.text].slice(0, QUEUE_NOTE_MAX).join('')}…` : note.text, turn: note.turn } } : {}),
    };
    Object.assign(base, await notedIn(ctx, token, rawById.get(g.id), me));
    if (isRecord(base.note) && note && [...note.text].length > QUEUE_NOTE_MAX) base.note.cut = [...note.text].length - QUEUE_NOTE_MAX;
    if (g.state === PICKS_STATE) return { ...base, status: 'picks', reason: 'Territories are being picked: warapp_plan_picks, then warapp_submit_picks.' };
    /** The brief, with how long the game took: its reads, its plan and its chat. */
    const finished = (rest: Rec) => fitBrief({ ...base, seconds: Math.round((Date.now() - from) / 100) / 10, ...rest });
    const remaining = Math.max(5 * second, budgetMs - (Date.now() - started));
    const timeoutMs = Math.min(perGameS * second, remaining);
    const chatMs = Math.min(QUEUE_CHAT_TIMEOUT_S * second, timeoutMs);
    const readsChat = diplomacy !== false && unread.some((c) => c !== 'public');
    // #829 item 10: the plan and the chat read run side by side, each under its own timeout and each stopped past it.
    const planAbort = new AbortController();
    const chatAbort = new AbortController();
    const planCtx = abandonableContext(ctx, planAbort.signal);
    // The game is read once, as warapp_plan_turn reads it (settings and chat, with the map), and shared by the plan
    // and the chat read. Stopped with the plan; a chat read past its own timeout just stops waiting for it.
    const feed = readsChat ? planCtx.client.getGame(g.id, { settings: true, chat: true }) : undefined;
    feed?.catch(() => {});
    const chat: Promise<Rec | undefined> = readsChat && feed
      ? withTimeout(readDiplomacy(abandonableContext(ctx, chatAbort.signal), feed), chatMs, queueDeadline(() => chatAbort.abort())).catch((e: unknown) => ({
          unread: 'unreadable',
          reason: e instanceof QueueTimeout ? `The chat read took longer than ${Math.round(chatMs / second)} s and was stopped.` : reasonOf(e),
        }))
      : Promise.resolve(undefined);
    let planResult: Awaited<ReturnType<typeof runPlanTurn>>;
    try {
      planResult = await withTimeout(
        // #1048: no card plans (a brief never shows them), and the plan stops at its next checkpoint once abandoned.
        runPlanTurn(planCtx, opts, { game_id: g.id, structured: true }, { ...(feed ? { feed } : {}), myGames: raw, signal: planAbort.signal, cardPlans: false }),
        timeoutMs,
        queueDeadline(() => planAbort.abort()),
      );
    } catch (e) {
      const dipNow = await chat;
      const withDip = dipNow ? { diplomacy: dipNow } : {};
      if (e instanceof QueueTimeout)
        return finished({
          status: 'timeout',
          reason: `The plan took longer than ${Math.round(timeoutMs / second)} s and was stopped: it starts no further war.app request (one already sent finishes, and it may have written some logs).`,
          ...withDip,
        });
      return finished({ status: 'failed', reason: reasonOf(e), ...withDip });
    }
    const dip = await chat;
    const text = (planResult.content as Array<{ type: string; text?: string }>)[0]?.text;
    let structured: Rec | undefined;
    try {
      const parsed: unknown = text ? JSON.parse(text) : undefined;
      structured = isRecord(parsed) ? parsed : undefined;
    } catch {
      structured = undefined;
    }
    if (planResult.isError || !structured)
      return finished({ status: 'failed', reason: reasonOf(text ?? 'warapp_plan_turn gave no answer') });
    // #852: the same compact outlook warapp_plan_turn's structured answer carries (one function).
    const outlook = compactOutlookOf(ctx.dataDir && token !== undefined ? await readOutlookLog(ctx.dataDir, g.id, token) : undefined);
    return finished({
      status: 'planned',
      plan: compactPlan(structured, include_orders === true),
      ...(outlook ? { outlook } : {}),
      ...(dip ? { diplomacy: dip } : {}),
    });
  }

  if (job && !cancelled) job.progress({ done: briefs.length, total: waiting.length });
  return {
    games: briefs,
    count: briefs.length,
    waitingOnYou: summary.filter((g) => g.waitingOnYou).length,
    ...(more.length ? { more } : {}),
    ...(outOfTime ? { outOfTime: true } : {}),
    ...(cancelled ? { cancelled: true } : {}),
    ...(notWaiting.length ? { notWaiting, notWaitingWhy: whyNot } : {}),
    ...outView,
    listed: raw.length,
    complete: !partial,
    queueNote: QUEUE_NOTE_POINTER,
    ...(partial ? { warning: `The list may be partial: war.app returned ${raw.length} games, the most this server asks for.` } : {}),
    ...(accountWarning ? { accountWarning } : {}),
  };
}
