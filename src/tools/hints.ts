/**
 * Context-group hints, published on each tool as `_meta.mint` (mcp-host's
 * `mintHintSchema`). Inert data: a host that does not read them sees an extra
 * `_meta` key and nothing else. The vocabulary and builder are mcp-utils'
 * `/mint` (the host's contract, held in one place).
 *
 * Every warapp tool is in the `work` group: reads are lookups, picks and turn
 * orders are a change, chat is a send. One is canonical: `warapp_my_games`
 * answers what's new (which games need me) and, like every canonical read,
 * offers `view: 'brief'`.
 */
import { type MintIntent, type MintMeta, mintMeta as domainMeta } from '@chrischall/mcp-utils/mint';
import type { McpServer } from '@modelcontextprotocol/server';

/** Every war.app tool's hint builder: the `work` group (mcp-utils' shared `_meta.mint` vocabulary). */
const workMeta = domainMeta('work');

/** `_meta` for a war.app tool, with optional spoken aliases. */
export function mintMeta(intent: MintIntent, aliases?: string[]): MintMeta<'work'> {
  return workMeta(intent, { aliases });
}

/** `_meta` for the group's canonical tool for `intent` (it must accept `view: 'brief'`). */
export function canonicalMeta(intent: MintIntent, aliases: string[]): MintMeta<'work'> {
  return workMeta(intent, { canonical: true, aliases });
}

/** `_meta` for a war.app lookup, with optional spoken aliases. */
export function lookupMeta(aliases?: string[]): MintMeta<'work'> {
  return mintMeta('lookup', aliases);
}

/**
 * Run `register` with `extra` (the tool's top-level `title`) merged into the
 * config of every tool it registers. mcp-utils' registrars (`registerWrite`,
 * `registerConfirmTool`) take `_meta` and annotation overrides, which are
 * passed to them directly, but no top-level `title`, so this patch stays for
 * that one key. The SAME server object is patched (not a proxy), so
 * registerWrite's per-server registry still keys on the real server; the
 * original is restored afterwards, even on a throw.
 */
export function withToolConfig(server: McpServer, extra: Record<string, unknown>, register: () => void): void {
  const target = server as unknown as { registerTool: (...args: unknown[]) => unknown };
  const hadOwn = Object.hasOwn(target, 'registerTool');
  const original = target.registerTool;
  target.registerTool = (name: unknown, config: unknown, ...rest: unknown[]) =>
    original.call(server, name, { ...(config as Record<string, unknown>), ...extra }, ...rest);
  try {
    register();
  } finally {
    if (hadOwn) target.registerTool = original;
    else delete (target as { registerTool?: unknown }).registerTool;
  }
}
