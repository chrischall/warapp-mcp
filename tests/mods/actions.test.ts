// What a player can do with the mods, as their published sources read it: the orders each plugin builds, read back by the
// same plugin, and the warnings its `check` gives. Synthetic settings; UNVERIFIED live.
import { describe, expect, it } from 'vitest';
import { BUILTIN_MODS } from '../../src/mod-host/builtins.generated.js';
import type { ModActionInput, ModAdviceFacts, ModAdviceSite, ModTable, ModValue } from '../../src/mod-sdk.js';
import beacon from '../../src/mods/beacon.js';
import behemoth, { behemothPower } from '../../src/mods/behemoth.js';
import disasters from '../../src/mods/card-pack-disasters.js';
import utility from '../../src/mods/card-pack-utility.js';
import tax from '../../src/mods/commerce-carryover-tax.js';
import worker from '../../src/mods/construction-worker.js';
import dragons from '../../src/mods/dragons.js';
import fort from '../../src/mods/fort-card.js';
import gifts from '../../src/mods/gift-gold-ultra-3.js';

const table = (o: Record<string, ModValue>): ModTable => new Map(Object.entries(o));
const list = (...rows: ModTable[]): ModTable => new Map(rows.map((r, i) => [i + 1, r]));
const at = { id: 42, name: 'Rohan' };
const me = { id: 123456, name: 'Ann' };
const action = (p: { actions?: (typeof fort)['actions'] }, name: string) => p.actions!.find((a) => a.name === name)!;
const build = (p: Parameters<typeof action>[0], name: string, over: Partial<ModActionInput> = {}) =>
  action(p, name).build({ settings: new Map(), target: at, me, ...over });

describe('purchases', () => {
  it('a Worker costs the host\'s price and runs after everything', () => {
    const settings = table({ CostToBuyWorker: 40, MaxWorkers: 2 });
    expect(build(worker, 'buy-worker', { settings })).toEqual({ message: 'Buy a Worker on Rohan', payload: 'BuyWorker_42', gold: 40, unit: { name: 'Worker', max: 2 } });
    expect(build(worker, 'buy-worker')).toMatch(/price could not be read/);
  });

  const DRAGONS = table({
    Dragons: list(
      table({ ID: 1, Name: 'Green Dragon', Cost: 100, CanBeBought: true, MaxNumOfDragon: 1, IncludeABeforeName: true, AttackPower: 120, DefensePower: 80, UseHealth: true, Health: 100, DragonBreathAttack: true, DragonBreathAttackDamage: 5 }),
      table({ ID: 2, Name: 'Secret Dragon', Cost: 5, CanBeBought: false }),
      table({ ID: 3, Name: 'Blue Dragon', Cost: 50, CanBeBought: true, AttackPower: 1, AttackPowerPercentage: 50, DefensePower: 1 }),
    ),
  });

  it('a dragon is one of the types for sale, bought in the deploy phase', () => {
    expect(action(dragons, 'buy-dragon').options!(DRAGONS)).toEqual([
      { id: '1', name: 'Green Dragon', detail: '100 gold; attack 120, defence 80, health 100, breath 5; at most 1' },
      { id: '3', name: 'Blue Dragon', detail: '50 gold; attack 1 and 50%, defence 1; at most 1' },
    ]);
    expect(build(dragons, 'buy-dragon', { settings: DRAGONS, option: '1' })).toEqual({
      message: "Purchase a 'Green Dragon' on Rohan", payload: 'Dragons_1_42', gold: 100, phase: 25, unit: { name: 'Green Dragon', max: 1 },
      effect: { unit: { attack: 120, defence: 80, toughness: 100, wears: true } },
    });
    expect(build(dragons, 'buy-dragon', { settings: DRAGONS, option: '2' })).toMatch(/price could not be read/);
    expect(action(dragons, 'buy-dragon').options!(new Map())).toEqual([]);
  });

  it.each([[100, 10], [500, 250], [1000, 1000], [1500, 1750], [2000, 2500], [3000, 5000], [0, 0]])('%i gold makes a Behemoth of power %i', (gold, power) => {
    expect(behemothPower(gold, new Map())).toBe(power);
  });

  it('a Behemoth takes the gold named, and is refused when that gives no power', () => {
    expect(build(behemoth, 'buy-behemoth', { gold: 1500 })).toEqual({
      message: 'Buy Behemoth for 1500 gold, spawn to Rohan', payload: 'Behemoth|Purchase|42|1500', gold: 1500, unit: { name: 'Behemoth', max: 5 },
    });
    expect(build(behemoth, 'buy-behemoth', { gold: 10 })).toMatch(/no power/);
    expect(build(behemoth, 'buy-behemoth', { gold: 1500, settings: table({ BehemothMaxSimultaneousPerPlayer: -1 }) })).toMatchObject({ unit: { name: 'Behemoth' } });
  });
});

describe('cards', () => {
  it.each([
    ['play-fort', { message: 'Create a fort on Rohan', payload: 'BuildFortCard_42', phase: 100 }],
    ['play-beacon', { message: 'Create a Beacon on Rohan', payload: 'Beacon|42', phase: 25 }],
    ['play-shield', { message: 'Ann creates a Shield on Rohan', payload: 'Shield|42', phase: 12, effect: { ward: 'no-damage' } }],
    ['play-phantom', { message: 'Ann creates a Phantom on Rohan', payload: 'Phantom|42', phase: 12 }],
    ['play-monolith', { message: 'Ann creates a Monolith on Rohan', payload: 'Monolith|42', phase: 47, effect: { ward: 'no-capture' } }],
    ['play-neutralize', { message: 'Ann neutralized Rohan', payload: 'Neutralize|42', phase: 47 }],
    ['play-deneutralize', { message: 'Ann deneutralized Rohan, assigned to Ann', payload: 'Deneutralize|42|123456', phase: 47 }],
    ['play-quicksand', { message: 'Ann transforms Rohan into quicksand', payload: 'Quicksand|42', phase: 47 }],
    ['play-tornado', { message: 'Ann invokes a Tornado on Rohan', payload: 'Tornado|42', phase: 47 }],
    ['play-earthquake', { message: 'Ann invokes an Earthquake on bonus Rohan', payload: 'Earthquake|42', phase: 100 }],
    ['play-wildfire', { message: 'Ann ignites wildfire on Rohan', payload: 'Wildfire|42', phase: 50 }],
  ])('%s', (name, want) => {
    const plugin = BUILTIN_MODS.find((m) => m.actions?.some((a) => a.name === name))!;
    expect(build(plugin, name)).toEqual(want);
    expect(action(plugin, name).card).toEqual(expect.any(String));
  });

  it('a pack offers only what the host enabled', () => {
    const open = (p: typeof utility, s: Record<string, ModValue>) => p.actions!.filter((a) => a.enabled!(table(s))).map((a) => a.name);
    expect(open(utility, {})).toEqual([]);
    expect(open(utility, { ShieldEnabled: true, MonolithEnabled: true, PhantomEnabled: false })).toEqual(['play-shield', 'play-monolith']);
    expect(open(utility, { DeneutralizeEnabled: true, DeneutralizeCanAssignToSelf: false })).toEqual([]);
    expect(open(disasters, { ForestFireEnabled: true })).toEqual(['play-wildfire']);
  });
});

describe('every action', () => {
  it('reads its own payload back, and no other action does', () => {
    const settings = table({
      CostToBuyWorker: 1,
      Dragons: list(table({ ID: 3, Name: 'D', Cost: 5, CanBeBought: true })),
    });
    const all = BUILTIN_MODS.flatMap((m) => (m.actions ?? []).map((a) => ({ id: `${m.id} ${a.name}`, a })));
    expect(new Set(all.map((x) => x.id)).size).toBe(all.length);
    for (const { id, a } of all) {
      const option = a.options ? '3' : undefined;
      const gold = a.takesGold ? 900 : undefined;
      const order = a.build({ settings, target: at, me, ...(option ? { option } : {}), ...(gold ? { gold } : {}) });
      if (typeof order === 'string') throw new Error(`${id}: ${order}`);
      expect(a.parse(order.payload), id).toEqual({ target: 42, ...(option ? { option } : {}), ...(gold ? { gold } : {}) });
      expect(all.filter((x) => x.a.parse(order.payload)).map((x) => x.id), id).toEqual([id]);
      if (a.card !== undefined) expect(order.phase, id).toEqual(expect.any(Number));
      for (const junk of [`${order.payload}x`, `x${order.payload}`, '', '[LDH_V3]']) expect(a.parse(junk), `${id}: ${junk}`).toBeUndefined();
    }
  });
});

describe('checks', () => {
  const attack = (over: object) => ({ settings: new Map(), attacks: [{ to: 7, units: [], structures: {}, ...over }] });

  it('a fort, a Shield and a Monolith are named by territory', () => {
    expect(fort.check!(attack({ structures: { Fort: 2 } })).join()).toMatch(/Territory 7 has 2 forts/);
    expect(fort.check!(attack({}))).toEqual([]);
    expect(utility.check!(attack({ units: ['Shield', 'Monolith', 'Worker'] }))).toEqual([expect.stringMatching(/7 is under a Shield/), expect.stringMatching(/7 has a Monolith/)]);
  });

  it('the tax is on what is left above the free part of the income', () => {
    const of = (goldLeft: number | undefined, s: Record<string, ModValue> = { TaxRate: 0.25, TaxStartAmount: 0 }) =>
      tax.check!({ settings: table(s), attacks: [], income: 100, ...(goldLeft !== undefined ? { goldLeft } : {}) });
    expect(of(40).join()).toMatch(/leave 40 gold unspent, and about 10 of it/);
    expect(of(40, { TaxRate: 0.25, TaxStartAmount: 0.5 })).toEqual([]);
    expect(of(60, { TaxRate: 0.5, TaxStartAmount: 0.5 }).join()).toMatch(/about 5 of it/);
    expect(of(0)).toEqual([]);
    expect(of(undefined)).toEqual([]);
  });
});

describe('advice', () => {
  const site = (over: Partial<ModAdviceSite>): ModAdviceSite => ({ id: 1, armies: 2, commander: false, interior: false, warded: false, income: 0, ...over });
  const facts = (over: Partial<ModAdviceFacts> = {}): ModAdviceFacts => ({
    settings: new Map(), armiesFor: (g) => g, turnsToSave: (p) => (p <= (over.gold ?? 0) ? 0 : p <= 500 ? 3 : undefined), sites: [], cards: () => 0, units: () => 0, ...over,
  });
  const falls = { needs: 3, deploy: 5 };

  it('a Worker goes where no enemy is, with its payback, or the turns to save for it', () => {
    const settings = table({ CostToBuyWorker: 40, MaxWorkers: 1, NumCities: 5 });
    const sites = [site({ id: 1, enemy: 4 }), site({ id: 2 }), site({ id: 3, interior: true })];
    // 5 + 10 + 15 + 20 gold is the first sum past 40.
    expect(worker.advise!(facts({ settings, sites, gold: 40 }))).toEqual([{ action: 'buy-worker', target: 3, why: expect.stringMatching(/taken as 1 gold each.*about 4 turns/) }]);
    expect(worker.advise!(facts({ settings, sites, gold: 10 }))[0]).toMatchObject({ saveTurns: 3 });
    expect(worker.advise!(facts({ settings, sites, gold: 40, units: () => 1 }))).toEqual([]);
    expect(worker.advise!(facts({ settings, sites: sites.slice(0, 1), gold: 40 }))).toEqual([]);
  });

  it('a dragon is the dearest affordable one that beats twice the armies, on the territory most at risk', () => {
    const dragon = (ID: number, Name: string, Cost: number, AttackPower: number, more: Record<string, ModValue> = {}) =>
      table({ ID, Name, Cost, CanBeBought: true, MaxNumOfDragon: 1, AttackPower, DefensePower: AttackPower, UseHealth: true, Health: AttackPower, ...more });
    const settings = table({ Dragons: list(dragon(1, 'Green', 100, 120), dragon(2, 'Red', 500, 600), dragon(3, 'Blue', 50, 900, { AttackPowerPercentage: 50 }), dragon(4, 'Weak', 60, 10)) });
    const sites = [site({ id: 1, enemy: 9 }), site({ id: 2, enemy: 2, falls })];
    expect(dragons.advise!(facts({ settings, sites, gold: 600 }))).toEqual([expect.objectContaining({ action: 'buy-dragon', target: 2, option: '2' })]);
    expect(dragons.advise!(facts({ settings, sites, gold: 600 }))[0]).not.toHaveProperty('saveTurns');
    expect(dragons.advise!(facts({ settings, sites, gold: 5 }))).toEqual([expect.objectContaining({ option: '1', saveTurns: 3 })]);
    expect(dragons.advise!(facts({ settings, sites, gold: 600, units: () => 1 }))).toEqual([]);
  });

  it('a Behemoth only when it is worth the armies its gold buys', () => {
    const sites = [site({ id: 4, armies: 5, enemy: 1 }), site({ id: 5, armies: 9, enemy: 1, falls })];
    expect(behemoth.advise!(facts({ sites, gold: 500 }))).toEqual([]);
    expect(behemoth.advise!(facts({ sites, gold: 1500 }))).toEqual([expect.objectContaining({ target: 4, gold: 1500 })]);
  });

  it('a fort per card goes to the commander first, then the largest stack, never where one stands or where the land falls first', () => {
    const sites = [site({ id: 1, enemy: 9 }), site({ id: 2, enemy: 2, falls }), site({ id: 3, enemy: 1, commander: true }), site({ id: 4, enemy: 50, warded: true }), site({ id: 5 })];
    expect(fort.advise!(facts({ sites, cards: () => 2 })).map((a) => a.target)).toEqual([3, 1]);
    expect(fort.advise!(facts({ sites }))).toEqual([]);
  });

  it('a Shield, then a Monolith, where a bonus or the commander would fall', () => {
    const settings = table({ ShieldEnabled: true, MonolithEnabled: true });
    const sites = [site({ id: 1, falls, income: 3 }), site({ id: 2, falls, commander: true }), site({ id: 3, falls }), site({ id: 4, enemy: 9, income: 9 })];
    expect(utility.advise!(facts({ settings, sites, cards: () => 1 })).map((a) => [a.action, a.target])).toEqual([['play-shield', 2], ['play-monolith', 1]]);
    expect(utility.advise!(facts({ sites, cards: () => 1 }))).toEqual([]);
  });

  it('a Beacon goes where most of the fog is', () => {
    expect(beacon.advise!(facts({ cards: () => 1, lookout: 8 }))).toEqual([expect.objectContaining({ action: 'play-beacon', target: 8 })]);
    expect(beacon.advise!(facts({ lookout: 8 }))).toEqual([]);
    expect(beacon.advise!(facts({ cards: () => 1 }))).toEqual([]);
  });

  it('the tax leaves the free part of the income, and a dragon breathes what its type says', () => {
    expect(tax.keepsOf!(table({ TaxRate: 0.25 }), 40, 100)).toBe(30);
    expect(tax.keepsOf!(table({ TaxRate: 0.25, TaxStartAmount: 1 }), 40, 100)).toBe(40);
    const settings = table({ Dragons: list(table({ Name: 'Green', DragonBreathAttack: true, DragonBreathAttackDamage: 5 }), table({ Name: 'Red', DragonBreathAttackDamage: 9 })) });
    expect(['Green', 'Red', 'Worker'].map((n) => dragons.splash!(settings, n))).toEqual([5, 0, 0]);
  });
});

describe('Gift Gold Ultra 3', () => {
  const g = gifts.gifts!;
  const gift = (gold: number, s: Record<string, ModValue> = {}) => ({ settings: table(s), from: 1, to: 2, gold });

  it('one gift names both players by in-game id', () => {
    expect(Object.fromEntries(g.send({ ...gift(30, { Hidden: true }), message: 'hi', reveal: true }))).toMatchObject({
      ourID: 1, TargetPlayerID: 2, Gold: 30, setgold: 0, setup: 0, planid: 0, Cont: false, hidden: true, reveal: true, Desc: 'hi', multiplier: 0, percent: 0,
    });
  });

  it('a repeated gift carries its gold as the plan\'s, locked when it is timed', () => {
    expect(Object.fromEntries(g.repeat(gift(30), 5))).toMatchObject({ Gold: 0, setgold: 30, setturn: 5, Cont: true, setup: 2 });
    expect(Object.fromEntries(g.repeat(gift(30), undefined))).toMatchObject({ setgold: 30, Cont: false, setup: 2 });
    expect(g.maxTurns(table({ Plan: 9 }))).toBe(9);
  });

  it('a cancellation names the plan and me, never another payer', () => {
    expect(Object.fromEntries(g.cancel(3, 1))).toMatchObject({ setup: 5, planid: 3, ourID: 1 });
  });

  it.each([[{}, 100], [{ Percent: 25 }, 75], [{ GoldTax: 40 }, 66], [{ GoldTax: 200 }, 100]])('a tax of %o on 100 gold lets %i through', (s, want) => {
    expect(g.received(gift(100, s))).toBe(want);
  });

  it('reads the public list, and what the mod answered', () => {
    const plan = (o: Record<string, ModValue>) => table({ ID: 1, targetplayer: 2, goldsent: 5, cont: 1, ...o });
    expect(g.plans(table({ PayP: table({ Plan: list(plan({}), plan({ ID: 9, cont: 2 })) }) }))).toEqual([
      { id: 1, from: 1, to: 2, gold: 5, locked: false },
      { id: 2, from: 9, to: 2, gold: 5, locked: true },
    ]);
    expect(g.plans(new Map())).toEqual([]);
    expect(g.plans(table({ PayP: 3 }))).toBeUndefined();
    expect(g.given(table({ realGold: 12, Message: 'x' }))).toBe(12);
    expect(g.given(table({ Message: 'You have less then' }))).toBeUndefined();
  });
});
