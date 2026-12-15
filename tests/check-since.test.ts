// A shorter answer to a repeat check (#813): warapp_check_plan's `since_check` leaves out, and names, what an earlier
// check's answer already showed. Synthetic fixtures only.
import { afterEach, describe, expect, it } from 'vitest';
import { CheckSinceStore, MAX_KEPT_CHECKS } from '../src/tools/check-since.js';
import { payload, textOf, type Harness } from './helpers.js';
import { GAME, GOOD, OTHER, harness as start, type Phase1 } from './turn-calls-fixture.js';

type Rec = Record<string, unknown>;
const rows = (n: number, tag = 'row') => Array.from({ length: n }, (_, i) => ({ territory: { id: i + 1, name: `${tag} territory ${i + 1}` }, armies: i }));
const KEY = '1:2:3';

describe('CheckSinceStore', () => {
  it('a first answer is whole and carries its id', () => {
    const s = new CheckSinceStore();
    const body = { summary: 'fine', headroom: rows(5) };
    const a = s.answer(KEY, body, body) as Rec;
    expect(a).toMatchObject(body);
    expect(a.checkId).toMatch(/^[0-9a-f]{8}$/);
    expect(a).not.toHaveProperty('unchanged');
  });

  it('an unchanged list is named, not repeated; a changed one is whole; one no longer there is named in `gone`', () => {
    const s = new CheckSinceStore();
    const one = { summary: 'fine', headroom: rows(5), warnings: ['a long warning about the border of territory 7, kept'], commander: { text: 'x'.repeat(60) } };
    const id = (s.answer(KEY, one, one) as Rec).checkId as string;
    const two = { summary: 'fine', headroom: rows(5), warnings: ['another long warning about the border of territory 8'] };
    const b = s.answer(KEY, two, two, id) as Rec;
    expect(b).not.toHaveProperty('headroom');
    expect(b.warnings).toEqual(two.warnings);
    expect(b.summary).toBe('fine');
    expect(b.unchanged).toMatchObject({ since: id, fields: ['headroom'], gone: ['commander'] });
  });

  it('what was cut to its first rows before is shown when this answer has more of it', () => {
    const s = new CheckSinceStore();
    const whole = { headroom: rows(8) };
    const cut = { headroom: rows(3), headroomMore: 5 };
    const id = (s.answer(KEY, whole, cut) as Rec).checkId as string;
    const same = s.answer(KEY, whole, cut, id) as Rec;
    expect(same).not.toHaveProperty('headroom');
    expect(same).not.toHaveProperty('headroomMore');
    expect(s.answer(KEY, whole, whole, id)).toMatchObject(whole);
    // The other way round, the reader has every row already.
    const full = (s.answer(KEY, whole, whole) as Rec).checkId as string;
    expect(s.answer(KEY, whole, cut, full)).not.toHaveProperty('headroom');
  });

  it('a cut list whose first rows are the same but whose rest changed is shown', () => {
    const s = new CheckSinceStore();
    const id = (s.answer(KEY, { headroom: rows(8) }, { headroom: rows(3), headroomMore: 5 }) as Rec).checkId as string;
    expect(s.answer(KEY, { headroom: rows(9) }, { headroom: rows(3), headroomMore: 6 }, id)).toMatchObject({ headroom: rows(3), headroomMore: 6 });
  });

  it('`gone` names only what the check no longer finds: not a list cut to its count, nor what only view "full" adds', () => {
    const s = new CheckSinceStore();
    const full = { otherReplies: rows(4), assumptions: rows(3), belowPlanBasis: 'x'.repeat(60), staging: rows(2) };
    const id = (s.answer(KEY, full, full) as Rec).checkId as string;
    const b = s.answer(KEY, { otherReplies: rows(5) }, { otherRepliesMore: 5 }, id) as Rec;
    expect(b).toMatchObject({ otherRepliesMore: 5, unchanged: { fields: [], gone: ['staging'] } });
  });

  it('a chain: the id of a shortened answer stands for all the reader has', () => {
    const s = new CheckSinceStore();
    const body = { headroom: rows(5) };
    const a = (s.answer(KEY, body, body) as Rec).checkId as string;
    const b = (s.answer(KEY, body, body, a) as Rec).checkId as string;
    expect(s.answer(KEY, body, body, b)).not.toHaveProperty('headroom');
  });

  it("the summary and the submit are never left out, and neither is a field shorter than its name's cost", () => {
    const s = new CheckSinceStore();
    const body = { safe: false, summary: 'a'.repeat(200), submit: { confirmToken: 'b'.repeat(80) } };
    const id = (s.answer(KEY, body, body) as Rec).checkId as string;
    expect(s.answer(KEY, body, body, id)).toMatchObject(body);
  });

  it("an id that is unknown, dropped, or another game's, turn's or player's gives the whole answer and says so", () => {
    const s = new CheckSinceStore();
    const body = { headroom: rows(5) };
    const id = (s.answer(KEY, body, body) as Rec).checkId as string;
    for (const [key, since] of [['1:3:3', id], [KEY, 'ffffffff']] as const) {
      const a = s.answer(key, body, body, since) as Rec;
      expect(a).toMatchObject(body);
      expect(a.sinceNote).toMatch(/whole/);
    }
    for (let i = 0; i < MAX_KEPT_CHECKS; i++) s.answer(KEY, body, body);
    expect(s.answer(KEY, body, body, id)).toMatchObject(body);
  });
});

describe('warapp_check_plan since_check', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.harness.close();
    h = undefined;
  });
  const check = (args: Rec = {}) => h!.call('warapp_check_plan', { game_id: GAME, orders: GOOD, ...args });

  it('the prepared submit after a check of the same orders is shorter, and its preview and token are whole', async () => {
    h = (await start()).h;
    const first = payload<Rec>(await check());
    const wholeText = textOf(await check({ prepare_submit: true }));
    const r = await check({ prepare_submit: true, since_check: first.checkId });
    const p = payload<Rec>(r);
    expect(textOf(r).length).toBeLessThan(wholeText.length);
    const whole = JSON.parse(wholeText) as Rec;
    const { fields } = p.unchanged as { fields: string[] };
    expect(fields.length).toBeGreaterThan(0);
    // Every field is in the answer or named, and what is named was in the first answer.
    for (const k of Object.keys(whole)) expect(k in p || fields.some((f) => k === f || k.startsWith(f)), k).toBe(true);
    for (const f of fields) expect(first).toHaveProperty(f);
    expect(p.summary).toEqual(first.summary);
    expect((p.submit as Phase1).preview).toEqual((whole.submit as Phase1).preview);
    const done = payload<Rec>(await h.call('warapp_confirm', { confirmToken: (p.submit as Phase1).confirmToken, expect_tool: 'warapp_submit_turn' }));
    expect(done).toMatchObject({ status: 'committed' });
  });

  it('other orders: what changed is shown as a whole check shows it', async () => {
    h = (await start()).h;
    const first = payload<Rec>(await check());
    const whole = payload<Rec>(await check({ orders: OTHER }));
    const p = payload<Rec>(await check({ orders: OTHER, since_check: first.checkId }));
    const known = new Set((p.unchanged as { fields: string[] } | undefined)?.fields ?? []);
    for (const [k, v] of Object.entries(whole)) {
      if (k === 'checkId') continue;
      if (known.has(k)) expect(first[k], k).toEqual(v);
      else expect(p[k], k).toEqual(v);
    }
  });

  it('without it the answer gains only its id', async () => {
    h = (await start()).h;
    const a = payload<Rec>(await check());
    expect(a.checkId).toMatch(/^[0-9a-f]{8}$/);
    expect(a).not.toHaveProperty('unchanged');
    expect(a).not.toHaveProperty('sinceNote');
  });

  it('refuses alternatives with since_check, before any read', async () => {
    h = (await start()).h;
    const r = await check({ alternatives: [OTHER], since_check: 'abcdef01' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/since_check/);
    expect(h.exchanges).toEqual([]);
  });
});
