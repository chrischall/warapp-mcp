// A hand-written synthetic bundle carrying the classes a GetFriends reply reads (GetFriendsReturn →
// PlayerInfo), in the same *shape* as war.app's generated readers and with the PlayerInfo fields read in
// the documented order (docs/WEB-PROTOCOL.md, Friends and blocks): two int32 turn speeds, an optional clan,
// an optional colour, an optional ladder bitfield, two bools, an optional date, an int32, the name, a date,
// the player id, then four int32s; the return record carries the list, then a date. Every var, field name
// and value here is made up; nothing is taken from the real bundle. `writeGetFriendsReturn` encodes
// matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

export const FRIENDS_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Ffr(){}function Fpi(){}function Fcp(){}function Fco(){}',
  'W["warlight.shared.GetFriendsReturn"]=Ffr;',
  'Ffr.Ha=function(a,b,d){null==d&&(d=244);return Ffr.rd(a,d)};',
  'Ffr.rd=function(a,b){var d=new Ffr,e=a.Ua()?P.Sd(a,function(){return a.Ua()?Fpi.Ha(a,d,b):null}):null;' +
    'd.l1=e;d.l2=P.Td(a);return d};',
  'W["warlight.shared.PlayerInfo"]=Fpi;',
  'Fpi.Ha=function(a,b,d){null==d&&(d=244);return Fpi.rd(a,d)};',
  'Fpi.rd=function(a,b){var d=new Fpi;d.g0=P.Ya(a);d.g1=P.Ya(a);d.g2=a.Ua()?Fcp.Ha(a,d,b):null;' +
    'd.g3=a.Ua()?Fco.Ha(a,d,b):null;d.g4=a.Ua()?P.Ya(a):null;d.g5=P.Yc(a);d.g6=P.Yc(a);' +
    'd.g7=a.Ua()?P.Td(a):null;d.g8=P.Ya(a);d.g9=P.wc(a);d.h0=P.Td(a);d.h1=P.Ya(a);d.h2=P.Ya(a);' +
    'd.h3=P.Ya(a);d.h4=P.Ya(a);d.h5=P.Ya(a);return d};',
  'W["warlight.shared.ClanPlayerInfo"]=Fcp;',
  'Fcp.Ha=function(a,b,d){var e=new Fcp;e.c1=P.Ya(a);e.c2=P.wc(a);return e};',
  'W["warlight.shared.FriendsTestColor"]=Fco;',
  'Fco.Ha=function(a,b,d){var e=new Fco;e.k=P.Ya(a);return e};',
].join('\n');

/** One synthetic friend. Everything but `id` and `name` is a field the parser must never pass on. */
export interface SyntheticFriend {
  id: number;
  name: string | null;
  /** The clan the record carries (never reported). */
  clan?: { id: number; name: string } | null;
  /** The last time the player was online (never reported). */
  lastOnline?: Date | null;
  /** The games played together (never reported). */
  gamesTogether?: number;
}

function writeFriend(w: Writer, f: SyntheticFriend): void {
  w.int32(86_400).int32(120);
  const clan = f.clan === undefined ? { id: 77, name: 'Synthetic Clan' } : f.clan;
  if (clan === null) w.bool(false);
  else w.bool(true).int32(clan.id).string(clan.name);
  w.bool(true).int32(5);
  w.bool(true).int32(31);
  w.bool(true).bool(false);
  const last = f.lastOnline === undefined ? new Date(Date.UTC(2026, 10, 20, 8, 0, 0)) : f.lastOnline;
  if (last === null) w.bool(false);
  else w.bool(true).date(last);
  w.int32(42).string(f.name).date(new Date(Date.UTC(2026, 10, 21, 9, 0, 0))).int32(f.id);
  w.int32(3).int32(0).int32(f.gamesTogether ?? 12).int32(0);
}

/**
 * A GetFriends result: the result-present flag, then the return record (the list, each entry with its
 * present flag, then a date). `null` writes an absent list; a `null` entry an absent one.
 */
export function writeGetFriendsReturn(w: Writer, friends: Array<SyntheticFriend | null> | null): void {
  w.bool(true);
  if (friends === null) w.bool(false);
  else {
    w.bool(true).int32(friends.length);
    for (const f of friends) {
      if (f === null) w.bool(false);
      else writeFriend(w.bool(true), f);
    }
  }
  w.date(new Date(Date.UTC(2026, 10, 28, 12, 0, 0)));
}
