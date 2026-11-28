// #629: decoding private-mail replies through the bundle's readers by type name (synthetic bundle, made-up data).
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { discussionIdOfUrl, MailFormatError, mailSignal, readDiscussion, readDiscussionInfos } from '../src/mail.js';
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
