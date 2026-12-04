// Fewer tool calls per played turn (owner-approved efficiency plan, PR B): the token-only confirm (warapp_confirm, over
// mcp-utils' registerConfirmTool, for every confirm-gated write). The token keeps its single use and account binding.
// Synthetic fixtures only.
import { processPendingCalls } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { payload, textOf, type Harness } from './helpers.js';
import { BOB, GAME, GOOD, harness as start, signedIn, type Phase1 } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

/** The fixture's harness, kept as `h` for the cleanup above. */
async function harness(opts: Parameters<typeof start>[0] = {}) {
  const s = await start(opts);
  h = s.h;
  return s;
}

describe('warapp_confirm: a confirm with the token alone', () => {
  it('replays the previewed submit from the token, once', async () => {
    const s = await harness();
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    expect(preview.confirmTool).toBe('warapp_confirm');
    const p = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(p).toMatchObject({ status: 'committed', outcome: 'confirmed', orderCount: 3 });
    expect(s.sent).toHaveLength(1);
    // One approval acts once: the token alone again finds nothing, and the full confirm is spent.
    const again = await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toMatch(/PENDING_NOT_FOUND/);
    const full = await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, confirmToken: preview.confirmToken });
    expect(textOf(full)).toMatch(/TOKEN_REUSED|already committed/);
    expect(s.sent).toHaveLength(1);
  });

  it('after a cold start (the arguments lost) fails clearly, and the full-argument confirm still works', async () => {
    const s = await harness();
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    processPendingCalls().clear();
    const r = await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/Nothing was sent/);
    expect(textOf(r)).toMatch(/call the original tool again with the same arguments plus confirmToken/);
    expect(s.sent).toEqual([]);
    const p = payload<Record<string, unknown>>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, confirmToken: preview.confirmToken }));
    expect(p).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
  });

  it('keeps the account binding: a token replayed while another account is signed in is refused', async () => {
    const s = await harness();
    const preview = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    Object.assign(s.pages, signedIn(BOB.feed));
    const r = await h!.call('warapp_confirm', { confirmToken: preview.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(r.isError).toBe(true);
    expect(s.sent).toEqual([]);
  });

  it('covers every confirm-gated write, not only the turn', async () => {
    await harness();
    const tools = (await h!.harness.client.listTools()).tools;
    const confirm = tools.find((t) => t.name === 'warapp_confirm')!;
    expect(confirm.inputSchema.properties).toHaveProperty('confirmToken');
    expect(confirm.description).toMatch(/confirmToken/);
    const surrender = payload<Phase1>(await h!.call('warapp_surrender', { game_id: GAME }));
    expect(surrender.confirmTool).toBe('warapp_confirm');
  });
});

