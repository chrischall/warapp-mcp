// The pure name matching behind warapp_get_map's `neighbours_of` misses: edit distance across territories and bonuses,
// an exact bonus name, and whether a territory input misses. A made-up map; nothing reaches war.app.
import { describe, expect, it } from 'vitest';
import {
  bonusNamed,
  levenshtein,
  MAX_NAME_SUGGESTIONS,
  suggestNames,
  territoryMissed,
} from '../src/tools/name-match.js';

const T = (id: number, name: string) => ({ id, name, connectedTo: [] as number[] });
const B = (id: number, name: string, territoryIds: number[]) => ({ id, name, value: 2, territoryIds, bonusIds: [] as number[] });

const MAP = {
  territories: [T(1, 'Sphynx Gate'), T(2, 'Sand Hollow'), T(3, 'Oasis'), T(4, 'Dune Ridge'), T(5, 'Dune Rise'), T(6, 'Salt Flats'), T(7, 'Sphynx Spire')],
  bonuses: [B(10, 'Sphynx Enclave', [1, 7]), B(11, 'The Dunes', [4, 5]), B(12, 'Desert', [2, 3, 6])],
};

describe('levenshtein', () => {
  it('counts insertions, deletions and substitutions', () => {
    expect(levenshtein('', '')).toBe(0);
    expect(levenshtein('abc', '')).toBe(3);
    expect(levenshtein('', 'ab')).toBe(2);
    expect(levenshtein('kitten', 'sitting')).toBe(3);
    expect(levenshtein('sphinx', 'sphynx')).toBe(1);
  });
});

describe('suggestNames', () => {
  it('a misspelt bonus comes first, with its kind and id', () => {
    const s = suggestNames(MAP, 'Sphinx Enclave');
    expect(s[0]).toEqual({ kind: 'bonus', id: 10, name: 'Sphynx Enclave' });
  });

  it('is case-insensitive and ranks territories and bonuses together, closest first', () => {
    const s = suggestNames(MAP, 'DUNE RIDGE');
    expect(s[0]).toEqual({ kind: 'territory', id: 4, name: 'Dune Ridge' });
    expect(s[1]).toEqual({ kind: 'territory', id: 5, name: 'Dune Rise' });
  });

  it(`gives at most ${MAX_NAME_SUGGESTIONS}, and none for a name nothing is close to`, () => {
    const big = { territories: Array.from({ length: 20 }, (_, i) => T(i + 1, `Fort ${String.fromCharCode(65 + i)}`)), bonuses: [] };
    expect(suggestNames(big, 'Fort')).toHaveLength(MAX_NAME_SUGGESTIONS);
    expect(suggestNames(MAP, 'Qwxzvbnmkj plort')).toEqual([]);
    expect(suggestNames(MAP, '   ')).toEqual([]);
  });

  it('a smaller max keeps the closest', () => {
    expect(suggestNames(MAP, 'Dune Ridg', 1)).toEqual([{ kind: 'territory', id: 4, name: 'Dune Ridge' }]);
  });
});

describe('bonusNamed', () => {
  it('finds a bonus by its exact name, any case, trimmed', () => {
    expect(bonusNamed(MAP, '  sphynx enclave ')?.id).toBe(10);
    expect(bonusNamed(MAP, 'Sphynx')).toBeUndefined();
  });

  it('ignores a leading "the" on either side (map names often start with one)', () => {
    expect(bonusNamed(MAP, 'The Sphynx Enclave')?.id).toBe(10);
    expect(bonusNamed({ bonuses: [{ ...MAP.bonuses.find((b) => b.id === 10)!, name: 'The Sphynx Enclave' }] }, 'sphynx enclave')?.id).toBe(10);
    expect(bonusNamed(MAP, 'The')).toBeUndefined();
  });
});

describe('territoryMissed', () => {
  it('false for an id, an exact name or a part of one; true otherwise', () => {
    expect(territoryMissed(MAP, 3)).toBe(false);
    expect(territoryMissed(MAP, '3')).toBe(false);
    expect(territoryMissed(MAP, 'oasis')).toBe(false);
    expect(territoryMissed(MAP, 'Dune')).toBe(false); // ambiguous, not a miss
    expect(territoryMissed(MAP, 'Sphinx Enclave')).toBe(true);
    expect(territoryMissed(MAP, 99)).toBe(true);
  });
});
