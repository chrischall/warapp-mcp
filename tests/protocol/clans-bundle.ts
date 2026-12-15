// A hand-written synthetic bundle carrying the classes the clan replies read (#639): Clan, ClanData, ClanForClient,
// PlayerMetadataForClan, ClanInfo, and the clan-war records (ClanWarInfo, GetClanWarReturn → ClanWarClan / ClanWar,
// GetClanWarGamesReturn → ClanWarGame), in the same *shape* as war.app's generated readers and with each record's
// fields read in the documented order and count (docs/WEB-PROTOCOL.md, "Clans"). Records the parser never reads (a
// war's timeslot, rewards, days) are stand-ins of one int. A clan-war game's players are PlayerInfo2 records, which
// MAIL_BUNDLE defines (load the two together). Every var, field name and value here is made up; nothing is taken from
// the real bundle. The writers below encode matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

const OPT_INT = 'a.Ua()?new Z(P.Ya(a)):new Z';
const OPT_DATE = 'a.Ua()?new Z(P.Td(a)):new Z';
const OPT_INTS = 'a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null';
const optList = (v: string, rec: string) => `${v}=a.Ua()?P.Sd(a,function(){return a.Ua()?${rec}.Ha(a,d,b):null}):null;`;
const stub = (name: string, v: string) => `W["${name}"]=${v};${v}.Ha=function(a){var b=new ${v};b.s=P.Ya(a);return b};`;

export const CLANS_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Kcl(){}function Kcd(){}function Kcf(){}function Kpm(){}function Kci(){}function Kwi(){}function Kwr(){}' +
    'function Kwc(){}function Kwa(){}function Kgr(){}function Kgm(){}function Kts(){}function Krk(){}function Kun(){}' +
    'function Kdy(){}function Kco(){}',
  'W["warlight.shared.Clan"]=Kcl;',
  `Kcl.Ha=function(a){var b=new Kcl;b.k0=P.Ya(a);b.k1=P.Ya(a);b.k2=P.Td(a);b.k3=P.Ya(a);b.k4=P.Ya(a);b.k5=P.Yc(a);b.k6=${OPT_INT};` +
    `b.k7=P.wc(a);b.k8=${OPT_DATE};b.k9=P.Ya(a);b.k10=P.wc(a);return b};`,
  'W["warlight.shared.ClanData"]=Kcd;',
  `Kcd.Ha=function(a){var b=new Kcd;b.d0=P.wc(a);b.d1=P.Ya(a);b.d2=P.Ya(a);b.d3=P.wc(a);b.d4=${OPT_INTS};` +
    'b.d5=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.wc(a)}):null;b.d6=P.wc(a);return b};',
  'W["warlight.shared.PlayerMetadataForClan"]=Kpm;',
  'Kpm.Ha=function(a){var b=new Kpm;b.m0=P.Yc(a);b.m1=P.uy(a);b.m2=P.Yc(a);b.m3=P.Ya(a);b.m4=P.wc(a);b.m5=P.Ya(a);b.m6=P.Ya(a);return b};',
  'W["warlight.shared.ClanForClient"]=Kcf;',
  'Kcf.Ha=function(a,b,d){null==d&&(d=245);var e=new Kcf;e.f0=a.Ua()?Kcl.Ha(a,e,d):null;e.f1=a.Ua()?Kcd.Ha(a,e,d):null;' +
    `e.f2=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;e.f3=${OPT_INTS};e.f4=${OPT_INTS};` +
    'e.f5=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Kpm.Ha(a,e,d):null}):null;return e};',
  'W["warlight.shared.ClanInfo"]=Kci;',
  'Kci.Ha=function(a,b,d){null==d&&(d=245);var e=new Kci;e.i0=a.Ua()?Kcl.Ha(a,e,d):null;e.i1=P.Ya(a);return e};',
  'W["warlight.shared.clanwars.ClanWarInfo"]=Kwi;',
  `Kwi.Ha=function(a){var b=new Kwi;b.w0=P.Td(a);b.w1=P.Ya(a);b.w2=P.Ya(a);b.w3=${OPT_INT};b.w4=P.wc(a);b.w5=${OPT_INT};return b};`,
  stub('warlight.shared.ClanTestColor', 'Kco'),
  'W["warlight.shared.clanwars.ClanWarClan"]=Kwc;',
  'Kwc.Ha=function(a,b,d){var e=new Kwc;e.c0=P.Ya(a);e.c1=P.Ya(a);e.c2=a.Ua()?Kco.Ha(a,e,d):null;e.c3=P.Ya(a);e.c4=P.Ya(a);' +
    `e.c5=P.ak(a);e.c6=P.Ya(a);e.c7=P.ak(a);e.c8=${OPT_INT};e.c9=${OPT_INT};e.c10=P.wc(a);e.c11=P.ak(a);return e};`,
  'W["warlight.shared.clanwars.ClanWar"]=Kwa;',
  `Kwa.Ha=function(a){var b=new Kwa;b.a0=P.Td(a);b.a1=P.Ya(a);b.a2=${OPT_DATE};b.a3=P.Ya(a);b.a4=P.Td(a);b.a5=P.wc(a);` +
    'b.a6=P.Yc(a);b.a7=P.Ya(a);return b};',
  stub('warlight.shared.clanwars.GetClanWarTimeslotReturn', 'Kts'),
  stub('warlight.shared.clanwars.ClanWarFinalRankInfo', 'Krk'),
  stub('warlight.shared.clanwars.ClanWarUnclaimedInSeasonReward', 'Kun'),
  stub('warlight.shared.clanwars.ClanWarDay', 'Kdy'),
  'W["warlight.shared.clanwars.GetClanWarReturn"]=Kwr;',
  'Kwr.Ha=function(a,b,d){null==d&&(d=245);return Kwr.rd(a,d)};',
  'Kwr.rd=function(a,b){var d=new Kwr;d.r0=a.Ua()?Kts.Ha(a,d,b):null;' +
    optList('d.r1', 'Kwc') +
    optList('d.r2', 'Kcl') +
    'd.r3=P.Td(a);d.r4=P.Td(a);' +
    optList('d.r5', 'Krk') +
    optList('d.r6', 'Kun') +
    'd.r7=a.Ua()?Kwa.Ha(a,d,b):null;return d};',
  'W["warlight.shared.clanwars.ClanWarGame"]=Kgm;',
  `Kgm.Ha=function(a){var b=new Kgm;b.g0=${OPT_INT};b.g1=P.Ya(a);b.g2=P.wc(a);b.g3=${OPT_INT};b.g4=P.Ya(a);b.g5=P.Ya(a);` +
    `b.g6=P.Ya(a);b.g7=${OPT_INT};return b};`,
  'W["warlight.shared.clanwars.GetClanWarGamesReturn"]=Kgr;',
  'Kgr.Ha=function(a,b,d){null==d&&(d=245);return Kgr.rd(a,d)};',
  'Kgr.rd=function(a,b){var d=new Kgr;' +
    optList('d.q0', 'Kdy') +
    optList('d.q1', 'Kgm') +
    'd.q2=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Mpi.Ha(a,d,b):null}):null;' +
    'd.q3=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.wc(a)}):null;d.q4=P.Ya(a);return d};',
].join('\n');

const DAY = new Date(Date.UTC(2026, 10, 1, 12, 0, 0));

export interface SyntheticClan {
  id: number;
  name: string;
  creator?: number;
  /** Open to join until this time; absent: closed. */
  openUntil?: Date;
}

export function writeClan(w: Writer, c: SyntheticClan): void {
  w.int32(1).int32(c.creator ?? 100).date(DAY).int32(0).int32(c.id).bool(false).bool(false).string(c.name);
  if (c.openUntil) w.bool(true).date(c.openUntil);
  else w.bool(false);
  w.int32(9).string('{"Rating":1}');
}

function writeOptInts(w: Writer, ids: number[]): void {
  w.bool(true).int32(ids.length);
  for (const id of ids) w.int32(id);
}

function writeOptList<T>(w: Writer, items: T[] | null, each: (w: Writer, t: T) => void): void {
  if (items === null) {
    w.bool(false);
    return;
  }
  w.bool(true).int32(items.length);
  for (const t of items) each(w.bool(true), t);
}

/** A GetClans result: the present flag, then the list of clans (each with its present flag). */
export function writeGetClansReturn(w: Writer, clans: SyntheticClan[] | null): void {
  w.bool(true);
  if (clans === null) w.int32(-1);
  else {
    w.int32(clans.length);
    for (const c of clans) writeClan(w.bool(true), c);
  }
}

/** A GetOpenClans result: a list of ClanInfo (the clan, then its member count). */
export function writeGetOpenClansReturn(w: Writer, clans: Array<SyntheticClan & { members: number }>): void {
  w.bool(true).int32(clans.length);
  for (const c of clans) {
    w.bool(true).bool(true);
    writeClan(w, c);
    w.int32(c.members);
  }
}

export interface SyntheticMember {
  id: number;
  name: string;
  level?: number;
  /** The member's last-seen time (ms ago): reported only as the `online` flag. */
  lastSeenMs?: number;
  title?: string;
}

export interface SyntheticClanPage {
  clan: SyntheticClan;
  tagline?: string;
  bio?: string;
  link?: string;
  members: SyntheticMember[];
  managers?: number[];
  invited?: number[];
  warRanks?: Array<[number, number]>;
}

/** A GetClan result: the present flag, then a ClanForClient. */
export function writeGetClanReturn(w: Writer, page: SyntheticClanPage | null): void {
  if (page === null) {
    w.bool(false);
    return;
  }
  w.bool(true);
  writeClan(w.bool(true), page.clan);
  w.bool(true).string(page.bio ?? 'A synthetic bio').int32(page.clan.id).int32(0).string(page.link ?? '');
  writeOptInts(w, page.managers ?? []);
  const titled = page.members.filter((m) => m.title !== undefined);
  w.bool(true).int32(titled.length);
  for (const m of titled) w.int32(m.id).string(m.title!);
  w.string(page.tagline ?? 'A synthetic tagline');
  const ranks = page.warRanks ?? [];
  w.bool(true).int32(ranks.length);
  for (const [season, rank] of ranks) w.int32(season).int32(rank);
  writeOptInts(w, page.invited ?? []);
  writeOptInts(w, page.members.map((m) => m.id));
  w.bool(true).int32(page.members.length);
  for (const m of page.members) {
    w.int32(m.id).bool(true);
    w.bool(false).float64(m.lastSeenMs ?? 3_600_000).bool(true).int32(m.level ?? 30).string(m.name).int32(4).int32(5);
  }
}

export interface SyntheticSeason {
  id: number;
  winner?: { clanId: number; name: string };
}

/** A GetClanWars result: a list of ClanWarInfo. */
export function writeGetClanWarsReturn(w: Writer, seasons: SyntheticSeason[]): void {
  w.bool(true).int32(seasons.length);
  for (const s of seasons) {
    w.bool(true).date(DAY).int32(1).int32(s.id);
    if (s.winner) w.bool(true).int32(3).string(s.winner.name).bool(true).int32(s.winner.clanId);
    else w.bool(false).string(null).bool(false);
  }
}

export interface SyntheticStanding {
  clanId: number;
  pointsBefore: number;
  pointsToday: number;
  winsToday?: number;
  participants?: number;
  finalRank?: number;
}

/** A GetClanWar result: the present flag, then a GetClanWarReturn. */
export function writeGetClanWarReturn(
  w: Writer,
  war: { id: number; ended?: Date; standings: SyntheticStanding[]; clans: SyntheticClan[] } | null,
): void {
  if (war === null) {
    w.bool(false);
    return;
  }
  w.bool(true);
  w.bool(true).int32(1); // the timeslot stand-in
  writeOptList(w, war.standings, (x, s) => {
    x.int32(s.clanId).int32(war.id).bool(true).int32(7).int32(2).int32(s.participants ?? 6).float64(s.pointsToday);
    x.int32(s.winsToday ?? 4).float64(1.5);
    if (s.finalRank === undefined) x.bool(false);
    else x.bool(true).int32(s.finalRank);
    x.bool(false).string('{}').float64(s.pointsBefore);
  });
  writeOptList(w, war.clans, (x, c) => writeClan(x, c));
  w.date(DAY).date(DAY);
  writeOptList(w, [], () => {});
  writeOptList(w, [], () => {});
  w.bool(true).date(DAY).int32(0);
  if (war.ended) w.bool(true).date(war.ended);
  else w.bool(false);
  w.int32(war.id).date(DAY).string('{"MapID":1}').bool(false).int32(2);
}

export interface SyntheticWarGame {
  id: number;
  gameId?: number;
  day?: number;
  template: number;
  /** Clan id → player ids, as the game's JSON names them. */
  sides: Record<string, number[]>;
  winner?: number;
}

/** A GetClanWarGames result: the present flag, then a GetClanWarGamesReturn. */
export function writeGetClanWarGamesReturn(
  w: Writer,
  page: { games: SyntheticWarGame[]; players: Array<{ id: number; name: string }>; templates: Array<[number, string]>; total: number },
): void {
  w.bool(true);
  writeOptList(w, [1], (x) => x.int32(0)); // the days stand-in
  writeOptList(w, page.games, (x, g) => {
    if (g.gameId === undefined) x.bool(false);
    else x.bool(true).int32(g.gameId);
    const json = JSON.stringify(Object.fromEntries(Object.entries(g.sides).map(([k, ids]) => [k, { Players: ids, Num: ids.length }])));
    x.int32(g.id).string(json);
    if (g.day === undefined) x.bool(false);
    else x.bool(true).int32(g.day);
    x.int32(0).int32(g.template).int32(0);
    if (g.winner === undefined) x.bool(false);
    else x.bool(true).int32(g.winner);
  });
  w.bool(true).int32(page.players.length);
  for (const p of page.players) {
    // PlayerInfo2 as MAIL_BUNDLE reads it: an optional int, an optional clan stub, a bool, an int, the name, three ints.
    w.int32(p.id).bool(true).bool(false).bool(true).string('Hidden Clan Stub').bool(true).int32(55).string(p.name).int32(1).int32(2).int32(3);
  }
  w.bool(true).int32(page.templates.length);
  for (const [id, name] of page.templates) w.int32(id).string(name);
  w.int32(page.total);
}
