// #568: my fogged view rebuilt from a whole board by the fog rule (an approximation used only where no board was seen).
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { cardVision, fogView, visionWindow } from '../../src/analysis/fog-view.js';
import { board, mine, neutral, tinyMap } from './helpers.js';

// tinyMap: 1─2, 1─3, 2─3, 3─4─5─6─7. Me 10 on 1; 30 on 5; 40 (a teammate) on 7.
const graph = buildGraph(tinyMap());
const whole = board([mine(1, 5, 10), neutral(2, 2), neutral(3, 2), neutral(4, 2), mine(5, 6, 30), neutral(6, 2), mine(7, 3, 40)]);
const levels = (fog: string | undefined, allies = new Set<number>()) => fogView(graph, whole, 10, fog, allies).territories.map((t) => [t.territoryId, t.fogLevel, t.owner.kind, t.armies]);

describe('fogView (#568)', () => {
  it('normal fog (and none named): my land and its neighbours whole, the rest hidden', () => {
    for (const fog of ['Foggy', undefined]) {
      expect(levels(fog)).toEqual([
        [1, 'You', 'player', 5],
        [2, 'Visible', 'neutral', 2],
        [3, 'Visible', 'neutral', 2],
        [4, 'Fogged', 'unknown', null],
        [5, 'Fogged', 'unknown', null],
        [6, 'Fogged', 'unknown', null],
        [7, 'Fogged', 'unknown', null],
      ]);
    }
  });

  it('light fog shows every owner, armies only beside mine; no fog shows all; very foggy only mine', () => {
    expect(levels('LightFog')[4]).toEqual([5, 'OwnerOnly', 'player', null]);
    expect(levels('NoFog').every(([, f]) => f === 'Visible')).toBe(true);
    expect(levels('VeryFoggy').filter(([, f]) => f !== 'Fogged').map(([id]) => id)).toEqual([1]);
  });

  it("a teammate's land gives vision too", () => {
    const v = levels('Foggy', new Set([40]));
    expect(v.find(([id]) => id === 7)).toEqual([7, 'You', 'player', 3]);
    expect(v.find(([id]) => id === 6)).toEqual([6, 'Visible', 'neutral', 2]);
  });
});

describe('cardVision (#722): what my vision cards show on a board', () => {
  const settings = { cards: [], raw: { ReconnaissanceCard: { Duration: '1' }, SpyCard: { Duration: 2 }, SurveillanceCard: {} } } as never;
  const players = [{ id: 1010 + 90000 }, { id: 9012345 }, { id: 3 }];
  const see = (turn: number, plays: Parameters<typeof cardVision>[0]['plays']) => cardVision({ graph, plays, settings, players, turn });
  const shown = (v: ReturnType<typeof see>, w = whole) => fogView(graph, w, 10, 'Foggy', new Set(), v).territories.filter((t) => t.fogLevel !== 'Fogged').map((t) => t.territoryId);

  it('Reconnaissance: its territory and the neighbours, on the next board only', () => {
    const plays = [{ turn: 4, card: 'Reconnaissance', target: 6 }];
    expect(see(4, plays)).toBeUndefined();
    expect(shown(see(5, plays))).toEqual([1, 2, 3, 5, 6, 7]);
    expect(see(6, plays)).toBeUndefined();
  });

  it("Spy: the player's own territories, not what lies beside them, for as long as the card lasts", () => {
    const spied = board([mine(1, 5, 10), neutral(2, 2), neutral(3, 2), neutral(4, 2), mine(5, 6, 9012345), neutral(6, 2), mine(7, 3, 40)]);
    // The order names the in-game id: the GameFeed id without its two check digits each end.
    const plays = [{ turn: 4, card: 'Spy', player: 123 }];
    for (const turn of [5, 6]) expect(shown(see(turn, plays), spied)).toEqual([1, 2, 3, 5]);
    expect(see(7, plays)).toBeUndefined();
  });

  it('Spy on the neutral (target 0) shows neutral land', () => {
    expect(shown(see(5, [{ turn: 4, card: 'Spy', player: 0 }]))).toEqual([1, 2, 3, 4, 6]);
  });

  it("Surveillance: its bonus's territories", () => {
    const bonus = graph.map.bonuses[0]!;
    const v = see(5, [{ turn: 4, card: 'Surveillance', bonus: bonus.id }]);
    expect([...v!.territories].sort((a, b) => a - b)).toEqual([...bonus.territoryIds].sort((a, b) => a - b));
  });

  it('a play with no target kept, or an unknown one, shows nothing', () => {
    expect(see(5, [{ turn: 4, card: 'Reconnaissance' }, { turn: 4, card: 'Spy' }, { turn: 4, card: 'Spy', player: 777 }, { turn: 4, card: 'Surveillance', bonus: 999999 }, { turn: 4, card: 'Bomb', target: 6 }])).toBeUndefined();
  });

  it('under light fog a revealed territory shows its armies', () => {
    const v = see(5, [{ turn: 4, card: 'Reconnaissance', target: 6 }]);
    expect(fogView(graph, whole, 10, 'LightFog', new Set(), v).territories.find((t) => t.territoryId === 7)).toMatchObject({ fogLevel: 'Visible', armies: 3 });
  });

  it('visionWindow: the boards after the turn played', () => {
    expect(visionWindow(4, undefined)).toEqual([5]);
    expect(visionWindow(4, 2)).toEqual([5, 6]);
  });
});
