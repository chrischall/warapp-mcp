// The Diplomacy 2 plugin (mod 191): what its messages and its break order say, as the mod's published source reads them.
import { describe, expect, it } from 'vitest';
import { modTableXml } from '../../src/mod-data.js';
import diplomacy2 from '../../src/mods/diplomacy-2.js';

const a = diplomacy2.alliances!;

describe('Diplomacy 2', () => {
  it('proposes by the in-game id, and answers a proposal by its id', () => {
    expect(modTableXml(a.propose(765432))).toBe('<m><e k="s|Message" v="s|Propose" /><e k="s|TargetPlayerID" v="i|765432" /></m>');
    expect(modTableXml(a.accept(4))).toBe('<m><e k="s|Message" v="s|AcceptProposal" /><e k="s|ProposalID" v="i|4" /></m>');
    expect(modTableXml(a.decline(4))).toBe('<m><e k="s|Message" v="s|DeclineProposal" /><e k="s|ProposalID" v="i|4" /></m>');
  });

  it('breaks with the order the mod adds, and reads its own payload back', () => {
    expect(a.breakOrder({ id: 765432, name: 'Bob' })).toEqual({ message: 'Breaking alliance with Bob', payload: 'Diplomacy2_BreakAlliance_765432' });
    expect(a.breakTarget('Diplomacy2_BreakAlliance_765432')).toBe(765432);
    for (const other of ['Diplomacy2_BreakAlliance_x', 'Diplomacy2_BreakAlliance_', '[LDH_V3]']) expect(a.breakTarget(other)).toBeUndefined();
  });

  it('tells a break alert from any other', () => {
    expect(a.isBreakAlert('Somebody has broken their alliance with you')).toBe(true);
    expect(a.isBreakAlert('Something else')).toBe(false);
  });
});
