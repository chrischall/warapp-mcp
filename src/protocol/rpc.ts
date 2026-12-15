// One web-client RPC round trip: build the frame, POST it as hex through the
// browser bridge to https://war.app/Services?m=<name>&js=1, decode the reply
// envelope, and carry the server's MessageExtrasDown values into the next
// request's MessageExtrasUp, as the real client does (docs/WEB-PROTOCOL.md).
import { McpToolError } from '@chrischall/mcp-utils';
import type { FetchproxyFetchInit, FetchproxyFetchResult } from '@chrischall/mcp-utils/fetchproxy';
import { readEmail } from '../config.js';
import { scrubSecrets } from '../redact.js';
import { untrustedText } from '../untrusted-text.js';
import {
  decodeReplyEnvelope,
  encodeRequest,
  PROTOCOL_VERSION,
  fromHex,
  ProtocolError,
  toHex,
  type ExtrasDown,
  type ExtrasUp,
  type ReplyEnvelope,
  type Writer,
} from './codec.js';
import { Method } from './methods.js';

/** The client version string the current web client sends. */
export const CLIENT_VERSION = 'v6.10.0.2';
/** EnumSerialization_Platform: the website. */
export const PLATFORM_WEBSITE = 15;
/**
 * Server-info versions for the first request of a process, before any reply
 * has supplied the real ones (the values the web client was observed sending).
 */
export const INITIAL_SERVER_INFO_A = 348;
export const INITIAL_SERVER_INFO_B = 88732;

const SERVICES_URL = 'https://war.app/Services';
const CONTENT_TYPE = 'application/x-www-form-urlencoded; charset=UTF-8';

/** Methods whose frame carries no auth block. */
const NO_AUTH_METHODS: ReadonlySet<number> = new Set([
  Method.GetMapDetails,
  // #637: the client sends these ladder reads without one (anyone may view a ladder).
  Method.GetLadderSeasons,
  Method.GetLadderPlayers,
  Method.GetLadderGames,
  Method.GetTemplate,
  // #639: the client writes nothing after the header for these (bundle-read, UNVERIFIED live).
  Method.GetClans,
  Method.GetOpenClans,
  Method.GetClanWars,
  // #638: the client writes no auth block for these two (read from the 6.09 bundle, UNVERIFIED live).
  Method.GetTemplateLengths,
  Method.GetQuickmatchLeaderboards,
  // #860: a game's settings (the mods' settings text); the client writes only the game id (bundle-read, UNVERIFIED live).
  Method.GetGameSettings,
]);

/** Whether a method's parameters start with the auth (email) block. */
export function methodTakesAuth(methodId: number): boolean {
  return !NO_AUTH_METHODS.has(methodId);
}

/**
 * The web client's own wording for the server error codes this server can
 * meet (11, 51, 208: order commits; 33, 36, 333: chat; 254, 473, 750: joining
 * an open seat; 88: any game call).
 * 51 (`MustUseCard`, verified live) has no client wording; this is ours.
 */
export const SERVER_ERROR_MESSAGES: Readonly<Record<number, string>> = {
  // AuthFailed (live 2026-11-17): war.app's answer when the request's session is not signed in.
  3: 'war.app refused the request as not signed in (AuthFailed): the war.app session this server uses is signed out.',
  10: 'war.app refused the order sequence — card plays must come in turn-phase order.',
  11: 'Your orders deploy more or fewer armies than you are receiving this turn. Please verify your orders deploy the correct number.',
  51: 'You hold more cards than this game allows, so war.app requires you to play or discard one this turn.',
  33: 'Oops! This message is too long. Try breaking it into multiple smaller messages.',
  36: 'Your message was not sent because you have been sending too many messages to this game. Please try again later.',
  88: 'This game has been deleted.',
  208: 'The game has already advanced to the next turn. Please refresh.',
  333: 'This game has been archived and can no longer receive new chat.',
  254: 'Sorry, your slot was assigned to someone else by the game creator. Please ask the game creator to open up your slot.',
  473: "You don't have enough coins to join this game. Please deposit some coins and try again.",
  750: 'Sorry, the slot you joined is no longer available. Please try again with a different slot.',
  // #332, commerce games: the client names these but shows no wording; these are ours.
  593: 'war.app worked out a different gold cost for these orders than the client did (ExpectedCostInaccurate).',
  596: 'In a commerce game every deploy must be paid for in gold (DeploymentsCannotBeFree).',
  597: 'You do not have enough gold for these orders (InsufficientGold): deploy fewer armies or buy fewer cities.',
  599: 'Only one purchase order may be sent in a turn (CannotSendDuplicatePurchaseOrders).',
  600: 'A city can only be built on a territory you hold (CannotBuildCityOnAnotherPlayersTerritory).',
  601: 'The number of cities to build cannot be negative (CannotBuildNegativeCitites).',
  602: 'This game does not allow cities (CannotBuildCities).',
};

/** The longest slice of an unmapped server message shown to the caller. */
const MAX_SERVER_MESSAGE = 200;

/**
 * war.app answered in another protocol version than the one every reader here reads: a reply framed for
 * another version would decode into wrong values, not an error (#131), so it is never decoded.
 */
export class ProtocolVersionError extends McpToolError {
  override name = 'ProtocolVersionError';
  constructor(
    methodName: string,
    readonly answered: number,
  ) {
    super(`war.app answered ${methodName} in protocol version ${answered}; this server reads version ${PROTOCOL_VERSION}.`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; this server needs an update to read it.',
    });
  }
}

/** A ServerException reply (envelope kind 5). */
export class WarappServerError extends McpToolError {
  override name = 'WarappServerError';
  constructor(
    readonly code: number,
    message: string,
    hint?: string,
  ) {
    super(message, { kind: 'unknown', ...(hint ? { hint } : {}) });
  }
}

/**
 * #272: a failure before the request left this process (the email unread, the frame not built, the
 * bridge not ready): the request was never sent, so nothing changed. {@link WarappRpc.call} marks such
 * an error; a write reads it with {@link notSent} and says so, instead of calling the outcome unknown.
 */
const NOT_SENT = Symbol('warapp.requestNotSent');

/** Mark `e` (made an Error when it is not one) as raised before the request was sent. */
function markNotSent(e: unknown): Error {
  const err = e instanceof Error ? e : new Error(String(e));
  (err as unknown as Record<symbol, true>)[NOT_SENT] = true;
  return err;
}

/** Whether `e` was raised before the request was sent ({@link markNotSent}). */
export function notSent(e: unknown): boolean {
  return e instanceof Error && (e as unknown as Record<symbol, unknown>)[NOT_SENT] === true;
}

/** The part of the bridge transport a call uses. */
interface RpcBridge {
  fetch(init: FetchproxyFetchInit): Promise<FetchproxyFetchResult>;
}

interface WarappRpcOptions {
  /** The started bridge (e.g. `() => bridge.ready()`). */
  bridge: () => Promise<RpcBridge>;
  /** The signed-in account's email. Defaults to `WARAPP_EMAIL` from `env`. */
  email?: () => string;
  env?: NodeJS.ProcessEnv;
}

/**
 * The web-client RPC channel. Hold ONE per process: message numbers count up
 * per instance and the echoed extras live on it.
 */
export class WarappRpc {
  private readonly bridge: () => Promise<RpcBridge>;
  private readonly email: () => string;
  private nextMsgNum = 1;
  /** #629: the newest UnreadMailCheckResults a reply carried (its two flags and date). */
  private lastUnreadMail: { flags: [boolean, boolean]; checked: Date | null; receivedAt: Date } | null = null;
  private state: ExtrasUp = {
    dict: new Map(),
    client: CLIENT_VERSION,
    serverInfoVersionA: INITIAL_SERVER_INFO_A,
    serverInfoVersionB: INITIAL_SERVER_INFO_B,
    fDb: null,
    kFa: null,
    platform: PLATFORM_WEBSITE,
  };

  constructor(opts: WarappRpcOptions) {
    this.bridge = opts.bridge;
    this.email = opts.email ?? (() => readEmail(opts.env));
  }

  /**
   * #629: the newest unread-mail check war.app piggybacked on a reply (`MessageExtrasDown`'s UnreadMailCheckResults),
   * `null` until one has: its two flags in read order, its date and when it arrived.
   */
  get unreadMail(): { flags: [boolean, boolean]; checked: Date | null; receivedAt: Date } | null {
    return this.lastUnreadMail ? { ...this.lastUnreadMail, flags: [...this.lastUnreadMail.flags] } : null;
  }

  /** A copy of the MessageExtrasUp the next request will carry. */
  get extras(): ExtrasUp {
    return { ...this.state, dict: this.state.dict === null ? null : new Map(this.state.dict) };
  }

  /**
   * Send one request and return its reply envelope, `body` positioned at the
   * method's result. A ServerException reply throws {@link WarappServerError}.
   */
  async call(methodName: string, methodId: number, writeParams?: (w: Writer) => void): Promise<ReplyEnvelope> {
    // Resolve the email first, so a missing one fails before anything is sent. #272: every failure
    // up to the bridge's fetch is marked as one before sending (`notSent`).
    let frame: Uint8Array;
    let bridge: RpcBridge;
    let email: string | null;
    let msgNum: number;
    try {
      email = methodTakesAuth(methodId) ? this.email() : null;
      msgNum = this.nextMsgNum++;
      frame = encodeRequest({
        method: methodId,
        msgNum,
        extras: this.extras,
        email,
        ...(writeParams ? { params: writeParams } : {}),
      });
      bridge = await this.bridge();
    } catch (e) {
      throw markNotSent(e);
    }
    const res = await bridge.fetch({
      method: 'POST',
      path: `${SERVICES_URL}?m=${encodeURIComponent(methodName)}&js=1`,
      headers: { 'content-type': CONTENT_TYPE },
      body: toHex(frame),
    });
    if (res.status !== 200) {
      throw new McpToolError(`war.app answered HTTP ${res.status} to ${methodName}.`, {
        status: res.status,
        kind: 'http',
      });
    }

    const env = this.decode(methodName, res.body);
    if (env.msgNum !== msgNum) {
      throw new McpToolError(
        `war.app answered ${methodName} with message number ${env.msgNum}, expected ${msgNum}.`,
        { kind: 'unknown' },
      );
    }
    if (env.version !== PROTOCOL_VERSION) {
      // Every reader (the bundle's, and methods.ts) reads the layout of PROTOCOL_VERSION: a reply
      // framed for another version would decode into wrong values, not an error (#131).
      throw new ProtocolVersionError(methodName, env.version);
    }
    if (env.method !== methodId) {
      throw new McpToolError(`war.app answered ${methodName} (method ${methodId}) with method ${env.method}.`, {
        kind: 'unknown',
      });
    }
    if (env.extrasDown) this.echo(env.extrasDown);
    if (env.error) throw serverError(methodName, env.error.code, env.error.message, email);
    return env;
  }

  private decode(methodName: string, body: string): ReplyEnvelope {
    let bytes: Uint8Array;
    try {
      bytes = fromHex(body);
    } catch {
      throw new McpToolError(
        `war.app did not answer ${methodName} with a protocol frame. Make sure a war.app tab is open and ` +
          'signed in, then retry.',
        { kind: 'unknown' },
      );
    }
    try {
      return decodeReplyEnvelope(bytes);
    } catch (e) {
      if (!(e instanceof ProtocolError)) throw e;
      throw new McpToolError(`Could not decode war.app's reply to ${methodName}: ${e.message}`, {
        kind: 'unknown',
        cause: e,
      });
    }
  }

  /** Carry the reply's server-info versions and notification time forward. */
  private echo(down: ExtrasDown): void {
    if (down.serverInfo) {
      this.state.serverInfoVersionA = down.serverInfo.serverInfoVersionA;
      this.state.serverInfoVersionB = down.serverInfo.serverInfoVersionB;
    }
    if (down.unreadMail) {
      this.state.kFa = down.unreadMail.kFa;
      this.lastUnreadMail = { flags: [down.unreadMail.cYa, down.unreadMail.h9], checked: down.unreadMail.kFa, receivedAt: new Date() };
    }
  }
}

/** war.app's `ClientOutOfDate`: the protocol this server speaks is older than war.app still accepts. */
export const CLIENT_OUT_OF_DATE = 48;
/** war.app's `ClientVersionTooHigh`: the client version this server sends is newer than war.app knows. */
export const CLIENT_VERSION_TOO_HIGH = 49;

/**
 * war.app refused this server's client as out of date (48) or too new (49). Probed live 2026-11-17: war.app
 * keeps answering about 21 older protocols, and a request below that window gets 48 — the sign that war.app
 * has retired the protocol this server speaks, which no retry or relink fixes: only the update in
 * docs/CLIENT-RELEASES.md ("Updating to a new client") does.
 */
export class ClientOutOfDateError extends WarappServerError {
  override name = 'ClientOutOfDateError';
  constructor(methodName: string, code: number) {
    super(
      code,
      code === CLIENT_OUT_OF_DATE
        ? `war.app refused ${methodName} as ClientOutOfDate (war.app error 48): it no longer accepts protocol ` +
            `${PROTOCOL_VERSION}, the one this server speaks, so every war.app call through the web protocol will fail ` +
            'until this server is updated to war.app’s current client.'
        : `war.app refused ${methodName} as ClientVersionTooHigh (war.app error 49): it does not know client ` +
            `${CLIENT_VERSION}, the version this server sends.`,
      'This server needs an update to war.app’s current client: see docs/CLIENT-RELEASES.md, "Updating to a new ' +
        'client". Retrying or signing in again will not help.',
    );
  }
}

function serverError(methodName: string, code: number, message: string | null, email: string | null): WarappServerError {
  if (code === CLIENT_OUT_OF_DATE || code === CLIENT_VERSION_TOO_HIGH) return new ClientOutOfDateError(methodName, code);
  const known = SERVER_ERROR_MESSAGES[code];
  if (known) return new WarappServerError(code, `${known} (war.app error ${code})`);
  // Unmapped: the message can be a whole server stack trace — keep its first
  // line, with the account email scrubbed out (any letter case, raw or
  // percent/form-encoded), then cleaned, capped and delimited as untrusted text
  // (control, invisible and bidi characters gone, quotes neutralised): it is
  // war.app's words, and a thrown error sits outside the untrusted envelope.
  let detail = (message ?? '').split(/\r?\n/, 1)[0]!.trim();
  if (email) detail = scrubSecrets(detail, [{ value: email, anyCase: true }], '[email]');
  const base = `war.app refused ${methodName} (server error ${code}).`;
  const shown = untrustedText(detail, MAX_SERVER_MESSAGE);
  return new WarappServerError(code, shown === untrustedText('') ? base : `${base} ${shown}`);
}
