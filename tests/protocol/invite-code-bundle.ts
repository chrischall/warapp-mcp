// A hand-written synthetic bundle carrying the class a GetGameByInviteCode reply reads (#633),
// `warlight.shared.GameInviteCode`, in the same *shape* as war.app's generated readers and with its five fields
// in the documented order (docs/WEB-PROTOCOL.md "Invitations and invite codes"): the code (a nullable string),
// a datetime, the game id (an optional int32), the player cap, and an int32 the client does not show. Every var,
// field name and value here is made up; nothing is taken from the real bundle. `writeGameInviteCodeReply`
// encodes matching bytes with this project's Writer.
import type { Writer } from '../../src/protocol/codec.js';
import { REQUIRED_HELPER_DEFS } from './mini-bundle.js';

export const INVITE_CODE_BUNDLE = [
  REQUIRED_HELPER_DEFS,
  'function Icx(){}',
  'W["warlight.shared.GameInviteCode"]=Icx;',
  'Icx.Ha=function(a){return Icx.rd(a)};',
  'Icx.rd=function(a){var b=new Icx;b.k0=P.wc(a);b.k1=P.Td(a);b.k2=a.Ua()?new Z(P.Ya(a)):new Z;' +
    'b.k3=P.Ya(a);b.k4=P.Ya(a);return b};',
].join('\n');

/** One synthetic invite-code record. */
export interface SyntheticInviteCode {
  code?: string | null;
  /** The game made with the code; absent (null) while the creator has not made it yet. */
  gameId?: number | null;
  maxPlayers?: number;
  /** The int32 the client does not show. */
  other?: number;
}

/** A GetGameByInviteCode result: the result-present flag, then the GameInviteCode record. */
export function writeGameInviteCodeReply(w: Writer, c: SyntheticInviteCode): void {
  w.bool(true)
    .string(c.code === undefined ? 'TESTCODE' : c.code)
    .date(new Date(Date.UTC(2026, 10, 20, 12, 0, 0)));
  if (c.gameId === null || c.gameId === undefined) w.bool(false);
  else w.bool(true).int32(c.gameId);
  w.int32(c.maxPlayers ?? 4).int32(c.other ?? 0);
}
