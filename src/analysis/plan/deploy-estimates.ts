// An opponent's deploy estimate and the income the planner reads off a board (split from shared.ts): the
// visible-bonus figure, the observed and tracked evidence, the fog prior, thin evidence (#368) and the income
// helpers (`incomeDetail`). Pure; shared.ts re-exports all of it.
import type { BoardState, TerritoryState } from '../../board.js';
import { commerceRules } from '../../commerce.js';
import type { MyOrders, ObservedTurn, OpponentTrack } from '../opponents.js';
import { LEAD_ARMIES } from '../opponents.js';
import type { GameSettings } from '../../normalize.js';
import { bonusTerritories } from '../bonuses.js';
import { neighborsOf, type MapGraph } from '../graph.js';
import { armyCapIncome, boardIncome, DEFAULT_BASE_INCOME, incomeRules, territoryIncome, type ArmyCapIncome } from '../player.js';
import { byNum } from './util.js';
import { LOW_COVERAGE, OWNERS_SHOWN_FOG, PRIOR_EVIDENCE_TURNS, TRACKED_MIN_TURNS, bombPossibleOn, fogPaceIncome, localFreeOn, reinforcementArmiesFor } from './shared.js';
import type { EnemyDeployEstimate, EnemyIncomePrior, PlannerSettings, ReinforcementClock, ReinforcementPlays } from './shared.js';
import { observeDeploy, ownerShown, trackCoverage, visibleState } from './observe.js';
import { coverageBucket, type CoverageBucket } from '../game-lessons.js';
import type { OutlookCalibration } from '../outlook.js';
import type { ProfileFormat } from '../opponent-profile.js';

/** #436's gate, repeated for the planner (#568): a band's calibration counts only from this many samples. */
const MIN_TRACK_CALIBRATION_SAMPLES = 5;
/**
 * #568 (owner decision 2026-11-27): the tracked figure is divided by its band's past estimate ÷ truth
 * to this power — the square root, as #567's `STATED_DAMPING` damps a stated ratio — so a band that read 0.3×
 * truth raises the tracked figure ~1.8×, not ~3.3×: the factor is a geometric mean over a spread wide enough
 * that the full correction would put half the estimates above the truth.
 */
export const TRACK_CALIBRATION_DAMPING = 0.5;
/**
 * #568 (owner decision 2026-11-29): a free-for-all damps less. Its 11-game calibration read the plan's estimates
 * at 0.51× the truth (half under 0.5×, none over 1.5×) against 1.06× in 1v1 and 0.83× in team games; leave one
 * game out on its 4 free-for-alls, 0.75 lifted the 25–50% band's tracked figure from 0.48× to 0.57× the truth
 * with no more over 1.5× (15%). Team games keep {@link TRACK_CALIBRATION_DAMPING}.
 */
export const FFA_TRACK_CALIBRATION_DAMPING = 0.75;

/**
 * #775 (owner request 2026-12-02): in a free-for-all the lift is held back on an opponent I out-earn this many times
 * over (my board income against the larger of its visible income and its tracker's own figure) whose frontier is read
 * from {@link FFA_LEAD_MIN_COVERAGE} or more. On 16 finished FFAs (433 logged estimates) the tracker read such an
 * opponent about right (its raw tracked figure 1.00× the truth over 74 estimates where I out-earned it at 40%+), the
 * lift took it to 1.57× and the plan's estimate to 1.95×; the gate (2×, 40%) caught 54 estimates, 52 of them on an
 * opponent I truly out-earned. Where I trail, or under 40%, the tracker still reads low (0.33–0.63×) and the lift stays.
 */
export const FFA_LEAD_INCOME_RATIO = 2;
/** #775: the frontier coverage share from which {@link FFA_LEAD_INCOME_RATIO}'s gate holds the lift back. */
export const FFA_LEAD_MIN_COVERAGE = 0.4;

/**
 * #731 (owner request 2026-12-02): in a free-for-all the fog prior (my income, #119/#235) is halved, never below the
 * evidence, before #235's blend and #368's thin evidence use it, on an opponent whose frontier is read from
 * {@link FFA_PRIOR_MIN_COVERAGE} or more when that prior is this many times what the evidence gives (the larger of its
 * visible and tracked income). On 12 finished FFAs (355 estimates that logged their stages) the opponents who were not
 * the top earner read 1.79× the truth — the fog prior at my income 1.44×, its blend 1.66× — and the top earners 0.98×.
 * Leaving one game out every fold chose the lowest ratio tried (1.25: trailers 1.70×); at 1.5, which keeps a margin, the
 * gate changes only trailers' estimates (19): 1.79× → 1.71× (over 1.5× 62% → 58%), the top earners and every share
 * under ½ unchanged.
 */
export const FFA_PRIOR_LEAD_RATIO = 1.5;
/** #731: the frontier coverage share from which {@link FFA_PRIOR_LEAD_RATIO}'s gate halves the prior. */
export const FFA_PRIOR_MIN_COVERAGE = 0.4;

/**
 * #731 (owner decision 2026-12-03): in a free-for-all of this many seats or more (me and the players out included), a
 * fog prior at least {@link FFA_BIG_PRIOR_RATIO} × the evidence (the larger of its visible and tracked income) is capped
 * at that multiple of the evidence, never below it, whatever share of its frontier is read, before #235's blend and
 * #368's thin evidence use it; thin evidence's upper bound (the past winners' pace included) is capped there too. Where
 * #783's halving ({@link FFA_PRIOR_LEAD_RATIO}) also holds, the lower figure works. On 18 finished FFAs (527 logged
 * estimates) the trailers of the two 7+ seat games read 2.65× the truth; the cap changes 15 trailer estimates there and
 * no top earner's (7-16 seats 2.65× → 2.51×, every share under ½ unchanged). Thin data: two games, no top earner inside
 * the gate, and leaving one game out it missed by one estimate (see src/analysis/CLAUDE.md).
 */
export const FFA_BIG_SEATS = 7;
/** #731: how many times the evidence a 7+ seat free-for-all's fog prior may be ({@link FFA_BIG_SEATS}). */
export const FFA_BIG_PRIOR_RATIO = 1.5;

/** #775: whether a format's lift is held back on an opponent I lead ({@link FFA_LEAD_INCOME_RATIO}): free-for-alls only. */
export function trackCalibrationLeadGateFor(format: ProfileFormat): boolean {
  return format === 'ffa';
}

/** #568: the damping a format's tracked figures are calibrated with ({@link FFA_TRACK_CALIBRATION_DAMPING}). */
export function trackCalibrationDampingFor(format: ProfileFormat): number {
  return format === 'ffa' ? FFA_TRACK_CALIBRATION_DAMPING : TRACK_CALIBRATION_DAMPING;
}

/**
 * #568: the factor a tracked figure read from `share` of its frontier is divided by: its coverage band's past
 * geometric mean of estimate ÷ truth (`calibration`, from lessons.json) to the `damping` power (by default
 * {@link TRACK_CALIBRATION_DAMPING}; {@link trackCalibrationDampingFor}); `undefined` when the band has under {@link MIN_TRACK_CALIBRATION_SAMPLES} samples or read at least the
 * truth (the correction only ever raises).
 */
export function trackCalibrationFactor(
  calibration: OutlookCalibration | undefined,
  share: number | null,
  damping: number = TRACK_CALIBRATION_DAMPING,
): { band: CoverageBucket; geoMean: number; n: number; factor: number; damping: number } | undefined {
  const band = coverageBucket(share);
  const c = calibration?.[band];
  if (!c || c.n < MIN_TRACK_CALIBRATION_SAMPLES || !(c.geoMean > 0) || c.geoMean >= 1) return undefined;
  return { band, geoMean: c.geoMean, n: c.n, factor: c.geoMean ** damping, damping };
}

/**
 * The army count every visible player territory holds, when they all hold the same one (the
 * initial allotment). Neutrals are left out (#128): their stacks are not the starting stacks on
 * ordinary maps, so counting them meant this never fired. Only the first turn can be the opening
 * board (#128): with a previous board, or a known turn past the first, equal stacks are a
 * coincidence of the mid-game, and reading them as the opening would drop visible bonuses.
 */
export function openingArmies(
  g: MapGraph,
  board: BoardState,
  when: { turn?: number | null | undefined; previous?: BoardState | undefined } = {},
): number | null {
  if (when.previous !== undefined || (when.turn !== null && when.turn !== undefined && when.turn > 1)) return null;
  const counts = new Set<number>();
  for (const t of board.territories)
    if (g.territoryById.has(t.territoryId) && t.armies !== null && t.owner.kind === 'player') counts.add(t.armies);
  return counts.size === 1 ? [...counts][0]! : null;
}

/**
 * #164: the deployments read as card plays that count as cards — each on or after the turn the clock
 * says one is due and before `turn` — and the turn the next card is due: a card's capturing turns after
 * the last one counted (pieces carry over while a card is held), never before the turn after the play.
 * #427: a play in `seen` (read in that turn's orders) always counts and restarts the clock: the next
 * card is due its capturing turns after it.
 */
function cardsCounted(
  played: readonly number[],
  r: ReinforcementClock,
  turn: number,
  seen: ReadonlySet<number> = new Set(),
): { counted: number[]; due: number } {
  let due = r.firstTurn;
  // The turn the clock runs from, and the cards counted since it.
  let anchor = r.firstTurn;
  let since = 0;
  const step = r.turnsPerCard === null ? null : Math.max(1, r.turnsPerCard);
  const counted: number[] = [];
  for (const t of [...new Set(played)].sort(byNum)) {
    if (t >= turn) continue;
    const certain = seen.has(t);
    if (!certain && t < due) continue;
    counted.push(t);
    if (certain) {
      anchor = t;
      since = 1;
    } else since++;
    due = step === null ? Infinity : Math.max(t + 1, anchor + since * step);
  }
  return { counted, due };
}

/**
 * #427: the turns `playerId`'s Reinforcement card is read as played: the turns `inferred` from its
 * deploys, less those whose orders were read (`plays.read`: there a play shows), plus the plays seen.
 */
function playsOf(inferred: readonly number[], playerId: number, plays: ReinforcementPlays | undefined): { turns: number[]; seen: Set<number> } {
  if (!plays) return { turns: [...inferred], seen: new Set() };
  const read = new Set(plays.read);
  const seen = new Set(plays.plays.filter((x) => x.player === playerId).map((x) => x.turn));
  return { turns: [...inferred.filter((t) => !read.has(t)), ...seen], seen };
}

/**
 * #368: an opponent's tracked figure as of each of its last three consecutive observed turns — the most
 * it was seen to earn (`earned`) over that turn and the two before it, the tracker's max-observed window —
 * when it rose on both steps; else `null` (fewer than three consecutive turns, or a step not a rise).
 */
export function risingTracked(turns: readonly Pick<ObservedTurn, 'from' | 'earned'>[]): number[] | null {
  const n = turns.length;
  if (n < 3) return null;
  for (let i = n - 2; i < n; i++) if (turns[i]!.from !== turns[i - 1]!.from + 1) return null;
  const asOf = (i: number) => Math.max(...turns.slice(Math.max(0, i - 2), i + 1).map((x) => x.earned));
  const series = [asOf(n - 3), asOf(n - 2), asOf(n - 1)];
  return series[0]! < series[1]! && series[1]! < series[2]! ? series : null;
}

/**
 * Per-opponent enemy deploy estimates, one per visible enemy player (sorted by
 * id): base income plus the bonuses that player visibly holds in full, never
 * below the game's base income. Its stack next to me does not
 * limit it — income held in plain view can all be deployed on my border, however
 * small the stack there. Bonuses in the fog are unseen, so this is what the
 * visible board supports. On the opening board (every visible player territory holds
 * the same count, with no previous board and `when.turn` unknown or the first) every
 * opponent gets the floor.
 */
export function enemyDeployEstimates(
  g: MapGraph,
  board: BoardState,
  me: number,
  settings: PlannerSettings = {},
  previous?: BoardState,
  tracks?: readonly OpponentTrack[],
  prior?: EnemyIncomePrior,
  when: {
    turn?: number | null;
    fog?: string | undefined;
    reinforcement?: ReinforcementClock | undefined;
    /** #226: my orders on the turn between `previous` and `board` ({@link ObserveContext.myOrders}). */
    previousOrders?: MyOrders | undefined;
    /** #731: those orders for what had left a territory I took only ({@link ObserveContext.takenWith}). */
    takenWith?: MyOrders | undefined;
    /** #427: the Reinforcement plays seen in the turns' orders (card plays not fogged). */
    plays?: ReinforcementPlays | undefined;
    /** #568: past games' tracker estimate ÷ truth per coverage band ({@link trackCalibrationFactor}). */
    calibration?: OutlookCalibration | undefined;
    /** #568: the power the band's factor is damped to ({@link trackCalibrationDampingFor}). */
    damping?: number | undefined;
    /** #775: hold the lift back on an opponent I lead ({@link trackCalibrationLeadGateFor}). */
    leadGate?: boolean | undefined;
    /**
     * In a team game (which gets no fog prior), the enemy seats still playing: thin evidence's upper bound is then an
     * even share of the hidden board among them ({@link EnemyDeployEstimate.thinEvidence}'s `teamShare`), not the
     * whole map's bonuses. Ignored with a prior.
     */
    teamSeats?: number | undefined;
  } = {},
): EnemyDeployEstimate[] {
  const owner = new Map<number, number>();
  const armies = new Map<number, number>();
  const seenNow = new Map<number, TerritoryState>();
  for (const t of board.territories) if (g.territoryById.has(t.territoryId)) seenNow.set(t.territoryId, t);
  // Owners count whatever the armies: an owner-only territory (light fog) is visibly held, so
  // it counts toward base income and the bonuses held in full. Only stacks need the armies.
  for (const t of board.territories) {
    if (!g.territoryById.has(t.territoryId) || t.owner.kind !== 'player') continue;
    owner.set(t.territoryId, t.owner.playerId);
    if (t.armies !== null) armies.set(t.territoryId, t.armies);
  }
  const players = [...new Set([...owner.values()].filter((p) => p !== me))].sort(byNum);
  const opening = openingArmies(g, board, { turn: when.turn, previous }) !== null;
  // #164: under No, Light and Dense fog every owner shows, so income is exact — when this board
  // shows every territory's owner too (the setting is a name, never compared by position).
  const ownersAll =
    when.fog !== undefined &&
    OWNERS_SHOWN_FOG.has(when.fog) &&
    g.map.territories.every((t) => ownerShown(seenNow.get(t.id)) !== undefined);
  const minimum = Math.max(0, Math.floor(settings.baseIncome ?? DEFAULT_BASE_INCOME));
  const per = settings.bonusArmyPer ?? 0;
  // #418: my income on the board (cards aside) and my armies in view, against which a rising track is weighed.
  const myLand = new Set<number>();
  let myArmies = 0;
  for (const [t, p] of owner)
    if (p === me) {
      myLand.add(t);
      myArmies += armies.get(t) ?? 0;
    }
  const myBoardIncome = boardIncome(g, myLand, { base: minimum, per }).total;
  // A Reinforcement card: a flat card's armies, or a progressive one by the client's formula — the same for every
  // opponent: 10% (say) of the territories every player holds (here those in view, a floor under fog), or the turn.
  const cardValue = when.reinforcement ? reinforcementArmiesFor(when.reinforcement, { territories: owner.size, turn: when.turn ?? 0 }) : undefined;
  const cardArmies = cardValue?.armies ?? 0;
  return players.map((playerId) => {
    // Its visible territories are a lower bound on what it holds, so on its
    // per-territory income too.
    const theirs = new Set<number>();
    for (const [t, p] of owner) if (p === playerId) theirs.add(t);
    const held = theirs.size;
    const base = territoryIncome(held, minimum, per);
    // The one income rule (#85) over what it visibly holds; `bonusIncome` is what it adds to the base.
    const bonusIncome = boardIncome(g, theirs, { base: minimum, per }).total - base;
    let adjacent = 0;
    let any = 0;
    for (const [t, p] of owner) {
      if (p !== playerId) continue;
      const a = armies.get(t);
      if (a === undefined) continue;
      any = Math.max(any, a);
      if (neighborsOf(g, t).some((n) => owner.get(n) === me)) adjacent = Math.max(adjacent, a);
    }
    const largestStack = adjacent || any;
    // Every opponent earns at least the game's base income (its own MinimumArmyBonus, which may be below 5: #731
    // follow-up, a base-1 game's players deployed 1 a turn), and never less than the bonuses it visibly holds: its
    // stack next to me limits neither.
    const floor = base;
    const visible = opening ? floor : Math.max(floor, base + bonusIncome);
    // What it was seen to deploy is cut only by what it could earn
    // (#69): its base plus every bonus none of whose territories someone else visibly holds
    // (an owner-only territory is visibly held: its owner shows). Both come from this board,
    // so a bonus it lost since last turn is out, though it may have paid for that deploy.
    let possible = 0;
    /** #235: of `possible`, the bonuses it visibly holds in full (no share of them goes to another). */
    let possibleOwn = 0;
    for (const b of g.map.bonuses) {
      const ts = bonusTerritories(g, b.id);
      if (b.value <= 0 || !ts.length) continue;
      const taken = ts.some((t) => {
        const st = ownerShown(seenNow.get(t));
        return st !== undefined && !(st.owner.kind === 'player' && st.owner.playerId === playerId);
      });
      if (!taken) possible += b.value;
      if (!taken && ts.every((t) => theirs.has(t))) possibleOwn += b.value;
    }
    // #226: with per-territory income, the territories it could hold pay at the rate: its visible
    // ones and every one whose owner this board hides (it may hold any of them).
    const couldHold =
      per > 0
        ? g.map.territories.filter((t) => {
            const st = ownerShown(seenNow.get(t.id));
            return st === undefined || (st.owner.kind === 'player' && st.owner.playerId === playerId) || theirs.has(t.id);
          }).length
        : held;
    const couldEarn = territoryIncome(couldHold, minimum, per) + possible;
    // #119: the fog prior. In a symmetric-start 1v1 an opponent bordering the fog earns at least
    // what I earn, capped at what it could earn on this board. It only ever raises the figure.
    const fogBeside = [...theirs].some((t) => neighborsOf(g, t).some((n) => !ownerShown(seenNow.get(n))));
    // #166: with its starts proven, its opening simulated from them raises the prior when it earns
    // more than I do; never lowers it (the simulation is a simple player, and #119's evidence read low).
    const priorBase = Math.max(prior?.myIncome ?? 0, prior?.opening?.get(playerId) ?? 0);
    // #235: in a free-for-all the hidden part of the board is shared: an even share of the hidden
    // territories and of the bonuses it could still hold (its own in full), never above couldEarn.
    const k = prior?.format === 'ffa' && (prior.opponents ?? 0) > 1 ? prior.opponents! : 0;
    const priorCap =
      prior && k > 0
        ? Math.min(couldEarn, territoryIncome(held + Math.ceil((couldHold - held) / k), minimum, per) + possibleOwn + Math.ceil((possible - possibleOwn) / k))
        : null;
    // In a team game (no prior) thin evidence's upper bound takes the same even share, among the enemy seats still
    // playing: under team fog `couldEarn` is close to the whole map's bonuses (a 3v3 read one tracked at 13 at ~342).
    const teamK = !prior && (when.teamSeats ?? 0) > 0 ? when.teamSeats! : 0;
    const teamCap =
      teamK > 0
        ? Math.min(couldEarn, territoryIncome(held + Math.ceil((couldHold - held) / teamK), minimum, per) + possibleOwn + Math.ceil((possible - possibleOwn) / teamK))
        : null;
    const priorFull = prior && fogBeside ? Math.min(Math.max(0, Math.floor(priorBase!)), priorCap ?? couldEarn) : null;
    // #444: incomes other players stated scale this one's prior down by their ratio to mine (never up).
    const statedRatio = prior?.stated && !prior.stated.players.some((x) => x.id === playerId) ? prior.stated.scale : null;
    const priorFigure = priorFull !== null && statedRatio !== null ? Math.min(priorFull, Math.ceil(priorFull * statedRatio - 1e-9)) : priorFull;
    // #419: the past winners' pace, as the prior is figured (capped, scaled, only beside the fog), when above it.
    const paceIncome = prior?.winnerPace ? fogPaceIncome(prior.winnerPace, prior.myIncome) : null;
    const paceFull = paceIncome !== null && fogBeside && paceIncome > priorBase ? Math.min(paceIncome, priorCap ?? couldEarn) : null;
    const paceFigure = paceFull !== null && statedRatio !== null ? Math.min(paceFull, Math.ceil(paceFull * statedRatio - 1e-9)) : paceFull;
    const paceTop = paceFigure !== null && priorFigure !== null && paceFigure > priorFigure ? paceFigure : null;
    // A track over enough turns replaces the single-turn observed figure (S3).
    const track = tracks?.find((t) => t.playerId === playerId);
    const usable = track && track.income !== null && track.turns.length >= TRACKED_MIN_TURNS ? track : undefined;
    // #164: with every owner shown, its income is base + held bonuses exactly; a deploy above it was
    // a card (or armies the board misread), never income.
    const exact = ownersAll && !opening ? Math.max(0, base + bonusIncome) : null;
    // #164: a Reinforcement card play is seen as a deploy (its low reading) above the income that turn:
    // exactly, when every owner shows; under fog only a jump of the card's armies over its visible income
    // counts (a smaller excess may be a bonus the fog hides — and the tracked income then carries the jump).
    const above = (low: number, income: number) => (exact !== null ? low > income : low >= income + cardArmies);
    // #1079: what its deploy orders in view add up to with the card armies out was paid by income, never by a card.
    const paidBy = (x: { visibleIncome: number; ordersFloor?: number }) => Math.max(x.visibleIncome, x.ordersFloor ?? 0);
    let tracked = usable ? usable.income : null;
    // #427: the tracker reads every deploy as income, so a card play it saw set its figure (the most it was
    // seen to deploy) and was then carried, while the clock adds the next card on top: one card counted
    // twice, every turn. When the turns that set the figure are all plays counted as cards, it is read
    // again with each play's card armies out (never below its visible income, never above the figure).
    let cardInTrack: EnemyDeployEstimate['cardInTrack'] = null;
    if (usable && tracked !== null && when.reinforcement && cardArmies > 0 && when.turn !== null && when.turn !== undefined) {
      const r = when.reinforcement;
      const read = playsOf(usable.turns.filter((x) => above(x.low, paidBy(x))).map((x) => x.from), playerId, when.plays);
      const plays = new Set(cardsCounted(read.turns, r, when.turn, read.seen).counted);
      const top = usable.turns.filter((x) => x.observed >= tracked!);
      if (top.length && top.every((x) => plays.has(x.from))) {
        const without = Math.max(
          usable.visibleIncome,
          ...usable.turns.map((x) => (plays.has(x.from) ? Math.min(x.cap, Math.max(x.ordersFloor ?? 0, x.raw - cardArmies)) : x.observed)),
        );
        if (without < tracked) {
          cardInTrack = { was: tracked, income: without, armies: cardArmies, turns: top.map((x) => x.from).sort(byNum) };
          tracked = without;
        }
      }
    }
    // #235 review: does the track end on this board? Its newest observed turn then ends at the turn
    // being planned (the newest board's turn, when that is not given: tracks end on `board`).
    const newestTurn = when.turn ?? usable?.lastTurn ?? null;
    const newest = usable?.turns.at(-1);
    const trackEndsNow = newest !== undefined && newest.to === newestTurn;
    // #123: what it was expected to deploy before this observation (its visible income, and its
    // tracked income when it has a usable track, else the prior): ambiguous armies beyond twice that
    // are moves out of the fog ({@link ambiguousBound}); a capture from me is priced at the guard.
    // With a track the prior stays out of the bound, and the reading is no part of the estimate
    // (#235 1c): the track replaces it. A track that ends on this board has read the newest turn
    // already, so the turn is read with that track's own bound (`ObservedTurn.expected`), and the
    // rationale's observed line agrees with the tracker and with the label below.
    const trackBound = trackEndsNow ? newest!.expected : undefined;
    const observation = previous
      ? observeDeploy(g, board, previous, playerId, settings, {
          me,
          guard: (settings.oneArmyStandsGuard ?? true) ? 1 : 0,
          expected: Math.max(visible, trackBound ?? tracked ?? priorFull ?? 0),
          most: couldEarn,
          // #293: under Local Deployment, growth beside the fog outside every bonus it could hold is
          // deploy only up to its free income.
          ...(settings.localDeployments
            ? { localFree: localFreeOn(base, when.reinforcement ?? settings.opponentReinforcement, when.turn == null ? null : when.turn - 1) }
            : {}),
          ...(when.previousOrders ? { myOrders: when.previousOrders } : {}),
          ...(when.takenWith ? { takenWith: when.takenWith } : {}),
          // #271 review: the turn read is the one before the turn planned.
          ...(bombPossibleOn(settings, when.turn == null ? null : when.turn - 1) ? { bomb: true } : {}),
        })
      : null;
    // #235 1c: the track's newest turn, when it ends on this board and its bound cut armies that
    // arrived beside the fog (or joined a capture): what that turn reads with them all as deploys.
    // A label only: a stack walking in is not income (#123 lesson 5), so the estimate stays.
    const newestCut: EnemyDeployEstimate['newestCut'] =
      trackEndsNow && newest!.high > newest!.raw && (newest!.grewFromFog.length > 0 || newest!.reinforced.length > 0)
        ? {
            from: newest!.from,
            to: newest!.to,
            observed: newest!.observed,
            reading: Math.min(newest!.high, newest!.cap),
            expected: newest!.expected ?? null,
          }
        : null;
    const observedCap = observation ? couldEarn : null;
    const observedRaw = observation?.deploy ?? null;
    const observed = observation ? Math.min(observation.deploy, observedCap!) : null;
    // #294: what its tracked figure was read from (#368: while that is little, thin evidence below).
    const coverage = usable ? trackCoverage(usable.turns.filter((x) => usable.incomeTurns.includes(x.from))) : null;
    // #568: the tracker reads low under fog (every observed deploy a lower bound); past games' estimate ÷
    // truth in its coverage band raises the tracked figure from here on (never above what it could earn, never
    // lowered). The #123 bound above keeps the tracker's own figure.
    let trackCalibration: EnemyDeployEstimate['trackCalibration'] = null;
    let trackCalibrationHeld: EnemyDeployEstimate['trackCalibrationHeld'] = null;
    if (usable && tracked !== null && tracked > 0) {
      const c = trackCalibrationFactor(when.calibration, coverage ? coverage.share : null, when.damping);
      const figure = c ? Math.min(Math.max(couldEarn, tracked), Math.round(tracked / c.factor)) : tracked;
      // #775: a well-seen opponent I out-earn FFA_LEAD_INCOME_RATIO times over keeps the tracker's own figure.
      const held =
        when.leadGate === true &&
        coverage !== null &&
        coverage.share >= FFA_LEAD_MIN_COVERAGE &&
        myBoardIncome >= FFA_LEAD_INCOME_RATIO * Math.max(visible, tracked);
      if (c && figure > tracked && held) {
        trackCalibrationHeld = { raw: tracked, band: c.band, factor: c.factor, figure, myIncome: myBoardIncome, share: coverage!.share };
      } else if (c && figure > tracked) {
        trackCalibration = { raw: tracked, band: c.band, geoMean: c.geoMean, n: c.n, factor: c.factor, damping: c.damping, figure };
        tracked = figure;
      }
    }
    // #731: in a free-for-all, a prior FFA_PRIOR_LEAD_RATIO times the evidence on a well-read frontier is halved (never
    // below the evidence) before the blend and thin evidence use it; `prior` still reports it whole.
    const evidence = Math.max(visible, tracked ?? 0);
    const halved: EnemyDeployEstimate['priorHalved'] =
      prior?.format === 'ffa' &&
      priorFigure !== null &&
      tracked !== null &&
      coverage !== null &&
      coverage.share >= FFA_PRIOR_MIN_COVERAGE &&
      evidence > 0 &&
      priorFigure >= FFA_PRIOR_LEAD_RATIO * evidence
        ? { prior: priorFigure, figure: Math.max(evidence, Math.ceil(priorFigure / 2 - 1e-9)), evidence, share: coverage.share }
        : null;
    // #731 (2026-12-03): in a 7+ seat free-for-all a prior FFA_BIG_PRIOR_RATIO times the evidence is capped there, at any
    // coverage; with #783's halving too, the lower figure works.
    const seats = prior?.format === 'ffa' ? 1 + (prior.opponents ?? 1) + (prior.out?.length ?? 0) : 0;
    const capped: EnemyDeployEstimate['priorCapped'] =
      seats >= FFA_BIG_SEATS && priorFigure !== null && tracked !== null && evidence > 0 && priorFigure >= FFA_BIG_PRIOR_RATIO * evidence
        ? { prior: priorFigure, figure: Math.max(evidence, Math.ceil(FFA_BIG_PRIOR_RATIO * evidence - 1e-9)), evidence, seats }
        : null;
    const priorCapped = capped && (!halved || capped.figure < halved.figure) ? capped : null;
    const priorHalved = priorCapped ? null : halved;
    const priorWorked = priorCapped ? priorCapped.figure : priorHalved ? priorHalved.figure : priorFigure;
    // A usable track replaces the single-turn observed figure (S3; #235 1c: its newest reading too).
    const seenSource: EnemyDeployEstimate['source'] =
      tracked !== null
        ? tracked > visible
          ? 'tracked'
          : 'visible'
        : observed !== null && observed > visible
          ? 'observed'
          : 'visible';
    const seen = seenSource === 'tracked' ? tracked! : seenSource === 'observed' ? observed! : visible;
    // #235: the prior shrinks toward that evidence: the more consecutive observed turns, and the more
    // of its edge in view, the less of its lead it keeps.
    let priorBlend: EnemyDeployEstimate['priorBlend'] = null;
    if (priorWorked !== null && usable) {
      const toward = Math.max(tracked!, visible);
      if (priorWorked > toward) {
        // The consecutive observed turns up to the newest board; a run that stopped earlier is none.
        let turns = trackEndsNow ? 1 : 0;
        const run = usable.turns;
        for (let i = run.length - 1; turns > 0 && i > 0 && run[i - 1]!.from === run[i]!.from - 1; i--) turns++;
        const edge = new Set<number>();
        for (const t of theirs) for (const n of neighborsOf(g, t)) if (!theirs.has(n)) edge.add(n);
        const edgeShare = edge.size ? [...edge].filter((n) => ownerShown(seenNow.get(n)) !== undefined).length / edge.size : 0;
        // #294: each turn of the run weighs what it read of its frontier (this board's edge for a turn
        // that carries no coverage).
        const evidence = run.slice(run.length - turns).reduce((n, x) => n + (x.coverage?.share ?? edgeShare), 0);
        const share = turns ? evidence / turns : edgeShare;
        const weight = PRIOR_EVIDENCE_TURNS / (PRIOR_EVIDENCE_TURNS + evidence);
        const figure = toward + Math.ceil(weight * (priorWorked - toward) - 1e-9);
        priorBlend = { prior: priorWorked, toward, turns, share, weight, figure };
      }
    }
    const priorUsed = priorBlend ? priorBlend.figure : priorWorked;
    const source: EnemyDeployEstimate['source'] =
      exact !== null ? 'exact' : priorUsed !== null && priorUsed > seen ? 'prior' : seenSource;
    // #444: an untracked opponent whose prior a stated income scaled: #368's midpoint between what is in
    // view (or observed) and that prior.
    const statedMid = statedRatio !== null && source === 'prior' && !usable ? seen + Math.ceil((priorUsed! - seen) / 2 - 1e-9) : null;
    const chosen = source === 'exact' ? exact! : source === 'prior' ? (statedMid ?? priorUsed!) : seen;
    // #368 (owner decision of 2026-11-19: on a hidden opponent, choose the middle until we learn
    // otherwise): thin evidence — its tracked figure read from under LOW_COVERAGE of its frontier —
    // sizes it for the midpoint between the lower bound (what is in view or tracked, raised to the
    // trend's next step when its tracked figure rose two turns running, #418: unless I lead it on armies
    // in view and on income — above its tracked figure, or with LEAD_ARMIES × its armies above what it
    // earned before the newest rise) and the upper bound (the fog
    // prior whole, else the most it could earn), moved toward what the evidence gives as the coverage
    // nears LOW_COVERAGE. A rising track read from more of its frontier only raises the estimate to that
    // lower bound. Never the maximum.
    let thinEvidence: EnemyDeployEstimate['thinEvidence'] = null;
    if (source !== 'exact' && usable && tracked !== null) {
      // #418: no trend step on an opponent I lead on income (its tracked figure) and on armies in view.
      // #418 review: with LEAD_ARMIES × its armies in view, the income lead is judged against what it
      // earned before the newest rise (or its visible income) instead: an over-read tracked figure must
      // not switch off the gate meant to stop it. (On that judgement alone, with a bare army lead, the
      // calibration lost 3 of 4 changed samples further below truth.)
      let theirArmies = 0;
      for (const t of theirs) theirArmies += armies.get(t) ?? 0;
      const risen = risingTracked(usable.turns);
      const leadIt =
        risen !== null &&
        myArmies > theirArmies &&
        (myBoardIncome > Math.max(visible, tracked) || (myArmies >= LEAD_ARMIES * theirArmies && myBoardIncome > Math.max(visible, risen[1]!)));
      const rising = leadIt ? null : risen;
      const thinCoverage = coverage !== null && coverage.share < LOW_COVERAGE;
      if (thinCoverage || rising) {
        const trend = rising ? Math.min(couldEarn, rising[2]! + Math.ceil((rising[2]! - rising[0]!) / 2 - 1e-9)) : null;
        const lower = Math.min(couldEarn, Math.max(visible, tracked, trend ?? 0));
        // #419: the top of its range is the larger of the prior and the past winners' pace (#731: not past a 7+ seat
        // free-for-all's cap, which tops the pace too).
        const paceUsed = priorCapped ? null : paceTop;
        // In a team game with no prior: an even share among the enemy seats still playing (`teamCap`).
        const upper = Math.max(lower, Math.min(couldEarn, paceUsed ?? priorWorked ?? teamCap ?? couldEarn));
        const midpoint = lower + Math.ceil((upper - lower) / 2 - 1e-9);
        // What the evidence gives without thin evidence (the track, or #235's prior shrunk toward it),
        // never below the lower bound: the figure meets it at LOW_COVERAGE, so it does not jump there.
        const toward = Math.min(couldEarn, Math.max(lower, chosen));
        const weight = thinCoverage ? Math.max(0, 1 - coverage!.share / LOW_COVERAGE) : 0;
        const figure = toward + Math.ceil(weight * (midpoint - toward) - 1e-9);
        // Thin coverage: the figure replaces the estimate, up or down. A rising track alone: a raise only.
        if (thinCoverage || figure > chosen)
          thinEvidence = {
            coverage: coverage ? coverage.share : null,
            rising,
            tracked,
            prior: priorWorked,
            trend,
            lower,
            upper,
            midpoint,
            toward,
            weight,
            figure,
            ...(paceUsed !== null && prior?.winnerPace
              ? {
                  pace: {
                    figure: paceUsed,
                    basis: prior.winnerPace.basis,
                    afterTurn: prior.winnerPace.afterTurn,
                    games: prior.winnerPace.games,
                    ...(prior.winnerPace.ratio !== undefined ? { ratio: prior.winnerPace.ratio } : {}),
                  },
                }
              : {}),
            // Named only where the share cuts below what it could earn (one enemy seat left shares nothing).
            ...(teamCap !== null && teamCap < couldEarn && priorWorked === null && paceUsed === null ? { teamShare: { seats: teamK, cap: teamCap } } : {}),
          };
      }
    }
    const income = thinEvidence ? thinEvidence.figure : chosen;
    // #368: the figure thin evidence chose names its source: the prior when there is one and the figure
    // lies above the lower bound, else the track.
    const finalSource: EnemyDeployEstimate['source'] = thinEvidence
      ? thinEvidence.prior !== null && thinEvidence.figure > thinEvidence.lower
        ? 'prior'
        : 'tracked'
      : source;
    // #164: a Reinforcement card, from the turn the clock says one can be in hand, until a deployment
    // above its income is seen (`above`); the next card is due as {@link cardsCounted} says.
    const played: number[] = [];
    if (when.reinforcement) {
      for (const x of track?.turns ?? []) if (above(x.low, paidBy(x))) played.push(x.from);
      // Last turn's deploy was paid by last turn's income: what it held on the previous board (a
      // bonus it lost since paid for it), never below this board's figure.
      if (observation && previous && when.turn !== null && when.turn !== undefined) {
        const before = new Set<number>();
        for (const t of previous.territories)
          if (g.territoryById.has(t.territoryId) && t.owner.kind === 'player' && t.owner.playerId === playerId) before.add(t.territoryId);
        const paid = boardIncome(g, before, { base: minimum, per }).total;
        if (above(observation.low, Math.max(exact ?? visible, paid))) played.push(when.turn - 1);
      }
    }
    let card: EnemyDeployEstimate['card'] = null;
    let cardPlayed: number | null = null;
    let cardSeen = false;
    if (when.reinforcement && when.turn !== null && when.turn !== undefined) {
      const r = when.reinforcement;
      const read = playsOf(played, playerId, when.plays);
      const { counted, due } = cardsCounted(read.turns, r, when.turn, read.seen);
      cardPlayed = counted.at(-1) ?? null;
      cardSeen = cardPlayed !== null && read.seen.has(cardPlayed);
      if (when.turn >= due && cardArmies > 0) card = { armies: cardArmies, due, ...(cardValue?.basis ? { basis: cardValue.basis } : {}) };
    }
    const estimate = income + (card?.armies ?? 0);
    return {
      playerId,
      estimate,
      held,
      base,
      bonusIncome,
      largestStack,
      opening,
      observed,
      observedRaw,
      observedCap,
      couldEarn,
      couldHold,
      observation,
      tracked,
      newestCut,
      trackedTurns: usable ? usable.incomeTurns : [],
      prior: priorFigure,
      priorBlend,
      coverage,
      priorCap,
      fogBeside,
      source: finalSource,
      thinEvidence,
      exact,
      card,
      cardPlayed,
      ...(cardSeen ? { cardSeen: true as const } : {}),
      ...(cardInTrack ? { cardInTrack } : {}),
      ...(trackCalibration ? { trackCalibration } : {}),
      ...(trackCalibrationHeld ? { trackCalibrationHeld } : {}),
      ...(priorHalved ? { priorHalved } : {}),
      ...(priorCapped ? { priorCapped } : {}),
      ...(priorFull !== null && priorFigure! < priorFull ? { stated: { full: priorFull, scaled: priorFigure!, lower: seen, midpoint: statedMid } } : {}),
    };
  });
}

/**
 * Default enemy deploy: the largest {@link enemyDeployEstimates} figure among the
 * players with a stack next to me — visible, or its owner shown and its armies hidden (#164) —
 * at least the game's base income. Pass the turn, fog setting and Reinforcement clock (`when`)
 * and the fog prior {@link planEnemyEstimates} uses, or a mid-game board of equal stacks reads as
 * the opening board (#128), an opponent's card is left out (#164), and the figure disagrees with
 * the planner's. Unlike the planner's, it does not know the teams: a teammate counts.
 */
export function defaultEnemyDeploy(
  g: MapGraph,
  board: BoardState,
  me: number,
  settings: PlannerSettings = {},
  previous?: BoardState,
  tracks?: readonly OpponentTrack[],
  prior?: EnemyIncomePrior,
  when: { turn?: number | null; fog?: string | undefined; reinforcement?: ReinforcementClock | undefined } = {},
): number {
  const mineIds = new Set(
    board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me ? [t.territoryId] : [])),
  );
  const next = new Set<number>();
  for (const t of board.territories) {
    if (t.owner.kind !== 'player' || t.owner.playerId === me) continue;
    if (t.armies === null && (ownerShown(t) === undefined || visibleState(t))) continue;
    if (!g.territoryById.has(t.territoryId)) continue;
    if (neighborsOf(g, t.territoryId).some((n) => mineIds.has(n))) next.add(t.owner.playerId);
  }
  return enemyDeployEstimates(g, board, me, settings, previous, tracks, prior, when).reduce(
    (m, e) => (next.has(e.playerId) ? Math.max(m, e.estimate) : m),
    Math.max(0, Math.floor(settings.baseIncome ?? DEFAULT_BASE_INCOME)),
  );
}

/**
 * This turn's income on the board, cards aside: {@link boardIncome} over the territories `me`
 * holds, cut by the game's army cap (#253, {@link armyCapIncome}: min(income, round(cap × income)
 * − my armies on the board)). warapp_plan_turn and warapp_submit_turn both use it (plus the armies
 * of the card plays in their orders, which the cap leaves alone), so the plan's deploy total is the
 * total the submit check requires.
 */
export function incomeFor(g: MapGraph, board: BoardState, me: number, settings?: GameSettings): number {
  return incomeDetail(g, board, me, settings).income;
}

/**
 * Another player's income from what the board shows, before any army cap: base, bonuses and cities
 * over the territories it visibly holds. The cap is not applied (#253): its fogged armies are
 * unknown, so a cut from its visible armies alone would depend on the fog. My own income is
 * {@link incomeFor}.
 */
export function visibleIncomeFor(g: MapGraph, board: BoardState, player: number, settings?: GameSettings): number {
  const held = new Set<number>();
  let cities = 0;
  for (const t of board.territories)
    if (g.territoryById.has(t.territoryId) && t.owner.kind === 'player' && t.owner.playerId === player) {
      held.add(t.territoryId);
      cities += t.cities ?? 0;
    }
  return boardIncome(g, held, incomeRules(settings)).total + cityGold(cities, settings);
}

/**
 * #332: the gold a commerce game's cities pay each turn (CityIncome each), part of the income like a bonus (the client's
 * income function adds it after base and bonuses, before the army cap). 0 outside a commerce game with city income.
 */
export function cityGold(cities: number, settings?: GameSettings): number {
  const per = commerceRules(settings)?.cityIncome ?? 0;
  return cities > 0 && per > 0 ? cities * per : 0;
}

/**
 * {@link incomeFor} with the army cap's arithmetic: `cap` when the game has one and every territory
 * of mine shows its armies (my own always should); `capUnknown` when one does not, and the income is
 * then left uncut. The cap reads my armies from the start-of-turn standing as war.app showed it:
 * callers may pass a board with the award or a prior merged in (livePlanSetup's `board`), which must
 * never change my own territories' armies — a merge that did would move the cap's cut.
 */
export function incomeDetail(
  g: MapGraph,
  board: BoardState,
  me: number,
  settings?: GameSettings,
): { income: number; cap?: ArmyCapIncome; capUnknown?: true } {
  const held = new Set<number>();
  let armies = 0;
  let unread = false;
  let cities = 0;
  for (const t of board.territories) {
    if (!g.territoryById.has(t.territoryId) || t.owner.kind !== 'player' || t.owner.playerId !== me) continue;
    held.add(t.territoryId);
    cities += t.cities ?? 0;
    if (t.armies === null) unread = true;
    else armies += t.armies;
  }
  const income = boardIncome(g, held, incomeRules(settings)).total + cityGold(cities, settings);
  if (settings?.armyCap === undefined || settings.armyCap === null || !(settings.armyCap > 0)) return { income };
  if (unread) return { income, capUnknown: true };
  const cap = armyCapIncome(income, settings.armyCap, armies)!;
  return { income: cap.received, cap };
}

