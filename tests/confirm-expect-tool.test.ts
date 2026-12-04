// warapp_confirm's `expect_tool` (gameplay review of #886): the caller names the tool the token was minted for, a
// mismatch is refused before any replay, and every confirm result names what it did (tool, game, a one-line action from
// ids only). Synthetic fixtures only.
import { processPendingCalls } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { confirmAction } from '../src/tools/confirm.js';
import { payload, textOf, type Harness } from './helpers.js';
import { BOB, GAME, GOOD, harness as start, signedIn, type Phase1 } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

async function harness(opts: Parameters<typeof start>[0] = {}) {
  const s = await start(opts);
  h = s.h;
  return s;
}

interface Confirming {
  confirming: { tool: string | null; gameId?: number | string; action: string };
}

describe('warapp_confirm expect_tool', () => {
  it('refuses a token minted for another tool, before replaying, naming the pending tool; nothing is sent', async () => {
    const s = await harness();
    const surrender = payload<Phase1>(await h!.call('warapp_surrender', { game_id: GAME }));
    const submit = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    const before = h!.exchanges.length;
    const r = await h!.call('warapp_confirm', { confirmToken: surrender.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(r.isError).toBe(true);
    const p = payload<Record<string, unknown> & Confirming>(r);
    expect(p).toMatchObject({ error: 'TOOL_MISMATCH', confirmed: false, dispatched: false });
    expect(String(p.note)).toMatch(/warapp_surrender/);
    expect(p.confirming).toEqual({ tool: 'warapp_surrender', gameId: GAME, action: `surrender game ${GAME}` });
    // Nothing replayed: no war.app exchange at all, and the entry is still kept for its own tool.
    expect(h!.exchanges.length).toBe(before);
    expect(s.sent).toEqual([]);
    expect(processPendingCalls().get(surrender.confirmToken)?.tool).toBe('warapp_surrender');
    // The submit's own token with the right tool goes through, and names what it did.
    const done = payload<Record<string, unknown> & Confirming>(await h!.call('warapp_confirm', { confirmToken: submit.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed' });
    expect(done.confirming).toEqual({ tool: 'warapp_submit_turn', gameId: GAME, action: `submit 3 orders in game ${GAME}` });
    expect(s.sent).toHaveLength(1);
  });

  it('is required', async () => {
    await harness();
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    const r = await h!.call('warapp_confirm', { confirmToken: preview.confirmToken });
    expect(r.isError).toBe(true);
    const tools = (await h!.harness.client.listTools()).tools;
    expect(tools.find((t) => t.name === 'warapp_confirm')!.inputSchema.required).toEqual(expect.arrayContaining(['confirmToken', 'expect_tool']));
  });

  it("the gates' hint shows expect_tool", async () => {
    await harness();
    const preview = payload<Phase1 & { expectTool?: string }>(await h!.call('warapp_surrender', { game_id: GAME }));
    expect(preview.confirmTool).toBe('warapp_confirm');
    expect(preview.expectTool).toBe('warapp_surrender');
    expect(preview.instruction).toMatch(/expect_tool: "warapp_surrender"/);
  });

  it('a gate refusal and a token with nothing kept both name what was asked', async () => {
    const s = await harness();
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    Object.assign(s.pages, signedIn(BOB.feed));
    const refused = await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(new RegExp(`submit 3 orders in game ${GAME}`));
    expect(textOf(refused)).toMatch(/warapp_submit_turn/);
    expect(s.sent).toEqual([]);
    const gone = payload<Record<string, unknown> & Confirming>(await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(gone.error).toBe('PENDING_NOT_FOUND');
    expect(gone.confirming.tool).toBeNull();
    expect(gone.confirming.action).toMatch(/nothing/);
  });
});

describe('confirmAction', () => {
  it('builds the line from ids only, through untrustedText', () => {
    expect(confirmAction('warapp_submit_picks', { game_id: 7, territories: [1, 2] })).toBe('submit 2 picks in game 7');
    expect(confirmAction('warapp_send_chat', { game_id: 7, message: 'hi Bob' })).toBe('send a chat message in game 7');
    expect(confirmAction('warapp_leave_game', { game_id: '7"\n' })).toBe('leave game ⟦7ʺ⟧');
    expect(confirmAction('warapp_delete_notification', { ids: ['1'] })).toBe('delete notification');
  });
});
