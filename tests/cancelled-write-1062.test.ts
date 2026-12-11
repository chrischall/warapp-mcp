// #1062: a write whose call was cancelled — above all one that waited behind a blocked main thread (hosted 0.41.0,
// 2026-12-11: a cancelled warapp_react_to_message ran once the loop freed) — is refused before anything is sent. The
// call's own signal (mcp-utils' `currentCallSignal`, which mcp-host's cancel aborts) is stood in for here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { sendAndVerify } from '../src/tools/write-kit.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

const call = vi.hoisted(() => ({ signal: undefined as AbortSignal | undefined }));
vi.mock('@chrischall/mcp-utils', async (original) => {
  const real = await original<typeof import('@chrischall/mcp-utils')>();
  return { ...real, currentCallSignal: () => call.signal ?? real.currentCallSignal() };
});

let h: Harness | undefined;
afterEach(async () => {
  call.signal = undefined;
  await h?.harness.close();
  h = undefined;
});

const ME = '3312345644';
const GAME_ID = 4001;
function feedGame(): Record<string, unknown> {
  const f = lobbyFixture();
  const template = (f.players as Array<Record<string, string>>)[0]!;
  return {
    ...f,
    id: String(GAME_ID),
    state: 'Playing',
    numberOfTurns: '5',
    players: [
      { ...template, id: ME, name: 'Me', state: 'Playing', hasCommittedOrders: 'True' },
      { ...template, id: '1001', name: 'Opponent', state: 'Playing', hasCommittedOrders: 'True' },
    ],
  };
}

function surrenderServer() {
  const sent: number[] = [];
  const warapp = (req: DecodedRequest): Partial<ReplyFrame> => {
    if (req.method !== Method.Surrender) throw new Error(`unexpected method ${req.method}`);
    sent.push(req.body.int32());
    return { body: (w) => w.bool(false) };
  };
  return { sent, warapp };
}

function aborted(): AbortSignal {
  const c = new AbortController();
  c.abort();
  return c.signal;
}

describe('#1062: a cancelled write sends nothing', () => {
  it('refuses a confirm whose call was cancelled, and sends no request', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    call.signal = aborted();
    const r = await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/cancelled before anything was sent, so nothing changed/);
    expect(s.sent).toEqual([]);
  });

  it('spends the token on a cancelled confirm, and its hint says to preview again', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    call.signal = aborted();
    const cancelled = await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken });
    expect(cancelled.isError).toBe(true);
    expect(textOf(cancelled)).toMatch(/preview it again/);
    call.signal = undefined;
    const again = await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken: preview.confirmToken });
    expect(textOf(again)).toMatch(/TOKEN_REUSED/);
    expect(s.sent).toEqual([]);
  });

  it('refuses the token-only confirm too (warapp_confirm replays the write under its own call)', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    call.signal = aborted();
    const r = await h.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_surrender' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/cancelled before anything was sent/);
    expect(s.sent).toEqual([]);
  });

  // A cancel right behind its call (both queued while the loop was blocked) already stops the call at its first read,
  // which honours the cancel; this pins that ordering end to end. The check before the send covers a cancel that
  // arrives after the reads (the tests above).
  it('sends nothing for a call whose cancel arrives right behind it, as both did once the blocked loop freed (real cancel, no mock)', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const preview = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    // The request and its notifications/cancelled reach the server back to back, as both sat in the child's input
    // while the loop was blocked: written straight down the client's transport, so no client-side check intervenes.
    const transport = (h.harness.client as unknown as { transport: { send: (m: unknown) => Promise<void> } }).transport;
    const id = 990001;
    void transport.send({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name: 'warapp_surrender', arguments: { game_id: GAME_ID, confirmToken: preview.confirmToken } },
    });
    void transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'test' } });
    // Let the server finish whatever the dispatched call does.
    await new Promise((r) => setTimeout(r, 200));
    expect(s.sent).toEqual([]);
  });

  it('sendAndVerify sends nothing once the call is cancelled, and a call not cancelled sends as before', async () => {
    let sends = 0;
    const spec = {
      send: async () => {
        sends += 1;
      },
      unanswered: () => 'unknown' as const,
      readBack: async () => 1,
      unreadable: () => 'unconfirmed' as const,
      classify: () => 'confirmed' as const,
    };
    call.signal = aborted();
    await expect(sendAndVerify(spec)).rejects.toThrow(/cancelled before anything was sent/);
    expect(sends).toBe(0);
    call.signal = new AbortController().signal;
    await expect(sendAndVerify(spec)).resolves.toBe('confirmed');
    expect(sends).toBe(1);
  });
});
