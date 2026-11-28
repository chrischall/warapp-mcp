// #640: decoding forum replies through the bundle's readers by type name (synthetic bundle, made-up data).
import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { FORUM_POST_RULE, readForums, readThreadPage, voteTally } from '../src/forums.js';
import { MailFormatError, readDiscussion } from '../src/mail.js';
import { MAIL_BUNDLE, writeGetDiscussionReturn, writeGetForumsReturn, writeThreadPageReturn, type SyntheticInfo } from './protocol/mail-bundle.js';

const bundle = new WarappBundle(MAIL_BUNDLE, 'test');
const bytes = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

describe('readForums', () => {
  it('reads each forum’s id, name and posting rule, and nothing else of the record', () => {
    const f = readForums(
      bundle,
      bytes((w) =>
        writeGetForumsReturn(w, [
          { id: 4, name: 'General', permission: 0, other: 'Secret Text' },
          { id: 9, name: 'Ladder', permission: 1 },
          { id: 12, name: 'Ideas', permission: null },
        ]),
      ),
    );
    expect(f).toEqual([
      { id: 4, name: 'General', postRule: 0 },
      { id: 9, name: 'Ladder', postRule: 1 },
      { id: 12, name: 'Ideas', postRule: null },
    ]);
    expect(JSON.stringify(f)).not.toMatch(/Secret/);
    expect(FORUM_POST_RULE[0]).toMatch(/level/);
  });

  it('reads no result as no forums, and refuses bytes left over', () => {
    expect(readForums(bundle, bytes((w) => writeGetForumsReturn(w, null)))).toEqual([]);
    const extra = bytes((w) => {
      writeGetForumsReturn(w, []);
      w.int32(1);
    });
    expect(() => readForums(bundle, extra)).toThrow(MailFormatError);
  });
});

const info = (over: Partial<SyntheticInfo> = {}): SyntheticInfo => ({
  id: 70,
  subject: 'Map ideas',
  author: { id: 2222, name: 'Bob', clan: 'Hidden Clan' },
  lastPoster: { id: 3333, name: 'Cy' },
  posts: 12,
  forumId: 4,
  ...over,
});

describe('readThreadPage', () => {
  it('reads the threads, the total, and leaves out the threads war.app hides for downvotes', () => {
    const p = readThreadPage(bundle, bytes((w) => writeThreadPageReturn(w, [info(), info({ id: 71, unread: true }), info({ id: 72, visibility: 2 })], 340)));
    expect(p.total).toBe(340);
    expect(p.hidden).toBe(1);
    expect(p.threads.map((t) => t.id)).toEqual([70, 71]);
    expect(p.threads[0]).toMatchObject({ id: 70, subject: 'Map ideas', forumId: 4, unread: false, postCount: 12, author: { inGameId: 2222, name: 'Bob' } });
    expect(p.threads[1]!.unread).toBe(true);
    expect(JSON.stringify(p)).not.toMatch(/Hidden Clan/);
  });

  it('reads no result as an empty page', () => {
    expect(readThreadPage(bundle, bytes((w) => writeThreadPageReturn(w, null)))).toEqual({ threads: [], total: 0, hidden: 0 });
  });
});

describe('a forum thread through readDiscussion', () => {
  it('carries the forum, the watchers and each post’s votes', () => {
    const t = readDiscussion(
      bundle,
      bytes((w) =>
        writeGetDiscussionReturn(w, {
          id: 70,
          subject: 'Map ideas',
          author: 2222,
          players: [],
          type: 0,
          forumId: 4,
          forum: { id: 4, name: 'General', permission: 0 },
          watchers: '[1111,"2222"]',
          posts: [
            { id: 1, author: 2222, text: 'Ideas?', votes: [[1111, 1], [3333, 2], [4444, 1]] },
            { id: 2, author: 3333, text: 'No.' },
          ],
        }),
      ),
    )!;
    expect(t).toMatchObject({ id: 70, private: false, type: 0, forumId: 4, forum: { id: 4, name: 'General' }, watchers: [1111, 2222] });
    expect(t.posts[0]!.votes).toEqual([
      { player: 1111, vote: 1 },
      { player: 3333, vote: 2 },
      { player: 4444, vote: 1 },
    ]);
    expect(t.posts[1]).not.toHaveProperty('votes');
    expect(voteTally(t.posts[0]!, 1111)).toEqual({ up: 2, down: 1, mine: 'up' });
    expect(voteTally(t.posts[1]!, 1111)).toEqual({ up: 0, down: 0, mine: null });
  });

  it('reads watchers that do not parse as unknown', () => {
    const t = readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, { id: 70, subject: 's', author: 1, players: [], type: 0, posts: [], watchers: 'not json' })))!;
    expect(t.watchers).toBeNull();
    const none = readDiscussion(bundle, bytes((w) => writeGetDiscussionReturn(w, { id: 70, subject: 's', author: 1, players: [], type: 0, posts: [] })))!;
    // As the client reads it: no watchers string, nobody watching.
    expect(none.watchers).toEqual([]);
    expect(none.forum).toBeNull();
    expect(none.forumId).toBeNull();
  });
});
