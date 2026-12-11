// Surviving a wrong estimate (#275, pattern 1), as the tools show it: the broken-estimate tripwire
// (src/analysis/tripwire.ts) read over my board history and the survival side store (src/trend.ts), and
// the headroom table (src/analysis/headroom.ts) in a view. warapp_plan_turn writes the store;
// warapp_check_plan and warapp_submit_turn only read.
import { PlanStopped } from '../plan-checkpoint.js';
import { planPool } from '../plan-pool.js';
import { failureReason } from './off-thread.js';
import { headroomTable, type HeadroomInput, type HeadroomRow } from '../analysis/headroom.js';
import type { EnemyDeployEstimate } from '../analysis/plan/shared.js';
import { symmetricStart, trackGame, type TurnBoard } from '../analysis/opponents.js';
import { activeTripwires, brokenEstimates, type Tripwire } from '../analysis/tripwire.js';
import type { MapGraph } from '../analysis/graph.js';
import type { SimSettings } from '../analysis/turn-sim.js';
import type { GameMap, GameSettings } from '../normalize.js';
import { reinforcementHand } from '../strategy/card-clock.js';
import { readSurvival, writeSurvival, type Survival } from '../trend.js';
import { carriesTeam } from '../teams.js';
import { opponentCanHold } from './card-advice.js';
import { namer } from './common.js';
import type { ChatTruce } from '../analysis/chat-read.js';
import { agreementState, type Agreement, type RelationPlayer } from '../analysis/relations.js';
import type { CardsInEffect } from '../analysis/cards-in-effect.js';
import type { ModAlliancesRead } from './mod-alliances.js';

/** Headroom rows the compact view lists (the weakest first); the full view lists them all. */
export const HEADROOM_COMPACT = 10;

export interface TripwireRead {
  /** The opponents untrusted this turn, by player id. */
  tripwires: Tripwire[];
  /** This turn's estimate per opponent (what warapp_plan_turn keeps for the next turns' tripwire). */
  estimatesNow: Map<number, number>;
  /**
   * The marks warapp_plan_turn keeps: `tripwires`, or the stored marks unchanged while the teams are
   * unknown (none is applied then, and none is erased: one call that cannot read the teams must not
   * clear a mark the next call, with the teams read, still needs).
   */
  keep: Tripwire[];
  survival: Survival;
}

/**
 * #275 review: the Reinforcement armies an opponent may have banked and played at once on the turn before
 * `turn` (the one my latest board shows the result of), which its estimate (one card at most) leaves out:
 * every card the clock says it can hold then (at most MaxCardsHold) when that is more than one, else 0; `Infinity`
 * when Reinforcement is in play and the cards or their armies cannot be counted.
 */
export function bankedReinforcement(settings: GameSettings | undefined, turn: number): number {
  const hand = reinforcementHand(settings, turn - 1);
  if (!hand) return 0;
  if (hand.cards === null) return Infinity;
  if (hand.cards <= 1) return 0;
  return hand.armiesPerCard === null ? Infinity : hand.cards * hand.armiesPerCard;
}

/**
 * The tripwires running on `turn`: the marks kept, and one from each observation on my latest two
 * boards that this turn's estimates (or the ones kept for the turns it reads) cannot explain. None while
 * the teams are unknown (`teamsKnown: false`: a game of 3+ seats whose teams could not be read, where an
 * opponent may be a teammate), and no observation once an opponent may hold an Airlift card (the card
 * clock); no capture or held attack once one may hold a Bomb, no held attack once anyone may have held a
 * Diplomacy card on the previous turn, and each allows the Reinforcement cards one
 * may have banked (`bankedReinforcement`). A static seat (#270) and a player with no
 * estimate this turn or kept are never read. While the teams are unknown the stored marks are kept unchanged (`keep`), never applied. Never throws.
 */
export async function readTripwires(a: {
  dataDir: string | undefined;
  gameId: number;
  me: number;
  turn: number | null;
  graph: MapGraph;
  /** My boards, oldest first, this turn's last. */
  boards: readonly TurnBoard[];
  settings: SimSettings;
  teams?: ReadonlyMap<number, number>;
  estimates: readonly EnemyDeployEstimate[];
  /** Players a Diplomacy card in force keeps at peace with me: no held attack of mine is read on them. */
  peace?: Iterable<number>;
  /** Whether the teams are known (`resolveTeams`); false: nothing is read. Default true. */
  teamsKnown?: boolean;
  /**
   * The game's settings and map: every player's start, credited to a stack no board ever showed (only
   * when the start was even, `symmetricStart`: never in a custom scenario); the Airlift card.
   */
  gameSettings?: GameSettings;
  map?: GameMap;
  /** #270: players out of the game whose seat no AI plays (`staticSeats`): never read. */
  staticSeats?: ReadonlySet<number> | ReadonlyMap<number, unknown>;
}): Promise<TripwireRead> {
  const estimatesNow = new Map(a.estimates.map((e) => [e.playerId, e.estimate]));
  const survival = a.dataDir ? await readSurvival(a.dataDir, a.gameId, a.me) : { estimates: new Map(), tripwires: [] };
  if (a.teamsKnown === false) return { tripwires: [], estimatesNow, survival, keep: [...survival.tripwires] };
  if (a.turn === null) return { tripwires: [], estimatesNow, survival, keep: [] };
  let fresh: ReturnType<typeof brokenEstimates> = [];
  try {
    // A start only when every player began alike (#275 review): a custom scenario sets each start by
    // hand, and unread distribution may be one, so the settings' territory limit × armies says nothing
    // of what a stack never seen began with — no start, and such a stack is not read.
    const banked = bankedReinforcement(a.gameSettings, a.turn);
    const start = symmetricStart(a.gameSettings) ? trackGame([], a.gameSettings, a.map).start : undefined;
    // Who else may play a card (a Gift of a territory with its stack): every player with an estimate, on a
    // team or owning a territory on a board, me included, a static seat (#270) aside.
    const players = new Set<number>([a.me, ...estimatesNow.keys(), ...(a.teams?.keys() ?? [])]);
    for (const b of a.boards) for (const t of b.board.territories) if (t.owner.kind === 'player') players.add(t.owner.playerId);
    for (const q of a.staticSeats?.keys() ?? []) players.delete(q);
    fresh = brokenEstimates({
      ...(start ? { start } : {}),
      graph: a.graph,
      boards: a.boards,
      me: a.me,
      settings: a.settings,
      ...(a.teams ? { teams: a.teams } : {}),
      ...(a.peace ? { peace: new Set(a.peace) } : {}),
      ...(opponentCanHold(a.gameSettings, 'Airlift', a.turn) ? { airlift: true } : {}),
      ...(opponentCanHold(a.gameSettings, 'Bomb', a.turn) ? { bomb: true } : {}),
      // A Diplomacy card in force on the turn my attack ran may have worn off since: the cards in effect
      // now (`peace`) do not say. Any player may hold one by then: no held attack is read.
      ...(opponentCanHold(a.gameSettings, 'Diplomacy', a.turn - 1) ? { diplomacy: true } : {}),
      ...(banked > 0 ? { banked } : {}),
      ...(a.staticSeats?.size ? { staticSeats: a.staticSeats } : {}),
      // The estimate the plan of that turn used when kept, else a stand-in: the most it was kept at or is
      // now (#275 review: today's figure alone under-counts an opponent whose estimate a bonus break has
      // lowered since). None for a player with no estimate now (a static seat is neutralized, #270): it is
      // not read. The stock bound reads only kept figures (`estimateKept`).
      estimateAt: (p, t) => {
        const now = estimatesNow.get(p);
        if (now === undefined) return undefined;
        const kept = survival.estimates.get(t)?.get(p);
        if (kept !== undefined) return kept;
        let most = now;
        for (const row of survival.estimates.values()) most = Math.max(most, row.get(p) ?? 0);
        return most;
      },
      estimateKept: (p, t) => survival.estimates.get(t)?.has(p) === true,
      // My Gift of a territory is no capture; with my card plays unrecorded, captures of mine are unknown.
      ...(!a.gameSettings || a.gameSettings.cards.includes('Gift') ? { gift: true, players: [...players].sort((x, y) => x - y) } : {}),
    });
  } catch {
    // A board this reader cannot follow: no observation.
  }
  const tripwires = activeTripwires(survival.tripwires, fresh, a.turn);
  return { tripwires, estimatesNow, survival, keep: tripwires };
}

/** Keep this turn's estimates and the marks `read.keep` names (warapp_plan_turn only). Never throws. */
export async function keepTripwires(dataDir: string | undefined, gameId: number, me: number, turn: number | null, read: TripwireRead): Promise<void> {
  if (!dataDir || turn === null) return;
  await writeSurvival(dataDir, gameId, me, turn, { estimates: read.estimatesNow, tripwires: read.keep });
}

/** What an untrusted opponent is sized for: the larger of what tripped it and my own income. */
export const untrustedDeploy = (w: Tripwire, myIncome: number): number => Math.max(w.implied, Math.max(0, Math.floor(myIncome)));

const KIND_TEXT: Record<Tripwire['kind'], string> = {
  'fog-stack': 'a stack out of the fog',
  capture: 'a capture',
  'held-attack': 'an attack of yours it held',
};

/**
 * One warning per untrusted opponent, by id (the first warning of the answer). `sizedFor` is the figure
 * the plan or the stress test used for it (`untrustedDeploy` on the income they used), so the warning
 * never names another. `whatIf` is the caller's `enemy_deploy`: the planner then ignores the mark, and
 * the warning names that figure instead.
 */
export function tripwireWarnings(
  tripwires: readonly Tripwire[],
  sizedFor: (w: Tripwire) => number,
  estimateOf: (player: number) => number | undefined,
  whatIf?: number,
): string[] {
  return tripwires.map((w) => {
    const est = estimateOf(w.player);
    return (
      `Player ${w.player}'s deploy estimate${est !== undefined ? ` (${est})` : ''} is untrusted until turn ${w.until} (#275): on turn ${w.since} ` +
      `${KIND_TEXT[w.kind]} on territory ${w.territory} needed ${w.observed} armies where the estimate allowed ${w.allowed}, ` +
      `about ${w.implied} a turn. ` +
      (whatIf !== undefined
        ? `This what-if plan sizes every border for enemy_deploy ${whatIf} instead; without it, borders of your held ` +
          `bonuses facing it would be sized for ${sizedFor(w)} (the larger of that and your own income).`
        : `Borders of your held bonuses facing it are sized for ${sizedFor(w)} ` +
          '(the larger of that and your own income), and warapp_check_plan tries that deploy by default.')
    );
  });
}

/**
 * #1048: {@link safeHeadroom} in the plan pool (a worker thread), so a large table never holds other calls. An empty
 * table when the board cannot be carried out (the job's own answer); a stop (the signal, or the call cancelled) throws
 * `PlanStopped`. #1066 follow-up: a worker failure (out of memory, an exit) is an empty table with `unchecked`, its
 * reason, which every caller says — never an empty table read as "nothing falls".
 */
export async function headroomOffThread(input: HeadroomInput, signal?: AbortSignal): Promise<{ rows: HeadroomRow[]; unchecked?: string }> {
  try {
    return { rows: await planPool().run('headroomTable', input, signal ? { signal } : {}) };
  } catch (e) {
    if (e instanceof PlanStopped) throw e;
    return { rows: [], unchecked: failureReason(e) };
  }
}

/** The headroom table on these orders, never throwing (an empty table when the board cannot be carried out). */
export function safeHeadroom(input: HeadroomInput): HeadroomRow[] {
  try {
    return headroomTable(input);
  } catch {
    return [];
  }
}

/** #306: a border whose fall costs more than the tile: a held bonus, bonus income behind it, or a breach's income. */
export const protectsSomething = (r: HeadroomRow): boolean => r.bonuses.length > 0 || r.behindIncome > 0 || r.breach.income > 0;

/**
 * The headroom table as the tools show it: names beside ids, each row with whether it is below my income
 * and (#306, given `estimateOf`) below its opponent's own deploy estimate (`belowOpponentEstimate`, with
 * `opponentEstimate`; absent when that opponent has none) — for a leader my income flags every row. The
 * compact view (#306) lists the rows that protect something first (`protectsSomething`), each part weakest
 * first, so bare 1-army tiles at headroom 0 no longer crowd out the borders that decide the turn.
 * `mayBeTeammate` (the teams unknown, `resolveTeams`' `known: false`): every row says its opponent may be a teammate.
 */
export function headroomView(
  rows: readonly HeadroomRow[],
  map: GameMap,
  myIncome: number,
  full: boolean,
  mayBeTeammate = false,
  estimateOf?: (player: number) => number | undefined,
) {
  const name = namer(map);
  const bonusName = new Map(map.bonuses.map((b) => [b.id, b.name]));
  const shown = full ? rows : [...rows.filter(protectsSomething), ...rows.filter((r) => !protectsSomething(r))].slice(0, HEADROOM_COMPACT);
  return shown.map((r) => ({
    territory: name(r.territory),
    armies: r.armies,
    deploy: r.deploy,
    opponent: r.opponent,
    from: name(r.from),
    ...(r.firstMover ? { needsFirstMove: r.firstMover === 'me' ? ('you' as const) : ('opponent' as const) } : {}),
    belowMyIncome: r.deploy !== null && r.deploy < myIncome,
    ...((est) => (est === undefined ? {} : { opponentEstimate: est, belowOpponentEstimate: r.deploy !== null && r.deploy < est }))(
      estimateOf?.(r.opponent),
    ),
    bonuses: r.bonuses.map((b) => ({ id: b.id, name: bonusName.get(b.id) ?? String(b.id), value: b.value })),
    behind: r.behind.map(name),
    behindIncome: r.behindIncome,
    breach: { territories: r.breach.territories.map(name), income: r.breach.income },
    ...(mayBeTeammate ? { mayBeTeammate: true as const } : {}),
  }));
}

/** The rows `headroomWarnings` spells out; the rest are counted (warapp_check_plan's `headroom` lists them all). */
export const HEADROOM_WARNING_ROWS = 5;

/** A row {@link headroomWarnings} may name: a held bonus's border that falls to a deploy below my income. */
function headroomWarned(r: HeadroomRow, myIncome: number): r is HeadroomRow & { deploy: number } {
  return r.bonuses.length > 0 && r.deploy !== null && r.deploy < myIncome;
}

/**
 * #1065: whether {@link headroomWarnings} will ask for `partners.rowsWithout()` on these rows (a row it may name whose
 * smallest deploy is a partner's), so a caller can make that second table in the plan pool first, and only then.
 */
export function partnerRowsNeeded(rows: readonly HeadroomRow[], myIncome: number, ids: ReadonlySet<number>): boolean {
  return ids.size > 0 && rows.some((r) => headroomWarned(r, myIncome) && ids.has(r.opponent));
}

/**
 * #275 (c): one warning naming the borders of held bonuses that fall to a single deploy below my own income, by id:
 * the worst {@link HEADROOM_WARNING_ROWS} (the smallest deploy first, then the most bonus income at stake, then id)
 * as compact rows, and a count of the rest. A warning, never a refusal. `mayBeTeammate`: the teams are unknown, and
 * the warning says so. (One ~225-character sentence per border before, restating check_plan's rows.)
 */
export function headroomWarnings(
  rows: readonly HeadroomRow[],
  myIncome: number,
  mayBeTeammate = false,
  partners?: HeadroomPartners,
): { warnings: string[]; omittedPartners: number } {
  const stake = (r: HeadroomRow) => r.bonuses.reduce((s, b) => s + b.value, 0);
  const warned = (r: HeadroomRow): r is HeadroomRow & { deploy: number } => headroomWarned(r, myIncome);
  let candidates = rows.filter(warned);
  let omittedPartners = 0;
  // A row whose smallest deploy is a partner's is filtered before the cap: the same border is judged again with every
  // partner's land neutral, and kept (with the threat it then has) only when a player who is no partner still takes it.
  const byPartner = partners ? candidates.filter((r) => partners.ids.has(r.opponent)) : [];
  if (partners && byPartner.length) {
    const without = new Map(partners.rowsWithout().map((r) => [r.territory, r]));
    const replaced = byPartner.flatMap((r) => {
      const alt = without.get(r.territory);
      return alt && warned(alt) && !partners.ids.has(alt.opponent) ? [alt] : [];
    });
    omittedPartners = byPartner.length - replaced.length;
    candidates = [...candidates.filter((r) => !partners.ids.has(r.opponent)), ...replaced];
  }
  const below = candidates.filter(warned).sort((a, b) => a.deploy - b.deploy || stake(b) - stake(a) || a.territory - b.territory);
  if (!below.length) return { warnings: [], omittedPartners };
  const shown = below.slice(0, HEADROOM_WARNING_ROWS).map(
    (r) =>
      `t${r.territory} (bonus${r.bonuses.length === 1 ? '' : 'es'} ${r.bonuses.map((b) => `${b.id} +${b.value}`).join(', ')}) ` +
      `falls to ${r.deploy} by player ${r.opponent} from t${r.from}` +
      `${r.firstMover ? ` if ${r.firstMover === 'me' ? 'you move' : 'it moves'} first` : ''}`,
  );
  const rest = below.length - shown.length;
  return {
    warnings: [
      `#275 headroom: ${below.length} border${below.length === 1 ? '' : 's'} of held bonuses fall${below.length === 1 ? 's' : ''} ` +
        `to a deploy below your income of ${myIncome} after these orders (an estimate is a floor: consider more armies there; ` +
        `warapp_check_plan's \`headroom\` has every row)${mayBeTeammate ? ". A player named may be a teammate: this game's teams could not be read" : ''}. ` +
        `Worst first, territory (bonuses) falls to a deploy of N by the player from its territory: ${shown.join('; ')}` +
        `${rest ? `; and ${rest} more` : ''}.` +
        `${omittedPartners ? ` Left out: ${omittedPartners} whose only such threat is a truce or pact partner or a Diplomacy card's (headroomOmittedPartners).` : ''}`,
    ],
    omittedPartners,
  };
}

/**
 * The players a submit's headroom warning leaves out (refinement from the play session, 2026-12-04: a pact-heavy game
 * listed ~20 rows a preview, mostly partners'): `ids` (GameFeed ids) — partners of an active or in-notice truce or
 * pact, a Diplomacy card in force with me, a Diplomacy 2 ally — and `rowsWithout`, the headroom table again with
 * their land neutral (computed only when a partner's row is below my income).
 */
export interface HeadroomPartners {
  ids: ReadonlySet<number>;
  rowsWithout: () => HeadroomRow[];
}

/** {@link HeadroomPartners.ids}: my active or in-notice truce and pact partners, Diplomacy cards with me, Diplomacy 2 allies. */
export function headroomPartnerIds(
  truces: ReadonlyMap<number, ChatTruce>,
  cards: Pick<CardsInEffect, 'diplomacy'>,
  mod: ModAlliancesRead,
  noticeEnding: ReadonlySet<number> = new Set(),
): Set<number> {
  const ids = new Set<number>();
  for (const [player, truce] of truces) if (truce === 'active' || (truce === 'in-notice' && !noticeEnding.has(player))) ids.add(player);
  for (const d of cards.diplomacy) ids.add(d.player);
  if (mod.status === 'read') for (const a of mod.allies) ids.add(a);
  return ids;
}

/**
 * Partners in notice whose notice ends by next turn (`endsTurn` ≤ turn + 1), with no other agreement still active: they
 * may attack from next turn, so their headroom rows stay in the warning (#880 review). Empty when the turn is unknown.
 */
export function noticeEndingPartners(agreements: readonly Agreement[] | undefined, turn: number | null, players: readonly RelationPlayer[]): Set<number> {
  const ending = new Set<number>();
  const held = new Set<number>();
  if (!Array.isArray(agreements) || turn === null) return ending;
  for (const a of agreements) {
    try {
      if (!a || typeof a.with !== 'number' || a.enforced === true) continue;
      const st = agreementState(a, turn, players);
      if (st.phase === 'active') held.add(a.with);
      else if (st.phase === 'notice' && st.endsTurn !== undefined && st.endsTurn <= turn + 1) ending.add(a.with);
    } catch {
      // Skip what cannot be read.
    }
  }
  for (const id of held) ending.delete(id);
  return ending;
}

/** The opponents' teams for the tripwire and the headroom table, from the players' team fields. */
export function teamsOf(players: readonly { id: number; team?: number | null }[]): Map<number, number> | undefined {
  const m = new Map<number, number>();
  for (const p of players) if (carriesTeam(p.team)) m.set(p.id, p.team);
  return m.size ? m : undefined;
}
