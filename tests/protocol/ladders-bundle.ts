// A hand-written synthetic bundle carrying the classes the ladder replies read (#637), in the same *shape* as
// war.app's generated readers, with the fields read in the documented order (docs/WEB-PROTOCOL.md, Ladders). Every
// var, field name and value here is made up; nothing is taken from the real bundle. The `write…` helpers encode
// matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

const LP = 'a.Ua()?Lp.Ha(a,d,b):null';
const LP_LIST = `a.Ua()?P.Sd(a,function(){return ${LP}}):null`;
const PLAYERS = 'a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Lq2.Ha(a,d,b):null}):null';
const GAMES = 'a.Ua()?P.Sd(a,function(){return a.Ua()?Lgi.Ha(a,d,b):null}):null';
const SEASON = 'a.Ua()?Lse.Ha(a,d,b):null';

export const LADDERS_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Lse(){}function Lp(){}function Lst(){}function Lq2(){}function Lqc(){}function Lgi(){}function Lgm(){}function Lgp(){}',
  'function Lsr(){}function L1r(){}function Lpr(){}function Lgr(){}function Lyr(){}function Lnw(){}function Lhi(){}',
  'function Len(){}function Llg(){}function Lss(){}',
  'W["warlight.shared.EnumSerialization_LadderEnum"]=Len;Len.Ha=function(a){return P.Ya(a)};',
  'W["warlight.shared.EnumSerialization_LadderLeague"]=Llg;Llg.Ha=function(a){return P.uq(a)};',
  'W["warlight.shared.EnumSerialization_LadderSeasonState"]=Lss;Lss.Ha=function(a){return P.Ya(a)};',
  'W["warlight.shared.LadderSeason"]=Lse;Lse.Ha=function(a,b,d){null==d&&(d=244);return Lse.rd(a,d)};',
  'Lse.rd=function(a,b){var d=new Lse;d.s0=P.Ya(a);d.s1=Len.Ha(a,b);d.s2=P.wc(a);d.s3=P.Ya(a);d.s4=Lss.Ha(a,b);d.s5=P.Ya(a);return d};',
  'W["warlight.shared.LadderPlayer"]=Lp;Lp.Ha=function(a,b,d){null==d&&(d=244);return Lp.rd(a,d)};',
  'Lp.rd=function(a,b){var d=new Lp;d.p0=Llg.Ha(a,b);d.p1=P.Ya(a);d.p2=P.ak(a);d.p3=P.Ya(a);d.p4=Llg.Ha(a,b);' +
    'd.p5=P.Ya(a);d.p6=P.ak(a);d.p7=a.Ua()?new Z(P.Td(a)):new Z;d.p8=P.Td(a);d.p9=P.Ya(a);d.q0=P.Ya(a);' +
    'd.q1=P.wc(a);d.q2=P.Ya(a);d.q3=P.Yc(a);d.q4=a.Ua()?new Z(P.Ya(a)):new Z;return d};',
  'W["warlight.shared.LadderStat"]=Lst;Lst.Ha=function(a,b,d){null==d&&(d=244);return Lst.rd(a,d)};',
  `Lst.rd=function(a,b){var d=new Lst;d.t0=Len.Ha(a,b);d.t1=${LP};d.t2=P.Ya(a);return d};`,
  'W["warlight.shared.PlayerInfo2"]=Lq2;Lq2.Ha=function(a,b,d){null==d&&(d=244);return Lq2.rd(a,d)};',
  // The same byte layout as the mail mini-bundle's PlayerInfo2, which shares the harness's bundle.
  'Lq2.rd=function(a,b){var d=new Lq2;d.i0=a.Ua()?P.Ya(a):null;d.i1=a.Ua()?Lqc.Ha(a,d,b):null;d.i2=P.Yc(a);' +
    'd.i3=P.Ya(a);d.i4=P.wc(a);d.i5=P.Ya(a);d.i6=P.Ya(a);d.i7=P.Ya(a);return d};',
  'W["warlight.shared.LadderTestClan"]=Lqc;Lqc.Ha=function(a,b,d){var e=new Lqc;e.c2=P.wc(a);return e};',
  'W["warlight.shared.LadderGameInfo"]=Lgi;Lgi.Ha=function(a,b,d){null==d&&(d=244);return Lgi.rd(a,d)};',
  'Lgi.rd=function(a,b){var d=new Lgi;d.g0=a.Ua()?Lgm.Ha(a,d,b):null;d.g1=a.Ua()?P.Sd(a,function(){return a.Ua()?Lgp.Ha(a,d,b):null}):null;return d};',
  'W["warlight.shared.LadderGame"]=Lgm;Lgm.Ha=function(a){var b=new Lgm;b.e0=a.Ua()?new Z(P.Td(a)):new Z;b.e1=P.Ya(a);b.e2=P.Ya(a);return b};',
  'W["warlight.shared.LadderGamePlayer"]=Lgp;Lgp.Ha=function(a){var b=new Lgp;b.r0=P.Ya(a);b.r1=P.wc(a);b.r2=P.Ya(a);' +
    'b.r3=P.Ya(a);b.r4=a.Ua()?new Yb(P.Yc(a)):new Yb;return b};',
  'W["warlight.shared.GetLadderSeasonsReturn"]=Lsr;Lsr.Ha=function(a,b,d){null==d&&(d=244);return Lsr.rd(a,d)};',
  `Lsr.rd=function(a,b){var d=new Lsr;d.a0=${PLAYERS};d.a1=a.Ua()?P.Sd(a,function(){return ${SEASON}}):null;` +
    'd.a2=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.wc(a)}):null;' +
    'd.a3=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null}):null;return d};',
  'W["warlight.shared.GetLadderSeasonReturn"]=L1r;L1r.Ha=function(a,b,d){null==d&&(d=244);return L1r.rd(a,d)};',
  `L1r.rd=function(a,b){var d=new L1r;d.b0=${LP_LIST};d.b1=${LP_LIST};d.b2=${PLAYERS};d.b3=${LP_LIST};d.b4=P.Ya(a);` +
    `d.b5=${GAMES};d.b6=${SEASON};d.b7=P.Td(a);d.b8=P.wc(a);d.b9=${LP};return d};`,
  'W["warlight.shared.GetLadderPlayersReturn"]=Lpr;Lpr.Ha=function(a,b,d){null==d&&(d=244);return Lpr.rd(a,d)};',
  `Lpr.rd=function(a,b){var d=new Lpr;d.c0=${PLAYERS};d.c1=${LP_LIST};d.c2=P.Ya(a);return d};`,
  'W["warlight.shared.GetLadderGamesReturn"]=Lgr;Lgr.Ha=function(a,b,d){null==d&&(d=244);return Lgr.rd(a,d)};',
  `Lgr.rd=function(a,b){var d=new Lgr;d.f0=${GAMES};d.f1=${PLAYERS};d.f2=${LP_LIST};d.f3=P.Ya(a);return d};`,
  'W["warlight.shared.LadderHistoryReturnItem"]=Lhi;Lhi.Ha=function(a){var b=new Lhi;b.h0=P.Ya(a);b.h1=P.Ya(a);b.h2=P.ak(a);return b};',
  'W["warlight.shared.GetLadderPlayerNotableWin"]=Lnw;Lnw.Ha=function(a,b,d){null==d&&(d=244);return Lnw.rd(a,d)};',
  `Lnw.rd=function(a,b){var d=new Lnw;d.n0=P.Td(a);d.n1=P.Ya(a);d.n2=${LP};return d};`,
  'W["warlight.shared.GetLadderPlayerReturn"]=Lyr;Lyr.Ha=function(a,b,d){null==d&&(d=244);return Lyr.rd(a,d)};',
  'Lyr.rd=function(a,b){var d=new Lyr;d.y0=a.Ua()?P.Sd(a,function(){return Lhi.Ha(a,d,b)}):null;d.y1=P.Td(a);' +
    `d.y2=${LP_LIST};d.y3=a.Ua()?P.Sd(a,function(){return Lnw.Ha(a,d,b)}):null;d.y4=${PLAYERS};d.y5=${GAMES};` +
    `d.y6=${SEASON};d.y7=P.Td(a);d.y8=a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null;return d};`,
].join('\n');

export const NOT_RANKED = 2_000_000_000;
const WHEN = new Date(Date.UTC(2026, 10, 28, 12, 0, 0));

export interface SyntheticLadderPlayer {
  playerId: number;
  rank?: number;
  rating?: number;
  bestRank?: number;
  bestRating?: number;
  previousRank?: number;
  league?: number;
  bestLeague?: number;
  gamesAtOnce?: number;
  seasonId?: number;
  joined?: Date;
  /** The metadata JSON; default TrueSkill figures plus a self-reported-looking key the parser must drop. */
  metadata?: string | null;
}

export function writeLadderPlayer(w: Writer, p: SyntheticLadderPlayer): void {
  w.u8(p.bestLeague ?? 3).int32(p.bestRank ?? 4).float64(p.bestRating ?? 1900.5).int32(p.previousRank ?? 7).u8(p.league ?? 2);
  w.int32(p.rank ?? 5).float64(p.rating ?? 1850.25);
  w.bool(true).date(WHEN);
  w.date(p.joined ?? new Date(Date.UTC(2026, 9, 1, 0, 0, 0)));
  w.int32(p.gamesAtOnce ?? 3).int32(p.seasonId ?? 0);
  w.string(p.metadata === undefined ? '{"TrueSkillMean":25.5,"TrueSkillStandardDeviation":1.25,"Location":"Secret Town"}' : p.metadata);
  w.int32(p.playerId).bool(false).bool(true).int32(9);
}

const optPlayer = (w: Writer, p: SyntheticLadderPlayer | null) => (p === null ? w.bool(false) : writeLadderPlayer(w.bool(true), p));

function writePlayerList(w: Writer, list: SyntheticLadderPlayer[] | null): void {
  if (list === null) {
    w.bool(false);
    return;
  }
  w.bool(true).int32(list.length);
  for (const p of list) optPlayer(w, p);
}

/** The player dict: id → PlayerInfo2 (an optional number, a clan record, then the name among numbers). */
export function writePlayers(w: Writer, names: Record<number, string | null>): void {
  const entries = Object.entries(names);
  w.bool(true).int32(entries.length);
  for (const [id, name] of entries) {
    w.int32(Number(id)).bool(true);
    w.bool(true).int32(5);
    w.bool(true).string('Hidden Clan');
    w.bool(true).int32(61).string(name).int32(1111).int32(22).int32(33);
  }
}

export interface SyntheticSeason {
  id: number;
  ladder: number;
  number?: number;
  state?: number;
  templateId?: number;
  metadata?: string | null;
}

export function writeSeason(w: Writer, s: SyntheticSeason): void {
  w.int32(s.id).int32(s.ladder);
  w.string(s.metadata === undefined ? '{"StartDate":"2026-11-01T00:00:00Z","LengthInDays":60,"NumberOfGamesInSeason":20}' : s.metadata);
  w.int32(s.number ?? 12).int32(s.state ?? 2).int32(s.templateId ?? 555);
}

export interface SyntheticLadderGame {
  gameId: number;
  finished?: Date | null;
  seasonId?: number;
  /** Players by team; `won` on the winners. */
  players: Array<{ playerId: number; team: number; won?: boolean }>;
}

function writeGames(w: Writer, games: SyntheticLadderGame[]): void {
  w.bool(true).int32(games.length);
  for (const g of games) {
    w.bool(true).bool(true);
    if (g.finished === null || g.finished === undefined) w.bool(false);
    else w.bool(true).date(g.finished);
    w.int32(g.gameId).int32(g.seasonId ?? 0);
    w.bool(true).int32(g.players.length);
    for (const p of g.players) {
      w.bool(true).int32(g.gameId).string('{"Hidden":"game metadata"}').int32(p.playerId).int32(p.team);
      if (p.won === undefined) w.bool(false);
      else w.bool(true).bool(p.won);
    }
  }
}

/** A GetLadderStats result: present flag, then the list of LadderStat (each optional). */
export function writeLadderStats(w: Writer, stats: Array<{ ladder: number; player: SyntheticLadderPlayer | null; season?: number }>): void {
  w.bool(true).int32(stats.length);
  for (const s of stats) {
    w.bool(true).int32(s.ladder);
    optPlayer(w, s.player);
    w.int32(s.season ?? 0);
  }
}

export function writeGetLadderSeasonsReturn(
  w: Writer,
  seasons: SyntheticSeason[],
  extra: { names?: Record<number, string | null>; templates?: Record<number, string>; winners?: Record<number, number[]> } = {},
): void {
  w.bool(true);
  writePlayers(w, extra.names ?? {});
  w.bool(true).int32(seasons.length);
  for (const s of seasons) writeSeason(w.bool(true), s);
  const templates = Object.entries(extra.templates ?? {});
  w.bool(true).int32(templates.length);
  for (const [id, name] of templates) w.int32(Number(id)).string(name);
  const winners = Object.entries(extra.winners ?? {});
  w.bool(true).int32(winners.length);
  for (const [id, ids] of winners) {
    w.int32(Number(id)).bool(true).int32(ids.length);
    for (const i of ids) w.int32(i);
  }
}

export interface SyntheticSeasonPage {
  season: SyntheticSeason;
  top?: SyntheticLadderPlayer[];
  aroundMe?: SyntheticLadderPlayer[] | null;
  gamePlayers?: SyntheticLadderPlayer[];
  names?: Record<number, string | null>;
  count?: number;
  games?: SyntheticLadderGame[];
  template?: string | null;
  me?: SyntheticLadderPlayer | null;
}

export function writeGetLadderSeasonReturn(w: Writer, p: SyntheticSeasonPage): void {
  w.bool(true);
  writePlayerList(w, p.aroundMe === undefined ? null : p.aroundMe);
  writePlayerList(w, p.top ?? []);
  writePlayers(w, p.names ?? {});
  writePlayerList(w, p.gamePlayers ?? []);
  w.int32(p.count ?? (p.top ?? []).length);
  writeGames(w, p.games ?? []);
  writeSeason(w.bool(true), p.season);
  w.date(WHEN).string(p.template === undefined ? 'Synthetic Template' : p.template);
  optPlayer(w, p.me ?? null);
}

export function writeGetLadderPlayersReturn(w: Writer, players: SyntheticLadderPlayer[], names: Record<number, string | null>, total: number): void {
  w.bool(true);
  writePlayers(w, names);
  writePlayerList(w, players);
  w.int32(total);
}

export function writeGetLadderGamesReturn(
  w: Writer,
  games: SyntheticLadderGame[],
  players: SyntheticLadderPlayer[],
  names: Record<number, string | null>,
  total: number,
): void {
  w.bool(true);
  writeGames(w, games);
  writePlayers(w, names);
  writePlayerList(w, players);
  w.int32(total);
}

export interface SyntheticPlayerPage {
  season: SyntheticSeason;
  players: SyntheticLadderPlayer[];
  names: Record<number, string | null>;
  history?: Array<{ at: number; rank: number; rating: number }>;
  /** A null opponent is sent absent. */
  notableWins?: Array<{ gameId: number; opponent: SyntheticLadderPlayer | null }>;
  games?: SyntheticLadderGame[];
  teammates?: number[] | null;
}

export function writeGetLadderPlayerReturn(w: Writer, p: SyntheticPlayerPage): void {
  w.bool(true);
  const history = p.history ?? [];
  w.bool(true).int32(history.length);
  for (const h of history) w.int32(h.at).int32(h.rank).float64(h.rating);
  w.date(WHEN);
  writePlayerList(w, p.players);
  const wins = p.notableWins ?? [];
  w.bool(true).int32(wins.length);
  for (const n of wins) {
    w.date(WHEN).int32(n.gameId);
    optPlayer(w, n.opponent);
  }
  writePlayers(w, p.names);
  writeGames(w, p.games ?? []);
  writeSeason(w.bool(true), p.season);
  w.date(WHEN);
  if (p.teammates === null || p.teammates === undefined) w.bool(false);
  else {
    w.bool(true).int32(p.teammates.length);
    for (const t of p.teammates) w.int32(t);
  }
}

/** A JoinLadder result: one bool, whether joining ended the account's vacation (no present flag). */
export function writeJoinLadderResult(w: Writer, vacationEnded: boolean): void {
  w.bool(vacationEnded);
}
