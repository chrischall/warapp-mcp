// The process's war.app turn-notification listener: one push socket per
// process (many processes sharing the bridge port collide — it must live in
// the MCP server's own long-lived process), started lazily on first use,
// subscribed to `Game.<id>` for every game a wait holds (released: unwatched;
// at most MAX_WATCHED_GAMES at once). Each
// GameUpdated push becomes `{ gameId, at }`; the push carries no detail, so a
// consumer re-reads GameFeed for that game.
//
// Transport: the direct WebSocket while the active transport is the direct leg
// (src/push/websocket.ts), else — and as the fallback when the WebSocket
// cannot be brought up — xhr-polling over the bridge. After any reconnect,
// pushes sent during the gap are lost: `onConnect` (every connect, the first
// included — a turn that resolved before the first Subscribe sent no push
// either) and `onReconnect` tell consumers to re-read GameFeed. A Subscribe that
// failed (not sent, or refused) and later goes through on the same session is
// such a gap too: `onConnect` fires again with `resubscribed: true`.
import type { ExtrasUp } from '../protocol/codec.js';
import { gameTopic } from '../protocol/methods.js';
import {
  CLIENT_VERSION,
  INITIAL_SERVER_INFO_A,
  INITIAL_SERVER_INFO_B,
  PLATFORM_WEBSITE,
} from '../protocol/rpc.js';
import {
  DEFAULT_INITIAL_BACKOFF_MS,
  DEFAULT_MAX_BACKOFF_MS,
  parsePushFrame,
  SocketIoClient,
  subscribeFrameHex,
  type PushTransportName,
  type SocketIoClientOptions,
  type SocketTransport,
} from './socketio.js';
import { realSetTimer, type SetTimer, type WebSocketLeg } from './websocket.js';

export interface GameUpdate {
  gameId: number;
  /** ISO time the push was received. */
  at: string;
  /** The push's chat flag was set: a chat message arrived (UNVERIFIED live). */
  chat?: true;
}

/** A connect, or a Subscribe that went through after one failed: pushes before it were lost. */
interface ConnectEvent {
  /** A connect after the first of this run. */
  reconnect: boolean;
  /** Not a connect: a Subscribe that had failed on this session went through on a retry. */
  resubscribed?: true;
}

interface PushStatus {
  started: boolean;
  connected: boolean;
  /** Game ids subscribed (or to be subscribed on connect). */
  watching: number[];
  /** Topics war.app refused, with its error code. */
  refused: Record<string, number>;
  /** Watched games not yet subscribed on the live session (a Subscribe failed and is retried); absent when none. */
  pending?: number[];
  /** The push transport of the current (or last) session, once one has started. */
  transport?: PushTransportName;
  lastError?: string;
  /**
   * Per game subscribed on the live session, the ISO time its Subscribe went through: pushes for it are recorded from
   * then on (a reconnect starts it again, since the gap's pushes are lost). Absent when none.
   */
  listeningSince?: Record<string, string>;
}

interface PushListenerOptions {
  transport: () => Promise<SocketTransport>;
  /** The direct WebSocket leg (src/push/websocket.ts `pushWebSocketLeg`); absent: xhr-polling only. */
  webSocket?: WebSocketLeg;
  /** The WebSocket heartbeat timer (tests). */
  setTimer?: SetTimer;
  /** MessageExtrasUp for Subscribe frames (default: the web client's values). */
  extras?: () => ExtrasUp;
  /** How many recent events to keep. Default 100. */
  maxEvents?: number;
  now?: () => number;
  /** Passed to the socket (tests). */
  sleep?: SocketIoClientOptions['sleep'];
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  /** Stop the socket this long after the last watch is released (default 10 min). */
  idleMs?: number;
  /** The idle timer (tests). */
  idleTimer?: SetTimer;
  /** The most games watched at once (default MAX_WATCHED_GAMES). */
  maxGames?: number;
}

const DEFAULT_MAX_EVENTS = 100;
const DEFAULT_IDLE_MS = 10 * 60_000;
/** Failed Subscribes in a row retried on the live session before leaving it to the next reconnect. */
export const MAX_SUBSCRIBE_RETRIES = 5;
/**
 * The most games watched at once, across every open wait (each wait watches at most 20): a bound
 * on what the process subscribes to and re-subscribes on every reconnect (#131).
 */
export const MAX_WATCHED_GAMES = 100;

const defaultExtras = (): ExtrasUp => ({
  dict: new Map(),
  client: CLIENT_VERSION,
  serverInfoVersionA: INITIAL_SERVER_INFO_A,
  serverInfoVersionB: INITIAL_SERVER_INFO_B,
  fDb: null,
  kFa: null,
  platform: PLATFORM_WEBSITE,
});

export class PushListener {
  private readonly socket: SocketIoClient;
  private readonly extras: () => ExtrasUp;
  private readonly maxEvents: number;
  private readonly now: () => number;
  private readonly games = new Set<number>();
  /** Game ids sent in a Subscribe on the current session. */
  private subscribed = new Set<number>();
  /** A Subscribe being sent on the current session, by each game it carries (#148). */
  private readonly sending = new Map<number, Promise<void>>();
  /** The {@link mark} at which a Subscribe carrying each game went through on the current session. */
  private readonly subscribedAt = new Map<number, number>();
  /** The time (ms) a Subscribe carrying each game went through on the current session: what `listeningSince` shows. */
  private readonly subscribedSince = new Map<number, number>();
  /** Counts Subscribes that went through: what {@link mark} reads. */
  private subscribes = 0;
  private readonly refused = new Map<string, number>();
  private readonly events: GameUpdate[] = [];
  private readonly listeners = new Set<(u: GameUpdate) => void>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly connectListeners = new Set<(e: ConnectEvent) => void>();
  private connects = 0;
  private nextMsgNum = 1;
  /** Open watches per game (a wait holds its games until it releases them). */
  private readonly holds = new Map<number, number>();
  /** The games each Subscribe this session carried, by message number. */
  private readonly sentBy = new Map<number, number[]>();
  private retrying = false;
  private subscribeFailures = 0;
  private subscribeError: string | undefined;
  /** A Subscribe failed on this session: the next one that goes through tells the connect listeners. */
  private resubscribeOwed = false;
  private cancelIdle: (() => void) | undefined;
  private readonly opts: PushListenerOptions;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: PushListenerOptions) {
    this.opts = opts;
    this.sleep =
      opts.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, ms);
          (t as { unref?: () => void }).unref?.();
        }));
    this.extras = opts.extras ?? defaultExtras;
    this.maxEvents = opts.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.now = opts.now ?? Date.now;
    this.socket = new SocketIoClient({
      transport: opts.transport,
      now: this.now,
      onMessage: (data) => this.onMessage(data),
      onReconnect: () => {
        for (const fn of this.reconnectListeners) fn();
      },
      ...(opts.webSocket ? { webSocket: opts.webSocket } : {}),
      ...(opts.setTimer ? { setTimer: opts.setTimer } : {}),
      onConnect: async () => {
        this.subscribed = new Set();
        this.sending.clear();
        this.subscribedAt.clear();
        this.subscribedSince.clear();
        this.sentBy.clear();
        this.subscribeFailures = 0;
        this.resubscribeOwed = false;
        await this.subscribePending();
        const e: ConnectEvent = { reconnect: ++this.connects > 1 };
        for (const fn of this.connectListeners) fn(e);
      },
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      ...(opts.initialBackoffMs !== undefined ? { initialBackoffMs: opts.initialBackoffMs } : {}),
      ...(opts.maxBackoffMs !== undefined ? { maxBackoffMs: opts.maxBackoffMs } : {}),
    });
  }

  /**
   * Watch these games: start the socket if needed and subscribe to any not
   * yet subscribed. Never throws for a socket failure — the socket keeps
   * reconnecting in the background and subscribes on connect. Throws, before
   * changing anything, when it would watch more than `maxGames` games at once.
   * Each watch is ended by one `release` (the unwatch).
   *
   * Resolves true when a Subscribe for one of these games went through on the live session after
   * the caller may have read them: one it sent, one another watch had in flight (it waits for that
   * one), or, with `since` (the {@link mark} the caller took before it read the games), one that
   * went through after that mark (#148). A push for those games before it was lost, so the caller
   * re-reads them. False otherwise — subscribed here before the mark, or not connected (the connect
   * subscribes and tells the connect listeners), or the Subscribe failed (its retry tells the
   * connect listeners once it goes through).
   */
  async watch(gameIds: readonly number[], opts: { since?: number } = {}): Promise<boolean> {
    const max = this.opts.maxGames ?? MAX_WATCHED_GAMES;
    const total = new Set([...this.games, ...gameIds]).size;
    if (total > max) {
      throw new Error(
        `Watching ${total} war.app games at once is over the limit: the push listener watches at most ${max} games. ` +
          'Wait on fewer games, or let another wait finish first.',
      );
    }
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    for (const id of gameIds) {
      this.games.add(id);
      this.holds.set(id, (this.holds.get(id) ?? 0) + 1);
    }
    this.socket.start();
    if (!this.socket.connected) return false;
    // Another wait's Subscribe for one of these games may be on its way: the server has not seen it
    // yet, so a push before it lands is lost to this caller too. Wait for it, then say so (#148).
    const inFlight = [...new Set(gameIds.map((g) => this.sending.get(g)).filter((p): p is Promise<void> => p !== undefined))];
    let sent = false;
    try {
      if (await this.subscribePending()) {
        this.resubscribed();
        sent = true;
      }
    } catch (e) {
      // Retried on this session (with backoff); a reconnect re-subscribes everything anyway.
      this.subscribeFailed(e);
    }
    if (inFlight.length && (await Promise.allSettled(inFlight)).some((r) => r.status === 'fulfilled')) sent = true;
    const since = opts.since;
    if (!sent && since !== undefined) sent = gameIds.some((g) => (this.subscribedAt.get(g) ?? -Infinity) > since);
    return sent;
  }

  /**
   * End a watch (each `watch` is released once) — the unwatch. A game no watch holds any more is
   * no longer watched: it is not re-subscribed on a reconnect and leaves room under the cap (#131).
   * (No Unsubscribe is sent: a push for it on the current session is ignored, not recorded, #148.) When no
   * watch is left, the socket stops after the idle delay unless a new watch comes first.
   */
  release(gameIds: readonly number[]): void {
    for (const id of gameIds) {
      const n = (this.holds.get(id) ?? 0) - 1;
      if (n > 0) this.holds.set(id, n);
      else {
        this.holds.delete(id);
        this.games.delete(id);
      }
    }
    if (this.holds.size || this.cancelIdle || !this.socket.started) return;
    const timer = this.opts.idleTimer ?? realSetTimer;
    this.cancelIdle = timer(this.opts.idleMs ?? DEFAULT_IDLE_MS, () => {
      this.cancelIdle = undefined;
      if (this.holds.size) return;
      this.socket.stop();
      // The next watch starts a new run: its first connect is not a reconnect (#131).
      this.connects = 0;
      this.games.clear();
      this.subscribed = new Set();
      this.sentBy.clear();
      this.refused.clear();
      this.subscribeError = undefined;
      this.subscribeFailures = 0;
      this.resubscribeOwed = false;
    });
  }

  /** Stop watching games that cannot change any more (finished): they are not re-subscribed. */
  forget(gameIds: readonly number[]): void {
    for (const id of gameIds) {
      this.games.delete(id);
      this.subscribed.delete(id);
    }
  }

  /**
   * A mark to pass to {@link watch} as `since`: take it before reading the games, and `watch` says
   * whether a Subscribe for one of them went through after it (another wait's, #148).
   */
  mark(): number {
    return this.subscribes;
  }

  /** Listen for GameUpdated pushes; returns the unsubscribe. */
  onUpdate(fn: (u: GameUpdate) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /**
   * Listen for reconnects (every connect after the first, once re-subscribed):
   * pushes during the gap were lost, so re-read GameFeed. Returns the unsubscribe.
   */
  onReconnect(fn: () => void): () => void {
    this.reconnectListeners.add(fn);
    return () => {
      this.reconnectListeners.delete(fn);
    };
  }

  /**
   * Listen for every connect, the first included, once subscribed: a game's turn that resolved
   * before its Subscribe sent no push here, so re-read GameFeed (#131). `reconnect` is false for
   * the first connect of the process. Also fired, with `resubscribed: true`, when a Subscribe that
   * failed on this session goes through on a retry: a turn that resolved in between sent no push
   * either. Returns the unsubscribe.
   */
  onConnect(fn: (e: ConnectEvent) => void): () => void {
    this.connectListeners.add(fn);
    return () => {
      this.connectListeners.delete(fn);
    };
  }

  /** The most recent events, newest first. */
  recent(limit = this.maxEvents): GameUpdate[] {
    return this.events.slice(-limit).reverse();
  }

  status(): PushStatus {
    const s: PushStatus = {
      started: this.socket.started,
      connected: this.socket.connected,
      watching: [...this.games].sort((a, b) => a - b),
      refused: Object.fromEntries(this.refused),
    };
    const transport = this.socket.transport;
    if (transport !== undefined) s.transport = transport;
    const err = this.subscribeError ?? this.socket.lastError;
    if (err !== undefined) s.lastError = err;
    if (this.socket.connected) {
      const pending = s.watching.filter((g) => !this.subscribed.has(g));
      if (pending.length) s.pending = pending;
      const since = s.watching.filter((g) => this.subscribed.has(g) && this.subscribedSince.has(g));
      if (since.length) s.listeningSince = Object.fromEntries(since.map((g) => [String(g), new Date(this.subscribedSince.get(g)!).toISOString()]));
    }
    return s;
  }

  stop(): void {
    this.cancelIdle?.();
    this.cancelIdle = undefined;
    this.socket.stop();
    this.connects = 0;
  }

  /** Send a Subscribe for every game not yet subscribed; true when one was sent. */
  private async subscribePending(): Promise<boolean> {
    const pending = [...this.games].filter((g) => !this.subscribed.has(g));
    if (!pending.length) return false;
    for (const g of pending) this.subscribed.add(g);
    const msgNum = this.nextMsgNum++;
    this.sentBy.set(msgNum, pending);
    const send = this.socket.sendMessage(subscribeFrameHex(pending.map(gameTopic), msgNum, this.extras()));
    for (const g of pending) this.sending.set(g, send);
    try {
      await send;
    } catch (e) {
      this.sentBy.delete(msgNum);
      for (const g of pending) this.subscribed.delete(g);
      throw e;
    } finally {
      for (const g of pending) if (this.sending.get(g) === send) this.sending.delete(g);
    }
    const at = ++this.subscribes;
    for (const g of pending) this.subscribedAt.set(g, at);
    const now = this.now();
    for (const g of pending) this.subscribedSince.set(g, now);
    return true;
  }

  /**
   * The retries on this session ran out with games still unsubscribed on a socket that looks
   * healthy: start a new session rather than leave them unwatched until some later reconnect (#148).
   * Its connect re-subscribes every game and tells the connect listeners, so waits re-read.
   */
  private recycle(): void {
    if (!this.socket.connected || ![...this.games].some((g) => !this.subscribed.has(g))) return;
    this.socket.recycle();
  }

  /** A Subscribe went through on the live session: if an earlier one failed, the games it carried may have missed a push. */
  private resubscribed(): void {
    if (!this.resubscribeOwed) return;
    this.resubscribeOwed = false;
    const e: ConnectEvent = { reconnect: false, resubscribed: true };
    for (const fn of this.connectListeners) fn(e);
  }

  /** A Subscribe failed (not sent, or refused by the server): note it and retry with backoff. */
  private subscribeFailed(e: unknown): void {
    this.subscribeError = e instanceof Error ? e.message : String(e);
    this.subscribeFailures++;
    this.resubscribeOwed = true;
    if (this.retrying) return;
    if (this.subscribeFailures > MAX_SUBSCRIBE_RETRIES) {
      this.recycle();
      return;
    }
    this.retrying = true;
    void (async () => {
      try {
        const initial = this.opts.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
        const max = this.opts.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
        while (this.subscribeFailures <= MAX_SUBSCRIBE_RETRIES) {
          await this.sleep(Math.min(max, initial * 2 ** (this.subscribeFailures - 1)));
          // Not connected: the next connect subscribes every game.
          if (!this.socket.connected) return;
          if (![...this.games].some((g) => !this.subscribed.has(g))) return;
          try {
            if (await this.subscribePending()) this.resubscribed();
            return;
          } catch (err) {
            this.subscribeError = err instanceof Error ? err.message : String(err);
            this.subscribeFailures++;
          }
        }
        this.retrying = false;
        this.recycle();
      } finally {
        this.retrying = false;
      }
    })();
  }

  private onMessage(data: string): void {
    const msg = parsePushFrame(data);
    if (!msg) return;
    if (msg.kind === 'subscribe-reply') {
      const games = this.sentBy.get(msg.msgNum) ?? [];
      this.sentBy.delete(msg.msgNum);
      if (msg.error !== undefined) {
        // The Subscribe was refused as a whole: those games are not subscribed (#131).
        for (const g of games) this.subscribed.delete(g);
        this.subscribeFailed(new Error(`war.app refused the push Subscribe (server error ${msg.error}).`));
        return;
      }
      this.subscribeError = undefined;
      this.subscribeFailures = 0;
      for (const [topic, code] of msg.rejected) this.refused.set(topic, code);
      return;
    }
    if (msg.kind !== 'game-updated') return;
    // Only a game some wait watches: a push for one whose waits have ended (no Unsubscribe is sent,
    // so the session still carries it) is not recorded (#148).
    if (!this.games.has(msg.gameId)) return;
    const update: GameUpdate = { gameId: msg.gameId, at: new Date(this.now()).toISOString(), ...(msg.chat ? { chat: true as const } : {}) };
    this.events.push(update);
    if (this.events.length > this.maxEvents) this.events.splice(0, this.events.length - this.maxEvents);
    for (const fn of this.listeners) fn(update);
  }
}

const perTransport = new WeakMap<object, PushListener>();

/**
 * The one listener for a bridge (so for the process: index.ts shares one
 * bridge across connections). Built on first use; the socket starts on the
 * first `watch`.
 */
export function pushListenerFor(key: object, opts: PushListenerOptions): PushListener {
  let l = perTransport.get(key);
  if (!l) {
    l = new PushListener(opts);
    perTransport.set(key, l);
  }
  return l;
}
