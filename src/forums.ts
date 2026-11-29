// war.app forums (#640): the forum list (GetForums → PublicForum) and the thread pages (GetForumThreads, SearchForum,
// GetGroupForumThreads → DiscussionInfos → DiscussionInfo). A forum thread is a Discussion like a mail thread, so its
// posts are read by src/mail.ts's `readDiscussion` (GetDiscussion) and its listed threads by `infoOf`; this file adds
// only the two replies mail never gets. Decoded by the client bundle's own readers by stable type name, fields by read
// order (docs/WEB-PROTOCOL.md, "Forums"). UNVERIFIED live: read from the 6.09 bundle.
//
// Personal fields never leave here: of a forum only its id, name and posting rule are read (its other texts are not
// named by the client and never looked at); of a listed thread's PlayerInfo2 only the name (mail.ts). Subjects, post
// texts and names are other players' words: the tools pass them on only through untrustedText / untrustedBody.

import type { ClassReader } from './live.js';
import { DISCUSSION_INFOS, forumOf, infoOf, MailFormatError, PUBLIC_FORUM, record, type MailPost, type MailThreadInfo } from './mail.js';
import type { Reader } from './protocol/codec.js';

/** `DiscussionType` values a forum thread can have (0 public forum, 3 clan forum, 5 group forum). */
export const FORUM_DISCUSSION_TYPES: ReadonlySet<number> = new Set([0, 3, 5]);
/** The client's Feature Requests forum, where a thread never grows too old to post to. */
export const FEATURE_REQUEST_FORUM = 12;
/** `DiscussionVisibility` 2: a thread or post the client hides for its downvotes. */
export const HIDDEN_BY_DOWNVOTES = 2;

/** What a forum's posting rule (the permission it needs) means, in the client's own refusal words. */
export const FORUM_POST_RULE: Readonly<Record<number, string>> = {
  0: 'Needs a high enough war.app level to post (the client: "You are not high enough level to post to this forum").',
  1: 'Only players taking part in the ladders can post.',
};

/** One forum as GetForums lists it. */
export interface Forum {
  id: number;
  name: string | null;
  /** The permission posting needs (FORUM_POST_RULE), null when the forum names none. */
  postRule: number | null;
}

/** Read a GetForums result (the body at the result-present flag): a list of optional PublicForum. */
export function readForums(bundle: ClassReader, body: Reader): Forum[] {
  if (!body.bool()) return [];
  const n = body.int32();
  const out: Forum[] = [];
  if (n !== -1) {
    if (n < 0 || n > 10_000) throw new MailFormatError(`a list of ${n} forums`);
    for (let i = 0; i < n; i++) {
      if (!body.bool()) continue;
      out.push(forumOf(bundle.readClass(PUBLIC_FORUM, body)));
    }
  }
  if (body.remaining !== 0) throw new MailFormatError(`${body.remaining} bytes left unread after the forum list`);
  return out;
}

/** One page of a thread list. */
export interface ThreadPage {
  /** The threads shown, newest first as war.app sends them (those hidden for downvotes left out, as the client does). */
  threads: MailThreadInfo[];
  /** The whole list's thread count (the client's pager). */
  total: number;
  /** Threads on this page the client hides for their downvotes. */
  hidden: number;
}

/** Read a GetForumThreads / SearchForum / GetGroupForumThreads result (the body at the result-present flag). */
export function readThreadPage(bundle: ClassReader, body: Reader): ThreadPage {
  if (!body.bool()) return { threads: [], total: 0, hidden: 0 };
  const f = record(bundle.readClass(DISCUSSION_INFOS, body), DISCUSSION_INFOS, 2);
  if (body.remaining !== 0) throw new MailFormatError(`${body.remaining} bytes left unread after the thread list`);
  const total = f[1];
  if (typeof total !== 'number' || !Number.isInteger(total)) throw new MailFormatError('a thread list lacks its total');
  const all = Array.isArray(f[0]) ? (f[0] as unknown[]).filter((v) => v !== null).map(infoOf) : [];
  const threads = all.filter((t) => t.visibility !== HIDDEN_BY_DOWNVOTES);
  return { threads, total, hidden: all.length - threads.length };
}

/** A post's votes counted, and mine (`up`, `down`, or null when I have none). */
export function voteTally(post: MailPost, me: number): { up: number; down: number; mine: 'up' | 'down' | null } {
  let up = 0;
  let down = 0;
  let mine: 'up' | 'down' | null = null;
  for (const v of post.votes ?? []) {
    const kind = v.vote === 1 ? 'up' : v.vote === 2 ? 'down' : null;
    if (kind === 'up') up++;
    if (kind === 'down') down++;
    if (v.player === me) mine = kind;
  }
  return { up, down, mine };
}
