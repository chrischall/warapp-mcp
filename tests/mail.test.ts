// #629: decoding private-mail replies through the bundle's readers by type name (synthetic bundle, made-up data).
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import type { ClassReader } from '../src/live.js';
import {
  DISCUSSION,
  DISCUSSION_FOR_CLIENT,
  DISCUSSION_INFO,
  DISCUSSION_POST,
  discussionIdOfUrl,
  forumOf,
  infoOf,
  MailFormatError,
  mailSignal,
  PLAYER_INFO,
  PUBLIC_FORUM,
  readDiscussion,
  readDiscussionInfos,
  record,
  watchersOf,
} from '../src/mail.js';
import { MAIL_BUNDLE, writeGetDiscussionReturn, writeSearchReturn, type SyntheticThread } from './protocol/mail-bundle.js';

const bundle = new WarappBundle(MAIL_BUNDLE, 'test');
const bytes = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

const THREAD: SyntheticThread = {
  id: 9100,
  subject: 'Truce?',
  author: 2222,
  players: [1111, 2222],
  allowAdditions: true,
  names: [
    { id: 1111, name: 'Me', clan: 'Secret Clan Name' },
    { id: 2222, name: 'Bob', clan: 'Another Clan' },
  ],
  posts: [
    { id: 1, author: 2222, text: 'Want a truce?' },
    { id: 2, author: 1111, text: 'Maybe.', added: [3333] },
  ],
};

describe('readDiscussion', () => {
  it('reads the thread, its players and its posts by read order', () => {
    const t = readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, THREAD)))!;
    expect(t).toMatchObject({
      id: 9100,
      subject: 'Truce?',
      private: true,
      type: 1,
      locked: false,
      allowAdditions: true,
      author: { inGameId: 2222, name: 'Bob' },
      postCount: 2,
      players: [
        { inGameId: 1111, name: 'Me' },
        { inGameId: 2222, name: 'Bob' },
      ],
    });
    expect(t.posts).toEqual([
      { id: 1, author: { inGameId: 2222, name: 'Bob' }, time: '2026-11-20T12:00:00.000Z', edited: null, text: 'Want a truce?' },
      { id: 2, author: { inGameId: 1111, name: 'Me' }, time: '2026-11-20T12:00:00.000Z', edited: null, text: 'Maybe.', addedPlayers: [3333] },
    ]);
  });

  it('never carries a nested player field beyond the name', () => {
    const t = readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, THREAD)));
    expect(JSON.stringify(t)).not.toMatch(/Clan/);
  });

  it('reads an allow-additions the thread does not state as null, and a forum thread as not private', () => {
    const t = readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, { ...THREAD, allowAdditions: null, type: 0 })))!;
    expect(t.allowAdditions).toBeNull();
    expect(t.private).toBe(false);
  });

  it('is null when war.app sends no thread, and refuses bytes left over', () => {
    expect(readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, null)))).toBeNull();
    expect(() => readDiscussion(bundle, bytes((w) => {
          writeGetDiscussionReturn(w, THREAD);
          w.int32(7);
        }))).toThrow(MailFormatError);
  });
});

describe('readDiscussionInfos', () => {
  it('lists the threads with ids, subjects, posters and counts', () => {
    const list = readDiscussionInfos(
      bundle,
      bytes((w) =>
        writeSearchReturn(w, [
          { id: 7, subject: 'Hello', author: { id: 2222, name: 'Bob', clan: 'Clan X' }, lastPoster: { id: 1111, name: 'Me' }, posts: 3 },
        ]),
      ),
    );
    expect(list).toEqual([
      {
        id: 7,
        subject: 'Hello',
        author: { inGameId: 2222, name: 'Bob' },
        created: '2026-11-19T12:00:00.000Z',
        lastPoster: { inGameId: 1111, name: 'Me' },
        lastPost: '2026-11-20T12:00:00.000Z',
        postCount: 3,
        locked: false,
        forumId: 0,
        unread: false,
        visibility: 0,
      },
    ]);
    expect(JSON.stringify(list)).not.toMatch(/Clan/);
  });

  it('is empty for an absent list', () => {
    expect(readDiscussionInfos(bundle, bytes((w) => writeSearchReturn(w, null)))).toEqual([]);
  });
});

describe('discussionIdOfUrl', () => {
  it("reads the client's mail link, on war.app only", () => {
    expect(discussionIdOfUrl('https://war.app/Discussion/?ID=123')).toBe(123);
    expect(discussionIdOfUrl('/Discussion?id=55')).toBe(55);
    expect(discussionIdOfUrl('https://evil.example/Discussion/?ID=123')).toBeNull();
    expect(discussionIdOfUrl('https://war.app/MultiPlayer?GameID=1')).toBeNull();
    expect(discussionIdOfUrl('https://war.app/Discussion/?ID=0')).toBeNull();
    expect(discussionIdOfUrl(42)).toBeNull();
  });
});

describe('mailSignal', () => {
  it('is unknown before any reply carried a check, flagged when either flag is set', () => {
    expect(mailSignal(null)).toMatchObject({ flagged: null, flags: null });
    expect(mailSignal({ flags: [false, true], checked: null, receivedAt: new Date() })).toMatchObject({ flagged: true, flags: [false, true] });
    expect(mailSignal({ flags: [false, false], checked: null, receivedAt: new Date() }).flagged).toBe(false);
  });
});

// Records built by hand (as the interpreter decodes them: `$type` and the fields in read order), to reach the shapes
// the synthetic writer never produces. Made-up values only.
const rec = (type: string, values: unknown[]): Record<string, unknown> => {
  const o: Record<string, unknown> = { $type: type };
  values.forEach((v, i) => {
    o[`f${i}`] = v;
  });
  return o;
};
const DAY = new Date(Date.UTC(2026, 10, 20, 12));
const player = (name: unknown) => rec(PLAYER_INFO, [null, null, false, 1, name, 0, 0, 0]);
/** A DiscussionInfo with every field readable; `over` replaces fields by position. */
const info = (over: Record<number, unknown> = {}) => {
  const v: unknown[] = [2222, player('Bob'), DAY, 0, 7, null, 0, false, false, 1111, player('Me'), DAY, null, 3, 'Hi', false, 0, null];
  for (const [k, x] of Object.entries(over)) v[Number(k)] = x;
  return rec(DISCUSSION_INFO, v);
};
/** A Discussion with every field readable; `over` replaces fields by position. */
const discussion = (over: Record<number, unknown> = {}) => {
  const v: unknown[] = Array.from({ length: 25 }, () => null);
  Object.assign(v, { 0: true, 2: 2222, 3: DAY, 11: 9100, 13: false, 15: DAY, 16: 0, 17: [], 18: [1111, 2222], 20: 'Hi', 21: 1 });
  for (const [k, x] of Object.entries(over)) v[Number(k)] = x;
  return rec(DISCUSSION, v);
};
const dfc = (d: unknown, over: Record<number, unknown> = {}) => {
  const v: unknown[] = [d, null, null, null, null, null, null, null];
  for (const [k, x] of Object.entries(over)) v[Number(k)] = x;
  return rec(DISCUSSION_FOR_CLIENT, v);
};
/** A ClassReader that hands back `value` for the class asked, consuming nothing. */
const handing = (value: unknown): ClassReader => ({ readClass: () => value });
const present = () => bytes((w) => w.bool(true));

describe('record', () => {
  it('refuses another type, a non-record, and a field count that differs', () => {
    expect(() => record(null, PLAYER_INFO, 8)).toThrow(/expected a PlayerInfo2/);
    expect(() => record({ $type: 'x.Other' }, PLAYER_INFO, 8)).toThrow(MailFormatError);
    expect(() => record(rec(PLAYER_INFO, [1, 2]), PLAYER_INFO, 8)).toThrow(/has 2 fields, not 8/);
    expect(record(rec(PLAYER_INFO, [1, 2]), PLAYER_INFO, 2)).toEqual([1, 2]);
  });
});

describe('infoOf (hand-built records)', () => {
  it('reads a missing poster record as no name, a non-string name as null, and loose forum id / visibility', () => {
    const t = infoOf(info({ 1: null, 10: player(42), 6: 'x', 16: 'y', 15: 'yes' }));
    expect(t.author).toEqual({ inGameId: 2222, name: null });
    expect(t.lastPoster).toEqual({ inGameId: 1111, name: null });
    expect(t.forumId).toBe(0);
    expect(t.visibility).toBeNull();
    expect(t.unread).toBe(false);
    expect(infoOf(info({ 6: 12, 16: 2, 15: true }))).toMatchObject({ forumId: 12, visibility: 2, unread: true });
  });

  it('refuses a listed thread lacking a field it needs', () => {
    for (const over of [{ 4: 'x' }, { 0: null }, { 9: 1.5 }, { 14: 3 }, { 13: null }, { 8: 'no' }]) {
      expect(() => infoOf(info(over)), JSON.stringify(over)).toThrow(/lacks its fields/);
    }
  });
});

describe('forumOf and watchersOf', () => {
  it('reads a forum id, name and rule, and refuses one without its id or name', () => {
    expect(forumOf(rec(PUBLIC_FORUM, ['t', 1, null, null, null, null, 12, 'Feature Requests']))).toEqual({ id: 12, name: 'Feature Requests', postRule: 1 });
    expect(forumOf(rec(PUBLIC_FORUM, ['t', null, null, null, null, null, 12, null]))).toEqual({ id: 12, name: null, postRule: null });
    expect(() => forumOf(rec(PUBLIC_FORUM, ['t', 1, null, null, null, null, 'x', 'n']))).toThrow(/lacks its id or name/);
    expect(() => forumOf(rec(PUBLIC_FORUM, ['t', 1, null, null, null, null, 1, 5]))).toThrow(MailFormatError);
  });

  it('reads the watchers JSON (numbers or digit strings), none as nobody, anything else as unreadable', () => {
    expect(watchersOf(null)).toEqual([]);
    expect(watchersOf(undefined)).toEqual([]);
    expect(watchersOf('')).toEqual([]);
    expect(watchersOf('[1, "22"]')).toEqual([1, 22]);
    expect(watchersOf(7)).toBeNull();
    expect(watchersOf('x'.repeat(1_000_001))).toBeNull();
    expect(watchersOf('{not json')).toBeNull();
    expect(watchersOf('{"a":1}')).toBeNull();
    expect(watchersOf('["abc"]')).toBeNull();
    expect(watchersOf('[1.5]')).toBeNull();
  });
});

describe('readDiscussion (hand-built records)', () => {
  it('skips player-dict entries not shaped as id → record, a null post, and reads loose fields as null', () => {
    const post = rec(DISCUSSION_POST, [null, 0, 2222, 'not a date', null, '<p>x</p>', 1, null, null, 'x', 0, 'no votes']);
    const names = [[2222, player('Bob')], 'junk', [1, 2, 3], ['id', player('Eve')], [1111, null]];
    const t = readDiscussion(
      handing(dfc(discussion({ 17: [null, post], 18: 'not a list', 21: 'one', 0: 'maybe', 3: null, 9: 4 }), { 3: names, 4: '[1111]' })),
      present(),
    )!;
    expect(t.posts).toEqual([{ id: 1, author: { inGameId: 2222, name: 'Bob' }, time: null, edited: null, text: 'x' }]);
    expect(t.players).toEqual([]);
    expect(t.type).toBeNull();
    expect(t.private).toBe(false);
    expect(t.allowAdditions).toBeNull();
    expect(t.created).toBeNull();
    expect(t.forumId).toBe(4);
    expect(t.author.name).toBe('Bob');
    expect(t.watchers).toEqual([1111]);
  });

  it('reads a post list that is not a list as no posts, and a player dict that is not a list as no names', () => {
    const t = readDiscussion(handing(dfc(discussion({ 17: null }), { 3: 'nope' })), present())!;
    expect(t.posts).toEqual([]);
    expect(t.author).toEqual({ inGameId: 2222, name: null });
  });

  it("reads a post's shared images by key, and none as absent", () => {
    const of = (images: unknown) => {
      const post = rec(DISCUSSION_POST, [null, 0, 2222, DAY, null, '', 1, images, null, 'x', 0, null]);
      return readDiscussion(handing(dfc(discussion({ 17: [post] }))), present())!.posts[0]!;
    };
    expect(of(['abc', null, '', 7, 'def']).images).toEqual(['abc', 'def']);
    for (const none of [null, [], [''], 'abc']) expect(of(none), JSON.stringify(none)).not.toHaveProperty('images');
  });

  it('keeps only well-formed votes on a post', () => {
    const post = rec(DISCUSSION_POST, [null, 0, 2222, DAY, null, '', 1, null, null, 'x', 0, [[5, 1], [6, 'up'], 'bad', [7]]]);
    const t = readDiscussion(handing(dfc(discussion({ 17: [post] }))), present())!;
    expect(t.posts[0]!.votes).toEqual([{ player: 5, vote: 1 }]);
  });

  it('refuses a post or a thread lacking what it needs', () => {
    const badPost = rec(DISCUSSION_POST, [null, 0, 2222, DAY, null, '', 'id', null, null, 'x', 0, null]);
    expect(() => readDiscussion(handing(dfc(discussion({ 17: [badPost] }))), present())).toThrow(/a post lacks/);
    for (const over of [{ 11: 'x' }, { 2: null }, { 20: 5 }, { 16: 1.5 }, { 13: 0 }]) {
      expect(() => readDiscussion(handing(dfc(discussion(over))), present()), JSON.stringify(over)).toThrow(/a thread lacks/);
    }
  });
});

describe('readDiscussionInfos (edges)', () => {
  const reader = (n: number, flags: boolean[] = [], extra = false) =>
    bytes((w) => {
      w.bool(true).int32(n);
      for (const f of flags) w.bool(f);
      if (extra) w.int32(9);
    });

  it('reads a null list (-1) as none, skips absent items, and refuses a bad count or bytes left over', () => {
    expect(readDiscussionInfos(handing(info()), reader(-1))).toEqual([]);
    expect(readDiscussionInfos(handing(info()), reader(2, [false, true])).map((t) => t.id)).toEqual([7]);
    expect(() => readDiscussionInfos(handing(info()), reader(-5))).toThrow(/a list of -5 threads/);
    expect(() => readDiscussionInfos(handing(info()), reader(10_001))).toThrow(MailFormatError);
    expect(() => readDiscussionInfos(handing(info()), reader(1, [false], true))).toThrow(/bytes left unread after the thread list/);
  });
});

describe('discussionIdOfUrl (edges)', () => {
  it('takes http too, refuses other schemes, overlong links, unparsable ones and ids out of range', () => {
    expect(discussionIdOfUrl('http://www.warzone.com/Discussion?ID=9')).toBe(9);
    expect(discussionIdOfUrl('ftp://war.app/Discussion/?ID=9')).toBeNull();
    expect(discussionIdOfUrl(`https://war.app/Discussion/?ID=1&x=${'a'.repeat(2048)}`)).toBeNull();
    expect(discussionIdOfUrl('http://[bad')).toBeNull();
    expect(discussionIdOfUrl('https://war.app/Discussion/?ID=4294967295')).toBeNull();
    expect(discussionIdOfUrl('https://war.app/Discussion/?ID=abc&id=12')).toBe(12);
  });
});
