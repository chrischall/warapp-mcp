// #851: three disclosure misses left after #850. Warnings only. Every id and name is made up.
import { describe, expect, it } from 'vitest';
import { detectDisclosures, type DisclosureInput } from '../../src/analysis/disclosure.js';

const ME = 1001;
const ANN = 2002;
const BOB = 3003;
const players = [
  { id: ME, name: 'Mememe' },
  { id: ANN, name: 'Annabel' },
  { id: BOB, name: 'Bob' },
];
const territories = new Map([
  [77, 'Alaska'],
  [78, 'Kenya'],
  [79, 'Peru'],
]);
const base = (o: Partial<DisclosureInput>): DisclosureInput => ({
  text: 'hello',
  me: ME,
  readers: 'public',
  players,
  agreements: [],
  territories,
  ...o,
});
const found = (text: string, o: Partial<DisclosureInput> = {}) => detectDisclosures(base({ text, ...o }));
const kinds = (text: string, o: Partial<DisclosureInput> = {}) => found(text, o).map((d) => d.kind);

describe('item 1: after a phrasal "up", the rest of the sentence is read for a target', () => {
  it('the issue sentences warn as full-weight plans', () => {
    for (const s of ['I will hit you up in Alaska', 'I will hit them up north', 'I will take him up the river to Alaska']) {
      const d = found(s);
      expect(d, s).toEqual([expect.objectContaining({ kind: 'plans', concern: 'public' })]);
      expect(d[0], s).not.toHaveProperty('level');
    }
  });
  it('a player named after the phrasal is a target', () => {
    expect(found('I will take them up to Bob next turn', { readers: [BOB] })).toEqual([
      expect.objectContaining({ kind: 'plans', concern: 'reader', targets: [BOB] }),
    ]);
    expect(kinds('I will hit you up at <a t=78>')).toEqual(['plans']);
  });
  it('the phrasal alone stays silent', () => {
    expect(kinds('I will take you up on that')).toEqual([]);
    expect(kinds('I will hit you up later')).toEqual([]);
    expect(kinds('I will take them up on the offer')).toEqual([]);
    expect(kinds("I'll take u up on it next turn")).toEqual([]);
    expect(kinds('I will hit you up after dinner')).toEqual([]);
  });
});

describe('item 2: the low-weight no-target plan needs a real attack verb; a place later makes it a full plan', () => {
  it('harmless lines are silent', () => {
    expect(kinds("I'll finish soon")).toEqual([]);
    expect(kinds('I will push later')).toEqual([]);
    expect(kinds("I'm finishing now")).toEqual([]);
    expect(kinds('I will move on next turn')).toEqual([]);
    expect(kinds('I will wipe later')).toEqual([]);
  });
  it('a real attack verb still warns at low weight', () => {
    expect(found('I will attack next turn')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('I will hit soon')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('I will strike tomorrow')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('we are going to invade next turn')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
    expect(found('I will push in next turn')).toEqual([expect.objectContaining({ kind: 'plans', level: 'low' })]);
  });
  it('"I will move on turn 40 in Peru" is a full-weight plan', () => {
    const d = found('I will move on turn 40 in Peru');
    expect(d).toEqual([expect.objectContaining({ kind: 'plans', concern: 'public' })]);
    expect(d[0]).not.toHaveProperty('level');
  });
  it('a player named later is a target', () => {
    expect(found('I will attack next turn from Bob', { readers: [BOB] })).toEqual([
      expect.objectContaining({ kind: 'plans', concern: 'reader', targets: [BOB] }),
    ]);
    expect(found('I will finish soon near <a t=78>')).toEqual([expect.objectContaining({ kind: 'plans', concern: 'public' })]);
  });
  it('an ordinary object or a noun stays silent, place or not', () => {
    expect(kinds('I will take a short break next turn in Alaska')).toEqual([]);
    expect(kinds('I will hit the sack tonight in Kenya')).toEqual([]);
  });
});

describe('item 3: a number after "at" on/in/near a place is a count', () => {
  it('warns', () => {
    expect(kinds("I'm at 40 on Alaska")).toEqual(['numbers']);
    expect(kinds('I am at 40 in Kenya')).toEqual(['numbers']);
    expect(kinds("we're at 25 near <a t=77>")).toEqual(['numbers']);
  });
  it('a clock time stays silent', () => {
    expect(kinds("I'll be on at 5 in the morning")).toEqual([]);
    expect(kinds('I play at 9 on Friday')).toEqual([]);
    expect(kinds("I'll be back at 5 pm in Kenya")).toEqual([]);
    expect(kinds("I'll be back at 5 o'clock in Kenya")).toEqual([]);
    expect(kinds('I will see you on turn 5 at Alaska')).toEqual([]);
    expect(kinds("I'll be back by 5 around Alaska")).toEqual([]);
    expect(kinds('I am at 40 beside Alaska')).toEqual([]);
  });
});

it('ids only in every warning (no names)', () => {
  for (const d of found("I will hit you up in Alaska. I'm at 40 on Alaska. I will move on turn 40 in Peru.", { readers: [ANN] })) {
    expect(d.warning).not.toMatch(/Annabel|Alaska|Peru/);
  }
});
