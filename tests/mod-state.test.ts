// #860: every mod's settings and stored data, read generically, and the events and custom units mods leave.
import { describe, expect, it } from 'vitest';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { modTableView, parseModTable } from '../src/mod-data.js';
import { MAX_CHANGE_UNITS, MAX_EVENT_SHAPES, MAX_MINE_CHANGES, MAX_MOD_EVENTS, messageShape, modEventsIn, modTurnSummary, readModSettings, type ModEvent } from '../src/mod-state.js';
import { readLatestGameInfo, standingFromInfo } from '../src/live.js';
import { normalizeGame } from '../src/normalize.js';
import { untrustedText } from '../src/tools/common.js';
import { MODS_BUNDLE, writeGameSettings } from './protocol/mods-bundle.js';
import { LIVE_BUNDLE, writeLatestGameInfo } from './protocol/live-bundle.js';
import { lobbyFixture } from './helpers.js';
import { Method, writeGetGameSettingsParams } from '../src/protocol/methods.js';
import { methodTakesAuth } from '../src/protocol/rpc.js';

const bytes = (fill: (w: Writer) => void) => {
  const w = new Writer();
  fill(w);
  return new Reader(w.bytes());
};

describe('parseModTable for settings (any root)', () => {
  it("reads the client's default settings text as an empty table, and any root only when asked", () => {
    expect(parseModTable('<Root/>', { anyRoot: true })?.size).toBe(0);
    expect(parseModTable('<Root/>')).toBeUndefined();
    expect(parseModTable('<ModGame><e k="s|N" v="i|3" /></ModGame>', { anyRoot: true })?.get('N')).toBe(3);
    expect(parseModTable('<m><e k="s|N" v="i|3" /></m>', { anyRoot: true })?.get('N')).toBe(3);
    expect(parseModTable('nope', { anyRoot: true })).toBeUndefined();
  });
});

describe('modTableView', () => {
  const text = (s: string) => untrustedText(s, 120);

  it('gives plain keys and values, text delimited, Lua arrays as lists', () => {
    const t = parseModTable(
      '<m><e k="s|Damage" v="i|5" /><e k="s|On" v="b|1" /><e k="s|Label" v="s|Hi &quot;x&quot;" /><e k="s|X" v="null" />' +
        '<e k="s|Normal"><v><e k="d|1.0"><v><e k="s|NumOfMeteors" v="d|3.0" /></v></e></v></e></m>',
    )!;
    expect(modTableView(t, text)).toEqual({ Damage: 5, On: true, Label: '⟦Hi ʺxʺ⟧', X: null, Normal: [{ NumOfMeteors: 3 }] });
  });

  it('delimits a key that is not a plain name and never sets a prototype', () => {
    const t = new Map<string | number, unknown>([
      ['a b', 1],
      ['__proto__', 2],
      [7, 3],
    ]) as never;
    const v = modTableView(t, text) as Record<string, unknown>;
    expect(v['⟦a b⟧']).toBe(1);
    expect(Object.getPrototypeOf(v)).toBe(Object.prototype);
    expect(Object.hasOwn(v, '__proto__')).toBe(true);
    expect(v['7']).toBe(3);
  });

  it('is bounded in entries, in total and in depth', () => {
    const wide = new Map(Array.from({ length: 60 }, (_, i) => [`k${i}`, i] as [string, number]));
    const v = modTableView(wide as never, text) as Record<string, unknown>;
    expect(Object.keys(v)).toHaveLength(41);
    expect(v['…']).toBe('20 more entries');
    let deep: Map<string, unknown> = new Map([['leaf', 1]]);
    for (let i = 0; i < 8; i++) deep = new Map([['d', deep]]);
    const dv = JSON.stringify(modTableView(deep as never, text));
    expect(dv).toContain('"…"');
    expect(dv).not.toContain('leaf');
    const many = new Map(Array.from({ length: 30 }, (_, i) => [`t${i}`, new Map(Array.from({ length: 30 }, (_, j) => [`v${j}`, j]))]));
    const count = (x: unknown): number =>
      x && typeof x === 'object' ? Object.values(x as object).reduce((n: number, y) => n + 1 + count(y), 0) : 0;
    expect(count(modTableView(many as never, text))).toBeLessThanOrEqual(260);
  });
});

describe('GetGameSettings (50) request', () => {
  it('takes no auth block and writes only the game id', () => {
    expect(Method.GetGameSettings).toBe(50);
    expect(methodTakesAuth(Method.GetGameSettings)).toBe(false);
    const w = new Writer();
    writeGetGameSettingsParams(w, 12345678);
    expect([...w.bytes()]).toEqual([...new Writer().int32(12345678).bytes()]);
  });
});

describe('readModSettings (GetGameSettings)', () => {
  const bundle = new WarappBundle(MODS_BUNDLE, 'test');

  it("finds each mod's settings text by its id", () => {
    const xml = '<m><e k="s|MeteorDamage" v="i|7" /></m>';
    const r = readModSettings(bundle, bytes((w) => writeGameSettings(w, new Map([[677, xml], [336, '<Root/>']]))));
    expect(r).toEqual({ xml: new Map([[677, xml], [336, '<Root/>']]), cards: [] });
  });

  it('finds the cards mods added: type id, mod and name', () => {
    const cards = [{ id: 1000001, mod: 1001, name: 'Shield' }, { id: 1000003, mod: 1071, name: 'Fort Card' }];
    expect(readModSettings(bundle, bytes((w) => writeGameSettings(w, new Map(), cards)))?.cards).toEqual(cards);
  });

  it('no mods sent is an empty map; a missing entry is left out; no result is unknown', () => {
    expect(readModSettings(bundle, bytes((w) => writeGameSettings(w, null)))).toEqual({ xml: new Map(), cards: [] });
    expect(readModSettings(bundle, bytes((w) => writeGameSettings(w, new Map([[9, null]]))))).toEqual({ xml: new Map(), cards: [] });
    expect(readModSettings(bundle, bytes((w) => w.bool(false)))).toBeUndefined();
    expect(readModSettings(bundle, bytes((w) => w.bool(true).u8(1).int32(1)))).toBeUndefined();
  });
});

describe('modEventsIn and custom units on the live board', () => {
  const bundle = new WarappBundle(LIVE_BUNDLE, 'test');
  const f = lobbyFixture();
  const raw = (f.players as Array<Record<string, string>>).map((p, i) => (i === 0 ? { ...p, id: '3312345644', name: 'Ann' } : p));
  const players = normalizeGame({ ...f, state: 'Playing', players: raw }).players;
  const ann = players[0]!;
  const annIn = 123456;

  it('reads each event: its message, the mod, its player and the territory changes', () => {
    const info = readLatestGameInfo(
      bundle,
      bytes((w) =>
        writeLatestGameInfo(w, [{ id: 5, fogLevel: 2, owner: 0, armies: 0 }], [annIn], {}, undefined, undefined, {
          index: 3,
          orders: [
            { player: 0, order: { kind: 'event', message: 'A meteor struck', mod: 677, changes: [{ territory: 5, setArmiesTo: 0, setOwner: 0 }] } },
            { player: annIn, order: { kind: 'event', message: null } },
            { player: annIn, order: { kind: 'deploy', territory: 5, armies: 2 } },
          ],
        }),
      ),
    );
    const ev = modEventsIn(info, players)!;
    expect(ev.turn).toBe(4);
    expect(ev.events).toEqual([
      { player: null, message: 'A meteor struck', mod: 677, changes: [{ territoryId: 5, setArmiesTo: 0, setOwner: 'neutral' }] },
      { player: ann.id, message: null },
    ]);
  });

  it("reads each change's units: those added (kind, name, owner; the first few) and how many were removed", () => {
    const alien = (c: string) => ({ kind: 'custom' as const, id: c.repeat(32), owner: annIn, health: 3, name: '{"Name":"Alien","ModID":677}' });
    const info = readLatestGameInfo(
      bundle,
      bytes((w) =>
        writeLatestGameInfo(w, [{ id: 5, fogLevel: 2, owner: 0, armies: 0 }], [annIn], {}, undefined, undefined, {
          index: 3,
          orders: [
            {
              player: 0,
              order: {
                kind: 'event',
                message: 'm',
                changes: [
                  {
                    territory: 5,
                    addUnits: [alien('a'), null, alien('b'), alien('c'), alien('d'), alien('e'), alien('f')],
                    removeUnits: ['1'.repeat(32), '2'.repeat(32)],
                  },
                  { territory: 6, addUnits: [{ kind: 'commander', id: '9'.repeat(32), owner: 0 }] },
                ],
              },
            },
          ],
        }),
      ),
    );
    const [a, b] = modEventsIn(info, players)!.events[0]!.changes!;
    expect(a!.unitsAdded).toBe(6);
    expect(a!.addedUnits).toHaveLength(MAX_CHANGE_UNITS);
    expect(a!.addedUnits![0]).toEqual({ kind: 'custom', name: 'Alien', owner: ann.id, health: 3 });
    // Every added unit that read is kept for pairing, never shown.
    expect(a!.allAddedUnits).toHaveLength(6);
    expect(a!.unitsRemoved).toBe(2);
    expect(a!.removedUnitIds).toEqual(['1'.repeat(32), '2'.repeat(32)]);
    expect(b).toEqual({
      territoryId: 6,
      unitsAdded: 1,
      addedUnits: [{ kind: 'commander', owner: 'neutral' }],
      allAddedUnits: [{ kind: 'commander', owner: 'neutral' }],
    });
  });

  it('no last turn is undefined', () => {
    const info = readLatestGameInfo(bundle, bytes((w) => writeLatestGameInfo(w, [{ id: 5, fogLevel: 2, owner: 0, armies: 0 }], [annIn])));
    expect(modEventsIn(info, players)).toBeUndefined();
    expect(modEventsIn(null, players)).toBeUndefined();
  });

  it("a custom unit's name and mod come from its metadata, its health from its first field", () => {
    const info = readLatestGameInfo(
      bundle,
      bytes((w) =>
        writeLatestGameInfo(
          w,
          [
            {
              id: 5,
              fogLevel: 2,
              owner: 0,
              armies: 0,
              units: [
                { kind: 'custom', id: 'a'.repeat(32), owner: 0, health: 12, name: '{"Name":"Alien","AttackPower":11,"ModID":677}' },
                { kind: 'custom', id: 'b'.repeat(32), owner: annIn, health: null, name: 'not json' },
                { kind: 'custom', id: 'c'.repeat(32), owner: annIn, health: null, name: '{"Name":"X","ModID":"677"}' },
              ],
            },
          ],
          [annIn],
        ),
      ),
    );
    const units = standingFromInfo(info)![0]!.specialUnits!;
    expect(units[0]).toMatchObject({ kind: 'custom', name: 'Alien', mod: 677, health: 12, owner: 0 });
    expect(units[1]).toMatchObject({ kind: 'custom', owner: annIn });
    expect(units[1]!.name).toBeUndefined();
    expect(units[1]!.mod).toBeUndefined();
    expect(units[1]!.health).toBeUndefined();
    // A ModID that is not an integer is no mod.
    expect(units[2]!.mod).toBeUndefined();
    // Its combat numbers: the metadata's, else the client's defaults; damageToKill only for a unit without health.
    expect(units[0]!.combat).toEqual({ attackPower: 11, defensePower: 10 });
    expect(units[1]!.combat).toBeUndefined();
    expect(units[2]!.combat).toEqual({ attackPower: 10, defensePower: 10, damageToKill: 10 });
  });

  it("reads a custom unit's combat numbers (a tank, client 6.10), none when one is not a number", () => {
    const read = (meta: string, health: number | null = null) =>
      standingFromInfo(
        readLatestGameInfo(
          bundle,
          bytes((w) =>
            writeLatestGameInfo(w, [{ id: 5, fogLevel: 2, owner: 0, armies: 0, units: [{ kind: 'custom', id: 'a'.repeat(32), owner: annIn, health, name: meta }] }], [annIn]),
          ),
        ),
      )![0]!.specialUnits![0]!.combat;
    expect(read('{"Name":"Tank","AttackPower":40,"DefensePower":30,"AttackPowerPercentage":1.5,"DefensePowerPercentage":0.5,"DamageToKill":35}')).toEqual({
      attackPower: 40,
      defensePower: 30,
      attackMultiplier: 1.5,
      defenseMultiplier: 0.5,
      damageToKill: 35,
    });
    expect(read('{"AttackPower":40,"AttackPowerPercentage":1,"DamageToKill":35}', 50)).toEqual({ attackPower: 40, defensePower: 10 });
    expect(read('{"AttackPower":"40"}')).toBeUndefined();
    expect(read('[]')).toBeUndefined();
  });
});

describe('modTurnSummary: my territories first, counted by kind, what the turn did to me (#860)', () => {
  const ME = 3312345644;
  const meteor = (t: number, name: string, extra: Partial<ModEvent> = {}): ModEvent => ({
    player: null,
    message: `Meteor landed on ${name} (storm)`,
    mod: 677,
    changes: [{ territoryId: t, setArmiesTo: 0 }],
    ...extra,
  });
  const names = (n: number) => new Map(Array.from({ length: n }, (_, i) => [i + 1, `Land ${i + 1}x`] as [number, string]));

  it('puts the events touching a territory I held first, then the rest in their order, and caps them', () => {
    const events = Array.from({ length: MAX_MOD_EVENTS + 50 }, (_, i) => meteor(i + 1, `Land ${i + 1}x`));
    // I held two territories near the end, which a cap in event order would cut.
    const out = modTurnSummary({ events, heldBefore: new Set([140, 149]), me: ME, names: names(200) });
    expect(out.events).toHaveLength(MAX_MOD_EVENTS);
    expect(out.omitted).toBe(50);
    expect(out.events.slice(0, 3).map((e) => e.changes![0]!.territoryId)).toEqual([140, 149, 1]);
  });

  it('counts the events by message shape, names and numbers taken out, bounded with an other count', () => {
    const events: ModEvent[] = [
      ...Array.from({ length: 30 }, (_, i) => meteor(i + 1, `Land ${i + 1}x`)),
      { player: null, message: 'Alien moved from Land 2x to Land 3x', changes: [{ territoryId: 3, addArmies: 4 }] },
      { player: null, message: null },
      ...Array.from({ length: MAX_EVENT_SHAPES + 5 }, (_, i) => ({ player: null, message: `kind ${'z'.repeat(i)}` })),
    ];
    const out = modTurnSummary({ events, heldBefore: new Set(), me: ME, names: names(40) });
    expect(out.counts[0]).toEqual({ shape: 'Meteor landed on <territory> (storm)', count: 30 });
    // A name not among the event's own changes is found through the map's names too.
    expect(out.counts.map((c) => c.shape)).toContain('Alien moved from <territory> to <territory>');
    expect(out.counts).toHaveLength(MAX_EVENT_SHAPES);
    expect(out.countsOther).toEqual({ shapes: 8, events: 8 });
  });

  it('without the map, only the names it has are taken out; numbers always', () => {
    expect(messageShape('Meteor landed on 157 for 12 damage', [], undefined)).toBe('Meteor landed on <n> for <n> damage');
    expect(messageShape('Hit Alaska and Alaskan Bay', ['Alaska'], undefined)).toBe('Hit <territory> and Alaskan Bay');
    expect(messageShape(null, [], undefined)).toBeNull();
  });

  it('says what the turn did to each territory I held: armies, and the owner it lost it to', () => {
    const events: ModEvent[] = [
      meteor(5, 'Land 5x'),
      { player: null, message: 'x', changes: [{ territoryId: 5, setOwner: 'neutral' }] },
      { player: null, message: 'y', changes: [{ territoryId: 6, addArmies: -3 }, { territoryId: 9, setArmiesTo: 1 }] },
      { player: null, message: 'z', changes: [{ territoryId: 7, setArmiesTo: 2 }, { territoryId: 7, addArmies: 1 }, { territoryId: 7, setOwner: ME }] },
      { player: null, message: 'w', changes: [{ territoryId: 8, setOwner: 7176543229 }] },
    ];
    const out = modTurnSummary({
      events,
      heldBefore: new Set([5, 6, 7, 8]),
      me: ME,
      names: names(10),
      armiesBefore: new Map([[5, 10], [6, 8]]),
    });
    // Losses first (by the armies the events took), then the rest the same way, then by id.
    expect(out.mine).toEqual([
      { territoryId: 5, name: 'Land 5x', events: 2, armiesBefore: 10, armiesAfter: 0, armiesAfterBasis: 'events', lostTo: 'neutral' },
      { territoryId: 8, name: 'Land 8x', events: 1, lostTo: 7176543229 },
      { territoryId: 6, name: 'Land 6x', events: 1, armiesBefore: 8, armiesAdded: -3 },
      { territoryId: 7, name: 'Land 7x', events: 1, armiesAfter: 3, armiesAfterBasis: 'events' },
    ]);
    expect(out.mineOmitted).toBe(0);
  });

  it('bounds the list of my territories', () => {
    const events = Array.from({ length: MAX_MINE_CHANGES + 4 }, (_, i) => meteor(i + 1, `T${i}`));
    const held = new Set(events.map((_, i) => i + 1));
    const out = modTurnSummary({ events, heldBefore: held, me: ME });
    expect(out.mine).toHaveLength(MAX_MINE_CHANGES);
    expect(out.mineOmitted).toBe(4);
    expect(out.mine[0]).toEqual({ territoryId: 1, events: 1, armiesAfter: 0, armiesAfterBasis: 'events' });
  });

  it('caps the changes each kept event shows', () => {
    const big: ModEvent = { player: null, message: 'm', changes: Array.from({ length: 60 }, (_, i) => ({ territoryId: i + 1, setArmiesTo: 0 })) };
    const out = modTurnSummary({ events: [big], heldBefore: new Set([55]), me: ME });
    expect(out.events[0]!.changes).toHaveLength(50);
    expect(out.events[0]!.changesOmitted).toBe(10);
    // The territory past the shown changes is still read for what happened to me.
    expect(out.mine).toEqual([{ territoryId: 55, events: 1, armiesAfter: 0, armiesAfterBasis: 'events' }]);
  });

  it('counts a territory captured this turn and then wiped as mine, and never pairs armiesAdded with armiesBefore', () => {
    // A mod's end-of-turn effect runs after every order: 4 was taken this turn, then struck and turned neutral.
    const wipe = (t: number, armies: number): ModEvent => ({
      player: null,
      message: 'm',
      changes: [{ territoryId: t, addArmies: -armies, setOwner: 'neutral' }],
    });
    const out = modTurnSummary({
      events: [wipe(9, 1), wipe(3, 2), wipe(4, 6)],
      heldBefore: new Set([3]),
      captured: new Map<number, true | 'attempted'>([
        [4, true],
        [9, 'attempted'],
      ]),
      me: ME,
      armiesBefore: new Map([[3, 12]]),
      armiesNow: new Map([[3, 0]]),
    });
    expect(out.mine).toEqual([
      // Lost first, by the armies the events took: 4 lost 6, 3 lost 2, 9 lost 1.
      { territoryId: 4, events: 1, capturedThisTurn: true, armiesAfter: 0, armiesAfterBasis: 'ended-neutral', armiesAdded: -6, lostTo: 'neutral' },
      // The board shows 3 after the turn: its figure wins; armiesAdded stays relative to the post-orders count.
      { territoryId: 3, events: 1, armiesBefore: 12, armiesAfter: 0, armiesAfterBasis: 'board', armiesAdded: -2, lostTo: 'neutral' },
      // Only my orders say 9 was taken: the owner the events gave it is no loss of mine, and it sorts after the rest.
      { territoryId: 9, events: 1, capturedThisTurn: 'attempted', armiesAfter: 0, armiesAfterBasis: 'ended-neutral', armiesAdded: -1, ownerAfterEvents: 'neutral' },
    ]);
    // Events on captured land count as mine too.
    expect(out.events.map((e) => e.changes![0]!.territoryId)).toEqual([9, 3, 4]);
  });

  it('a territory that ended neutral after an event added armies has no inferred figure', () => {
    const out = modTurnSummary({
      events: [{ player: null, message: 'm', changes: [{ territoryId: 2, addArmies: 3, setOwner: 'neutral' }] }],
      heldBefore: new Set([2]),
      me: ME,
    });
    expect(out.mine).toEqual([{ territoryId: 2, events: 1, armiesAdded: 3, lostTo: 'neutral' }]);
  });

  it('reads the units a change put on and took off my land: mine removed, and my Commander', () => {
    const out = modTurnSummary({
      events: [
        { player: null, message: 'units', changes: [{ territoryId: 2, unitsRemoved: 2, removedUnitIds: ['a'.repeat(32), 'b'.repeat(32)] }] },
        {
          player: null,
          message: 'alien',
          changes: [{ territoryId: 3, unitsAdded: 1, addedUnits: [{ kind: 'custom', name: 'Alien', owner: 'neutral' }] }],
        },
        { player: null, message: 'far', changes: [{ territoryId: 7, unitsRemoved: 1, removedUnitIds: ['c'.repeat(32)] }] },
      ],
      heldBefore: new Set([2, 3]),
      me: ME,
      unitsBefore: new Map([
        ['a'.repeat(32), { kind: 'commander', player: ME }],
        ['b'.repeat(32), { kind: 'custom', player: null }],
      ]),
    });
    // A change to its units alone makes a territory changed.
    expect(out.mine).toEqual([
      { territoryId: 2, events: 1, unitsRemoved: 2, myUnitsRemoved: 1, commanderRemoved: true },
      { territoryId: 3, events: 1, unitsAdded: 1 },
    ]);
    // The removed units' GUIDs are matched, never shown.
    expect(JSON.stringify(out.events)).not.toMatch(/aaaa|cccc/);
    expect(out.events[0]!.changes).toEqual([{ territoryId: 2, unitsRemoved: 2 }]);
    expect(out.events[1]!.changes![0]!.addedUnits).toEqual([{ kind: 'custom', name: 'Alien', owner: 'neutral' }]);
  });

  it('an attempted capture is never sorted as a loss, whatever armies the events took there', () => {
    const out = modTurnSummary({
      events: [
        { player: null, message: 'm', changes: [{ territoryId: 9, addArmies: -50, setOwner: 7176543229 }] },
        { player: null, message: 'm', changes: [{ territoryId: 2, addArmies: -1 }] },
      ],
      heldBefore: new Set([2]),
      captured: new Map<number, true | 'attempted'>([[9, 'attempted']]),
      me: ME,
    });
    expect(out.mine.map((m) => [m.territoryId, m.lostTo, m.ownerAfterEvents])).toEqual([
      [2, undefined, undefined],
      [9, undefined, 7176543229],
    ]);
  });

  it('tells a damaged unit of mine (removed and re-added as a copy in the same change) from a lost one', () => {
    const tank = (owner: number | 'neutral', health?: number) => ({ kind: 'custom' as const, name: 'Tank', owner, ...(health !== undefined ? { health } : {}) });
    const out = modTurnSummary({
      events: [
        {
          player: null,
          message: 'hit',
          changes: [
            // Damaged: my Tank removed, a Tank of mine added with less health.
            { territoryId: 2, unitsRemoved: 1, removedUnitIds: ['a'.repeat(32)], unitsAdded: 1, allAddedUnits: [tank(ME, 4)] },
            // Lost: my Tank removed, the unit added is not mine.
            { territoryId: 3, unitsRemoved: 1, removedUnitIds: ['b'.repeat(32)], unitsAdded: 1, allAddedUnits: [tank('neutral', 9)] },
            // A unit read before without its name (a cached board): paired by owner and kind.
            { territoryId: 4, unitsRemoved: 1, removedUnitIds: ['c'.repeat(32)], unitsAdded: 1, allAddedUnits: [tank(ME)] },
            // A Commander is never a copy.
            { territoryId: 5, unitsRemoved: 1, removedUnitIds: ['d'.repeat(32)], unitsAdded: 1, allAddedUnits: [{ kind: 'commander', owner: ME }] },
          ],
        },
      ],
      heldBefore: new Set([2, 3, 4, 5]),
      me: ME,
      unitsBefore: new Map([
        ['a'.repeat(32), { kind: 'custom', name: 'Tank', player: ME }],
        ['b'.repeat(32), { kind: 'custom', name: 'Tank', player: ME }],
        ['c'.repeat(32), { kind: 'custom', player: ME }],
        ['d'.repeat(32), { kind: 'commander', player: ME }],
      ]),
    });
    expect(out.mine).toEqual([
      { territoryId: 2, events: 1, myUnitsDamaged: 1, damagedHealthAfter: [4] },
      { territoryId: 3, events: 1, unitsAdded: 1, unitsRemoved: 1, myUnitsRemoved: 1 },
      { territoryId: 4, events: 1, myUnitsDamaged: 1 },
      { territoryId: 5, events: 1, unitsAdded: 1, unitsRemoved: 1, myUnitsRemoved: 1, commanderRemoved: true },
    ]);
    // The change itself keeps its raw counts; the pairing data is never shown.
    expect(out.events[0]!.changes![0]).toEqual({ territoryId: 2, unitsRemoved: 1, unitsAdded: 1 });
  });

  it('units that arrive on land I lost are labelled as arriving with the loss', () => {
    const out = modTurnSummary({
      events: [
        {
          player: null,
          message: 'm',
          changes: [{ territoryId: 5, addArmies: -3, setOwner: 'neutral', unitsAdded: 1, allAddedUnits: [{ kind: 'custom', name: 'Alien', owner: 'neutral' }] }],
        },
      ],
      heldBefore: new Set([5]),
      me: ME,
    });
    expect(out.mine).toEqual([
      { territoryId: 5, events: 1, armiesAfter: 0, armiesAfterBasis: 'ended-neutral', armiesAdded: -3, lostTo: 'neutral', unitsArrivedWithLoss: 1 },
    ]);
    expect(out.events[0]!.changes![0]!.unitsAdded).toBe(1);
  });

  it('with no units read before the turn, counts what was removed without saying whose', () => {
    const out = modTurnSummary({
      events: [{ player: null, message: 'u', changes: [{ territoryId: 2, unitsRemoved: 1, removedUnitIds: ['a'.repeat(32)] }] }],
      heldBefore: new Set([2]),
      me: null,
    });
    expect(out.mine).toEqual([{ territoryId: 2, events: 1, unitsRemoved: 1 }]);
  });
});
