// Turn notifications: wait until one of my games is waiting on me, woken by
// war.app's push socket (src/push/), and list the pushes this process has
// seen. Both are read-only.
import { callerWantsProgress, currentCallSignal, McpToolError, reportProgress, type EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { parseGameId } from '../client.js';
import { activeGameIds, listFingerprint, type RawMyGame } from '../my-games.js';
import type { Game } from '../normalize.js';
import { foldKeptProfile } from './profile-hook.js';
import { endOfGame } from './end-of-game.js';
import type { PushListener } from '../push/listener.js';
import { currentTurn, gameIdArg, readAnnotations, respond, untrustedDescription } from './common.js';
import { lookupMeta, mintMeta } from './hints.js';
import { failureText, FROZEN_TAB_HINT, picksReader, type LiveContext } from './live-context.js';
import { fetchMyGames } from './my-games.js';
import { paceStatus } from './pace.js';
import { requireMe } from './write-kit.js';
import { modsUnknown, readModActivity } from './mod-state.js';
import { graphOf } from './common.js';
import { readBoardHistory, readCachedPlayer } from '../trend.js';
import { sinceLastTurn } from '../analysis/since-last.js';
import type { BoardState } from '../board.js';
import type { GameMap } from '../normalize.js';
import { readGameMapId, readStoredMap } from '../map-store.js';
import { readGameRecord } from '../replay.js';
import { applyBonusOverrides } from '../analysis/overrides.js';
import { gameStarted } from './game-facts.js';
import { surrenderOwed } from '../surrender-pending.js';
import { fetchDetailsSeats, readPendingSurrenders, SURRENDER_PENDING_NOTE, surrenderOwedLine, type PendingSurrenderView } from './surrender-pending.js';

/** Game states in which a player has something to submit (picks or orders). */
const ACTION_STATES: ReadonlySet<string> = new Set(['Playing', 'DistributingTerritories']);

/** Game states that never change again: the push listener forgets such a game. */
const TERMINAL_STATES: ReadonlySet<string> = new Set(['Finished']);

const MAX_WAIT_GAMES = 20;
const DEFAULT_TIMEOUT_SECONDS = 300;
const MAX_TIMEOUT_SECONDS = 1800;
/** How often a waiting call reports progress, when the caller asked for it. */
const PROGRESS_EVERY_MS = 15_000;
const VIEWS = ['compact'] as const;

/** Whether the game is waiting on this player: game in a turn/pick phase, my player Playing and not committed. */
export function isWaitingOn(game: Game, playerId: number): boolean {
  if (!ACTION_STATES.has(game.state)) return false;
  const me = game.players.find((p) => p.id === playerId);
  return me !== undefined && me.state === 'Playing' && !me.hasCommittedOrders;
}

export interface GameCheck {
  id: number;
  name: string | null;
  state: string;
  /** The turn being played (GameFeed numberOfTurns + 1), or null. */
  turn: number | null;
  waitingOnYou: boolean;
  /** Set when no turn of mine can come in this game: why (it finished, or my seat is out). */
  ended?: string;
  /**
   * #317: the surrenders pending (the game details), when they were asked for: `null` when unreadable or
   * when none can matter to me (the game not in play, or my seat out) — never "none".
   */
  surrenderPending?: PendingSurrenderView[] | null;
  /** #317: a surrender waits on my acceptance here. */
  surrenderOwed?: true;
}

/** Why no turn of mine can come in `game` any more, or undefined while one still can (#130). */
function endedReason(game: Game, playerId: number): string | undefined {
  if (game.state === 'Finished') return 'The game is finished.';
  if (!ACTION_STATES.has(game.state)) return undefined;
  const me = game.players.find((p) => p.id === playerId);
  if (me?.state !== undefined && me.state !== 'Playing') return `You are out of this game (your state: ${me.state}).`;
  return undefined;
}

/** #504: the ready games with the ones close to a boot first, in `bootSoon`'s order (opening turns first). */
export function readyOrder(ready: readonly number[], bootSoon: ReadonlyArray<{ id: number }>): number[] {
  const set = new Set(ready);
  const first = bootSoon.map((g) => g.id).filter((id) => set.has(id));
  return [...first, ...ready.filter((id) => !first.includes(id))];
}

export function checkOf(game: Game, playerId: number, surrenders?: PendingSurrenderView[] | null): GameCheck {
  const ended = endedReason(game, playerId);
  return {
    id: game.id,
    name: game.name ?? null,
    state: game.state,
    turn: currentTurn(game),
    waitingOnYou: isWaitingOn(game, playerId),
    ...(ended ? { ended } : {}),
    ...(surrenders !== undefined ? { surrenderPending: surrenders } : {}),
    ...(surrenderOwed(surrenders) ? { surrenderOwed: true as const } : {}),
  };
}

/** Why a game is read: the wait's first check, a push for it, or a (re)connect's round (#875 item 2). */
export type CheckReason = 'start' | 'push' | 'round';

interface WaitOptions {
  gameIds: readonly number[];
  timeoutMs: number;
  /**
   * `onConnect` (else `onReconnect`), when present: pushes before a connect's Subscribe are lost —
   * a reconnect gap, the first connect of the process after the initial check, or a Subscribe that
   * failed and later went through on a retry — so every game is re-read.
   */
  /** `watch` resolving true: it sent a Subscribe on a live session, so every game is re-read (the check-to-Subscribe gap). */
  push: { watch: (gameIds: readonly number[], opts?: { since?: number }) => Promise<boolean | void> } & Pick<PushListener, 'onUpdate'> &
    Partial<Pick<PushListener, 'onReconnect' | 'onConnect' | 'release' | 'forget' | 'mark'>>;
  /**
   * Read one game's current state from GameFeed. Throws for a game the account does not play in:
   * every game is checked before any is watched (#131).
   */
  check: (gameId: number, why: CheckReason) => Promise<GameCheck>;
  /**
   * #875 item 2 (owner decision 2026-12-10): on each (re)connect, which watched games changed since the last round
   * (one game-list read); only those are re-read, for the reason `round`. Undefined (or a throw): re-read every game.
   * Without it every game is re-read, as before.
   */
  round?: () => Promise<ReadonlySet<number> | undefined>;
  signal?: AbortSignal;
  /** Called at start, on each relevant push, and every `progressEveryMs` while waiting. */
  progress?: (elapsedMs: number, message: string) => void;
  progressEveryMs?: number;
  now?: () => number;
  /** #317: also return when a game's check says a surrender waits on my acceptance (`surrenderOwed`). */
  wakeOnSurrender?: boolean;
}

interface WaitOutcome {
  /**
   * `game_over`: every watched game finished or has my seat out — no turn is coming (#130).
   * `surrender_pending` (#317, with `wakeOnSurrender`): no turn waits on me, but a surrender waits on my acceptance.
   */
  status: 'your_turn' | 'surrender_pending' | 'timed_out' | 'game_over';
  /** The latest view of every game, in the order asked. */
  games: GameCheck[];
  /** Pushes received for these games while waiting. */
  updates: number;
  /** Push-socket reconnects while waiting (each re-read every game). */
  reconnects: number;
  waitedMs: number;
  /** GameFeed re-reads that failed after a push (the wait carried on). */
  errors: string[];
  /** Games a push said had chat activity while waiting (no text: read it with warapp_get_chat). */
  chatActivity: number[];
}

/**
 * Resolve as soon as one of `gameIds` is waiting on me — checked once at
 * start, again for a game on every GameUpdated push for it, and again for
 * every game after the push socket reconnects (pushes sent during the gap are
 * lost) — or when `timeoutMs` passes. A cancelled `signal` rejects with its
 * reason. The games are checked before they are watched, so a game the check
 * refuses (not mine) is never subscribed; a finished game, or one where my seat is out, is not watched. Re-reads
 * are debounced per game: at most one in flight and one queued (#131).
 */
export async function waitForTurn(opts: WaitOptions): Promise<WaitOutcome> {
  const now = opts.now ?? Date.now;
  const start = now();
  const ids = new Set(opts.gameIds);
  const queue: number[] = [];
  /** Why each queued game is re-read: a push for it wins over a round. */
  const why = new Map<number, CheckReason>();
  const enqueue = (id: number, reason: CheckReason) => {
    if (reason === 'push' || !why.has(id)) why.set(id, reason);
    if (!queue.includes(id)) queue.push(id);
  };
  let wake: (() => void) | undefined;
  let updates = 0;
  let reconnects = 0;
  /** Set by a reconnect: report it once the loop resumes. */
  let reconnectNote = false;
  const errors: string[] = [];
  const chatActivity = new Set<number>();
  const off = opts.push.onUpdate((u) => {
    if (!ids.has(u.gameId)) return;
    updates++;
    if (u.chat) chatActivity.add(u.gameId);
    // Debounced (#131): a burst of pushes while the game is queued is one re-read; one arriving
    // while its re-read is in flight queues one more (the read in flight may predate the change).
    enqueue(u.gameId, 'push');
    wake?.();
  });
  /** Re-read every game, or (#875 item 2) the ones the round says changed. */
  const reread = (games: Iterable<number> = ids) => {
    const list = [...games];
    if (!opts.round) {
      for (const id of list) enqueue(id, 'round');
      wake?.();
      return;
    }
    void opts
      .round()
      .catch(() => undefined)
      .then((changed) => {
        for (const id of list) if (changed === undefined || changed.has(id)) enqueue(id, 'round');
        wake?.();
      });
  };
  const requeue = (reconnect: boolean) => {
    if (reconnect) {
      reconnects++;
      reconnectNote = true;
    }
    reread();
  };
  // Every connect, the first included: watch() returns before the socket connects, so a turn
  // that resolves between the initial check and the first Subscribe is only seen by a re-read.
  // Cost, accepted (#148): a wait that starts the socket reads each game twice up front (its check,
  // then the re-read on that first connect), 2N GameFeed reads for N games where N would do when the
  // two are milliseconds apart. Skipping the re-read would trade a few reads for a missed turn
  // whenever they are not; a re-read asked for while one is in flight is coalesced (`coalesced`).
  const offReconnect = opts.push.onConnect
    ? opts.push.onConnect((e) => requeue(e.reconnect))
    : opts.push.onReconnect?.(() => requeue(true));
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  /** The games this wait watches (released when it ends). */
  let watched: number[] = [];
  /** A finished game cannot need me again: the listener stops watching it. */
  const settle = (c: GameCheck) => {
    if (TERMINAL_STATES.has(c.state)) opts.push.forget?.([c.id]);
  };
  let onAbort: (() => void) | undefined;
  try {
    opts.signal?.throwIfAborted();
    // Check first, watch second (#131): the check refuses a game the account does not play in, and
    // such a game must never be subscribed. The gap this opens (a turn resolving between the check
    // and the Subscribe sends no push) is closed by a re-read: on the connect when the socket is not
    // up yet, or right after `watch` when it subscribed on a live session.
    const latest = new Map<number, GameCheck>();
    // Taken before the first checks: a Subscribe for these games that another wait gets through after
    // it (or has in flight when this one watches) makes `watch` say so, and the games are re-read (#148).
    const mark = opts.push.mark?.();
    const first = await Promise.all([...ids].map(async (id) => [id, await opts.check(id, 'start')] as const));
    for (const [id, c] of first) {
      latest.set(id, c);
      settle(c);
    }
    const outcome = (status: WaitOutcome['status']): WaitOutcome => ({
      status,
      games: [...ids].map((id) => latest.get(id)!),
      updates,
      reconnects,
      waitedMs: now() - start,
      errors,
      chatActivity: [...ids].filter((id) => chatActivity.has(id)),
    });
    const allEnded = () => [...latest.values()].every((c) => c.ended !== undefined);
    const owed = () => opts.wakeOnSurrender === true && [...latest.values()].some((c) => c.surrenderOwed === true);
    if ([...latest.values()].some((c) => c.waitingOnYou)) return outcome('your_turn');
    if (owed()) return outcome('surrender_pending');
    // Every game ended (finished, or my seat out): no turn can come, so return before watching (#130).
    if (allEnded()) return outcome('game_over');
    opts.signal?.throwIfAborted();
    // Watch only a game that can still need me: not a finished one (#131), nor one where my seat is out (#130).
    const live = [...ids].filter((id) => !TERMINAL_STATES.has(latest.get(id)!.state) && latest.get(id)!.ended === undefined);
    if (live.length) {
      const subscribedNow = await opts.push.watch(live, mark === undefined ? {} : { since: mark });
      watched = live;
      if (subscribedNow === true) reread(live);
    }
    opts.progress?.(0, `Waiting for your turn in ${ids.size} game(s).`);

    let timedOut = false;
    let aborted = false;
    const ping = () => wake?.();
    timers.push(
      setTimeout(() => {
        timedOut = true;
        ping();
      }, opts.timeoutMs),
    );
    if (opts.progress) {
      const every = opts.progressEveryMs ?? PROGRESS_EVERY_MS;
      const tick = () => {
        opts.progress?.(now() - start, 'Still waiting for your turn.');
        timers.push(setTimeout(tick, every));
      };
      timers.push(setTimeout(tick, every));
    }
    if (opts.signal) {
      onAbort = () => {
        aborted = true;
        ping();
      };
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    for (;;) {
      if (aborted) opts.signal!.throwIfAborted();
      if (reconnectNote) {
        reconnectNote = false;
        opts.progress?.(now() - start, 'Push socket reconnected; re-checking every game (pushes in the gap are lost).');
      }
      const id = queue.shift();
      if (id !== undefined) {
        const reason = why.get(id) ?? 'round';
        why.delete(id);
        try {
          const c = await opts.check(id, reason);
          latest.set(id, c);
          settle(c);
          if (c.waitingOnYou) return outcome('your_turn');
          if (opts.wakeOnSurrender === true && c.surrenderOwed === true) return outcome('surrender_pending');
          if (allEnded()) return outcome('game_over');
          opts.progress?.(now() - start, `Game ${id} updated; not your turn there yet.`);
        } catch (e) {
          errors.push(`Game ${id}: ${e instanceof Error ? e.message : String(e)}`);
        }
        continue;
      }
      if (timedOut) return outcome('timed_out');
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = undefined;
    }
  } finally {
    off();
    offReconnect?.();
    if (watched.length) opts.push.release?.(watched);
    timers.forEach((t) => clearTimeout(t));
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Coalesce reads per key (#131): at most one read in flight and one queued. A call while a read is
 * in flight gets the queued read, which starts once the one in flight settles, so it sees data read
 * after it asked; every call while that read is queued shares it.
 */
export function coalesced<K, T>(read: (key: K) => Promise<T>): (key: K) => Promise<T> {
  const inFlight = new Map<K, Promise<T>>();
  const queued = new Map<K, Promise<T>>();
  const start = (key: K): Promise<T> => {
    const p: Promise<T> = read(key).finally(() => {
      if (inFlight.get(key) === p) inFlight.delete(key);
    });
    inFlight.set(key, p);
    return p;
  };
  return (key) => {
    const waiting = queued.get(key);
    if (waiting) return waiting;
    const current = inFlight.get(key);
    if (!current) return start(key);
    const next = current.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      queued.delete(key);
      return start(key);
    });
    queued.set(key, next);
    return next;
  };
}

/** Why an empty (or short) event list may not be "no events": the push socket did not cover the window. */
export type EventsUnreadReason = 'push-not-started' | 'push-not-connected' | 'no-games-watched' | 'game-not-watched';

/**
 * Why the events listed cannot be taken as all there were, or `undefined` when the socket is up and listening to what
 * was asked (that game, or at least one watched game): then an empty list is a quiet one.
 */
export function eventsUnreadReason(
  st: { started: boolean; connected: boolean; watching: readonly number[]; listeningSince?: Record<string, string> },
  only: number | undefined,
): EventsUnreadReason | undefined {
  if (!st.started) return 'push-not-started';
  if (!st.connected) return 'push-not-connected';
  if (only !== undefined) return st.listeningSince?.[String(only)] === undefined ? 'game-not-watched' : undefined;
  return st.watching.length ? undefined : 'no-games-watched';
}

const UNREAD_WHY: Record<EventsUnreadReason, string> = {
  'push-not-started': 'the push socket has not run in this server process (it starts with warapp_wait_for_turn); warapp_turn_history, or warapp_plan_turn\'s sinceLastTurn, has the last turn',
  'push-not-connected': 'the push socket is not connected (no war.app tab paired, or the session is down)',
  'no-games-watched': 'no game is watched (only games a warapp_wait_for_turn holds are listened to)',
  'game-not-watched': 'this game is not watched now (only games a warapp_wait_for_turn holds are listened to)',
};

/** The stored map of a game this server has seen (`maps/games.json`), no request; `undefined` when none. */
async function storedMapOf(dataDir: string | undefined, gameId: number): Promise<GameMap | undefined> {
  if (!dataDir) return undefined;
  const mapId = await readGameMapId(dataDir, gameId);
  return mapId === undefined ? undefined : readStoredMap(dataDir, mapId);
}

/**
 * What the board cache knows of the last turn (no request): my two newest consecutive cached boards — the boards
 * warapp_plan_turn planned on — compared: territories lost (to whom, when shown) and gained (from whom), bonuses broken.
 * `current` (when the turn is known): the newer board is this turn's. `undefined` without two such boards or the map.
 */
export async function lastTurnFromCache(dataDir: string | undefined, gameId: number, map: GameMap | undefined, turn: number | null) {
  if (!dataDir || !map) return undefined;
  const me = await readCachedPlayer(dataDir, gameId);
  if (me === undefined) return undefined;
  const boards = await readBoardHistory(dataDir, gameId, me);
  let pair: [(typeof boards)[number], (typeof boards)[number]] | undefined;
  for (let i = 1; i < boards.length; i++) if (boards[i - 1]!.turn + 1 === boards[i]!.turn) pair = [boards[i - 1]!, boards[i]!];
  if (!pair) return undefined;
  const [from, to] = pair;
  const graph = graphOf(map);
  const since = sinceLastTurn({ graph, previous: from.board, current: to.board, me, income: 0 });
  const ownerOf = (b: BoardState, id: number) => {
    const t = b.territories.find((x) => x.territoryId === id);
    return t?.owner.kind === 'player' ? t.owner.playerId : null;
  };
  const territoriesGained = to.board.territories
    .filter((t) => t.owner.kind === 'player' && t.owner.playerId === me && ownerOf(from.board, t.territoryId) !== me)
    .map((t) => ({ territoryId: t.territoryId, from: ownerOf(from.board, t.territoryId) }))
    .sort((a, b) => a.territoryId - b.territoryId);
  return {
    source: 'board-cache' as const,
    fromTurn: from.turn,
    toTurn: to.turn,
    ...(turn !== null ? { current: to.turn === turn } : {}),
    territoriesLost: since.territoriesLost ?? [],
    territoriesGained,
    bonusesBroken: since.bonusesBroken ?? [],
    basis:
      'The boards warapp_plan_turn cached at the start of each turn (no request): what changed hands between them, as far ' +
      'as those boards showed (fog included). Both directions mix my orders and theirs: `territoriesGained` includes my own ' +
      'captures, and `territoriesLost` land I moved off as well as land taken. `current: false` means a later turn was not planned here.',
  };
}

export function registerPushTools(server: McpServer, ctx: LiveContext, push: PushListener, deps: { env?: EnvSource } = {}): void {
  const env = deps.env ?? process.env;
  // One GameFeed read per game at a time across every wait in the process, one queued (#131).
  const readGame = coalesced((id: number) => ctx.client.getGame(id, { map: false }));
  // #317: and one game-details read per game at a time, for a pending surrender.
  const readDetails = coalesced((id: number) => fetchDetailsSeats(ctx, id));
  server.registerTool(
    'warapp_wait_for_turn',
    {
      title: 'Wait for my turn in war.app games',
      description: untrustedDescription(
        'Wait until one of the given war.app (Warzone) games is waiting on you — the game is being played or its ' +
          'territories picked, you are still playing, and you have not committed — and return as soon as it is, ' +
          'or at the timeout (default 300 s, max 1800 s) — or at once with `game_over` when every game has finished or ' +
          'your seat is out (each says why in `ended`). It checks each game once at the start, then listens to ' +
          "war.app's push notifications — over a direct WebSocket while a linked war.app session serves calls, else " +
          'through your signed-in war.app tab (ContextMint Bridge) — and re-checks a game whenever war.app says it ' +
          'changed, and after the push socket reconnects every game whose row in one fresh game-list read changed ' +
          '(every game when the list cannot be read or there is none to compare; a pending surrender is read at the ' +
          'start and on a push for the game, not on a reconnect). It also returns (status `surrender_pending`) when ' +
          'another player\'s surrender waits for you to accept it (each game\'s `surrenderPending`, read from the game ' +
          'details, unverified live: null when unreadable, never "none"; empty without a read for a lobby, a finished ' +
          'game or one you no longer play in; after one failed read it stops asking for the ' +
          'rest of the wait and says why in `surrenderUnread`), unless `ignore_surrenders`. ' +
          '#504: `bootSoon` names the watched games close to a boot as the last game list read saw them (no request of its ' +
          'own; omitted without one): opening turns first (`opening`: picks or turns 1 to 4, from a quarter of the time ' +
          'left), then under 6 hours; take those turns first. ' +
          'Pass the game ids to watch (1–20), or omit them to watch every game ' +
          'of yours being played or picked (the first 20, as warapp_my_games lists them). Reports progress while it ' +
          'waits and stops when the call is cancelled. Then plan with warapp_plan_turn (or pick with ' +
          'warapp_submit_picks). Read-only.',
      ),
      _meta: mintMeta('whats-new', ['is it my turn', 'wait for my turn', 'tell me when it is my turn', 'warzone turn ready']),
      annotations: readAnnotations('Wait for my war.app turn'),
      inputSchema: z.object({
        game_ids: z
          .array(gameIdArg)
          .min(1)
          .max(MAX_WAIT_GAMES)
          .optional()
          .describe(
            'The war.app game ids to watch (the number after GameID= in each game URL). Omit to watch every game ' +
              'of yours being played or picked.',
          ),
        timeout_seconds: z.coerce
          .number()
          .int()
          .min(1)
          .max(MAX_TIMEOUT_SECONDS)
          .optional()
          .describe(`Give up after this many seconds (default ${DEFAULT_TIMEOUT_SECONDS}, max ${MAX_TIMEOUT_SECONDS}).`),
        ignore_surrenders: z
          .boolean()
          .optional()
          .describe(
            'Do not return for a surrender waiting on your acceptance (default false). Use it once the owner has ' +
              'decided not to accept yet, or the wait returns at once every time; games still report surrenderPending.',
          ),
      }),
    },
    async ({ game_ids, timeout_seconds, ignore_surrenders }) => {
      let ids: number[];
      /** #875 item 2: each watched game's row in the last game list read (absent until one is read). */
      let listed: Map<number, string> | undefined;
      const fingerprints = (games: readonly RawMyGame[]) => new Map(games.map((g) => [g.id, listFingerprint(g)] as const));
      if (game_ids) {
        ids = [...new Set(game_ids.map((g) => parseGameId(g)))];
      } else {
        const { me, games } = await fetchMyGames(ctx);
        listed = fingerprints(games);
        ids = activeGameIds(games, me).slice(0, MAX_WAIT_GAMES);
        if (!ids.length) {
          throw new McpToolError('None of your war.app games is being played or picked right now, so there is no turn to wait for.', {
            hint: 'warapp_my_games lists your games and their states; a lobby starts once enough players join.',
          });
        }
      }
      // Turns are watched for the account signed in to the war.app tab.
      const token = await requireMe(ctx, { fresh: false, consequence: 'there is no turn to wait for' });
      // #317: once a details read fails in this wait (a frozen tab stalls each call until it times out),
      // it is not asked again until the wait ends; every later check reports the surrenders as unknown.
      // (The rpc layer has no per-call timeout, so the first failure costs one bridge timeout.)
      let detailsFailed: string | undefined;
      const readSurrenderSeats = async (gameId: number) => {
        if (detailsFailed !== undefined) return undefined;
        try {
          return await readDetails(gameId);
        } catch (e) {
          detailsFailed ??= failureText(e);
          return undefined;
        }
      };
      /**
       * #875 item 2 (owner decision 2026-12-10): on a (re)connect, one game-list read; the games whose row changed (or
       * that it does not list) are re-read. With no earlier list to compare, or when the list cannot be read, every game is.
       */
      const round = async (): Promise<ReadonlySet<number> | undefined> => {
        const before = listed;
        let now: Map<number, string>;
        try {
          now = fingerprints((await fetchMyGames(ctx)).games);
        } catch {
          return undefined;
        }
        listed = now;
        if (!before) return undefined;
        return new Set(ids.filter((id) => !now.has(id) || now.get(id) !== before.get(id)));
      };
      /** #875 item 2: each game's surrenders as last read; a round's re-read reuses them (read at the start and on a push). */
      const surrendersSeen = new Map<number, PendingSurrenderView[] | null | undefined>();
      const check = async (id: number, why: CheckReason = 'start') => {
        // A turn check reads only the game's state: no map (a cold map is ~190 KB per game, #131).
        const game = await readGame(id);
        if (!game.players.some((p) => p.id === token)) {
          throw new McpToolError(`The signed-in war.app account is not a player in game ${id}.`, {
            hint: 'Watch only games you play in.',
          });
        }
        // The first read that shows a game of mine finished folds its opponent profile (B2; best effort, no request).
        if (game.state === 'Finished' && ctx.dataDir) await foldKeptProfile(ctx.dataDir, game, env);
        // #312: its end-of-game pass, once (one history read; best effort, never throws).
        if (game.state === 'Finished') await endOfGame({ client: ctx.client, dataDir: ctx.dataDir, env, picks: picksReader(ctx) }, id, token, game);
        // #317: a surrender waiting on my acceptance (only while the game is in play and my seat plays).
        const surrenders =
          why === 'round' && surrendersSeen.has(id)
            ? surrendersSeen.get(id)
            : await readPendingSurrenders(ctx, game, game.players.find((p) => p.id === token), readSurrenderSeats);
        surrendersSeen.set(id, surrenders);
        return checkOf(game, token, surrenders);
      };
      const timeoutSec = timeout_seconds ?? DEFAULT_TIMEOUT_SECONDS;
      const progress = callerWantsProgress()
        ? (elapsedMs: number, message: string) => {
            void reportProgress(Math.min(timeoutSec, Math.round(elapsedMs / 1000)), timeoutSec, message).catch(
              () => undefined,
            );
          }
        : undefined;
      const signal = currentCallSignal();
      const out = await waitForTurn({
        gameIds: ids,
        timeoutMs: timeoutSec * 1000,
        push,
        check,
        round,
        wakeOnSurrender: ignore_surrenders !== true,
        ...(signal ? { signal } : {}),
        ...(progress ? { progress } : {}),
      });
      const st = push.status();
      // #504: the watched games close to a boot, from the last game list read (no request of its own).
      const watched = new Set(ids);
      const bootSoon = (paceStatus(ctx, Date.now())?.bootSoon ?? []).filter((g) => watched.has(g.id));
      return respond(undefined, VIEWS, () => ({
        status: out.status,
        watching: ids,
        ...(out.status === 'your_turn' ? { ready: readyOrder(out.games.filter((g) => g.waitingOnYou).map((g) => g.id), bootSoon) } : {}),
        ...(bootSoon.length ? { bootSoon } : {}),
        // #317: the games where a surrender waits on my acceptance, whatever the status.
        ...(out.games.some((g) => g.surrenderOwed) ? { surrenders: out.games.filter((g) => g.surrenderOwed).map((g) => g.id) } : {}),
        games: out.games.map((g) => (out.chatActivity.includes(g.id) ? { ...g, chatActivity: true as const } : g)),
        waited_seconds: Math.round(out.waitedMs / 1000),
        updates: out.updates,
        ...(out.reconnects ? { reconnects: out.reconnects } : {}),
        push: {
          connected: st.connected,
          ...(st.transport ? { transport: st.transport } : {}),
          ...(st.lastError ? { last_error: st.lastError } : {}),
        },
        ...(out.errors.length ? { errors: out.errors } : {}),
        surrenderNote: SURRENDER_PENDING_NOTE,
        ...(detailsFailed !== undefined
          ? {
              surrenderUnread:
                `The game details could not be read (${detailsFailed}), so pending surrenders were skipped for the ` +
                'rest of this wait (surrenderPending null: unknown, not none).' +
                (detailsFailed.includes(FROZEN_TAB_HINT) ? '' : ` ${FROZEN_TAB_HINT}`),
            }
          : {}),
        next:
          out.status === 'surrender_pending'
            ? out.games
                .filter((g) => g.surrenderOwed)
                .map((g) => `Game ${g.id}: ${surrenderOwedLine(g.surrenderPending ?? null)}`)
                .join(' ') +
              ' ' +
              'Once decided, wait again (with ignore_surrenders: true while it stays unaccepted).'
            : out.status === 'your_turn'
            ? 'Plan the turn with warapp_plan_turn (or, while territories are being picked, warapp_get_live_board and warapp_submit_picks).'
            : out.status === 'game_over'
              ? 'No turn is coming in these games (each finished or your seat is out — see `ended`), so stop watching them.'
              : st.connected
              ? 'No game needed you before the timeout. Call warapp_wait_for_turn again to keep waiting.'
              : 'No game needed you before the timeout, and the push socket was not connected (no war.app tab paired?), ' +
                'so only the start was checked. Open and focus a signed-in war.app tab, then retry.',
      }));
    },
  );

  server.registerTool(
    'warapp_recent_events',
    {
      title: 'Recent war.app push events',
      description: untrustedDescription(
        'List the war.app game-update pushes this server process has received (newest first): which game ' +
        'changed and when. Only games watched by warapp_wait_for_turn are listened to; a push says only that a ' +
        'game changed, so re-read it with warapp_get_game. Also reports whether the push socket is connected and its ' +
        'transport (websocket or xhr-polling). With `game_id`, one GameFeed read to see whether the game runs mods (#860); ' +
        "on a game that does, one board read more (and one more GameFeed read for the map when it is not cached) and " +
        "`modActivity`: the last resolved turn's events as you can see them (war.app's GameOrderEvent — a mod's message, " +
        'the mod, the player it is filed under and the territory changes it made; at most 100, those changing a ' +
        'territory of yours first), `eventCounts` (every event counted by the shape of its message, territory names and ' +
        'numbers taken out, top 20 and `eventCountsOther`; a change also shows the special units it added and removed), ' +
        '`mine` (what the events did to each territory of yours, captures this turn included — a mod acts after every ' +
        'order — losses first: armies at the start of the turn and after it, `armiesAdded` relative to the armies after ' +
        "the turn's orders (not to `armiesBefore`), the owner it was lost to (an attack only sent, not known to succeed, " +
        'is never a loss), units removed and whether your Commander was, units damaged (removed and re-added as a copy) ' +
        'apart from units lost, and units that came with a loss apart from units added; `mineBasis` and `capturesBasis` say how your territories were judged, from a board warapp_plan_turn ' +
        'cached when the board carries no previous standing) and the custom ' +
        'units on the live board (a mod\'s special unit: name, owner, territory, mod, health, `combat` numbers; at most 100, those on or next ' +
        'to your territories first with `nearMe`, then by health). A game without mods gets no `modActivity`. A failed ' +
        'GameFeed read is `modActivity.unread` saying whether the game runs mods could not be read; a failed board read is ' +
        '`modActivity.unread` too — never an error (UNVERIFIED live). When the push socket did not cover what was asked (not ' +
        'started, not connected, no game watched, or not this game) the result carries `eventsUnread` (`reason`, `since`, ' +
        'a `line`): the list is then NOT "no events"; with `game_id` it adds `lastTurn`, what the board cache shows changed ' +
        'between the two newest consecutive turns planned here (no request). An empty list without `eventsUnread` is a ' +
        'quiet one, listened to since `listening.since`. Read-only.',
      ),
      _meta: lookupMeta(['recent game updates', 'warzone notifications', 'mod events', 'meteor strike']),
      annotations: readAnnotations('Recent war.app push events'),
      inputSchema: z.object({
        limit: z.coerce.number().int().min(1).max(100).optional().describe('How many events (default 20, max 100).'),
        game_id: gameIdArg.optional().describe('Only events for this game.'),
      }),
    },
    async ({ limit, game_id }) => {
      const only = game_id === undefined ? undefined : parseGameId(game_id);
      const events = push
        .recent()
        .filter((e) => only === undefined || e.gameId === only)
        .slice(0, limit ?? 20)
        .map((e) => ({ game_id: e.gameId, at: e.at, ...(e.chat ? { chat: true as const } : {}) }));
      const st = push.status();
      const unreadReason = eventsUnreadReason(st, only);
      // #860: what mods did in the last turn. With game_id, one GameFeed read (settings, a cached map attached) says
      // whether the game runs mods; only a game that does costs the board read (and a map read when none is cached).
      // #862: a failed GameFeed read says that whether it runs mods could not be read.
      // A started game's mods never change, so one known to run none is not read again in this process.
      let modActivity: Record<string, unknown> | undefined;
      let game: Awaited<ReturnType<typeof ctx.client.getGame>> | undefined;
      if (only !== undefined && ctx.gameFacts?.modIds.get(only)?.length !== 0) {
        try {
          game = await ctx.client.getGame(only, { settings: true, map: false });
        } catch (e) {
          modActivity = modsUnknown(only, e);
        }
        if (game?.settings?.modIds && gameStarted(game.state)) ctx.gameFacts?.modIds.set(only, game.settings.modIds);
        if (game) modActivity = await readModActivity(ctx, game);
      }
      // The push socket did not cover this game: what the board cache knows of the last turn instead (no request; the
      // map GameFeed attached, else the stored one).
      let lastTurn: Awaited<ReturnType<typeof lastTurnFromCache>>;
      if (unreadReason && only !== undefined) {
        const base = game?.map ?? (await storedMapOf(ctx.dataDir, only));
        // At the game's bonus values (its OverriddenBonuses): the settings read now, else those kept beside the board
        // cache. Without either, the map's own values.
        const settings = game?.settings ?? (ctx.dataDir ? (await readGameRecord(ctx.dataDir, only))?.settings : undefined);
        const map = base ? applyBonusOverrides(base, settings) : undefined;
        lastTurn = await lastTurnFromCache(ctx.dataDir, only, map, game ? currentTurn(game) : null);
      }
      const eventsUnread = unreadReason
        ? {
            reason: unreadReason,
            since: only !== undefined ? (st.listeningSince?.[String(only)] ?? null) : null,
            line:
              `These events are not complete: ${UNREAD_WHY[unreadReason]}, so an empty or short list here is not "no events". ` +
              (only === undefined
                ? "Ask with game_id for what the board cache knows of a game's last turn, or read the game (warapp_plan_turn's sinceLastTurn)."
                : lastTurn
                  ? '`lastTurn` has what the board cache knows of the last turn.'
                  : 'No two consecutive turns are cached for it: read the game with warapp_plan_turn (its sinceLastTurn) or warapp_get_game.'),
          }
        : undefined;
      return respond(undefined, VIEWS, () => ({
        events,
        ...(eventsUnread ? { eventsUnread } : {}),
        ...(lastTurn ? { lastTurn } : {}),
        ...(modActivity ? { modActivity } : {}),
        listening: {
          started: st.started,
          connected: st.connected,
          watching: st.watching,
          ...(st.listeningSince ? { since: st.listeningSince } : {}),
          ...(st.transport ? { transport: st.transport } : {}),
          ...(Object.keys(st.refused).length ? { refused: st.refused } : {}),
          ...(st.lastError ? { last_error: st.lastError } : {}),
        },
      }));
    },
  );
}
