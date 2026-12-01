// #568: my fogged view rebuilt from a whole board by the fog rule (an approximation used only where no board was seen).
import { describe, expect, it } from 'vitest';
import { buildGraph } from '../../src/analysis/graph.js';
import { fogView } from '../../src/analysis/fog-view.js';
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
