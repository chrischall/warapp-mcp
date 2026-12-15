import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { normalizeSettings } from '../src/normalize.js';
import { modPlugin } from '../src/mod-host/registry.js';
import { modsWarning } from '../src/tools/turn.js';

const DIPLOMACY_2 = 191;
const LOCAL_DEPLOYMENT_HELPER = 336;
const METEOR_STRIKE_2 = 677;

const fixture = JSON.parse(readFileSync(new URL('./fixtures/gamefeed-settings-45736172.json', import.meta.url), 'utf8')) as {
  settings: unknown;
};

describe('known mods (#mega part 4)', () => {
  it('game 45736172 runs the Local Deployment Helper and Diplomacy 2', () => {
    const s = normalizeSettings(fixture.settings);
    expect(s.modIds).toEqual([191, LOCAL_DEPLOYMENT_HELPER]);
    expect(s.localDeployments).toBe(true);
    expect(s.minimumArmyBonus).toBe(15);
    expect(s.bonusArmyPer).toBe(1);
  });

  it('no mods, no warning', () => {
    expect(modsWarning(undefined)).toEqual([]);
    expect(modsWarning({ cards: [], raw: {}, mods: 0, modIds: [] })).toEqual([]);
  });

  it('mods whose ids did not read keep the general warning', () => {
    const [w] = modsWarning({ cards: [], raw: {}, mods: 2 });
    expect(w).toMatch(/runs 2 mods: a mod can change the rules/);
  });

  it('only the Local Deployment Helper: its note, no "rules may not hold"', () => {
    const w = modsWarning({ cards: [], raw: {}, mods: 1, modIds: [LOCAL_DEPLOYMENT_HELPER] });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/Local Deployment Helper \(mod 336\)/);
    expect(w[0]).toMatch(/no rule during a turn/);
    expect(w[0]).not.toMatch(/may not hold/);
    expect(modPlugin(LOCAL_DEPLOYMENT_HELPER)?.turnRules).toBe(false);
  });

  it('an unknown mod beside it: the helper note plus the warning naming the unknown id', () => {
    const w = modsWarning({ cards: [], raw: {}, mods: 2, modIds: [5, LOCAL_DEPLOYMENT_HELPER] });
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/mod 5/);
    expect(w[0]).toMatch(/may not hold/);
    expect(w[0]).not.toMatch(/336/);
    expect(w[1]).toMatch(/mod 336/);
  });

  it('Diplomacy 2 changes a turn rule the plan applies: its note, no "rules may not hold"', () => {
    const w = modsWarning({ cards: [], raw: {}, mods: 1, modIds: [DIPLOMACY_2] });
    expect(w).toEqual([modPlugin(DIPLOMACY_2)!.note]);
    expect(w[0]).toMatch(/skips every attack between allies/);
    expect(w[0]).not.toMatch(/may not hold/);
  });

  it('#860: Meteor Strike 2 (677) is known, changes turn rules, and its note says what happens at turn end', () => {
    const m = modPlugin(METEOR_STRIKE_2)!;
    expect(m.name).toBe('Meteor Strike 2');
    expect(m.turnRules).toBe(true);
    expect(m.note).toMatch(/end of each turn/);
    expect(m.note).toMatch(/neutral/);
    expect(m.note).toMatch(/alien/i);
    expect(m.note).toMatch(/settings/);
    expect(m.note).toMatch(/unverified/i);
  });

  it('#860: the Meteor Strike 2 note has the mod source\'s damage order and merge rule', () => {
    const m = modPlugin(METEOR_STRIKE_2)!;
    // Damage goes to the armies first; an alien dies only when what is LEFT after them reaches its health.
    expect(m.note).toMatch(/left after the armies is at least its health/);
    // An alien merges only with one that arrived or spawned there this turn; one not yet moved does not.
    expect(m.note).toMatch(/arrived or spawned on that territory this turn/);
    expect(m.note).toMatch(/has not moved yet does not merge/);
    expect(m.note).not.toMatch(/a meteor that deals at least its health/);
  });

  it('#860: a known mod that changes turn rules keeps the general warning and adds its note', () => {
    const w = modsWarning({ cards: [], raw: {}, mods: 2, modIds: [LOCAL_DEPLOYMENT_HELPER, METEOR_STRIKE_2] });
    expect(w).toHaveLength(3);
    expect(w[0]).toMatch(/runs mod 677: a mod can change the rules/);
    expect(w[1]).toBe(modPlugin(LOCAL_DEPLOYMENT_HELPER)!.note);
    expect(w[2]).toBe(modPlugin(METEOR_STRIKE_2)!.note);
  });
});

it('a game of many known mods gets one short line for them, not every note', () => {
  const ids = [191, 566, 594, 1061];
  const w = modsWarning({ cards: [], raw: {}, mods: 4, modIds: ids });
  expect(w).toHaveLength(2);
  expect(w[0]).toMatch(/566, 594, 1061: a mod can change the rules/);
  for (const id of ids) expect(w[1]).toContain(`(mod ${id}): ${modPlugin(id)!.short}`);
});
