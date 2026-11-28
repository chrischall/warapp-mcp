// Templates and creating a game from one (#635): the template walk, the start settings built from the
// template's own bytes, and their check by the bundle's own reader. Synthetic bundle and bytes only.
import { describe, expect, it } from 'vitest';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, toHex, Writer } from '../src/protocol/codec.js';
import {
  buildStartSettings,
  checkGameName,
  createRefusals,
  feedShapedSettings,
  readTemplateInfos,
  sameValue,
  SETTINGS_FIELDS,
  TEMPLATE_FIELDS,
  TemplateFormatError,
  templateView,
  verifyStartSettings,
  walkTemplate,
} from '../src/templates.js';
import { TEMPLATES_BUNDLE, writeSyntheticSettings, writeTemplateInfos, writeTemplateReply, type SyntheticSettings, type SyntheticTemplate } from './protocol/templates-bundle.js';

const bundle = new WarappBundle(TEMPLATES_BUNDLE, 'test');

function reply(t: SyntheticTemplate | null = {}, s: SyntheticSettings = {}): Reader {
  const w = new Writer();
  writeTemplateReply(w, t, s);
  return new Reader(w.bytes());
}

const RICH: SyntheticSettings = {
  Cards: [
    [1, { type: 1, n: 5 }],
    [4, { type: 4, n: 0 }],
  ],
  Mods: [[191, { id: 191, xml: '<Root/>' }]],
  OverriddenBonuses: [
    [3, 7],
    [9, 0],
  ],
  OpenSeatPrerequisites: [{ n: 2 }],
  ArmyCap: 1.5,
  BankingBootTimes: 2,
  Name: 'Their game name',
};

describe('the template layout', () => {
  it('has the 18 template fields and the 59 settings fields, the name at 40', () => {
    expect(TEMPLATE_FIELDS).toHaveLength(18);
    expect(SETTINGS_FIELDS).toHaveLength(59);
    expect(SETTINGS_FIELDS[40]!.name).toBe('Name');
    // The client writes the settings sorted by name.
    const names = SETTINGS_FIELDS.map((f) => f.name.toLowerCase());
    expect(names).toEqual([...names].sort());
  });
});

describe('walkTemplate', () => {
  it('walks a template with cards, mods, overrides, open-seat rules, invites and its owner, agreeing with the bundle', () => {
    const w = walkTemplate(bundle, reply({ InvitedPlayers: [{ invite: '123456', team: 0, slot: 1 }] }, RICH))!;
    expect(w.template.ID).toBe(1234);
    expect(w.template.TemplateName).toBe('Test template');
    expect(w.settings.Name).toBe('Their game name');
    expect(w.settings.MapID).toBe(5);
    expect(w.settings.ArmyCap).toBe(1.5);
    expect(w.settings.OverriddenBonuses).toEqual([
      [3, 7],
      [9, 0],
    ]);
    // The name sits where its string was written: a length-prefixed string of 15 bytes of text.
    const name = new Reader(w.settingsBytes, w.name.offset);
    expect(name.string()).toBe('Their game name');
    expect(name.position - w.name.offset).toBe(w.name.length);
  });

  it('reads no template as null', () => {
    expect(walkTemplate(bundle, reply(null))).toBeNull();
  });

  it('refuses a reply that is not a template, or carries bytes after it', () => {
    const w = new Writer();
    w.bool(true).u8(2);
    writeSyntheticSettings(w);
    expect(() => walkTemplate(bundle, new Reader(w.bytes()))).toThrow(TemplateFormatError);
    const extra = new Writer();
    writeTemplateReply(extra);
    extra.u8(0);
    expect(() => walkTemplate(bundle, new Reader(extra.bytes()))).toThrow(/left after the settings/);
    const short = new Writer();
    writeTemplateReply(short);
    expect(() => walkTemplate(bundle, new Reader(short.bytes().slice(0, -3)))).toThrow(TemplateFormatError);
  });

  it('refuses a template its own reader reads differently from the walk', () => {
    // A bundle whose template reader reads one field fewer than the layout.
    const off = new WarappBundle(TEMPLATES_BUNDLE.replace('e.t0=P.Yc(a);', ''), 'test');
    const r = new Writer();
    writeTemplateReply(r);
    const bytes = r.bytes();
    // Its reader then ends a byte early on the same bytes: the walk and it disagree.
    expect(() => walkTemplate(off, new Reader(bytes))).toThrow(TemplateFormatError);
  });
});

describe('buildStartSettings and verifyStartSettings', () => {
  const walked = walkTemplate(bundle, reply({}, RICH))!;

  it("copies the template's settings byte for byte, with only the name replaced, after the start settings' own fields", () => {
    const input = { templateId: 1234, name: 'My game' };
    const built = buildStartSettings(walked, input);
    const expected = new Writer().u8(2).string(null).bool(false).bool(true).int32(1234).string(null);
    writeSyntheticSettings(expected, { ...RICH, Name: 'My game' });
    expect(toHex(built)).toBe(toHex(expected.bytes()));
    expect(() => verifyStartSettings(bundle, built, walked, input)).not.toThrow();
  });

  it('carries an invite code as the first field', () => {
    const input = { templateId: 1234, name: 'My game', inviteCode: 'AbC-123' };
    const built = buildStartSettings(walked, input);
    expect(new Reader(built, 1).string()).toBe('AbC-123');
    expect(() => verifyStartSettings(bundle, built, walked, input)).not.toThrow();
  });

  it('refuses start settings that do not read back as built', () => {
    const input = { templateId: 1234, name: 'My game' };
    const built = buildStartSettings(walked, input);
    // A changed setting byte (the first bool), a dropped byte, an extra one, and another name or template id.
    const flipped = built.slice();
    flipped[built.length - 1 - 4 * 3 - 4]! ^= 1;
    expect(() => verifyStartSettings(bundle, flipped, walked, input)).toThrow(TemplateFormatError);
    expect(() => verifyStartSettings(bundle, built.slice(0, -1), walked, input)).toThrow(TemplateFormatError);
    expect(() => verifyStartSettings(bundle, Uint8Array.from([...built, 0]), walked, input)).toThrow(/not read back/);
    expect(() => verifyStartSettings(bundle, built, walked, { ...input, name: 'Another' })).toThrow(/reads back differently/);
    expect(() => verifyStartSettings(bundle, built, walked, { ...input, templateId: 9 })).toThrow(/reads back differently/);
    const other = new WarappBundle(TEMPLATES_BUNDLE.replace("e.g3=P.wc(a);", 'e.g3=P.wc(a);e.g4=P.Ya(a);'), 'test');
    expect(() => verifyStartSettings(other, built, walked, input)).toThrow(TemplateFormatError);
  });

  it('checks the game name: trimmed, 1–50 characters, no control characters', () => {
    expect(checkGameName('  Fine  ')).toBe('Fine');
    expect(() => checkGameName('   ')).toThrow(/empty/);
    expect(() => checkGameName('x'.repeat(51))).toThrow(/longer than 50/);
    expect(() => checkGameName('a\u0007b')).toThrow(/control/);
    expect(() => buildStartSettings(walked, { templateId: 1, name: '' })).toThrow(RangeError);
  });
});

describe('templateView and createRefusals', () => {
  it("reads the settings through GameFeed's normalizer", () => {
    const v = templateView(walkTemplate(bundle, reply({}, RICH))!);
    expect(v).toMatchObject({ id: 1234, mapId: 5, category: 'PlayerOwnedMP', invitedSeats: 2, cannotCreate: [], openSeatRules: 1 });
    expect(v.settings).toMatchObject({
      fog: 'LightFog',
      moveOrder: 'Cycle',
      roundingMode: 'StraightRound',
      offensiveKillRate: 60,
      defensiveKillRate: 70,
      armyCap: 1.5,
      minimumArmyBonus: 5,
      mods: 1,
      modIds: [191],
      cards: ['Reinforcement', 'OrderPriority'],
      overriddenBonuses: 2,
      oneArmyStandsGuard: true,
      commerce: false,
    });
    expect(v.boot).toEqual({ directMinutes: 4320, autoMinutes: 4320, bankMinutes: 0 });
  });

  it('reads a commerce template and an unknown enum value', () => {
    const f = feedShapedSettings({ CommerceArmyCostMultiplier: 2, CommerceCityBaseCost: 5, FogLevel: 9, MoveOrder: 7, RealTimeGame: true });
    expect(f).toMatchObject({ Fog: '9', MoveOrder: '7', Pace: 'RealTime', Commerce: { ArmyCostMultiplier: 2, CityBaseCost: 5 } });
    expect(feedShapedSettings({ Cards: null, Mods: null, OverriddenBonuses: null })).toMatchObject({ Mods: [], OverriddenBonuses: [] });
  });

  it('refuses a custom scenario, a coin fee or prize, and a single-player template', () => {
    const of = (t: SyntheticTemplate, s: SyntheticSettings) => createRefusals(walkTemplate(bundle, reply(t, s))!);
    expect(of({}, { CustomScenario: { n: 1 } })).toEqual([expect.stringMatching(/custom scenario/)]);
    expect(of({}, { CoinEntryFee: 10 })).toEqual([expect.stringMatching(/coin/)]);
    expect(of({}, { ExtraCoins: 5 })).toEqual([expect.stringMatching(/coin/)]);
    expect(of({ TemplateCategory: 2 }, {})).toEqual([expect.stringMatching(/single-player/)]);
    expect(of({ SinglePlayerLevelData: { n: 3 } }, {})).toEqual([expect.stringMatching(/single-player/)]);
  });
});

describe('readTemplateInfos', () => {
  const read = (items: Parameters<typeof writeTemplateInfos>[1]) => {
    const w = new Writer();
    writeTemplateInfos(w, items);
    return readTemplateInfos(bundle, new Reader(w.bytes()));
  };

  it('reads each listed template by its fields, skipping absent ones', () => {
    expect(read([{ id: 11, name: 'One', mapId: 7, fog: 1 }, null, { id: 12, category: 1, name: null, description: null }])).toEqual([
      { id: 11, name: 'One', description: 'desc', mapId: 7, category: 'PlayerOwnedMP', fog: 'NoFog' },
      { id: 12, name: null, description: null, mapId: 5, category: 'BuiltInMP', fog: 'LightFog' },
    ]);
  });

  it('reads an absent list, or no result, as none', () => {
    expect(read(null)).toEqual([]);
    expect(readTemplateInfos(bundle, new Reader(new Writer().bool(true).int32(-1).bytes()))).toEqual([]);
  });

  it('refuses a record of another shape', () => {
    const off = new WarappBundle(TEMPLATES_BUNDLE.replace('e.n13=a.Ua()?new Z(Tq.Ha(a,d)):new Z;', ''), 'test');
    const w = new Writer();
    writeTemplateInfos(w, [{ id: 1 }]);
    expect(() => readTemplateInfos(off, new Reader(w.bytes().slice(0, -1)))).toThrow(/14/);
  });
});

describe('sameValue', () => {
  it('compares records, dates, lists, maps, bytes and NaN', () => {
    expect(sameValue({ a: [1, new Date(5)] }, { a: [1, new Date(5)] })).toBe(true);
    expect(sameValue({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameValue(new Map([[1, 2]]), new Map([[1, 2]]))).toBe(true);
    expect(sameValue(Uint8Array.of(1), Uint8Array.of(1))).toBe(true);
    expect(sameValue(Number.NaN, Number.NaN)).toBe(true);
    expect(sameValue(1, '1')).toBe(false);
  });
});
