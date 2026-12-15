// #629: the private-mail request writers, golden-pinned to the 6.09 bundle's writers as read (UNVERIFIED live).
import { describe, expect, it } from 'vitest';
import { Reader, toHex, Writer } from '../../src/protocol/codec.js';
import {
  Method,
  methodName,
  readCreatePrivateDiscussionReturn,
  writeAddPlayersToPrivateDiscussionParams,
  writeCreatePostParams,
  writeCreatePrivateDiscussionParams,
  writeDeletePrivateDiscussionParams,
  writeGetDiscussionParams,
  writeMarkPrivateDiscussionUnreadParams,
  writeSearchPrivateDiscussionsParams,
} from '../../src/protocol/methods.js';
import { methodTakesAuth } from '../../src/protocol/rpc.js';

const hex = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return toHex(w.bytes()).toUpperCase();
};

describe('private mail methods (protocol 245)', () => {
  it('have the 6.10 method-table ids and take the auth block', () => {
    expect(Method).toMatchObject({
      CreatePrivateDiscussion: 192,
      AddPlayersToPrivateDiscussion: 193,
      DeletePrivateDiscussion: 194,
      MarkPrivateDiscussionUnread: 195,
      SearchPrivateDiscussions: 196,
      CreatePost: 198,
      GetDiscussion: 200,
    });
    for (const id of [192, 193, 194, 195, 196, 198, 200]) {
      expect(methodName(id)).toBeDefined();
      expect(methodTakesAuth(id)).toBe(true);
    }
  });

  it('CreatePrivateDiscussion: subject, present id list, body, no images, allow-additions (golden)', () => {
    expect(
      hex((w) => writeCreatePrivateDiscussionParams(w, { subject: 'Hi', recipients: [7, 0x0100], body: 'Yo', allowAdditions: true })),
    ).toBe('01024869' + '01' + '02000000' + '07000000' + '00010000' + '0102596F' + '00' + '01');
    expect(hex((w) => writeCreatePrivateDiscussionParams(w, { subject: 'a', recipients: [9], body: 'b', allowAdditions: false }))).toBe(
      '010161' + '01' + '01000000' + '09000000' + '010162' + '00' + '00',
    );
  });

  it('CreatePrivateDiscussion refuses no recipients and a bad id before writing', () => {
    expect(() => hex((w) => writeCreatePrivateDiscussionParams(w, { subject: 'a', recipients: [], body: 'b', allowAdditions: false }))).toThrow(
      RangeError,
    );
    expect(() => hex((w) => writeCreatePrivateDiscussionParams(w, { subject: 'a', recipients: [0], body: 'b', allowAdditions: false }))).toThrow(
      RangeError,
    );
  });

  it('reads the CreatePrivateDiscussion reply as one int32, absent when empty', () => {
    const w = new Writer().int32(4242);
    expect(readCreatePrivateDiscussionReturn(new Reader(w.bytes()))).toBe(4242);
    expect(readCreatePrivateDiscussionReturn(new Reader(new Uint8Array()))).toBeUndefined();
  });

  it('AddPlayersToPrivateDiscussion: the thread id, then a present id list (golden)', () => {
    expect(hex((w) => writeAddPlayersToPrivateDiscussionParams(w, 0x0a0b0c0d, [5]))).toBe('0D0C0B0A' + '01' + '01000000' + '05000000');
    expect(() => hex((w) => writeAddPlayersToPrivateDiscussionParams(w, 1, []))).toThrow(RangeError);
  });

  it('DeletePrivateDiscussion: the thread id, then the restore-on-reply bool (golden)', () => {
    expect(hex((w) => writeDeletePrivateDiscussionParams(w, 3, true))).toBe('03000000' + '01');
    expect(hex((w) => writeDeletePrivateDiscussionParams(w, 3, false))).toBe('03000000' + '00');
  });

  it('MarkPrivateDiscussionUnread (6.10): the thread id alone (golden)', () => {
    expect(hex((w) => writeMarkPrivateDiscussionUnreadParams(w, 9100))).toBe('8C230000');
    expect(() => hex((w) => writeMarkPrivateDiscussionUnreadParams(w, 0))).toThrow(RangeError);
  });

  it('SearchPrivateDiscussions: one player id (golden)', () => {
    expect(hex((w) => writeSearchPrivateDiscussionsParams(w, 4569))).toBe('D9110000');
    expect(() => hex((w) => writeSearchPrivateDiscussionsParams(w, -1))).toThrow(RangeError);
  });

  it('CreatePost: the thread id, the text, no images (golden)', () => {
    expect(hex((w) => writeCreatePostParams(w, 2, 'ok'))).toBe('02000000' + '01026F6B' + '00');
  });

  it('GetDiscussion: thread id, first post, count, the header-only bool (golden)', () => {
    expect(hex((w) => writeGetDiscussionParams(w, { discussionId: 2, start: 20, count: 20, headerOnly: false }))).toBe(
      '02000000' + '14000000' + '14000000' + '00',
    );
    expect(hex((w) => writeGetDiscussionParams(w, { discussionId: 2, start: 0, count: 1, headerOnly: true }))).toBe(
      '02000000' + '00000000' + '01000000' + '01',
    );
    expect(() => hex((w) => writeGetDiscussionParams(w, { discussionId: 2, start: -1, count: 1, headerOnly: true }))).toThrow(RangeError);
  });
});
