// #640: the forum request writers, golden-pinned to the 6.09 bundle's writers as read (UNVERIFIED live).
import { describe, expect, it } from 'vitest';
import { toHex, Writer } from '../../src/protocol/codec.js';
import {
  FORUM_VOTE,
  Method,
  methodName,
  writeCreateForumThreadParams,
  writeForumVoteParams,
  writeGetForumThreadsParams,
  writeGetGroupForumThreadsParams,
  writeSearchForumParams,
  writeWatchForumThreadParams,
} from '../../src/protocol/methods.js';
import { methodTakesAuth } from '../../src/protocol/rpc.js';

const hex = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return toHex(w.bytes()).toUpperCase();
};

describe('forum methods (protocol 244)', () => {
  it('have the 6.09 method-table ids and take the auth block', () => {
    expect(Method).toMatchObject({
      GetForums: 189,
      CreateForumThread: 190,
      GetForumThreads: 199,
      SearchForum: 201,
      ForumVote: 204,
      WatchForumThread: 328,
      GetGroupForumThreads: 354,
    });
    for (const id of [189, 190, 199, 201, 204, 328, 354]) {
      expect(methodName(id)).toBeDefined();
      expect(methodTakesAuth(id)).toBe(true);
    }
  });

  it('GetForumThreads: an optional forum id, the first thread, the count (golden)', () => {
    expect(hex((w) => writeGetForumThreadsParams(w, { forumId: 4, start: 50, count: 50 }))).toBe('01' + '04000000' + '32000000' + '32000000');
    expect(hex((w) => writeGetForumThreadsParams(w, { forumId: null, start: 0, count: 50 }))).toBe('00' + '00000000' + '32000000');
    expect(() => hex((w) => writeGetForumThreadsParams(w, { forumId: 0, start: 0, count: 50 }))).toThrow(RangeError);
    expect(() => hex((w) => writeGetForumThreadsParams(w, { forumId: 1, start: -1, count: 50 }))).toThrow(RangeError);
  });

  it('SearchForum: an optional forum id, the query, the first thread, the count (golden)', () => {
    expect(hex((w) => writeSearchForumParams(w, { forumId: 4, query: 'ab', start: 0, count: 50 }))).toBe(
      '01' + '04000000' + '01026162' + '00000000' + '32000000',
    );
    expect(hex((w) => writeSearchForumParams(w, { forumId: null, query: 'a', start: 50, count: 50 }))).toBe('00' + '010161' + '32000000' + '32000000');
  });

  it('GetGroupForumThreads: the group id, the first thread, the count (golden)', () => {
    expect(hex((w) => writeGetGroupForumThreadsParams(w, { groupId: 7, start: 0, count: 50 }))).toBe('07000000' + '00000000' + '32000000');
    expect(() => hex((w) => writeGetGroupForumThreadsParams(w, { groupId: 0, start: 0, count: 50 }))).toThrow(RangeError);
  });

  it('CreateForumThread: the forum id, the subject, the body, no images (golden)', () => {
    expect(hex((w) => writeCreateForumThreadParams(w, { forumId: 4, subject: 'Hi', body: 'Yo' }))).toBe('04000000' + '01024869' + '0102596F' + '00');
    expect(() => hex((w) => writeCreateForumThreadParams(w, { forumId: 0, subject: 'a', body: 'b' }))).toThrow(RangeError);
  });

  it('ForumVote: the thread id, the post id, the vote as an int32 (golden)', () => {
    expect(FORUM_VOTE).toEqual({ clear: 0, up: 1, down: 2 });
    expect(hex((w) => writeForumVoteParams(w, 9, 3, FORUM_VOTE.up))).toBe('09000000' + '03000000' + '01000000');
    expect(hex((w) => writeForumVoteParams(w, 9, 3, FORUM_VOTE.clear))).toBe('09000000' + '03000000' + '00000000');
    expect(() => hex((w) => writeForumVoteParams(w, 9, 3, 3 as 0))).toThrow(RangeError);
  });

  it('WatchForumThread: the thread id, the watch bool (golden)', () => {
    expect(hex((w) => writeWatchForumThreadParams(w, 9, true))).toBe('09000000' + '01');
    expect(hex((w) => writeWatchForumThreadParams(w, 9, false))).toBe('09000000' + '00');
  });
});
