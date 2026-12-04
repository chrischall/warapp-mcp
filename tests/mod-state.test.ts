// #860: every mod's settings and stored data, read generically, and the events and custom units mods leave.
import { describe, expect, it } from 'vitest';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { modTableView, parseModTable } from '../src/mod-data.js';
import { modEventsIn, readModSettings } from '../src/mod-state.js';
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

describe('GetGameSettings (49) request', () => {
  it('takes no auth block and writes only the game id', () => {
    expect(Method.GetGameSettings).toBe(49);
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
    expect(r).toEqual(new Map([[677, xml], [336, '<Root/>']]));
  });

  it('no mods sent is an empty map; a missing entry is left out; no result is unknown', () => {
    expect(readModSettings(bundle, bytes((w) => writeGameSettings(w, null)))).toEqual(new Map());
    expect(readModSettings(bundle, bytes((w) => writeGameSettings(w, new Map([[9, null]]))))).toEqual(new Map());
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

  it('no last turn is undefined', () => {
    const info = readLatestGameInfo(bundle, bytes((w) => writeLatestGameInfo(w, [{ id: 5, fogLevel: 2, owner: 0, armies: 0 }], [annIn])));
    expect(modEventsIn(info, players)).toBeUndefined();
    expect(modEventsIn(null, players)).toBeUndefined();
  });

  it("a custom unit's name and mod come from its metadata", () => {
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
                { kind: 'custom', id: 'a'.repeat(32), owner: 0, power: 677, name: '{"Name":"Alien","AttackPower":11}' },
                { kind: 'custom', id: 'b'.repeat(32), owner: annIn, power: null, name: 'not json' },
              ],
            },
          ],
          [annIn],
        ),
      ),
    );
    const units = standingFromInfo(info)![0]!.specialUnits!;
    expect(units[0]).toMatchObject({ kind: 'custom', name: 'Alien', mod: 677, owner: 0 });
    expect(units[1]).toMatchObject({ kind: 'custom', owner: annIn });
    expect(units[1]!.name).toBeUndefined();
    expect(units[1]!.mod).toBeUndefined();
  });
});
