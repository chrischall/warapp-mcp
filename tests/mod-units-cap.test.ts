// #860: a mod can leave hundreds of custom units on a board (a meteor storm that spawns an alien on each hit), so
// warapp_recent_events lists at most MAX_CUSTOM_UNITS of them and counts the rest. Synthetic ids only.
import { describe, expect, it } from 'vitest';
import type { LiveTerritory } from '../src/live.js';
import { customUnitsOn, MAX_CUSTOM_UNITS } from '../src/tools/mod-state.js';

function boardWith(n: number): LiveTerritory[] {
  return Array.from({ length: n }, (_, i) => ({
    territoryId: i + 1,
    fogLevel: 1,
    fogged: false,
    owner: 0,
    armies: 0,
    specialUnits: [{ kind: 'custom' as const, id: `${i}`.padStart(32, '0'), owner: 0, name: 'Alien', mod: 677 }],
  }));
}

describe('customUnitsOn caps the list (#860)', () => {
  it('lists every unit up to the cap, with nothing omitted', () => {
    const out = customUnitsOn(boardWith(3), []);
    expect(out.units).toHaveLength(3);
    expect(out.omitted).toBe(0);
  });

  it('keeps the first MAX_CUSTOM_UNITS and counts the rest', () => {
    const out = customUnitsOn(boardWith(MAX_CUSTOM_UNITS + 7), []);
    expect(out.units).toHaveLength(MAX_CUSTOM_UNITS);
    expect(out.units[0]).toEqual({ name: '⟦Alien⟧', owner: 'neutral', territoryId: 1, mod: 677 });
    expect(out.omitted).toBe(7);
  });
});
