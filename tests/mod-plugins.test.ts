// The mod plugin host: the built-ins and their generated index, the validator, the dropped-in folder, the registry.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILTIN_MODS } from '../src/mod-host/builtins.generated.js';
import { loadModDir, loadMods, modsDir, resolveMods, validateMod } from '../src/mod-host/loader.js';
import { activateMods, allianceModOf, modPlugin, mods } from '../src/mod-host/registry.js';
import { MOD_PLUGIN_API_VERSION, type ModPlugin } from '../src/mod-sdk.js';

const root = new URL('..', import.meta.url);
const plugin = (over: Partial<ModPlugin> = {}): ModPlugin => ({ apiVersion: 1, id: 9001, name: 'Test Mod', turnRules: true, short: 's', note: 'n', ...over });

let dir: string;
const warned: string[] = [];
const warn = (m: string) => void warned.push(m);
const before = mods();
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'warapp-mods-'));
  warned.length = 0;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  activateMods(before);
});

describe('built-in mod plugins', () => {
  it('are the files of src/mods, and the committed index is current', () => {
    execFileSync(process.execPath, ['scripts/gen-mods.mjs', '--check'], { cwd: root });
    expect(BUILTIN_MODS).toHaveLength(readdirSync(new URL('src/mods/', root)).length);
    expect(BUILTIN_MODS.map((m) => m.id).sort((a, b) => a - b)).toEqual([191, 336, 566, 594, 631, 639, 677, 683, 999, 1001, 1025, 1061, 1071, 1097]);
  });

  it('are valid, with one plugin per mod id', () => {
    for (const m of BUILTIN_MODS) expect(validateMod(m), m.name).toEqual([]);
    expect(new Set(BUILTIN_MODS.map((m) => m.id)).size).toBe(BUILTIN_MODS.length);
  });

  it('import only the SDK, so a dropped-in plugin can do whatever a built-in does', () => {
    for (const f of readdirSync(new URL('src/mods/', root))) {
      const src = readFileSync(new URL(`src/mods/${f}`, root), 'utf8');
      const from = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
      expect(from, f).toEqual(from.map(() => '../mod-sdk.js'));
    }
  });

  it('no code outside src/mods names a mod id', () => {
    const files = (d: URL): URL[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(new URL(`${e.name}/`, d)) : e.name.endsWith('.ts') ? [new URL(e.name, d)] : []));
    for (const f of files(new URL('src/', root))) {
      if (f.pathname.includes('/src/mods/')) continue;
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(code, f.pathname).not.toMatch(/(?:===|!==|includes\(|MOD_ID\s*=)\s*(191|336|566|594|631|639|677|683|999|1001|1025|1061|1071|1097)\b/);
    }
  });
});

describe('validateMod', () => {
  it('names each problem', () => {
    expect(validateMod(plugin())).toEqual([]);
    expect(validateMod(null)[0]).toMatch(/not an object/);
    expect(validateMod(plugin({ apiVersion: 99 }))[0]).toMatch(/API version 99; this server speaks 1/);
    expect(validateMod(plugin({ id: 1.5 }))[0]).toMatch(/`id`/);
    expect(validateMod({ ...plugin(), note: '' })[0]).toMatch(/`note`/);
    expect(validateMod({ ...plugin(), turnRules: 'yes' })[0]).toMatch(/`turnRules`/);
    expect(validateMod({ ...plugin(), alliances: { read: () => undefined } }).join()).toMatch(/alliances\.propose/);
    expect(validateMod({ ...plugin(), check: 1 }).join()).toMatch(/`check`/);
    expect(validateMod({ ...plugin(), advise: 1, keepsOf: 1, splash: 1, wards: 1, homeUnits: 'x' })).toHaveLength(5);
    expect(validateMod({ ...plugin(), actions: {} }).join()).toMatch(/`actions` must be a list/);
    const bad = validateMod({ ...plugin(), actions: [{ name: '', description: 'd', target: 'here', build: 1, parse: () => undefined, card: 4 }, 7] }).join();
    for (const part of [/actions\[0\]\.name/, /actions\[0\]\.target/, /actions\[0\]\.build/, /actions\[0\]\.card/, /actions\[1\]` must be an object/]) expect(bad).toMatch(part);
    expect(validateMod({ ...plugin(), gifts: { send: () => new Map() } }).join()).toMatch(/gifts\.received/);
  });
});

describe('the mods folder', () => {
  it('is WARAPP_MODS_DIR, else <data dir>/mods; an unset .mcpb placeholder is not a path', () => {
    expect(modsDir({ WARAPP_MODS_DIR: '/x' })).toBe('/x');
    expect(modsDir({ MCP_DATA_DIR: '/d' })).toBe(join('/d', 'mods'));
    expect(modsDir({ MCP_DATA_DIR: '/d', WARAPP_MODS_DIR: '${user_config.mods_dir}' })).toBe(join('/d', 'mods'));
  });

  it('loads an object or a function of the SDK, and skips a bad file with a warning', async () => {
    writeFileSync(join(dir, 'a.mjs'), `export default { apiVersion: 1, id: 1, name: 'A', turnRules: false, short: 's', note: 'n' };`);
    writeFileSync(join(dir, 'b.mjs'), `export default (sdk) => ({ apiVersion: sdk.MOD_PLUGIN_API_VERSION, id: 2, name: 'B', turnRules: true, short: 's', note: 'n' });`);
    writeFileSync(join(dir, 'c.mjs'), `throw new Error('boom');`);
    writeFileSync(join(dir, 'd.mjs'), `export const x = 1;`);
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
    expect((await loadModDir(dir, warn)).map((p) => p.id)).toEqual([1, 2]);
    expect(warned).toEqual([expect.stringMatching(/c\.mjs skipped: boom/), expect.stringMatching(/d\.mjs skipped: it has no default export/)]);
    expect(await loadModDir(join(dir, 'none'), warn)).toEqual([]);
  });

  it('the documented example loads', async () => {
    const found = await loadModDir(new URL('docs/mods/', root).pathname, warn);
    expect(warned).toEqual([]);
    expect(found).toHaveLength(1);
  });

  it('is never read on a hosted server', async () => {
    mkdirSync(join(dir, 'mods'));
    writeFileSync(join(dir, 'mods', 'a.mjs'), `export default { apiVersion: 1, id: 1, name: 'A', turnRules: false, short: 's', note: 'n' };`);
    expect((await loadMods({ env: { MCP_DATA_DIR: dir }, warn })).some((m) => m.id === 1)).toBe(true);
    expect(await loadMods({ env: { MCP_DATA_DIR: dir, FLY_MACHINE_ID: 'm' }, warn })).toEqual(BUILTIN_MODS);
  });
});

describe('resolveMods and the registry', () => {
  it('a dropped-in plugin replaces the built-in of the same mod, and says so', () => {
    const mine = plugin({ id: 336, name: 'Mine' });
    const out = resolveMods(BUILTIN_MODS, [mine], warn);
    expect(out.filter((m) => m.id === 336)).toEqual([mine]);
    expect(out).toHaveLength(BUILTIN_MODS.length);
    expect(warned[0]).toMatch(/mod 336 .*overrides the built-in/);
  });

  it('looks a mod up by id, and finds the one that keeps alliances among a game\'s mods', () => {
    expect(MOD_PLUGIN_API_VERSION).toBe(1);
    expect(modPlugin(336)?.name).toBe('Local Deployment Helper');
    expect(modPlugin(5)).toBeUndefined();
    expect(allianceModOf([336, 191])?.name).toBe('Diplomacy 2');
    expect(allianceModOf([336])).toBeUndefined();
    expect(allianceModOf(undefined)).toBeUndefined();
    activateMods([plugin()]);
    expect(modPlugin(336)).toBeUndefined();
    expect(modPlugin(9001)?.name).toBe('Test Mod');
  });
});
