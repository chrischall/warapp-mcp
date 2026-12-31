// What the live-game tools share: the GameFeed client (players, map, settings,
// chat), the web-client RPC channel through the bridge (board, picks, sends),
// and the client bundle whose readers decode the board.
import { McpToolError, type EnvSource, withTimeout } from '@chrischall/mcp-utils';
import { chatAutomationMode, chatBlocksTurnMode, type ChatAutomation, type ChatBlocksTurn } from '../chat-automation.js';
import type { WarappClient } from '../client.js';
import { dataDir } from '../config.js';
import { type DecisionLogMode, decisionLogMode } from '../decision-log.js';
import { inGameId, LiveBoardFormatError, readLatestGameInfo, standingFromInfo, type ClassReader, type LiveTerritory } from '../live.js';
import type { Game } from '../normalize.js';
import { BUNDLE_FETCH_TIMEOUT_MS, BUNDLE_MAX_BYTES, BundleProvider, type DecoderReport, type StandInWindow } from '../protocol/bundle.js';
import type { BundleArchive } from '../protocol/bundle-archive.js';
import { ProtocolError } from '../protocol/codec.js';
import { InterpError } from '../protocol/interp.js';
import {
  Method,
  readTerritoryPicks,
  writeGetLatestGameInfoParams,
  writeGetTerritoryPicksParams,
} from '../protocol/methods.js';
import { ProtocolVersionError, WarappRpc } from '../protocol/rpc.js';
import type { ReadyFetchBridge } from '../direct/transport.js';
import { BRIDGE_DOMAINS } from '../transport-bridge.js';
import { hostedSession } from '../direct/session.js';
import { isHosted } from '../hosted.js';
import { createGameFacts, type GameFacts } from './game-facts.js';
import { readSplash } from './mod-state.js';
import { currentWriteCall } from './write-call.js';

export interface LiveContext {
  /** The context this one was derived from (`abandonableContext`): state kept per context (`src/tools/pace.ts`) is the origin's. */
  origin?: LiveContext;
  client: WarappClient;
  rpc: WarappRpc;
  /** The loaded client bundle (cached per process). */
  bundle: () => Promise<ClassReader>;
  /** What the last loaded bundle's decoding rests on (#148); undefined before one has loaded. Never loads one. */
  decoderReport: () => DecoderReport | undefined;
  /**
   * The signed-in account's invite token (= its GameFeed player id), read from
   * war.app's InviteToken page through the bridge; `undefined` when it cannot be read.
   * A success is cached for at most {@link IDENTITY_TTL_MS} and only while the
   * transport state (`identity`) is unchanged; `fresh: true` re-reads it — every
   * write's plan step does, so its preview and checks are for the account that acts.
   */
  myInviteToken: (opts?: { fresh?: boolean }) => Promise<number | undefined>;
  /**
   * The signed-in account's in-game id, sliced from the token TEXT: a token whose first check
   * digit is 0 loses it as a number, and the slice would then be wrong (#130). Cached and
   * re-read (`fresh`) exactly like {@link LiveContext.myInviteToken}.
   */
  myInGameId: (opts?: { fresh?: boolean }) => Promise<number | undefined>;
  /**
   * Both of the above from ONE read of the token, for a caller that needs the account a write is
   * bound to and its in-game id: two separate reads could answer for two accounts.
   */
  myIdentity: (opts?: { fresh?: boolean }) => Promise<{ token: number; inGameId: number } | undefined>;
  /** Discard the cached signed-in account (a session was linked: it may be another account). */
  forgetIdentity: () => void;
  /**
   * #437: the signed-in account's token when a read within {@link IDENTITY_TTL_MS} already gave it, else
   * `undefined` — never a request (the decision log's seat capture uses it on every game read).
   */
  cachedInviteToken?: () => number | undefined;
  /** GET a war.app page as text through the signed-in tab. */
  fetchPage: (url: string) => Promise<string>;
  /** Where state that survives a restart lives (bundle cache, last planned boards); none: nothing is cached. */
  dataDir?: string;
  /** The decision log's mode (#412, `WARAPP_DECISION_LOG`); absent: read from the process environment. */
  decisionLog?: DecisionLogMode;
  /** The chat automation gate (#415, `WARAPP_CHAT_AUTOMATION`); absent: read from the process environment. */
  chatAutomation?: ChatAutomation;
  /** The chat-blocks-the-turn gate (#415 task 4b, `WARAPP_CHAT_BLOCKS_TURN`); absent: read from the process environment. */
  chatBlocksTurn?: ChatBlocksTurn;
  /**
   * What this process remembers about started games (mod settings and ids, history reads that gave nothing;
   * `src/tools/game-facts.ts`): one set per server, shared by every context derived from it. Absent: nothing is kept.
   */
  gameFacts?: GameFacts;
  /** A hosted child (src/hosted.ts): no session is ever linked there, so no hint suggests linking one. */
  hosted?: boolean;
  /** A hosted child signed in by mcp-host (a captured WARAPP_AUTH_TOKEN, #333): hints point at its "Sign in". */
  hostSignIn?: boolean;
}

/**
 * The token from war.app's `/InviteToken` page ("Your invite token is N"), as text — the
 * check digits are part of it, a leading 0 included (#130).
 */
export function parseInviteTokenText(html: string): string | undefined {
  const m = /Your invite token is\s*(\d{5,20})/.exec(html);
  if (!m) return undefined;
  return Number.isSafeInteger(Number(m[1])) ? m[1] : undefined;
}

/** The token as a number (= the GameFeed player id GameFeed reports). */
export function parseInviteToken(html: string): number | undefined {
  const t = parseInviteTokenText(html);
  return t === undefined ? undefined : Number(t);
}

const INVITE_TOKEN_URL = 'https://war.app/InviteToken';

interface LiveContextOptions {
  client: WarappClient;
  bridge: ReadyFetchBridge;
  env?: EnvSource;
  /** Used for the bundle download from War.app's CDN (not a war.app page). */
  fetchImpl?: typeof fetch;
  /** Where every client build seen is saved (src/protocol/bundle-archive.ts); none: only the cache keeps them. */
  bundleArchive?: BundleArchive | undefined;
  /** Test seam: the bundle, instead of discovering and downloading it. */
  bundle?: () => Promise<ClassReader>;
  /**
   * A key for the state that decides which account answers (the active leg, the
   * linked session's capture time, its stale flag — `WarappDirectBridge.identityState`).
   * Any change discards the cached account. Absent: only the lifetime bounds it.
   */
  identity?: () => Promise<string>;
  /** Test seam: the clock (ms) for the cache lifetime (default `Date.now`). */
  now?: () => number;
}

/**
 * How long a read may reuse the signed-in account. Short: on the browser bridge
 * the tab can be signed in as someone else without any state this process sees.
 */
export const IDENTITY_TTL_MS = 60_000;

const onBridge = (url: URL) => BRIDGE_DOMAINS.some((d) => url.hostname === d || url.hostname.endsWith(`.${d}`));

interface BundleFetchLimits {
  /** Headers and body together (default {@link BUNDLE_FETCH_TIMEOUT_MS}). */
  timeoutMs?: number;
  /** Enforced while the body streams (default {@link BUNDLE_MAX_BYTES}). */
  maxBytes?: number;
}

/**
 * Read a response body as UTF-8, cancelling it as soon as it passes `maxBytes` or `signal` aborts
 * (the download timed out): nothing keeps pulling the body in the background after that, even when
 * the fetch itself ignored the signal.
 */
async function readCapped(res: Response, maxBytes: number, what: string, signal: AbortSignal): Promise<string> {
  const tooLarge = () => new Error(`${what} is larger than ${maxBytes} bytes`);
  const aborted = () => (signal.reason instanceof Error ? signal.reason : new Error(`${what} was aborted`));
  if (signal.aborted) {
    await res.body?.cancel().catch(() => {});
    throw aborted();
  }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw aborted();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      chunks.push(value);
    }
    // Decoded as `Response.text()` decodes (a leading byte-order mark dropped), so the cached
    // bundle is the same text the unbounded read produced.
    return new TextDecoder().decode(Buffer.concat(chunks));
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/**
 * GET a URL as text: war.app pages through the signed-in tab (the bridge's
 * only domain), the CDN-hosted bundle directly — with a timeout over the whole
 * download and a byte cap enforced while the body streams, so an endless or
 * enormous response is cut off rather than buffered.
 */
export function bundleFetcher(bridge: ReadyFetchBridge, fetchImpl: typeof fetch = fetch, limits: BundleFetchLimits = {}) {
  const timeoutMs = limits.timeoutMs ?? BUNDLE_FETCH_TIMEOUT_MS;
  const maxBytes = limits.maxBytes ?? BUNDLE_MAX_BYTES;
  return async (url: string): Promise<string> => {
    const u = new URL(url);
    if (onBridge(u)) {
      const res = await (await bridge.ready()).fetch({ method: 'GET', path: u.href });
      if (res.status !== 200) throw new Error(`war.app answered HTTP ${res.status} for ${u.pathname}`);
      return res.body;
    }
    const ac = new AbortController();
    // Raced as well as signalled, so a fetch that ignores the signal still cannot hang the load; the
    // body reader is cancelled on the same signal, so nothing keeps pulling after the timeout.
    const timedOut = new Error(`${u.hostname} timed out after ${timeoutMs} ms fetching the client bundle`);
    const download = (async () => {
      const res = await fetchImpl(u.href, { redirect: 'error', signal: ac.signal });
      if (!res.ok) throw new Error(`${u.hostname} answered HTTP ${res.status} for the client bundle`);
      return readCapped(res, maxBytes, `the client bundle from ${u.hostname}`, ac.signal);
    })();
    // mcp-utils' withTimeout clears its timer either way and absorbs a download still settling after the deadline.
    return await withTimeout(download, timeoutMs, { onTimeout: () => ac.abort(timedOut), error: () => timedOut });
  };
}

/** What to do about a frozen tab, said on every bridged `/Services` timeout (#130). */
export const FROZEN_TAB_HINT =
  'Chrome freezes background tabs, and war.app calls are relayed through a page tab: a frozen tab stalls them ' +
  'while page reads still work. Reload or focus a war.app tab, then check the game before retrying.';

/** The frozen-tab hint in one line, for a tool description. */
export const FROZEN_TAB_LINE = 'A bridged call that times out usually means Chrome froze the war.app tab: reload or focus it, then check the game before retrying.';

/** A bridge timeout (fetchproxy's `FetchproxyTimeoutError`, matched by name across package copies). */
const isBridgeTimeout = (e: unknown): e is Error => e instanceof Error && e.name === 'FetchproxyTimeoutError';

/**
 * The bridge with its `/Services` POST timeouts carrying {@link FROZEN_TAB_HINT}: the message is
 * kept whole (it says whether the call may already have run), only the hint is added.
 */
function withFrozenTabHint(bridge: ReadyBridge): ReadyBridge {
  return {
    fetch: async (init) => {
      try {
        return await bridge.fetch(init);
      } catch (e) {
        if (!isBridgeTimeout(e)) throw e;
        throw new McpToolError(e.message, { kind: 'unknown', hint: FROZEN_TAB_HINT, cause: e });
      }
    },
  };
}

type ReadyBridge = Awaited<ReturnType<ReadyFetchBridge['ready']>>;

/** A failed send's message for a result warning, with the frozen-tab hint when it was a bridge timeout. */
export function failureText(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return e instanceof McpToolError && e.hint === FROZEN_TAB_HINT ? `${message} ${FROZEN_TAB_HINT}` : message;
}

export function createLiveContext(opts: LiveContextOptions): LiveContext {
  const rpc = new WarappRpc({
    bridge: async () => withFrozenTabHint(await opts.bridge.ready()),
    ...(opts.env ? { env: opts.env as NodeJS.ProcessEnv } : {}),
  });
  const dir = dataDir(opts.env);
  const provider = new BundleProvider({
    dataDir: dir,
    archive: opts.bundleArchive,
    fetchText: bundleFetcher(opts.bridge, opts.fetchImpl),
  });
  const load = opts.bundle ?? (() => provider.get());
  let lastBundle: ClassReader | undefined;
  const fetchText = bundleFetcher(opts.bridge, opts.fetchImpl);
  const identity = opts.identity ?? (async () => '');
  const now = opts.now ?? Date.now;
  // The account behind the transport can change under a running process (a
  // relink, or an expired direct session falling back to a tab signed in as
  // someone else), so a success is kept only under the state key it was read
  // in, and only for IDENTITY_TTL_MS. A failure (bridge down, signed out) is
  // never kept: the next call retries. Every read takes a generation number
  // when it starts, and only a read newer than the last one that settled may
  // set or clear the cache, so a slow, older read finishing after a fresh one
  // never overwrites it; forgetIdentity makes every read in flight older. The
  // token is kept as TEXT: its check digits, a leading 0 included, are part of
  // it (#130).
  let cached: { key: string; at: number; token: string } | undefined;
  let started = 0;
  let settled = 0;
  const tokenText = async (o: { fresh?: boolean } = {}): Promise<string | undefined> => {
    if (!o.fresh && cached && now() - cached.at < IDENTITY_TTL_MS && cached.key === (await identity())) {
      return cached.token;
    }
    const gen = ++started;
    const before = await identity();
    const t = await fetchText(INVITE_TOKEN_URL)
      .then(parseInviteTokenText)
      .catch(() => undefined);
    if (gen <= settled) return t;
    if (t === undefined) {
      settled = gen;
      cached = undefined;
      return t;
    }
    // Kept only when the state did not move during the read. If it did (the
    // read itself fell back, or a concurrent call moved the router), the answer
    // may come from either leg, so it is returned but not cached: the next
    // resolve re-reads under the settled state.
    const after = await identity();
    if (gen <= settled) return t;
    settled = gen;
    cached = before === after ? { key: after, at: now(), token: t } : undefined;
    return t;
  };
  const myIdentity = async (o: { fresh?: boolean } = {}): Promise<{ token: number; inGameId: number } | undefined> => {
    const t = await tokenText(o);
    return t === undefined ? undefined : { token: Number(t), inGameId: inGameId({ id: Number(t), feedId: t }) };
  };
  return {
    myInviteToken: async (o) => (await myIdentity(o))?.token,
    myInGameId: async (o) => (await myIdentity(o))?.inGameId,
    myIdentity,
    forgetIdentity: () => {
      cached = undefined;
      settled = started;
    },
    gameFacts: createGameFacts(),
    cachedInviteToken: () => (cached && now() - cached.at < IDENTITY_TTL_MS ? Number(cached.token) : undefined),
    fetchPage: fetchText,
    dataDir: dir,
    decisionLog: decisionLogMode(opts.env ?? process.env),
    chatAutomation: chatAutomationMode(opts.env ?? process.env),
    chatBlocksTurn: chatBlocksTurnMode(opts.env ?? process.env),
    hosted: isHosted(opts.env ?? process.env),
    hostSignIn: hostedSession(opts.env ?? process.env) !== null,
    client: opts.client,
    rpc,
    decoderReport: () => lastBundle?.report?.(),
    bundle: async () => {
      try {
        const b = await load();
        lastBundle = b;
        return b;
      } catch (e) {
        // A refused or failed load means boards are not being decoded: the earlier bundle is no longer
        // what stands behind them, so it is not reported as the decoder (#148).
        lastBundle = undefined;
        if (e instanceof McpToolError) throw e;
        throw new McpToolError(`Could not load war.app's client bundle: ${e instanceof Error ? e.message : String(e)}`, {
          kind: 'unknown',
          hint: 'The live-game tools decode the board with the war.app web client. Make sure a signed-in war.app tab is open and paired, then retry.',
          cause: e,
        });
      }
    },
  };
}

/**
 * The account a write's gate binds (`gate.account`): the signed-in account's
 * GameFeed id, read fresh in the plan step. Binding it makes the confirmToken
 * and the elicitation approval commit to the account, so an approval given for
 * one account never acts as another: the token minted for A's preview fails to
 * validate once the plan resolves B. `undefined` (account unknown) binds as absent.
 */
export function writeAccount(token: number | string | undefined): string | undefined {
  return token === undefined ? undefined : String(token);
}

/**
 * The second read of the signed-in account when the first one in a write's execute step reads nothing: after
 * `delayMs`, once, and only when that first read failed fast (within `fastFailMs`): a slow failure — a bridged read
 * timing out at 30 s — is not waited on again, or the confirm could outlast the client's own timeout. `sleep` and
 * `now` (milliseconds) are replaceable so tests never wait.
 */
export const ACCOUNT_READ_RETRY: { delayMs: number; fastFailMs: number; sleep: (ms: number) => Promise<void>; now: () => number } = {
  delayMs: 500,
  fastFailMs: 5_000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => performance.now(),
};

/** The refusal's hint when the account cannot be read: the token and the turn path named only where they apply. */
function unreadAccountHint(): string {
  const call = currentWriteCall();
  const tab = 'Make sure a signed-in war.app tab is open and paired (or the linked session is current), then preview the action again';
  if (!call?.byToken) return `${tab}.`;
  const turn = call.tool === 'warapp_submit_turn' ? ' (for a turn: warapp_check_plan with prepare_submit: true, or warapp_submit_turn without the token)' : '';
  return `The confirmToken is used up: do not retry warapp_confirm with it. ${tab}${turn}, and confirm the new token.`;
}

/**
 * Refuse a write's execute step unless the signed-in account is still the one
 * its plan bound (`approved`, from {@link writeAccount}). Plan and execute are
 * separated by the user's confirmation, and the account behind the transport
 * can change in between (a relink, an expired direct session falling back to a
 * tab signed in as someone else). The confirmToken rail is covered by the
 * gate's binding; this covers elicitation, where plan and execute run in one
 * call. Nothing is checked when the plan bound no account.
 */
export async function requireApprovedAccount(
  ctx: Pick<LiveContext, 'myInviteToken'>,
  approved: string | undefined,
): Promise<void> {
  if (approved === undefined) return;
  const started = ACCOUNT_READ_RETRY.now();
  let now = await ctx.myInviteToken({ fresh: true });
  // An unreadable account is read once more after a short wait when the read failed fast (a confirm once failed on one
  // dropped read); a slow failure is not retried, nor is a read of another account.
  if (now === undefined && ACCOUNT_READ_RETRY.now() - started <= ACCOUNT_READ_RETRY.fastFailMs) {
    await ACCOUNT_READ_RETRY.sleep(ACCOUNT_READ_RETRY.delayMs);
    now = await ctx.myInviteToken({ fresh: true });
  }
  if (now === undefined) {
    throw new McpToolError('Could not confirm which war.app account is signed in, so nothing was sent.', { hint: unreadAccountHint() });
  }
  if (String(now) !== approved) {
    throw new McpToolError('The signed-in war.app account changed since this action was previewed, so nothing was sent.', {
      hint: 'Preview the action again: it will be checked for the account that is signed in now.',
    });
  }
}

/**
 * The MoveOrder that makes the first turn a speed race ("No-luck cycle": the
 * players who enter their first orders — or, in manual distribution, their
 * picks — fastest move first). Read from the client bundle: in such a game
 * war.app withholds the board until the player presses Begin (BeginFirstTurn,
 * method 78), which starts their first-turn timer.
 */
export const SPEED_FIRST_TURN_MOVE_ORDER = 'NoLuckCycle';

/**
 * Whether a game with no board is waiting for this player to press Begin: it is
 * on its first turn (or picking), and its move order is the speed first turn —
 * or GameFeed did not say, since the web client shows Begin whenever a playing
 * seat has no standing.
 */
function awaitsBegin(game: Game): boolean {
  if (game.state !== 'Playing' && game.state !== 'DistributingTerritories') return false;
  if ((game.numberOfTurns ?? 0) > 0) return false;
  const order = game.settings?.moveOrder;
  return order === undefined || order === SPEED_FIRST_TURN_MOVE_ORDER;
}

/** What to say when the board is hidden until Begin. */
function beginFirstError(game: Game): McpToolError {
  const picking = game.state === 'DistributingTerritories';
  return new McpToolError(
    `war.app has no board for game ${game.id} yet: this game's first turn starts when you press Begin — call ` +
      (picking
        ? 'warapp_begin_turn, then choose and submit your picks at once: Begin starts the timer.'
        : 'warapp_begin_turn, then plan and submit at once: Begin starts the turn timer.'),
    {
      hint:
        'The first turn is a speed race (move order "No-luck cycle"): the players who ' +
        (picking ? 'pick fastest get their picks in a conflict.' : 'commit their first orders fastest move first.') +
        ' Call warapp_begin_turn only when ready to act straight away.',
    },
  );
}

/** The game's live board through the bridge; throws when war.app has none for it. */
export async function loadLiveTerritories(ctx: LiveContext, game: Game): Promise<LiveTerritory[]> {
  return (await loadLiveGame(ctx, game)).territories;
}

/** Where a build of this server that speaks war.app's newer client is published, named while a stand-in decodes and once its window closes. */
const SERVER_RELEASES = 'https://github.com/chrischall/warapp-mcp/releases';

/**
 * One line for a tool's warnings while a stand-in decodes: war.app ships a client this server cannot read
 * yet, so an older build it still answers is decoding, since when. `undefined` without a stand-in.
 */
export function standInLine(w: StandInWindow | undefined): string | undefined {
  if (!w) return undefined;
  return (
    `war.app ships a client this server cannot read yet (${w.refusedVersion}), so the client build ${w.version}, ` +
    `which war.app still answers, stands in and decodes the board (since ${w.since}). Boards still decode exactly; ` +
    `war.app may stop answering the old build at any time, and this server then needs its update (#340, ${SERVER_RELEASES}).`
  );
}

/** The stand-in window of the bundle this process decodes with, if one stands in (never loads one). */
export function standInOf(ctx: Pick<LiveContext, 'decoderReport'>): StandInWindow | undefined {
  return ctx.decoderReport()?.standIn;
}

/**
 * war.app no longer answers the build that stands in: its reply did not decode with it (bytes left over, an
 * unknown frame) or came in another protocol version. Nothing was decoded.
 */
export class StandInClosedError extends McpToolError {
  override name = 'StandInClosedError';
  constructor(
    readonly window: StandInWindow,
    cause: unknown,
  ) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(
      `war.app no longer answers the client build ${window.version} this server has decoded with since ${window.since} ` +
        `(standing in for ${window.refusedVersion}, which this server cannot read yet): ${why} Nothing was decoded; ` +
        'the old client is no longer accepted, so this server needs the protocol update (#340).',
      {
        kind: 'unknown',
        hint: `The old client is no longer accepted: this server needs the protocol update (${SERVER_RELEASES}). Play in the war.app web client until then.`,
        cause,
      },
    );
  }
}

/** A failure that says the reply and the decoder disagree on the layout (or the protocol). */
const isLayoutFailure = (e: unknown): boolean =>
  e instanceof ProtocolVersionError || e instanceof LiveBoardFormatError || e instanceof ProtocolError || e instanceof InterpError;

/** `e`, or the window-closed error when it is a layout failure while a stand-in decodes. */
async function windowClosed(ctx: LiveContext, bundle: ClassReader | undefined, e: unknown): Promise<unknown> {
  if (!isLayoutFailure(e)) return e;
  const b = bundle ?? (await ctx.bundle().catch(() => undefined));
  const w = b?.report?.().standIn;
  return w ? new StandInClosedError(w, e) : e;
}

/**
 * GetLatestGameInfo for a game, decoded: the info (`null` when war.app sent none) and its current standing.
 * A standing that decodes with every byte read records the bundle as a build that works; a layout failure
 * while a stand-in decodes is the window-closed error.
 */
export async function readLatestBoard(ctx: LiveContext, gameId: number): Promise<{ info: unknown; territories: LiveTerritory[] | null }> {
  let bundle: ClassReader | undefined;
  try {
    const env = await ctx.rpc.call('GetLatestGameInfo', Method.GetLatestGameInfo, (w) => writeGetLatestGameInfoParams(w, gameId));
    bundle = await ctx.bundle();
    const info = readLatestGameInfo(bundle, env.body);
    const territories = standingFromInfo(info);
    if (territories) await bundle.markDecoded?.();
    return { info, territories };
  } catch (e) {
    throw await windowClosed(ctx, bundle, e);
  }
}

/** The live board plus the decoded LatestGameInfo (cards live there); throws when war.app has no board. */
export async function loadLiveGame(ctx: LiveContext, game: Game): Promise<{ territories: LiveTerritory[]; info: unknown }> {
  const { info, territories } = await readLatestBoard(ctx, game.id);
  if (!territories) {
    if (awaitsBegin(game)) throw beginFirstError(game);
    throw new McpToolError(`war.app has no board for game ${game.id} yet (game state: ${game.state}).`, {
      hint: 'A lobby has no board until territories are distributed. warapp_get_map works without one.',
    });
  }
  await readSplash(ctx, game, territories);
  return { territories, info };
}

/** The end-of-game pass's pick reader (`EndOfGameDeps.picks`) over this context. */
export const picksReader = (ctx: LiveContext) => (gameId: number, inGamePlayerId: number) => loadPicks(ctx, gameId, inGamePlayerId);

/** A player's current territory picks, in priority order. */
export async function loadPicks(ctx: LiveContext, gameId: number, inGamePlayerId: number): Promise<number[]> {
  const env = await ctx.rpc.call('GetTerritoryPicks', Method.GetTerritoryPicks, (w) =>
    writeGetTerritoryPicksParams(w, gameId, inGamePlayerId),
  );
  return readTerritoryPicks(env.body);
}
