// #833: disclosure warnings for warapp_send_chat's preview. A message that names a party to a private agreement (or a
// territory it covers) to readers not known to know it, that states my numbers, that announces my attack plans against
// a reader or a reader's partner, or that repeats words from another private channel. Warnings only: nothing here
// refuses anything. Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { detectDisclosures, widenKnownTo, type DisclosureInput } from '../../src/analysis/disclosure.js';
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
  { id: CAT, name: 'Catapult' },
  { id: DAN, name: 'Dandelion' },
];
const truceWithCat = (): Agreement => newAgreement('a3', CAT, 'agreed', 4, { scope: 'all', noticeTurns: 1 });
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({
  text: 'hello',
  me: ME,
  readers: [ANN, BOB],
  players,
  agreements: [],
  ...o,
});

describe('detectDisclosures: private agreements (#833)', () => {
  it("flags the issue's case: a group message to two allies that reveals a private truce with a third player", () => {
    const out = detectDisclosures(
      base({ text: "Let's both hit Dandelion next turn. I'll keep my truce with Catapult so my east is safe.", agreements: [truceWithCat()] }),
    );
    const d = out.filter((x) => x.kind === 'agreement');
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ kind: 'agreement', agreement: 'a3', players: [CAT], unaware: [ANN, BOB], dealWords: true });
    // By id only: the warning never carries a player's name.
    expect(d[0]!.warning).toContain('a3');
    expect(d[0]!.warning).toContain(String(CAT));
    expect(d[0]!.warning).not.toContain('Catapult');
  });

  it('names by GameFeed id count too, and so does a lone mention without deal words', () => {
    const out = detectDisclosures(base({ text: `player ${CAT} is quiet`, agreements: [truceWithCat()] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'agreement', agreement: 'a3', players: [CAT], dealWords: false })]);
  });

  it('says nothing when every reader is a party or in knownTo', () => {
    expect(detectDisclosures(base({ text: 'Catapult, our truce holds', readers: [CAT], agreements: [truceWithCat()] }))).toEqual([]);
    const known = { ...truceWithCat(), knownTo: [ANN, BOB] };
    expect(detectDisclosures(base({ text: 'my truce with Catapult holds', agreements: [known] }))).toEqual([]);
    const pub = { ...truceWithCat(), knownTo: 'public' as const };
    expect(detectDisclosures(base({ text: 'my truce with Catapult holds', agreements: [pub] }))).toEqual([]);
  });

  it('lists only the readers not known to know it', () => {
    const known = { ...truceWithCat(), knownTo: [ANN] };
    const out = detectDisclosures(base({ text: 'my truce with Catapult holds', agreements: [known] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'agreement', unaware: [BOB] })]);
  });

  it('ignores an ended or broken agreement', () => {
    const ended = { ...truceWithCat(), status: 'ended' as const };
    expect(detectDisclosures(base({ text: 'my truce with Catapult', agreements: [ended] }))).toEqual([]);
  });

  it('flags a covered territory named by link token or by name, when the map names are given', () => {
    const a = newAgreement('a4', CAT, 'agreed', 4, { scope: { territories: [77] }, noticeTurns: 1 });
    const territories = new Map([[77, 'Northmarch']]);
    const byToken = detectDisclosures(base({ text: 'I will leave <a t=77> alone', agreements: [a], territories }));
    expect(byToken).toEqual([expect.objectContaining({ kind: 'agreement', agreement: 'a4', territories: [77], players: [] })]);
    const byName = detectDisclosures(base({ text: 'northmarch stays quiet', agreements: [a], territories }));
    expect(byName).toEqual([expect.objectContaining({ kind: 'agreement', territories: [77] })]);
  });

  it('public readers are every other player', () => {
    const out = detectDisclosures(base({ text: 'my truce with Catapult holds', readers: 'public', agreements: [truceWithCat()] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'agreement', unaware: [ANN, BOB, DAN] })]);
  });

  it('a pact between other players warns only beside deal words', () => {
    const pact: Agreement = { ...newAgreement('p1', BOB, 'agreed', 3, { scope: 'all', noticeTurns: 1 }), parties: [BOB, CAT], source: 'reported' };
    expect(detectDisclosures(base({ text: 'Catapult is strong', readers: [ANN], agreements: [pact] }))).toEqual([]);
    const out = detectDisclosures(base({ text: 'Catapult has a pact with Bobcat', readers: [ANN], agreements: [pact] }));
    expect(out).toEqual([expect.objectContaining({ kind: 'agreement', agreement: 'p1', unaware: [ANN] })]);
  });
});

describe('detectDisclosures: my numbers and plans (#833)', () => {
  it('flags a first-person statement of income or armies', () => {
    const out = detectDisclosures(base({ text: "I'm on 23 income now and my stack in the east is 40 armies." }));
    const n = out.filter((x) => x.kind === 'numbers');
    expect(n).toHaveLength(1);
    expect(n[0]!.kind === 'numbers' && n[0]!.phrases.length).toBeGreaterThanOrEqual(1);
  });

  it('does not flag numbers that are not mine, or with no army word', () => {
    expect(detectDisclosures(base({ text: 'You have 20 armies there.' })).filter((x) => x.kind === 'numbers')).toEqual([]);
    expect(detectDisclosures(base({ text: 'I agree, turn 12 was wild.' })).filter((x) => x.kind === 'numbers')).toEqual([]);
  });

  it("flags attack plans against a reader, or a reader's partner", () => {
    const pact: Agreement = { ...newAgreement('p2', ANN, 'agreed', 3, { scope: 'all', noticeTurns: 1 }), parties: [ANN, DAN], source: 'reported' };
    const atReader = detectDisclosures(base({ text: 'I will attack Bobcat next turn.' })).filter((x) => x.kind === 'plans');
    expect(atReader).toEqual([expect.objectContaining({ kind: 'plans', targets: [BOB], concern: 'reader' })]);
    const atPartner = detectDisclosures(base({ text: "I'm going to hit Dandelion hard.", agreements: [pact] })).filter((x) => x.kind === 'plans');
    expect(atPartner).toEqual([expect.objectContaining({ kind: 'plans', targets: [DAN], concern: 'reader-partner' })]);
  });

  it('a plan against a non-reader in a private group is coordination, not flagged; in public it is', () => {
    expect(detectDisclosures(base({ text: 'I will attack Dandelion next turn.' })).filter((x) => x.kind === 'plans')).toEqual([]);
    // Posted publicly the target reads it; a plan naming no one still tells everyone.
    const pub = detectDisclosures(base({ text: 'I will attack Dandelion next turn.', readers: 'public' })).filter((x) => x.kind === 'plans');
    expect(pub).toEqual([expect.objectContaining({ kind: 'plans', targets: [DAN], concern: 'reader' })]);
    const anyone = detectDisclosures(base({ text: 'Next turn I will attack in the east.', readers: 'public' })).filter((x) => x.kind === 'plans');
    expect(anyone).toEqual([expect.objectContaining({ kind: 'plans', targets: [], concern: 'public' })]);
  });
});

describe('detectDisclosures: words from another private channel (#833)', () => {
  const said = 'meet me at the river crossing on turn nine and we split the gold';
  it("flags a quote of another player's private line the readers were not in", () => {
    const out = detectDisclosures(
      base({ text: `Dandelion told me: meet me at the river crossing on turn nine. Thoughts?`, lines: [{ sender: DAN, text: said, readers: [ME, DAN] }] }),
    );
    expect(out).toEqual([expect.objectContaining({ kind: 'quote', from: DAN, unaware: [ANN, BOB] })]);
    const q = out[0]!;
    expect(q.kind === 'quote' && q.excerpt).toContain('river crossing');
  });

  it('not when every reader was in that channel, not short overlaps', () => {
    const inIt = [{ sender: DAN, text: said, readers: [ME, DAN, ANN, BOB] }];
    expect(detectDisclosures(base({ text: said, lines: inIt }))).toEqual([]);
    // #837 item 8: my own line counts too, but only for readers who did not see it.
    expect(detectDisclosures(base({ text: said, lines: [{ sender: ME, text: said, readers: [ME, DAN, ANN, BOB] }] }))).toEqual([]);
    expect(detectDisclosures(base({ text: 'we split the gold', lines: [{ sender: DAN, text: said, readers: [ME, DAN] }] }))).toEqual([]);
  });
});

describe('widenKnownTo (#833)', () => {
  it('adds readers beyond the parties; public wins; private changes nothing', () => {
    const a = truceWithCat();
    expect(widenKnownTo(a, [CAT], ME).knownTo).toBeUndefined();
    expect(widenKnownTo(a, [ANN, CAT], ME).knownTo).toEqual([ANN]);
    expect(widenKnownTo({ ...a, knownTo: [BOB] }, [ANN], ME).knownTo).toEqual([ANN, BOB]);
    expect(widenKnownTo({ ...a, knownTo: [BOB] }, 'public', ME).knownTo).toBe('public');
    expect(widenKnownTo({ ...a, knownTo: 'public' }, [ANN], ME).knownTo).toBe('public');
  });
});
