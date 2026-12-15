// #1062: a write whose call was cancelled — above all one that waited behind a blocked main thread (hosted 0.41.0,
// 2026-12-11: a cancelled warapp_react_to_message ran once the loop freed) — is refused before anything is sent.
// mcp-utils' registerWrite makes the check (3.14.0). The cancel here is a real one; the only stand-in is a hook that
// runs once a write's plan is done, so the cancel lands after the reads, and a count of the executes that ran.
import { McpToolError, withCallSignal } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DecodedRequest, ReplyFrame } from '../src/protocol/codec.js';
import { Method } from '../src/protocol/methods.js';
import { sendAndVerify } from '../src/tools/write-kit.js';
import { liveHarness, lobbyFixture, payload, textOf, type Harness } from './helpers.js';

const write = vi.hoisted(() => ({ afterPlan: undefined as (() => Promise<void>) | undefined, plans: 0, executes: 0 }));
vi.mock('@chrischall/mcp-utils', async (original) => {
  const real = await original<typeof import('@chrischall/mcp-utils')>();
  type Def = { plan: (...a: unknown[]) => Promise<unknown>; execute: (...a: unknown[]) => Promise<unknown> };
  const registerWrite = (server: unknown, def: Def, ...rest: unknown[]) =>
    (real.registerWrite as (...a: unknown[]) => unknown)(
      server,
      {
        ...def,
        plan: async (...a: unknown[]) => {
          const planned = await def.plan(...a);
          write.plans += 1;
          await write.afterPlan?.();
          return planned;
        },
        execute: (...a: unknown[]) => {
          write.executes += 1;
          return def.execute(...a);
        },
      },
      ...rest,
    );
  return { ...real, registerWrite };
});

let h: Harness | undefined;
afterEach(async () => {
  write.afterPlan = undefined;
  write.plans = write.executes = 0;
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
  /** Call `name` down the client's own transport and cancel it, for real, once its plan is done. */
  async function callThenCancel(name: string, args: Record<string, unknown>): Promise<void> {
    const transport = (h!.harness.client as unknown as { transport: { send: (m: unknown) => Promise<void> } }).transport;
    const id = 990002;
    const planned = write.plans;
    write.afterPlan = async () => {
      await transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'test' } });
      await new Promise((r) => setTimeout(r, 20));
    };
    await transport.send({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    await new Promise((r) => setTimeout(r, 200));
    write.afterPlan = undefined;
    // The plan ran to its end, so it was the cancel after it that stopped the write.
    expect(write.plans).toBe(planned + 1);
  }

  it('never executes a confirmed write cancelled after its plan, and its token is spent', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const { confirmToken } = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    await callThenCancel('warapp_surrender', { game_id: GAME_ID, confirmToken });
    expect(write.executes).toBe(0);
    expect(s.sent).toEqual([]);
    const again = await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken });
    expect(textOf(again)).toMatch(/TOKEN_REUSED/);
    expect(s.sent).toEqual([]);
  });

  it('never executes the token-only confirm either (warapp_confirm replays the write under its own call)', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const { confirmToken } = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    await callThenCancel('warapp_confirm', { confirmToken, expect_tool: 'warapp_surrender' });
    expect(write.executes).toBe(0);
    expect(s.sent).toEqual([]);
  });

  it('a write not cancelled executes and sends as before', async () => {
    const s = surrenderServer();
    h = await liveHarness({ pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` }, feed: [feedGame()], warapp: s.warapp });
    const { confirmToken } = payload(await h.call('warapp_surrender', { game_id: GAME_ID }));
    await h.call('warapp_surrender', { game_id: GAME_ID, confirmToken });
    expect(write.executes).toBe(1);
    expect(s.sent).toEqual([GAME_ID]);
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
    const e = (await withCallSignal(aborted(), () => sendAndVerify(spec)).catch((x: unknown) => x)) as McpToolError;
    expect(e).toBeInstanceOf(McpToolError);
    expect(e.kind).toBe('not_sent');
    expect(e.message).toMatch(/cancelled before anything was sent, so nothing changed/);
    expect(e.hint).toMatch(/preview/i);
    expect(sends).toBe(0);
    await expect(withCallSignal(new AbortController().signal, () => sendAndVerify(spec))).resolves.toBe('confirmed');
    expect(sends).toBe(1);
  });
});
