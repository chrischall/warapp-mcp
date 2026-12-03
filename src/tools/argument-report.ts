// #842 item 2: an argument a tool does not take is never silently dropped. zod strips unknown keys before a handler
// runs, so a misspelt option (`plans` for `alternatives`) quietly gave a different answer. Schemas are not made strict
// (a client that sends an extra field would then fail every call); instead, at registration, every tool's object
// schema is parsed loose (unknown keys kept, which JSON Schema allows anyway: the listed schema gains only
// `additionalProperties: {}`), the handler gets the known keys alone, exactly as before, and the answer names the
// unknown top-level keys: `ignoredArguments` and a one-line `ignoredArgumentsNote` at the head of a JSON answer, a
// line after any other. A tool in `REFUSE_UNKNOWN` refuses them instead, before doing anything: warapp_check_plan,
// whose answer is a safety verdict that a dropped option changes without a trace.
// #844 item 1: a refusal names them too, since the misspelt option is often the very override it asks for: a thrown
// McpToolError gains the note in its hint (after any hint it had), any other thrown Error in its message (a copy, of the
// same class, so a cached error is never changed), and an input the schema refuses gains it as one more issue.
import { McpToolError } from '@chrischall/mcp-utils';
import { type CallToolResult, type McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { z } from 'zod';

/** The tools that refuse an unknown argument rather than report it. */
export const REFUSE_UNKNOWN: ReadonlySet<string> = new Set(['warapp_check_plan']);

/** `result` with the ignored arguments named: at the head of a JSON object answer (indentation kept), else a line after it. */
export function withIgnoredArguments<T extends CallToolResult>(result: T, tool: string, ignored: readonly string[]): T {
  if (!ignored.length || !result || !Array.isArray(result.content)) return result;
  const note = ignoredNote(tool, ignored);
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

/** The one line naming the ignored arguments. */
function ignoredNote(tool: string, ignored: readonly string[]): string {
  return `${ignored.map((k) => `\`${k}\``).join(', ')} ${ignored.length === 1 ? 'is not an argument' : 'are not arguments'} of ${tool}: ignored (check the spelling against its input schema).`;
}

/**
 * The thrown `e` with the ignored arguments named: a copy of the same class with the note after an McpToolError's
 * hint (or as its hint), or after any other Error's message. An SDK ProtocolError (a URL elicitation the client acts on)
 * and a thrown non-Error pass through untouched.
 */
export function errorWithIgnoredArguments(e: unknown, tool: string, ignored: readonly string[]): unknown {
  if (!ignored.length || !(e instanceof Error) || e instanceof ProtocolError) return e;
  const note = ignoredNote(tool, ignored);
  const copy = Object.create(Object.getPrototypeOf(e) as object) as Error;
  for (const key of Reflect.ownKeys(e)) Object.defineProperty(copy, key, Object.getOwnPropertyDescriptor(e, key)!);
  if (e instanceof McpToolError) {
    const hint = e.hint ? `${e.hint}\n${note}` : note;
    Object.defineProperty(copy, 'hint', { value: hint, writable: true, enumerable: true, configurable: true });
  } else {
    Object.defineProperty(copy, 'message', { value: `${e.message}\n\n${note}`, writable: true, enumerable: false, configurable: true });
  }
  return copy;
}

/**
 * `loose` with one more issue naming the unknown keys, added only when the input already fails (so a valid input is
 * untouched): the SDK refuses such an input before any handler runs, listing every issue.
 */
function namingUnknownOnFailure(loose: z.ZodObject, keys: ReadonlySet<string>, tool: string): z.ZodObject {
  return loose.superRefine(
    (value, ctx) => {
      const ignored = value && typeof value === 'object' ? Object.keys(value).filter((k) => !keys.has(k)).sort() : [];
      if (ignored.length) ctx.addIssue({ code: 'custom', message: ignoredNote(tool, ignored), input: value });
    },
    { when: (payload) => payload.issues.length > 0 },
  );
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
      let result: CallToolResult;
      try {
        result = await run(known, ctx);
      } catch (e) {
        throw errorWithIgnoredArguments(e, name, ignored);
      }
      return withIgnoredArguments(result, name, ignored);
    };
    const inputSchema = REFUSE_UNKNOWN.has(name) ? shape.loose : namingUnknownOnFailure(shape.loose, shape.keys, name);
    return original.apply(server, [name, { ...config, inputSchema }, wrapped]);
  };
  try {
    register();
  } finally {
    if (hadOwn) target.registerTool = original;
    else delete (target as { registerTool?: unknown }).registerTool;
  }
}
