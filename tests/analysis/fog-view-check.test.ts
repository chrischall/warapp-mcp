// #722: the rebuilt fogged view (fogView) against the boards this server saw, territory by territory, by the game's
// fog setting, vision cards, team play and mods. Report only. Synthetic boards and settings only.
import { describe, expect, it } from 'vitest';
import type { BoardState, TerritoryState } from '../../src/board.js';
import { compareFogTurn, FogViewCheck, fogGameInfo, visionWindow } from '../../src/analysis/fog-view-check.js';
import type { GameSettings } from '../../src/normalize.js';

const t = (territoryId: number, owner: TerritoryState['owner'], armies: number | null, fogLevel?: string): TerritoryState => ({
  territoryId,
  owner,
  armies,
  ...(fogLevel ? { fogLevel } : {}),
});
const p = (playerId: number) => ({ kind: 'player' as const, playerId });
const N = { kind: 'neutral' as const };
const U = { kind: 'unknown' as const };
const b = (...territories: TerritoryState[]): BoardState => ({ source: 'gamefeed', verified: false, territories });
const settings = (raw: Record<string, unknown>, extra: Partial<GameSettings> = {}): GameSettings => ({ cards: [], raw, ...extra }) as GameSettings;

describe('compareFogTurn (#722)', () => {
  it('names each kind of difference: shown but hidden, hidden but shown, owner, armies', () => {
    const seen = b(t(1, p(7), 5, 'You'), t(2, p(8), 3, 'Visible'), t(3, U, null, 'Fogged'), t(4, p(8), 4, 'Visible'), t(5, p(8), null, 'OwnerOnly'), t(6, N, 2), t(9, N, 1));
    const rebuilt = b(t(1, p(7), 5, 'You'), t(2, p(8), 3, 'Visible'), t(3, p(8), 6, 'Visible'), t(4, p(9), 6, 'Visible'), t(5, U, null, 'Fogged'), t(6, N, 3, 'Visible'));
    const r = compareFogTurn(seen, rebuilt);
    // 9 is on one board only: not compared.
    expect(r.territories).toBe(6);
    expect(r.visible).toBe(4);
    expect(r.diffs).toEqual([
      { territory: 3, kind: 'shownButHidden' },
      { territory: 4, kind: 'owner' },
      { territory: 4, kind: 'armies' },
      { territory: 5, kind: 'hiddenButShown' },
      { territory: 6, kind: 'armies' },
    ]);
  });

  it('a count read on one side only of a territory shown whole is armiesUnread, not a fog difference', () => {
    const r = compareFogTurn(b(t(1, p(7), 4, 'You')), b(t(1, p(7), null, 'You')));
    expect(r).toEqual({ territories: 1, visible: 1, diffs: [{ territory: 1, kind: 'armiesUnread' }] });
  });

  it('an owner shown on both with its armies hidden on both compares the owner only', () => {
    const r = compareFogTurn(b(t(1, p(7), null, 'OwnerOnly')), b(t(1, p(8), null, 'OwnerOnly')));
    expect(r.diffs).toEqual([{ territory: 1, kind: 'owner' }]);
    expect(compareFogTurn(b(t(1, p(7), null, 'OwnerOnly')), b(t(1, p(7), null, 'OwnerOnly'))).diffs).toEqual([]);
  });
});

describe('fogGameInfo (#722)', () => {
  it('reads the fog setting (Foggy when absent, unknown with no settings), team play and mods', () => {
    const players = [{ id: 1, team: 0 }, { id: 2, team: 0 }, { id: 3, team: 1 }];
    const g = fogGameInfo({ game: 4, settings: settings({ Fog: 'LightFog' }, { fog: 'LightFog', mods: 2 }), me: 1, players, plays: [], cardTurns: [], seenTurns: [] });
    expect(g).toMatchObject({ game: 4, fog: 'LightFog', team: 'team', mods: 'present', vision: 'off', visionTurns: [] });
    expect(fogGameInfo({ game: 1, settings: settings({ Map: '1' }, { mods: 0 }), me: 1, players: [{ id: 1 }], plays: [], cardTurns: [], seenTurns: [] })).toMatchObject({
      fog: 'Foggy',
      team: 'solo',
      mods: 'none',
    });
    // No settings read at all: unknown, never a guess.
    expect(fogGameInfo({ game: 1, settings: settings({}), me: 1, players: [], plays: [], cardTurns: [], seenTurns: [] })).toMatchObject({ fog: 'unknown', vision: 'unknown', mods: 'unknown' });
    // Mods sent as something that is not a list: present, count unknown.
    expect(fogGameInfo({ game: 1, settings: settings({ Map: '1' }, { mods: -1 }), me: 1, players: [], plays: [], cardTurns: [], seenTurns: [] }).mods).toBe('present');
    // A team of one is no team play.
    expect(fogGameInfo({ game: 1, settings: settings({ Map: '1' }), me: 1, players: [{ id: 1, team: 0 }, { id: 2, team: 1 }], plays: [], cardTurns: [], seenTurns: [] }).team).toBe('solo');
  });

  it('a vision card in play: played (with the turns it shows), not played (every seen turn recorded), or unrecorded', () => {
    const s = settings({ Map: '1', SpyCard: { Duration: 2 }, ReconnaissanceCard: {} }, { cards: ['Spy', 'Reconnaissance', 'Airlift'] });
    const played = fogGameInfo({ game: 1, settings: s, me: 1, players: [], plays: [{ turn: 3, card: 'Spy' }, { turn: 5, card: 'Airlift' }, { turn: 7, card: 'Reconnaissance' }], cardTurns: [3, 5, 7], seenTurns: [3, 4, 5] });
    expect(played.vision).toBe('played');
    // Spy (Duration 2) played on turn 3 shows on boards 4 and 5; Reconnaissance (no Duration) on 8.
    expect(played.visionTurns).toEqual([4, 5, 8]);
    expect(played.visionPlays).toEqual([{ turn: 3, card: 'Spy' }, { turn: 7, card: 'Reconnaissance' }]);
    expect(fogGameInfo({ game: 1, settings: s, me: 1, players: [], plays: [], cardTurns: [3, 4], seenTurns: [3, 4] }).vision).toBe('notPlayed');
    expect(fogGameInfo({ game: 1, settings: s, me: 1, players: [], plays: [], cardTurns: [3], seenTurns: [3, 4] }).vision).toBe('unrecorded');
  });

  it('visionWindow: the boards after the play, for its Duration (1 when the settings give none)', () => {
    expect(visionWindow(3, 2)).toEqual([4, 5]);
    expect(visionWindow(3, undefined)).toEqual([4]);
  });
});

describe('FogViewCheck (#722): buckets by fog setting, vision card, team and mods', () => {
  const seenT = (turn: number, board: BoardState) => ({ turn, board });
  it('adds every turn both have, puts each game in its buckets and keeps a few name-free examples', () => {
    const c = new FogViewCheck();
    const same = b(t(1, p(7), 5, 'You'), t(2, p(8), 3, 'Visible'), t(3, U, null, 'Fogged'));
    const off = b(t(1, p(7), 5, 'You'), t(2, p(8), 3, 'Visible'), t(3, p(8), 9, 'Visible'));
    c.add(
      { game: 2, fog: 'Foggy', vision: 'played', visionTurns: [5], visionPlays: [{ turn: 4, card: 'Spy' }], team: 'solo', mods: 'none' },
      [seenT(4, same), seenT(5, same), seenT(6, same)],
      [seenT(4, same), seenT(5, off), seenT(7, same)],
    );
    c.add({ game: 3, fog: 'LightFog', vision: 'off', visionTurns: [], visionPlays: [], team: 'team', mods: 'present' }, [seenT(2, same)], [seenT(2, same)]);
    // A game with no turn in common counts nowhere.
    c.add({ game: 4, fog: 'Foggy', vision: 'off', visionTurns: [], visionPlays: [], team: 'solo', mods: 'none' }, [seenT(2, same)], [seenT(3, same)]);
    const r = c.result();
    expect(r.all).toMatchObject({ games: 2, turns: 3, territories: 9, visible: 6, mismatches: { shownButHidden: 1, hiddenButShown: 0, owner: 0, armies: 0, armiesUnread: 0 } });
    expect(r.all.examples).toEqual([{ game: 2, turn: 5, territory: 3, kind: 'shownButHidden' }]);
    expect(r.byFog.Foggy).toMatchObject({ games: 1, turns: 2 });
    expect(r.byFog.LightFog).toMatchObject({ games: 1, turns: 1, examples: [] });
    expect(r.byVision.played).toMatchObject({ games: 1, turns: 2 });
    expect(r.visionEffect.inEffect).toMatchObject({ games: 1, turns: 1, mismatches: { shownButHidden: 1 } });
    expect(r.visionEffect.outside).toMatchObject({ games: 1, turns: 1, mismatches: { shownButHidden: 0 } });
    expect(r.visionPlays).toEqual([{ game: 2, turn: 4, card: 'Spy' }]);
    expect(r.byTeam).toMatchObject({ solo: { games: 1 }, team: { games: 1 } });
    expect(r.byMods).toMatchObject({ none: { games: 1 }, present: { games: 1 } });
  });

  it('keeps at most a few examples per bucket and a bounded list of vision plays', () => {
    const c = new FogViewCheck();
    const seen = b(...[1, 2, 3, 4, 5, 6].map((id) => t(id, U, null, 'Fogged')));
    const shown = b(...[1, 2, 3, 4, 5, 6].map((id) => t(id, N, 2, 'Visible')));
    const plays = Array.from({ length: 30 }, (_, i) => ({ turn: i + 1, card: 'Spy' }));
    c.add({ game: 1, fog: 'Foggy', vision: 'played', visionTurns: [], visionPlays: plays, team: 'solo', mods: 'none' }, [seenT(1, seen), seenT(2, seen)], [seenT(1, shown), seenT(2, shown)]);
    const r = c.result();
    expect(r.all.mismatches.shownButHidden).toBe(12);
    expect(r.all.examples.length).toBe(3);
    expect(r.visionPlays.length).toBe(20);
    expect(r.visionEffect.inEffect).toBeUndefined();
  });
});
