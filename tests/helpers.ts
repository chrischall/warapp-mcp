import type { BlobStore } from '@chrischall/mcp-utils/export';
import { SERVER_INSTRUCTIONS } from '../src/tools/instructions.js';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness, parseToolResult, type TestHarness, type TestHarnessOptions } from '@chrischall/mcp-utils/test';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { MapCache } from '../src/client.js';
import type { DirectFetch } from '../src/direct/transport.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { registerAllTools, type ToolDeps } from '../src/tools/index.js';
import { CHAT_BUNDLE } from './protocol/chat-bundle.js';
import { fakeWarapp, mockWarappBridge, type MockBridgeServer, type WarappExchange } from './bridge-mock.js';
import { LIVE_BUNDLE } from './protocol/live-bundle.js';
import { withSocket, type FakeSocketIo } from './push/fake-socket.js';
import { MY_GAMES_BUNDLE } from './protocol/my-games-bundle.js';
import { NOTIFICATIONS_BUNDLE } from './protocol/notifications-bundle.js';
import { FRIENDS_BUNDLE } from './protocol/friends-bundle.js';
import { MAIL_BUNDLE } from './protocol/mail-bundle.js';
import { LADDERS_BUNDLE } from './protocol/ladders-bundle.js';
import { INVITE_CODE_BUNDLE } from './protocol/invite-code-bundle.js';
import { CLANS_BUNDLE } from './protocol/clans-bundle.js';
import { QUICKMATCH_BUNDLE } from './protocol/quickmatch-bundle.js';
import { TOURNAMENTS_BUNDLE } from './protocol/tournaments-bundle.js';
import { MODS_BUNDLE } from './protocol/mods-bundle.js';

export const EMAIL = 'player@example.com';
export const TOKEN = 'deadbeefcafef00d';
export const CREDS = { WARAPP_EMAIL: EMAIL, WARAPP_API_TOKEN: TOKEN };

/** The anonymized lobby fixture (map 39905, GetSettings=true), parsed fresh each call. */
export function lobbyFixture(): Record<string, unknown> {
  return JSON.parse(
    readFileSync(new URL('./fixtures/gamefeed-lobby-map39905.json', import.meta.url), 'utf8'),
  ) as Record<string, unknown>;
}

export type Call = { url: string; init: RequestInit };

/** A fetch stub answering every call with `body` (or the next of `bodies`, the last repeating). */
export function stubFetch(...bodies: unknown[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const body = bodies[Math.min(calls.length - 1, bodies.length - 1)];
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

export interface Harness {
  harness: TestHarness;
  /** The server's data directory (a temporary one unless the test chose it). */
  dataDir: string;
  /** GameFeed calls. */
  calls: Call[];
  /** Web-client frames the fake war.app answered (through the mock bridge). */
  exchanges: WarappExchange[];
  bridge: MockBridgeServer;
  /** The env object the server reads (the same reference, so a test can change it mid-call). */
  env: Record<string, string>;
  call: (name: string, args?: Record<string, unknown>) => Promise<CallToolResult>;
}

/** A fake war.app reply to one web-client request. */
export type WarappReply = (req: DecodedRequest, n: number) => Partial<ReplyFrame> | Promise<Partial<ReplyFrame>>;

/** The default fake war.app: every call answers "no result". */
const NO_RESULT: WarappReply = () => ({ body: (w) => w.bool(false) });

/**
 * A harness serving every tool, with credentials, a fresh map cache, GameFeed
 * answering with `feed` (the last repeating), a mock bridge whose fake war.app
 * answers with `warapp`, and the synthetic client bundle. Nothing reaches the
 * network.
 */
export async function liveHarness(
  opts: {
    feed?: unknown[];
    warapp?: WarappReply;
    pages?: Record<string, string>;
    socket?: FakeSocketIo;
    /** The server's data directory (`MCP_DATA_DIR`); default a fresh temporary one, never the real one. */
    dataDir?: string;
    /** Extra env for the server (e.g. a hosted marker, `WARAPP_TRANSPORT`). */
    env?: Record<string, string>;
    /** The direct leg's HTTPS seam (default: none — the real one is never reached in tests). */
    directFetch?: DirectFetch;
    /** Answer form elicitation (the client then advertises it, so writes confirm by elicitation). */
    elicitation?: TestHarnessOptions['elicitation'];
    /** The client bundle (default: the synthetic live + my-games bundle). */
    bundle?: WarappBundle;
    /** Called before each GameFeed call is answered (e.g. to hold one back); default none. */
    beforeFeed?: (url: string) => Promise<void>;
    /** The mcp-host blob store (upload slots, the state import); default none. */
    blobStore?: BlobStore;
    /** Where client builds are saved (`null`: nowhere); default as the server decides. */
    bundleArchive?: ToolDeps['bundleArchive'];
    /**
     * #875 A2: answer a GameFeed call with the `feed` body whose `id` is the URL's GameID (the first such, else the
     * call-order body), so a test whose tool skips some games' reads keeps each game's own answer.
     */
    feedById?: boolean;
    /** #1048: the call-timing log (src/call-timing.ts); default none, as locally. */
    callTiming?: ToolDeps['callTiming'];
  } = {},
): Promise<Harness> {
  const dataDir = opts.dataDir ?? mkdtempSync(join(tmpdir(), 'warapp-mcp-test-'));
  const feed = opts.feed?.length ? opts.feed : [lobbyFixture()];
  const stub = stubFetch(...feed);
  const { calls } = stub;
  const answer: typeof fetch = opts.feedById
    ? (async (url: string | URL, init?: RequestInit) => {
        const id = new URL(String(url)).searchParams.get('GameID');
        const body = feed.find((f) => typeof f === 'object' && f !== null && String((f as { id?: unknown }).id) === id);
        if (body === undefined) return stub.fetchImpl(url, init);
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch
    : stub.fetchImpl;
  const fetchImpl = (opts.beforeFeed
    ? async (url: string | URL, init?: RequestInit) => {
        await opts.beforeFeed!(String(url));
        return answer(url, init);
      }
    : answer) as typeof fetch;
  const fake = fakeWarapp(opts.warapp ?? NO_RESULT, opts.pages);
  const { bridge, mock } = mockWarappBridge(opts.socket ? withSocket(opts.socket, fake.handler) : fake.handler);
  const bundle = opts.bundle ?? new WarappBundle(`${LIVE_BUNDLE}\n${MY_GAMES_BUNDLE}\n${CHAT_BUNDLE}\n${NOTIFICATIONS_BUNDLE}\n${FRIENDS_BUNDLE}\n${MAIL_BUNDLE}\n${LADDERS_BUNDLE}\n${INVITE_CODE_BUNDLE}\n${CLANS_BUNDLE}\n${QUICKMATCH_BUNDLE}\n${TOURNAMENTS_BUNDLE}\n${MODS_BUNDLE}`, 'test');
  const env: Record<string, string> = { ...CREDS, MCP_DATA_DIR: dataDir, ...opts.env };
  const harness = await createTestHarness((s) =>
    registerAllTools(s, {
      env,
      fetchImpl,
      sleep: async () => {},
      mapCache: new MapCache(),
      bridge,
      bundle: async () => bundle,
      ...(opts.directFetch ? { directFetch: opts.directFetch } : {}),
      blobStore: opts.blobStore ?? null,
      ...(opts.bundleArchive !== undefined ? { bundleArchive: opts.bundleArchive } : {}),
      ...(opts.callTiming ? { callTiming: opts.callTiming } : {}),
    }),
    // The same instructions src/index.ts passes to runMcp.
    { instructions: SERVER_INSTRUCTIONS, ...(opts.elicitation ? { elicitation: opts.elicitation } : {}) },
  );
  return {
    harness,
    dataDir,
    calls,
    exchanges: fake.exchanges,
    bridge: mock,
    env,
    call: (name, args = {}) => harness.client.callTool({ name, arguments: args }) as Promise<CallToolResult>,
  };
}

/** {@link liveHarness} with GameFeed answering `bodies`. */
export function harnessFor(...bodies: unknown[]): Promise<Harness> {
  return liveHarness({ feed: bodies });
}

/** The JSON payload of a tool result. */
export function payload<T = Record<string, unknown>>(result: unknown): T {
  return parseToolResult<T>(result as CallToolResult);
}

/** The text of a (usually failing) tool result: mcp-utils' kit `textOf` (every text block, joined). */
export { textOf } from '@chrischall/mcp-utils/test';
