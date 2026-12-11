// The threats of a planning pass (#133): what each opponent can bring against each territory of
// mine this turn — the trend of its stacks since the previous board (rule 1t, #69, #123), Local
// Deployment's enemy pools (#128), the fog's hidden stacks and the large stacks that left view
// (#164), Multi-Attack chains (#199), Bomb-sized threats (#163) — and the borders they make (rule
// 1), stated in the rationale and warnings. Run once, right after the deploy book (it reads no deploy).
import { carriesTeam } from '../../teams.js';
import { searchChains } from '../chains.js';
import { guaranteedKills } from '../combat.js';
import { FOG_PLAYER, foggedAttacks, foggedTakes, likelyStackAt } from '../commander-fog.js';
import { bfsDistances, neighborsOf } from '../graph.js';
import { couldHoldBonusPools, enemyDeployReaching, freeIncome } from '../local-deploy.js';
import { incomeBasis, LOST_STACK_TURNS } from '../opponents.js';
import {
  HIDDEN_POOL_INCOMES,
  MAX_NAMED_REVEALS,
  coverageText,
  FFA_LEAD_INCOME_RATIO,
  FFA_BIG_PRIOR_RATIO,
  FFA_BIG_SEATS,
  FFA_PRIOR_LEAD_RATIO,
  LOW_COVERAGE,
  MIN_ENEMY_DEPLOY,
  openingArmies,
  ownerShown,
  visibleState,
  type EnemyDeployEstimate,
  type PlanInput,
} from './shared.js';
import { gameBaseIncome, territoryIncome } from '../player.js';
import { simTerritories } from '../turn-sim.js';
import { VACATED_FOG_ARMIES } from './vacated.js';
import type { PlanCtx, PlanState } from './state.js';
import { byNum } from './util.js';


/** A visible enemy stack next to me that grew since the previous board (rule 1t): its armies then and now. */
export interface Growth {
  from: number;
  to: number;
  growth: number;
}
export interface Force {
  player: number;
  /** That player's movable armies (and units) next to the territory. */
  movable: number;
  /** That player's fastest-growing stack next to it (0 without a trend, or not projected). */
  growth: number;
  /** What that player may deploy there (its estimate; under Local Deployment what reaches it). */
  deploy: number;
  /**
   * The attack that takes as much as the force can (#128): the larger of that player's movable
   * plus max(deploy, growth) as one attack, and the single attack equivalent to several
   * separate attacks (each stack its own, and with `allPlayers`, every opponent's too).
   */
  threat: number;
  /** When separate attacks beat one: what they are, for the rationale. */
  split?: { attacks: number[]; takes: number; players: number[] };
  /** #199: when a Multi-Attack chain lands more than the stacks next to it: that chain. */
  chain?: ChainThreat;
}
/** #199: a Multi-Attack chain onto a territory of mine: its player, path (the stack first) and the armies it lands. */
export interface ChainThreat {
  player: number;
  path: readonly number[];
  armies: number;
}
export interface Exposure {
  id: number;
  player: number;
  /** Armies the enemy needs to take it. */
  take: number;
  /** Deploys it still needs next turn to hold. */
  need: number;
  /** The force it brings (its stacks beside it plus its deploy). */
  threat: number;
}
/** A border's threat ({@link forceAt}): the strongest player's force, separate attacks included. */
export interface Border extends Force {
  id: number;
  /** #201, behind: the worst-case threat when `threat` is the expected attack it is sized for. */
  worst?: number;
  /**
   * #235: I lead the FFA (#201) and `threat` is every adjacent opponent together: the strongest
   * single opponent's threat, lower, which the holds fall back to when the joint hold does not pay.
   */
  alone?: number;
  /**
   * #274: my commander's territory, sized for the worst case above the visible threat: the
   * opponents' (team's, or as the FFA leader everyone's) whole deploy, at least my own income,
   * plus every stack of theirs within two moves. Its parts, for the rationale.
   */
  commanderWorst?: { deploy: number; stacks: number; players: number[] };
  /**
   * Part 5: my commander's territory, sized for the fog's attackers above the visible threat (`PlanOptions.
   * foggedAttackers`): how many strike together, from which fogged territories, each `stack` + `deploy`.
   * `player` is {@link FOG_PLAYER} when no visible opponent faces it.
   */
  fogWorst?: { attackers: number; territories: number[]; stacks: number[]; stack: number; deploy: number };
}

/** The threats phase's helpers, for the phases after it. */
export type Threats = ReturnType<typeof threatsPhase>;
export type ThreatSources = ReturnType<typeof threatSources>;
export type ThreatForces = ReturnType<typeof threatForces>;

/** Read the threats against my territories, and state them. */
export function threatsPhase(pc: PlanCtx, ps: PlanState, input: PlanInput, valueOf: (t: number) => number) {
  const src = threatSources(pc, ps, input);
  const forces = threatForces(pc, ps, src, valueOf);
  const { borders, facing, borderAt, visibleBorderAt, safeAtStart } = borderThreats(pc, ps, input, src, forces);
  const {
    growthOf, deployReaching, reinforcementAt, leadDeployAt, holdArmies, bombSized, hiddenFoe, hiddenMovable, hiddenPool,
  } = src;
  const { chainAt, stacksAt, forceAt, threatAt, nextTurnAt, expectedAt, expectedSeenAt, exposure } = forces;
  const seen = visibleOpponents(pc, input);
  // #275 (b): say which held bonus's borders an untrusted estimate sized.
  if (!pc.custom)
    for (const u of [...(input.untrusted ?? [])].sort((a, b) => a.player - b.player)) {
      const sized = [...borders.values()].filter((b) => b.player === u.player && pc.untrustedAt(u.player, b.id) > 0).map((b) => b.id).sort(byNum);
      ps.rationale.push(
        `Player ${u.player}'s estimate is untrusted (#275: an observation broke it): ${
          sized.length
            ? `the border${sized.length === 1 ? '' : 's'} of my held bonuses facing it (${sized.map(pc.label).join(', ')}) ${sized.length === 1 ? 'is' : 'are'} sized for a deploy of ${Math.floor(u.deploy)}, not its estimate of ${pc.deployOf(u.player)}`
            : `no border of a bonus I hold faces it, so nothing is sized for its ${Math.floor(u.deploy)}`
        }.`,
      );
    }
  return {
    ...seen,
    growthOf,
    /** #420: each opponent's full-deploy border and the borders its top-up sizes (the leftover's revival reads it). */
    oneBorder: forces.oneBorder,
    /** #290: the previous board as given (the leftover reads which enemy stacks grew since). */
    previousBoard: input.previousBoard,
    deployReaching,
    reinforcementAt,
    leadDeployAt,
    holdArmies,
    bombSized,
    hiddenFoe,
    hiddenMovable,
    hiddenPool,
    chainAt,
    stacksAt,
    forceAt,
    threatAt,
    nextTurnAt,
    expectedAt,
    expectedSeenAt,
    exposure,
    borders,
    facing,
    borderAt,
    visibleBorderAt,
    safeAtStart,
  };
}

/** Rule 1t's trend, the enemy deploys that reach a territory, the fog's hidden stacks and the lost stacks (#164). */
export function threatSources(pc: PlanCtx, ps: PlanState, input: PlanInput) {
  const {
    g, s, game: ctx, foe, custom, estimates, deployOf, territories: state, label, mine, mineSet, unitsAt, guard, bombOn,
    rates, toTake, turnNow,
  } = pc;
  const { warnings, rationale } = ps;
  // ---- 1t. threat trend ----
  // Growth of each visible enemy territory next to me since the previous board
  // (visible both times, same owner, grown): its armies per turn of build-up.
  const growthOf = new Map<number, Growth>();
  if (input.previousBoard) {
    const before = new Map(input.previousBoard.territories.map((t) => [t.territoryId, t]));
    /** Same owner, shown with armies on both boards. */
    const heldBoth = (id: number, player: number) => {
      const a = visibleState(state.get(id));
      const b = visibleState(before.get(id));
      return a?.owner.kind === 'player' && a.owner.playerId === player && b?.owner.kind === 'player' && b.owner.playerId === player;
    };
    // #123: what each enemy territory visibly sent away (its shrink), claimed once (ascending ids)
    // by a growing neighbour of the same owner: that growth was a transfer, a one-off, not a trend.
    // The board cannot tell a fight from a transfer: a shrink beside another player's shrinking
    // stack is read as a fight and explains nothing.
    const shrinkLeft = new Map<number, number>();
    // A neighbour that shrank beside a shrinking stack of another player (me included) may have
    // lost a fight rather than sent armies (as `combatLosses` in the tracker reads it): it explains
    // no growth, so a deploy on the border beside it is still projected.
    const shrankBy = (id: number): { player: number; shrink: number } | null => {
      const a = visibleState(state.get(id));
      const b = visibleState(before.get(id));
      if (a?.owner.kind !== 'player' || b?.owner.kind !== 'player' || a.owner.playerId !== b.owner.playerId) return null;
      return { player: a.owner.playerId, shrink: b.armies! - a.armies! };
    };
    const fought = (id: number, player: number) =>
      neighborsOf(g, id).some((n) => {
        const o = shrankBy(n);
        return o !== null && o.player !== player && o.shrink > 0;
      });
    for (const [id, st] of state)
      if (st.owner.kind === 'player' && foe(st.owner.playerId) && heldBoth(id, st.owner.playerId) && !fought(id, st.owner.playerId))
        shrinkLeft.set(id, Math.max(0, visibleState(before.get(id))!.armies! - st.armies!));
    for (const [id, st] of [...state].sort((a, b) => a[0] - b[0])) {
      if (st.owner.kind !== 'player' || !foe(st.owner.playerId) || st.armies === null) continue;
      if (!neighborsOf(g, id).some((n) => mineSet.has(n))) continue;
      // Visible both times (#69): a stack hidden last turn only came into view.
      const was = visibleState(before.get(id));
      if (was?.owner.kind !== 'player' || was.owner.playerId !== st.owner.playerId || was.armies === null) continue;
      let growth = st.armies - was.armies;
      if (growth <= 0) continue;
      for (const n of [...neighborsOf(g, id)].sort((a, b) => a - b)) {
        const left = shrinkLeft.get(n);
        if (!left || growth <= 0 || !heldBoth(n, st.owner.playerId)) continue;
        const take = Math.min(left, growth);
        shrinkLeft.set(n, left - take);
        growth -= take;
      }
      // Projected growth never beats what it could have deployed, every ambiguous army read as
      // deploy (#123, `high`): a stack that walked in beside the fog is massing all the same
      // (lesson 5), but growth no deploy or fog arrival explains is not projected.
      const observedHigh = estimates.get(st.owner.playerId)?.observation?.high;
      if (observedHigh !== undefined) growth = Math.min(growth, observedHigh);
      if (growth > 0) growthOf.set(id, { from: was.armies, to: st.armies, growth });
    }
  }
  /** Each opponent's team, in a team game (#128): opponents on one team attack together. */
  const teamOf = new Map<number, number>();
  for (const p of ctx.players ?? []) if (carriesTeam(p.team) && foe(p.id)) teamOf.set(p.id, p.team);
  /**
   * Local Deployment (#128, #293): each opponent's bonuses it could hold (none of their territories
   * shown with another owner), as deploy pools that land only on their own territories. Empty without
   * Local Deployment or under the override.
   */
  const enemyPools = new Map<number, { value: number; members: ReadonlySet<number> }[]>();
  // #199: the one Local Deployment bound (local-deploy.ts), shared with check_plan's stress test.
  // A what-if `enemyDeploy` is taken as it stands: no pool bounds it.
  // #293 review: with per-territory income, income no pool carries (territories the fog hides) may land
  // anywhere, so what an estimate holds beyond every bonus it could hold counts as free; without it, a
  // border faces only the free income and the pools there.
  const perTerritory = (s.bonusArmyPer ?? 0) > 0;
  /** #433: the free income's floor is the game's own base income (0 and 3 exist), not the 5 of the default. */
  const gameBase = gameBaseIncome(s);
  if (s.localDeployments && !custom) {
    const foes = [...new Set([...state.values()].flatMap((t) => (t.owner.kind === 'player' && foe(t.owner.playerId) ? [t.owner.playerId] : [])))].sort(byNum);
    for (const [p, pools] of couldHoldBonusPools(g, foes, (t) => {
      const o = ownerShown(state.get(t))?.owner;
      return o === undefined ? undefined : o.kind === 'player' ? o.playerId : null;
    })) {
      enemyPools.set(p, pools);
      const e = estimates.get(p);
      const free = freeIncome(e?.base ?? 0, gameBase, e?.card?.armies ?? 0);
      const pooled = pools.reduce((n, q) => n + q.value, 0);
      const figure = deployOf(p);
      if (perTerritory && figure - pooled > free)
        warnings.push(
          `Local Deployment with per-territory income: player ${p}'s estimate of ~${figure} is more than its free income +${free} and the +${pooled} of bonuses it could hold, so the ${figure - pooled - free} beyond them is taken as per-territory income the fog hides, which may be deployed anywhere: every border faces it.`,
        );
    }
  }
  /**
   * What `player` may deploy on any of `on` (#128, #293): its whole estimate, except under Local
   * Deployment, where a bonus it could hold pays only into that bonus's territories: its free income
   * (base, never below {@link MIN_ENEMY_DEPLOY}, plus a Reinforcement card) plus the pools that contain
   * one of `on`, never above the estimate ({@link enemyDeployReaching}). A tracked total or a prior above
   * that never lands on one border. `figure` replaces the estimate (an untrusted opponent's, #275).
   */
  const deployReaching = (player: number, on: readonly number[], figure = deployOf(player)): number => {
    const pools = enemyPools.get(player);
    if (!pools) return figure;
    const e = estimates.get(player);
    return enemyDeployReaching(figure, freeIncome(e?.base ?? 0, gameBase, e?.card?.armies ?? 0), pools, on, perTerritory);
  };
  /**
   * #120: what the owner of enemy territory `t` may add there before my attack lands — its deploy
   * estimate (under Local Deployment, what reaches `t`), or its growth there per turn when larger
   * (rule 1t). 0 for a territory no opponent holds.
   */
  const reinforcementAt = (t: number): number => {
    const st = state.get(t);
    if (st?.owner.kind !== 'player' || !foe(st.owner.playerId)) return 0;
    return Math.max(deployReaching(st.owner.playerId, [t]), growthOf.get(t)?.growth ?? 0);
  };
  /**
   * #774: what a lead step or lead strike (the FFA lead lever, #167/#203) is sized for on enemy
   * territory `t`: its owner deploys once, so the deploy {@link reinforcementAt} reads is shared over
   * its `fronts` territories beside mine (at least 1), rounded up — `extra`, its share; `full`, the
   * whole figure. Off the lead lever, the whole figure (`fronts` 1). Holds, keeps and every other
   * attack keep the whole figure.
   */
  const frontsMemo = new Map<number, number>();
  /** How many of `owner`'s territories border mine (at least 1). */
  const frontsOf = (owner: number): number => {
    if (!frontsMemo.has(owner)) {
      let k = 0;
      for (const [id, s2] of state)
        if (s2.owner.kind === 'player' && s2.owner.playerId === owner && neighborsOf(g, id).some((n) => mineSet.has(n))) k++;
      frontsMemo.set(owner, Math.max(1, k));
    }
    return frontsMemo.get(owner)!;
  };
  const leadDeployAt = (t: number): { extra: number; full: number; fronts: number } => {
    const full = reinforcementAt(t);
    const st = state.get(t);
    if (!pc.leadLever || full <= 0 || st?.owner.kind !== 'player') return { extra: full, full, fronts: 1 };
    const fronts = frontsOf(st.owner.playerId);
    return { extra: Math.ceil(full / fronts), full, fronts };
  };
  /** Fewest armies on a territory that hold against `threat` attackers. */
  const holdArmies = (threat: number) => {
    let a = 0;
    while ((toTake(a) ?? Infinity) <= threat) a++;
    return a;
  };
  /**
   * #163: the threat to my `t` as a Bomb would leave it. A Bomb halves my stack before the attack
   * (the smaller half stays; a commander is unharmed), so it holds only with twice the armies: the
   * threat becomes the attack that the doubled stack just holds against. Where toTake is flat
   * across 2·armies+u−1 and 2·armies+u (luck, weighted rounding) no threat maps to a hold of exactly
   * 2·armies+u, so this rounds up to the next hold a threat can express: larger, never smaller.
   * The threat unchanged when no opponent may hold a Bomb.
   */
  const bombSized = (t: number, threat: number) => {
    if (!bombOn) return threat;
    const u = mineSet.has(t) ? unitsAt(t) : 0;
    const armies = Math.max(0, holdArmies(threat) - u);
    return armies > 0 ? Math.max(threat, toTake(2 * armies + u - 1) ?? threat) : threat;
  };
  /** The most defenders one attack of `attackers` takes ({@link toTake}); -1 when it takes none. */
  const reachMemo = new Map<number, number>();
  const takesAlone = (attackers: number): number => {
    if (!reachMemo.has(attackers)) reachMemo.set(attackers, holdArmies(attackers) - 1);
    return reachMemo.get(attackers)!;
  };
  /**
   * The armies a softening attack of `n` kills, in a separate-attack threat: the luck-free share,
   * rounded straight (S2) — deliberately not the game's luck and rounding. Under luck,
   * {@link guaranteedKills} is the fewest kills luck allows, which would understate a threat
   * whose last attack ({@link toTake}) is sized pessimistically for me; the luck-free share is
   * what the softener kills on average, under either rounding.
   */
  const killsOf = (n: number) => guaranteedKills(n, rates.offensiveKillRate, 0, 'StraightRound');
  /**
   * #164: the opponent holding `id` when its owner shows and the fog hides its armies (Dense and
   * Heavy fog): a threat of unknown size, never unseen land and never a target. Else `undefined`.
   */
  function hiddenFoe(id: number): number | undefined {
    const st = state.get(id);
    if (!st || visibleState(st) || !ownerShown(st) || st.owner.kind !== 'player' || !foe(st.owner.playerId)) return undefined;
    return st.owner.playerId;
  }
  /**
   * #164: what a stack of `player` the fog hides may move: its unaccounted armies from the tracker
   * (`unexplained`: earned and not seen since), the guard staying; 0 without a track (the guard alone).
   */
  function hiddenMovable(player: number): number {
    const pool = hiddenPool(player);
    return pool.cap === null ? pool.unexplained : Math.min(pool.unexplained, pool.cap);
  }
  /**
   * #164: the tracker's unaccounted armies of `player` and the cap on what one hidden stack moves,
   * {@link HIDDEN_POOL_INCOMES} turns of its income (`null` without an income figure).
   */
  function hiddenPool(player: number): { unexplained: number; cap: number | null } {
    const tr = input.tracks?.find((x) => x.playerId === player);
    // Its income, a Reinforcement card left out: the card is counted once, in the deploy.
    const e = estimates.get(player);
    // #427: a tracked figure a card play had set counts without it.
    const income = Math.max(e?.cardInTrack ? e.cardInTrack.income : (tr?.income ?? 0), (e?.estimate ?? 0) - (e?.card?.armies ?? 0));
    return {
      unexplained: Math.max(0, Math.floor(tr?.unexplained ?? 0)),
      cap: income > 0 ? HIDDEN_POOL_INCOMES * income : null,
    };
  }
  /**
   * #164: large stacks that left view (the tracker's `lostStacks`, for {@link LOST_STACK_TURNS}
   * turns after the last sighting), by my territory each can attack
   * this turn: one move a turn since the turn it was last seen, never through my land, onto a
   * territory the fog hides next to mine (fogged, or its owner's with the armies hidden). `via` is
   * the nearest such territory (then id); `from` the earliest turn it could attack there.
   */
  const lostAt = new Map<number, { player: number; seenOn: number; turn: number; armies: number; movable: number; via: number; from: number }[]>();
  /** #164: lost stacks that cannot attack my `t` this turn but can stand beside it (`via`) by next turn. */
  const lostSoon: { player: number; seenOn: number; turn: number; armies: number; movable: number; t: number; via: number }[] = [];
  /** #164: arrivals assume one move a turn; under Multi-attack a stack can chain moves and come sooner. */
  const multiNote = s.multiAttack ? ' (one move a turn assumed: with Multi-attack on it can arrive sooner)' : '';
  if (turnNow !== null)
    for (const tr of [...(input.tracks ?? [])].sort((a, b) => a.playerId - b.playerId)) {
      if (!foe(tr.playerId)) continue;
      for (const l of tr.lostStacks ?? []) {
        const elapsed = turnNow - l.turn;
        const movable = Math.max(0, l.armies - guard);
        if (elapsed < 1 || elapsed > LOST_STACK_TURNS || movable <= 0 || !g.territoryById.has(l.territoryId)) continue;
        const dist = bfsDistances(g, [l.territoryId], { passable: (x) => !mineSet.has(x) });
        for (const t of mine) {
          const via = neighborsOf(g, t)
            .filter((n) => {
              const d = dist.get(n);
              if (d === undefined || d > elapsed || mineSet.has(n) || visibleState(state.get(n))) return false;
              const o = ownerShown(state.get(n))?.owner;
              return o === undefined || (o.kind === 'player' && o.playerId === tr.playerId);
            })
            .sort((a, b) => dist.get(a)! - dist.get(b)! || a - b)[0];
          if (via === undefined) {
            // Not there yet: where it can stand next to `t` by next turn (a territory beside `t`
            // it can reach in one more move), warned of a turn ahead.
            if (elapsed + 1 > LOST_STACK_TURNS) continue;
            const soon = neighborsOf(g, t)
              .filter((n) => !mineSet.has(n) && (dist.get(n) ?? Infinity) <= elapsed + 1)
              .sort((a, b) => dist.get(a)! - dist.get(b)! || a - b)[0];
            if (soon !== undefined)
              lostSoon.push({ player: tr.playerId, seenOn: l.territoryId, turn: l.turn, armies: l.armies, movable, t, via: soon });
            continue;
          }
          lostAt.set(t, [
            ...(lostAt.get(t) ?? []),
            { player: tr.playerId, seenOn: l.territoryId, turn: l.turn, armies: l.armies, movable, via, from: l.turn + dist.get(via)! },
          ]);
        }
      }
    }
  {
    // One line per stack, naming each border it reaches (the first MAX_NAMED_REVEALS, then a count).
    const byStack = new Map<string, { l: { player: number; seenOn: number; turn: number; armies: number; movable: number }; at: string[] }>();
    for (const [t, ls] of [...lostAt].sort((a, b) => a[0] - b[0]))
      for (const l of ls) {
        const key = `${l.player}|${l.seenOn}|${l.turn}`;
        const e = byStack.get(key) ?? { l, at: [] };
        e.at.push(`${label(t)} from turn ${l.from} (through ${label(l.via)})`);
        byStack.set(key, e);
      }
    for (const { l, at } of byStack.values()) {
      const more = at.length > MAX_NAMED_REVEALS ? ` and ${at.length - MAX_NAMED_REVEALS} more` : '';
      rationale.push(
        `Player ${l.player}'s stack of ${l.armies} armies last seen on ${label(l.seenOn)} on turn ${l.turn} left view: it can attack ${at.slice(0, MAX_NAMED_REVEALS).join(', ')}${more}, so each one's worst case counts it as a separate threat of ${l.movable}${multiNote}.`,
      );
    }
    // A turn ahead: one warning per stack, naming each border it can stand beside by next turn.
    const soonBy = new Map<string, { l: (typeof lostSoon)[number]; at: string[] }>();
    for (const l of lostSoon) {
      const key = `${l.player}|${l.seenOn}|${l.turn}`;
      const e = soonBy.get(key) ?? { l, at: [] };
      e.at.push(`${label(l.via)}, next to my ${label(l.t)}`);
      soonBy.set(key, e);
    }
    for (const { l, at } of soonBy.values()) {
      const more = at.length > MAX_NAMED_REVEALS ? ` and ${at.length - MAX_NAMED_REVEALS} more` : '';
      warnings.push(
        `Player ${l.player}'s stack of ${l.armies} armies last seen on ${label(l.seenOn)} on turn ${l.turn} is out of view and can stand on ${at.slice(0, MAX_NAMED_REVEALS).join('; ')}${more}, by next turn, and attack the turn after with up to ${l.movable} plus its deploy: not counted in this turn's holds${multiNote}.`,
      );
    }
  }
  /**
   * #420: each opponent's largest top-up seen (its track's `topUp`: the most one of its stacks beside my
   * land grew in one turn). None under an explicit `enemyDeploy` (the caller's figure stands as given).
   */
  const topUpOf = new Map<number, number>();
  if (!custom)
    for (const tr of input.tracks ?? []) if (foe(tr.playerId) && typeof tr.topUp === 'number') topUpOf.set(tr.playerId, tr.topUp);
  /** #420 (P1 amended): the quiet neighbours with a top-up seen, by player. */
  const quietOf = new Map<number, { contactTurns: number; attacks: number } | { deployTurns: number; most: number }>();
  for (const q of input.quiet ?? []) if (topUpOf.has(q.player)) quietOf.set(q.player, { contactTurns: q.contactTurns, attacks: q.attacks });
  // A quiet border (owner request 2026-11-28): no build-up beside my land for QUIET_DEPLOY_TURNS turns running.
  if (!custom)
    for (const tr of input.tracks ?? []) {
      if (!foe(tr.playerId) || quietOf.has(tr.playerId) || !topUpOf.has(tr.playerId)) continue;
      const q = quietBorder(tr);
      if (q) quietOf.set(tr.playerId, q);
    }
  return {
    growthOf,
    teamOf,
    deployReaching,
    reinforcementAt,
    leadDeployAt,
    frontsOf,
    holdArmies,
    bombSized,
    takesAlone,
    killsOf,
    hiddenFoe,
    hiddenMovable,
    hiddenPool,
    lostAt,
    topUpOf,
    quietOf,
  };
}

/** A quiet border's run (owner request 2026-11-28): the turns read in a row, and the most put beside my land in one. */
export const QUIET_DEPLOY_TURNS = 3;
/** The most one stack of its beside my land may grow in a turn of a quiet run: one army is no build-up. */
export const QUIET_DEPLOY_MAX = 1;
/**
 * The share of its deploy a quiet border's most valuable border of mine still holds against (owner decision
 * 2026-11-28, after the Italy case's next turn: the opponent put ~12 of a ~17 deploy beside that stack).
 */
export const QUIET_DEPLOY_SHARE = 0.5;
/** What a quiet border's most valuable border holds against beyond the stacks there: {@link QUIET_DEPLOY_SHARE} of `deploy`. */
export const quietFloor = (deploy: number) => Math.ceil(Math.max(0, deploy) * QUIET_DEPLOY_SHARE);

/**
 * A quiet border (owner request 2026-11-28, the Italy case: a 24-army stack sat a whole turn guarding a
 * bonus against an opponent that had put 0 or 1 armies beside my land for three turns). The opponent's
 * last {@link QUIET_DEPLOY_TURNS} observed turns, consecutive and ending at its newest board, each read a
 * top-up beside my land (`ObservedTurn.topUp`: a stack of its beside mine in view with armies on both
 * boards) of at most {@link QUIET_DEPLOY_MAX}. Then it is read like #420's quiet neighbour: every border
 * of mine facing it is sized at its stacks there plus its largest top-up seen, not its whole deploy, and
 * what stands above that is free for captures. `null` when the run is shorter, broken or louder, or (#987) when it
 * took a territory of mine on any turn of the run.
 */
export function quietBorder(tr: {
  lastTurn: number;
  turns: readonly { from: number; to: number; topUp?: number; tookFromMe?: true }[];
}): { deployTurns: number; most: number } | null {
  const run = tr.turns.slice(-QUIET_DEPLOY_TURNS);
  if (run.length < QUIET_DEPLOY_TURNS || run[run.length - 1]!.to !== tr.lastTurn) return null;
  for (let i = 0; i < run.length; i++) {
    const t = run[i]!;
    if (t.to !== t.from + 1 || (i > 0 && run[i - 1]!.to !== t.from)) return null;
    if (t.topUp === undefined || t.topUp > QUIET_DEPLOY_MAX || t.tookFromMe) return null;
  }
  return { deployTurns: run.length, most: Math.max(...run.map((t) => t.topUp!)) };
}

/** What each opponent can bring against one territory: its stacks, its deploy, its Multi-Attack chains (#199). */
export function threatForces(pc: PlanCtx, ps: PlanState, src: ThreatSources, valueOf: (t: number) => number) {
  const { g, board, s, foe, territories: state, mineSet, unitsAt, guard, rates, toTake, ffaLeader, untrustedAt } = pc;
  const { captured } = ps;
  /**
   * G2 (T9, D3): a player a Diplomacy card shields me from only this turn is a foe again next turn:
   * {@link nextTurnAt} (the frontier and a completion's defensibility) counts its stacks.
   */
  const returning = pc.truce.lookAheadFoes;
  /** #293: under Local Deployment a next-turn judgement counts the visible stacks one step behind a front. */
  const behindNext = s.localDeployments === true && !pc.custom;
  const foeNext = (p: number) => foe(p) || returning.has(p);
  const {
    growthOf, teamOf, deployReaching, holdArmies, bombSized, takesAlone, killsOf, hiddenFoe, hiddenMovable, lostAt,
  } = src;
  /**
   * #199: under Multi-Attack, every visible enemy stack's attack chains ({@link searchChains}: its
   * deploy that reaches it, less the guard, its commander left behind; luck-free, capped) that take
   * one territory or more not mine and then attack a territory — of mine, or one this plan may
   * capture (a territory not its player's own) — by that territory, most armies first. With
   * `standing`, the stack's armies alone, no deploy: armies already there, for the floor tier.
   * Built on first use; empty without Multi-Attack.
   */
  const chainMemo = new Map<boolean, Map<number, ChainThreat[]>>();
  const chainsOnto = (t: number, standing = false): readonly ChainThreat[] => {
    if (!s.multiAttack) return [];
    let memo = chainMemo.get(standing);
    if (!memo) {
      memo = new Map<number, ChainThreat[]>();
      chainMemo.set(standing, memo);
      const sim = simTerritories(board);
      for (const [n, st] of [...state].sort((a, b) => a[0] - b[0])) {
        if (st.owner.kind !== 'player' || !foe(st.owner.playerId) || st.armies === null || hiddenFoe(n) !== undefined) continue;
        const player = st.owner.playerId;
        const team = teamOf.get(player);
        searchChains({
          graph: g,
          territories: sim,
          from: n,
          sending: Math.max(0, st.armies - guard) + (standing ? 0 : deployReaching(player, [n])),
          guard,
          ...rates,
          hostile: (_id, x) => x.owner === 'neutral' || (typeof x.owner === 'number' && x.owner !== player && (team === undefined || teamOf.get(x.owner) !== team)),
          goOn: (id) => !mineSet.has(id),
          onAttack: (a) => {
            const to = a.path[a.path.length - 1]!;
            if (a.path.length < 3) return;
            memo!.set(to, [...(memo!.get(to) ?? []), { player, path: a.path, armies: a.sending }]);
          },
        });
      }
      for (const list of memo.values()) list.sort((a, b) => b.armies - a.armies || a.player - b.player || a.path.join().localeCompare(b.path.join()));
    }
    return memo.get(t) ?? [];
  };
  /**
   * #199: the strongest chain onto `t` (mine, or a capture) that passes through no territory in
   * `gone`; with `standing`, of the stack's armies alone, no deploy.
   */
  const chainAt = (t: number, gone: (n: number) => boolean, standing = false): ChainThreat | undefined =>
    chainsOnto(t, standing).find((c) => !c.path.some((x) => x !== t && gone(x)));
  /**
   * The enemy force that can hit my `t` next turn (#128). Per opponent: each of its stacks next
   * to `t` (territories in `gone` excluded) is movable armies plus its units, and it may deploy
   * {@link deployReaching} there — onto one stack — plus, with `trend`, its fastest growth when
   * larger. One attack of all of it is the old model (a transfer then an attack); separate attacks
   * each round on their own, so a 1-army softener kills 1 at 60% and the last attack takes the
   * rest: the force reaches max over the last attack L of Σ kills(others) + reach(L). With
   * `allPlayers`, every opponent next to `t` may attack it in the same turn (worst case); else
   * each opponent alone. `player` is the strongest one alone. `null` with no opponent next to it.
   */
  /**
   * Per opponent, its stacks next to my `t` (territories in `gone` excluded) and what each may
   * move: visible stacks their movable armies and units; #164's hidden stacks its unaccounted
   * armies, once per border (its first hidden stack carries them); stacks that left view
   * ({@link lostAt}), the pool's carrier keeping what they leave of it. With `trend`, its fastest
   * growth there. Shared by {@link forceAt} and the floor tier's armies already next to a border.
   */
  const stacksAt = (t: number, gone: (n: number) => boolean, trend: boolean, nextTurn = false, behind = false, seenOnly = false) => {
    const isFoe = nextTurn ? foeNext : foe;
    const byPlayer = new Map<number, { stacks: { id: number; movable: number }[]; growth: number; behind?: number[] }>();
    // #164: a player's unaccounted armies are one pool, in one place at most: its first hidden stack
    // next to `t` carries them; any other hidden stack of it there is the guard alone (movable 0).
    const pooled = new Set<number>();
    const carrier = new Map<number, number>();
    for (const n of [...neighborsOf(g, t)].sort(byNum)) {
      const st = state.get(n);
      if (gone(n) || st?.owner.kind !== 'player' || !isFoe(st.owner.playerId)) continue;
      // #164: an owner shown with its armies hidden (Dense / Heavy fog) is a stack of bounded size.
      const hidden = hiddenFoe(n) !== undefined;
      if (st.armies === null && !hidden) continue;
      const p = byPlayer.get(st.owner.playerId) ?? { stacks: [], growth: 0 };
      // An enemy commander can join the attack: it fights as COMMANDER_STRENGTH armies.
      // `seenOnly`: a stack whose armies the fog hides moves nothing (its owner's deploy still counts).
      const movable = !hidden
        ? Math.max(0, st.armies! - guard) + unitsAt(n)
        : seenOnly || pooled.has(st.owner.playerId)
          ? 0
          : hiddenMovable(st.owner.playerId);
      if (hidden && !seenOnly && !pooled.has(st.owner.playerId)) carrier.set(st.owner.playerId, n);
      if (hidden) pooled.add(st.owner.playerId);
      p.stacks.push({ id: n, movable });
      if (trend && !hidden) p.growth = Math.max(p.growth, growthOf.get(n)?.growth ?? 0);
      byPlayer.set(st.owner.playerId, p);
    }
    // #164: a large stack that left view and can stand next to `t` by now: a separate stack of its owner.
    for (const l of seenOnly ? [] : (lostAt.get(t) ?? [])) {
      if (gone(l.via)) continue;
      const p = byPlayer.get(l.player) ?? { stacks: [], growth: 0 };
      const there = p.stacks.find((x) => x.id === l.via);
      if (there) there.movable = Math.max(there.movable, l.movable);
      else p.stacks.push({ id: l.via, movable: l.movable });
      byPlayer.set(l.player, p);
    }
    // #164: a lost stack's armies left the visible total, so they are part of its owner's
    // unaccounted armies: the pool's carrier keeps only what the lost stacks elsewhere on this
    // border leave of it, so the two together are never more than the larger. A lost stack via the
    // carrier itself is a stack seen there: the carrier keeps at least it.
    for (const [player, id] of carrier) {
      const p = byPlayer.get(player)!;
      const theirs = (lostAt.get(t) ?? []).filter((l) => l.player === player && !gone(l.via));
      const lostElsewhere = theirs.filter((l) => l.via !== id);
      if (!lostElsewhere.length) continue;
      const c = p.stacks.find((x) => x.id === id)!;
      const viaCarrier = theirs.filter((l) => l.via === id).reduce((n, l) => Math.max(n, l.movable), 0);
      const pool = hiddenMovable(player);
      c.movable = Math.max(viaCarrier, pool - lostElsewhere.reduce((n, l) => n + l.movable, 0));
    }
    // #293: for a next-turn judgement under Local Deployment, its visible stacks one step behind its
    // front (beside one of its stacks next to `t`, not next to `t` themselves) can walk up this turn
    // and attack next turn: each joins the front stack it borders (the lowest id), once.
    if (behind)
      for (const [player, p] of byPlayer) {
        const front = p.stacks.filter((x) => visibleState(state.get(x.id)) !== undefined).map((x) => x.id);
        const seen = new Set<number>([t, ...p.stacks.map((x) => x.id)]);
        const ids: number[] = [];
        for (const f of [...front].sort(byNum))
          for (const m of [...neighborsOf(g, f)].sort(byNum)) {
            const st = visibleState(state.get(m));
            if (seen.has(m) || gone(m) || st?.owner.kind !== 'player' || st.owner.playerId !== player || neighborsOf(g, m).includes(t)) continue;
            seen.add(m);
            const walk = Math.max(0, st.armies! - guard) + unitsAt(m);
            if (walk <= 0) continue;
            p.stacks.find((x) => x.id === f)!.movable += walk;
            ids.push(m);
          }
        if (ids.length) p.behind = ids.sort(byNum);
      }
    return byPlayer;
  };
  /**
   * #420 (owner decision of 2026-11-20, "One opponent's deploy"): an opponent deploys its income in one
   * place, so its full deploy sizes only its single most valuable border of mine (by protected value —
   * `valueOf` —, then its movable armies beside it, then id); each other border of mine its stacks face is
   * sized at those stacks alone (#603: the self-play arena; before it, those stacks plus its largest top-up seen,
   * which kept every border sized for nearly the whole deploy once the opponent had once dumped it on one) —
   * in a free-for-all, those stacks plus its share of the deploy ({@link shareOf}, #773). `capAt`:
   * by my territory, the players capped there and the figure; `primary`: each such player's full border.
   * Not on my commander's territory (rule 1k's worst case), nor for an untrusted estimate (#275) at that
   * border, a player with no top-up seen, or one facing a single border of mine. A quiet neighbour
   * (`quietOf`, #420's P1 amendment) has every border capped so, its most valuable one included, and no
   * `primary`. Judged on the board as it stands (no territory gone) and built once.
   */
  let oneBorderMemo: { capAt: Map<number, Map<number, number>>; primary: Map<number, number> } | undefined;
  /**
   * #773: in a free-for-all (two or more opponents) the deploy lands once but may be spread: a border other
   * than the most valuable one holds against its share of it, the deploy ÷ the opponent's territories beside
   * mine (rounded up; #774's lead attacks size their targets the same way). 0 in a 1v1 or a team game (#603:
   * the stacks alone), and with `PlanOptions.experiments: ['legacy-alone']` (research).
   */
  const sharedDeploy = pc.profile.format === 'ffa' && pc.profile.opponents >= 2 && pc.opts.experiments?.includes('legacy-alone') !== true;
  const shareOf = (player: number): number => (sharedDeploy ? Math.ceil(pc.deployOf(player) / src.frontsOf(player)) : 0);
  const oneBorder = () => {
    if (oneBorderMemo) return oneBorderMemo;
    oneBorderMemo = { capAt: new Map(), primary: new Map() };
    if (!src.topUpOf.size) return oneBorderMemo;
    const facing = new Map<number, { t: number; movable: number }[]>();
    for (const t of [...pc.mine].sort(byNum))
      for (const [player, p] of stacksAt(t, () => false, false)) {
        if (!src.topUpOf.has(player)) continue;
        facing.set(player, [...(facing.get(player) ?? []), { t, movable: p.stacks.reduce((n, x) => n + x.movable, 0) }]);
      }
    for (const [player, list] of [...facing].sort((a, b) => a[0] - b[0])) {
      // #420 (P1 amended): a quiet neighbour's every border, its most valuable one included.
      const quiet = src.quietOf.has(player);
      if (list.length < 2 && !quiet) continue;
      const ranked = [...list].sort((a, b) => valueOf(b.t) - valueOf(a.t) || b.movable - a.movable || a.t - b.t);
      if (!quiet) oneBorderMemo.primary.set(player, ranked[0]!.t);
      for (const { t } of quiet ? ranked : ranked.slice(1)) {
        if (pc.myCommanders.has(t) || untrustedAt(player, t) > 0) continue;
        const m = oneBorderMemo.capAt.get(t) ?? new Map<number, number>();
        // #603: the deploy floats once — a border other than the most valuable one holds against the stacks beside
        // it alone, in a free-for-all plus its share of the deploy (#773; a quiet neighbour, #420's P1 amendment,
        // keeps its largest top-up seen on every border).
        const legacy = pc.opts.experiments?.includes('legacy-topup') === true;
        const top = src.topUpOf.get(player)!;
        // A quiet border (owner, 2026-11-28): its most valuable border still holds against a share of the deploy.
        const q = src.quietOf.get(player);
        const floor = q && 'deployTurns' in q && t === ranked[0]!.t ? quietFloor(pc.deployOf(player)) : 0;
        m.set(player, quiet || legacy ? Math.max(top, floor) : shareOf(player));
        oneBorderMemo.capAt.set(t, m);
      }
    }
    return oneBorderMemo;
  };
  /**
   * #199: the force of a Multi-Attack chain onto my `t`: its player's, its armies all of it (the
   * deploy that reaches its stack is already inside them), no growth or separate deploy.
   */
  const chainForce = (t: number, chain: ChainThreat): Force => ({
    player: chain.player,
    movable: chain.armies,
    growth: 0,
    deploy: 0,
    threat: bombSized(t, chain.armies),
    chain,
  });
  const forceAt = (
    t: number,
    gone: (n: number) => boolean,
    o: { trend: boolean; allPlayers: boolean; pileOn?: boolean; full?: boolean; solo?: boolean; nextTurn?: boolean; behind?: boolean; deployCap?: number; seenOnly?: boolean },
  ): Force | null => {
    const byPlayer = stacksAt(t, gone, o.trend, o.nextTurn === true, o.behind === true, o.seenOnly === true);
    // B2 (T2, plan/relations.ts): on a truce hold the partner attacks with its stacks alone — no
    // deploy, no trend, its Multi-Attack chains from the armies standing; `full` asks for the hold
    // the truce relaxed.
    const truced = o.full ? undefined : ps.truce?.relaxed.get(t);
    let chain = chainAt(t, gone);
    if (chain && truced === chain.player) chain = chainAt(t, gone, true);
    if (!byPlayer.size) return chain ? chainForce(t, chain) : null;
    const each = [...byPlayer]
      .sort((a, b) => a[0] - b[0])
      .map(([player, p]) => {
        // #275 (b): a held bonus's border is sized for an untrusted estimate's figure, never below the estimate
        // (#293: under Local Deployment, what of that figure can reach these stacks).
        const full =
          truced === player
            ? 0
            : deployReaching(player, [...p.stacks.map((x) => x.id), ...(p.behind ?? [])], Math.max(pc.deployOf(player), untrustedAt(player, t)));
        // #420/#603: off its most valuable border, the stack alone (a quiet neighbour: plus its largest top-up seen).
        // `seenOnly` (rule 1b's keep test): the whole deploy, never #420/#603's one-border cap.
        const cap = o.seenOnly ? undefined : oneBorder().capAt.get(t)?.get(player);
        const capped = cap !== undefined ? Math.min(full, cap) : full;
        const deploy = o.deployCap !== undefined ? Math.min(capped, o.deployCap) : capped;
        const growth = truced === player ? 0 : p.growth;
        const movable = p.stacks.reduce((n, x) => n + x.movable, 0);
        const add = Math.max(deploy, growth);
        return { player, stacks: p.stacks, growth, deploy, movable, add, single: movable + add };
      });
    const best = [...each].sort((a, b) => b.single - a.single || a.player - b.player)[0]!;
    // Separate attacks: try each stack as the last attack, its owner's deploy on it; every other
    // opponent in the group lands its deploy on its own largest stack.
    let split: Force['split'];
    let splitTakes = -1;
    // Opponents on one team coordinate; players of an FFA each attack alone (two of them landing
    // on one border in the same turn is a warning, {@link pileOnAt}, not a hold).
    const groups: (typeof each)[] = [];
    for (const e of each) {
      // `seenOnly` (rule 1b's keep test): an enemy team attacks together, as with `allPlayers`.
      const team = o.allPlayers || o.seenOnly ? teamOf.get(e.player) : undefined;
      const mates = team === undefined ? undefined : groups.find((gr) => teamOf.get(gr[0]!.player) === team);
      if (mates) mates.push(e);
      else groups.push([e]);
    }
    // #201: the FFA leader holds against every adjacent opponent together — unless `solo` (#235:
    // a border whose joint hold does not pay is sized for each opponent alone, as in any FFA).
    if (o.pileOn || (o.allPlayers && ffaLeader && !o.solo)) groups.splice(0, groups.length, each);
    for (const group of groups) {
      const count = group.reduce((n, e) => n + e.stacks.length, 0);
      if (count < 2) continue;
      for (const last of group)
        for (const L of last.stacks) {
          const attacks: number[] = [];
          for (const e of group) {
            const big = [...e.stacks].sort((a, b) => b.movable - a.movable || a.id - b.id)[0]!;
            const on = e === last ? L : big;
            for (const x of e.stacks) if (x !== L) attacks.push(x.movable + (x === on ? e.add : 0));
          }
          const lastArmies = L.movable + last.add;
          const softeners = attacks.filter((a) => a > 0);
          const takes = softeners.reduce((n, a) => n + killsOf(a), 0) + takesAlone(lastArmies);
          if (takes > splitTakes) {
            splitTakes = takes;
            split = { attacks: [...softeners, lastArmies], takes, players: group.map((e) => e.player) };
          }
        }
    }
    let threat = best.single;
    if (split && split.takes > takesAlone(best.single)) threat = Math.max(threat, toTake(split.takes) ?? threat);
    else split = undefined;
    // #199: a Multi-Attack chain that lands more than the stacks next to it is the threat, and
    // the force is its player's: the chain (its deploy included) is all of it.
    if (chain && chain.armies > threat) return chainForce(t, chain);
    return {
      player: best.player,
      movable: best.movable,
      growth: best.growth,
      deploy: best.deploy,
      // #163: sized as if a Bomb halved my stack first ({@link bombSized}).
      threat: bombSized(t, threat),
      ...(split ? { split } : {}),
    };
  };
  /**
   * The strongest visible enemy force that could hit `t` next turn ({@link forceAt}, every
   * opponent next to it, trend included). `null` with no enemy next to it.
   */
  const threatAt = (t: number, gone: (n: number) => boolean): { player: number; threat: number } | null => {
    // #235: a leader's border whose joint hold does not pay is judged against each opponent alone.
    const f = forceAt(t, gone, { trend: true, allPlayers: true, solo: ps.soloHeld.has(t) });
    return f ? { player: f.player, threat: f.threat } : null;
  };
  /**
   * {@link threatAt} for next turn (G2): the same force, with the players a Diplomacy card shields me
   * from only this turn counted again ({@link foeNext}). The same as threatAt when there is none.
   */
  const nextTurnAt = (t: number, gone: (n: number) => boolean, deployCap?: number): { player: number; threat: number } | null => {
    if (!returning.size && !behindNext && deployCap === undefined) return threatAt(t, gone);
    const f = forceAt(t, gone, {
      trend: true,
      allPlayers: true,
      solo: ps.soloHeld.has(t),
      nextTurn: true,
      behind: behindNext,
      ...(deployCap !== undefined ? { deployCap } : {}),
    });
    return f ? { player: f.player, threat: f.threat } : null;
  };
  /**
   * The expected (not worst-case) attack on my `t` next turn (issue #59): per player, its
   * movable armies (and units, #128) next to `t` plus its deploy estimate — no trend projection,
   * one opponent at a time, its stacks attacking separately when that takes more. 0 with none.
   */
  const expectedAt = (t: number): number =>
    forceAt(t, (n) => captured.has(n), { trend: false, allPlayers: false })?.threat ?? 0;
  /**
   * The expected attack on my `t` from what is in view: {@link expectedAt} without the worst-case
   * stacks — no #164 lost stack or hidden pool (a stack whose armies the fog hides moves nothing, its
   * owner's deploy still counts, whole on every border — #420/#603's one-border cap does not apply); a
   * Multi-Attack chain from stacks in view still counts; an enemy team's stacks and deploys attack together
   * (a free-for-all's players one at a time). Rule 1b keeps a conceded border's stack
   * when this cannot take it. A stack this plan attacks still counts: its owner may deploy there and
   * strike before my attack lands.
   */
  const expectedSeenAt = (t: number): number =>
    forceAt(t, () => false, { trend: false, allPlayers: false, seenOnly: true })?.threat ?? 0;
  /** Members of a bonus I would hold that a visible enemy could take next turn, given the armies staying on each. */
  const exposure = (members: readonly number[], gone: (n: number) => boolean, stays: (m: number) => number): Exposure[] => {
    const out: Exposure[] = [];
    for (const m of members) {
      const th = nextTurnAt(m, gone);
      if (!th) continue;
      // My commander defends with the armies on my territory (a capture's units were the enemy's).
      const have = stays(m) + (mineSet.has(m) ? unitsAt(m) : 0);
      const take = toTake(have);
      if (take === null || take > th.threat) continue;
      out.push({ id: m, player: th.player, take, need: holdArmies(th.threat) - have, threat: th.threat });
    }
    return out;
  };
  return {
    oneBorder,
    chainAt,
    stacksAt,
    forceAt,
    threatAt,
    nextTurnAt,
    expectedAt,
    expectedSeenAt,
    exposure,
  };
}

/** Rule 1's borders: the strongest force next to each territory of mine, stated in the rationale. */
export function borderThreats(pc: PlanCtx, ps: PlanState, input: PlanInput, src: ThreatSources, forces: ThreatForces) {
  const {
    g, board, game: ctx, foe, custom, estimates, incomePrior, incomePriorSkipped, enemyDeploy, territories: state, label, mine, mineSet,
    armiesOf, unitsAt, uncounted, uncountedKind, bombOn, toTake, turnNow, holdPasses, myCommanders, s, baseIncome, rates,
  } = pc;
  const { warnings, rationale } = ps;
  const { growthOf, holdArmies, hiddenFoe, lostAt, teamOf, deployReaching, bombSized, killsOf, takesAlone } = src;
  /** #226: the game pays per territory (BonusArmyPer). */
  const perTerritory = (s.bonusArmyPer ?? 0) > 0;
  /** #226: what the bonuses it could still hold add to what it could earn (its territories' pay aside). */
  const possibleOf = (e: EnemyDeployEstimate) => e.couldEarn - territoryIncome(e.couldHold, baseIncome, s.bonusArmyPer ?? 0);
  const { forceAt } = forces;
  // ---- 1. defence ----
  const borders = new Map<number, Border>();
  /** Every visible enemy player with a stack next to one of my territories. */
  const facing = new Set<number>();
  /**
   * The strongest visible enemy threat to my `t` (territories in `gone` excluded), or `null` with none
   * next to it. Pure: callers judge hypothetical boards with it, so what a border is actually sized
   * for (its `worst` included, #201) is read from `borders`, never from a side table.
   */
  /**
   * #274: the worst case on my commander's territory `t`: per opponent (a team together; as the
   * FFA leader every opponent together), its whole deploy — at least my own income, as
   * warapp_submit_turn sizes its replies, unless the caller gave `enemyDeploy` — plus the movable
   * armies of every visible stack of its within two moves of `t` (`gone` excluded). `undefined`
   * with none in reach.
   */
  const commanderWorstAt = (t: number, gone: (n: number) => boolean): (Border['commanderWorst'] & { threat: number }) | undefined => {
    const within = new Set<number>();
    for (const n of neighborsOf(g, t)) {
      within.add(n);
      for (const m of neighborsOf(g, n)) if (m !== t) within.add(m);
    }
    const groups = new Map<string, { players: Map<number, number[]>; stacks: number }>();
    for (const n of [...within].sort(byNum)) {
      const st = state.get(n);
      if (gone(n) || st?.owner.kind !== 'player' || !foe(st.owner.playerId) || st.armies === null) continue;
      const p = st.owner.playerId;
      const team = teamOf.get(p);
      const key = pc.ffaLeader ? 'all' : team !== undefined ? `team ${team}` : `player ${p}`;
      const gr = groups.get(key) ?? { players: new Map<number, number[]>(), stacks: 0 };
      gr.players.set(p, [...(gr.players.get(p) ?? []), n]);
      gr.stacks += Math.max(0, st.armies - pc.guard) + unitsAt(n);
      groups.set(key, gr);
    }
    // A what-if `enemyDeploy` is the caller's plausible income: taken as it stands.
    const mineIncome = custom ? 0 : Math.max(0, pc.income - pc.cardArmies);
    let worst: (Border['commanderWorst'] & { threat: number }) | undefined;
    for (const gr of groups.values()) {
      const deploy = Math.max(mineIncome, [...gr.players].reduce((n, [p, on]) => n + deployReaching(p, on), 0));
      const threat = deploy + gr.stacks;
      if (!worst || threat > worst.threat) worst = { deploy, stacks: gr.stacks, players: [...gr.players.keys()].sort(byNum), threat };
    }
    return worst;
  };
  /**
   * Part 5 (mega game, `PlanOptions.foggedAttackers`): my commander's territory `t` against the fog's
   * attackers ({@link foggedAttacks}): the `count` strongest fogged territories within two moves of it, each
   * hiding a player with `stack` armies and my whole income (a what-if `enemyDeploy` as given), striking in
   * turn (#201's separate-attack arithmetic). `undefined` when off or with no fogged territory in reach.
   */
  const fogWorstAt = (t: number, gone: (n: number) => boolean): { threat: number; fog: NonNullable<Border['fogWorst']> } | undefined => {
    const fa = pc.opts.foggedAttackers;
    if (!fa || fa.count <= 0) return undefined;
    const view = {
      mine: (x: number) => mineSet.has(x),
      fogged: (x: number) => {
        const st = state.get(x);
        if (!st || st.owner.kind === 'unknown') return true;
        if (st.armies !== null) return false;
        return st.owner.kind !== 'player' || foe(st.owner.playerId);
      },
      armies: (x: number) => {
        const st = state.get(x);
        return st && st.owner.kind !== 'unknown' ? st.armies : null;
      },
    };
    const deploy = custom ? (enemyDeploy ?? 0) : Math.max(0, pc.income - pc.cardArmies);
    /** #529: a start's armies only on a likely holder; elsewhere the fogged territory's usual estimate. */
    const stackAt = likelyStackAt({
      stack: fa.stack,
      me: pc.me,
      starts: new Set(fa.starts ?? []),
      shownPlayer: (x) => {
        const o = state.get(x)?.owner;
        return o?.kind === 'player' ? o.playerId : undefined;
      },
      lastSeen: pc.opts.lastSeen,
      vacated: pc.vacated,
      vacatedArmies: VACATED_FOG_ARMIES,
      rememberedNeutrals: pc.opts.rememberedNeutrals,
      neutralArmies: s.neutralArmies,
    });
    const all = foggedAttacks(g, view, t, { stack: stackAt, deploy, defensiveKillRate: rates.defensiveKillRate }, gone);
    if (!all.length) return undefined;
    const used = all.slice(0, fa.count);
    const joint = used.length > 1 ? (toTake(foggedTakes(used.map((a) => a.armies), used.length, killsOf, takesAlone)) ?? used[0]!.armies) : used[0]!.armies;
    const threat = bombSized(t, Math.max(used[0]!.armies, joint));
    return { threat, fog: { attackers: used.length, territories: used.map((a) => a.territory), stacks: used.map((a) => stackAt(a.territory)), stack: fa.stack, deploy } };
  };
  const borderAt = (t: number, gone: (n: number) => boolean): Border | null => {
    const b = visibleBorderAt(t, gone);
    if (!myCommanders.has(t)) return b;
    const fw = fogWorstAt(t, gone);
    if (!fw || (b && b.threat >= fw.threat)) return b;
    if (b) return { ...b, threat: fw.threat, fogWorst: fw.fog };
    return { id: t, player: FOG_PLAYER, movable: 0, growth: 0, deploy: fw.fog.deploy, threat: fw.threat, fogWorst: fw.fog };
  };
  const visibleBorderAt = (t: number, gone: (n: number) => boolean): Border | null => {
    // #235: a leader's border whose joint hold does not pay is sized for each opponent alone.
    const solo = ps.soloHeld.has(t);
    const f = forceAt(t, gone, { trend: true, allPlayers: true, solo });
    // #274 review: under Multi-Attack a stack two moves away can chain through my land onto my
    // commander's territory (the chains of forceAt never go through it): its worst case sizes it too,
    // where the commander stays. Not on the step it walks to: a chain onto it runs through the territory
    // it walks from, whose transit hold (plan/commander.ts) is what stops it.
    if (!f) {
      if (!myCommanders.has(t) || s.multiAttack !== true || pc.commanderAt?.retreat?.to === t) return null;
      const w = commanderWorstAt(t, gone);
      if (!w) return null;
      const threat = bombSized(t, w.threat);
      return { id: t, player: w.players[0]!, movable: w.stacks, growth: 0, deploy: w.deploy, threat, commanderWorst: { deploy: w.deploy, stacks: w.stacks, players: w.players } };
    }
    // #274: my commander's territory is held against the worst case, never less than the visible threat.
    if (myCommanders.has(t)) {
      const w = commanderWorstAt(t, gone);
      const threat = w ? bombSized(t, w.threat) : 0;
      if (w && threat > f.threat) return { id: t, ...f, threat, commanderWorst: { deploy: w.deploy, stacks: w.stacks, players: w.players } };
      return { id: t, ...f };
    }
    // #235: the leader's joint threat, with the strongest single opponent's beside it.
    const alone = (): number | undefined => {
      if (solo || !pc.ffaLeader || !f.split || f.split.players.length < 2) return undefined;
      const a = forceAt(t, gone, { trend: true, allPlayers: true, solo: true });
      return a && a.threat < f.threat ? a.threat : undefined;
    };
    // #201, behind: sized for the expected attack (#59's {@link expectedAt}: every adjacent player's
    // movable armies next to it plus its whole deploy estimate, the largest of them), not the worst
    // case — the trend projection above the deploy. The deploy is counted in full on each border, so
    // no border is left short of what one deploy landing there takes: the gamble is only the growth
    // trend above the deploy, and with none it is a no-op. (Sizing for the movable stacks alone broke
    // #118, and one stack beside two such borders splits its deploy to take both.) Separate attacks, Multi-Attack
    // chains and Bomb sizing are no gamble here (they keep the worst case), nor my commander's
    // territory (rule 1k holds it against the whole deploy), nor an `enemyDeploy` override.
    if (holdPasses === 'expected' && !myCommanders.has(t) && !f.split && !f.chain && !bombOn && !custom) {
      const e = forceAt(t, gone, { trend: false, allPlayers: true, solo });
      if (e && !e.split && !e.chain && e.threat < f.threat) return { id: t, ...f, threat: e.threat, worst: f.threat };
    }
    const a = alone();
    return { id: t, ...f, ...(a !== undefined ? { alone: a } : {}) };
  };
  for (const t of mine) {
    for (const n of neighborsOf(g, t)) {
      const st = state.get(n);
      if (st?.owner.kind === 'player' && foe(st.owner.playerId) && (st.armies !== null || hiddenFoe(n) !== undefined)) facing.add(st.owner.playerId);
    }
    for (const l of lostAt.get(t) ?? []) if (estimates.has(l.player)) facing.add(l.player);
    const b = borderAt(t, () => false);
    if (b) borders.set(t, b);
    if (b?.fogWorst) {
      const w = b.fogWorst;
      rationale.push(
        `My commander's territory ${label(t)} is held against the fog too (mega game, part 5), ~${b.threat}: ${w.attackers} unknown opponent${w.attackers === 1 ? '' : 's'} the fog may hide on ${w.territories.map((x, i) => `${label(x)} (${w.stacks[i]})`).join(', ')} (within two moves of it; in brackets the armies each may hold — a start's ${w.stack} only where a start could be or a player was last seen, #529) striking ${w.attackers === 1 ? 'it' : 'it together'}, each plus a whole deploy of ~${w.deploy}.`,
      );
    }
    if (b?.commanderWorst) {
      const w = b.commanderWorst;
      rationale.push(
        `My commander's territory ${label(t)} is held against the worst case (#274), ~${b.threat}: ${w.players.length > 1 ? `players ${w.players.join(' and ')}` : `player ${w.players[0]}`}'s whole deploy, ~${w.deploy} (never below my own income), plus the ${w.stacks} movable armies ${w.players.length > 1 ? 'they have' : 'it has'} within two moves of it.`,
      );
    }
  }
  // #420: say where one opponent's full deploy is sized, and which borders take its top-up instead.
  {
    const { capAt, primary } = forces.oneBorder();
    for (const [player, q] of [...src.quietOf].sort((a, b) => a[0] - b[0])) {
      const sized = [...capAt].filter(([t, m]) => borders.has(t) && m.has(player)).map(([t]) => t).sort(byNum);
      if (!sized.length) continue;
      const these = `${sized.map(label).join(', ')} ${sized.length === 1 ? 'is' : 'are'} sized at its stack beside ${sized.length === 1 ? 'it' : 'them'} plus its largest top-up seen, +${src.topUpOf.get(player)}, not its ~${pc.deployOf(player)} deploy`;
      const most = sized
        .map((t) => ({ t, at: capAt.get(t)!.get(player)! }))
        .filter((x) => x.at > src.topUpOf.get(player)!)
        .map((x) => `${label(x.t)}, its most valuable, against half of it, ${x.at}`);
      rationale.push(
        'deployTurns' in q
          ? `Player ${player} has put at most ${q.most} ${q.most === 1 ? 'army' : 'armies'} beside my land in each of its last ${q.deployTurns} turns (a quiet border, owner request 2026-11-28): ${these}${most.length ? ` (${most.join('; ')})` : ''}, so what stands above that is free for captures, until it builds up beside me.`
          : `Player ${player} ${q.attacks ? `has attacked me on ${q.attacks} of ${q.contactTurns} contact turns, and not since it was read quiet` : `has not attacked me in ${q.contactTurns} contact turns`} (#420, P1 amended: a quiet neighbour): ${these}, until its first attack on me.`,
      );
    }
    for (const [player, top] of [...primary].sort((a, b) => a[0] - b[0])) {
      // The deploy its most valuable border is sized for (under Local Deployment, what reaches it).
      const at = borders.get(top);
      const full = at && at.player === player && !at.chain && !at.commanderWorst ? at.deploy : pc.deployOf(player);
      const rest = [...capAt]
        .filter(([t, m]) => borders.has(t) && m.has(player) && m.get(player)! < full)
        .map(([t]) => t)
        .sort(byNum);
      if (!rest.length) continue;
      const one = rest.length === 1;
      const cap = capAt.get(rest[0]!)!.get(player)!;
      const legacy = pc.opts.experiments?.includes('legacy-topup') === true;
      const sizedAt = legacy && cap
        ? `stack beside ${one ? 'it' : 'them'} plus its largest top-up seen, +${cap} (the most one of its stacks beside my land grew in a turn)`
        : cap
          ? `stacks beside ${one ? 'it' : 'them'} plus its ~${cap} share of its ~${pc.deployOf(player)} deploy (if it spreads it over its ${src.frontsOf(player)} territories beside mine, #773)`
          : `stacks beside ${one ? 'it' : 'them'} alone: one deploy cannot land on two borders (#603)`;
      rationale.push(
        `Player ${player} deploys its ~${full} in one place (#420): its full deploy is sized only on its most valuable border, ${label(top)}; ${rest.map(label).join(', ')} ${one ? 'is' : 'are'} sized at its ${sizedAt}.`,
      );
    }
  }
  // #199: say where a Multi-Attack chain sets a border's threat.
  for (const b of [...borders.values()].filter((x) => x.chain).sort((x, y) => y.chain!.armies - x.chain!.armies || x.id - y.id).slice(0, MAX_NAMED_REVEALS)) {
    const c = b.chain!;
    const via = c.path.slice(1, -1).map(label).join(' then ');
    warnings.push(
      `Multi-Attack chain: player ${c.player}'s stack on ${label(c.path[0]!)} can take ${via} and attack ${label(b.id)} with ~${c.armies} armies (its deploy included, luck-free): that is the threat counted there.`,
    );
  }
  // #128: an enemy unit the board gives no strength for is in no threat: say so.
  for (const e of [...state.keys()].sort(byNum)) {
    const st = state.get(e)!;
    if (st.owner.kind !== 'player' || !foe(st.owner.playerId) || !uncounted(e)) continue;
    const next = neighborsOf(g, e).filter((n) => mineSet.has(n));
    if (next.length)
      warnings.push(
        `${label(e)} (player ${st.owner.playerId}) holds ${uncountedKind(e)}, whose strength the board does not carry: the threat to ${next.map(label).join(', ')} counts its armies only.`,
      );
  }
  /**
   * Borders that hold at the start of the turn on the armies they have (#121): their surplus is
   * what they hold beyond that, and a capture from one keeps what holds it.
   */
  const safeAtStart = new Set(
    [...borders.values()]
      .filter((b) => (toTake(armiesOf(b.id) + unitsAt(b.id)) ?? Infinity) > b.threat)
      .map((b) => b.id),
  );
  for (const [e, gr] of growthOf) {
    // Name the most exposed of my territories next to it (fewest armies, then id).
    const t = neighborsOf(g, e)
      .filter((n) => mineSet.has(n))
      .sort((a, b) => armiesOf(a) - armiesOf(b) || a - b)[0]!;
    const b = borders.get(t)!;
    const next = b.movable + Math.max(b.deploy, b.growth);
    const after = b.movable + b.growth + Math.max(b.deploy, b.growth);
    warnings.push(
      `${label(e)} is building: +${gr.growth}/turn (${gr.from} → ${gr.to}); at this rate ${label(t)} needs ${holdArmies(next)} to hold next turn and ${holdArmies(after)} the turn after`,
    );
  }
  for (const b of borders.values())
    if (b.growth > b.deploy)
      rationale.push(
        `Threat on ${label(b.id)} uses the trend: player ${b.player}'s stack next to it grows +${b.growth}/turn, more than the ~${b.deploy} deploy estimate, so ~${b.threat}.`,
      );
  if (borders.size) {
    if (custom)
      warnings.push(
        `Enemy deploy estimate: threat checks assume ~${enemyDeploy} (your estimate); enemy income is unknown, so they could deploy more.`,
      );
    else {
      const opening = openingArmies(g, board, { turn: turnNow, previous: input.previousBoard });
      // #199: a player whose only threat is a chain has its deploy inside that chain: explain it too.
      const estimated = new Set(facing);
      for (const b of borders.values()) if (b.chain && estimates.has(b.chain.player)) estimated.add(b.chain.player);
      // #235: a free-for-all with no teams whose opponents border the fog, and no prior: say why.
      // A player out (eliminated, booted, surrendered) is no opponent the prior skips, whatever it still holds.
      const out = new Set((ctx.players ?? []).filter((p) => (p.state ?? 'Playing') !== 'Playing').map((p) => p.id));
      const fogged = [...estimates.values()].filter((e) => foe(e.playerId) && e.fogBeside && !out.has(e.playerId)).map((e) => e.playerId).sort(byNum);
      if (incomePriorSkipped && fogged.length)
        warnings.push(
          `No fog prior for the opponents beside the fog (${fogged.length === 1 ? 'player' : 'players'} ${fogged.join(', ')}) in this free-for-all: ${incomePriorSkipped}; their estimates rest on what the board shows, each a lower bound under fog.`,
        );
      // #368: a known income given for a player with no estimate (none of its territories in view).
      for (const k of input.knownIncome ?? [])
        if (!estimates.has(k.player) && foe(k.player))
          warnings.push(`known_income for player ${k.player} is not used: none of its territories is in view, so the plan has no border it threatens.`);
      for (const p of [...estimated].sort(byNum)) {
        const e = estimates.get(p)!;
        const visible = `base ${e.base} + visible bonuses +${e.bonusIncome} = ${e.base + e.bonusIncome}`;
        if (e.observation) {
          const o = e.observation;
          const turns = input.turn !== undefined ? `turn ${input.turn - 1} → turn ${input.turn}` : 'previous board → this board';
          const shown = o.reveals.slice(0, MAX_NAMED_REVEALS).map(label).join(', ');
          const more = o.reveals.length > MAX_NAMED_REVEALS ? ` and ${o.reveals.length - MAX_NAMED_REVEALS} more` : '';
          // #226: my failed attack's kills, counted back into what stood there.
          if (o.attacked.length)
            rationale.push(
              `Player ${p}: my failed attack${o.attacked.length === 1 ? '' : 's'} on ${o.attacked.map(label).join(', ')} killed ~${o.attackKills} of its defenders (at the ${rates.offensiveKillRate}% kill rate, from the orders I sent last turn), which stood there too: they count back into its observed deploy (after + kills − before, a lower bound${o.grewFromFog.some((x) => o.attacked.includes(x)) ? '; beside the fog, read as deploy only up to the turn\'s bound' : ''}).`,
            );
          // #226: in a per-territory game a large reveal says it holds more than is in view; still not income.
          const revealed = o.reveals.reduce((n, id) => n + armiesOf(id), 0);
          if (perTerritory && revealed > e.estimate - (e.card?.armies ?? 0))
            warnings.push(
              `Player ${p}: ${revealed} armies came into view on ${o.reveals.length} ${o.reveals.length === 1 ? 'territory' : 'territories'} (fog reveals, not income); with income per territory, stacks that size say it holds more territories than the ${e.held} in view, so its ~${e.estimate - (e.card?.armies ?? 0)} estimate may be far too low.`,
            );
          rationale.push(
            `Observed deploy for player ${p}, ${turns}: +${e.observedRaw}/turn over ${o.counted.length} territories visible on both boards (${o.captured.length} captured${o.captured.length ? `, ${o.fromFog.length} from the fog` : ''}); ${o.reveals.length} skipped as fog reveals${o.reveals.length ? ` (${shown}${more}): not shown with an owner and armies last turn (fogged, armies hidden, or not yet picked), so what they hold is not income` : ''}.`,
          );
          // #294: each grown stack's growth split three ways, so the arithmetic can be checked on the board.
          if (o.stacks.length) {
            const grown = [...o.stacks].sort((a, b) => b.growth - a.growth || a.territoryId - b.territoryId);
            const parts = grown.slice(0, MAX_NAMED_REVEALS).map((x) => {
              const why = [
                ...x.moved.map((m) => `${m.armies} could be a move from ${label(m.from)} in view`),
                ...(x.fog ? [`${x.fog} could have come out of the fog`] : []),
                ...(x.deploy ? [`${x.deploy} can only be deploy`] : []),
              ];
              return `${label(x.territoryId)} +${x.growth} (${why.join(', ')})`;
            });
            const rest = grown.length > MAX_NAMED_REVEALS ? ` and ${grown.length - MAX_NAMED_REVEALS} more` : '';
            rationale.push(`Player ${p}'s growth by stack, ${turns}: ${parts.join('; ')}${rest}.`);
          }
          // A stack that arrived from the fog by a capture is a threat, never income (#86).
          for (const id of o.fromFog) {
            const where = neighborsOf(g, id).some((n) => mineSet.has(n)) ? 'stack next to you' : 'stack';
            rationale.push(
              `Player ${p}'s ${where}: ${armiesOf(id)} on ${label(id)} (threat), arrived from the fog by a capture: a move, not income.`,
            );
          }
          // #123: the ambiguous readings, each named with the other way it could read. #293: under Local
          // Deployment growth outside every bonus it could hold is cut at its free income instead.
          const fogReason = (x: typeof o) => {
            const twice = `beyond twice the ~${x.expected} it was expected to deploy`;
            const cut = x.localCut;
            if (!cut) return twice;
            const local = `in no bonus it could hold: under Local Deployment only its free income +${cut.free} could be deployed there`;
            const all = x.grewFromFog.every((id) => cut.territories.includes(id));
            return all ? local : `${cut.territories.map(label).join(', ')} ${local}; elsewhere ${twice}`;
          };
          if (o.grewFromFog.length) {
            rationale.push(
              `Player ${p}: ${o.fogGrowth} of its growth on ${o.grewFromFog.map(label).join(', ')} (${fogReason(o)}) is next to the fog: read as a move out of the fog, not income — though it may be income the fog hides (observed +${o.low}–${o.high} either way).`,
            );
          }
          if (o.reinforced.length)
            rationale.push(
              `Player ${p} took ${o.reinforced.map(label).join(', ')} with more than its visible stack next to ${o.reinforced.length === 1 ? 'it' : 'them'} sent: read as armies deployed on that stack before it attacked (deploy-then-capture), though a stack out of the fog may have joined (observed +${o.low}–${o.high} either way).`,
            );
          // #271: what the turn's evidence added or took away.
          if (o.repelledFloor > 0)
            rationale.push(
              `Player ${p} attacked ${o.repelled.map(label).join(', ')} and failed: what I lost there needed more attackers than its stacks beside ${o.repelled.length === 1 ? 'it' : 'them'} could send at the start of the turn (from the orders I sent last turn), so it deployed at least +${o.repelledFloor}, fog or not.`,
            );
          if (o.unseenAttackers.length)
            rationale.push(
              `Player ${p} took ${o.unseenAttackers.map(label).join(', ')} from a neutral in view with ${o.unseenAttackerArmies} attackers more than its stacks in view sent: read as deploy up to twice the ~${o.expected ?? 0} it was expected to deploy, the rest a stack out of the fog (observed +${o.low}–${o.high} either way); repeated, warapp_track_opponents reads it as income.`,
            );
          if (o.arrivals > 0)
            rationale.push(
              `Player ${p}: ${o.arrivals} of the armies on its capture${o.captured.length === 1 ? '' : 's'} could have come from its stacks in view last turn beside ${o.captured.length === 1 ? 'it' : 'them'}, hidden now: arrivals, not deploy.`,
            );
          if (o.emptied.length)
            rationale.push(
              `Player ${p} took ${o.emptied.map(label).join(', ')} from you: priced at what the guard you may have left there kills, not your stack last turn (you may have attacked out of it); had it all stood there, it deployed +${o.high}.`,
            );
          if (o.fromFog.length) {
            const n = o.fromFog.length;
            rationale.push(
              `Player ${p}'s estimated income: ~${e.estimate - (e.card?.armies ?? 0)}/turn (${n} ${n === 1 ? 'stack' : 'stacks'} that arrived from the fog not counted in it).`,
            );
          }
          if (e.observedRaw! > e.observedCap!)
            warnings.push(
              `player ${p} was observed to deploy +${e.observedRaw}/turn, more than it could earn on this board (${
                perTerritory && e.observedCap! - possibleOf(e) > e.base
                  ? `${e.observedCap! - possibleOf(e)} for the ${e.couldHold} territories it could hold: its ${e.held} visible and ${e.couldHold - e.held} whose owner is hidden`
                  : `base ${e.base} for its ${e.held} visible territories`
              } + bonuses it could still hold +${possibleOf(e)} = ${e.observedCap}): capped at ${e.observedCap}. Armies moved in from the fog, a Reinforcement card, or a bonus it has lost since may explain the rest.`,
            );
        }
        if (e.tracked !== null) {
          const track = input.tracks!.find((t) => t.playerId === p)!;
          const used = track.turns.filter((x) => e.trackedTurns.includes(x.from));
          rationale.push(
            `Tracked income for player ${p}: ~${e.trackCalibration ? e.trackCalibration.raw : e.tracked}/turn (${incomeBasis(track)}): ${used.map((x) => `turn ${x.from} +${x.observed}`).join(', ')}, each observed deploy a lower bound under fog${e.coverage ? `, read from ${coverageText(e.coverage)}` : ''}; at least its visible base + bonuses ${track.visibleIncome}; used in place of the single-turn observed figure (warapp_track_opponents has the details).`,
          );
        }
        // #568: the tracked figure raised by past games' calibration in its coverage band.
        if (e.trackCalibration) {
          const c = e.trackCalibration;
          warnings.push(
            `Player ${p}'s tracked income ~${c.raw} is raised to ~${c.figure} (#568, draft): past games' tracker read ${c.geoMean.toFixed(2)}× the true income at this frontier coverage (${c.band}, ${c.n} samples), divided by ${c.damping === 0.5 ? 'its square root' : `it to the ${c.damping} power`} (${c.factor.toFixed(2)}).`,
          );
        }
        // #775: the lift held back on a well-seen opponent I out-earn.
        if (e.trackCalibrationHeld) {
          const h = e.trackCalibrationHeld;
          warnings.push(
            `Player ${p}'s tracked income ~${h.raw} is not raised to ~${h.figure} (#775): I earn ${h.myIncome}, at least ${FFA_LEAD_INCOME_RATIO}× it, and ${Math.round(h.share * 100)}% of its frontier is read, where past free-for-alls' tracker read such an opponent about right.`,
          );
        }
        // #731: the fog prior halved on a well-seen opponent it reads far above the evidence.
        if (e.priorHalved) {
          const h = e.priorHalved;
          warnings.push(
            `Player ${p}'s fog prior ~${h.prior} is halved to ~${h.figure} (#731): it is at least ${FFA_PRIOR_LEAD_RATIO}× what the evidence gives (~${h.evidence}), and ${Math.round(h.share * 100)}% of its frontier is read, where past free-for-alls read the opponents who were not the top earner far above their truth.`,
          );
        }
        // #731: the fog prior capped near the evidence in a 7+ seat free-for-all.
        if (e.priorCapped) {
          const c = e.priorCapped;
          warnings.push(
            `Player ${p}'s fog prior ~${c.prior} is capped to ~${c.figure} in a ${FFA_BIG_SEATS}+ seat FFA (#731): it is at least ${FFA_BIG_PRIOR_RATIO}× what the evidence gives (~${c.evidence}), where past free-for-alls of ${FFA_BIG_SEATS} or more seats read the opponents who were not the top earner far above their truth.`,
          );
        }
        // #427: a card play the tracker read as income, taken out of its figure.
        if (e.cardInTrack) {
          const c = e.cardInTrack;
          warnings.push(
            `Player ${p}'s tracked income of ${c.was} counts the Reinforcement card it played on turn ${c.turns.join(', ')}: ${c.income} without it (#427), so the card is counted once, on the clock, not carried as income.`,
          );
        }
        // #164: a Reinforcement card the clock says it may hold, on top of its income. #427: with card plays
        // not fogged, a play is seen in the orders, and the next card is due its capturing turns after it.
        const cardPlaysRead = input.game?.reinforcementPlays !== undefined;
        const perCard = input.game?.reinforcement?.turnsPerCard;
        const cardDue = (t: number) => (perCard === null || perCard === undefined ? 'never (no further card comes)' : `turn ${t + Math.max(1, perCard)}`);
        if (e.card)
          warnings.push(
            `Player ${p} may hold a Reinforcement card from turn ${e.card.due} (the card clock${e.cardPlayed !== null ? `; it last played one on turn ${e.cardPlayed}${e.cardSeen ? ', seen in the orders' : ''}` : ''}): +${e.card.armies} added to its deploy, ~${e.estimate} in all, until ${cardPlaysRead ? 'a play is seen in the orders' : 'a deployment above its income is seen'}; one card at most is counted, though more may be in hand after a long time due.`,
          );
        else if (e.cardPlayed !== null)
          warnings.push(
            e.cardSeen
              ? `Player ${p} played a Reinforcement card on turn ${e.cardPlayed} (seen in that turn's orders: card plays are not fogged in this game), so none is added until the next can be due: ${cardDue(e.cardPlayed)}.`
              : e.source === 'exact'
              ? `Player ${p}'s Reinforcement card is taken as played on turn ${e.cardPlayed} (a deployment above its exact income), so none is added until the next can be due; armies the board misread, or that moved into view out of a territory whose armies the fog hid, can look the same, so it may still hold one and the estimate errs low.`
              : `Player ${p}'s Reinforcement card is taken as played on turn ${e.cardPlayed} (a deployment of a card's armies over its visible income), so none is added until the next can be due; income the fog hides can look the same, so it may still hold one and the estimate errs low.`,
          );
        // #164: the income behind the estimate; a card the clock adds is named on top of it.
        const income = e.estimate - (e.card?.armies ?? 0);
        // G2 (D3): Sanctions on it the decoder is sure of — every income figure cut, unless read from deploys under the card.
        if (e.sanctioned) {
          const z = e.sanctioned;
          const pct = z.percentages.map((x) => `${Math.round(x * 100)}%`).join(' then ');
          const range = z.applied && e.thinEvidence ? ` (its range ~${e.thinEvidence.lower}–${e.thinEvidence.upper})` : '';
          warnings.push(
            z.applied
              ? `Player ${p} is under Sanctions (${pct}, until turn ${z.untilTurn}, read from the board by an unverified decoder): its estimate is cut from ~${z.before} to ~${income}${range} by the client's rule.`
              : `Player ${p} is under Sanctions (${pct}, until turn ${z.untilTurn}, read from the board by an unverified decoder): its estimate ~${income} is not cut again, since it was read from deploys made under the card${z.fromTurn !== undefined ? ` (from turn ${z.fromTurn})` : ''}, which already carry the cut.`,
          );
        }
        // #332: a commerce game's rising army price, applied to a figure read off the board.
        if (e.armyPrice)
          warnings.push(
            `Player ${p} earns ~${e.armyPrice.gold} gold, which buys ~${income} armies at the army cost multiplier ${e.armyPrice.multiplier} (commerce).`,
          );
        const withCard = e.card ? `, plus +${e.card.armies} from its Reinforcement card (~${e.estimate} in all)` : '';
        // #235 1c: the track's newest turn read more with the armies beside the fog as deploys: a label,
        // never income (#123 lesson 5); the higher figure is the caller's to test.
        const cut = e.newestCut;
        if (cut && e.source !== 'exact' && cut.reading > income)
          warnings.push(
            `Player ${p}'s newest turn (turn ${cut.from} → turn ${cut.to}) reads up to +${cut.reading} if the armies that arrived beside the fog were deploys (+${cut.observed} with those beyond twice the ~${cut.expected ?? '?'} it was expected to deploy read as moves); the estimate keeps ~${income} (${
              e.source === 'tracked' ? 'tracked' : e.source === 'prior' ? 'the fog prior' : 'its visible base + bonuses'
            }) because a stack walking in is not income (#123). To test the higher figure, pass enemy_deploy ${cut.reading} to warapp_check_plan.`,
          );
        // #444: incomes other players stated scaled its fog prior down.
        if (e.stated && incomePrior?.stated) {
          const st = incomePrior.stated;
          const said = st.players.map((x) => `player ${x.id} states ${x.income}`).join(', ');
          const mid = e.stated.midpoint;
          warnings.push(
            `Player ${p}'s fog prior is scaled by the incomes stated in chat (known_income: ${said}), ${Math.round(st.scale * 100) / 100}× my ${st.mine} (the square root of their mean's ${Math.round(st.ratio * 100) / 100}× mine, #567): ~${e.stated.scaled} in place of ~${e.stated.full}, never below what is in view or tracked${
              mid !== null ? `; with no track it is sized at the midpoint ~${mid} between ~${e.stated.lower} and ~${e.stated.scaled} (#368)` : ''
            }.`,
          );
        }
        // #368: an income the user supplied replaces the estimate.
        if (e.known) {
          warnings.push(
            `Enemy deploy estimate for player ${p}: ~${income} (the known income you supplied (known_income), in place of the estimate ~${e.known.was})${withCard}; a figure supplied is taken as it is, not checked against the board.`,
          );
          continue;
        }
        // #368: thin evidence sizes it between its lower bound and its upper (owner decision of
        // 2026-11-19: the middle until we learn otherwise).
        if (e.thinEvidence) {
          const t = e.thinEvidence;
          const thin = t.coverage !== null && t.coverage < LOW_COVERAGE;
          const why = [
            ...(thin
              ? [`its tracked income was read from ${e.coverage ? coverageText(e.coverage) : `${Math.round(t.coverage! * 100)}% of its frontier`}, under ${Math.round(LOW_COVERAGE * 100)}%`]
              : []),
            ...(t.rising ? [`its tracked income rose two turns running (${t.rising.join(', ')})`] : []),
          ];
          const lowerIs =
            t.trend !== null && t.lower === t.trend && t.trend > t.tracked
              ? `the trend's next step ~${t.lower} (the tracked ~${t.tracked})`
              : t.lower === t.tracked
                ? `~${t.lower} (the tracked figure)`
                : `~${t.lower} (its visible income; the tracked ~${t.tracked})`;
          // #419: the upper bound's basis: the past winners' pace (map or format), the prior, or what it could earn.
          const upperIs =
            t.pace && t.upper === t.pace.figure
              ? t.pace.basis === 'map'
                ? `the median past winner's income after turn ${t.pace.afterTurn} on this map, ${t.pace.games} games of this format and settings (#419)`
                : `my income × ${t.pace.ratio}, the median past winner's pace against mine after turn ${t.pace.afterTurn} in this format, ${t.pace.games} games (fewer than 3 on this map) (#419)`
              : t.prior !== null && t.upper === Math.min(e.couldEarn, t.prior)
                ? 'the fog prior, not shrunk toward the track'
                : t.teamShare && t.upper === t.teamShare.cap
                  ? `an even share among the ${t.teamShare.seats} enemy seats still playing of what the board hides, in a team game`
                  : 'the most it could earn';
          const sized = thin
            ? `it is sized between the lower bound ${lowerIs} and the upper bound ~${t.upper} (${upperIs}): the midpoint ~${t.midpoint}, moved toward what the evidence gives, ~${t.toward}, as more of its frontier is read (${Math.round(t.weight * 100)}% of the way from that to the midpoint)`
            : `its lower bound is ${lowerIs.startsWith('~') ? lowerIs.slice(1) : lowerIs}, read from enough of its frontier to plan on it`;
          warnings.push(`Enemy deploy estimate for player ${p}: ~${income} (thin evidence: ${why.join(' and ')}, so ${sized})${withCard}; it could deploy more.`);
          continue;
        }
        if (e.source === 'exact') {
          warnings.push(
            `Enemy deploy estimate for player ${p}: ~${income} (exact: under ${ctx.fog} every territory's owner shows, so its income is ${visible}${e.observed !== null && e.observed > income ? `; the +${e.observed} observed above it is a card or armies the board misread, not income` : ''}); only the army cap, Sanctions and a Reinforcement card are unknown.`,
          );
          continue;
        }
        if (e.source === 'prior') {
          warnings.push(
            `Enemy deploy estimate for player ${p}: ~${income} (a prior, not an observation: ${
              (incomePrior!.opening?.get(p) ?? -1) > incomePrior!.myIncome
                ? `its opening simulated from the starts the award of picks proved earns ${incomePrior!.opening!.get(p)} this turn`
                : `in ${
                    incomePrior!.format === 'ffa'
                      ? incomePrior!.out?.length
                        ? `a free-for-all that started even (no teams; ${incomePrior!.out.map((o) => `player ${o.id} is out (${o.state})`).join(', ')}, ${incomePrior!.out.length === 1 ? 'its' : 'their'} share of what the board hides split among the ${incomePrior!.opponents} ${incomePrior!.opponents === 1 ? 'opponent' : 'opponents'} still playing)`
                        : 'a free-for-all that started even (no teams, every player still in)'
                      : 'a 1v1 that started even'
                  }, an opponent bordering the fog is assumed to earn at least my own income ${incomePrior!.myIncome}`
            }, ${
              e.priorCap !== null
                ? `capped at an even share (1 of ${incomePrior!.opponents} opponents) of what the board hides, ${e.priorCap} (all of it would be ${e.couldEarn})`
                : `capped at the most it could earn on this board, ${e.couldEarn}`
            }${
              e.priorBlend
                ? ` — shrunk toward its ${
                    e.priorBlend.toward === e.tracked ? `tracked ~${e.tracked}` : `visible ${e.priorBlend.toward}`
                  } by the evidence: ${e.priorBlend.turns} observed ${e.priorBlend.turns === 1 ? 'turn' : 'turns'} with ${Math.round(e.priorBlend.share * 100)}% of its ${e.coverage ? 'frontier read' : 'edge in view'} keep ${Math.round(e.priorBlend.weight * 100)}% of the gap from ${e.priorBlend.prior}`
                : ''
            }; ${visible}${e.tracked !== null ? `, tracked ~${e.tracked}` : e.observed !== null ? `, observed +${e.observed}/turn` : ''})${withCard}; observed deploys are lower bounds under fog, and it could deploy more.`,
          );
          continue;
        }
        if (e.source === 'tracked') {
          warnings.push(
            `Enemy deploy estimate for player ${p}: ~${income} (tracked over ${e.trackedTurns.length} observed turns, ${e.coverage ? `read from ${coverageText(e.coverage)}; ` : ''}more than ${visible})${withCard}; it holds income the fog hides, and could deploy more.`,
          );
          continue;
        }
        if (e.source === 'observed') {
          warnings.push(
            `Enemy deploy estimate for player ${p}: ~${income} (observed +${e.observed}/turn: the net growth of its territories visible on both boards plus what its captures from a visible owner cost it, more than ${visible})${withCard}; it holds income the fog hides, and could deploy more.`,
          );
          continue;
        }
        const seen = e.observed !== null ? ` Its deploy was observed +${e.observed}/turn since last turn, below that.` : '';
        warnings.push(
          (opening !== null
            ? `Enemy deploy estimate for player ${p}: ~${income} (opening board: every visible player territory holds ${opening}, so no one has deployed yet and every opponent gets its base income, at least ${MIN_ENEMY_DEPLOY})${withCard}; enemy income is unknown, so they could deploy more.`
            : `Enemy deploy estimate for player ${p}: ~${income} (${visible}, at least max(${MIN_ENEMY_DEPLOY}, base); its largest stack next to me (${e.largestStack}) is what can move, not a limit on what it deploys)${withCard}; enemy income beyond its visible bonuses is unknown, so they could deploy more.`) + seen,
        );
      }
    }
  }
  return {
    borders,
    facing,
    borderAt,
    visibleBorderAt,
    safeAtStart,
  };
}

/**
 * The opponents in view (rule 1e, #45): each visible opponent's territories, the fog's edge, and
 * the weak ones — fully visible, fewer territories than mine, a deploy below my income — with the
 * territories of mine just taken from one. Pure: read from the board at the start of the turn.
 */
export function visibleOpponents(pc: PlanCtx, input: PlanInput) {
  const { g, me, foe, territories: state, mine, mineSet, deployOf, income } = pc;
  // Visible enemy territories by owner, sorted.
  const ownedBy = new Map<number, number[]>();
  for (const [id, st] of [...state].sort((a, b) => a[0] - b[0])) {
    if (st.owner.kind !== 'player' || !foe(st.owner.playerId) || st.armies === null) continue;
    ownedBy.set(st.owner.playerId, [...(ownedBy.get(st.owner.playerId) ?? []), id]);
  }
  const ownerOf = (id: number) => {
    const o = state.get(id)?.owner;
    return o?.kind === 'player' ? o.playerId : undefined;
  };
  const hidden = (n: number) => {
    const st = state.get(n);
    return !st || st.owner.kind === 'unknown' || st.armies === null;
  };
  // Anything on the board hidden: an opponent may hold territories there no visible one borders.
  const fogAnywhere = [...g.territoryById.keys()].some(hidden);
  /** Its territories with a fogged neighbour: it may hold more in the fog. */
  const fogEdge = (p: number) => ownedBy.get(p)!.filter((t) => neighborsOf(g, t).some(hidden));
  const inReach = (p: number) => ownedBy.get(p)!.every((t) => neighborsOf(g, t).some((n) => mineSet.has(n)));
  /** Fully visible, fewer territories than mine, and a deploy below my income. */
  const weak = new Set(
    [...ownedBy.keys()].filter(
      (p) => !fogEdge(p).length && ownedBy.get(p)!.length < mine.length && deployOf(p) < income,
    ),
  );
  const previousOwner = new Map(
    (input.previousBoard?.territories ?? []).flatMap((t) =>
      t.owner.kind === 'player' ? [[t.territoryId, t.owner.playerId] as const] : [],
    ),
  );
  /** The weak opponent that held my `id` on the previous board, if any. */
  const recentlyTakenFrom = (id: number): number | undefined => {
    const p = previousOwner.get(id);
    return p !== undefined && p !== me && weak.has(p) ? p : undefined;
  };
  return { ownedBy, ownerOf, hidden, fogAnywhere, fogEdge, inReach, weak, previousOwner, recentlyTakenFrom };
}
