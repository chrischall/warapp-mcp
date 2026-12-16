// war.app private mail (#629): the "Discussions" of type PrivateDiscussion. Replies are decoded by the client bundle's
// own readers by stable type name — `DiscussionForClient` → `Discussion` → `DiscussionPost`, `DiscussionInfo` and
// `PlayerInfo2` — fields by read order, checked by type, never by their minified names (docs/WEB-PROTOCOL.md, "Private
// mail"). UNVERIFIED live: read from the 6.09 bundle, nothing here has been checked against a real reply.
//
// Personal fields never leave this file: of a PlayerInfo2 only the name is read (its nested records — the clan and the
// rest — are never looked at). Subjects, post texts and names are other players' words: the tools pass them on only
// through untrustedText / untrustedBody.
//
// The unread signal is MessageExtrasDown's `UnreadMailCheckResults` (two bools and a date) that every /Services reply
// can carry; `WarappRpc.unreadMail` keeps the newest. The bundle does not name which bool is mail and which is the
// notifications badge (the client clears both together when its notifications screen opens), so `flagged` is either.

import { McpToolError } from '@chrischall/mcp-utils';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { isInt, isStrOrNull } from './scalars.js';

export const DISCUSSION_FOR_CLIENT = 'warlight.shared.discussions.DiscussionForClient';
export const DISCUSSION = 'warlight.shared.discussions.Discussion';
export const DISCUSSION_POST = 'warlight.shared.discussions.DiscussionPost';
export const DISCUSSION_INFO = 'warlight.shared.discussions.DiscussionInfo';
export const PLAYER_INFO = 'warlight.shared.PlayerInfo2';
export const DISCUSSION_INFOS = 'warlight.shared.discussions.DiscussionInfos';
export const PUBLIC_FORUM = 'warlight.shared.discussions.PublicForum';

/** `warlight.shared.discussions.DiscussionType`: 1 is PrivateDiscussion (mail). */
export const DISCUSSION_TYPE_PRIVATE = 1;
/** The client refuses a post to a thread whose last post is this many days old ("too old and cannot be posted to"). */
export const MAIL_POST_MAX_AGE_DAYS = 30;

/** Field positions in read order, and each record's whole field count. */
const DFC = { discussion: 0, forum: 2, players: 3, watchers: 4 } as const;
const DFC_FIELDS = 8;
const D = {
  allowAdditions: 0,
  author: 2,
  created: 3,
  forumId: 9,
  id: 11,
  locked: 13,
  lastPost: 15,
  postCount: 16,
  posts: 17,
  players: 18,
  subject: 20,
  type: 21,
} as const;
const D_FIELDS = 25;
const P = { added: 0, author: 2, time: 3, edited: 4, id: 6, images: 7, text: 9, votes: 11 } as const;
const P_FIELDS = 12;
const I = {
  author: 0,
  authorInfo: 1,
  created: 2,
  id: 4,
  forumId: 6,
  locked: 8,
  lastPoster: 9,
  lastPosterInfo: 10,
  lastPost: 11,
  posts: 13,
  subject: 14,
  unread: 15,
  visibility: 16,
} as const;
const I_FIELDS = 18;
const PI_NAME = 4;
const PI_FIELDS = 8;

/** A mail reply arrived in a shape this server does not understand. */
export class MailFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's mail reply arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; the mail can still be read in the war.app tab.',
    });
    this.name = 'MailFormatError';
  }
}

const dateOf = (v: unknown): string | null => (v instanceof Date && Number.isFinite(v.getTime()) ? v.toISOString() : null);
const intsOf = (v: unknown): number[] | null => (Array.isArray(v) ? v.filter(isInt) : null);

export function record(v: unknown, type: string, count: number): unknown[] {
  if (!isObj(v) || v.$type !== type) throw new MailFormatError(`expected a ${type.split('.').pop()}`);
  const f = fields(v as DecodedRecord);
  if (f.length !== count) throw new MailFormatError(`a ${type.split('.').pop()} has ${f.length} fields, not ${count}`);
  return f;
}

/** A PlayerInfo2's name, and nothing else of it. */
function nameOf(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const f = record(v, PLAYER_INFO, PI_FIELDS);
  const name = f[PI_NAME];
  return typeof name === 'string' ? name : null;
}

/** A player as a mail read names it: the in-game id, and the name war.app gave (their own words; raw here). */
export interface MailPlayer {
  inGameId: number;
  name: string | null;
}

/** One post of a thread (raw text: the tool cleans it). */
export interface MailPost {
  id: number;
  author: MailPlayer;
  time: string | null;
  edited: string | null;
  text: string | null;
  /** A "… added … to this thread" post: the players it added. */
  addedPlayers?: number[];
  /** The shared images' keys (the poster's choice; raw here), absent when the post has none. */
  images?: string[];
  /** #640: the votes on a forum post, by player (`DiscussionVote`: 1 up, 2 down); absent when the post carries none. */
  votes?: Array<{ player: number; vote: number }>;
}

/** One thread as GetDiscussion answers it. */
export interface MailThread {
  id: number;
  subject: string | null;
  private: boolean;
  type: number | null;
  locked: boolean;
  /** 6.09: whether its players may add others (null: the thread does not say). */
  allowAdditions: boolean | null;
  author: MailPlayer;
  created: string | null;
  lastPost: string | null;
  postCount: number;
  players: MailPlayer[];
  /** The posts asked for (the page), oldest first as war.app sends them. */
  posts: MailPost[];
  /** #640: a forum thread's forum id (Discussion field 9), null when the thread names none (mail). */
  forumId: number | null;
  /** #640: the forum record the reply carries (its id and name only), null when none. */
  forum: { id: number; name: string | null } | null;
  /**
   * #640: the players watching the thread (the reply's watchers text, a JSON list of ids, as the client reads it;
   * no text: nobody), null when the text does not read.
   */
  watchers: number[] | null;
}

/** The id → name map of a DiscussionForClient's player dict (pairs, as the interpreter gives a dict). */
function namesOf(v: unknown): Map<number, string | null> {
  const out = new Map<number, string | null>();
  if (!Array.isArray(v)) return out;
  for (const e of v) {
    if (!Array.isArray(e) || e.length !== 2 || !isInt(e[0])) continue;
    out.set(e[0], nameOf(e[1]));
  }
  return out;
}

function postOf(v: unknown, names: Map<number, string | null>): MailPost {
  const f = record(v, DISCUSSION_POST, P_FIELDS);
  const id = f[P.id];
  const author = f[P.author];
  const text = f[P.text];
  if (!isInt(id) || !isInt(author) || !isStrOrNull(text)) throw new MailFormatError('a post lacks its id, author or text');
  const added = intsOf(f[P.added]);
  const votes = votesOf(f[P.votes]);
  const images = Array.isArray(f[P.images]) ? (f[P.images] as unknown[]).filter((k): k is string => typeof k === 'string' && k !== '') : [];
  return {
    id,
    author: { inGameId: author, name: names.get(author) ?? null },
    time: dateOf(f[P.time]),
    edited: dateOf(f[P.edited]),
    text,
    ...(added ? { addedPlayers: added } : {}),
    ...(images.length ? { images } : {}),
    ...(votes.length ? { votes } : {}),
  };
}

/** A post's vote dict (pairs, as the interpreter gives a dict): player → vote. */
function votesOf(v: unknown): Array<{ player: number; vote: number }> {
  if (!Array.isArray(v)) return [];
  const out: Array<{ player: number; vote: number }> = [];
  for (const e of v) if (Array.isArray(e) && e.length === 2 && isInt(e[0]) && isInt(e[1])) out.push({ player: e[0], vote: e[1] });
  return out;
}

/** The watchers text as the client reads it: a JSON list of player ids (numbers or digit strings); none is nobody. */
export function watchersOf(v: unknown): number[] | null {
  if (v === null || v === undefined || v === '') return [];
  if (typeof v !== 'string' || v.length > 1_000_000) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(v);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: number[] = [];
  for (const e of parsed) {
    const n = typeof e === 'number' ? e : typeof e === 'string' && /^\d{1,10}$/.test(e) ? Number(e) : NaN;
    if (!Number.isInteger(n)) return null;
    out.push(n);
  }
  return out;
}

const FORUM_FIELDS = 8;
const FORUM_ID = 6;
const FORUM_NAME = 7;
const FORUM_RULE = 1;

/** A PublicForum's id, name and posting rule (its other texts are never read). */
export function forumOf(v: unknown): { id: number; name: string | null; postRule: number | null } {
  const f = record(v, PUBLIC_FORUM, FORUM_FIELDS);
  const id = f[FORUM_ID];
  const name = f[FORUM_NAME];
  const rule = f[FORUM_RULE];
  if (!isInt(id) || !isStrOrNull(name)) throw new MailFormatError('a forum lacks its id or name');
  return { id, name, postRule: isInt(rule) ? rule : null };
}

/** Read a GetDiscussion result (the body positioned at the result-present flag); `null` when war.app sent none. */
export function readDiscussion(bundle: ClassReader, body: Reader): MailThread | null {
  if (!body.bool()) return null;
  const dfc = record(bundle.readClass(DISCUSSION_FOR_CLIENT, body), DISCUSSION_FOR_CLIENT, DFC_FIELDS);
  if (body.remaining !== 0) throw new MailFormatError(`${body.remaining} bytes left unread after the thread`);
  const d = record(dfc[DFC.discussion], DISCUSSION, D_FIELDS);
  const names = namesOf(dfc[DFC.players]);
  const id = d[D.id];
  const author = d[D.author];
  const subject = d[D.subject];
  const postCount = d[D.postCount];
  const locked = d[D.locked];
  const type = d[D.type];
  const allow = d[D.allowAdditions];
  const forumId = d[D.forumId];
  const forum = dfc[DFC.forum] === null || dfc[DFC.forum] === undefined ? null : forumOf(dfc[DFC.forum]);
  if (!isInt(id) || !isInt(author) || !isStrOrNull(subject) || !isInt(postCount) || typeof locked !== 'boolean') {
    throw new MailFormatError('a thread lacks its id, author, subject, post count or locked flag');
  }
  const posts = Array.isArray(d[D.posts]) ? (d[D.posts] as unknown[]).filter((p) => p !== null).map((p) => postOf(p, names)) : [];
  const players = (intsOf(d[D.players]) ?? []).map((p) => ({ inGameId: p, name: names.get(p) ?? null }));
  return {
    id,
    subject,
    private: type === DISCUSSION_TYPE_PRIVATE,
    type: isInt(type) ? type : null,
    locked,
    allowAdditions: typeof allow === 'boolean' ? allow : null,
    author: { inGameId: author, name: names.get(author) ?? null },
    created: dateOf(d[D.created]),
    lastPost: dateOf(d[D.lastPost]),
    postCount,
    players,
    posts,
    forumId: isInt(forumId) ? forumId : null,
    forum: forum ? { id: forum.id, name: forum.name } : null,
    watchers: watchersOf(dfc[DFC.watchers]),
  };
}

/** One thread as a search lists it. */
export interface MailThreadInfo {
  id: number;
  subject: string | null;
  author: MailPlayer;
  created: string | null;
  lastPoster: MailPlayer;
  lastPost: string | null;
  postCount: number;
  locked: boolean;
  /** #640: the forum the thread is in (0 or the forum id; mail names none). */
  forumId: number;
  /** #640: the client's unread highlight. */
  unread: boolean;
  /** #640: `DiscussionVisibility`; 2 is a thread the client hides for downvotes. */
  visibility: number | null;
}

export function infoOf(v: unknown): MailThreadInfo {
  const f = record(v, DISCUSSION_INFO, I_FIELDS);
  const id = f[I.id];
  const author = f[I.author];
  const last = f[I.lastPoster];
  const subject = f[I.subject];
  const posts = f[I.posts];
  const locked = f[I.locked];
  if (!isInt(id) || !isInt(author) || !isInt(last) || !isStrOrNull(subject) || !isInt(posts) || typeof locked !== 'boolean') {
    throw new MailFormatError('a listed thread lacks its fields');
  }
  return {
    id,
    subject,
    author: { inGameId: author, name: nameOf(f[I.authorInfo]) },
    created: dateOf(f[I.created]),
    lastPoster: { inGameId: last, name: nameOf(f[I.lastPosterInfo]) },
    lastPost: dateOf(f[I.lastPost]),
    postCount: posts,
    locked,
    forumId: isInt(f[I.forumId]) ? (f[I.forumId] as number) : 0,
    unread: f[I.unread] === true,
    visibility: isInt(f[I.visibility]) ? (f[I.visibility] as number) : null,
  };
}

/** Read a SearchPrivateDiscussions result (the body at the result-present flag): a list of optional DiscussionInfo. */
export function readDiscussionInfos(bundle: ClassReader, body: Reader): MailThreadInfo[] {
  if (!body.bool()) return [];
  const out: MailThreadInfo[] = [];
  const n = body.int32();
  if (n === -1) return out;
  if (n < 0 || n > 10_000) throw new MailFormatError(`a list of ${n} threads`);
  for (let i = 0; i < n; i++) {
    if (!body.bool()) continue;
    out.push(infoOf(bundle.readClass(DISCUSSION_INFO, body)));
  }
  if (body.remaining !== 0) throw new MailFormatError(`${body.remaining} bytes left unread after the thread list`);
  return out;
}

/** Hosts a mail link may name (war.app, and the old Warzone domain the site still answers on). */
const MAIL_HOSTS = new Set(['war.app', 'www.war.app', 'warzone.com', 'www.warzone.com']);

/** The thread a link names (`/Discussion/?ID=<n>`, the client's own mail link), else null. */
export function discussionIdOfUrl(url: unknown): number | null {
  if (typeof url !== 'string' || url.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(url, 'https://war.app/');
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!MAIL_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (!/^\/discussion\/?$/i.test(parsed.pathname)) return null;
  for (const [k, v] of parsed.searchParams) {
    if (k.toLowerCase() === 'id' && /^\d{1,10}$/.test(v)) {
      const id = Number(v);
      if (id > 0 && id <= 0x7fffffff) return id;
    }
  }
  return null;
}

/** The newest unread-mail check war.app piggybacked on a reply. */
export interface UnreadMailCheck {
  /** The two bools in read order (which is mail and which the notification badge is not named in the bundle). */
  flags: [boolean, boolean];
  /** The check's date, echoed back on the next request. */
  checked: Date | null;
  /** When this server received it. */
  receivedAt: Date;
}

/** The note every mail signal carries. */
export const MAIL_SIGNAL_NOTE =
  "From war.app's UnreadMailCheckResults, which rides on its replies (no extra request): `flagged` is true when " +
  'either of its two flags is set — war.app does not name which is mail and which is the notifications badge, so ' +
  'read the mail with warapp_mail_inbox. UNVERIFIED live.';

/** The mail signal a tool reports: `null` when no reply has carried one yet. */
export function mailSignal(check: UnreadMailCheck | null): { flagged: boolean | null; flags: [boolean, boolean] | null; note: string } {
  if (!check) return { flagged: null, flags: null, note: MAIL_SIGNAL_NOTE };
  return { flagged: check.flags[0] || check.flags[1], flags: check.flags, note: MAIL_SIGNAL_NOTE };
}
