// A hand-written synthetic bundle carrying the classes the private-mail (#629) and forum (#640) replies read:
// DiscussionForClient → Discussion → DiscussionPost, DiscussionInfo(s), PublicForum and PlayerInfo2, in the same *shape* as war.app's generated readers and
// with each record's fields read in the documented order and count (docs/WEB-PROTOCOL.md, "Private mail"). Every var,
// field name and value here is made up; nothing is taken from the real bundle. The writers below encode matching bytes
// with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

const OPT_INT = 'a.Ua()?new Z(P.Ya(a)):new Z';
const OPT_INTS = 'a.Ua()?P.Sd(a,function(){return P.Ya(a)}):null';

export const MAIL_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Mcl(){}function Mpi(){}function Mpo(){}function Mdi(){}function Mfc(){}function Min(){}function Mpf(){}function Mis(){}',
  // A nested record of a player's (a clan, say): never read by the mail parser.
  'W["warlight.shared.ClanStub"]=Mcl;Mcl.Ha=function(a){var b=new Mcl;b.c0=P.wc(a);return b};',
  'W["warlight.shared.PlayerInfo2"]=Mpi;',
  'Mpi.Ha=function(a,b,d){var e=new Mpi;e.p0=a.Ua()?P.Ya(a):null;e.p1=a.Ua()?Mcl.Ha(a):null;e.p2=P.Yc(a);e.p3=P.Ya(a);' +
    'e.p4=P.wc(a);e.p5=P.Ya(a);e.p6=P.Ya(a);e.p7=P.Ya(a);return e};',
  'W["warlight.shared.discussions.DiscussionPost"]=Mpo;',
  `Mpo.Ha=function(a,b,d){var e=new Mpo;e.q0=${OPT_INTS};e.q1=P.Ya(a);e.q2=P.Ya(a);e.q3=P.Td(a);` +
    'e.q4=a.Ua()?new Z(P.Td(a)):new Z;e.q5=P.wc(a);e.q6=P.Ya(a);e.q7=a.Ua()?P.Sd(a,function(){return P.wc(a)}):null;' +
    `e.q8=${OPT_INTS};e.q9=P.wc(a);e.q10=P.Ya(a);e.q11=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return P.Ya(a)}):null;return e};`,
  'W["warlight.shared.discussions.Discussion"]=Mdi;',
  `Mdi.Ha=function(a,b,d){var e=new Mdi;e.r0=a.Ua()?new Z(P.Yc(a)):new Z;e.r1=${OPT_INT};e.r2=P.Ya(a);e.r3=P.Td(a);` +
    `e.r4=${OPT_INTS};e.r5=${OPT_INTS};e.r6=${OPT_INT};e.r7=a.Ua()?new Z(P.Td(a)):new Z;e.r8=${OPT_INT};e.r9=${OPT_INT};` +
    `e.r10=${OPT_INT};e.r11=P.Ya(a);e.r12=a.Ua()?new Z(P.Yc(a)):new Z;e.r13=P.Yc(a);e.r14=P.Ya(a);e.r15=P.Td(a);` +
    'e.r16=P.Ya(a);e.r17=a.Ua()?P.Sd(a,function(){return a.Ua()?Mpo.Ha(a,e,d):null}):null;' +
    `e.r18=${OPT_INTS};e.r19=${OPT_INT};e.r20=P.wc(a);e.r21=P.Ya(a);e.r22=${OPT_INTS};e.r23=${OPT_INTS};e.r24=P.Ya(a);return e};`,
  'W["warlight.shared.discussions.PublicForum"]=Mpf;',
  `Mpf.Ha=function(a,b,d){var e=new Mpf;e.u0=P.wc(a);e.u1=${OPT_INT};e.u2=P.wc(a);e.u3=P.wc(a);e.u4=P.wc(a);e.u5=P.wc(a);` +
    'e.u6=P.Ya(a);e.u7=P.wc(a);return e};',
  'W["warlight.shared.discussions.DiscussionForClient"]=Mfc;',
  'Mfc.Ha=function(a,b,d){var e=new Mfc;e.s0=a.Ua()?Mdi.Ha(a,e,d):null;' +
    `e.s1=${OPT_INT};e.s2=a.Ua()?Mpf.Ha(a,e,d):null;` +
    'e.s3=a.Ua()?P.ef(a,function(){return P.Ya(a)},function(){return a.Ua()?Mpi.Ha(a,e,d):null}):null;' +
    `e.s4=P.wc(a);e.s5=${OPT_INT};e.s6=${OPT_INT};e.s7=${OPT_INT};return e};`,
  'W["warlight.shared.discussions.DiscussionInfo"]=Min;',
  'Min.Ha=function(a,b,d){var e=new Min;e.t0=P.Ya(a);e.t1=a.Ua()?Mpi.Ha(a,e,d):null;e.t2=P.Td(a);e.t3=P.Ya(a);' +
    `e.t4=P.Ya(a);e.t5=${OPT_INT};e.t6=P.Ya(a);e.t7=P.Yc(a);e.t8=P.Yc(a);e.t9=P.Ya(a);e.t10=a.Ua()?Mpi.Ha(a,e,d):null;` +
    `e.t11=P.Td(a);e.t12=${OPT_INT};e.t13=P.Ya(a);e.t14=P.wc(a);e.t15=P.Yc(a);e.t16=P.Ya(a);e.t17=${OPT_INT};return e};`,
  'W["warlight.shared.discussions.DiscussionInfos"]=Mis;',
  'Mis.Ha=function(a,b,d){var e=new Mis;e.v0=a.Ua()?P.Sd(a,function(){return a.Ua()?Min.Ha(a,e,d):null}):null;e.v1=P.Ya(a);return e};',
].join('\n');

const DAY = Date.UTC(2026, 10, 20, 12, 0, 0);

export interface SyntheticPlayer {
  id: number;
  name: string;
  /** A nested record's text (a clan name): must never reach a tool's output. */
  clan?: string;
}

export interface SyntheticPost {
  id: number;
  author: number;
  text: string;
  time?: Date;
  added?: number[];
  /** The shared images' keys. */
  images?: string[];
  /** Votes on the post: [player, vote] (1 up, 2 down). */
  votes?: Array<[number, number]>;
}

export interface SyntheticThread {
  id: number;
  subject: string;
  author: number;
  players: number[];
  posts: SyntheticPost[];
  /** The players named in the reply's player dict. */
  names?: SyntheticPlayer[];
  postCount?: number;
  locked?: boolean;
  allowAdditions?: boolean | null;
  /** 1: a private discussion (mail). */
  type?: number;
  lastPost?: Date;
  /** A forum thread's forum id (Discussion field 9). */
  forumId?: number;
  /** The forum record the reply carries (DiscussionForClient field 2). */
  forum?: SyntheticForum;
  /** The watchers string (DiscussionForClient field 4: JSON of player ids). */
  watchers?: string | null;
}

export interface SyntheticForum {
  id: number;
  name: string;
  /** The permission posting needs (0: level, 1: ladders). */
  permission?: number | null;
  /** A text this server never reads (as the real record's unnamed strings). */
  other?: string;
}

const optInt = (w: Writer, v: number | null) => (v === null ? w.bool(false) : w.bool(true).int32(v));
const optInts = (w: Writer, v: readonly number[] | null) => (v === null ? w.bool(false) : w.bool(true).list(v, (ww, x) => ww.int32(x)));

function writePlayer(w: Writer, p: SyntheticPlayer): void {
  w.bool(false); // p0
  if (p.clan === undefined) w.bool(false);
  else w.bool(true).string(p.clan);
  w.bool(false).int32(p.id).string(p.name).int32(0).int32(0).int32(0);
}

function writePost(w: Writer, p: SyntheticPost): void {
  optInts(w, p.added ?? null);
  w.int32(0).int32(p.author).date(p.time ?? new Date(DAY));
  w.bool(false); // not edited
  w.string(`<p>${p.text}</p>`).int32(p.id);
  if (p.images === undefined) w.bool(false);
  else w.bool(true).list(p.images, (ww, k) => ww.string(k));
  w.bool(false); // reactions
  w.string(p.text).int32(0);
  if (p.votes === undefined) w.bool(false);
  else
    w.bool(true).list(p.votes, (ww, [player, vote]) => {
      ww.int32(player).int32(vote);
    });
}

/** A DiscussionForClient record (no present flag). */
function writeDiscussionForClient(w: Writer, t: SyntheticThread): void {
  w.bool(true); // the Discussion
  if (t.allowAdditions === null || t.allowAdditions === undefined) w.bool(false);
  else w.bool(true).bool(t.allowAdditions);
  optInt(w, null);
  w.int32(t.author).date(new Date(DAY - 86_400_000));
  optInts(w, null);
  optInts(w, null);
  optInt(w, null);
  w.bool(false); // r7
  optInt(w, null);
  optInt(w, t.forumId ?? null);
  optInt(w, null);
  w.int32(t.id);
  w.bool(false); // r12
  w.bool(t.locked ?? false).int32(0).date(t.lastPost ?? new Date(DAY)).int32(t.postCount ?? t.posts.length);
  w.bool(true).list(t.posts, (ww, p) => {
    ww.bool(true);
    writePost(ww, p);
  });
  optInts(w, t.players);
  optInt(w, null);
  w.string(t.subject).int32(t.type ?? 1);
  optInts(w, null);
  optInts(w, null);
  w.int32(0);
  // The rest of the DiscussionForClient.
  optInt(w, null);
  if (t.forum === undefined) w.bool(false);
  else {
    w.bool(true);
    writeForum(w, t.forum);
  }
  const names = t.names ?? [];
  w.bool(true).list(names, (ww, p) => {
    ww.int32(p.id).bool(true);
    writePlayer(ww, p);
  });
  w.string(t.watchers ?? null);
  optInt(w, null);
  optInt(w, null);
  optInt(w, null);
}

/** A PublicForum record (no present flag). */
function writeForum(w: Writer, f: SyntheticForum): void {
  w.string(f.other ?? 'unread text');
  optInt(w, f.permission ?? null);
  w.string(f.other ?? null).string(null).string(null).string(null).int32(f.id).string(f.name);
}

/** A GetForums result: the present flag, the count, each present + PublicForum. */
export function writeGetForumsReturn(w: Writer, forums: SyntheticForum[] | null): void {
  if (forums === null) {
    w.bool(false);
    return;
  }
  w.bool(true).int32(forums.length);
  for (const f of forums) {
    w.bool(true);
    writeForum(w, f);
  }
}

/** A GetDiscussion result: the present flag, then the record; `null` writes none. */
export function writeGetDiscussionReturn(w: Writer, t: SyntheticThread | null): void {
  if (t === null) {
    w.bool(false);
    return;
  }
  w.bool(true);
  writeDiscussionForClient(w, t);
}

export interface SyntheticInfo {
  id: number;
  subject: string;
  author: SyntheticPlayer;
  lastPoster: SyntheticPlayer;
  posts: number;
  locked?: boolean;
  forumId?: number;
  unread?: boolean;
  /** DiscussionVisibility (2: hidden by downvotes). */
  visibility?: number;
}

/** A SearchPrivateDiscussions result: the present flag, the count, each present + DiscussionInfo. */
export function writeSearchReturn(w: Writer, items: SyntheticInfo[] | null): void {
  if (items === null) {
    w.bool(false);
    return;
  }
  w.bool(true);
  writeInfos(w, items);
}

function writeInfos(w: Writer, items: SyntheticInfo[]): void {
  w.int32(items.length);
  for (const i of items) {
    w.bool(true);
    w.int32(i.author.id).bool(true);
    writePlayer(w, i.author);
    w.date(new Date(DAY - 86_400_000)).int32(0).int32(i.id);
    optInt(w, null);
    w.int32(i.forumId ?? 0).bool(false).bool(i.locked ?? false).int32(i.lastPoster.id).bool(true);
    writePlayer(w, i.lastPoster);
    w.date(new Date(DAY));
    optInt(w, null);
    w.int32(i.posts).string(i.subject).bool(i.unread ?? false).int32(i.visibility ?? 0);
    optInt(w, null);
  }
}

/** A GetForumThreads / SearchForum / GetGroupForumThreads result: the present flag, then DiscussionInfos. */
export function writeThreadPageReturn(w: Writer, items: SyntheticInfo[] | null, total = items?.length ?? 0): void {
  if (items === null) {
    w.bool(false);
    return;
  }
  w.bool(true).bool(true);
  writeInfos(w, items);
  w.int32(total);
}
