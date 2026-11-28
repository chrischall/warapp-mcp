// #641: the friends list (GetFriends → GetFriendsReturn → PlayerInfo) and the block list (the page's
// startup parameters), read through an allowlist: ids and names only. Synthetic bytes only.
import { describe, expect, it } from 'vitest';
import { readBlockedIds, readFriends, FriendsFormatError } from '../src/friends.js';
import { encodeStartupBytes } from '../src/join-color.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { FRIENDS_BUNDLE, writeGetFriendsReturn, type SyntheticFriend } from './protocol/friends-bundle.js';
import { MY_GAMES_BUNDLE, writeInitParameters, type SyntheticAccount } from './protocol/my-games-bundle.js';

const bundle = new WarappBundle(`${MY_GAMES_BUNDLE}\n${FRIENDS_BUNDLE}`, 'test');

const reply = (friends: Array<SyntheticFriend | null> | null) => {
  const w = new Writer();
  writeGetFriendsReturn(w, friends);
  return new Reader(w.bytes());
};

const page = (a: SyntheticAccount) => {
  const w = new Writer();
  writeInitParameters(w, a);
  return `<html><script>start("${encodeStartupBytes(w.bytes())}")</script></html>`;
};

describe('readFriends (#641)', () => {
  it('keeps only each friend\'s id and name: no clan, last-online time, games together or any other field', () => {
    const got = readFriends(bundle, reply([
      { id: 123456, name: 'Alice', clan: { id: 9, name: 'Secret Clan' }, lastOnline: new Date(Date.UTC(2026, 0, 2)), gamesTogether: 99 },
      { id: 654321, name: 'Bob', clan: null, lastOnline: null },
    ]));
    expect(got).toEqual([
      { playerId: 123456, name: 'Alice' },
      { playerId: 654321, name: 'Bob' },
    ]);
    const text = JSON.stringify(got);
    expect(text).not.toContain('Secret Clan');
    expect(text).not.toContain('2026');
    expect(text).not.toContain('99');
  });

  it('reads an absent list, or no result at all, as no friends; drops absent entries', () => {
    expect(readFriends(bundle, reply(null))).toEqual([]);
    expect(readFriends(bundle, new Reader(new Writer().bool(false).bytes()))).toEqual([]);
    expect(readFriends(bundle, reply([null, { id: 5, name: 'Cy' }]))).toEqual([{ playerId: 5, name: 'Cy' }]);
  });

  it('a nameless friend keeps its id with a null name', () => {
    expect(readFriends(bundle, reply([{ id: 5, name: null }]))).toEqual([{ playerId: 5, name: null }]);
  });

  it('refuses a reply in another shape rather than misreading it', () => {
    const odd = new WarappBundle(
      `${FRIENDS_BUNDLE.replace('d.h5=P.Ya(a);', '')}`,
      'test',
    );
    expect(() => readFriends(odd, reply([{ id: 5, name: 'Cy' }]))).toThrow(FriendsFormatError);
  });
});

describe('readBlockedIds (#641)', () => {
  it('reads the blocked players\' ids from the page\'s startup parameters', () => {
    expect(readBlockedIds(page({ blocked: [111111, 222222] }), bundle)).toEqual([111111, 222222]);
  });

  it('an empty or absent list is no one blocked', () => {
    expect(readBlockedIds(page({ blocked: [] }), bundle)).toEqual([]);
    expect(readBlockedIds(page({ blocked: null }), bundle)).toEqual([]);
  });

  it('is unknown (undefined) on a signed-out page or a page with no startup parameters', () => {
    expect(readBlockedIds(page({ signedOut: true, blocked: [1] }), bundle)).toBeUndefined();
    expect(readBlockedIds('<html>nothing here</html>', bundle)).toBeUndefined();
  });

  it('never returns the auth-like string the parameters carry', () => {
    const got = readBlockedIds(page({ blocked: [7], secret: 'test@example.com' }), bundle);
    expect(JSON.stringify(got)).not.toContain('example.com');
  });
});
