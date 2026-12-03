// How often the direct→bridge fallback notice reaches the log. The owner saw the
// line "a LOT": every process with no session linked, every connection's router
// rebuild, and every hosted retry that walled again printed it once more. One
// event (or one unchanged state) is one line now. SYNTHETIC tokens only.
import { describe, expect, it, vi } from 'vitest';
import type { FetchproxyFetchInit, FetchproxyFetchResult } from '@chrischall/mcp-utils/fetchproxy';
import { encodeReply, toHex } from '../../src/protocol/codec.js';
import { HOST_TOKEN_ENV, SESSION_HOST } from '../../src/direct/session.js';
import { HOSTED_MARKERS } from '../../src/hosted.js';
import {
  createDirectFirstBridge,
  HOST_SIGN_IN_ADVICE,
  SIGNED_IN_PROBE_URL,
  WALL_RETRY_MAX_MS,
  type DirectFetch,
  type DirectFetchResult,
} from '../../src/direct/transport.js';
import type { WarappBridge } from '../../src/transport-bridge.js';

const HOST_TOKEN = 'synthetic-host-captured-token-0123456789';
const hostedEnv = () => ({ [HOSTED_MARKERS[0]]: 'x', [HOST_TOKEN_ENV]: HOST_TOKEN }) as NodeJS.ProcessEnv;
const localEnv = {} as NodeJS.ProcessEnv;

const OK_FRAME = toHex(encodeReply({ method: 50, msgNum: 1 }));
const servicesUrl = 'https://war.app/Services?m=GetMyGames&js=1';
const servicesPost: FetchproxyFetchInit = { method: 'POST', path: servicesUrl, body: 'abcd' };
const page: FetchproxyFetchInit = { method: 'GET', path: 'https://war.app/MultiPlayer' };
const SIGNED_OUT_PAGE: DirectFetchResult = {
  status: 200,
  body: '<form id="LoginForm"><input type="password" name="Password"></form>',
  url: 'https://war.app/LogIn?AuthNeeded=true&ReturnURL=%2FInviteToken',
};

function fakeBridge(): WarappBridge {
  return {
    ready: async () => ({
      fetch: async (): Promise<FetchproxyFetchResult> => ({ status: 200, body: 'deadbeef', url: servicesUrl }),
    }),
    transport: () => ({ role: null }),
  } as unknown as WarappBridge;
}

describe('the fallback notice: one line per change, not per call, router or retry', () => {
  it('no session linked: one short info line per process, however many calls and routers', async () => {
    const log = vi.fn();
    const directFetch = vi.fn<DirectFetch>();
    // Two routers in one process (each connection builds its own), 20 calls in all.
    for (let r = 0; r < 2; r++) {
      const router = createDirectFirstBridge({
        store: { read: async () => null },
        makeBridge: fakeBridge,
        env: localEnv,
        mode: 'auto',
        directFetch,
        log,
      });
      for (let i = 0; i < 10; i++) await (await router.ready()).fetch(i % 2 ? page : servicesPost);
      expect(router.status().transport).toBe('fetchproxy');
      expect(router.wall()).toMatchObject({ kind: 'session', reason: 'no war.app session is linked', retryAt: null });
    }
    expect(directFetch).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]![0]);
    // Informational, not a failure: it names the bridge and how to use the direct leg.
    expect(line).not.toMatch(/unavailable|fail/i);
    expect(line).toMatch(/No war\.app session is linked/);
    expect(line).toMatch(/warapp_link_session/);
  });

  it('hosted signed out: the first wall logs with its advice, 5 retries that wall again do not, recovery logs once', async () => {
    let t = Date.parse('2026-11-17T00:00:00.000Z');
    const state = { reply: SIGNED_OUT_PAGE };
    const directFetch: DirectFetch = async (url, init) => {
      if (url === SIGNED_IN_PROBE_URL && init.method === 'GET') return SIGNED_OUT_PAGE;
      return state.reply;
    };
    const log = vi.fn();
    const router = createDirectFirstBridge({
      store: { read: async () => null },
      makeBridge: fakeBridge,
      env: hostedEnv(),
      mode: 'auto',
      directFetch,
      log,
      now: () => t,
    });

    await (await router.ready()).fetch(page);
    expect(log).toHaveBeenCalledTimes(1);
    const first = String(log.mock.calls[0]![0]);
    expect(first).toMatch(/signed out/);
    expect(first).toContain(HOST_SIGN_IN_ADVICE);
    expect(first).toContain(SESSION_HOST);
    expect(first).not.toContain(HOST_TOKEN);

    // Five retries in a row, each walling again: the wall info moves on, the log does not.
    for (let i = 0; i < 5; i++) {
      t += WALL_RETRY_MAX_MS;
      await (await router.ready()).fetch(page);
      expect(router.wall()).toMatchObject({ kind: 'session', since: new Date(t).toISOString() });
    }
    expect(log).toHaveBeenCalledTimes(1);

    // Recovery: the next retry answers 200 on the direct leg — one line.
    t += WALL_RETRY_MAX_MS;
    state.reply = { status: 200, body: OK_FRAME, url: servicesUrl };
    await (await router.ready()).fetch(servicesPost);
    await (await router.ready()).fetch(servicesPost);
    expect(router.status().transport).toBe('direct');
    expect(router.wall()).toBeNull();
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[1]![0])).toMatch(/direct transport is back/i);

    // A wall after the recovery is news again: it logs, with its advice.
    t += 1;
    state.reply = SIGNED_OUT_PAGE;
    await (await router.ready()).fetch(page);
    expect(log).toHaveBeenCalledTimes(3);
    expect(String(log.mock.calls[2]![0])).toContain(HOST_SIGN_IN_ADVICE);
  });

  it('#844 item 8: walls and recovery are quieted per router, so one connection never masks or re-opens another', async () => {
    let t = Date.parse('2026-11-17T00:00:00.000Z');
    const replies: Record<'a' | 'b', DirectFetchResult> = { a: SIGNED_OUT_PAGE, b: SIGNED_OUT_PAGE };
    const fetchFor =
      (k: 'a' | 'b'): DirectFetch =>
      async (url, init) => {
        if (url === SIGNED_IN_PROBE_URL && init.method === 'GET') return replies[k].status === 200 ? { status: 200, body: 'Your invite token is 1', url } : SIGNED_OUT_PAGE;
        return replies[k];
      };
    const log = vi.fn();
    const make = (k: 'a' | 'b') =>
      createDirectFirstBridge({
        store: { read: async () => null },
        makeBridge: fakeBridge,
        env: hostedEnv(),
        mode: 'auto',
        directFetch: fetchFor(k),
        log,
        now: () => t,
      });
    const a = make('a');
    const b = make('b');
    // Each connection's first wall is its own news.
    await (await a.ready()).fetch(page);
    await (await b.ready()).fetch(page);
    expect(log).toHaveBeenCalledTimes(2);
    // A recovers: one line, for A.
    t += WALL_RETRY_MAX_MS;
    replies.a = { status: 200, body: OK_FRAME, url: servicesUrl };
    await (await a.ready()).fetch(servicesPost);
    expect(log).toHaveBeenCalledTimes(3);
    expect(String(log.mock.calls[2]![0])).toMatch(/direct transport is back/i);
    // B's retry walls again for the same reason: nothing new for B, whatever A did meanwhile.
    await (await b.ready()).fetch(page);
    expect(b.wall()).toMatchObject({ kind: 'session' });
    expect(log).toHaveBeenCalledTimes(3);
  });

  it('a wall of another kind logs even straight after one that was quieted', async () => {
    let t = Date.parse('2026-11-17T00:00:00.000Z');
    const state: { reply: DirectFetchResult } = { reply: SIGNED_OUT_PAGE };
    const directFetch: DirectFetch = async (url, init) => {
      if (url === SIGNED_IN_PROBE_URL && init.method === 'GET') return SIGNED_OUT_PAGE;
      return state.reply;
    };
    const log = vi.fn();
    const router = createDirectFirstBridge({
      store: { read: async () => null },
      makeBridge: fakeBridge,
      env: hostedEnv(),
      mode: 'auto',
      directFetch,
      log,
      now: () => t,
    });
    await (await router.ready()).fetch(page);
    t += WALL_RETRY_MAX_MS;
    await (await router.ready()).fetch(page);
    expect(log).toHaveBeenCalledTimes(1);
    // The edge now refuses instead: a change, so a line.
    t += WALL_RETRY_MAX_MS;
    state.reply = { status: 403, body: '<title>Just a moment...</title>', url: servicesUrl, headers: { 'cf-mitigated': 'challenge' } } as DirectFetchResult;
    await (await router.ready()).fetch(page);
    expect(router.wall()).toMatchObject({ kind: 'edge' });
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[1]![0])).toMatch(/edge/);
  });
});
