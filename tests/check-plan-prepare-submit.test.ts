// Fewer tool calls per played turn (owner-approved efficiency plan, PR B): warapp_check_plan's `prepare_submit` returns
// warapp_submit_turn's own preview and the token its gate mints (same binding, single use, expiry), never approval.
// Synthetic fixtures only.
import { afterEach, describe, expect, it } from 'vitest';
import { defaultPlanStats, resetDefaultPlans } from '../src/analysis/below-plan.js';
import { planMemoStats, resetPlanMemo } from '../src/plan-jobs.js';
import { payload, textOf, type Harness } from './helpers.js';
import { ANN, BOB, GAME, GOOD, OTHER, harness as start, signedIn, type Phase1 } from './turn-calls-fixture.js';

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

describe('warapp_check_plan prepare_submit', () => {
  const check = (args: Record<string, unknown>) => h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, ...args });
  interface Prepared {
    safe: boolean | null;
    submit: Phase1 & { approval: string };
  }

  it('refuses alternatives with prepare_submit, before any read', async () => {
    const s = await harness();
    const r = await check({ alternatives: [OTHER], prepare_submit: true });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/prepare_submit/);
    expect(h!.exchanges).toEqual([]);
    expect(s.sent).toEqual([]);
  });

  it("returns submit_turn's own preview and a token it accepts, saying a passed check is not approval", async () => {
    const s = await harness();
    const p = payload<Prepared>(await check({ prepare_submit: true }));
    expect(p.safe).not.toBeUndefined();
    expect(p.submit.status).toBe('confirmation-required');
    expect(p.submit.confirmTool).toBe('warapp_confirm');
    expect(p.submit).toMatchObject({ expectTool: 'warapp_submit_turn' });
    expect(p.submit.approval).toMatch(/expect_tool/);
    expect(p.submit.approval).toMatch(/not permission/);
    expect(p.submit.approval).toMatch(/owner/);
    // The same preview submit_turn shows for the same orders: whole in view "full"; by default the attacks sure to win
    // are counted, not listed (owner, 2026-12-06), and nothing else of it changes.
    const own = payload<Phase1>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD }));
    const ownPreview = own.preview as Record<string, unknown>;
    expect({ ...p.submit.preview, attacks: ownPreview.attacks }).toEqual(ownPreview);
    expect((p.submit as unknown as { previewFolded: Record<string, unknown> }).previewFolded).toMatchObject({ attacks: { sure: expect.any(Number) } });
    const full = payload<Prepared>(await check({ prepare_submit: true, view: 'full' }));
    expect(full.submit.preview).toEqual(own.preview);
    expect(full.submit).not.toHaveProperty('previewFolded');
    // A fresh view "full" call mints a new token (the fold notes say "a new preview and token").
    expect(full.submit.confirmToken).toEqual(expect.any(String));
    expect(full.submit.confirmToken).not.toBe(p.submit.confirmToken);
    expect(s.sent).toEqual([]);
    // The token-only confirm sends the checked orders once.
    const done = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed', orderCount: 3 });
    expect(s.sent).toHaveLength(1);
  });

  it('the confirm that follows plans afresh but works no plan job out again: the same board gives the same inputs', async () => {
    const s = await harness();
    resetPlanMemo();
    resetDefaultPlans();
    const p = payload<Prepared>(await check({ prepare_submit: true }));
    const jobs = planMemoStats();
    const plans = defaultPlanStats();
    // The check made its jobs, and the submit preview's comparison found the check's default plan (or its whole answer).
    expect(jobs.misses).toBeGreaterThan(0);
    expect(plans.misses).toBe(1);
    const reads = h!.exchanges.length;
    const done = payload<Record<string, unknown>>(await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed', orderCount: 3 });
    expect(s.sent).toHaveLength(1);
    // The gate's plan step ran again on fresh reads…
    expect(h!.exchanges.length).toBeGreaterThan(reads);
    // …and every job it asked for was answered from the kept results.
    expect(planMemoStats().misses).toBe(jobs.misses);
    expect(planMemoStats().hits).toBeGreaterThan(jobs.hits);
    expect(defaultPlanStats().misses).toBe(1);
  });

  it('a check after warapp_plan_turn compares its orders with the plan that call made, and a second plan is answered whole', async () => {
    await harness();
    resetPlanMemo();
    resetDefaultPlans();
    await h!.call('warapp_plan_turn', { game_id: GAME });
    expect(defaultPlanStats()).toMatchObject({ hits: 0, misses: 1 });
    await check({});
    // The comparison's default plan is the one warapp_plan_turn made: the same reads give the same input.
    expect(defaultPlanStats()).toMatchObject({ hits: 1, misses: 1 });
    const jobs = planMemoStats();
    await h!.call('warapp_plan_turn', { game_id: GAME });
    expect(planMemoStats().misses).toBe(jobs.misses);
    expect(planMemoStats().hits).toBeGreaterThan(jobs.hits);
  });

  it("is accepted by submit_turn's full confirm with the same orders, and refused for other orders", async () => {
    const s = await harness();
    const p = payload<Prepared>(await check({ prepare_submit: true }));
    const changed = await h!.call('warapp_submit_turn', { game_id: GAME, orders: OTHER, confirmToken: p.submit.confirmToken });
    expect(changed.isError).toBe(true);
    expect(textOf(changed)).toMatch(/DRAFT_CHANGED/);
    expect(s.sent).toEqual([]);
    const ok = payload<Record<string, unknown>>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, confirmToken: p.submit.confirmToken }));
    expect(ok).toMatchObject({ status: 'committed' });
    expect(s.sent).toHaveLength(1);
  });

  it('a token from the check is refused for another signed-in account', async () => {
    const s = await harness();
    const p = payload<Prepared>(await check({ prepare_submit: true }));
    Object.assign(s.pages, signedIn(BOB.feed));
    // The token is bound to the account that previewed it (submit_turn's gate binds `writeAccount`)…
    const claims = JSON.parse(Buffer.from(p.submit.confirmToken.split('.')[3]!, 'base64url').toString('utf8')) as Record<string, unknown>;
    expect(claims).toMatchObject({ t: 'warapp_submit_turn', g: String(GAME) });
    expect(String(claims.a)).toContain(ANN.feed);
    // …and with another account signed in, neither confirm path sends.
    const r = await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD, confirmToken: p.submit.confirmToken });
    expect(r.isError).toBe(true);
    const viaToken = await h!.call('warapp_confirm', { confirmToken: p.submit.confirmToken, expect_tool: 'warapp_submit_turn' });
    expect(viaToken.isError).toBe(true);
    expect(s.sent).toEqual([]);
  });

  it('a refused submit is reported beside the check, never thrown', async () => {
    await harness();
    // A discard of a card not in the hand: the check ignores discards, the submit refuses it.
    const p = payload<Record<string, unknown> & { submit: { refused: string } }>(
      await check({ orders: [...GOOD, { kind: 'discard', card: 'Spy' }], prepare_submit: true }),
    );
    expect(p).toHaveProperty('safe');
    expect(p.submit.refused).toMatch(/card/i);
    expect(p.submit).not.toHaveProperty('confirmToken');
  });

  it('without prepare_submit mints nothing', async () => {
    await harness();
    const p = payload<Record<string, unknown>>(await check({}));
    expect(p).not.toHaveProperty('submit');
    expect(JSON.stringify(p)).not.toMatch(/confirmToken/);
  });
});
