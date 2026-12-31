// A hand-written synthetic bundle carrying the classes the tournament replies read (#636): TournamentInfo (with its
// coin structure), MyTournamentsReturn, GetTournamentDetailsReturn → Tournament → TournamentPlayer, TournamentGame →
// TournamentGameInfo, TournamentSettings (its own seven fields, then the 59 of the settings base), Toasts, and
// GetFavoriteTournamentsReturn — in the same *shape* as war.app's generated readers, with fields read in the documented
// order (docs/WEB-PROTOCOL.md, "Tournaments"). It leans on MY_GAMES_BUNDLE (GameInfoSettings, `Sx`), CHAT_BUNDLE
// (GameMessage, `Gmg`) and MAIL_BUNDLE (PlayerInfo2, `Mpi`), so load it after them. Every var, field name and value
// here is made up; nothing is taken from the real bundle. The writers encode matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';
import { writeSettings, type SyntheticSettings } from './my-games-bundle.js';

const base59 = [
  // 0..4 bools, 5 army cap (optional float), 6 auto boot, 7 bool, 8 banking (optional int), 9 int, 10..12 bools
  'b.h0=P.Yc(a);b.h1=P.Yc(a);b.h2=P.Yc(a);b.h3=P.Yc(a);b.h4=P.Yc(a);b.h5=a.Ua()?new uc(P.ak(a)):new uc;b.h6=P.uy(a);',
  'b.h7=P.Yc(a);b.h8=a.Ua()?new Z(P.Ya(a)):new Z;b.h9=P.Ya(a);b.i0=P.Yc(a);b.i1=P.Yc(a);b.i2=P.Yc(a);',
  // 13 cards (an optional dict of card id → optional record), 14 int, 15 entry fee, 16 commanders, 17/18 optional ints, 19 scenario
  'b.i3=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Tcg.Ha(a,b,d):null}):null;b.i4=P.Ya(a);b.i5=P.Ya(a);',
  'b.i6=P.Yc(a);b.i7=a.Ua()?new Z(P.Ya(a)):new Z;b.i8=a.Ua()?new Z(P.Ya(a)):new Z;b.i9=a.Ua()?Tcs.Ha(a,b,d):null;',
  // 20 defence kill rate, 21 direct boot, 22 distribution, 23 int, 24 fog (byte), 25 int, 26 initial bank, 27..29 ints, 30 bool, 31 int
  'b.j0=P.ak(a);b.j1=P.uy(a);b.j2=P.Ya(a);b.j3=P.Ya(a);b.j4=P.uq(a);b.j5=P.Ya(a);b.j6=P.uy(a);b.j7=P.Ya(a);b.j8=P.Ya(a);',
  'b.j9=P.Ya(a);b.k0=P.Yc(a);b.k1=P.Ya(a);',
  // 32 local deployments, 33 luck, 34 map id, 35 max cards, 36 min army bonus, 37 mods (optional dict), 38 move order (byte)
  'b.k2=P.Yc(a);b.k3=P.ak(a);b.k4=P.Ya(a);b.k5=P.Ya(a);b.k6=P.Ya(a);',
  'b.k7=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Tmg.Ha(a,b,d):null}):null;b.k8=P.uq(a);',
  // 39 multi-attack, 40 name, 41 optional int, 42 no split, 43/44 ints, 45 offence kill rate, 46 one army stands guard
  'b.k9=P.Yc(a);b.l0=P.wc(a);b.l1=a.Ua()?new Z(P.Ya(a)):new Z;b.l2=P.Yc(a);b.l3=P.Ya(a);b.l4=P.Ya(a);b.l5=P.ak(a);b.l6=P.Yc(a);',
  // 47 prerequisites (optional list), 48 overridden bonuses (optional dict), 49 personal message, 50 private messaging,
  // 51 bool, 52 ranked, 53 real time, 54 rounding (byte), 55 bool, 56..58 ints
  'b.l7=a.Ua()?P.Sd(a,function(){return a.Ua()?Tos.Ha(a,b,d):null}):null;',
  'b.l8=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;b.l9=P.wc(a);b.m0=P.Yc(a);b.m1=P.Yc(a);',
  'b.m2=P.Yc(a);b.m3=P.Yc(a);b.m4=P.uq(a);b.m5=P.Yc(a);b.m6=P.Ya(a);b.m7=P.Ya(a);b.m8=P.Ya(a)',
].join('');

export const TOURNAMENTS_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Tti(){}function Tcc(){}function Tmy(){}function Tdr(){}function Tto(){}function Ttn(){}function Ttp(){}',
  'function Ttg(){}function Tgi(){}function Tts(){}function Tfv(){}function Tcg(){}function Tcs(){}function Tmg(){}function Tos(){}',
  'W["warlight.shared.CardGame"]=Tcg;Tcg.Ha=function(a){var e=new Tcg;e.v=P.Ya(a);return e};',
  'W["warlight.shared.CustomScenario"]=Tcs;Tcs.Ha=function(a){var e=new Tcs;e.v=P.Ya(a);return e};',
  'W["warlight.shared.mods.ModGame"]=Tmg;Tmg.Ha=function(a){var e=new Tmg;e.v=P.Ya(a);return e};',
  'W["warlight.shared.OpenSeatPrerequisite"]=Tos;Tos.Ha=function(a){var e=new Tos;e.v=P.Ya(a);return e};',
  // TournamentCoinStructure: creation cost, entry fee, an optional int, the prizes (place → coins), an optional version.
  'W["warlight.shared.TournamentCoinStructure"]=Tcc;',
  'Tcc.Ha=function(a){var e=new Tcc;e.c0=P.Ya(a);e.c1=P.Ya(a);e.c2=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'e.c3=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;e.c4=a.Ua()?new Z(P.Z5(a)):new Z;return e};',
  // TournamentInfo: 22 fields.
  'W["warlight.shared.TournamentInfo"]=Tti;',
  'Tti.Ha=function(a,b,d){null==d&&(d=246);var e=new Tti;e.t0=P.uy(a);e.t1=P.Yc(a);e.t2=a.Ua()?Tcc.Ha(a,e,d):null;' +
    'e.t3=a.Ua()?new Z(P.Ya(a)):new Z;e.t4=a.Ua()?Mpi.Ha(a,e,d):null;e.t5=P.uy(a);e.t6=P.uq(a);e.t7=P.Yc(a);e.t8=P.Ya(a);' +
    'e.t9=P.Ya(a);e.u0=P.wc(a);e.u1=P.Ya(a);e.u2=P.Ya(a);e.u3=a.Ua()?new Z(P.Ya(a)):new Z;e.u4=P.Yc(a);' +
    'e.u5=a.Ua()?new Z(P.Td(a)):new Z;e.u6=a.Ua()?Sx.Ha(a,e,d):null;e.u7=P.uq(a);e.u8=P.Ya(a);e.u9=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'e.v0=P.Ya(a);e.v1=P.uq(a);return e};',
  'W["warlight.shared.MyTournamentsReturn"]=Tmy;',
  'Tmy.Ha=function(a,b,d){null==d&&(d=246);var e=new Tmy;e.m0=P.Ya(a);' +
    'e.m1=a.Ua()?P.Sd(a,function(){return a.Ua()?Tti.Ha(a,e,d):null}):null;e.m2=P.Td(a);' +
    'e.m3=a.Ua()?P.Sd(a,function(){return a.Ua()?Tti.Ha(a,e,d):null}):null;return e};',
  'W["warlight.shared.Toasts"]=Tto;',
  'Tto.Ha=function(a,b,d){var e=new Tto;e.o0=P.Ya(a);e.o1=P.Ya(a);e.o2=P.Ya(a);e.o3=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null;return e};',
  // TournamentPlayer: 12 fields.
  'W["warlight.shared.TournamentPlayer"]=Ttp;',
  'Ttp.Ha=function(a,b,d){var e=new Ttp;e.p0=a.Ua()?new Z(P.Ya(a)):new Z;e.p1=P.Yc(a);e.p2=P.wc(a);e.p3=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'e.p4=a.Ua()?Mpi.Ha(a,e,d):null;e.p5=P.Ya(a);e.p6=P.Ya(a);e.p7=P.Yc(a);e.p8=P.Ya(a);e.p9=P.Ya(a);e.q0=P.Ya(a);' +
    'e.q1=a.Ua()?new Z(P.Ya(a)):new Z;return e};',
  'W["warlight.shared.TournamentGameInfo"]=Tgi;',
  'Tgi.Ha=function(a,b,d){var e=new Tgi;e.g0=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.uq(a)}):null;e.g1=P.Ya(a);return e};',
  'W["warlight.shared.TournamentGame"]=Ttg;',
  'Ttg.Ha=function(a,b,d){var e=new Ttg;e.n0=a.Ua()?new Z(P.Ya(a)):new Z;e.n1=a.Ua()?new Z(P.Ya(a)):new Z;e.n2=a.Ua()?Tgi.Ha(a,e,d):null;' +
    'e.n3=P.Ya(a);e.n4=P.Yc(a);e.n5=P.Ya(a);e.n6=P.Ya(a);e.n7=P.Ya(a);return e};',
  // TournamentSettings: a type tag (4), a date, the host, the number of random teams (246), a string, the creator (optional PlayerInfo2), the template id (optional), the
  // template name, then the settings base.
  'W["warlight.shared.TournamentSettings"]=Tts;',
  `Tts.Ha=function(a,c,d){if(4!=P.uq(a))throw Error("type");var b=new Tts;b.s0=P.Td(a);b.s1=P.Ya(a);b.sn=P.Ya(a);b.s2=P.wc(a);b.s3=a.Ua()?Mpi.Ha(a,b,d):null;b.s4=a.Ua()?new Z(P.Ya(a)):new Z;b.s5=P.wc(a);${base59};return b};`,
  // Tournament: 24 fields.
  'W["warlight.shared.Tournament"]=Ttn;',
  'Ttn.Ha=function(a,b,d){null==d&&(d=246);var e=new Ttn;e.a0=P.wc(a);e.a1=P.wc(a);e.a2=P.Yc(a);e.a3=P.Ya(a);' +
    'e.a4=a.Ua()?P.Sd(a,function(){return a.Ua()?Ttg.Ha(a,e,d):null}):null;e.a5=P.Ya(a);e.a6=P.wc(a);e.a7=P.Ya(a);e.a8=P.Yc(a);' +
    'e.a9=P.uq(a);e.b0=P.Ya(a);e.b1=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Ttp.Ha(a,e,d):null}):null;' +
    'e.b2=P.wc(a);e.b3=P.wc(a);e.b4=P.Ya(a);e.b5=P.Td(a);e.b6=a.Ua()?Tts.Ha(a,e,d):null;e.b7=a.Ua()?new Z(P.Td(a)):new Z;' +
    'e.b8=P.uq(a);e.b9=P.Ya(a);e.c0=a.Ua()?new Z(P.Ya(a)):new Z;e.c1=P.uq(a);e.c2=P.Ya(a);e.c3=a.Ua()?new Z(P.Z5(a)):new Z;return e};',
  'W["warlight.shared.GetTournamentDetailsReturn"]=Tdr;',
  'Tdr.Ha=function(a,b,d){null==d&&(d=246);var e=new Tdr;e.d0=a.Ua()?P.Sd(a,function(){return a.Ua()?Gmg.Ha(a,e,d):null}):null;' +
    'e.d1=a.Ua()?Tto.Ha(a,e,d):null;e.d2=a.Ua()?Ttn.Ha(a,e,d):null;return e};',
  'W["warlight.shared.GetFavoriteTournamentsReturn"]=Tfv;',
  'Tfv.Ha=function(a){var e=new Tfv;e.f0=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.wc(a)}):null;' +
    'e.f1=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null;' +
    'e.f2=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;return e};',
].join('\n');

const optInt = (w: Writer, v: number | null | undefined) => (v === null || v === undefined ? w.bool(false) : w.bool(true).int32(v));

/** A PlayerInfo2 as MAIL_BUNDLE reads it (no present flag): an optional int, an optional clan, a bool, an int, the name, three ints. */
function writePlayerInfo2(w: Writer, name: string, clan: string | null = 'Synthetic Clan'): void {
  w.bool(false);
  if (clan === null) w.bool(false);
  else w.bool(true).string(clan);
  w.bool(false).int32(0).string(name).int32(0).int32(0).int32(0);
}

/** One synthetic TournamentInfo. */
export interface SyntheticTournamentInfo {
  id: number;
  name: string;
  /** 0 single elimination, 1 double, 2 round robin, 3 cup. */
  type?: number;
  /** 0 not started, 1 in progress, 2 finished, 3 cancelled. */
  state?: number;
  creator?: string | null;
  autoBootMs?: number;
  directBootMs?: number;
  realTime?: boolean;
  unreadChat?: boolean;
  mapId?: number;
  joined?: number;
  perGame?: number;
  teamSize?: number;
  rounds?: number | null;
  /** My TournamentPlayerState (0 invited, 1 joined, 2 declined, 3 removed); absent: not in it. */
  myState?: number;
  startsAt?: Date | null;
  settings?: SyntheticSettings | null;
  /** The entry fee in coins: a coin structure is written only when set. */
  entryFee?: number;
}

export function writeTournamentInfo(w: Writer, t: SyntheticTournamentInfo): void {
  w.float64(t.autoBootMs ?? 345_600_000).bool(t.unreadChat ?? false);
  if (t.entryFee === undefined) w.bool(false);
  else w.bool(true).int32(10).int32(t.entryFee).bool(false).bool(true).list([[1, 50]], (ww, [k, v]) => ww.int32(k!).int32(v!)).bool(false);
  optInt(w, 4);
  if (t.creator === undefined || t.creator === null) w.bool(false);
  else writePlayerInfo2(w.bool(true), t.creator);
  w.float64(t.directBootMs ?? 259_200_000).u8(0).bool(false).int32(t.mapId ?? 39905).int32(0).string(t.name);
  w.int32(t.joined ?? 3).int32(t.perGame ?? 2);
  optInt(w, t.myState);
  w.bool(t.realTime ?? false);
  if (t.startsAt === undefined || t.startsAt === null) w.bool(false);
  else w.bool(true).date(t.startsAt);
  if (t.settings === null) w.bool(false);
  else writeSettings(w.bool(true), t.settings ?? {});
  w.u8(t.state ?? 0).int32(t.teamSize ?? 1);
  optInt(w, t.rounds === undefined ? 3 : t.rounds);
  w.int32(t.id).u8(t.type ?? 0);
}

const infoList = (w: Writer, list: Array<SyntheticTournamentInfo | null> | null) => {
  if (list === null) w.bool(false);
  else w.bool(true).list(list, (ww, t) => (t === null ? ww.bool(false) : writeTournamentInfo(ww.bool(true), t)));
};

/** GetOpenTournaments' result: the present flag (the list's own), then the list. */
export function writeOpenTournamentsReturn(w: Writer, list: Array<SyntheticTournamentInfo | null> | null): void {
  infoList(w, list);
}

/** GetMyTournaments' result: the present flag, then MyTournamentsReturn (total, open list, date, my list). */
export function writeMyTournamentsReturn(w: Writer, mine: SyntheticTournamentInfo[] | null, open: SyntheticTournamentInfo[] | null = []): void {
  w.bool(true).int32(mine?.length ?? 0);
  infoList(w, open);
  w.date(new Date(Date.UTC(2026, 10, 28, 12, 0, 0)));
  infoList(w, mine);
}

/** One player of a tournament. */
export interface SyntheticTournamentPlayer {
  id: number;
  name: string;
  /** 0 invited, 1 joined, 2 declined, 3 removed. */
  state: number;
  team?: number;
  clan?: string | null;
}

/** One game of a tournament. */
export interface SyntheticTournamentGame {
  id: number;
  gameId?: number | null;
  bye?: number | null;
  /** The players in it (in-game id → GamePlayerState byte), and the game's state. */
  players?: Array<[number, number]> | null;
  gameState?: number;
}

/** A synthetic Tournament (GetTournamentDetails' third field). */
export interface SyntheticTournament {
  id: number;
  name: string;
  type?: number;
  state?: number;
  teamSize?: number;
  /** Teams per game (single/double elimination), teams in all (round robin), teams per group (cup). */
  perGame?: number;
  rounds?: number | null;
  groups?: number;
  host?: number;
  creator?: string | null;
  templateId?: number | null;
  templateName?: string;
  players?: SyntheticTournamentPlayer[] | null;
  games?: SyntheticTournamentGame[] | null;
  cancelReason?: string | null;
  startsAt?: Date | null;
  autoBootMs?: number;
  directBootMs?: number;
  bankingBootMs?: number | null;
  realTime?: boolean;
  entryFee?: number;
  /** Mod ids (a mod dict entry each). */
  mods?: number[];
  /** Card ids in play. */
  cards?: number[];
  mapId?: number;
  description?: string;
  ranked?: boolean;
  commanders?: boolean;
  localDeployments?: boolean;
  multiAttack?: boolean;
  luck?: number;
  /** Absent: no settings record. */
  noSettings?: boolean;
  /** Chat messages carried with the details (written as GameMessage via CHAT_BUNDLE's writer by the caller). */
}

function writeTournamentSettings(w: Writer, t: SyntheticTournament): void {
  // The settings type tag (4: TournamentSettings), then its own fields.
  w.u8(4).date(new Date(Date.UTC(2026, 10, 1))).int32(t.host ?? 111111).int32(0).string('');
  if (t.creator === undefined || t.creator === null) w.bool(false);
  else writePlayerInfo2(w.bool(true), t.creator);
  optInt(w, t.templateId === undefined ? 1234 : t.templateId);
  w.string(t.templateName ?? 'Synthetic Template');
  // base 0..12
  w.bool(false).bool(false).bool(false).bool(false).bool(false).bool(false).float64(t.autoBootMs ?? 345_600_000).bool(true);
  optInt(w, t.bankingBootMs ?? null);
  w.int32(0).bool(false).bool(false).bool(false);
  // 13 cards
  const cards = t.cards ?? [];
  if (!cards.length) w.bool(false);
  else w.bool(true).list(cards, (ww, c) => ww.int32(c).bool(true).int32(c));
  w.int32(0).int32(t.entryFee ?? 0).bool(t.commanders ?? false);
  optInt(w, null);
  optInt(w, null);
  w.bool(false); // 19 scenario
  w.float64(0.7).float64(t.directBootMs ?? 259_200_000).int32(0).int32(0).u8(1).int32(0).float64(0).int32(0).int32(0).int32(0).bool(false).int32(0);
  w.bool(t.localDeployments ?? false).float64(t.luck ?? 0).int32(t.mapId ?? 39905).int32(3).int32(5);
  const mods = t.mods ?? [];
  if (!mods.length) w.bool(false);
  else w.bool(true).list(mods, (ww, m) => ww.int32(m).bool(true).int32(m));
  w.u8(1).bool(t.multiAttack ?? false).string(t.name);
  optInt(w, null);
  w.bool(false).int32(1).int32(0).float64(0.6).bool(true);
  w.bool(false).bool(false).string(t.description ?? '').bool(true).bool(false).bool(t.ranked ?? true).bool(t.realTime ?? false).u8(1);
  w.bool(false).int32(0).int32(0).int32(0);
}

function writeTournamentPlayer(w: Writer, p: SyntheticTournamentPlayer, tournamentId: number): void {
  w.bool(false).bool(false).string('0');
  optInt(w, null);
  writePlayerInfo2(w.bool(true), p.name, p.clan === undefined ? 'Hidden Clan' : p.clan);
  w.int32(p.id).int32(0).bool(false).int32(p.state).int32(p.team ?? -1).int32(tournamentId);
  optInt(w, null);
}

function writeTournamentGame(w: Writer, g: SyntheticTournamentGame, tournamentId: number): void {
  optInt(w, g.bye ?? null);
  optInt(w, g.gameId === undefined ? 4_000_000 + g.id : g.gameId);
  if (g.players === null) w.bool(false);
  else {
    w.bool(true);
    const ps = g.players ?? [];
    w.bool(true).list(ps, (ww, [id, st]) => ww.int32(id).u8(st));
    w.int32(g.gameState ?? 3);
  }
  w.int32(g.id).bool(false).int32(1).int32(0).int32(tournamentId);
}

export function writeTournament(w: Writer, t: SyntheticTournament): void {
  w.string('').string(t.cancelReason ?? null).bool(false).int32(0);
  if (t.games === null) w.bool(false);
  else w.bool(true).list(t.games ?? [], (ww, g) => writeTournamentGame(ww.bool(true), g, t.id));
  w.int32(t.groups ?? 0).string('0').int32(t.id).bool(false).u8(1).int32(t.perGame ?? 2);
  if (t.players === null) w.bool(false);
  else w.bool(true).list(t.players ?? [], (ww, p) => writeTournamentPlayer(ww.int32(p.id).bool(true), p, t.id));
  w.string('').string('').int32(0).date(new Date(Date.UTC(2026, 10, 28, 12, 0, 0)));
  if (t.noSettings) w.bool(false);
  else writeTournamentSettings(w.bool(true), t);
  if (t.startsAt === undefined || t.startsAt === null) w.bool(false);
  else w.bool(true).date(t.startsAt);
  w.u8(t.state ?? 0).int32(t.teamSize ?? 1);
  optInt(w, t.rounds === undefined ? 3 : t.rounds);
  w.u8(t.type ?? 0).int32(0).bool(false);
}

/**
 * GetTournamentDetails' result: the present flag, then the return record — an optional list of messages (each written by
 * `writeMessage`), optional toasts (absent), the optional tournament.
 */
export function writeTournamentDetailsReturn(
  w: Writer,
  t: SyntheticTournament | null,
  messages: Array<(w: Writer) => void> = [],
): void {
  w.bool(true);
  if (!messages.length) w.bool(false);
  else w.bool(true).list(messages, (ww, m) => m(ww.bool(true)));
  w.bool(false);
  if (t === null) w.bool(false);
  else writeTournament(w.bool(true), t);
}

/** GetFavoriteTournaments' result: the present flag, then the candidates (id → name), the favourites, my placings. */
export function writeFavoritesReturn(w: Writer, names: Array<[number, string]>, favorites: number[], placed: Array<[number, number]> = []): void {
  w.bool(true);
  w.bool(true).list(names, (ww, [id, n]) => ww.int32(id).string(n));
  w.bool(true).list(favorites, (ww, id) => ww.int32(id));
  w.bool(true).list(placed, (ww, [id, p]) => ww.int32(id).int32(p));
}
