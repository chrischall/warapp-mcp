// #952: warapp_check_plan and warapp_submit_turn's preview warn when the given orders complete a bonus worth 0 or less in
// this game (its overrides applied), and the lean views keep the line. Report only: nothing is refused. Synthetic fixture
// (the lobby map, made-up ids); no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { liveHarness, payload, type Harness } from './helpers.js';
import { GAME, GOOD, game, server, signedIn, tmp, ANN } from './turn-calls-fixture.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

/**
 * The fixture game, its bonus 118 ({159, 161, 157}, +2 on the map) at `base` on the map and overridden to `override`
 * (none: not overridden). GOOD's third order, 161 → 157 with 4, takes the 2-army neutral 157 and completes it.
 */
async function start(opts: { base?: number; override?: number } = {}) {
  const feed = game();
  const map = feed.map as { bonuses: Array<Record<string, unknown>> };
  if (opts.base !== undefined)
    feed.map = { ...map, bonuses: map.bonuses.map((b) => (String(b.id) === '118' ? { ...b, value: String(opts.base) } : b)) };
  feed.settings = {
    ...(feed.settings as Record<string, unknown>),
    OverriddenBonuses: opts.override === undefined ? [] : [{ bonusID: 118, value: opts.override }],
  };
  const s = server(feed);
  h = await liveHarness({ feed: [feed], pages: signedIn(ANN.feed), warapp: s.warapp, dataDir: tmp() });
  return s;
}

interface Check {
  warnings: string[];
  submit?: { preview: { warnings?: string[] }; previewFolded?: unknown };
}
const check = (args: Record<string, unknown> = {}) => h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, ...args });
const preview = async () => payload<{ preview: { warnings?: string[] } }>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: GOOD })).preview;

const NEG = /^Order 3 completes bonus 118 ⟦[^⟧]+⟧ worth −4 \(territory 157\): it costs 4 income a turn\.$/;
const ZERO = /^Order 3 completes bonus 118 ⟦[^⟧]+⟧ \(territory 157\): it pays nothing in this game\.$/;
const any118 = (lines: readonly string[] | undefined) => (lines ?? []).filter((l) => /completes bonus 118/.test(l));
/** The attack on 157 with 1 army fails in the simulation: 118 is completed only if it lands. */
const WEAK = [
  { kind: 'deploy', territory: 159, armies: 5 },
  { kind: 'move', from: 161, to: 157, armies: 1 },
];
const RISK = /^Order 2 attacks territory 157: if it lands it completes bonus 118 ⟦[^⟧]+⟧ worth −4: it would cost 4 income a turn\.$/;
const RISK_ZERO = /^Order 2 attacks territory 157: if it lands it completes bonus 118 ⟦[^⟧]+⟧ worth 0: it would pay nothing in this game\.$/;
const weakPreview = async () =>
  payload<{ preview: { warnings?: string[] } }>(await h!.call('warapp_submit_turn', { game_id: GAME, orders: WEAK })).preview.warnings;

describe('orders completing a bonus worth 0 or less are warned of (#952)', () => {
  it('a −4 bonus: check_plan and the submit preview warn, and nothing is sent', async () => {
    const s = await start({ base: -4 });
    expect(any118(payload<Check>(await check()).warnings)).toEqual([expect.stringMatching(NEG)]);
    expect(any118((await preview()).warnings)).toEqual([expect.stringMatching(NEG)]);
    expect(s.sent).toEqual([]);
  });

  it('an override turning the +2 base into −4 is warned of', async () => {
    await start({ override: -4 });
    expect(any118(payload<Check>(await check()).warnings)).toEqual([expect.stringMatching(NEG)]);
    expect(any118((await preview()).warnings)).toEqual([expect.stringMatching(NEG)]);
  });

  it('a bonus worth 0 gets the soft note', async () => {
    await start({ override: 0 });
    expect(any118(payload<Check>(await check()).warnings)).toEqual([expect.stringMatching(ZERO)]);
    expect(any118((await preview()).warnings)).toEqual([expect.stringMatching(ZERO)]);
  });

  it('a positive completion is not warned of', async () => {
    await start();
    expect(any118(payload<Check>(await check()).warnings)).toEqual([]);
    expect(any118((await preview()).warnings)).toEqual([]);
  });

  it('an attack that fails in the simulation gets no "completes" line, but the if-it-lands line instead', async () => {
    const s = await start({ override: -4 });
    expect(any118(payload<Check>(await check({ orders: WEAK })).warnings)).toEqual([expect.stringMatching(RISK)]);
    expect(any118(await weakPreview())).toEqual([expect.stringMatching(RISK)]);
    expect(s.sent).toEqual([]);
  });

  it('the if-it-lands line for a bonus worth 0 says it would pay nothing', async () => {
    await start({ override: 0 });
    expect(any118(payload<Check>(await check({ orders: WEAK })).warnings)).toEqual([expect.stringMatching(RISK_ZERO)]);
    expect(any118(await weakPreview())).toEqual([expect.stringMatching(RISK_ZERO)]);
  });

  it('a failing attack on a positive bonus is not warned of', async () => {
    await start();
    expect(any118(payload<Check>(await check({ orders: WEAK })).warnings)).toEqual([]);
    expect(any118(await weakPreview())).toEqual([]);
  });

  it('an attack that lands gets the "completes" line only, never the if-it-lands one too', async () => {
    await start({ override: -4 });
    const lines = payload<Check>(await check()).warnings;
    expect(lines.filter((l) => RISK.test(l))).toEqual([]);
    expect((await preview()).warnings?.filter((l) => RISK.test(l)) ?? []).toEqual([]);
  });

  it("the lean prepare_submit answer keeps the if-it-lands line whole, in the check's warnings and the folded submit preview", async () => {
    await start({ override: -4 });
    const lean = payload<Check>(await check({ orders: WEAK, prepare_submit: true }));
    expect(any118(lean.warnings)).toEqual([expect.stringMatching(RISK)]);
    expect(any118(lean.submit!.preview.warnings)).toEqual([expect.stringMatching(RISK)]);
  });

  it("the lean prepare_submit answer keeps the line, in the check's warnings and the folded submit preview", async () => {
    await start({ override: -4 });
    const lean = payload<Check>(await check({ prepare_submit: true }));
    expect(any118(lean.warnings)).toEqual([expect.stringMatching(NEG)]);
    expect(any118(lean.submit!.preview.warnings)).toEqual([expect.stringMatching(NEG)]);
  });
});
