// #732: each scalar helper is defined once, in src/scalars.ts. A local copy elsewhere in src/ (the audit of
// 2026-12-01 found `isRec` 28 times, `isInt` 28, `isNum` 7, plus `num` / `int` / `bool` copies) fails here:
// import the shared one, or, for a genuinely different meaning, add it to src/scalars.ts under its own name.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..', 'src');
const HOME = join(SRC, 'scalars.ts');

/** The shared helpers, and the names their old local copies went by. */
const NAMES = [
  'isRec',
  'isRecord',
  'isInt',
  'isSafeInt',
  'isNum',
  'isIntOrNull',
  'isStrOrNull',
  'isCount',
  'isIntArray',
  'isIntList',
  'intOrNull',
  'finiteNum',
  'finiteOrNull',
  'boolOrNull',
  'num',
  'int',
  'bool',
  'yes',
  'optInt',
  'optStr',
  'isStr',
];

// A function definition: `function name(`, or `const|let|var name = (…) =>` / `= x =>` / `= function`.
const DEF = new RegExp(
  `(?:\\bfunction\\s+(${NAMES.join('|')})\\s*[<(])|(?:\\b(?:const|let|var)\\s+(${NAMES.join('|')})\\s*=\\s*(?:async\\s+)?(?:function\\b|\\([^()]*\\)\\s*(?::[^=;]+)?=>|[A-Za-z_$][\\w$]*\\s*=>))`,
  'g',
);

function* files(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.name.endsWith('.ts')) yield p;
  }
}

/** Every definition of a listed name in `text`, as `name` per match. */
const definitions = (text: string): string[] => [...text.matchAll(DEF)].map((m) => (m[1] ?? m[2])!);

describe('one definition of each scalar helper (#732)', () => {
  it('finds a local copy in each of the shapes it is written in', () => {
    expect(definitions('const isRec = (v: unknown): v is Rec => typeof v === "object";')).toEqual(['isRec']);
    expect(definitions('function isRecord(v: unknown) {')).toEqual(['isRecord']);
    expect(definitions('  const num = (x: unknown) => x;')).toEqual(['num']);
    expect(definitions('const int = s => Number(s);')).toEqual(['int']);
    expect(definitions('const bool = (k: keyof typeof GS): boolean => f[GS[k]] === true;')).toEqual(['bool']);
    // Not a helper: a value, or a longer name.
    expect(definitions('const yes = calls.has(value);')).toEqual([]);
    expect(definitions('const num = (a > 0 ? 1 : 0) + 2;')).toEqual([]);
    expect(definitions('const intField = (k: string) => 1; const numbers = (v) => v;')).toEqual([]);
  });

  it('defines none of them outside src/scalars.ts', () => {
    const found: string[] = [];
    for (const f of files(SRC)) {
      if (f === HOME) continue;
      for (const name of definitions(readFileSync(f, 'utf8'))) found.push(`${relative(SRC, f)}: ${name}`);
    }
    expect(found).toEqual([]);
  });

  it('defines each shared one in src/scalars.ts', () => {
    const home = definitions(readFileSync(HOME, 'utf8'));
    // isRecord is mcp-utils' (json narrowing), re-exported from src/scalars.ts rather than defined there.
    expect(readFileSync(HOME, 'utf8')).toContain("export { isRecord } from '@chrischall/mcp-utils';");
    for (const name of ['isInt', 'isSafeInt', 'isNum', 'isIntOrNull', 'isStrOrNull', 'isCount', 'isIntArray', 'intOrNull', 'finiteNum', 'finiteOrNull', 'boolOrNull']) {
      expect(home.filter((n) => n === name)).toEqual([name]);
    }
  });
});
