// warapp_check_plan prepare_submit, hardened after the gameplay review of #886: `game_note` rides on the prepared
// submit (saved only once the orders are sent), and a submit the pending store could not keep says plainly how to
// confirm it. Synthetic fixtures only.
import { processPendingCalls } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readGameNote } from '../src/game-note-store.js';
import { payload, textOf, type Harness } from './helpers.js';
import { ANN, GAME, GOOD, harness as start, tmp, type Phase1 } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await h?.harness.close();
  h = undefined;
});

async function harness(opts: Parameters<typeof start>[0] = {}) {
  const s = await start(opts);
  h = s.h;
  return s;
}

const check = (args: Record<string, unknown>) => h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, ...args });
type Prepared = Record<string, unknown> & { submit: Phase1 & { approval: string; confirmWith?: string } };

describe('game_note on prepare_submit', () => {
  it('rides into the kept submit: the preview shows it, warapp_confirm saves it with the orders', async () => {
    const dir = tmp();
    const s = await harness({ dataDir: dir });
    const p = payload<Prepared>(await check({ prepare_submit: true, game_note: 'Hold the east; Bob truce to t9.' }));
    expect(p.submit.preview.gameNote).toMatchObject({ text: 'Hold the east; Bob truce to t9.' });
    // Nothing saved by the check.
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toBeUndefined();
    const done = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed', gameNote: { status: 'written' } });
    expect(s.sent).toHaveLength(1);
    expect(await readGameNote(dir, GAME, Number(ANN.feed))).toMatchObject({ text: 'Hold the east; Bob truce to t9.' });
  });

  it('is refused without prepare_submit, before anything is read: a check saves nothing', async () => {
    await harness();
    const r = await check({ game_note: 'x' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/game_note/);
    expect(textOf(r)).toMatch(/prepare_submit/);
    expect(h!.exchanges).toEqual([]);
  });
});

describe('prepare_submit when the pending store cannot keep the call', () => {
  it('still returns the token, and says to confirm with warapp_submit_turn and the full arguments', async () => {
    const s = await harness();
    vi.spyOn(processPendingCalls(), 'put').mockReturnValue(false);
    const p = payload<Prepared>(await check({ prepare_submit: true }));
    expect(typeof p.submit.confirmToken).toBe('string');
    expect(p.submit).not.toHaveProperty('confirmTool');
    expect(p.submit).not.toHaveProperty('expectTool');
    expect(p.submit.confirmWith).toBe(
      'confirm with warapp_submit_turn and the full arguments plus this confirmToken; warapp_confirm cannot finish this one',
    );
    expect(p.submit.approval).not.toMatch(/warapp_confirm \(/);
    // warapp_confirm finds nothing; the full confirm sends.
    const viaToken = await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(textOf(viaToken)).toMatch(/PENDING_NOT_FOUND/);
    expect(s.sent).toEqual([]);
    vi.restoreAllMocks();
    const ok = payload<Record<string, unknown>>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, confirmToken: p.submit.confirmToken }));
    expect(ok).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
  });
});
