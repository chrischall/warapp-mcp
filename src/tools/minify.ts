// Every tool result's JSON text is minified (owner, 2026-12-04: a usage audit found pretty-printed answers — mcp-utils'
// `textResult`, its confirm previews and healthcheck, the raw views — 1.7× their minified size). One output-layer
// wrapper, applied in registerAllTools outside every other wrapper, so it covers every tool and every result its
// handler returns (an error result included). Text that is not JSON passes through untouched. The confirm gate hashes
// the preview object, never this text, so minifying it changes no confirmation.
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';

/** One text block minified when it is indented JSON; the same string otherwise. */
function minifyText(text: string): string {
  // Only JSON that carries a newline can shrink: a minified answer is never parsed again.
  if (!/^\s*[[{]/.test(text) || !text.includes('\n')) return text;
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

/** `result` with its JSON text minified; the same object when nothing changes. */
export function minifyResult<T extends CallToolResult>(result: T): T {
  if (!result || !Array.isArray(result.content)) return result;
  let changed = false;
  const content = result.content.map((c) => {
    if (c.type !== 'text') return c;
    const text = minifyText(c.text);
    if (text === c.text) return c;
    changed = true;
    return { ...c, text };
  });
  return changed ? { ...result, content } : result;
}

/**
 * Run `register` with every tool it registers answering minified JSON. The same server object is patched and restored
 * afterwards, as `withLocalTimes` does.
 */
export function withMinifiedJson(server: McpServer, register: () => void): void {
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const hadOwn = Object.hasOwn(target, 'registerTool');
  const original = target.registerTool;
  target.registerTool = (...args: unknown[]) => {
    const last = args.length - 1;
    const handler = args[last];
    if (typeof handler === 'function') {
      args[last] = async (...callArgs: unknown[]) => minifyResult((await (handler as (...a: unknown[]) => Promise<CallToolResult>)(...callArgs)) as CallToolResult);
    }
    return original.apply(server, args);
  };
  try {
    register();
  } finally {
    if (hadOwn) target.registerTool = original;
    else delete (target as { registerTool?: unknown }).registerTool;
  }
}
