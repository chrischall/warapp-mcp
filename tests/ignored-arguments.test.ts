// #842 item 2: an argument a tool does not take is never silently dropped. Every tool reports the unknown top-level
// keys it ignored (`ignoredArguments` and one line); warapp_check_plan, whose answer is a safety verdict, refuses them.
// No war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { withIgnoredArguments } from '../src/tools/argument-report.js';
import { liveHarness, payload, textOf, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.harness.close();
  h = undefined;
});

describe('unknown arguments (#842 item 2)', () => {
  it('a tool answers as before, naming the arguments it ignored', async () => {
    h = await liveHarness();
    const plain = payload<Record<string, unknown>>(await h.call('warapp_session_status'));
    expect(plain).not.toHaveProperty('ignoredArguments');
    const res = await h.call('warapp_session_status', { verbose: true, plans: [] });
    expect(res.isError).toBeFalsy();
    const p = payload<Record<string, unknown>>(res);
    expect(p.ignoredArguments).toEqual(['plans', 'verbose']);
    expect(p.ignoredArgumentsNote).toMatch(/not arguments of warapp_session_status/);
    // Everything else is the plain answer.
    const { ignoredArguments: _a, ignoredArgumentsNote: _n, ...rest } = p;
    expect(Object.keys(rest).sort()).toEqual(Object.keys(plain).sort());
  });

  it('warapp_check_plan refuses an unknown argument before reading anything, naming the ones it takes', async () => {
    h = await liveHarness();
    const res = await h.call('warapp_check_plan', { game_id: 1, orders: [], plans: [[]] });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/warapp_check_plan does not take `plans`.*nothing was checked/);
    expect(textOf(res)).toMatch(/alternatives/);
    expect(h.calls).toEqual([]);
  });

  it('names them after an answer that is not a JSON object, an error included, and keeps an indented one indented', () => {
    const text = (t: string, isError?: boolean) => ({ content: [{ type: 'text' as const, text: t }], ...(isError ? { isError } : {}) });
    expect(withIgnoredArguments(text('plain words'), 'warapp_x', ['zz']).content).toEqual([
      { type: 'text', text: 'plain words' },
      { type: 'text', text: expect.stringMatching(/^`zz` is not an argument of warapp_x: ignored/) },
    ]);
    expect(withIgnoredArguments(text('{"a":1}', true), 'warapp_x', ['zz']).content).toHaveLength(2);
    expect(withIgnoredArguments(text('{not json'), 'warapp_x', ['zz']).content).toHaveLength(2);
    const indented = withIgnoredArguments(text('{\n  "a": 1\n}'), 'warapp_x', ['zz']).content[0] as { text: string };
    expect(indented.text).toMatch(/^\{\n {2}"ignoredArguments"/);
    const same = text('{"a":1}');
    expect(withIgnoredArguments(same, 'warapp_x', [])).toBe(same);
  });

  it('the listed input schemas keep their properties', async () => {
    h = await liveHarness();
    const { tools } = await h.harness.client.listTools();
    const check = tools.find((t) => t.name === 'warapp_check_plan')!;
    expect(Object.keys(check.inputSchema.properties ?? {})).toContain('alternatives');
    expect(Object.keys(check.inputSchema.properties ?? {})).not.toContain('plans');
  });
});
