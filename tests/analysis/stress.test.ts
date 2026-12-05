// The plan stress test: a proposed list of orders run against each opponent's single replies
// (its whole deploy on one stack and one attack, or its whole deploy on a territory I attack),
// under both move orders unless the first mover is known. Synthetic maps only.
import { describe, expect, it } from 'vitest';
import type { TerritoryState } from '../../src/board.js';
import { buildGraph } from '../../src/analysis/graph.js';
import { stressPlan, type StressInput, type StressReply } from '../../src/analysis/stress.js';
import type { GameMap } from '../../src/normalize.js';
import { board, fogged, mine, neutral, tinyMap } from './helpers.js';

const ME = 10;
const FOE = 20;
const OTHER = 30;
const STD = { offensiveKillRate: 60, defensiveKillRate: 70, oneArmyStandsGuard: true };

function makeMap(n: number, edges: [number, number][], bonuses: [number, number, number[]][] = []): GameMap {
  const ids = Array.from({ length: n }, (_, i) => i + 1);
  return {
    id: 1,
    name: 'Synthetic',
    territories: ids.map((id) => ({
      id,
      name: `T${id}`,
      connectedTo: edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a)),
    })),
    bonuses: bonuses.map(([id, value, territoryIds]) => ({ id, name: `B${id}`, value, territoryIds, bonusIds: [] })),
    distributionModes: [],
  };
}

const foe = (id: number, armies: number, player = FOE): TerritoryState => mine(id, armies, player);

/** 1 ─ 2 ─ 3 ─ 4 in a line; bonus 100 (+4) is territories 1 and 2. */
const LINE4 = makeMap(4, [[1, 2], [2, 3], [3, 4]], [[100, 4, [1, 2]]]);

function stress(map: GameMap, entries: TerritoryState[], over: Partial<StressInput> = {}) {
  return stressPlan({
    graph: buildGraph(map),
    board: board(entries),
    me: ME,
    deploys: [],
    moves: [],
    opponents: [{ id: FOE, deploy: 5 }],
    settings: STD,
    ...over,
  });
}

const kinds = (replies: readonly StressReply[]) => replies.map((r) => `${r.kind} ${r.from ?? r.deployTo}>${r.to ?? ''} first:${r.firstMover}`);

describe('stressPlan', () => {
  it('finds nothing to report when no single reply takes anything', () => {
    // The stack next to me has 3 and gets 5 more: 7 attack my 10 and fail.
    const r = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)]);
    expect(r.safe).toBe(true);
    expect(r.replies).toEqual([]);
    expect(r.considered).toBeGreaterThan(0);
    expect(r.exact).toBe(true);
  });

  it('names the reply that takes a border the plan emptied, and the bonus that goes with it', () => {
    // I walk 9 of the 10 away from the border; 7 attackers then take the 1 left.
    const r = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)], { moves: [{ from: 2, to: 1, armies: 9 }] });
    expect(r.safe).toBe(false);
    const w = r.worst!;
    expect(w).toMatchObject({ opponent: FOE, kind: 'attack', deployTo: 3, deploy: 5, from: 3, to: 2, armies: 7 });
    expect(w.lost).toEqual([2]);
    expect(w.bonusesLost).toEqual([{ id: 100, value: 4 }]);
    expect(w.incomeLost).toBe(4);
    // It only works when my transfer runs first: struck first, the 10 are still there.
    expect(w.firstMover).toBe('me');
    expect(r.replies.every((x) => x.firstMover === 'me')).toBe(true);
    expect(r.atRisk.territories).toEqual([{ id: 2, replies: 1 }]);
    expect(r.atRisk.bonuses).toEqual([{ id: 100, value: 4, replies: 1 }]);
  });

  it('carries each order\'s options to the resolver: mode, percentage, commander (#165)', () => {
    // A Transfer Only order onto the enemy does nothing: the 10 stay home.
    const t = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)], { moves: [{ from: 2, to: 3, armies: 9, mode: 'transfer-only' }] });
    expect(t.baseline.log[0]).toMatchObject({ result: 'skipped', reason: 'transfer-only' });
    // 50% of the 9 that can move is 4 (a half rounds down).
    const p = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)], { moves: [{ from: 2, to: 1, armies: 50, byPercent: true }] });
    expect(p.baseline.log[0]).toMatchObject({ sent: 4, result: 'transferred' });
  });

  it('simulates only the known move order when the first mover is given', () => {
    const entries = [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)];
    const moves = [{ from: 2, to: 1, armies: 9 }];
    expect(stress(LINE4, entries, { moves, firstMover: 'opponent' }).safe).toBe(true);
    expect(stress(LINE4, entries, { moves, firstMover: 'me' }).safe).toBe(false);
  });

  it('reports an attack of mine that fails when its target is reinforced', () => {
    // 7 take the 4 as the board stands; with 5 more on it they kill only 4 of 9.
    const r = stress(LINE4, [mine(1, 2), mine(2, 8), foe(3, 4), foe(4, 1)], { moves: [{ from: 2, to: 3, armies: 7 }] });
    expect(r.baseline.captured).toEqual([3]);
    const reinforce = r.replies.find((x) => x.kind === 'reinforce')!;
    expect(reinforce).toMatchObject({ deployTo: 3, deploy: 5 });
    expect(reinforce.capturesFailed).toEqual([3]);
    // Six outcomes stop it: the stack on 3 striking my source (either order, alone or with every
    // stack), the stack on 4 walking in first, and the deploy simply sitting on it.
    expect(r.atRisk.captures).toEqual([{ id: 3, replies: 6 }]);
    // Five tried: the dodge into its own 4 (#180) costs nothing — my 7 take 3 from the guard.
    expect(r.considered).toBe(5);
    expect(r.harmful).toBe(4);
    expect(r.dodges).toEqual([expect.objectContaining({ stack: 3, exit: 4, exitOwner: 'own', harmful: false })]);
  });

  describe('a target softened by one order and taken by a later one', () => {
    // 1 ─ 3 ─ 2: my 1 and my 2 both border the neutral 3 (2 armies).
    const V = makeMap(3, [[1, 3], [2, 3]]);
    const none = { opponents: [] as StressInput['opponents'] };

    it('lists it in captures and softened, never in failed', () => {
      // 2 attack 2 and fail (kill 1, lose 1 or so); the next 2 take what is left.
      const r = stress(V, [mine(1, 3), mine(2, 3), neutral(3, 2)], {
        ...none,
        moves: [
          { from: 1, to: 3, armies: 2 },
          { from: 2, to: 3, armies: 2 },
        ],
      });
      expect(r.baseline.log.map((e) => e.result)).toEqual(['failed', 'captured']);
      expect(r.baseline.captured).toEqual([3]);
      expect(r.baseline.failed).toEqual([]);
      expect(r.baseline.softened).toEqual([3]);
    });

    it('keeps a lone failed attack in failed', () => {
      const r = stress(V, [mine(1, 3), mine(2, 3), neutral(3, 2)], { ...none, moves: [{ from: 1, to: 3, armies: 2 }] });
      expect(r.baseline.captured).toEqual([]);
      expect(r.baseline.failed).toEqual([3]);
      expect(r.baseline.softened).toEqual([]);
    });
  });

  describe('a chain A → B → C', () => {
    // 1 (mine) ─ 2 (neutral 1) ─ 3 (neutral 6).
    const L = makeMap(3, [[1, 2], [2, 3]]);
    const moves = [
      { from: 1, to: 2, armies: 9 },
      { from: 2, to: 3, armies: 5 },
    ];

    it('without Multi-Attack the second order sends nothing: C is a short order, not a failed attack', () => {
      const r = stress(L, [mine(1, 10), neutral(2, 1), neutral(3, 6)], { opponents: [], moves });
      expect(r.baseline.captured).toEqual([2]);
      expect(r.baseline.failed).toEqual([]);
      expect(r.baseline.softened).toEqual([]);
      expect(r.baseline.log[1]).toMatchObject({ to: 3, result: 'skipped', reason: 'no-armies' });
    });

    it('with Multi-Attack a failing B → C leaves C failed and B captured', () => {
      const r = stress(L, [mine(1, 10), neutral(2, 1), neutral(3, 6)], { opponents: [], moves, settings: { ...STD, multiAttack: true } });
      expect(r.baseline.log[1]).toMatchObject({ to: 3, result: 'failed' });
      expect(r.baseline.captured).toEqual([2]);
      expect(r.baseline.failed).toEqual([3]);
      expect(r.baseline.softened).toEqual([]);
    });
  });

  describe('dodges', () => {
    // 1 (mine) ─ 2 (its) ─ 3 (its own exit).
    const D = makeMap(3, [[1, 2], [2, 3]]);

    it('tries no dodge out of a territory with nothing to move (0 armies, no commander)', () => {
      const r = stress(D, [mine(1, 10), foe(2, 0), foe(3, 1)], {
        opponents: [{ id: FOE, deploy: 43 }],
        settings: { ...STD, oneArmyStandsGuard: false },
        moves: [{ from: 1, to: 2, armies: 9 }],
      });
      expect(r.dodges).toEqual([]);
      expect(r.replies.some((x) => x.kind === 'dodge')).toBe(false);
    });

    it('carries the stack\'s own standing armies beside its deploy', () => {
      const r = stress(D, [mine(1, 60), foe(2, 5), foe(3, 1)], { opponents: [{ id: FOE, deploy: 43 }], moves: [{ from: 1, to: 2, armies: 59 }] });
      expect(r.dodges).toEqual([expect.objectContaining({ stack: 2, exit: 3, armies: 5, deploy: 43 })]);
    });
  });

  describe('gather (#593 5c): its stacks beside a territory I attack move in first', () => {
    // 1 (mine) ─ 2 (its 1) ─ 3 (its 24): the Tibet case, a 1-army territory beside its big stack.
    const BAIT = makeMap(3, [[1, 2], [2, 3]]);
    const entries = [mine(1, 4), foe(2, 1), foe(3, 24)];
    const moves = [{ from: 1, to: 2, armies: 3 }];

    it('reports my attack failing when its stack beside the target moves in first, with no deploy at all', () => {
      const r = stress(BAIT, entries, { moves, opponents: [{ id: FOE, deploy: 0 }] });
      expect(r.baseline.captured).toEqual([2]);
      const g = r.replies.find((x) => x.kind === 'gather')!;
      expect(g).toMatchObject({ opponent: FOE, deployTo: 2, deploy: 0, movedIn: [{ from: 3, armies: 23 }], firstMover: 'opponent' });
      expect(g.capturesFailed).toEqual([2]);
      expect(g.myArmies).toBeLessThan(0);
    });

    it('puts its deploy on the target too', () => {
      const r = stress(BAIT, entries, { moves, opponents: [{ id: FOE, deploy: 12 }] });
      expect(r.replies.find((x) => x.kind === 'gather')).toMatchObject({ deployTo: 2, deploy: 12, movedIn: [{ from: 3, armies: 23 }] });
    });

    it('is not tried when I am known to move first and the attack is my first order', () => {
      const r = stress(BAIT, entries, { moves, opponents: [{ id: FOE, deploy: 0 }], firstMover: 'me' });
      expect(r.replies.some((x) => x.kind === 'gather')).toBe(false);
    });

    it('is not tried when no stack of its beside the target can move', () => {
      const r = stress(BAIT, [mine(1, 4), foe(2, 1), foe(3, 1)], { moves, opponents: [{ id: FOE, deploy: 0 }] });
      expect(r.replies.some((x) => x.kind === 'gather')).toBe(false);
    });
  });

  it('tells a capture that is taken straight back from one that never happens', () => {
    // I take the neutral 3 with 3 (2 survive) beside the enemy's 4, which can reach it with 8.
    const r = stress(LINE4, [mine(1, 1), mine(2, 4), neutral(3, 2), foe(4, 4)], { moves: [{ from: 2, to: 3, armies: 3 }] });
    expect(r.baseline.captured).toEqual([3]);
    // Moving first I take it and lose it again; moving second the enemy is already on it.
    const after = r.replies.find((x) => x.firstMover === 'me')!;
    expect(after).toMatchObject({ kind: 'attack', from: 4, to: 3, retaken: [3], capturesFailed: [], lost: [] });
    const before = r.replies.find((x) => x.firstMover === 'opponent')!;
    expect(before).toMatchObject({ kind: 'attack', from: 4, to: 3, retaken: [], capturesFailed: [3], lost: [] });
    expect(r.atRisk.captures).toEqual([{ id: 3, replies: 2 }]);
  });

  it('puts a lost commander above everything else', () => {
    const withCommander = (t: TerritoryState): TerritoryState => ({ ...t, specialUnits: [{ kind: 'commander', id: 'c', playerId: ME }] });
    // Two borders: territory 2 guards a +4 bonus, territory 5 holds my commander behind 2 armies.
    const map = makeMap(6, [[1, 2], [2, 3], [1, 5], [5, 6]], [[100, 4, [1, 2]]]);
    const r = stress(map, [mine(1, 2), mine(2, 1), foe(3, 6), withCommander(mine(5, 2)), foe(6, 12)], {
      opponents: [{ id: FOE, deploy: 5 }],
    });
    expect(r.worst).toMatchObject({ kind: 'attack', to: 5, commanderLost: true });
    expect(r.replies.some((x) => x.to === 2 && x.incomeLost === 4)).toBe(true);
  });

  it('gives each opponent its own deploy, and never treats a teammate as one', () => {
    const map = makeMap(5, [[1, 2], [2, 3], [2, 4], [2, 5]]);
    const r = stress(map, [mine(1, 1), mine(2, 6), foe(3, 3), foe(4, 3, OTHER), foe(5, 9, 40)], {
      opponents: [
        { id: FOE, deploy: 2 },
        { id: OTHER, deploy: 9 },
      ],
      teams: new Map([
        [ME, 1],
        [40, 1],
        [FOE, 2],
        [OTHER, 3],
      ]),
    });
    // FOE: 3 + 2 − 1 = 4 attackers kill 2 of 6. OTHER: 3 + 9 − 1 = 11 kill 7 and take it.
    expect(r.replies.map((x) => x.opponent)).toEqual([OTHER]);
    expect(r.worst).toMatchObject({ opponent: OTHER, deploy: 9, armies: 11, lost: [2] });
  });

  it('also tries every stack attacking at once, which needs no deploy to break two borders', () => {
    // Two enemy stacks already big enough: one deploy cannot explain both losses, existing armies can.
    const map = makeMap(5, [[1, 2], [1, 3], [2, 4], [3, 5]], [[100, 3, [1, 2]], [101, 3, [1, 3]]]);
    const r = stress(map, [mine(1, 1), mine(2, 2), mine(3, 2), foe(4, 9), foe(5, 9)], { opponents: [{ id: FOE, deploy: 0 }] });
    const all = r.replies.find((x) => x.kind === 'all-attack')!;
    expect(all.lost).toEqual([2, 3]);
    expect(all.incomeLost).toBe(6);
    expect(r.worst).toBe(r.replies[0]);
    expect(r.worst!.kind).toBe('all-attack');
  });

  it('spreads the stacks of an all-out attack over different targets when they can reach several', () => {
    // Both stacks touch both of my territories: together they take both, not the same one twice.
    const map = makeMap(4, [[1, 2], [1, 3], [1, 4], [2, 3], [2, 4]]);
    const r = stress(map, [mine(1, 2), mine(2, 2), foe(3, 9), foe(4, 9)], { opponents: [{ id: FOE, deploy: 0 }] });
    const all = r.replies.find((x) => x.kind === 'all-attack')!;
    expect(all.lost).toEqual([1, 2]);
    expect(all.attacks).toEqual([
      { from: 3, to: 1 },
      { from: 4, to: 2 },
    ]);
  });

  it('lists my territories that border what it cannot see, since nothing there is tested', () => {
    const r = stress(LINE4, [mine(1, 2), mine(2, 10), fogged(3), fogged(4)]);
    expect(r.blindBorders).toEqual([2]);
    expect(r.considered).toBe(0);
    // Nothing was tried, so nothing is known: never "safe".
    expect(r.safe).toBeNull();
  });

  it('lists a territory the plan takes beside the fog as a blind capture, never a blind border', () => {
    const map = makeMap(4, [[1, 2], [2, 3], [3, 4]]);
    const r = stress(map, [mine(1, 1), mine(2, 4), neutral(3, 2), fogged(4)], { moves: [{ from: 2, to: 3, armies: 3 }] });
    expect(r.blindBorders).toEqual([]);
    expect(r.blindCaptures).toEqual([3]);
    expect(r.safe).toBeNull();
  });

  it('keeps a starting border beside the fog in blindBorders, apart from a capture beside it', () => {
    // 1 ─ 2 ─ 3 ─ 4, 2 ─ 5: my 2 borders the fog on 5 from the start; I take the neutral 3, beside the fog on 4.
    const map = makeMap(5, [[1, 2], [2, 3], [3, 4], [2, 5]]);
    const r = stress(map, [mine(1, 1), mine(2, 6), neutral(3, 2), fogged(4), fogged(5)], { moves: [{ from: 2, to: 3, armies: 4 }] });
    expect(r.blindBorders).toEqual([2]);
    expect(r.blindCaptures).toEqual([3]);
  });

  it('treats a territory whose owner shows but whose armies do not as fog: no reply from a stack of unknown size', () => {
    const ownerOnly: TerritoryState = { territoryId: 3, owner: { kind: 'player', playerId: FOE }, armies: null, fogLevel: 'OwnerOnly' };
    const r = stress(LINE4, [mine(1, 2), mine(2, 3), ownerOnly, fogged(4)]);
    expect(r.considered).toBe(0);
    expect(r.blindBorders).toEqual([2]);
    expect(r.safe).toBeNull();
  });

  it('lets an enemy commander join the attack from its stack', () => {
    // 3 armies and a commander, with 5 more: 7 armies and the commander fight as 14 and kill 8.
    const withCommander: TerritoryState = { ...foe(3, 3), specialUnits: [{ kind: 'commander', id: 'c', playerId: FOE }] };
    const r = stress(LINE4, [mine(1, 2), mine(2, 6), withCommander, foe(4, 1)]);
    expect(r.safe).toBe(false);
    expect(r.worst).toMatchObject({ kind: 'attack', from: 3, to: 2, lost: [2] });
  });

  it('also tries every stack on the one most valuable target, which a spread attack would miss', () => {
    // Two 7s both touch my 6 (a +5 bonus); one of them also touches my 20. Alone each kills 4 of the 6.
    const map = makeMap(5, [[1, 3], [1, 4], [2, 4], [1, 5]], [[100, 5, [1, 5]]]);
    const r = stress(map, [mine(1, 6), mine(2, 20), foe(3, 7), foe(4, 7), mine(5, 1)], { opponents: [{ id: FOE, deploy: 0 }] });
    expect(r.safe).toBe(false);
    expect(r.worst).toMatchObject({ kind: 'all-attack', lost: [1], incomeLost: 5 });
    expect(r.worst!.attacks).toEqual([
      { from: 3, to: 1 },
      { from: 4, to: 1 },
    ]);
  });

  it('counts a superbonus with the bonus it rests on, and does not rank a lost negative bonus as a gain', () => {
    // tinyMap: A (+3) = 1,2,3; B (+2) = 4,5; S (+4) = A + B; 6 and 7 beyond.
    const map = tinyMap();
    const r = stress(map, [mine(1, 3), mine(2, 3), mine(3, 3), mine(4, 3), mine(5, 1), foe(6, 9), foe(7, 1)]);
    expect(r.worst).toMatchObject({ lost: [5], incomeLost: 6 });
    expect(r.worst!.bonusesLost).toEqual([
      { id: 102, value: 2 },
      { id: 104, value: 4 },
    ]);
    // A −2 bonus on territory 2: losing it "gains" 2, which must not sink the reply below a mere failed capture.
    const neg = makeMap(4, [[1, 2], [2, 3], [3, 4]], [[100, -2, [1, 2]]]);
    const n = stress(neg, [mine(1, 2), mine(2, 1), foe(3, 9), neutral(4, 2)]);
    expect(n.worst).toMatchObject({ lost: [2], incomeLost: -2 });
  });

  it('a lost commander is one fact, not a list of everything I held', () => {
    const withCommander = (t: TerritoryState): TerritoryState => ({ ...t, specialUnits: [{ kind: 'commander', id: 'c', playerId: ME }] });
    const map = makeMap(5, [[1, 2], [2, 3], [1, 4], [4, 5]], [[100, 4, [1, 4]]]);
    const r = stress(map, [mine(1, 2), withCommander(mine(2, 2)), foe(3, 20), mine(4, 9), neutral(5, 2)], { moves: [{ from: 4, to: 5, armies: 3 }] });
    expect(r.worst).toMatchObject({ commanderLost: true, lost: [1, 2, 4], retaken: [], capturesFailed: [] });
    expect(r.atRisk.commander).toBeGreaterThan(0);
    expect(r.atRisk.territories).toEqual([]);
    expect(r.atRisk.bonuses).toEqual([]);
  });

  describe('one turn ahead (#156)', () => {
    // 1 ─ 2 ─ 3 ─ 4: territory 1 is a one-territory +12 bonus two steps from the stack on 3.
    const KEEP = makeMap(4, [[1, 2], [2, 3], [3, 4]], [[100, 12, [1]]]);

    it('lists a territory left thin behind one the enemy can take this turn', () => {
      // The bonus holds 1 army. This turn the 20 (+5) take territory 2 and 23 hold it; next turn
      // 23 + 5 less the guard, 27, reach that 1 army.
      const r = stress(KEEP, [mine(1, 1), mine(2, 1), foe(3, 20), foe(4, 1)]);
      expect(r.exposedNextTurn).toEqual([
        { territory: 1, armies: 1, opponent: FOE, from: 3, via: 2, attackers: 27, needs: 17, bonusesLost: [{ id: 100, value: 12 }], incomeLost: 12 },
      ]);
    });

    it('reads the territory as my own orders leave it', () => {
      // The plan walks 15 of the 16 out, toward the stack. Struck first, territory 2 is already the
      // enemy's when they arrive: they attack its 23, kill 9 and die. 14 + 5 less the guard reach the 1 left.
      const r = stress(KEEP, [mine(1, 16), mine(2, 1), foe(3, 20), foe(4, 1)], { moves: [{ from: 1, to: 2, armies: 15 }], firstMover: 'opponent' });
      expect(r.exposedNextTurn).toEqual([expect.objectContaining({ territory: 1, armies: 1, via: 2, attackers: 18, needs: 12 })]);
    });

    it('says how much would hold it, and drops it once that much is there', () => {
      // 16 kept: 27 attackers kill 16, so it still falls — it needs 17.
      const kept = stress(KEEP, [mine(1, 16), mine(2, 1), foe(3, 20), foe(4, 1)]);
      expect(kept.exposedNextTurn).toEqual([expect.objectContaining({ territory: 1, armies: 16, attackers: 27, needs: 17 })]);
      const held = stress(KEEP, [mine(1, 17), mine(2, 1), foe(3, 20), foe(4, 1)]);
      expect(held.exposedNextTurn).toEqual([]);
    });

    it('G2: counts a truce partner — a Diplomacy card ending next turn included — in the look-ahead', () => {
      // The partner stays among the opponents tried (D3), so its stack two steps away is next turn's threat.
      const r = stress(KEEP, [mine(1, 1), mine(2, 1), foe(3, 20), foe(4, 1)], { truces: [{ player: FOE, covered: [1, 2] }] });
      expect(r.exposedNextTurn).toEqual([expect.objectContaining({ territory: 1, opponent: FOE, from: 3, via: 2 })]);
    });

    it('looks through a neutral in between as well as a territory of mine', () => {
      const r = stress(KEEP, [mine(1, 3), neutral(2, 2), foe(3, 20), foe(4, 1)]);
      expect(r.exposedNextTurn).toEqual([expect.objectContaining({ territory: 1, via: 2, from: 3 })]);
      // This turn nothing of mine is in reach, so this turn's verdict is not "unsafe".
      expect(r.safe).toBeNull();
    });

    it('does not list what the stack cannot reach: the territory in between holds, or the next blow falls short', () => {
      expect(stress(KEEP, [mine(1, 1), mine(2, 30), foe(3, 20), foe(4, 1)]).exposedNextTurn).toEqual([]);
      expect(stress(KEEP, [mine(1, 30), mine(2, 1), foe(3, 20), foe(4, 1)]).exposedNextTurn).toEqual([]);
    });

    it('leaves territories the stack already touches to this turn\'s replies', () => {
      // Territory 2 is next to the stack now: it is in the replies, not in the look-ahead.
      const r = stress(KEEP, [mine(1, 30), mine(2, 1), foe(3, 20), foe(4, 1)]);
      expect(r.replies.some((x) => x.lost.includes(2))).toBe(true);
      expect(r.exposedNextTurn.map((e) => e.territory)).not.toContain(2);
    });

    it('cannot look through fog, and never from a teammate\'s stack', () => {
      expect(stress(KEEP, [mine(1, 1), fogged(2), foe(3, 20), foe(4, 1)]).exposedNextTurn).toEqual([]);
      const allied = stress(KEEP, [mine(1, 1), mine(2, 1), foe(3, 20, 40), neutral(4, 1)], {
        opponents: [{ id: FOE, deploy: 5 }],
        teams: new Map([
          [ME, 1],
          [40, 1],
          [FOE, 2],
        ]),
      });
      expect(allied.exposedNextTurn).toEqual([]);
    });

    it('lists the costliest exposure first, one line per territory', () => {
      // Two stacks can each come through: territory 1 (+12) and territory 6 (no bonus).
      const map = makeMap(7, [[1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [5, 3]], [[100, 12, [1]]]);
      // 3 (foe) touches 2 (mine, →1) and 5 (mine, →6).
      const r = stress(map, [mine(1, 2), mine(2, 1), foe(3, 20), foe(4, 1), mine(5, 1), mine(6, 2), neutral(7, 2)]);
      expect(r.exposedNextTurn.map((e) => [e.territory, e.via, e.incomeLost])).toEqual([
        [1, 2, 12],
        [6, 5, 0],
      ]);
    });

    it('can be switched off', () => {
      const r = stress(KEEP, [mine(1, 1), mine(2, 1), foe(3, 20), foe(4, 1)], { lookAhead: false });
      expect(r.exposedNextTurn).toEqual([]);
    });
  });

  it('is deterministic, orders replies worst first, and caps the list', () => {
    const map = makeMap(7, [[1, 2], [1, 3], [1, 4], [2, 5], [3, 6], [4, 7]], [[100, 5, [1, 2]], [101, 2, [1, 3]]]);
    const entries = [mine(1, 1), mine(2, 1), mine(3, 1), mine(4, 1), foe(5, 4), foe(6, 4), foe(7, 4)];
    const a = stress(map, entries, { maxReplies: 2 });
    const b = stress(map, entries, { maxReplies: 2 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.replies).toHaveLength(2);
    expect(a.replies[0]!.incomeLost).toBeGreaterThanOrEqual(a.replies[1]!.incomeLost);
    expect(a.harmful).toBe(4);
    expect(a.considered).toBe(4);
    expect(kinds(a.replies)).toEqual(['all-attack 5> first:undefined', 'attack 5>2 first:undefined']);
  });

  it('carries the resolver\'s caveats: not exact under luck, and the assumptions it leaned on', () => {
    const r = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 3), foe(4, 1)], { settings: { ...STD, luckModifier: 16 } });
    expect(r.exact).toBe(false);
    // Struck first by 13, my 10 are 2: the transfer of 9 I ordered sends the 1 it still can.
    const hit = stress(LINE4, [mine(1, 2), mine(2, 10), foe(3, 9), foe(4, 1)], { moves: [{ from: 2, to: 1, armies: 9 }] });
    expect(hit.assumptions.some((x) => /fewer/.test(x))).toBe(true);
  });
});

// B2 T6: a truce partner stays among the opponents tried (`safe` still means safe against a break);
// `safeIfTruceHolds` leaves out every reply in which a partner attacks a territory the truce covers.
describe('stressPlan with truces (B2 T6)', () => {
  // My 1 on T2 beside the foe's 3 on T3: its 5 deploy and attack take T2 (and bonus 100).
  const entries = [mine(1, 2), mine(2, 1), foe(3, 3), foe(4, 1)];

  it('a break the truce rules out still makes the plan unsafe; it is safe if the truce holds', () => {
    // Also the foe's 1 on T5 beside my 20 on T1: an attack there (no break) takes nothing.
    const map = makeMap(5, [[1, 2], [2, 3], [3, 4], [1, 5]], [[100, 4, [1, 2]]]);
    const r = stress(map, [mine(1, 20), mine(2, 1), foe(3, 3), foe(4, 1), foe(5, 1)], { truces: [{ player: FOE, covered: [2] }] });
    expect(r.safe).toBe(false);
    expect(r.safeIfTruceHolds).toBe(true);
    expect(r.worst).toMatchObject({ opponent: FOE, to: 2, breaksTruce: true });
    expect(r.replies.every((x) => x.breaksTruce === true)).toBe(true);
  });

  it('a reply on a territory the truce does not cover is no break', () => {
    const r = stress(LINE4, entries, { truces: [{ player: FOE, covered: [1] }] });
    expect(r.safe).toBe(false);
    expect(r.safeIfTruceHolds).toBe(false);
    expect(r.worst!.breaksTruce).toBeUndefined();
  });

  it('#376: the worst reply and the first exposure are ones a truce does not rule out', () => {
    // FOE (truce covering T2) can take T2 and break bonus 100; OTHER, with no truce, can take T5.
    const map = makeMap(6, [[1, 2], [2, 3], [3, 4], [5, 6]], [[100, 4, [1, 2]]]);
    const r = stress(map, [mine(1, 20), mine(2, 1), foe(3, 3), foe(4, 1), mine(5, 1), foe(6, 3, OTHER)], {
      opponents: [{ id: FOE, deploy: 5 }, { id: OTHER, deploy: 5 }],
      truces: [{ player: FOE, covered: [2] }],
    });
    expect(r.worst).toMatchObject({ opponent: OTHER, to: 5 });
    expect(r.worst!.breaksTruce).toBeUndefined();
    // Two steps out: FOE's stack reaches T1 only through the covered T2.
    const ahead = stress(LINE4, [mine(1, 1), mine(2, 1), foe(3, 20), foe(4, 1)], { truces: [{ player: FOE, covered: [1, 2] }] });
    expect(ahead.exposedNextTurn.length).toBeGreaterThan(0);
    expect(ahead.exposedNextTurn.every((e) => e.breaksTruce === true)).toBe(true);
    expect(stress(LINE4, [mine(1, 1), mine(2, 1), foe(3, 20), foe(4, 1)]).exposedNextTurn.some((e) => 'breaksTruce' in e)).toBe(false);
  });

  it('a truce with another player changes nothing for this one', () => {
    const r = stress(LINE4, entries, { truces: [{ player: OTHER, covered: [1, 2] }] });
    expect(r.safeIfTruceHolds).toBe(false);
  });

  it('without truces there is no safeIfTruceHolds and no reply is marked', () => {
    const r = stress(LINE4, entries);
    expect(r).not.toHaveProperty('safeIfTruceHolds');
    expect(r.replies.some((x) => 'breaksTruce' in x)).toBe(false);
  });

  it('with only breaks to try, a held truce leaves nothing tried: null', () => {
    // The foe's only reply is the attack on T2 (no move of mine to reinforce against).
    const r = stress(makeMap(3, [[1, 2], [2, 3]]), [mine(1, 2), mine(2, 1), foe(3, 3)], { truces: [{ player: FOE, covered: [2] }] });
    expect(r.safe).toBe(false);
    expect(r.safeIfTruceHolds).toBeNull();
  });
});
