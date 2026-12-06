// warapp_check_plan prepare_submit, hardened after the gameplay review of #886: `game_note` rides on the prepared
// submit (saved only once the orders are sent), and a submit the pending store could not keep says plainly how to
// confirm it. `override_reason` / `override_by` ride along the same way (logged once the orders are sent).
// Synthetic fixtures only.
import { readFileSync } from 'node:fs';
import { processPendingCalls } from '@chrischall/mcp-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decisionLogPath, readDecisionLog } from '../src/decision-log.js';
import { readGameNote } from '../src/game-note-store.js';
import { payload, textOf, type Harness } from './helpers.js';
import { ANN, BOB, GAME, GOOD, harness as start, tmp, type Phase1 } from './turn-calls-fixture.js';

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

describe('override_reason and override_by on prepare_submit', () => {
  it('ride into the kept submit: warapp_confirm logs the override beside the sent orders, names scrubbed', async () => {
    const dir = tmp();
    const s = await harness({ dataDir: dir });
    const p = payload<Prepared>(await check({ prepare_submit: true, override_reason: 'Bob looks weak; stack 159.', override_by: 'agent' }));
    expect(typeof p.submit.confirmToken).toBe('string');
    expect(p.submit.approval).toMatch(/override_reason/);
    // The preview shows the "why" the token binds and the log will keep (names scrubbed, as logged).
    expect(p.submit.preview.override).toMatchObject({ by: 'agent', reason: `Player ${BOB.feed} looks weak; stack 159.` });
    expect(JSON.stringify(p.submit.preview)).not.toMatch(/\bBob\b/);
    // Nothing logged by the check.
    expect((await readDecisionLog(dir, GAME))?.turns['3']?.override).toBeUndefined();
    const done = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
    const e = (await readDecisionLog(dir, GAME))!.turns['3']!;
    expect(e.override).toEqual({ by: 'agent', reason: `Player ${BOB.feed} looks weak; stack 159.` });
    expect(readFileSync(decisionLogPath(dir, GAME), 'utf8')).not.toMatch(/\bBob\b/);
  });

  it.each([
    ['override_reason', { override_reason: 'x' }],
    ['override_by', { override_by: 'hand' }],
  ])('%s is refused without prepare_submit, before anything is read', async (field, args) => {
    await harness();
    const r = await check(args);
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(new RegExp(field));
    expect(textOf(r)).toMatch(/prepare_submit/);
    expect(h!.exchanges).toEqual([]);
  });

  it('the full-argument warapp_submit_turn confirm with the same fields and the token sends and logs them', async () => {
    const dir = tmp();
    const s = await harness({ dataDir: dir });
    const fields = { override_reason: 'Entered by hand.', override_by: 'hand' };
    const p = payload<Prepared>(await check({ prepare_submit: true, ...fields }));
    // submit_turn's own preview (no token) shows the override too.
    const own = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, ...fields }));
    expect(own.preview.override).toMatchObject({ by: 'hand', reason: 'Entered by hand.' });
    const ok = payload<Record<string, unknown>>(
      await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, ...fields, confirmToken: p.submit.confirmToken }),
    );
    expect(ok).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
    expect((await readDecisionLog(dir, GAME))!.turns['3']!.override).toEqual({ by: 'hand', reason: 'Entered by hand.' });
  });
});
