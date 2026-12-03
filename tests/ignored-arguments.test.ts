// #842 item 2: an argument a tool does not take is never silently dropped. Every tool reports the unknown top-level
// keys it ignored (`ignoredArguments` and one line); warapp_check_plan, whose answer is a safety verdict, refuses them.
// No war.app traffic.
import { afterEach, describe, expect, it } from 'vitest';
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { withArgumentReport, withIgnoredArguments } from '../src/tools/argument-report.js';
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

describe('unknown arguments on a refusal (#844 item 1)', () => {
  it('a write tool that refuses still names the misspelt override', async () => {
    h = await liveHarness();
    // `attack_allies` for `attack_ally`: the refusal (the game is not in a turn phase) keeps its own text and hint.
    const res = await h.call('warapp_submit_turn', { game_id: 1, orders: [], attack_allies: true });
    expect(res.isError).toBe(true);
    const text = textOf(res);
    expect(text).toMatch(/not in a turn phase/);
    expect(text).toMatch(/Hint: Turns are planned only while the game is being played/);
    expect(text).toMatch(/`attack_allies` is not an argument of warapp_submit_turn: ignored/);
  });

  it('a refusal with a hint keeps it and names the ignored argument after it', async () => {
    h = await liveHarness();
    const res = await h.call('warapp_get_game', { game_id: 'abc', bogus: 1 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(
      /Game id must be a positive whole number[\s\S]*Hint: Use the number after GameID=[\s\S]*`bogus` is not an argument of warapp_get_game/,
    );
  });

  it('an input that fails the schema names the ignored arguments too', async () => {
    h = await liveHarness();
    const res = await h.call('warapp_surrender', { bogus: 1 });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/Invalid arguments for tool warapp_surrender: game_id/);
    expect(textOf(res)).toMatch(/`bogus` is not an argument of warapp_surrender: ignored/);
    // A failing input with no unknown key is untouched by the extra check.
    const plain = await h.call('warapp_surrender', {});
    expect(textOf(plain)).toMatch(/Invalid arguments for tool warapp_surrender: game_id/);
    expect(textOf(plain)).not.toMatch(/is not an argument/);
  });

  it('keeps the error class and fields, and names the arguments after a plain error too', async () => {
    type Handler = (a: Record<string, unknown>, ctx: unknown) => Promise<unknown>;
    const handlers = new Map<string, Handler>();
    const fake = {
      registerTool: (name: string, _config: unknown, handler: Handler) => {
        handlers.set(name, handler);
      },
    } as unknown as McpServer;
    class Special extends McpToolError {}
    withArgumentReport(fake, () => {
      const schema = z.object({ a: z.number().optional() });
      fake.registerTool('warapp_hinted', { inputSchema: schema }, async () => {
        throw new Special('refused', { hint: 'do this', kind: 'http', status: 503 });
      });
      fake.registerTool('warapp_bare', { inputSchema: schema }, async () => {
        throw new McpToolError('refused bare');
      });
      fake.registerTool('warapp_plain', { inputSchema: schema }, async () => {
        throw new TypeError('boom');
      });
    });
    const call = (name: string, args: Record<string, unknown>) => handlers.get(name)!(args, {}).catch((e: unknown) => e);
    const hinted = (await call('warapp_hinted', { a: 1, zz: 2 })) as McpToolError;
    expect(hinted).toBeInstanceOf(Special);
    expect(hinted).toMatchObject({ message: 'refused', kind: 'http', status: 503 });
    expect(hinted.hint).toMatch(/^do this\n`zz` is not an argument of warapp_hinted: ignored/);
    const bare = (await call('warapp_bare', { zz: 2 })) as McpToolError;
    expect(bare.message).toBe('refused bare');
    expect(bare.hint).toMatch(/^`zz` is not an argument of warapp_bare/);
    const plain = (await call('warapp_plain', { zz: 2, yy: 1 })) as Error;
    expect(plain).toBeInstanceOf(TypeError);
    expect(plain.message).toMatch(/^boom\n\n`yy`, `zz` are not arguments of warapp_plain/);
    // No unknown key: the error passes through untouched.
    expect(((await call('warapp_plain', {})) as Error).message).toBe('boom');
  });
});
