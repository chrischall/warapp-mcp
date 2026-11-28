// The signed-in account's friends and block list (#641). Read from the client bundle, UNVERIFIED live
// (docs/WEB-PROTOCOL.md, Friends and blocks).
//
// Friends: a GetFriends reply (method 0, auth only), `GetFriendsReturn` → a list of `PlayerInfo`,
// decoded by the client bundle's own readers by stable type name, fields by read order. A PlayerInfo
// also carries the friend's clan, colour, ladder flags, membership, last-online time, level, turn
// speeds and games played together: the parser projects an ALLOWLIST — the player id and the name —
// and nothing else ever leaves it.
//
// Blocks: GetFriendsReturn holds no block list. The client keeps it in the startup parameters every
// war.app page that runs the client carries (`InitParameters`, its second field: an optional list of
// the blocked players' ids; ids only, no names), read with src/join-color.ts' startup-string reader.

import { McpToolError } from '@chrischall/mcp-utils';
import { fromStartupParameters, signedInPlayerOf } from './join-color.js';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj } from './protocol/decoded.js';

export const GET_FRIENDS_RETURN = 'warlight.shared.GetFriendsReturn';
export const PLAYER_INFO = 'warlight.shared.PlayerInfo';
const PRODUCT = 'warlight.shared.Product';

/** PlayerInfo's field count and the two positions read (read order). */
export const PLAYER_INFO_FIELDS = 16;
const PI = { name: 9, playerId: 11 } as const;

/** InitParameters' block list position (read order): the field after the optional product. */
const IP = { product: 0, blocked: 1 } as const;

/** One friend, as a tool reports it: the id and the name, nothing else. */
export interface Friend {
  /** The player's war.app id (the in-game id: a GameFeed id without its check digits). */
  playerId: number;
  /** The name as war.app sends it (the player's own words); `null` when it sent none. */
  name: string | null;
}

/** The GetFriends reply arrived in a shape this server does not understand. */
export class FriendsFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's friends list arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed; the friends list can still be read in the war.app tab.',
    });
    this.name = 'FriendsFormatError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function friendOf(p: unknown): Friend {
  if (!isObj(p) || p.$type !== PLAYER_INFO) throw new FriendsFormatError('an entry is not a PlayerInfo');
  const f = fields(p);
  if (f.length !== PLAYER_INFO_FIELDS) throw new FriendsFormatError(`a PlayerInfo has ${f.length} fields, not ${PLAYER_INFO_FIELDS}`);
  const name = f[PI.name];
  const playerId = f[PI.playerId];
  if (!(name === null || typeof name === 'string') || !isInt(playerId)) throw new FriendsFormatError('a PlayerInfo lacks its id or name');
  // The allowlist: only these two fields ever leave the parser.
  return { playerId, name };
}

/** Read a GetFriends result (the body positioned at the result-present flag): ids and names only. */
export function readFriends(bundle: ClassReader, body: Reader): Friend[] {
  if (!body.bool()) return [];
  const ret = bundle.readClass(GET_FRIENDS_RETURN, body);
  if (!isObj(ret) || ret.$type !== GET_FRIENDS_RETURN) throw new FriendsFormatError('no GetFriendsReturn');
  const f = fields(ret);
  if (f.length !== 2) throw new FriendsFormatError(`a GetFriendsReturn has ${f.length} fields, not 2`);
  const [list] = f;
  if (!(list === null || Array.isArray(list))) throw new FriendsFormatError('no friends list');
  return (list ?? []).filter((p) => p !== null).map(friendOf);
}

/**
 * The ids of the players the signed-in account has blocked, from the startup parameters a war.app page
 * carries; `undefined` when the page has none that read as a signed-in account's (signed out, or the
 * client changed). Never throws; never returns anything else the parameters carry.
 */
export function readBlockedIds(html: string, bundle: ClassReader): number[] | undefined {
  return fromStartupParameters(html, bundle, (params) => {
    if (!signedInPlayerOf(params)) return undefined;
    const f = fields(params);
    const product = f[IP.product];
    const blocked = f[IP.blocked];
    if (!(product === null || (isObj(product) && product.$type === PRODUCT))) return undefined;
    if (blocked === null) return [];
    if (!Array.isArray(blocked) || !blocked.every(isInt)) return undefined;
    return [...new Set(blocked)];
  });
}
