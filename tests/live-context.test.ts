import { McpToolError } from '@chrischall/mcp-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MapCache, WarappClient } from '../src/client.js';
import { BUNDLE_FETCH_TIMEOUT_MS, BUNDLE_MAX_BYTES, BundleError, WarappBundle } from '../src/protocol/bundle.js';
import { MINI_BUNDLE } from './protocol/mini-bundle.js';
import {
  ACCOUNT_READ_RETRY,
  bundleFetcher,
  createLiveContext,
  parseInviteToken,
  parseInviteTokenText,
  requireApprovedAccount,
} from '../src/tools/live-context.js';
import { withToolConfig } from '../src/tools/hints.js';
import { mockWarappBridge } from './bridge-mock.js';
import { runWriteCall } from '../src/tools/write-call.js';
import { payload, textOf } from './helpers.js';
import { GAME, GOOD, harness as turnHarness } from './turn-calls-fixture.js';

const INVITE = 'https://war.app/InviteToken';

const html = '<html><script src="https://warappcdn.com/js/Release/ujs.js?v=7"></script></html>';

function fetchStub(status: number, text: string) {
  const urls: string[] = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    urls.push(String(url));
    expect(init?.redirect).toBe('error');
    return new Response(text, { status });
  }) as typeof fetch;
  return { urls, fetchImpl };
}

describe('bundleFetcher', () => {
  it('GETs war.app pages through the bridge and the CDN directly', async () => {
    const { bridge, mock } = mockWarappBridge(() => ({ status: 200, body: html, url: 'https://war.app/' }));
    const cdn = fetchStub(200, 'BUNDLE');
    const get = bundleFetcher(bridge, cdn.fetchImpl);
    expect(await get('https://war.app/')).toBe(html);
    expect(mock.requests).toEqual([{ method: 'GET', path: 'https://war.app/', headers: {}, body: undefined }]);
    expect(await get('https://warappcdn.com/js/Release/ujs.js?v=7')).toBe('BUNDLE');
    expect(cdn.urls).toEqual(['https://warappcdn.com/js/Release/ujs.js?v=7']);
  });

  it('fails on a non-200 from either side', async () => {
    const { bridge } = mockWarappBridge(() => ({ status: 503, body: '', url: 'https://war.app/' }));
    const get = bundleFetcher(bridge, fetchStub(404, '').fetchImpl);
    await expect(get('https://www.war.app/')).rejects.toThrow(/HTTP 503/);
    await expect(get('https://warappcdn.com/x.js')).rejects.toThrow(/warappcdn\.com answered HTTP 404/);
  });
});

describe('bundleFetcher limits', () => {
  const { bridge } = mockWarappBridge(() => ({ status: 200, body: '', url: 'https://war.app/' }));
  const URL_ = 'https://warappcdn.com/js/Release/ujs.js?v=7';

  it('names a timeout and a byte cap comfortably above the ~17 MB bundle', () => {
    expect(BUNDLE_MAX_BYTES).toBeGreaterThanOrEqual(2 * 17_000_000);
    expect(BUNDLE_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('passes an abort signal and keeps redirect: error', async () => {
    let init: RequestInit | undefined;
    const get = bundleFetcher(bridge, (async (_u: string | URL, i?: RequestInit) => {
      init = i;
      return new Response('ok');
    }) as typeof fetch);
    expect(await get(URL_)).toBe('ok');
    expect(init?.redirect).toBe('error');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('decodes the streamed body exactly as res.text() did: a byte-order mark is dropped, a split character is whole', async () => {
    // A BOM, then "é" (2 bytes) split across two chunks.
    const chunks = [new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3]), new Uint8Array([0xa9, 0x62])];
    const body = () =>
      new ReadableStream<Uint8Array>({
        start(c) {
          for (const k of chunks) c.enqueue(k);
          c.close();
        },
      });
    const get = bundleFetcher(bridge, (async () => new Response(body())) as typeof fetch);
    expect(await get(URL_)).toBe(await new Response(body()).text());
    expect(await get(URL_)).toBe('aéb');
  });

  it('cuts off a body larger than the cap while it streams, without buffering it all', async () => {
    let produced = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        produced += 100;
        c.enqueue(new Uint8Array(100).fill(65));
      },
      cancel() {
        cancelled = true;
      },
    });
    const get = bundleFetcher(bridge, (async () => new Response(endless)) as typeof fetch, { maxBytes: 1000 });
    await expect(get(URL_)).rejects.toThrow(/larger than 1000 bytes/);
    expect(produced).toBeLessThanOrEqual(1000 + 100 * 3);
    expect(cancelled).toBe(true);
  });

  it('refuses up front a declared Content-Length over the cap', async () => {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled = true;
        c.enqueue(new Uint8Array(10));
        c.close();
      },
    }, { highWaterMark: 0 }); // pull only when read
    const res = new Response(body, { headers: { 'content-length': '5000' } });
    const get = bundleFetcher(bridge, (async () => res) as typeof fetch, { maxBytes: 1000 });
    await expect(get(URL_)).rejects.toThrow(/larger than 1000 bytes/);
    expect(pulled).toBe(false);
  });

  it('accepts a body exactly at the cap', async () => {
    const get = bundleFetcher(bridge, (async () => new Response('x'.repeat(1000))) as typeof fetch, { maxBytes: 1000 });
    expect(await get(URL_)).toHaveLength(1000);
  });

  it('fails with a timeout when the fetch never completes', async () => {
    let signal: AbortSignal | undefined;
    const get = bundleFetcher(
      bridge,
      ((_u: string | URL, i?: RequestInit) => {
        signal = i?.signal ?? undefined;
        return new Promise<Response>(() => {});
      }) as typeof fetch,
      { timeoutMs: 20 },
    );
    await expect(get(URL_)).rejects.toThrow(/timed out after 20 ms/);
    expect(signal?.aborted).toBe(true);
  });

  it('fails with a timeout when the body stalls', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(10));
      },
    });
    const get = bundleFetcher(bridge, (async () => new Response(stalled)) as typeof fetch, { timeoutMs: 20 });
    await expect(get(URL_)).rejects.toThrow(/timed out after 20 ms/);
  });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** A body that trickles one byte per pull, counting pulls and noting a cancel. */
  const trickle = () => {
    const s = { pulls: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        await sleep(5);
        s.pulls++;
        c.enqueue(new Uint8Array(1));
      },
      cancel() {
        s.cancelled = true;
      },
    });
    return { s, body };
  };

  it('stops reading the body once the timeout fires, even when the fetch ignores the abort signal', async () => {
    const { s, body } = trickle();
    const get = bundleFetcher(bridge, (async () => new Response(body)) as typeof fetch, { timeoutMs: 50 });
    await expect(get(URL_)).rejects.toThrow(/timed out after 50 ms/);
    await sleep(10); // let the cancel land
    const atTimeout = s.pulls;
    await sleep(100);
    expect(s.cancelled).toBe(true);
    expect(s.pulls).toBe(atTimeout);
  });

  it('never starts reading a body whose response arrives after the timeout', async () => {
    const { s, body } = trickle();
    const get = bundleFetcher(
      bridge,
      (async () => {
        await sleep(60);
        return new Response(body);
      }) as typeof fetch,
      { timeoutMs: 20 },
    );
    await expect(get(URL_)).rejects.toThrow(/timed out after 20 ms/);
    await sleep(120);
    expect(s.cancelled).toBe(true);
    expect(s.pulls).toBeLessThanOrEqual(1);
  });
});

describe('createLiveContext', () => {
  const client = new WarappClient({ env: {}, mapCache: new MapCache() });

  it('wraps a bundle load failure in a tool error with a hint', async () => {
    const { bridge } = mockWarappBridge(() => ({ status: 200, body: '<html></html>', url: 'https://war.app/' }));
    const ctx = createLiveContext({ client, bridge, env: { MCP_DATA_DIR: '/nonexistent-warapp-test' } });
    const err = await ctx.bundle().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(McpToolError);
    expect((err as McpToolError).message).toMatch(/Could not load war\.app's client bundle: no ujs\.js script tag/);
    expect((err as McpToolError).hint).toMatch(/signed-in war\.app tab/);
  });

  it('passes a tool error from the loader through unchanged, and wraps a non-Error', async () => {
    const { bridge } = mockWarappBridge(() => ({ status: 200, body: '', url: '' }));
    const own = new McpToolError('mine');
    const a = createLiveContext({ client, bridge, bundle: () => Promise.reject(own) });
    await expect(a.bundle()).rejects.toBe(own);
    const b = createLiveContext({ client, bridge, bundle: () => Promise.reject('boom') });
    await expect(b.bundle()).rejects.toThrow(/client bundle: boom/);
  });

  it('a later refused load clears the decoder report: an earlier bundle is not shown as decoding (#148)', async () => {
    const { bridge } = mockWarappBridge(() => ({ status: 200, body: '', url: '' }));
    const loaded = new WarappBundle(MINI_BUNDLE, 'old');
    let refuse = false;
    const ctx = createLiveContext({
      client,
      bridge,
      bundle: async () => {
        if (refuse) throw new BundleError('dialect-unverified', 'refused');
        return loaded;
      },
    });
    await ctx.bundle();
    expect(ctx.decoderReport()?.bundleVersion).toBe('old');
    refuse = true;
    await expect(ctx.bundle()).rejects.toThrow(/refused/);
    expect(ctx.decoderReport()).toBeUndefined();
  });
});

describe('withToolConfig', () => {
  it('restores an own registerTool after registering', () => {
    const seen: unknown[] = [];
    const own = (_n: unknown, cfg: unknown) => seen.push(cfg);
    const server = { registerTool: own };
    withToolConfig(server as never, { title: 'T' }, () => {
      (server as { registerTool: (n: string, c: object) => void }).registerTool('x', { a: 1 });
    });
    expect(seen).toEqual([{ a: 1, title: 'T' }]);
    expect(server.registerTool).toBe(own);
  });
});

describe('invite token (the signed-in account)', () => {
  it('parses the token from the InviteToken page, and nothing from anything else', () => {
    expect(parseInviteToken('<div>Your invite token is 3312345644</div>')).toBe(3312345644);
    expect(parseInviteToken('<html>Sign in</html>')).toBeUndefined();
    expect(parseInviteToken('Your invite token is 99999999999999999999')).toBeUndefined();
  });

  it('keeps the token as text, so a leading 0 check digit survives (#130)', async () => {
    expect(parseInviteToken('Your invite token is 0712345698')).toBe(712345698);
    expect(parseInviteTokenText('Your invite token is 0712345698')).toBe('0712345698');
    const { bridge } = mockWarappBridge(() => ({ status: 200, body: 'Your invite token is 0712345698', url: 'https://war.app/InviteToken' }));
    const client = new WarappClient({ env: {}, fetchImpl: async () => new Response('{}'), mapCache: new MapCache() });
    const ctx = createLiveContext({ client, bridge, bundle: async () => { throw new Error('unused'); } });
    expect(await ctx.myInviteToken()).toBe(712345698);
    expect(await ctx.myInGameId()).toBe(123456);
  });

  it('myIdentity gives the token and the in-game id from ONE read, so both are the same account', async () => {
    let reads = 0;
    const { bridge } = mockWarappBridge(() => {
      reads += 1;
      // Each read answers as another account: two reads would pair one account's token with another's id.
      const token = reads === 1 ? '0712345698' : '5598765499';
      return { status: 200, body: `Your invite token is ${token}`, url: 'https://war.app/InviteToken' };
    });
    const client = new WarappClient({ env: {}, fetchImpl: async () => new Response('{}'), mapCache: new MapCache() });
    const ctx = createLiveContext({ client, bridge, bundle: async () => { throw new Error('unused'); } });
    expect(await ctx.myIdentity({ fresh: true })).toEqual({ token: 712345698, inGameId: 123456 });
    expect(reads).toBe(1);
    expect(await ctx.myIdentity({ fresh: true })).toEqual({ token: 5598765499, inGameId: 987654 });
    expect(reads).toBe(2);
  });

  it('caches a success and retries after a failure', async () => {
    let n = 0;
    const { bridge } = mockWarappBridge(() => {
      n += 1;
      return n === 1
        ? { status: 500, body: '', url: 'https://war.app/InviteToken' }
        : { status: 200, body: 'Your invite token is 3312345644', url: 'https://war.app/InviteToken' };
    });
    const client = new WarappClient({ env: {}, fetchImpl: async () => new Response('{}'), mapCache: new MapCache() });
    const ctx = createLiveContext({ client, bridge, bundle: async () => { throw new Error('unused'); } });
    expect(await ctx.myInviteToken()).toBeUndefined();
    expect(await ctx.myInviteToken()).toBe(3312345644);
    expect(await ctx.myInviteToken()).toBe(3312345644);
    expect(n).toBe(2);
  });
});

describe("requireApprovedAccount (a write's execute step)", () => {
  const original = { ...ACCOUNT_READ_RETRY };
  let waits: number[] = [];
  beforeEach(() => {
    waits = [];
    ACCOUNT_READ_RETRY.sleep = async (ms) => {
      waits.push(ms);
    };
  });
  afterEach(() => {
    Object.assign(ACCOUNT_READ_RETRY, original);
  });

  /** A context whose fresh account reads answer `answers` in turn. */
  const reading = (answers: Array<number | undefined>) => {
    const calls: Array<{ fresh?: boolean } | undefined> = [];
    return {
      calls,
      ctx: {
        myInviteToken: async (o?: { fresh?: boolean }) => {
          calls.push(o);
          return answers[calls.length - 1];
        },
      },
    };
  };

  it('an unreadable account read is read once more after a short wait, and the right account then passes', async () => {
    const r = reading([undefined, 3312345644]);
    await expect(requireApprovedAccount(r.ctx, '3312345644')).resolves.toBeUndefined();
    expect(r.calls).toEqual([{ fresh: true }, { fresh: true }]);
    expect(waits).toEqual([500]);
  });

  const refusal = async (p: Promise<void>) => {
    const e = await p.catch((x: unknown) => x);
    expect(e).toBeInstanceOf(McpToolError);
    expect((e as McpToolError).message).toMatch(/Could not confirm which war.app account is signed in.*nothing was sent/);
    return (e as McpToolError).hint ?? '';
  };

  it('unreadable twice outside a token confirm (an ungated write, an elicitation): refused after two reads, a neutral hint', async () => {
    const r = reading([undefined, undefined]);
    const hint = await refusal(requireApprovedAccount(r.ctx, '3312345644'));
    expect(hint).toMatch(/preview the action again/);
    expect(hint).not.toMatch(/confirmToken|warapp_confirm|warapp_check_plan/);
    expect(r.calls).toHaveLength(2);
    const ungated = reading([undefined, undefined]);
    const hint2 = await refusal(runWriteCall({ tool: 'warapp_mark_chat_read', byToken: false }, () => requireApprovedAccount(ungated.ctx, '3312345644')));
    expect(hint2).toBe(hint);
  });

  it('unreadable twice on a token confirm: the hint says the token is used up, and names the turn path only for submit_turn', async () => {
    const other = await refusal(
      runWriteCall({ tool: 'warapp_surrender', byToken: true }, () => requireApprovedAccount(reading([undefined, undefined]).ctx, '3312345644')),
    );
    expect(other).toMatch(/used up/);
    expect(other).toMatch(/do not retry warapp_confirm/);
    expect(other).not.toMatch(/warapp_check_plan/);
    const turn = await refusal(
      runWriteCall({ tool: 'warapp_submit_turn', byToken: true }, () => requireApprovedAccount(reading([undefined, undefined]).ctx, '3312345644')),
    );
    expect(turn).toMatch(/used up/);
    expect(turn).toMatch(/warapp_check_plan with prepare_submit/);
  });

  it('a slow failed read (over the fast-failure bound, a bridged timeout) is not read again', async () => {
    let clock = 0;
    ACCOUNT_READ_RETRY.now = () => clock;
    const calls: number[] = [];
    const ctx = {
      myInviteToken: async () => {
        calls.push(clock);
        clock += ACCOUNT_READ_RETRY.fastFailMs + 1;
        return undefined;
      },
    };
    await refusal(requireApprovedAccount(ctx, '3312345644'));
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
    expect(original.fastFailMs).toBe(5_000);
    // One just within the bound is read again.
    clock = 0;
    const fast = { myInviteToken: async () => ((clock += ACCOUNT_READ_RETRY.fastFailMs), undefined) };
    await refusal(requireApprovedAccount(fast, '3312345644'));
    expect(waits).toEqual([500]);
    expect(typeof original.now()).toBe('number');
  });

  it('a read of a different account is refused at once, with no second read', async () => {
    const r = reading([5598765499, 3312345644]);
    await expect(requireApprovedAccount(r.ctx, '3312345644')).rejects.toThrow(/changed/);
    expect(r.calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('the default wait is 500 ms and resolves (run here at 0 ms: no real sleeping)', async () => {
    expect(original.delayMs).toBe(500);
    await expect(original.sleep(0)).resolves.toBeUndefined();
  });

  it('no account bound: nothing is read', async () => {
    const r = reading([]);
    await expect(requireApprovedAccount(r.ctx, undefined)).resolves.toBeUndefined();
    expect(r.calls).toEqual([]);
  });

  // Each InviteToken read during the confirm notes how many SendOrders had gone out; the reads `failAt` lists (1-based)
  // answer nothing.
  const run = async (...failAt: number[]) => {
      const s = await turnHarness();
      const page = s.pages[INVITE];
      const reads: number[] = [];
      let counting = false;
      Object.defineProperty(s.pages, INVITE, {
        enumerable: true,
        get: () => {
          if (!counting) return page;
          reads.push(s.sent.length);
          return failAt.includes(reads.length) ? undefined : page;
        },
      });
      try {
        const p = payload<{ submit: { confirmToken: string } }>(
          await s.h.call('warapp_check_plan', { game_id: GAME, orders: GOOD, prepare_submit: true }),
        );
        counting = true;
        const done = await s.h.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' });
        return { done, reads, sent: s.sent.length };
      } finally {
        await s.h.harness.close();
      }
  };

  it("end to end: an account read that fails once in warapp_confirm's execute step still commits, sent once", async () => {
    const baseline = await run();
    expect(baseline.sent).toBe(1);
    // The execute step's read is the last one before SendOrders went out.
    const executeRead = baseline.reads.lastIndexOf(0) + 1;
    expect(executeRead).toBeGreaterThan(0);
    const r = await run(executeRead);
    expect(payload(r.done)).toMatchObject({ status: 'committed' });
    expect(r.sent).toBe(1);
    expect(r.reads.filter((sent) => sent === 0)).toHaveLength(executeRead + 1);
    expect(waits).toEqual([500]);
  });

  it('end to end: both reads failing in warapp_confirm refuses, nothing sent, with the token-confirm turn hint', async () => {
    const baseline = await run();
    const executeRead = baseline.reads.lastIndexOf(0) + 1;
    const r = await run(executeRead, executeRead + 1);
    expect(r.done.isError).toBe(true);
    expect(textOf(r.done)).toMatch(/Could not confirm which war.app account/);
    expect(textOf(r.done)).toMatch(/used up/);
    expect(textOf(r.done)).toMatch(/warapp_check_plan with prepare_submit/);
    expect(r.sent).toBe(0);
  });
});
