// Game invite codes (#633): the reply of GetGameByInviteCode (295), a `warlight.shared.GameInviteCode`, decoded by
// the client bundle's own reader by type name and its fields by read order (docs/WEB-PROTOCOL.md "Invitations and
// invite codes"). READ FROM THE BUNDLE, UNVERIFIED live.
//
// The record's five fields: the code (a nullable string), a datetime, the game made with the code (an optional int32;
// absent while its creator has not made the game — the client then shows a "waiting" screen and asks again every few
// seconds), the most players a game made with the code may have (the create screen shows it as "Max players"), and an
// int32 the client never shows. Only the code, the game id and the cap are kept; the datetime and the last int32 are
// not reported (what they mean is not known).

import { McpToolError } from '@chrischall/mcp-utils';
import type { ClassReader } from './live.js';
import type { Reader } from './protocol/codec.js';
import { fields, isObj } from './protocol/decoded.js';

export const GAME_INVITE_CODE = 'warlight.shared.GameInviteCode';
const GAME_INVITE_CODE_FIELDS = 5;
const GC = { code: 0, gameId: 2, maxPlayers: 3 } as const;

/** war.app's answer for a code it does not know (`GameInviteCodeKeyNotFound`; the client says "Invalid code!"). */
export const INVITE_CODE_NOT_FOUND = 651;

export interface GameInviteCode {
  code: string | null;
  /** The game made with the code; `null` while it is not made yet. */
  gameId: number | null;
  /** The player cap of a game made with the code; `null` when it does not read. */
  maxPlayers: number | null;
}

/** The record arrived in a shape this server does not know (the client changed). */
export class InviteCodeFormatError extends McpToolError {
  constructor(detail: string) {
    super(`war.app's invite-code reply arrived in an unexpected shape (${detail}).`, {
      kind: 'unknown',
      hint: 'The war.app client may have changed.',
    });
    this.name = 'InviteCodeFormatError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** A GetGameByInviteCode result (the body at its result-present flag); `undefined` when absent. */
export function readGameInviteCode(bundle: ClassReader, body: Reader): GameInviteCode | undefined {
  if (!body.bool()) return undefined;
  const rec = bundle.readClass(GAME_INVITE_CODE, body);
  if (!isObj(rec) || rec.$type !== GAME_INVITE_CODE) throw new InviteCodeFormatError('no GameInviteCode');
  const f = fields(rec);
  if (f.length !== GAME_INVITE_CODE_FIELDS) {
    throw new InviteCodeFormatError(`a GameInviteCode has ${f.length} fields, not ${GAME_INVITE_CODE_FIELDS}`);
  }
  const code = f[GC.code];
  const gameId = f[GC.gameId];
  const max = f[GC.maxPlayers];
  if (!(code === null || typeof code === 'string') || !(gameId === null || isInt(gameId))) {
    throw new InviteCodeFormatError('a GameInviteCode lacks its fields');
  }
  return { code, gameId, maxPlayers: isInt(max) ? max : null };
}
