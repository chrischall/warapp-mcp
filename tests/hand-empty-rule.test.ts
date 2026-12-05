// A hand with no cards earned yet (turn 1): war.app appears to send no PlayerCards entry for a player until it has
// pieces, so the missing entry is read as an empty hand only when the game's own card rules say no whole card can
// exist yet. Synthetic boards and made-up ids only.
import { describe, expect, it } from 'vitest';
import { cardState, handEmptyByRule } from '../src/card-state.js';
import { readLatestGameInfo } from '../src/live.js';
import { normalizeSettings } from '../src/normalize.js';
import { WarappBundle } from '../src/protocol/bundle.js';
import { Reader, Writer } from '../src/protocol/codec.js';
import { LIVE_BUNDLE, writeLatestGameInfo, type SyntheticCard } from './protocol/live-bundle.js';

const bundle = new WarappBundle(LIVE_BUNDLE, 'test');
const ME = 123456;
const OTHER = 765432;
const G1 = '0123456789abcdef0123456789abcdef';

/** A board whose standing carries entries only for `players` (never mine unless listed). */
function info(players: number[] = [OTHER], hands: Record<number, SyntheticCard[]> = {}, territories = true): unknown {
  const w = new Writer();
  writeLatestGameInfo(w, territories ? [{ id: 1, fogLevel: 1, owner: ME, armies: 3 }] : null, players, hands);
  return readLatestGameInfo(bundle, new Reader(w.bytes()));
}

const settings = (raw: Record<string, unknown> = {}) =>
  normalizeSettings({
    MaxCardsHold: 3,
    NumberOfCardsToReceiveEachTurn: 1,
    ReinforcementCard: { NumPieces: 5, InitialPieces: 0, MinimumPiecesPerTurn: 1, Weight: 1 },
    AirliftCard: { NumPieces: 4, InitialPieces: 2, MinimumPiecesPerTurn: 0, Weight: 1 },
    Mods: [],
    ...raw,
  });

describe('handEmptyByRule', () => {
  it('reads turn 1 as empty when no card starts with a whole card', () => {
    expect(handEmptyByRule(info(), ME, settings(), 1)).toBe(true);
  });

  it('stays unknown when a card starts whole', () => {
    expect(handEmptyByRule(info(), ME, settings({ AirliftCard: { NumPieces: 4, InitialPieces: 4 } }), 1)).toBe(false);
    expect(handEmptyByRule(info(), ME, settings({ AirliftCard: { NumPieces: 4, InitialPieces: 5 } }), 1)).toBe(false);
  });

  it('stays unknown when a card in play has no record with its pieces', () => {
    // A card named in play whose record carries no NumPieces.
    expect(handEmptyByRule(info(), ME, settings({ AirliftCard: { InitialPieces: 0 } }), 1)).toBe(false);
  });

  it('stays unknown with no standing, or no settings, or no turn', () => {
    expect(handEmptyByRule(info([OTHER], {}, false), ME, settings(), 1)).toBe(false);
    expect(handEmptyByRule(null, ME, settings(), 1)).toBe(false);
    expect(handEmptyByRule(info(), ME, undefined, 1)).toBe(false);
    expect(handEmptyByRule(info(), ME, settings(), null)).toBe(false);
  });

  it('stays unknown in a mod game, or when the mods are not read', () => {
    expect(handEmptyByRule(info(), ME, settings({ Mods: [{ ModID: '677', Name: 'x' }] }), 1)).toBe(false);
    const noMods = settings();
    delete noMods.modIds;
    expect(handEmptyByRule(info(), ME, noMods, 1)).toBe(false);
  });

  it('reads a later turn as empty only when the pieces per turn are known and no card can be whole yet', () => {
    // Two pieces a turn, one of them Reinforcement's minimum: Reinforcement 0 of 5 at up to 2 a turn is playable on
    // turn 4 at the earliest, Airlift 2 of 4 at up to 1 a turn on turn 3. So turn 2 is empty by rule, turn 3 is not.
    const two = settings({ NumberOfCardsToReceiveEachTurn: 2 });
    expect(handEmptyByRule(info(), ME, two, 2)).toBe(true);
    expect(handEmptyByRule(info(), ME, two, 3)).toBe(false);
    // A card no capturing turn can bring (no minimum, no random piece) never completes: it does not stop the rule.
    expect(handEmptyByRule(info(), ME, settings(), 5)).toBe(true);
    expect(handEmptyByRule(info(), ME, settings(), 6)).toBe(false);
    // Turn 2 with the pieces per turn missing: unknown.
    const raw = settings();
    delete raw.raw.NumberOfCardsToReceiveEachTurn;
    expect(handEmptyByRule(info(), ME, raw, 2)).toBe(false);
  });

  it('stays unknown when another player shows a whole card the rules say cannot exist yet', () => {
    expect(handEmptyByRule(info([OTHER], { [OTHER]: [{ id: G1, type: 6 }] }), ME, settings(), 1)).toBe(false);
  });

  it('stays unknown when another player shows more pieces than the clock allows', () => {
    const board = info() as Record<string, unknown>;
    const withPieces = JSON.parse(JSON.stringify(board)) as unknown;
    // Find the standing's player entry and swap in a PlayerCards record with 3 Reinforcement pieces on turn 1.
    const swap = (v: unknown): boolean => {
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          const item = v[i];
          if (Array.isArray(item) && item.length === 2 && item[0] === OTHER && item[1] && typeof item[1] === 'object') {
            v[i] = [OTHER, { $type: 'x.PlayerCards', z1: OTHER, z2: [[1, 3]], z3: [] }];
            return true;
          }
          if (swap(item)) return true;
        }
        return false;
      }
      if (v && typeof v === 'object') return Object.values(v).some(swap);
      return false;
    };
    expect(swap(withPieces)).toBe(true);
    expect(handEmptyByRule(withPieces, ME, settings(), 1)).toBe(false);
  });

  it('reads a team on turn 1 as empty only while the summed starting pieces stay short of every card', () => {
    const MATE = 222222;
    const none = settings({ AirliftCard: { NumPieces: 4, InitialPieces: 0, MinimumPiecesPerTurn: 0, Weight: 1 } });
    // A 2v2 with no starting pieces: empty.
    expect(handEmptyByRule(info(), [ME, MATE], none, 1)).toBe(true);
    expect(handEmptyByRule(info(), [ME, MATE], none, 1, { team: true })).toBe(true);
    // Airlift starts at 2 of 4 each: two owners together could hold a whole one. Unknown.
    expect(handEmptyByRule(info(), [ME, MATE], settings(), 1)).toBe(false);
    // A team on a later turn stays unknown, however short the pieces.
    expect(handEmptyByRule(info(), [ME, MATE], settings({ NumberOfCardsToReceiveEachTurn: 2, AirliftCard: { NumPieces: 4, InitialPieces: 0 } }), 2, { team: true })).toBe(false);
    // The no-contradiction check holds for teams too.
    expect(handEmptyByRule(info([OTHER], { [OTHER]: [{ id: G1, type: 6 }] }), [ME, MATE], none, 1)).toBe(false);
  });

  it('gives the card state an empty hand with the starting pieces on turn 1', () => {
    const s = cardState(info(), ME, settings(), 1)!;
    expect(s.handBasis).toBe('none-earned-yet');
    expect(s.total).toBe(0);
    expect(s.pieces?.map((p) => [p.name, p.pieces])).toEqual([
      ['Reinforcement', 0],
      ['Airlift', 2],
    ]);
    // The starting pieces are inferred from the settings, never read from war.app.
    expect(s.piecesInferred).toBe(true);
    expect(s.note).toMatch(/INFERRED/);
    // Without the rule (a card starts whole) the pieces stay unread and no basis is given.
    const u = cardState(info(), ME, settings({ AirliftCard: { NumPieces: 4, InitialPieces: 4 } }), 1)!;
    expect(u.pieces).toBeNull();
    expect(u).not.toHaveProperty('handBasis');
    expect(u).not.toHaveProperty('piecesInferred');
  });
});
