// A pact exception that names its partners is known only to them (and me): a message naming its territory to
// another party of the pact may reveal it (the owner's keep-side-deals-private rule). Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { detectDisclosures, type DisclosureInput } from '../../src/analysis/disclosure.js';
import { newAgreement, type Agreement } from '../../src/analysis/relations.js';

const ME = 1001;
const BOB = 3003;
const CAT = 4004;
const players = [
  { id: ME, name: 'Mememe' },
  { id: BOB, name: 'Bobby' },
  { id: CAT, name: 'Catrin' },
];
const territories = new Map([
  [77, 'Alaska'],
  [78, 'Peru'],
]);
const ex = (parties?: number[]) => ({
  id: 'e1',
  direction: 'theirs' as const,
  territories: [77],
  fromTurn: 23,
  toTurn: 30,
  recordedTurn: 22,
  ...(parties ? { parties } : {}),
});
const pact = (parties?: number[]): Agreement => ({
  ...newAgreement('p1', BOB, 'agreed', 3, { scope: 'all', noticeTurns: 1 }),
  parties: [ME, BOB, CAT],
  source: 'ledger',
  exceptions: [ex(parties)],
});
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({ text: 'hello', me: ME, readers: [CAT], players, agreements: [], territories, ...o });
const agreementWarnings = (o: Partial<DisclosureInput>) => detectDisclosures(base(o)).filter((d) => d.kind === 'agreement');

describe("disclosure reads an exception's partners", () => {
  it('a partner-B-only exception sent to partner C warns', () => {
    const [d] = agreementWarnings({ text: 'Alaska is yours, turns 23-30', agreements: [pact([BOB])] });
    expect(d).toMatchObject({ agreement: 'p1', territories: [77], unaware: [CAT], level: 'high' });
  });

  it('sent to B, the partner it names, it does not', () => {
    expect(agreementWarnings({ text: 'Alaska is yours, turns 23-30', readers: [BOB], agreements: [pact([BOB])] })).toEqual([]);
  });

  it('an exception for every partner is known to every party, as before', () => {
    expect(agreementWarnings({ text: 'Alaska is yours, turns 23-30', agreements: [pact()] })).toEqual([]);
  });

  it('a reader outside the pact still learns of it either way', () => {
    const DAN = 5005;
    const all = [...players, { id: DAN, name: 'Daniel' }];
    expect(agreementWarnings({ text: 'Alaska is yours', readers: [DAN], players: all, agreements: [pact([BOB])] })[0]).toMatchObject({ unaware: [DAN] });
  });
});
