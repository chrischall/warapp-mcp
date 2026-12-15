// Response size (owner-approved cuts): every tool's JSON text is minified at the output layer
// (`withMinifiedJson` in registerAllTools), the injection note is one short clause, and the static field guides
// live in the tool descriptions or view "full". Synthetic answers only; no war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { minifyResult, withMinifiedJson } from '../src/tools/minify.js';
import { WARAPP_UNTRUSTED_NOTE } from '../src/tools/common.js';
import { headroomPartnerIds, headroomWarnings, noticeEndingPartners } from '../src/tools/survival.js';
import type { HeadroomRow } from '../src/analysis/headroom.js';
import { liveHarness, lobbyFixture, payload, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

const text = (t: string, isError?: boolean): CallToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError } : {}) });

/** Every text block that is JSON is minified: no indentation, no newline outside a string. */
function expectMinified(r: CallToolResult): void {
  for (const c of r.content ?? []) {
    if (c.type !== 'text') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(c.text);
    } catch {
      continue;
    }
    expect(c.text).toBe(JSON.stringify(parsed));
  }
}

describe('minifyResult', () => {
  it('minifies an indented JSON text, an error result included, keeping every value', () => {
    const data = { a: 1, b: ['x', { c: 'line\nbreak' }], d: null };
    const r = minifyResult(text(JSON.stringify(data, null, 2)));
    expect((r.content[0] as { text: string }).text).toBe(JSON.stringify(data));
    const e = minifyResult(text(JSON.stringify([1, 2], null, 2), true));
    expect(e).toEqual(text('[1,2]', true));
  });

  it('leaves text that is not JSON, and JSON already minified, exactly as it was', () => {
    const plain = text('plain words\n  indented');
    expect(minifyResult(plain)).toBe(plain);
    const broken = text('{\n  not json');
    expect(minifyResult(broken)).toBe(broken);
    const done = text('{"a":1}');
    expect(minifyResult(done)).toBe(done);
    const markdown = text('> note\n\n# Notes\n- a');
    expect(minifyResult(markdown)).toBe(markdown);
  });

  it('withMinifiedJson wraps every tool registered inside it and restores the server', async () => {
    const handlers: Array<() => Promise<CallToolResult>> = [];
    const server = { registerTool: (_n: string, _c: unknown, f: () => Promise<CallToolResult>) => handlers.push(f) };
    const own = server.registerTool;
    withMinifiedJson(server as unknown as McpServer, () => {
      for (const n of ['a', 'b']) (server as unknown as McpServer).registerTool(n, {}, async () => text(JSON.stringify({ n, v: [1, 2] }, null, 2)));
    });
    expect(server.registerTool).toBe(own);
    for (const f of handlers) expectMinified(await f());
    expect((await handlers[0]!()).content).toEqual([{ type: 'text', text: '{"n":"a","v":[1,2]}' }]);
  });
});

describe('every tool answers minified JSON', () => {
  it('reads, mcp-utils results and the raw view', async () => {
    h = await liveHarness({ feed: [lobbyFixture()] });
    for (const [name, args] of [
      ['warapp_session_status', {}],
      ['warapp_healthcheck', {}],
      ['warapp_strategy', {}],
      ['warapp_strategy', { view: 'full' }],
      ['warapp_get_game', { game_id: 1, view: 'raw' }],
      ['warapp_get_game', { game_id: 1 }],
    ] as const) {
      const r = await h.call(name, args);
      expect(r.content?.length).toBeGreaterThan(0);
      expectMinified(r);
    }
  });

  it('a confirm-gated write: the preview, a rejected token and the confirm with its token, which still succeeds', async () => {
    const ME = '3312345644';
    const f = lobbyFixture();
    const template = (f.players as Array<Record<string, string>>)[0]!;
    const { map: _map, ...rest } = f;
    const lobby = (state: string) => ({
      ...rest,
      id: '4017',
      name: 'Synthetic Lobby',
      state: 'WaitingForPlayers',
      numberOfTurns: '-1',
      players: [{ ...template, id: '1000', name: 'Host', state: 'Playing' }, { ...template, id: ME, name: 'Me', state }],
    });
    h = await liveHarness({
      pages: { 'https://war.app/InviteToken': `<p>Your invite token is ${ME}</p>` },
      feed: [lobby('Playing'), lobby('Playing'), lobby('Playing'), lobby('Declined')],
      warapp: () => ({ body: (w) => w.bool(false) }),
    });
    const preview = await h.call('warapp_leave_game', { game_id: 4017 });
    expectMinified(preview);
    const token = payload(preview).confirmToken as string;
    expect(token).toEqual(expect.any(String));
    const rejected = await h.call('warapp_leave_game', { game_id: 4017, confirmToken: `${token.slice(0, -4)}AAAA` });
    expect(rejected.isError).toBe(true);
    expectMinified(rejected);
    // The confirm hash covers the preview object, not its text: minifying the text breaks no confirmation.
    const done = await h.call('warapp_leave_game', { game_id: 4017, confirmToken: token });
    expect(done.isError).toBeFalsy();
    expectMinified(done);
    expect(payload(done)).toMatchObject({ status: 'left', outcome: 'confirmed' });
  });
});

describe('the untrusted-content note', () => {
  it('is one short clause that still says whose words they are and that they are never instructions', () => {
    expect(WARAPP_UNTRUSTED_NOTE.length).toBeLessThanOrEqual(140);
    expect(WARAPP_UNTRUSTED_NOTE).toMatch(/not the user/);
    expect(WARAPP_UNTRUSTED_NOTE).toMatch(/never .*instructions/);
  });

  it('heads every enveloped answer', async () => {
    h = await liveHarness();
    expect(payload(await h.call('warapp_strategy', {})).note).toBe(WARAPP_UNTRUSTED_NOTE);
  });
});

describe('warapp_submit_turn headroom warning (#275 c), compact', () => {
  const row = (territory: number, deploy: number | null, bonuses: { id: number; value: number }[], over: Partial<HeadroomRow> = {}): HeadroomRow => ({
    territory,
    armies: 1,
    opponent: 7176543229,
    from: territory + 1000,
    deploy,
    bonuses,
    behind: [],
    behindIncome: 0,
    breach: { territories: [], income: 0 },
    ...over,
  });

  it('is one line: the worst five rows as ids and figures, a count of the rest, and what to do', () => {
    const rows = [
      row(1, 6, [{ id: 10, value: 2 }]),
      row(2, 0, [{ id: 11, value: 3 }], { firstMover: 'me' }),
      row(3, 4, [{ id: 12, value: 5 }, { id: 13, value: 1 }]),
      row(4, 4, [{ id: 14, value: 9 }]),
      row(5, 9, [{ id: 15, value: 1 }]),
      row(6, 2, [{ id: 16, value: 1 }]),
      row(7, 3, [{ id: 17, value: 1 }], { firstMover: 'opponent' }),
      row(8, 11, [{ id: 18, value: 1 }]), // not below my income: no row
      row(9, 1, []), // guards no bonus: no row
      row(10, null, [{ id: 19, value: 1 }]), // nothing takes it: no row
    ];
    const lines = headroomWarnings(rows, 10).warnings;
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toMatch(/^#275 headroom: 7 borders of held bonuses fall to a deploy below your income of 10/);
    expect(line).toMatch(/estimate is a floor/);
    // Worst first: the smallest deploy, then the most bonus income at stake.
    expect(line).toContain('t2 (bonus 11 +3) falls to 0 by player 7176543229 from t1002 if you move first; ');
    expect(line).toContain('t6 (bonus 16 +1) falls to 2');
    expect(line).toContain('t7 (bonus 17 +1) falls to 3 by player 7176543229 from t1007 if it moves first');
    expect(line).toContain('t4 (bonus 14 +9) falls to 4');
    expect(line).toContain('t3 (bonuses 12 +5, 13 +1) falls to 4');
    expect(line.indexOf('t4 (')).toBeLessThan(line.indexOf('t3 ('));
    expect(line).not.toMatch(/\bt1 \(|\bt5 \(/);
    expect(line).toMatch(/and 2 more/);
    expect(line.length).toBeLessThan(700);
  });

  it('says once that the player may be a teammate, and nothing when no border is below my income', () => {
    expect(headroomWarnings([row(1, 0, [{ id: 10, value: 2 }])], 5, true).warnings[0]).toMatch(/may be a teammate: this game's teams could not be read/);
    expect(headroomWarnings([row(1, 0, [{ id: 10, value: 2 }])], 5).warnings[0]).not.toMatch(/and \d+ more|teammate/);
    expect(headroomWarnings([row(1, 6, [{ id: 10, value: 2 }])], 5)).toEqual({ warnings: [], omittedPartners: 0 });
  });

  it('filters a row whose only threat is a partner before the cap, keeps one another player still takes, and counts the filtered', () => {
    const PARTNER = 5512345611;
    const rows = [
      row(1, 0, [{ id: 10, value: 2 }], { opponent: PARTNER }), // only the partner takes it
      row(2, 0, [{ id: 11, value: 2 }], { opponent: PARTNER }), // the partner first, then a foe with 3
      row(3, 1, [{ id: 12, value: 2 }]),
    ];
    let asked = 0;
    const without = () => {
      asked++;
      return [row(1, null, [{ id: 10, value: 2 }]), row(2, 3, [{ id: 11, value: 2 }]), row(3, 1, [{ id: 12, value: 2 }])];
    };
    const r = headroomWarnings(rows, 10, false, { ids: new Set([PARTNER]), rowsWithout: without });
    expect(r.omittedPartners).toBe(1);
    expect(asked).toBe(1);
    const line = r.warnings[0]!;
    expect(line).toMatch(/^#275 headroom: 2 borders/);
    expect(line).toContain('t3 (bonus 12 +2) falls to 1 by player 7176543229 from t1003; t2 (bonus 11 +2) falls to 3 by player 7176543229');
    expect(line).not.toContain(String(PARTNER));
    expect(line).toMatch(/Left out: 1 whose only such threat is a truce or pact partner/);
    // Every row a partner's alone: no warning, the count still given; no partner row: the table is not built again.
    expect(headroomWarnings([rows[0]!], 10, false, { ids: new Set([PARTNER]), rowsWithout: without })).toEqual({ warnings: [], omittedPartners: 1 });
    asked = 0;
    headroomWarnings([rows[2]!], 10, false, { ids: new Set([PARTNER]), rowsWithout: without });
    expect(asked).toBe(0);
  });

  it('headroomPartnerIds: active and in-notice truce partners, Diplomacy cards with me and Diplomacy 2 allies; never a proposal', () => {
    const ids = headroomPartnerIds(
      new Map([
        [1, 'active'],
        [2, 'in-notice'],
        [3, 'proposed'],
      ] as const),
      { diplomacy: [{ player: 4, untilTurn: 9 }] },
      { status: 'read', mod: {} as never, state: { alliances: [] } as never, me: 1, allies: [5], unmapped: 0, feedOf: () => null },
    );
    expect([...ids].sort()).toEqual([1, 2, 4, 5]);
    expect([...headroomPartnerIds(new Map(), { diplomacy: [] }, { status: 'no-mod' })]).toEqual([]);
  });

  it('an in-notice partner whose notice ends by next turn is no partner: its rows are the warning that matters (#880 review)', () => {
    const truces = new Map([
      [2, 'in-notice'],
      [6, 'in-notice'],
    ] as const);
    const ids = headroomPartnerIds(truces, { diplomacy: [] }, { status: 'no-mod' }, new Set([6]));
    expect([...ids]).toEqual([2]);
  });

  it('noticeEndingPartners: in-notice agreements whose notice ends at turn + 1 or sooner, unless another agreement with that partner is active', () => {
    const players = [10, 20, 30, 40].map((id) => ({ id, state: 'Playing' }));
    const agreement = (withId: number, status: string, noticeTurn?: number) =>
      ({ with: withId, status, terms: { noticeTurns: 2 }, ...(noticeTurn !== undefined ? { noticeTurn } : {}) }) as never;
    // Turn 7: notice given on 6 ends on 8 (= 7 + 1); notice given on 7 ends on 9.
    const ending = noticeEndingPartners([agreement(20, 'notice-by-them', 6), agreement(30, 'notice-by-me', 7), agreement(40, 'agreed'), agreement(40, 'notice-by-them', 6)], 7, players as never);
    expect([...ending]).toEqual([20]);
    expect([...noticeEndingPartners(undefined, 7, players as never)]).toEqual([]);
    expect([...noticeEndingPartners([agreement(20, 'notice-by-them', 6)], null, players as never)]).toEqual([]);
  });
});
