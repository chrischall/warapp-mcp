import { describe, expect, it } from 'vitest';
import {
  boolOrNull,
  finiteNum,
  finiteOrNull,
  intOrNull,
  isCount,
  isInt,
  isIntArray,
  isIntOrNull,
  isNum,
  isRecord,
  isSafeInt,
  isStrOrNull,
} from '../src/scalars.js';

describe('the shared type guards (#732)', () => {
  it('isRecord takes a plain object only', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord('x')).toBe(false);
  });

  it('isInt takes any integer number, isSafeInt only a safe one; neither a string', () => {
    for (const f of [isInt, isSafeInt]) {
      expect(f(3)).toBe(true);
      expect(f(-0)).toBe(true);
      expect(f(1.5)).toBe(false);
      expect(f('3')).toBe(false);
      expect(f(Number.NaN)).toBe(false);
    }
    expect(isInt(2 ** 53)).toBe(true);
    expect(isSafeInt(2 ** 53)).toBe(false);
  });

  it('isNum takes a finite number only', () => {
    expect(isNum(1.5)).toBe(true);
    expect(isNum(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isNum(Number.NaN)).toBe(false);
    expect(isNum('1')).toBe(false);
  });

  it('isIntOrNull, isStrOrNull, isCount and isIntArray', () => {
    expect(isIntOrNull(null)).toBe(true);
    expect(isIntOrNull(2)).toBe(true);
    expect(isIntOrNull(undefined)).toBe(false);
    expect(isStrOrNull(null)).toBe(true);
    expect(isStrOrNull('')).toBe(true);
    expect(isStrOrNull(1)).toBe(false);
    expect(isCount(0)).toBe(true);
    expect(isCount(-1)).toBe(false);
    expect(isCount(0.5)).toBe(false);
    expect(isIntArray([])).toBe(true);
    expect(isIntArray([1, 2])).toBe(true);
    expect(isIntArray([1, 1.5])).toBe(false);
    expect(isIntArray('12')).toBe(false);
  });
});

describe('the shared narrow readers (#732)', () => {
  it('intOrNull keeps an integer, else null', () => {
    expect(intOrNull(4)).toBe(4);
    expect(intOrNull('4')).toBeNull();
    expect(intOrNull(4.5)).toBeNull();
  });

  it('finiteNum and finiteOrNull keep a finite number, reading no string', () => {
    expect(finiteNum(2.5)).toBe(2.5);
    expect(finiteNum('2.5')).toBeUndefined();
    expect(finiteNum(Number.NaN)).toBeUndefined();
    expect(finiteOrNull(2.5)).toBe(2.5);
    expect(finiteOrNull(Number.POSITIVE_INFINITY)).toBeNull();
    expect(finiteOrNull(undefined)).toBeNull();
  });

  it('boolOrNull reads a boolean or the exact true/True/false/False strings', () => {
    expect(boolOrNull(true)).toBe(true);
    expect(boolOrNull('true')).toBe(true);
    expect(boolOrNull('True')).toBe(true);
    expect(boolOrNull(false)).toBe(false);
    expect(boolOrNull('False')).toBe(false);
    expect(boolOrNull('false')).toBe(false);
    expect(boolOrNull('TRUE')).toBeNull();
    expect(boolOrNull(' true')).toBeNull();
    expect(boolOrNull(1)).toBeNull();
  });
});
