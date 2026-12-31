// A hand-written synthetic bundle carrying the classes a template read and a game creation read (#635), in
// the same *shape* as war.app's generated readers: a GameSettingsBase reader that switches on a type byte
// (2 GameStartSettings, 3 GameTemplate), each subclass's own fields, then the base's 59 settings fields in the
// documented order (docs/WEB-PROTOCOL.md, "Templates and creating games"); the nested records (a card, a mod,
// a custom scenario, an open-seat rule, an invite, the owner's info, a single-player level) are small
// made-up records; and GameTemplateInfo, a template list's 14-field record. Every var, field name and value
// here is made up; nothing is taken from the real bundle. `writeTemplateReply` encodes matching bytes with
// this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { SETTINGS_FIELDS, TEMPLATE_FIELDS, type FieldKind } from '../../src/templates.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

/** The reader statement of one field, over reader `a` into record `e`, its var `t<i>`. */
function readStmt(v: string, kind: FieldKind): string {
  const rec = (cls: string) => `a.Ua()?${cls}.Ha(a,e,d):null`;
  switch (kind) {
    case 'bool':
      return `e.${v}=P.Yc(a);`;
    case 'int32':
      return `e.${v}=P.Ya(a);`;
    case 'string':
      return `e.${v}=P.wc(a);`;
    case 'date':
      return `e.${v}=P.Td(a);`;
    case 'u8':
      return `e.${v}=Tq.Ha(a,d);`;
    case 'float64':
      return `e.${v}=P.ak(a);`;
    case 'optInt32':
      return `e.${v}=a.Ua()?new Z(P.Ya(a)):new Z;`;
    case 'optFloat64':
      return `e.${v}=a.Ua()?new Z(P.ak(a)):new Z;`;
    case 'dictIntInt':
      return `e.${v}=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;`;
    default:
      if ('dictOf' in kind) return `e.${v}=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return ${rec(CLS[kind.dictOf]!)}}):null;`;
      if ('listOf' in kind) return `e.${v}=a.Ua()?P.Sd(a,function(){return ${rec(CLS[kind.listOf]!)}}):null;`;
      return `e.${v}=${rec(CLS[kind.record]!)};`;
  }
}

/** Made-up vars for the nested classes. */
const CLS: Record<string, string> = {
  'warlight.shared.PlayerInvite': 'Ti',
  'warlight.shared.PlayerInfo2': 'Tp',
  'warlight.shared.SinglePlayerLevelData': 'Ts',
  'warlight.shared.CardGame': 'Tc',
  'warlight.shared.CustomScenario': 'Tx',
  'warlight.shared.mods.ModGame': 'Tm',
  'warlight.shared.OpenSeatPrerequisite': 'To',
};

const SETTINGS_READ = SETTINGS_FIELDS.map((f, i) => readStmt(`s${i}`, f.kind)).join('');
const TEMPLATE_READ = TEMPLATE_FIELDS.map((f, i) => readStmt(`t${i}`, f.kind)).join('');

export const TEMPLATES_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Tb(){}function Tt(){}function Tg(){}function Ti(){}function Tp(){}function Ts(){}function Tc(){}',
  'function Tx(){}function Tm(){}function To(){}function Tn(){}',
  'W["warlight.shared.EnumSerialization_Small"]=Tq;Tq.Ha=function(a){return P.uq(a)};',
  'W["warlight.shared.GameSettingsBase"]=Tb;',
  'Tb.Ha=function(a,b,d){null==d&&(d=246);var e=P.uq(a);switch(e){case 2:return Tg.rd(a,b,d);case 3:return Tt.rd(a,b,d);' +
    'default:throw Y.sa(new Pa("Unexpected token"))}};',
  `Tb.base=function(a,e,d){${SETTINGS_READ}};`,
  'W["warlight.shared.GameTemplate"]=Tt;',
  'Tt.Ha=function(a,b,d){null==d&&(d=246);return Tb.Ha(a,b,d)};',
  `Tt.rd=function(a,b,d){var e=new Tt;${TEMPLATE_READ}Tb.base(a,e,d);return e};`,
  'W["warlight.shared.GameStartSettings"]=Tg;',
  'Tg.Ha=function(a,b,d){null==d&&(d=246);return Tb.Ha(a,b,d)};',
  'Tg.rd=function(a,b,d){var e=new Tg;e.gn=P.Ya(a);e.g0=P.wc(a);e.g1=a.Ua()?Tp.Ha(a,e,d):null;e.g2=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'e.g3=P.wc(a);Tb.base(a,e,d);return e};',
  'W["warlight.shared.PlayerInvite"]=Ti;Ti.Ha=function(a){var b=new Ti;b.i0=P.wc(a);b.i1=a.Ua()?new Z(P.Ya(a)):new Z;b.i2=P.Ya(a);return b};',
  'W["warlight.shared.PlayerInfo2"]=Tp;Tp.Ha=function(a){var b=new Tp;b.p0=P.Yc(a);b.p1=P.Ya(a);b.p2=P.wc(a);return b};',
  'W["warlight.shared.SinglePlayerLevelData"]=Ts;Ts.Ha=function(a){var b=new Ts;b.l0=P.Ya(a);return b};',
  // A card: a type byte, then (every made-up card here) one int32.
  'W["warlight.shared.CardGame"]=Tc;Tc.Ha=function(a){var b=new Tc;b.c0=P.uq(a);b.c1=P.Ya(a);return b};',
  'W["warlight.shared.CustomScenario"]=Tx;Tx.Ha=function(a){var b=new Tx;b.x0=P.Ya(a);return b};',
  'W["warlight.shared.mods.ModGame"]=Tm;Tm.Ha=function(a){var b=new Tm;b.m0=P.Ya(a);b.m1=P.wc(a);return b};',
  'W["warlight.shared.OpenSeatPrerequisite"]=To;To.Ha=function(a){var b=new To;b.o0=P.uq(a);b.o1=P.Ya(a);return b};',
  'W["warlight.shared.GameTemplateInfo"]=Tn;',
  'Tn.Ha=function(a,b,d){null==d&&(d=246);var e=new Tn;e.n0=Tq.Ha(a,d);e.n1=P.wc(a);e.n2=Tq.Ha(a,d);e.n3=P.Yc(a);e.n4=P.Ya(a);' +
    'e.n5=P.Yc(a);e.n6=P.Ya(a);e.n7=P.Ya(a);e.n8=P.wc(a);e.n9=a.Ua()?new Z(P.Ya(a)):new Z;e.n10=a.Ua()?Tp.Ha(a,e,d):null;' +
    'e.n11=a.Ua()?new Z(P.Ya(a)):new Z;e.n12=a.Ua()?Ts.Ha(a,e,d):null;e.n13=a.Ua()?new Z(Tq.Ha(a,d)):new Z;return e};',
].join('\n');

/** A synthetic template's settings (by the documented names); every one not given takes a plain default. */
export type SyntheticSettings = Partial<Record<(typeof SETTINGS_FIELDS)[number]['name'], unknown>>;
/** A synthetic template's own fields (by the documented names). */
export type SyntheticTemplate = Partial<Record<(typeof TEMPLATE_FIELDS)[number]['name'], unknown>>;

const SETTINGS_DEFAULTS: SyntheticSettings = {
  AutoBootTime: 3 * 86_400_000,
  DirectBootTime: 3 * 86_400_000,
  InitialBank: 0,
  BonusArmyPer: 0,
  Cards: [[1, { type: 1, n: 5 }]],
  DefenseKillRate: 0.7,
  OffenseKillRate: 0.6,
  DistributionModeID: 0,
  FogLevel: 2,
  InitialNeutralsInDistribution: 4,
  InitialNonDistributionArmies: 2,
  InitialPlayerArmiesPerTerritory: 5,
  LimitDistributionTerritories: 4,
  LuckModifier: 0,
  MapID: 5,
  MaxCardsHold: 3,
  MinimumArmyBonus: 5,
  Mods: [],
  MoveOrder: 1,
  Name: 'Template game',
  NumberOfCardsToReceiveEachTurn: 1,
  OneArmyStandsGuard: true,
  OverriddenBonuses: [],
  PersonalMessage: '',
  PrivateMessaging: true,
  RoundingMode: 1,
  TimesCanComeBackFromAI: 2,
  WastelandSize: 10,
  CityIncome: 1,
  TerritoryCityCostIncrease: 1,
};

const TEMPLATE_DEFAULTS: SyntheticTemplate = {
  AtStartDivideIntoNumTeams: 0,
  AtStartDivideIntoTeamsOf: 0,
  ID: 1234,
  InvitedPlayers: [{ invite: 'LocalPlayer@warlight.net', team: -1 }, { invite: 'OpenSeat@warlight.net', team: -1 }],
  MapVersion: 1,
  TemplateCategory: 3,
  TemplateDescription: 'A test template',
  TemplateName: 'Test template',
  TemplateOwner: 777,
  TemplateOwnerInfo: { name: 'Owner' },
};

/** Write one field's value as the synthetic readers read it (records in their made-up shapes). */
function writeField(w: Writer, kind: FieldKind, v: unknown): void {
  switch (kind) {
    case 'bool':
      w.bool(Boolean(v));
      return;
    case 'int32':
      w.int32((v as number | undefined) ?? 0);
      return;
    case 'string':
      w.string((v as string | null | undefined) ?? null);
      return;
    case 'date':
      w.date((v as Date | null | undefined) ?? null);
      return;
    case 'u8':
      w.u8((v as number | undefined) ?? 0);
      return;
    case 'float64':
      w.float64((v as number | undefined) ?? 0);
      return;
    case 'optInt32':
      if (v === null || v === undefined) w.bool(false);
      else w.bool(true).int32(v as number);
      return;
    case 'optFloat64':
      if (v === null || v === undefined) w.bool(false);
      else w.bool(true).float64(v as number);
      return;
    case 'dictIntInt':
      if (v === null || v === undefined) {
        w.bool(false);
        return;
      }
      w.bool(true).int32((v as unknown[]).length);
      for (const [k, x] of v as Array<[number, number]>) w.int32(k).int32(x);
      return;
    default: {
      const type = 'dictOf' in kind ? kind.dictOf : 'listOf' in kind ? kind.listOf : kind.record;
      if ('record' in kind) {
        writeRecord(w, type, v);
        return;
      }
      if (v === null || v === undefined) {
        w.bool(false);
        return;
      }
      w.bool(true).int32((v as unknown[]).length);
      for (const item of v as unknown[]) {
        if ('dictOf' in kind) {
          const [k, x] = item as [number, unknown];
          w.int32(k);
          writeRecord(w, type, x);
        } else writeRecord(w, type, item);
      }
    }
  }
}

/** A present flag, then a made-up nested record (null: absent). */
function writeRecord(w: Writer, type: string, v: unknown): void {
  if (v === null || v === undefined) {
    w.bool(false);
    return;
  }
  w.bool(true);
  const o = v as Record<string, unknown>;
  switch (type) {
    case 'warlight.shared.PlayerInvite':
      w.string(o.invite as string);
      if (o.slot === undefined) w.bool(false);
      else w.bool(true).int32(o.slot as number);
      w.int32((o.team as number | undefined) ?? -1);
      return;
    case 'warlight.shared.PlayerInfo2':
      w.bool(false).int32(0).string((o.name as string | undefined) ?? null);
      return;
    case 'warlight.shared.CardGame':
      w.u8((o.type as number | undefined) ?? 1).int32((o.n as number | undefined) ?? 0);
      return;
    case 'warlight.shared.mods.ModGame':
      w.int32(o.id as number).string((o.xml as string | undefined) ?? '<Root/>');
      return;
    case 'warlight.shared.OpenSeatPrerequisite':
      w.u8(1).int32((o.n as number | undefined) ?? 0);
      return;
    default:
      // CustomScenario, SinglePlayerLevelData: one int32.
      w.int32((o.n as number | undefined) ?? 1);
  }
}

/** The 59 settings, in order, for a synthetic template or start settings. */
export function writeSyntheticSettings(w: Writer, settings: SyntheticSettings = {}): void {
  const s = { ...SETTINGS_DEFAULTS, ...settings };
  for (const f of SETTINGS_FIELDS) writeField(w, f.kind, s[f.name as keyof SyntheticSettings]);
}

/** A GameTemplate record (no present flag): the type byte 3, its own fields, then the settings. */
export function writeSyntheticTemplate(w: Writer, template: SyntheticTemplate = {}, settings: SyntheticSettings = {}): void {
  const t = { ...TEMPLATE_DEFAULTS, ...template };
  w.u8(3);
  for (const f of TEMPLATE_FIELDS) writeField(w, f.kind, t[f.name as keyof SyntheticTemplate]);
  writeSyntheticSettings(w, settings);
}

/** A GetTemplate result: the present flag, then the template (`null`: none). */
export function writeTemplateReply(w: Writer, template: SyntheticTemplate | null = {}, settings: SyntheticSettings = {}): void {
  if (template === null) {
    w.bool(false);
    return;
  }
  w.bool(true);
  writeSyntheticTemplate(w, template, settings);
}

/** One GameTemplateInfo in a template list. */
export interface SyntheticTemplateInfo {
  id: number;
  name?: string | null;
  description?: string | null;
  mapId?: number;
  category?: number;
  fog?: number;
}

/** A GetTemplates / GetTemplatesByID result: the present flag, then the list (count, each item a present flag and the record). */
export function writeTemplateInfos(w: Writer, items: Array<SyntheticTemplateInfo | null> | null): void {
  if (items === null) {
    w.bool(false);
    return;
  }
  w.bool(true).int32(items.length);
  for (const t of items) {
    if (t === null) {
      w.bool(false);
      continue;
    }
    w.bool(true)
      .u8(t.category ?? 3)
      .string(t.description === undefined ? 'desc' : t.description)
      .u8(t.fog ?? 2)
      .bool(false)
      .int32(t.id)
      .bool(false)
      .int32(t.mapId ?? 5)
      .int32(1)
      .string(t.name === undefined ? `Template ${t.id}` : t.name)
      .bool(false)
      .bool(false)
      .bool(false)
      .bool(false)
      .bool(false);
  }
}
