// #842 item 2: an argument a tool does not take is never silently dropped. zod strips unknown keys before a handler
// runs, so a misspelt option (`plans` for `alternatives`) quietly gave a different answer. Schemas are not made strict
// (a client that sends an extra field would then fail every call); instead, at registration, every tool's object
// schema is parsed loose (unknown keys kept, which JSON Schema allows anyway: the listed schema gains only
// `additionalProperties: {}`), the handler gets the known keys alone, exactly as before, and the answer names the
// unknown top-level keys: `ignoredArguments` and a one-line `ignoredArgumentsNote` at the head of a JSON answer, a
// line after any other. A tool in `REFUSE_UNKNOWN` refuses them instead, before doing anything: warapp_check_plan,
// whose answer is a safety verdict that a dropped option changes without a trace.
import { McpToolError } from '@chrischall/mcp-utils';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

/** The tools that refuse an unknown argument rather than report it. */
export const REFUSE_UNKNOWN: ReadonlySet<string> = new Set(['warapp_check_plan']);

/** `result` with the ignored arguments named: at the head of a JSON object answer (indentation kept), else a line after it. */
export function withIgnoredArguments<T extends CallToolResult>(result: T, tool: string, ignored: readonly string[]): T {
  if (!ignored.length || !result || !Array.isArray(result.content)) return result;
  const note = `${ignored.map((k) => `\`${k}\``).join(', ')} ${ignored.length === 1 ? 'is not an argument' : 'are not arguments'} of ${tool}: ignored (check the spelling against its input schema).`;
  const first = result.content[0];
  if (!result.isError && first?.type === 'text' && /^\s*\{/.test(first.text)) {
    try {
      const parsed = JSON.parse(first.text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const next = { ignoredArguments: [...ignored], ignoredArgumentsNote: note, ...(parsed as Record<string, unknown>) };
        const text = /^\{\n/.test(first.text) ? JSON.stringify(next, null, 2) : JSON.stringify(next);
        return { ...result, content: [{ ...first, text }, ...result.content.slice(1)] };
      }
    } catch {
      // Not JSON after all: the line below.
    }
  }
  return { ...result, content: [...result.content, { type: 'text', text: note }] };
}

/** The object schema's keys and its loose twin; undefined when the schema is not a plain (stripping) object. */
function looseOf(schema: unknown): { keys: ReadonlySet<string>; loose: z.ZodObject } | undefined {
  if (!(schema instanceof z.ZodObject)) return undefined;
  // A schema that already keeps or refuses unknown keys (a catchall, strict, loose) is left as it is.
  if (schema.def.catchall !== undefined) return undefined;
  return { keys: new Set(Object.keys(schema.shape)), loose: schema.loose() };
}

/**
 * Run `register` with every tool it registers reporting (or, in {@link REFUSE_UNKNOWN}, refusing) unknown top-level
 * arguments. The same server object is patched and restored afterwards, as `withLocalTimes` does.
 */
export function withArgumentReport(server: McpServer, register: () => void): void {
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const hadOwn = Object.hasOwn(target, 'registerTool');
  const original = target.registerTool;
  target.registerTool = (...args: unknown[]) => {
    const [name, config, handler] = args as [string, { inputSchema?: unknown } | undefined, unknown];
    const shape = config ? looseOf(config.inputSchema) : undefined;
    if (!shape || typeof handler !== 'function' || args.length !== 3) return original.apply(server, args);
    const run = handler as (a: Record<string, unknown>, ctx: unknown) => Promise<CallToolResult>;
    const wrapped = async (raw: Record<string, unknown>, ctx: unknown) => {
      const ignored = Object.keys(raw ?? {}).filter((k) => !shape.keys.has(k)).sort();
      if (!ignored.length) return run(raw, ctx);
      if (REFUSE_UNKNOWN.has(name))
        throw new McpToolError(
          `${name} does not take ${ignored.map((k) => `\`${k}\``).join(', ')}: nothing was checked, since an option it drops would change the answer.`,
          { hint: `Its arguments: ${[...shape.keys].join(', ')}. Resend without the others (several order sets to compare go in \`alternatives\`).` },
        );
      const known = Object.fromEntries(Object.entries(raw).filter(([k]) => shape.keys.has(k)));
      return withIgnoredArguments(await run(known, ctx), name, ignored);
    };
    return original.apply(server, [name, { ...config, inputSchema: shape.loose }, wrapped]);
  };
  try {
    register();
  } finally {
    if (hadOwn) target.registerTool = original;
    else delete (target as { registerTool?: unknown }).registerTool;
  }
}
