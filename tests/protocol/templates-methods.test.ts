// #635: the template and create-game encoders and readers, pinned to the bytes read from the client bundle's
// writers (protocol 244). UNVERIFIED live. Synthetic values only.
import { describe, expect, it } from 'vitest';
import { Reader, toHex, Writer } from '../../src/protocol/codec.js';
import {
  AI_INVITE,
  Method,
  methodName,
  OPEN_SEAT_INVITE,
  readCreateGameReturn,
  readFreeModGameStatus,
  readGameInviteCode,
  writeCreateGameInviteCodeParams,
  writeCreateGameParams,
  writeGetTemplateParams,
  writeGetTemplatesByIdParams,
  writeGetTemplatesParams,
} from '../../src/protocol/methods.js';
import { methodTakesAuth } from '../../src/protocol/rpc.js';

const hex = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return toHex(w.bytes()).toUpperCase();
};
const rd = (write: (w: Writer) => void) => {
  const w = new Writer();
  write(w);
  return new Reader(w.bytes());
};

describe('the method ids (protocol 244, MessageType)', () => {
  it('names the template and create-game methods', () => {
    expect([Method.CreateGame, Method.GetTemplates, Method.GetTemplatesByID, Method.GetTemplate, Method.GetFreeModGameStatus, Method.CreateGameInviteCode]).toEqual([
      33, 134, 135, 138, 266, 294,
    ]);
    expect(methodName(266)).toBe('GetFreeModGameStatus');
  });

  it('sends GetTemplate with no auth block, and every other one with it', () => {
    expect(methodTakesAuth(Method.GetTemplate)).toBe(false);
    for (const m of [Method.CreateGame, Method.GetTemplates, Method.GetTemplatesByID, Method.GetFreeModGameStatus, Method.CreateGameInviteCode]) {
      expect(methodTakesAuth(m), String(m)).toBe(true);
    }
  });
});

describe('template reads', () => {
  it('GetTemplates: the type byte, 2 (my templates)', () => {
    expect(hex((w) => writeGetTemplatesParams(w))).toBe('02');
  });

  it('GetTemplatesByID: a present int list', () => {
    expect(hex((w) => writeGetTemplatesByIdParams(w, [1, 258]))).toBe('01' + '02000000' + '01000000' + '02010000');
    expect(() => writeGetTemplatesByIdParams(new Writer(), [])).toThrow(RangeError);
    expect(() => writeGetTemplatesByIdParams(new Writer(), [0])).toThrow(RangeError);
    expect(() => writeGetTemplatesByIdParams(new Writer(), Array.from({ length: 51 }, (_, i) => i + 1))).toThrow(RangeError);
  });

  it('GetTemplate: the int32 id, then the level flag false', () => {
    expect(hex((w) => writeGetTemplateParams(w, 0x01020304))).toBe('04030201' + '00');
    expect(() => writeGetTemplateParams(new Writer(), -1)).toThrow(RangeError);
  });
});

describe('the free-mod-game status', () => {
  it('reads a present date, the coins, a game id, its name and the state', () => {
    const when = new Date(Date.UTC(2026, 10, 30));
    expect(readFreeModGameStatus(rd((w) => w.bool(true).bool(true).date(when).int32(5).bool(true).int32(77).string('g').int32(2)))).toEqual({
      availableAgain: when,
      coinsPerPlayer: 5,
      gameId: 77,
      gameName: 'g',
      state: 2,
    });
    expect(readFreeModGameStatus(rd((w) => w.bool(true).bool(false).int32(5).bool(false).string(null).int32(1)))).toMatchObject({
      availableAgain: null,
      gameId: null,
      state: 1,
    });
    expect(readFreeModGameStatus(rd((w) => w.bool(false)))).toBeUndefined();
  });
});

describe('CreateGameInviteCode', () => {
  it('writes an optional seat count', () => {
    expect(hex((w) => writeCreateGameInviteCodeParams(w))).toBe('00');
    expect(hex((w) => writeCreateGameInviteCodeParams(w, 3))).toBe('01' + '03000000');
    expect(() => writeCreateGameInviteCodeParams(new Writer(), 0)).toThrow(RangeError);
  });

  it('reads the code, a date, an optional game id and two ints', () => {
    const when = new Date(Date.UTC(2026, 10, 30));
    expect(readGameInviteCode(rd((w) => w.bool(true).string('Ab12').date(when).bool(false).int32(4).int32(5)))).toEqual({
      code: 'Ab12',
      date: when,
      gameId: null,
      n3: 4,
      n4: 5,
    });
    expect(readGameInviteCode(rd((w) => w.bool(true).string('Ab12').date(null).bool(true).int32(9).int32(0).int32(0)))?.gameId).toBe(9);
    expect(readGameInviteCode(rd((w) => w.bool(false)))).toBeUndefined();
  });
});

describe('CreateGame', () => {
  const settings = Uint8Array.of(2, 0xaa, 0xbb);

  it('writes the present invite list (each present: invite, optional slot, team), the team size, then the present start settings', () => {
    expect(
      hex((w) =>
        writeCreateGameParams(w, {
          players: [
            { invite: '123456', team: -1 },
            { invite: OPEN_SEAT_INVITE, team: 1, slot: 2 },
          ],
          teamsOf: 0,
          settings,
        }),
      ),
    ).toBe(
      '01' +
        '02000000' +
        // '123456': the record present, the string present, length 6, the text; no slot; team -1
        ('01' + '01' + '06' + '313233343536' + '00' + 'FFFFFFFF') +
        // the open seat: present, the string present, length 21, the text; slot 2; team 1
        ('01' + '01' + '15' + Buffer.from(OPEN_SEAT_INVITE).toString('hex').toUpperCase() + '01' + '02000000' + '01000000') +
        '00000000' +
        '01' +
        '02AABB',
    );
  });

  it('writes an empty list for an invite-code game', () => {
    expect(hex((w) => writeCreateGameParams(w, { players: [], teamsOf: 2, settings }))).toBe('01' + '00000000' + '02000000' + '01' + '02AABB');
  });

  it('refuses an invite, team, team size or settings it cannot send', () => {
    const w = new Writer();
    expect(() => writeCreateGameParams(w, { players: [{ invite: 'someone@example.com', team: -1 }], teamsOf: 0, settings })).toThrow(/not an invite/);
    expect(() => writeCreateGameParams(w, { players: [{ invite: AI_INVITE, team: -2 }], teamsOf: 0, settings })).toThrow(/not a team/);
    expect(() => writeCreateGameParams(w, { players: [], teamsOf: -1, settings })).toThrow(/team size/);
    expect(() => writeCreateGameParams(w, { players: [], teamsOf: 0, settings: Uint8Array.of(3) })).toThrow(/GameStartSettings/);
  });

  it('reads the new game id and the vacation flag', () => {
    expect(readCreateGameReturn(rd((w) => w.bool(true).int32(4242).bool(true)))).toEqual({ gameId: 4242, vacationEnded: true });
    expect(readCreateGameReturn(rd((w) => w.bool(false)))).toBeUndefined();
  });
});
