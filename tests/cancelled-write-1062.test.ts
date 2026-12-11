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
