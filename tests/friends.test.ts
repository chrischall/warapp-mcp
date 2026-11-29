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

  // Each variant changes one reader of the synthetic bundle, so the record arrives in a shape the parser refuses.
  const variant = (from: string, to: string) => {
    expect(FRIENDS_BUNDLE).toContain(from);
    return new WarappBundle(`${MY_GAMES_BUNDLE}\n${FRIENDS_BUNDLE.replace(from, to)}`, 'test');
  };

  it('refuses an entry that is not a PlayerInfo', () => {
    const odd = variant('Fpi.Ha(a,d,b):null}', 'Fco.Ha(a,d,b):null}');
    const w = new Writer().bool(true).bool(true).int32(1).bool(true).int32(5).date(new Date(Date.UTC(2026, 10, 28)));
    expect(() => readFriends(odd, new Reader(w.bytes()))).toThrow(/an entry is not a PlayerInfo/);
  });

  it('refuses a PlayerInfo whose name is not a string', () => {
    const odd = variant('d.g9=P.wc(a)', 'd.g9=P.Yc(a)');
    expect(() => readFriends(odd, reply([{ id: 5, name: null }]))).toThrow(/lacks its id or name/);
  });

  it('refuses a return record of another type, field count or list', () => {
    const otherType = variant('return Ffr.rd(a,d)};', 'return Fco.Ha(a,b,d)};');
    expect(() => readFriends(otherType, new Reader(new Writer().bool(true).int32(1).bytes()))).toThrow(/no GetFriendsReturn/);
    const oneField = variant('d.l2=P.Td(a);', '');
    expect(() => readFriends(oneField, reply([]))).toThrow(/has 1 fields, not 2/);
    const notList = variant('e=a.Ua()?P.Sd(a,function(){return a.Ua()?Fpi.Ha(a,d,b):null}):null;', 'e=P.Ya(a);');
    expect(() => readFriends(notList, new Reader(new Writer().bool(true).int32(3).date(null).bytes()))).toThrow(/no friends list/);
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

  it('reads each blocked id once', () => {
    expect(readBlockedIds(page({ blocked: [7, 8, 7] }), bundle)).toEqual([7, 8]);
  });

  // The same parameters with a product record ahead of the block list (writeInitParameters writes none).
  const withProduct = (a: SyntheticAccount, b: WarappBundle) => {
    const inner = new Writer();
    writeInitParameters(inner, a);
    const w = new Writer().bool(true).int32(3).raw(inner.bytes().slice(1));
    return readBlockedIds(`<html><script>start("${encodeStartupBytes(w.bytes())}")</script></html>`, b);
  };

  it('reads the block list past a product record', () => {
    expect(withProduct({ blocked: [42] }, bundle)).toEqual([42]);
  });

  it('is unknown when the record ahead of the list is not a product', () => {
    const odd = new WarappBundle(`${MY_GAMES_BUNDLE.replace('W["warlight.shared.Product"]=Ipd;', 'W["warlight.shared.OtherThing"]=Ipd;')}\n${FRIENDS_BUNDLE}`, 'test');
    expect(withProduct({ blocked: [42] }, odd)).toBeUndefined();
  });

  it('is unknown when the block list holds something other than ids', () => {
    const from = 'e.i1=a.Ua()?P.Sd(a,function(){return P.Ya(a)})';
    expect(MY_GAMES_BUNDLE).toContain(from);
    const odd = new WarappBundle(`${MY_GAMES_BUNDLE.replace(from, 'e.i1=a.Ua()?P.Sd(a,function(){return P.Yc(a)})')}\n${FRIENDS_BUNDLE}`, 'test');
    const w = new Writer().bool(false).bool(true).list([true], (ww, v) => ww.bool(v)).string('test@example.com').bool(true);
    for (let i = 0; i < 33; i++) {
      if (i === 18 || i === 32) w.bool(false);
      else w.int32(1000 + i);
    }
    w.bool(false).string('OpenGames');
    expect(readBlockedIds(`<html><script>start("${encodeStartupBytes(w.bytes())}")</script></html>`, odd)).toBeUndefined();
  });
});
