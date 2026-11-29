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

  const variant = (from: string, to: string) => {
    expect(INVITE_CODE_BUNDLE).toContain(from);
    return new WarappBundle(INVITE_CODE_BUNDLE.replace(from, to), 'test');
  };
  const day = new Date(Date.UTC(2026, 10, 20, 12, 0, 0));

  it('refuses a record of another type', () => {
    const other = new WarappBundle(
      `${INVITE_CODE_BUNDLE.replace('Icx.Ha=function(a){return Icx.rd(a)};', 'Icx.Ha=function(a){var b=new Ixq;b.q=P.Ya(a);return b};')}\nfunction Ixq(){}W["warlight.shared.SomethingElse"]=Ixq;`,
      'test',
    );
    expect(() => readGameInviteCode(other, new Reader(new Writer().bool(true).int32(1).bytes()))).toThrow(/no GameInviteCode/);
  });

  it('refuses a code that is not a string', () => {
    const odd = variant('b.k0=P.wc(a);', 'b.k0=P.Ya(a);');
    const w = new Writer().bool(true).int32(77).date(day).bool(false).int32(4).int32(0);
    expect(() => readGameInviteCode(odd, new Reader(w.bytes()))).toThrow(/lacks its fields/);
  });

  it('reads a player cap that is not a number as null', () => {
    const odd = variant('b.k3=P.Ya(a);', 'b.k3=P.wc(a);');
    const w = new Writer().bool(true).string('AB12cd').date(day).bool(true).int32(9).string('four').int32(0);
    expect(readGameInviteCode(odd, new Reader(w.bytes()))).toEqual({ code: 'AB12cd', gameId: 9, maxPlayers: null });
  });
});
