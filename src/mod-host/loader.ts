// Finding, validating and combining mod plugins (docs/MODS.md).
//
// Built-ins come from the generated index. On a local install, any .js / .mjs file in the mods folder
// (WARAPP_MODS_DIR, default `<data dir>/mods`) is imported at startup: its default export is a ModPlugin, or a
// function `(sdk) => ModPlugin`. A file that fails to import or does not validate is skipped with a line on stderr, so a
// bad plugin never stops the server (stdout is the JSON-RPC channel). A plugin is code run with this process's rights,
// so a hosted server, where no user puts files beside it, never reads the folder.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEnvVar, type EnvSource } from '@chrischall/mcp-utils';
import { dataDir } from '../config.js';
import { isHosted } from '../hosted.js';
import * as SDK from '../mod-sdk.js';
import type { ModPlugin } from '../mod-sdk.js';
import { isRecord } from '../scalars.js';
import { BUILTIN_MODS } from './builtins.generated.js';

type Warn = (message: string) => void;

const stderrWarn: Warn = (m) => {
  process.stderr.write(`[warapp-mcp] ${m}\n`);
};

/** Where dropped-in plugins live (an unset .mcpb `${user_config.…}` placeholder reads as unset). */
export const modsDir = (env: EnvSource = process.env): string => readEnvVar('WARAPP_MODS_DIR', { env }) ?? join(dataDir(env), 'mods');

const ALLIANCE_FUNCTIONS = ['read', 'propose', 'accept', 'decline', 'breakOrder', 'breakTarget', 'isBreakAlert'] as const satisfies readonly (keyof SDK.ModAllianceRules)[];

const GIFT_FUNCTIONS = ['received', 'given', 'send', 'repeat', 'maxTurns', 'plans', 'cancel'] as const satisfies readonly (keyof SDK.ModGiftRules)[];

function actionProblems(a: unknown, i: number): string[] {
  if (!isRecord(a)) return [`\`actions[${i}]\` must be an object`];
  const out: string[] = [];
  for (const f of ['name', 'description']) if (typeof a[f] !== 'string' || !(a[f] as string).trim()) out.push(`\`actions[${i}].${f}\` must be a non-empty string`);
  if (!['mine', 'any', 'bonus'].includes(a.target as string)) out.push(`\`actions[${i}].target\` must be mine, any or bonus`);
  if (a.card !== undefined && typeof a.card !== 'string') out.push(`\`actions[${i}].card\` must be a string`);
  for (const f of ['build', 'parse']) if (typeof a[f] !== 'function') out.push(`\`actions[${i}].${f}\` must be a function`);
  for (const f of ['options', 'enabled']) if (a[f] !== undefined && typeof a[f] !== 'function') out.push(`\`actions[${i}].${f}\` must be a function`);
  return out;
}

/** What is wrong with a plugin object (empty when it is a valid ModPlugin). */
export function validateMod(p: unknown): string[] {
  if (!isRecord(p)) return ['the default export is not an object (or a function returning one)'];
  const out: string[] = [];
  if (p.apiVersion !== SDK.MOD_PLUGIN_API_VERSION) {
    out.push(`it was written for mod plugin API version ${String(p.apiVersion)}; this server speaks ${SDK.MOD_PLUGIN_API_VERSION}`);
  }
  if (!Number.isInteger(p.id) || (p.id as number) <= 0) out.push('`id` must be the mod\'s war.app id (a positive whole number)');
  for (const f of ['name', 'short', 'note']) {
    const v = p[f];
    if (typeof v !== 'string' || !v.trim()) out.push(`\`${f}\` must be a non-empty string`);
  }
  if (typeof p.turnRules !== 'boolean') out.push('`turnRules` must be true or false');
  if (p.modelled !== undefined && typeof p.modelled !== 'boolean') out.push('`modelled` must be true or false');
  if (p.alliances !== undefined) {
    const a = p.alliances;
    if (!isRecord(a)) out.push('`alliances` must be an object');
    else for (const f of ALLIANCE_FUNCTIONS) if (typeof a[f] !== 'function') out.push(`\`alliances.${f}\` must be a function`);
  }
  for (const f of ['check', 'advise', 'keepsOf', 'splash']) if (p[f] !== undefined && typeof p[f] !== 'function') out.push(`\`${f}\` must be a function`);
  if (p.wards !== undefined && !isRecord(p.wards)) out.push('`wards` must be an object');
  if (p.homeUnits !== undefined && !Array.isArray(p.homeUnits)) out.push('`homeUnits` must be a list');
  if (p.actions !== undefined) {
    if (!Array.isArray(p.actions)) out.push('`actions` must be a list');
    else out.push(...(p.actions as unknown[]).flatMap(actionProblems));
  }
  if (p.gifts !== undefined) {
    const g = p.gifts;
    if (!isRecord(g)) out.push('`gifts` must be an object');
    else for (const f of GIFT_FUNCTIONS) if (typeof g[f] !== 'function') out.push(`\`gifts.${f}\` must be a function`);
  }
  return out;
}

/** Import every .js / .mjs plugin in `dir`, by file name; a bad one is skipped with a warning. */
export async function loadModDir(dir: string, warn: Warn = stderrWarn): Promise<ModPlugin[]> {
  if (!existsSync(dir)) return [];
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => /\.m?js$/.test(f)).sort();
  } catch (e) {
    warn(`the mods folder ${dir} cannot be read: ${(e as Error).message}`);
    return [];
  }
  const found: ModPlugin[] = [];
  for (const f of files) {
    try {
      const { default: exported } = (await import(pathToFileURL(join(dir, f)).href)) as { default?: unknown };
      if (exported === undefined) throw new Error('it has no default export');
      const p = typeof exported === 'function' ? await (exported as (sdk: typeof SDK) => unknown)(SDK) : exported;
      const problems = validateMod(p);
      if (problems.length) throw new Error(problems.join('; '));
      found.push(p as ModPlugin);
    } catch (e) {
      warn(`mod plugin ${f} skipped: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return found;
}

/** The built-ins with the dropped-in plugins on top: one for a built-in's mod replaces it. */
export function resolveMods(builtins: readonly ModPlugin[], dropped: readonly ModPlugin[], warn: Warn = stderrWarn): ModPlugin[] {
  const byId = new Map(builtins.map((p) => [p.id, p]));
  const builtin = new Set(byId.keys());
  for (const p of dropped) {
    if (byId.has(p.id)) warn(`the plugin for mod ${p.id} (${p.name}) overrides ${builtin.has(p.id) ? 'the built-in' : 'an earlier one'}`);
    byId.set(p.id, p);
  }
  return [...byId.values()];
}

/** Everything to activate at boot: the built-ins and, on a local install, the mods folder's. */
export async function loadMods(o: { env?: EnvSource; warn?: Warn } = {}): Promise<ModPlugin[]> {
  const env = o.env ?? process.env;
  if (isHosted(env)) return [...BUILTIN_MODS];
  return resolveMods(BUILTIN_MODS, await loadModDir(modsDir(env), o.warn), o.warn);
}
