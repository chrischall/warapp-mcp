// The two frames a mod's own actions travel in: GameCustomMessage (the client's SendGameCustomMessage) and a
// GameOrderCustom inside SendOrders. Layouts read from the client bundle's writers, golden-pinned, UNVERIFIED live.
import { describe, expect, it } from 'vitest';
import { modTableXml, parseModTable, type ModTable } from '../../src/mod-data.js';
import { Writer } from '../../src/protocol/codec.js';
import { Method, writeCustomOrder, writePlayCustomCardOrder, writeGameCustomMessageParams, writeSendOrdersParams } from '../../src/protocol/methods.js';

const hex = (fill: (w: Writer) => void) => {
  const w = new Writer();
  fill(w);
  return Buffer.from(w.bytes()).toString('hex');
};
const utf8 = (s: string) => Buffer.from(s, 'utf8').toString('hex');
/** A present string of fewer than 128 bytes. */
const str = (s: string) => `01${Buffer.byteLength(s).toString(16).padStart(2, '0')}${utf8(s)}`;

describe('modTableXml', () => {
  it("writes a table as the client's serializer does: typed scalars in attributes under <m>", () => {
    const t: ModTable = new Map<string, string | number | boolean | null>([['Message', 'Propose'], ['TargetPlayerID', 123], ['On', true], ['Off', false], ['None', null]]);
    expect(modTableXml(t)).toBe(
      '<m><e k="s|Message" v="s|Propose" /><e k="s|TargetPlayerID" v="i|123" /><e k="s|On" v="b|1" /><e k="s|Off" v="b|0" /><e k="s|None" v="null" /></m>',
    );
  });

  it('round-trips through the parser: nested tables, number keys, fractions and text that needs escaping', () => {
    const t: ModTable = new Map<string | number, never>() as ModTable;
    t.set('Text', 'a "quoted" <b> & \'c\'\nline\ttab');
    t.set(1, 2.5);
    t.set('Inner', new Map<string | number, number>([[1, 7], [2, -8]]));
    const xml = modTableXml(t);
    expect(xml).not.toMatch(/\n|\t/);
    expect(parseModTable(xml)).toEqual(t);
  });

  it('refuses what XML or the format cannot carry', () => {
    expect(() => modTableXml(new Map([['x', 'a\u0000b']]))).toThrow(RangeError);
    expect(() => modTableXml(new Map([['x', Number.NaN]]))).toThrow(RangeError);
  });
});

describe('GameCustomMessage (51)', () => {
  it('writes the game, the mod, the hook flag and the payload text', () => {
    expect(Method.GameCustomMessage).toBe(51);
    expect(hex((w) => writeGameCustomMessageParams(w, { gameId: 1, modId: 191, payload: '<m></m>' }))).toBe(
      '01000000' + 'bf000000' + '01' + str('<m></m>'),
    );
  });
});

describe('GameOrderCustom', () => {
  const order = { message: 'Breaking', payload: 'X_22', modId: 191 };
  const bytes =
    '17' + // tag 23
    '00' + // no cost
    str('Breaking') +
    str('{"ModID":191}') +
    '00' + // no phase
    str('X_22') +
    '09030000' + '00' + '00'; // the order base

  it('writes the tag, message, metadata naming the mod, no phase, the payload, then the order base', () => {
    expect(hex((w) => writeCustomOrder(w, { playerId: 777, ...order }))).toBe(bytes);
  });

  it("is written last in SendOrders, after every other order, as the client's append leaves it", () => {
    const got = hex((w) =>
      writeSendOrdersParams(w, 1, 777, [{ kind: 'custom', ...order }, { kind: 'card', card: 'Sanctions', cardId: '0'.repeat(32), player: 5 }, { kind: 'deploy', territoryId: 9, armies: 5 }], 3),
    );
    expect(got.startsWith('01000000' + '01' + '03000000')).toBe(true);
    expect(got.endsWith('01' + bytes + '03000000' + '0000')).toBe(true);
  });

  it('a purchase carries its gold (resource type 1) and its phase, and runs in that phase', () => {
    const buy = { message: 'Buy', payload: 'P_1', modId: 5, gold: 40, phase: 25 };
    const want = '17' + '01' + '01000000' + '01000000' + '28000000' + str('Buy') + str('{"ModID":5}') + '01' + '19' + str('P_1') + '09030000' + '00' + '00';
    expect(hex((w) => writeCustomOrder(w, { playerId: 777, ...buy }))).toBe(want);
    const move = { kind: 'move' as const, from: 1, to: 2, armies: 3 };
    const got = hex((w) => writeSendOrdersParams(w, 1, 777, [{ kind: 'deploy', territoryId: 9, armies: 5 }, move, { kind: 'custom', ...buy }], 3));
    const alone = (o: typeof move) => hex((w) => writeSendOrdersParams(w, 1, 777, [o], 3)).slice('0100000001'.length + 8, -('03000000' + '0000').length);
    expect(got.endsWith(`01${want}${alone(move)}030000000000`)).toBe(true);
  });

  it('refuses text past the client\'s limits', () => {
    expect(() => hex((w) => writeCustomOrder(w, { playerId: 1, ...order, message: 'x'.repeat(513) }))).toThrow(RangeError);
    expect(() => hex((w) => writeCustomOrder(w, { playerId: 1, ...order, payload: 'x'.repeat(1025) }))).toThrow(RangeError);
  });
});

describe('GameOrderPlayCardCustom', () => {
  const play = { cardId: '0123456789abcdef0123456789abcdef', cardType: 1000003, message: 'Create', payload: 'F_7', phase: 100 };

  it("writes the tag, the card type, the line, no metadata, the payload, the phase, the card's GUID, then the order base", () => {
    const guid = hex((w) => w.guid(play.cardId));
    expect(hex((w) => writePlayCustomCardOrder(w, { playerId: 777, ...play }))).toBe(
      '19' + '43420f00' + str('Create') + '00' + str('F_7') + '64' + guid + '09030000' + '00' + '00',
    );
  });

  it('refuses text past the limits', () => {
    expect(() => hex((w) => writePlayCustomCardOrder(w, { playerId: 1, ...play, payload: 'x'.repeat(1025) }))).toThrow(RangeError);
  });
});
