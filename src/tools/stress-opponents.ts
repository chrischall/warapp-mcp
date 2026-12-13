// Who the stress test tries, and with what deploy: the same per-opponent estimates
// warapp_plan_turn works from. Shared by warapp_check_plan and warapp_submit_turn's commander
// check (#274), so both size a reply alike.
import { incomeDetail, planEnemyEstimates, trackGame, trackOpponents, type PlannerSettings } from '../analysis/index.js';
import type { MapGraph } from '../analysis/graph.js';
import type { CardBonusBasis, EnemyDeployEstimate, FogPace, KnownIncome, ReinforcementPlays } from '../analysis/plan/shared.js';
import type { OutlookCalibration } from '../analysis/outlook.js';
import { statedShifts } from '../analysis/plan/estimates.js';
import { neutralizeSeats, staticSeats } from '../analysis/static-seats.js';
import type { TurnBoard } from '../analysis/opponents.js';
import type { BoardState } from '../board.js';
import type { Card } from '../cards.js';
import type { Game, GameMap, Player } from '../normalize.js';
import { carriesTeam } from '../teams.js';
import { boardCardsInEffect, sanctionMyIncome } from './card-effects.js';
import { estimateGameContext } from './estimate-context.js';
import { commerceDeployOf } from './commerce-deploy.js';
import { withLastTurn } from '../seen-deploys.js';

export interface StressOpponentsInput {
  graph: MapGraph;
  map: GameMap;
  game: Game;
  me: Player;
  /**
   * The board the orders are tried on (the award's proven starts in it), and the one war.app showed.
   * A static seat's territories (#270) are read as neutrals here whether or not the caller did.
   */
  board: BoardState;
  seen: BoardState;
  /** Earlier boards (boardHistory), oldest first, and turn − 1's. */
  boards: readonly TurnBoard[];
  previous?: BoardState;
  turn: number | null;
  settings: PlannerSettings;
  hand: readonly Card[];
  info: unknown;
  /** #166: the opponent's opening simulated from the starts the award proved. */
  opening?: ReadonlyMap<number, number>;
  /** #419: the past winners' pace at this turn (`fogPaceFor`), as warapp_plan_turn reads it. */
  mapPace?: FogPace;
  /**
   * #568: past games' tracker estimate ÷ truth per coverage band, as warapp_plan_turn reads it; its damping and #775's
   * lead gate follow the game's format (`estimateGameContext`).
   */
  trackCalibration?: OutlookCalibration;
  /** #427: the Reinforcement plays seen in the turns' orders (`readReinforcementPlays`), as warapp_plan_turn reads them. */
  reinforcementPlays?: ReinforcementPlays;
  /** Overrides every estimate. */
  enemyDeploy?: number;
  /**
   * Whether an opponent's Reinforcement card the clock says it may hold is added to its deploy (`clock`, the
   * default) or left out (`none`, to see which risks rest on a guessed card). Shown apart as `cardBonus` either way.
   */
  assumeCards?: AssumeEnemyCards;
  /** #368/#444: the stated incomes applied (`known_income`): each replaces its player's estimate and scales the others' prior. */
  known?: readonly KnownIncome[];
}

/** check_plan's `assume_enemy_cards`: the clock's card on top of each estimate, or none. */
export type AssumeEnemyCards = 'none' | 'clock';

/**
 * An opponent's deploy for the stress test and its card apart: the estimate (its card on top) under `clock`,
 * the estimate without the card under `none`; `cardBonus` the card's armies, absent with no card.
 */
export function opponentDeploy(
  e: Pick<EnemyDeployEstimate, 'estimate' | 'card'>,
  assume: AssumeEnemyCards,
): { deploy: number; cardBonus?: number; cardBonusBasis?: CardBonusBasis } {
  const card = e.card?.armies ?? 0;
  return {
    deploy: assume === 'none' ? e.estimate - card : e.estimate,
    ...(card > 0 ? { cardBonus: card, ...(e.card?.basis ? { cardBonusBasis: e.card.basis } : {}) } : {}),
  };
}

export function stressOpponents(input: StressOpponentsInput) {
  const { graph, map, game, me, seen, turn, settings, hand, info } = input;
  // #270: a player out of the game whose seat no AI plays deploys and attacks nothing: its
  // territories are neutrals (static armies), and it is tried as no opponent.
  const seats = staticSeats(game.players, game.endRules, me.id);
  const board = neutralizeSeats(input.board, seats);
  const previous = input.previous ? neutralizeSeats(input.previous, seats) : undefined;
  const tracks =
    turn !== null
      ? trackOpponents(graph, [...withLastTurn([...input.boards], info, { ...game, map }, turn), { turn, board: seen }], me.id, settings, trackGame(game.players, game.settings, map, game.endRules))
      : undefined;
  // #253: what the army cap leaves me and what I earn before the cut.
  const incomeOnBoard = incomeDetail(graph, board, me.id, game.settings);
  // #332: in a commerce game, the armies my gold buys (as warapp_plan_turn and warapp_submit_turn have it).
  const commerce = commerceDeployOf(game, me, info, incomeOnBoard.income);
  const income = commerce ? commerce.armies : incomeOnBoard.income;
  // PLAN-TEAMS D3: the cards in effect the decoder is sure of.
  const effect = boardCardsInEffect(game, me, turn, info);
  const sanctioned = sanctionMyIncome(incomeOnBoard.income, effect, { localDeployments: settings.localDeployments === true }).income;
  const estimateIncome = commerce ? commerceDeployOf(game, me, info, sanctioned)!.armies : sanctioned;
  // My income as the planner's standing reads it (the profile's `income` in plan/estimates.ts, which its FFA ranking
  // and leader test use): after the Sanctions on me, with the army cap's cut added back, and without my own
  // Reinforcement card (#427: a one-off deploy, as an opponent's is). The planner's `committed` (#813's sure strikes)
  // is taken off its income and added back, so it cancels and is not read here. In a commerce game `estimateIncome`
  // is armies bought while `capCut` is in territory-income units; the planner adds the two the same way, so the
  // figures agree. #180's leader test compares this with the estimates (tests/estimate-parity.test.ts pins it).
  const capCut = incomeOnBoard.cap ? Math.max(0, Math.floor(incomeOnBoard.cap.uncapped - incomeOnBoard.cap.received)) : 0;
  const earnedIncome = estimateIncome + capCut;
  const previousOrders = previous && turn !== null ? input.boards.find((b) => b.turn === turn - 1)?.orders : undefined;
  const estimateArgs: Parameters<typeof planEnemyEstimates>[0] = {
    graph,
    board,
    me: me.id,
    // The fog prior reads my income after the Sanctions on me (and, in a commerce game, what that gold buys), as
    // warapp_plan_turn's does; `income` below stays the board's, which callers cut themselves.
    income: estimateIncome,
    ...(incomeOnBoard.cap ? { incomeCap: incomeOnBoard.cap } : {}),
    settings,
    ...(previous ? { previousBoard: previous } : {}),
    // #226: my orders on that turn, when this server sent them.
    ...(previousOrders ? { previousOrders } : {}),
    ...(tracks ? { tracks } : {}),
    // The game context warapp_plan_turn's estimates read, from the one builder (estimate-context.ts): the fog prior
    // (#119), the turn (#128), the opening (#166), the pace (#419), the calibration with its damping and lead gate
    // (#568, #775), the opponents' card clock (#164) and the plays seen (#427).
    game: estimateGameContext({
      game,
      turn,
      hand,
      opening: input.opening,
      mapPace: input.mapPace,
      trackCalibration: input.trackCalibration,
      reinforcementPlays: input.reinforcementPlays,
    }),
    turn,
    ...(effect.sanctionsOnOthers.length ? { sanctions: effect.sanctionsOnOthers } : {}),
  };
  const known = input.known?.length && input.enemyDeploy === undefined ? input.known : undefined;
  const { estimates, prior } = planEnemyEstimates({ ...estimateArgs, ...(known ? { known } : {}) });
  // #567: the opponents a known income moved through #444's scale, against the estimates made without it.
  const shifts = known ? statedShifts(planEnemyEstimates(estimateArgs).estimates, estimates, prior) : [];
  const myTeam = carriesTeam(me.team) ? me.team : undefined;
  const teamOf = new Map(game.players.map((p) => [p.id, p.team]));
  const friend = (id: number) => id === me.id || (myTeam !== undefined && teamOf.get(id) === myTeam);
  // Whoever holds a stack on the board can use it, whatever GameFeed says of the player (a booted
  // seat may be an AI): every owner in view, then every other player still in the game. A static
  // seat's territories are neutral on `board` (#270), so it is never among them.
  const onBoard = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' ? [t.owner.playerId] : [])));
  const stillIn = game.players.filter((p) => (p.state ?? 'Playing') === 'Playing').map((p) => p.id);
  const base = settings.baseIncome ?? 0;
  const estimateOf = (id: number) => {
    const e = estimates.find((x) => x.playerId === id);
    return e ? opponentDeploy(e, input.assumeCards ?? 'clock').deploy : base;
  };
  const opponents = [...new Set([...onBoard, ...stillIn])]
    .filter((id) => !friend(id))
    .sort((a, b) => a - b)
    .map((id) => {
      const e = estimates.find((x) => x.playerId === id);
      const sized = e ? opponentDeploy(e, input.assumeCards ?? 'clock') : { deploy: base };
      return {
        id,
        deploy: input.enemyDeploy ?? sized.deploy,
        base: e?.base ?? base,
        ...(e?.card ? { card: e.card.armies } : {}),
        ...(sized.cardBonus !== undefined ? { cardBonus: sized.cardBonus } : {}),
        ...(sized.cardBonusBasis !== undefined ? { cardBonusBasis: sized.cardBonusBasis } : {}),
        ...(e?.sanctioned ? { sanctioned: e.sanctioned } : {}),
      };
    });
  const teams = new Map<number, number>();
  for (const p of game.players) if (carriesTeam(p.team)) teams.set(p.id, p.team);
  const inView = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.armies !== null ? [t.owner.playerId] : [])));
  // #180: in a free-for-all I lead when my income beats every estimate of an opponent in view
  // (two at least; enemy_deploy is a what-if, not the game's standing).
  const rivals = opponents.filter((o) => inView.has(o.id));
  const leader = teams.size === 0 && rivals.length >= 2 && rivals.every((o) => earnedIncome > estimateOf(o.id));
  return { board, seats, tracks, incomeOnBoard, income, earnedIncome, effect, estimates, estimateOf, friend, opponents, teams, inView, leader, commerce, statedShifts: shifts };
}
