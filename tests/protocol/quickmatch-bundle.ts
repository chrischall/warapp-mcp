// A hand-written synthetic bundle carrying the classes the quickmatch replies read (#638), in the same *shape* as
// war.app's generated readers and with each record's fields read in the documented order and count
// (docs/WEB-PROTOCOL.md, "Quickmatch"). Every var, field name and value here is made up; nothing is taken from the
// real bundle. PlayerInfo2 is MAIL_BUNDLE's (`Mpi`), so this bundle loads after it. The writers below encode matching
// bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

const OPT_INT = 'a.Ua()?new Z(P.Ya(a)):new Z';
// A nullable string: P.wc reads its own present flag.
const OPT_STR = 'P.wc(a)';
const OPT_DATE = 'a.Ua()?new Z(P.Td(a)):new Z';
const listOf = (cls: string) => `a.Ua()?P.Sd(a,function(){return a.Ua()?${cls}.Ha(a,e,d):null}):null`;

export const QUICKMATCH_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Qsr(){}function Qps(){}function Qtr(){}function Qtm(){}function Qvo(){}function Qvr(){}function Qlb(){}function Qlp(){}function Qti(){}',
  'W["warlight.shared.GameTemplateInfo"]=Qti;',
  `Qti.Ha=function(a,b,d){var e=new Qti;e.i0=P.uq(a);e.i1=${OPT_STR};e.i2=P.uq(a);e.i3=P.Yc(a);e.i4=P.Ya(a);e.i5=P.Yc(a);` +
    `e.i6=P.Ya(a);e.i7=P.Ya(a);e.i8=${OPT_STR};e.i9=${OPT_INT};e.i10=a.Ua()?Mpi.Ha(a,e,d):null;e.i11=${OPT_INT};` +
    `e.i12=${OPT_STR};e.i13=${OPT_INT};return e};`,
  'W["warlight.shared.quickmatch.QuickmatchPlayerSettings"]=Qps;',
  `Qps.Ha=function(a,b,d){var e=new Qps;e.s0=P.Ya(a);e.s1=P.Td(a);e.s2=P.Ya(a);e.s3=P.Ya(a);e.s4=P.Ya(a);e.s5=P.Yc(a);` +
    `e.s6=P.Ya(a);e.s7=${OPT_INT};e.s8=${OPT_STR};e.s9=${OPT_STR};e.s10=P.uq(a);e.s11=P.Ya(a);e.s12=${OPT_STR};` +
    `e.s13=${OPT_STR};e.s14=P.Ya(a);return e};`,
  'W["warlight.shared.quickmatch.GetQuickmatchSettingsReturn"]=Qsr;',
  `Qsr.Ha=function(a,b,d){null==d&&(d=244);var e=new Qsr;e.r0=P.Yc(a);e.r1=a.Ua()?Qps.Ha(a,e,d):null;e.r2=${listOf('Qti')};return e};`,
  'W["warlight.shared.quickmatch.QuickmatchTemplate"]=Qtm;',
  `Qtm.Ha=function(a){var e=new Qtm;e.t0=P.Ya(a);e.t1=P.Ya(a);e.t2=P.Td(a);e.t3=${OPT_DATE};e.t4=${OPT_DATE};e.t5=P.Yc(a);` +
    `e.t6=P.Ya(a);e.t7=${OPT_INT};e.t8=P.Yc(a);e.t9=${OPT_DATE};e.t10=P.Ya(a);return e};`,
  'W["warlight.shared.quickmatch.QuickmatchTemplateVote"]=Qvo;',
  'Qvo.Ha=function(a){var e=new Qvo;e.v0=P.Ya(a);e.v1=P.Ya(a);e.v2=P.Ya(a);return e};',
  'W["warlight.shared.quickmatch.GetQuickmatchTemplatesReturn"]=Qtr;',
  `Qtr.Ha=function(a,b,d){null==d&&(d=244);var e=new Qtr;e.u0=${listOf('Qti')};e.u1=${listOf('Qtm')};` +
    `e.u2=a.Ua()?Qps.Ha(a,e,d):null;e.u3=${listOf('Qvo')};return e};`,
  'W["warlight.shared.quickmatch.GetQuickmatchTemplateVotesReturn"]=Qvr;',
  'Qvr.Ha=function(a,b,d){null==d&&(d=244);var e=new Qvr;' +
    'e.w0=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Mpi.Ha(a,e,d):null}):null;' +
    `e.w1=${listOf('Qvo')};return e};`,
  'W["warlight.shared.quickmatch.QuickmatchLeaderboardPlayer"]=Qlp;',
  'Qlp.Ha=function(a,b,d){var e=new Qlp;e.l0=a.Ua()?Mpi.Ha(a,e,d):null;e.l1=P.Ya(a);e.l2=P.ak(a);return e};',
  'W["warlight.shared.quickmatch.QuickmatchLeaderboard"]=Qlb;',
  `Qlb.Ha=function(a,b,d){null==d&&(d=244);var e=new Qlb;e.b0=P.Ya(a);e.b1=${listOf('Qlp')};e.b2=P.Ya(a);return e};`,
].join('\n');

const DAY = new Date(Date.UTC(2026, 10, 20, 12, 0, 0));

export interface SyntheticPlayer {
  id: number;
  name: string;
  /** A nested record's text (a clan name): must never reach a tool's output. */
  clan?: string;
}

function writePlayer(w: Writer, p: SyntheticPlayer): void {
  w.bool(true).int32(5);
  w.bool(true).string(p.clan ?? 'Synthetic Clan');
  w.bool(false).int32(31).string(p.name).int32(p.id).int32(0).int32(2);
}

export interface SyntheticTemplateInfo {
  id: number;
  name: string;
  mapId?: number;
}

function writeTemplateInfo(w: Writer, t: SyntheticTemplateInfo): void {
  w.u8(0).string('synthetic description').u8(1).bool(false).int32(t.id).bool(true).int32(t.mapId ?? 77).int32(1);
  w.string(t.name).bool(false);
  w.bool(true);
  writePlayer(w, { id: 424242, name: 'Template Maker' });
  w.bool(false).string(null).bool(false);
}

function writeList<T>(w: Writer, items: readonly T[] | null, item: (w: Writer, x: T) => void): void {
  if (items === null) {
    w.bool(false);
    return;
  }
  w.bool(true).int32(items.length);
  for (const x of items) item(w.bool(true), x);
}

export interface SyntheticSettings {
  playerId: number;
  wins?: number;
  multiDayGames?: number;
  minCoins?: number;
  maxCoins?: number;
  newTemplatesOnByDefault?: boolean;
  speed?: number;
  templateRank?: number;
  votesUnlocked?: number;
  /** The templates dict as war.app keeps it (JSON text). */
  templatesJson?: string | null;
  /** The ratings as war.app keeps them (JSON text). */
  ratingsJson?: string | null;
}

function writeSettings(w: Writer, s: SyntheticSettings): void {
  w.int32(s.wins ?? 7).date(DAY).int32(s.maxCoins ?? 0).int32(s.multiDayGames ?? 0).int32(s.minCoins ?? 0);
  w.bool(s.newTemplatesOnByDefault ?? false).int32(s.playerId).bool(true).int32(9);
  w.string(s.ratingsJson === undefined ? null : s.ratingsJson).string('synthetic unknown text').u8(s.speed ?? 0);
  w.int32(s.templateRank ?? 3).string(s.templatesJson === undefined ? null : s.templatesJson).string(null);
  w.int32(s.votesUnlocked ?? 2);
}

/** A GetQuickmatchSettings result: the present flag, then the return record. */
export function writeQuickmatchSettingsReturn(w: Writer, s: SyntheticSettings, unlocked: SyntheticTemplateInfo[]): void {
  w.bool(true).bool(false).bool(true);
  writeSettings(w, s);
  writeList(w, unlocked, writeTemplateInfo);
}

export interface SyntheticVotingTemplate {
  templateId: number;
  votes: number;
  rank?: number | null;
  fixedRank?: boolean;
}

export interface SyntheticVote {
  playerId: number;
  templateId: number;
  votes: number;
}

function writeVote(w: Writer, v: SyntheticVote): void {
  w.int32(v.votes).int32(v.playerId).int32(v.templateId);
}

/** A GetQuickmatchTemplates result. */
export function writeQuickmatchTemplatesReturn(
  w: Writer,
  r: { info: SyntheticTemplateInfo[]; templates: SyntheticVotingTemplate[]; settings: SyntheticSettings | null; myVotes: SyntheticVote[] },
): void {
  w.bool(true);
  writeList(w, r.info, writeTemplateInfo);
  writeList(w, r.templates, (ww, t) => {
    ww.int32(t.votes).int32(0).date(DAY).bool(false).bool(false).bool(false).int32(0);
    if (t.rank === null || t.rank === undefined) ww.bool(false);
    else ww.bool(true).int32(t.rank);
    ww.bool(t.fixedRank ?? false).bool(false).int32(t.templateId);
  });
  if (r.settings === null) w.bool(false);
  else writeSettings(w.bool(true), r.settings);
  writeList(w, r.myVotes, writeVote);
}

/** A GetQuickmatchTemplateVotes result. */
export function writeTemplateVotesReturn(w: Writer, voters: Array<SyntheticPlayer & { votes: number }>, templateId: number): void {
  w.bool(true).bool(true).int32(voters.length);
  for (const v of voters) {
    w.int32(v.id).bool(true);
    writePlayer(w, v);
  }
  writeList(w, voters, (ww, v) => writeVote(ww, { playerId: v.id, templateId, votes: v.votes }));
}

/** A GetQuickmatchLeaderboards result. */
export function writeLeaderboardReturn(w: Writer, start: number, rows: Array<SyntheticPlayer & { rating: number }>, total: number): void {
  w.bool(true).int32(start);
  writeList(w, rows, (ww, r) => {
    ww.bool(true);
    writePlayer(ww, r);
    ww.int32(r.id).float64(r.rating);
  });
  w.int32(total);
}

/** A GetTemplateLengths result: template id → average minutes. */
export function writeTemplateLengthsReturn(w: Writer, lengths: Array<[number, number]>): void {
  w.bool(true).int32(lengths.length);
  for (const [id, minutes] of lengths) w.int32(id).float64(minutes);
}
