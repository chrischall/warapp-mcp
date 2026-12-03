// #837 items 5 and 8: fewer false disclosure warnings, and my own private words repeated elsewhere. Warnings only.
// Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { detectDisclosures, type DisclosureInput } from '../../src/analysis/disclosure.js';
import { newAgreement, type Agreement } from '../../src/analysis/relations.js';

const ME = 1001;
const ANN = 2002;
const BOB = 3003;
const CAT = 4004;
const DAN = 5005;
const players = [
  { id: ME, name: 'Mememe' },
  { id: ANN, name: 'Annabel' },
  { id: BOB, name: 'Bobcat' },
  { id: CAT, name: 'Charlie' },
  { id: DAN, name: 'Dandelion' },
];
const truceWith = (id: number, scope: Agreement['terms']['scope'] = 'all'): Agreement => newAgreement('a3', id, 'agreed', 4, { scope, noticeTurns: 1 });
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({ text: 'hello', me: ME, readers: [ANN, BOB], players, agreements: [], ...o });
const kinds = (o: Partial<DisclosureInput>) => detectDisclosures(base(o)).map((d) => d.kind);

describe('numbers (#837 item 5)', () => {
  it('a bonus value is public: "bonus" is no army word, and "+N bonus" is no figure of mine', () => {
    expect(kinds({ text: 'See you on turn 5 with my bonus done' })).toEqual([]);
    expect(kinds({ text: 'I will grab that +5 bonus' })).toEqual([]);
    expect(kinds({ text: 'my bonuses are worth 7 now' })).toEqual([]);
  });
  it('still flags my income or armies', () => {
    expect(kinds({ text: 'I have 12 income and 40 armies' })).toEqual(['numbers']);
    expect(kinds({ text: 'my +5 bonus puts me at 14 income' })).toEqual(['numbers']);
  });
});

describe('plans: "break" (#837 item 5)', () => {
  const territories = new Map([[77, 'Northmarch']]);
  const bonuses = new Map([[9, { name: 'Iron Coast', territories: [77] }]]);
  it('is no attack word in "a short break" or "breakfast"', () => {
    expect(kinds({ text: 'I will have a short break', readers: 'public' })).toEqual([]);
    expect(kinds({ text: 'I will eat breakfast first', readers: 'public' })).toEqual([]);
    expect(kinds({ text: "I'm going to break for lunch", readers: 'public' })).toEqual([]);
  });
  it('is one when a bonus or territory name follows', () => {
    expect(kinds({ text: 'I will break Iron Coast next turn', readers: 'public', territories, bonuses })).toEqual(['plans']);
    expect(kinds({ text: 'I will break <a b=9> next turn', readers: 'public' })).toEqual(['plans']);
    expect(kinds({ text: 'I will break the Northmarch line', readers: 'public', territories, bonuses })).toEqual(['plans']);
    expect(kinds({ text: "I will break Dandelion's bonus", readers: 'public' })).toEqual(['plans']);
  });
});

describe('agreement: a name alone (#837 item 5)', () => {
  it('"gg charlie" to the table is a low-weight warning', () => {
    const out = detectDisclosures(base({ text: 'gg charlie', readers: 'public', agreements: [truceWith(CAT)] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'agreement', level: 'low', players: [CAT] })]);
    expect(out[0]!.warning).toMatch(/^Low weight/);
  });
  it('an everyday-word name ("Peace", "Ace") is low weight unless something else speaks of the deal', () => {
    const peace = [...players.filter((p) => p.id !== CAT), { id: CAT, name: 'Peace' }];
    const low = detectDisclosures(base({ text: 'peace out, see you all next game', players: peace, agreements: [truceWith(CAT)] }));
    expect(low).toEqual([expect.objectContaining({ kind: 'agreement', level: 'low', dealWords: false })]);
    const ace = [...players.filter((p) => p.id !== CAT), { id: CAT, name: 'Ace' }];
    expect(detectDisclosures(base({ text: 'that was an ace move', players: ace, agreements: [truceWith(CAT)] }))).toEqual([
      expect.objectContaining({ level: 'low' }),
    ]);
    expect(detectDisclosures(base({ text: 'my truce with Ace holds', players: ace, agreements: [truceWith(CAT)] }))).toEqual([
      expect.objectContaining({ level: 'high', dealWords: true }),
    ]);
  });
  it('keeps the real case at full weight: a group message revealing a private truce', () => {
    const out = detectDisclosures(
      base({ text: "Let's both hit Dandelion next turn. I'll keep my truce with Charlie so my east is safe.", agreements: [truceWith(CAT)] }),
    );
    expect(out.filter((d) => d.kind === 'agreement')).toEqual([expect.objectContaining({ level: 'high', agreement: 'a3' })]);
  });
  it('a covered territory named is agreement context: full weight', () => {
    const territories = new Map([[77, 'Northmarch']]);
    const out = detectDisclosures(base({ text: 'Charlie stays out of Northmarch', agreements: [truceWith(CAT, { territories: [77] })], territories }));
    expect(out).toEqual([expect.objectContaining({ level: 'high', territories: [77] })]);
  });
  it('lists low-weight warnings after the full-weight ones', () => {
    const out = detectDisclosures(base({ text: 'gg charlie. I have 30 armies.', readers: 'public', agreements: [truceWith(CAT)] }));
    expect(out.map((d) => d.kind)).toEqual(['numbers', 'agreement']);
  });
});

describe('quote: my own earlier private words (#837 item 8)', () => {
  const mine = 'I will hold the river crossing until turn nine for you';
  it('flags my private line repeated to readers who did not see it', () => {
    const out = detectDisclosures(base({ text: 'Fine: I will hold the river crossing until turn nine.', lines: [{ sender: ME, text: mine, readers: [ME, DAN] }] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'quote', from: ME, unaware: [ANN, BOB] })]);
    expect(out[0]!.warning).toMatch(/your own earlier message/);
  });
  it('not when the readers saw it', () => {
    expect(detectDisclosures(base({ text: mine, lines: [{ sender: ME, text: mine, readers: [ME, ANN, BOB] }] }))).toEqual([]);
  });
});
