import { describe, expect, it } from 'vitest';
import { readGameInviteCode } from '../src/invite-code.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { INVITE_CODE_BUNDLE, writeGameInviteCodeReply, type SyntheticInviteCode } from './protocol/invite-code-bundle.js';

const bundle = new WarappBundle(INVITE_CODE_BUNDLE, 'test');
const read = (c: SyntheticInviteCode | null) => {
  const w = new Writer();
  if (c === null) w.bool(false);
  else writeGameInviteCodeReply(w, c);
  return readGameInviteCode(bundle, new Reader(w.bytes()));
};

describe('readGameInviteCode (#633)', () => {
  it('reads the code, the game made with it and the player cap', () => {
    expect(read({ code: 'AB12cd', gameId: 4242, maxPlayers: 6, other: 9 })).toEqual({ code: 'AB12cd', gameId: 4242, maxPlayers: 6 });
  });

  it('a code whose game is not made yet has gameId null', () => {
    expect(read({ code: 'AB12cd', gameId: null })).toEqual({ code: 'AB12cd', gameId: null, maxPlayers: 4 });
  });

  it('an absent reply is undefined', () => {
    expect(read(null)).toBeUndefined();
  });

  it('a record in another shape throws a format error', () => {
    const other = new WarappBundle(
      INVITE_CODE_BUNDLE.replace('b.k4=P.Ya(a);', ''),
      'test',
    );
    const w = new Writer();
    writeGameInviteCodeReply(w, { gameId: 1 });
    expect(() => readGameInviteCode(other, new Reader(w.bytes()))).toThrow(/unexpected shape/);
  });
});
