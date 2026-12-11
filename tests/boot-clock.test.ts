// #983: the boot clock as the client's Clock dialog works it out (pure). Synthetic figures.
import { describe, expect, it } from 'vitest';
import { bootClockOf } from '../src/boot-clock.js';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 6, 0, 0);

describe('bootClockOf (#983)', () => {
  const clock = { committed: false, bankMs: 8 * HOUR, turnStartedAt: new Date(START), turnTimesSec: [1200, 2400] };

  it('the turn clock runs down first, then the bank: boot = turn start + boot time + bank', () => {
    const c = bootClockOf(clock, { directBootMinutes: 2880, autoBootMinutes: 4320 }, START + 10 * HOUR)!;
    expect(c).toEqual({
      turnStartedAt: new Date(START).toISOString(),
      elapsedMinutes: 600,
      bankMinutes: 480,
      turnClockMinutes: 2880 - 600,
      bankLeftMinutes: 480,
      directBootInMinutes: 2880 + 480 - 600,
      autoBootInMinutes: 4320 + 480 - 600,
      directBootAt: new Date(START + 56 * HOUR).toISOString(),
      autoBootAt: new Date(START + 80 * HOUR).toISOString(),
      averageTurnMinutes: 30,
    });
  });

  it('past the boot time it eats the bank, and a spent bank is 0, never negative', () => {
    const eating = bootClockOf(clock, { directBootMinutes: 2880 }, START + 50 * HOUR)!;
    expect(eating).toMatchObject({ turnClockMinutes: 0, bankLeftMinutes: 360, directBootInMinutes: 360 });
    expect(eating).not.toHaveProperty('autoBootInMinutes');
    const over = bootClockOf(clock, { directBootMinutes: 2880 }, START + 60 * HOUR)!;
    expect(over).toMatchObject({ turnClockMinutes: 0, bankLeftMinutes: 0, directBootInMinutes: 0 });
  });

  it('no bank (no banking boot times) is the plain boot; a boot set to "never" or 0 is left out', () => {
    const plain = bootClockOf({ ...clock, bankMs: 0, turnTimesSec: null }, { directBootMinutes: 60, autoBootMinutes: 0 }, START + 0.5 * HOUR)!;
    expect(plain).toMatchObject({ bankMinutes: 0, turnClockMinutes: 30, bankLeftMinutes: 0, directBootInMinutes: 30 });
    expect(plain).not.toHaveProperty('autoBootInMinutes');
    expect(plain).not.toHaveProperty('averageTurnMinutes');
    expect(bootClockOf(clock, { directBootMinutes: 10 * 365 * 24 * 60 }, START)).not.toHaveProperty('directBootInMinutes');
  });

  it('is undefined without a turn start or a bank that read', () => {
    expect(bootClockOf({ ...clock, turnStartedAt: null }, { directBootMinutes: 60 }, START)).toBeUndefined();
    expect(bootClockOf({ ...clock, bankMs: null }, { directBootMinutes: 60 }, START)).toBeUndefined();
  });
});
