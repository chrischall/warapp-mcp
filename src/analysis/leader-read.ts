// #1089: which opponent leads a free-for-all on income, and how sure that is (pure, report only: no estimate, order,
// ranking or surrender count reads it). Under fog the highest estimate is often not the real top earner, because the
// real one may show little land or none. On 28 finished free-for-alls (417 planned turns) the highest estimate was right
// on about 9 turns in 10 read `leads`, 2 in 3 read `probably` and 4 in 10 read `unknown` (2 in 10 with 7+ seats). The
// size of the lead separates nothing (an estimate twice the second is right about half the time): who is in view does.
import type { BoardState } from '../board.js';
import { holdsSeat } from '../player-states.js';
import { bonusTerritories } from './bonuses.js';
import type { MapGraph } from './graph.js';
import type { OpponentTrack } from './opponents.js';
import { DEFAULT_BASE_INCOME } from './player.js';
import { FFA_BIG_SEATS } from './plan/deploy-estimates.js';
import { alliesOf } from './plan/estimates.js';
import { ownerShown } from './plan/observe.js';
import type { EnemyDeployEstimate, PlannerSettings } from './plan/shared.js';
import type { GameFormat, GameProfile, ProfilePlayer } from './profile.js';
import { neutralizeSeats, ordersMoves, staticSeats, type SeatEndRules } from './static-seats.js';

export type LeaderTier = 'leads' | 'probably' | 'unknown';
export type LeaderWhy = 'out-of-view' | 'prior' | 'large-game-hidden' | 'tie';

/** With this share of the map's owners hidden or more, the highest estimate is first only on a proven floor. */
export const LEADER_HIDDEN_SHARE = 0.5;
/** The opponents a view lists of those out of view, and of those in view (the rest counted). */
export const LEADER_LIST_MAX = 10;

export interface LeaderRead {
  tier: LeaderTier;
  /** The opponent with the highest income estimate (card armies aside); `null` on a tie for first or with no estimate. */
  playerId: number | null;
  /** That highest estimate; `null` with none. */
  income: number | null;
  /** What that opponent is proven to have earned lately ({@link leaderFloor}), at most `income`; `null` when nobody is named. */
  floor: number | null;
  /** The players tied for first; absent without a tie. */
  tied?: number[];
  /** The opponents still playing that have no estimate (no territory in view), ascending. */
  outOfView: number[];
  /** Each opponent with an estimate and its territories in view, fewest first. A fact, not a verdict. */
  inView: [player: number, territories: number][];
  /** The share of the map's territories whose owner the board hides. */
  hiddenShare: number;
  seats: number;
  /** What the board can pay the opponents with an estimate, a turn; `null`: not judged. */
  budget: number | null;
  /** What their estimates add up to, card armies aside. */
  sum: number;
  /** The estimates add up to more than the board can pay: at least one is too high. Says nothing of the ranking. */
  overBudget: boolean;
  /** Why the tier is `unknown`; empty otherwise. */
  why: LeaderWhy[];
}

export interface LeaderReadInput {
  graph: MapGraph;
  board: BoardState;
  me: number;
  format: GameFormat;
  /** The opponents' estimates: teammates and static seats already out, truce partners in. */
  estimates: readonly EnemyDeployEstimate[];
  /** The opponents still playing (truce partners too: one may well be the leader). */
  playing: readonly number[];
  /** Every seat the game started with, me included, as #731 counts them. */
  seats: number;
  tracks: readonly OpponentTrack[];
  settings: PlannerSettings;
}

/** An estimate's income: the armies of a Reinforcement card it may play are no income. */
const incomeOf = (e: EnemyDeployEstimate) => e.estimate - (e.card?.armies ?? 0);

/**
 * What `e`'s opponent is proven to earn, or to have earned on a turn of its track's income window: the larger of its visible
 * income and what its deploy orders in view add up to, a possible card out (#1079). Not what a capture or a repelled attack
 * proved, which may be card armies, and never the tracker's `low`, `observed` or `measured`, which a walk out of the fog can
 * lift. It may be above the estimate when a bonus has broken since.
 */
export function leaderFloor(e: Pick<EnemyDeployEstimate, 'base' | 'bonusIncome'>, track: Partial<Pick<OpponentTrack, 'turns' | 'incomeTurns'>> | undefined): number {
  const window = new Set(track?.incomeTurns ?? []);
  return Math.max(
    e.base + e.bonusIncome,
    ...(track?.turns ?? []).filter((t) => window.has(t.from)).map((t) => t.ordersFloor ?? 0),
  );
}

/** The bonus income no board member rules out for one opponent, plus `n` base incomes; `null` when not judged. */
function budgetOf(g: MapGraph, owner: ReadonlyMap<number, number | 'neutral'>, me: number, n: number, settings: PlannerSettings): number | null {
  // Per-territory income was not measured; with every owner in view the incomes are exact and need no check.
  if ((settings.bonusArmyPer ?? 0) > 0 || owner.size >= g.map.territories.length) return null;
  let open = 0;
  for (const b of g.map.bonuses) {
    if (!(b.value > 0)) continue;
    const owners = new Set<number | 'neutral'>();
    for (const t of bonusTerritories(g, b.id)) {
      const o = owner.get(t);
      if (o !== undefined) owners.add(o);
    }
    if (owners.size <= 1 && !owners.has(me) && !owners.has('neutral')) open += b.value;
  }
  return open + n * Math.max(0, Math.floor(settings.baseIncome ?? DEFAULT_BASE_INCOME));
}

/** Who leads the opponents on income, and how sure; `null` outside a free-for-all or with fewer than two opponents playing. */
export function leaderRead(input: LeaderReadInput): LeaderRead | null {
  const { graph: g, me, seats } = input;
  if (input.format !== 'ffa' || input.playing.length < 2) return null;
  const owner = new Map<number, number | 'neutral'>();
  const lands = new Map<number, number>();
  for (const t of input.board.territories) {
    if (!g.territoryById.has(t.territoryId) || !ownerShown(t)) continue;
    const who = t.owner.kind === 'player' ? t.owner.playerId : 'neutral';
    owner.set(t.territoryId, who);
    if (who !== 'neutral') lands.set(who, (lands.get(who) ?? 0) + 1);
  }
  const total = g.map.territories.length;
  const hiddenShare = total > 0 ? (total - owner.size) / total : 0;
  const rows = input.estimates.map((e) => ({ e, income: incomeOf(e) })).sort((a, b) => b.income - a.income || a.e.playerId - b.e.playerId);
  const estimated = new Set(rows.map((r) => r.e.playerId));
  const outOfView = input.playing.filter((p) => !estimated.has(p)).sort((a, b) => a - b);
  const first = rows[0];
  const tied = first ? rows.filter((r) => r.income === first.income).map((r) => r.e.playerId) : [];
  const top = tied.length === 1 ? first : undefined;
  const floor = top ? Math.min(top.income, leaderFloor(top.e, input.tracks.find((t) => t.playerId === top.e.playerId))) : null;

  const big = seats >= FFA_BIG_SEATS;
  const mostlyHidden = hiddenShare >= LEADER_HIDDEN_SHARE;
  // A fog prior is a guess, however much of the map shows.
  const sure = top !== undefined && top.e.source !== 'prior' && outOfView.length === 0 && (!mostlyHidden || (!big && rows.slice(1).every((r) => floor! >= r.income)));
  const why: LeaderWhy[] = sure
    ? []
    : [
        ...(outOfView.length ? (['out-of-view'] as const) : []),
        ...(top?.e.source === 'prior' ? (['prior'] as const) : []),
        ...(big && mostlyHidden ? (['large-game-hidden'] as const) : []),
        ...(tied.length > 1 ? (['tie'] as const) : []),
      ];
  const sum = rows.reduce((n, r) => n + r.income, 0);
  const budget = budgetOf(g, owner, me, rows.length, input.settings);
  return {
    // Never `leads` with 7+ seats: two turns of one game were all that supported it there.
    tier: sure ? (big ? 'probably' : 'leads') : why.length ? 'unknown' : 'probably',
    playerId: top?.e.playerId ?? null,
    income: first?.income ?? null,
    floor,
    ...(tied.length > 1 ? { tied: [...tied].sort((a, b) => a - b) } : {}),
    outOfView,
    inView: rows.map((r): [number, number] => [r.e.playerId, lands.get(r.e.playerId) ?? 0]).sort((a, b) => a[1] - b[1] || a[0] - b[0]),
    hiddenShare,
    seats,
    budget,
    sum,
    overBudget: budget !== null && sum > budget,
    why,
  };
}

/**
 * {@link leaderRead} from a plan's own figures: teammates and static seats (#270, their land neutral) out; truce partners
 * and seats an AI plays stay opponents.
 */
export function leaderReadFor(a: {
  graph: MapGraph;
  board: BoardState;
  me: number;
  format: GameFormat;
  estimates: readonly EnemyDeployEstimate[];
  tracks?: readonly OpponentTrack[];
  settings?: PlannerSettings;
  players: readonly ProfilePlayer[];
  endRules?: SeatEndRules;
}): LeaderRead | null {
  const allies = alliesOf(a.me, a.players);
  const gone = staticSeats(a.players, a.endRules, a.me);
  const opponent = (id: number) => id !== a.me && !allies.has(id) && !gone.has(id);
  const seated = a.players.filter((p) => holdsSeat(p.state));
  return leaderRead({
    graph: a.graph,
    board: neutralizeSeats(a.board, gone),
    me: a.me,
    format: a.format,
    estimates: a.estimates.filter((e) => opponent(e.playerId)),
    playing: seated.filter((p) => opponent(p.id) && ordersMoves(p, a.endRules)).map((p) => p.id),
    seats: seated.length,
    tracks: a.tracks ?? [],
    settings: a.settings ?? {},
  });
}

const NO_QUOTE = 'Do not quote this income to other players.';
const capital = (t: string) => `${t[0]!.toUpperCase()}${t.slice(1)}`;

/** The reasons the leader cannot be told, the ones that apply only (a tie is told with its players instead). */
function reasonsOf(r: LeaderRead): string[] {
  const out = r.outOfView.length;
  const k = out + r.inView.length;
  return r.why.flatMap((w) =>
    w === 'out-of-view'
      ? [r.inView.length ? `${out} of ${k} opponents ${out === 1 ? 'has' : 'have'} no estimate` : 'no opponent has an estimate']
      : w === 'prior'
        ? [`player ${r.playerId}'s figure is the fog prior, not a reading`]
        : w === 'large-game-hidden'
          ? // "an 8-seat", "an 11-seat", "an 18-seat", "an 80-seat" game.
            [`the board hides ${Math.round(r.hiddenShare * 100)}% of the map in a${/^(8|11$|18$)/.test(String(r.seats)) ? 'n' : ''} ${r.seats}-seat game`]
          : [],
  );
}

/** The tied players, the first {@link LEADER_LIST_MAX} named. */
function tieText(ids: readonly number[]): string {
  const more = ids.length - LEADER_LIST_MAX;
  return more > 0 ? `players ${ids.slice(0, LEADER_LIST_MAX).join(', ')} and ${more} more` : `players ${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`;
}

/** The read in one short line by player id, the uncertainty first; a hit rate only where it is a warning. */
export function leaderText(r: LeaderRead): string {
  const over = r.overBudget ? ` Also, together the estimates (~${r.sum}) exceed the ~${r.budget} a turn the board can pay: at least one is too high.` : '';
  if (r.tier === 'leads') return `Income leader: player ${r.playerId} at ~${r.income} (proven ${r.floor} recently).${over}`;
  if (r.tier === 'probably') return `Income leader: probably player ${r.playerId} at ~${r.income} (proven ${r.floor} recently), right about 2 times in 3. ${NO_QUOTE}${over}`;
  const reasons = reasonsOf(r);
  const why = reasons.length ? ` ${capital(reasons.join('; '))}.` : '';
  const highest =
    r.playerId !== null
      ? ` Highest read: player ${r.playerId} at ~${r.income}, proven ${r.floor} recently; right about ${r.seats >= FFA_BIG_SEATS ? 2 : 4} times in 10.`
      : r.tied
        ? ` ${capital(tieText(r.tied))} tie for the highest read at ~${r.income}.`
        : '';
  return `Income leader: cannot tell.${why}${highest}${highest ? ` ${NO_QUOTE}` : ''}${over}`;
}

/** The read as warapp_plan_turn's `incomeLeader` shows it: ids and figures, both lists capped, and its line. */
export function leaderView(r: LeaderRead) {
  return {
    tier: r.tier,
    player: r.playerId,
    income: r.income,
    floor: r.floor,
    outOfView: { count: r.outOfView.length, ids: r.outOfView.slice(0, LEADER_LIST_MAX) },
    inView: { count: r.inView.length, players: r.inView.slice(0, LEADER_LIST_MAX) },
    why: r.why,
    ...(r.overBudget ? { overBudget: { sum: r.sum, budget: r.budget! } } : {}),
    text: leaderText(r),
  };
}

/**
 * Why advice that names `playerId` as the leader cannot be sure of it, as a clause: the read is `unknown`, or it names
 * another player (the outlook's own estimates and the plan's may differ). `undefined` when it may stand, or with no read.
 */
export function leaderUncertain(r: LeaderRead | null | undefined, playerId: number): string | undefined {
  if (!r) return undefined;
  if (r.tier === 'unknown')
    return `which opponent leads on income cannot be told: ${[...reasonsOf(r), ...(r.tied ? [`${tieText(r.tied)} tie for the highest estimate`] : [])].join('; ')}`;
  return r.playerId === playerId ? undefined : `the plan's highest income estimate is player ${r.playerId}'s, not this player's`;
}

/** {@link leaderUncertain} as a sentence to add to such advice (a leading space); empty when the name may stand. */
export function leaderNote(r: LeaderRead | null | undefined, playerId: number): string {
  const why = leaderUncertain(r, playerId);
  return why ? ` ${capital(why)}.` : '';
}

/** The players with the plan's highest income estimate: the one named, or those tied; none with no read. */
export function highestRead(r: LeaderRead | null | undefined): number[] {
  return r ? (r.playerId !== null ? [r.playerId] : [...(r.tied ?? [])]) : [];
}

/**
 * What a message to another player may say of `playerId` (D3, no false statement of fact): that it `leads` only at that tier,
 * that it looks the `strongest` only when its figure is the plan's highest and was read off the board, else `none`.
 */
export type LeaderClaim = 'leads' | 'strongest' | 'none';
export function leaderClaim(r: LeaderRead | null | undefined, playerId: number): LeaderClaim {
  if (!r || r.playerId !== playerId || r.why.includes('prior')) return 'none';
  return r.tier === 'leads' ? 'leads' : 'strongest';
}

/**
 * The profile as the full view shows it: the free-for-all ranking (on strength) with how sure the income leader is, said
 * in its note too. A copy: the plan's own profile, which the decision log keeps, stays.
 */
export function withIncomeLeader<P extends Pick<GameProfile, 'ranking' | 'notes'>>(profile: P, r: LeaderRead | null): P {
  if (!r || !profile.ranking) return profile;
  const said =
    r.tier === 'leads'
      ? ''
      : r.tier === 'probably'
        ? ` Who leads the opponents on income is not certain (probably player ${r.playerId}).`
        : leaderNote(r, r.playerId ?? -1);
  return {
    ...profile,
    ranking: { ...profile.ranking, incomeLeader: r.tier },
    notes: profile.notes.map((n) => (n.startsWith('FFA ranking:') ? `${n}${said}` : n)),
  };
}

/** The tier as it stands for advice naming `playerId`: `unknown` when the read names another player. */
export function tierOf(r: LeaderRead, playerId: number): LeaderTier {
  return r.playerId === playerId ? r.tier : 'unknown';
}

/** The read as the decision log keeps it: no list, so a later measurement needs no replay. */
export interface LoggedLeaderRead {
  tier: LeaderTier;
  player: number | null;
  income: number | null;
  floor: number | null;
  /** How many opponents still playing had no estimate. */
  outOfView: number;
  hiddenShare: number;
  budget: number | null;
  sum: number;
  why: LeaderWhy[];
}

export function loggedLeader(r: LeaderRead): LoggedLeaderRead {
  return {
    tier: r.tier,
    player: r.playerId,
    income: r.income,
    floor: r.floor,
    outOfView: r.outOfView.length,
    hiddenShare: Math.round(r.hiddenShare * 1000) / 1000,
    budget: r.budget,
    sum: r.sum,
    why: [...r.why],
  };
}
