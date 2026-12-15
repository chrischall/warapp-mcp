// The plan stress test as a tool: a list of orders (the shape warapp_plan_turn returns and
// warapp_submit_turn takes) is carried out on the live board against the single replies each
// opponent could make with its estimated deploy, and the replies that cost something are
// reported, worst first (src/analysis/stress.ts, on the turn resolver src/analysis/turn-sim.ts).
// Read-only on war.app, and it writes nothing but its verdict to the decision log (#437): not the board cache.
import { planPool } from '../plan-pool.js';
import { myCommanderTerritory } from '../analysis/commander-safety.js';
import { commanderCheckOffThread, commanderUncheckedLine, headroomUncheckedLine, isCommanderUnchecked } from './off-thread.js';
import type { EnvSource } from '@chrischall/mcp-utils';
import { bonusDelayWarning } from '../analysis/bonus-delay.js';
import { armyCapPoolsUncertainty, boardIncome, gameBaseIncome, incomeRules } from '../analysis/player.js';
import type { MapGraph } from '../analysis/graph.js';
import type { GameSettings } from '../normalize.js';
import type { View } from '@chrischall/mcp-utils';
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { stressPlan, StressDodge, StressExposure, StressInput, StressJoint, StressReply } from '../analysis/stress.js';
import { neutralizeSeats, seatTerritories, staticSeats } from '../analysis/static-seats.js';
import { limitLine, type SimEvent, type SimLimit, type SimOrder } from '../analysis/turn-sim.js';
import { profileFormatOf } from '../analysis/opponent-profile.js';
import { handOwners } from './card-advice.js';
import { fogPaceFor, mapMatchOf, trackCalibrationFor } from './past-games.js';
import { sanctionMyIncome } from './card-effects.js';
import { CARD_ORDER_DELAY, CARD_REINFORCEMENT, cardRules, cardTypeByName, cardTypeName, normalizeGuid, readHand, reinforcementArmies, type Card } from '../cards.js';
import { claimedCardUses, claimedCardWarning, teamCardClaims, teamHandLeft, unclaimedFirst } from '../team-cards.js';
import { boardStateFromLive, inGameOf } from '../live.js';
import { commerceAfter, goldLeftOf } from './commerce-deploy.js';
import { teammateOrdersStatus, withTeammateOrders } from '../team-orders.js';
import { teammatesOf } from '../teams.js';
import { bonusTerritories, paidCompletions } from '../analysis/bonuses.js';
import { briefConflicts } from '../analysis/team-brief.js';
import { anyTeammateRead, conflictsView, teammateConflictWarning, teammateOrdersView, teammateUncheckedWarning } from './teammate-orders-view.js';
import { assumedWarning, awardView, loadAward, openingThreat } from './award.js';
import { readLedger } from '../relations-store.js';
import { resolveIntel } from '../analysis/intel.js';
import { buildModOrders, modCheckWarnings, modOrdersGold, withModEffects, modOrderWarnings } from './mod-orders.js';
import { allianceBreakWarnings, alliancesBroken, allyAttackLine, attacksOnAllies, modAllianceWarnings, modProposalWarnings, readModAlliances } from './mod-alliances.js';
import { avoidPlayersArg, avoidTerritoriesArg, checkLandLast, landLastArg, gameIdArg, graphOf, knownIncomeArg, namer, playerNamer, readAnnotations, respond, untrustedDescription, untrustedText, viewArg } from './common.js';
import { lookupMeta } from './hints.js';
import { HEADROOM_COMPACT, headroomView, readTripwires, headroomOffThread, teamsOf, tripwireWarnings, untrustedDeploy } from './survival.js';
import { movingUnits } from './order-options.js';
import { FROZEN_TAB_LINE, loadLiveGame, standInLine, standInOf, type LiveContext } from './live-context.js';
import { playerArg, resolveMe } from './live.js';
import { bonusCosts, bonusCostWarnings, bonusRisks, bonusRiskWarnings } from './bonus-cost.js';
import { mapOf } from './map.js';
import { resolvePlayer, resolveTerritory } from './resolve.js';
import {
  BELOW_PLAN_BASIS,
  boardHistory,
  bordersBelowPlan,
  currentTurn,
  deployIncome,
  truceRelations,
  foePacts,
  friendsOf,
  guardOffWarnings,
  localDeployProblem,
  MAX_OVERRIDE_REASON,
  modsWarning,
  planFirstMover,
  requirePlayingSeat,
  requireTurnPhase,
  submitTurnDefinition,
  turnOrdersArg,
} from './turn.js';
import { resolveTeamsFor } from './team-source.js';
import { callScoped } from './game-refresh.js';
import { OWNER_APPROVES_REFUSAL, prepareSubmit } from './prepare-submit.js';
import { leanPreparedCheck } from './check-lean.js';
import { checkSinceStore } from './check-since.js';
import { ownerApproves } from './game-note.js';
import { MAX_GAME_NOTE_CHARS } from '../game-note-store.js';
import { pactPairs } from '../analysis/pacts.js';
import { plannerSettings } from '../analysis/planner-settings.js';
import { stressOpponents, type StressOpponentsInput } from './stress-opponents.js';
import { readReinforcementPlays } from './estimate-context.js';
import { observedLowWarning } from '../analysis/opponents.js';
import { statedShiftWarning } from '../analysis/plan/estimates.js';
import { thinAttacks, thinCheckLines } from '../analysis/plan/thin-strikes.js';
import { sanctionPercentage } from '../analysis/cards-in-effect.js';

/** #997: my orders the baseline skipped for a Diplomacy card in effect, in one line (order numbers as given). */
export function diplomacyCheckWarning(
  log: readonly SimEvent[],
  me: number,
  diplomacy: readonly { player: number; untilTurn: number }[],
  orderNumber: (index: number) => number,
): string | undefined {
  const blocked = log.filter((e) => e.player === me && e.limitedBy === 'diplomacy');
  if (!blocked.length) return undefined;
  const until = (p: unknown) => diplomacy.find((d) => d.player === p)?.untilTurn;
  const parts = blocked.map((e) => `order ${orderNumber(e.index)} (territory ${e.from} → ${e.to}, player ${String(e.targetOwner)}: Diplomacy, until turn ${until(e.targetOwner) ?? '?'})`);
  return (
    `A Diplomacy card in effect cancels ${blocked.length === 1 ? 'this attack' : 'these attacks'}: ${parts.join('; ')}. The game skips ` +
    `${blocked.length === 1 ? 'it' : 'them'} and the armies stay, so the test ran ${blocked.length === 1 ? 'it' : 'them'} as doing nothing (#997). ` +
    "The card is read by a decoder confirmed live once (#163): check the game's card panel."
  );
}
import { CARD_SANCTIONS, sanctionsPlayed } from './sanctions-played.js';
import type { CommanderAirlift, CommanderSafety } from '../analysis/commander-safety.js';
import { COMMANDER_SIZING, commanderOpponents, defaultFoggedCount, foggedAttackersArg, foggedCommanderOn, foggedCommanderText, myLargestStack } from './commander-check.js';
import { DEFAULT_FOGGED_ATTACKERS, foggedStack } from '../analysis/commander-fog.js';
import { captureCheck, checkPlanLog } from './decision-capture.js';
import type { CardPlayKind } from '../protocol/methods.js';
import { farSummary, opponentScope } from '../analysis/scale.js';
import { territoryCapOverruns } from '../analysis/plan/relations.js';
import { stagingReport, type StagingEntry } from '../analysis/staging.js';
import { clipToPools, poolOverspend } from '../analysis/local-deploy.js';
import { overrideUncertainties } from '../analysis/overrides.js';

const VIEWS = ['compact', 'full'] as const;
const MAX_ENEMY_DEPLOY = 10_000;
/** #791: the order sets `alternatives` may add beside `orders` (two or three in all). */
const MAX_ALTERNATIVES = 2;
/** #791: what a comparison row rests on. */
export const COMPARE_NOTE =
  'Each row is that order set checked alone on the same board, estimates and replies (as warapp_check_plan with it as `orders`); ' +
  'nextIncome is with nobody answering (card armies and Sanctions out), nextIncomeIfWorst less the income the worst reply costs. ' +
  'Check one set alone for its replies, headroom and warnings in full.';
/** #791 item 9: what `staging` rests on, and what it is not. */
export const STAGING_NOTE =
  'Bonuses within two steps after these orders, assuming every capture lands and nothing conceded falls. need: armies ' +
  'to take the members still missing next turn (sized as freeCaptures are, defenders there now); threat: the strongest enemy stacks beside ' +
  'it plus that enemy\'s deploy estimate; fogged: needs unknown. Not a forecast, and no verdict on whether it can be done.';
type TurnOrderInput = z.infer<typeof turnOrdersArg>[number];
/** Replies listed beside the worst one on the compact view; the full view lists the stress test's own maximum. */
const COMPACT_OTHERS = 2;
/** The most territories or bonuses any one list names; the rest are a count. */
const LIST_MAX = 10;
const ORDER_PRIORITY = cardTypeByName('Order Priority');

/**
 * Owner decision 2026-12-05: whether the orders' Order Delay sits above the first move `land_last` names (moves
 * 1-based among `moves`; `delayAt` each Order Delay play's `before`, Infinity when written after every move). A line
 * saying what to change, `undefined` when it is placed above it. Every pair is one of `moves` (checked first).
 */
export function landLastWarning(
  landLast: ReadonlyArray<{ from: number; to: number }>,
  moves: ReadonlyArray<{ from: number; to: number }>,
  delayAt: readonly number[],
  holdsDelay: boolean,
): string | undefined {
  const first = moves.findIndex((m) => landLast.some((l) => l.from === m.from && l.to === m.to)) + 1;
  if (first < 1) return undefined;
  const m = moves[first - 1]!;
  const placed = delayAt.length ? Math.min(...delayAt) : undefined;
  if (placed !== undefined && placed <= first) return undefined;
  const fix = `{ "kind": "card", "card": "Order Delay", "before": ${first} }`;
  if (!holdsDelay && placed === undefined)
    return `land_last names move ${first} (${m.from} → ${m.to}), but you hold no Order Delay: nothing makes it land after the opponents' moves.`;
  return placed === undefined
    ? `land_last names move ${first} (${m.from} → ${m.to}), but the orders play no Order Delay: add ${fix} so it and the later moves land after the opponents'.`
    : `land_last names move ${first} (${m.from} → ${m.to}), but the Order Delay is written ${Number.isFinite(placed) ? `above move ${placed}` : 'after every move'}: set its \`before\` to ${first} (${fix}).`;
}
const BOMB = cardTypeByName('Bomb');
const EMERGENCY_BLOCKADE = cardTypeByName('Emergency Blockade');
const BLOCKADE = cardTypeByName('Blockade');

/** A wall card's `MultiplyAmount` from the settings (`EmergencyBlockadeCard`, `BlockadeCard`), when the game sets one. */
function wallMultiplier(raw: Record<string, unknown> | undefined, key: string): number | undefined {
  const r = raw?.[key];
  if (typeof r !== 'object' || r === null) return undefined;
  const m = Number((r as Record<string, unknown>).MultiplyAmount);
  return Number.isFinite(m) && m > 0 ? m : undefined;
}
/** Card plays that change the board this test does not simulate, each with what the test does instead. */
const UNSIMULATED_CARDS = new Map<number | undefined, (on: string) => string>([
]);

/** #274: the card plays the commander check reads (an Airlift simulated, the others named on its territory). */
const COMMANDER_CARD_KINDS = new Map<number | undefined, CardPlayKind>([
  [cardTypeByName('Airlift'), 'Airlift'],
  [cardTypeByName('Blockade'), 'Blockade'],
  [cardTypeByName('Emergency Blockade'), 'EmergencyBlockade'],
  [cardTypeByName('Gift'), 'Gift'],
]);

/** #808 item 2: an option the game would refuse, by code. */
export type RefusedOption = 'transfer-only' | 'attack-only' | 'percent' | 'commander';
/**
 * #808 item 2: a `compare` row's warnings, short: a code and ids, never the single check's sentences.
 * breaks-truce: attacks a territory a recorded truce covers (warapp_submit_turn refuses it without break_agreement);
 * cap-over: leaves more than an agreed territory cap; avoided: attacks avoid_territories / avoid_players;
 * attacks-ally: a Diplomacy 2 ally (the game skips it); refused: options the game refuses; bait: captures the
 * owner can fail by moving stacks in first (`gather`); claimed-card: cards a teammate already entered;
 * deploy-mismatch: the deploys are not `income`, warapp_submit_turn's figure (#849: the modelled income, or the given
 * `income`, plus the armies of the Reinforcement cards the orders play); ld-pool (#842): Local Deployment — the deploys spend `excess` more
 * outside the held bonuses' pools than may go anywhere, on `territories`, leaving `bonuses`' pools unspent (warapp_submit_turn
 * refuses them, and the row is not safe; `uncertain`: the pools may be off, so it only warns).
 */
export type RowWarning =
  | { code: 'breaks-truce'; territories: number[]; players: number[]; agreements: string[] }
  | { code: 'cap-over' | 'avoided' | 'attacks-ally' | 'bait'; territories: number[] }
  | { code: 'refused'; options: RefusedOption[] }
  | { code: 'claimed-card'; cards: number }
  | { code: 'deploy-mismatch'; deployed: number; income: number }
  | { code: 'ld-pool'; territories: number[]; bonuses: number[]; excess: number; uncertain?: true };

/**
 * #808 item 2: per recorded truce in force, the territories it covers that the orders attack (a move that is not
 * Transfer Only) or Bomb, ascending. A card or mod relation without an agreement is left out (the game enforces it).
 */
export function truceAttacks(
  relations: readonly { player: number; agreement?: string; coveredTheirs: readonly number[] }[],
  moves: readonly { to: number; mode?: string }[],
  bombs: readonly number[] = [],
): { player: number; agreement: string; territories: number[] }[] {
  const hit = [...moves.filter((m) => m.mode !== 'transfer-only').map((m) => m.to), ...bombs];
  return relations.flatMap((r) => {
    if (r.agreement === undefined) return [];
    const covered = new Set(r.coveredTheirs);
    const territories = [...new Set(hit.filter((t) => covered.has(t)))].sort((x, y) => x - y);
    return territories.length ? [{ player: r.player, agreement: r.agreement, territories }] : [];
  });
}

/** What the stress test does not try, said with every answer so "safe" is never read as more. */
export const CHECK_PLAN_NOT_COVERED = [
  'stacks hidden by fog, armies included (see blindBorders and blindCaptures), and opponents with nothing in view (see unseenOpponents)',
  'an opponent that deploys more than the estimate (raise enemy_deploy to test it)',
  'a deploy split over several stacks',
  'two opponents together other than on one of your territories, and two free-for-all opponents together at all unless you lead (see leader)',
  'under Multi-Attack, any chain of attacks but the one most damaging per stack',
  'cards, apart from your own Order Priority, Airlifts, Bombs, Emergency Blockades and Blockades',
] as const;

export function registerCheckPlanTool(server: McpServer, ctx: LiveContext, opts: { env?: EnvSource } = {}): void {
  server.registerTool(
    'warapp_check_plan',
    {
      title: 'Stress-test a planned turn in a war.app game',
      description: untrustedDescription(
        'Stress-test a list of orders for your turn in an in-progress war.app (Warzone) game before you submit it: the ' +
          'orders (warapp_plan_turn\'s `orders`, or your own edit) are carried out on the live board with the turn rules ' +
          '(deploys first, then attacks and transfers interleaved in the move order; kill rates, the guard army, ' +
          'commanders, Local Deployment pools), against the replies each opponent could make with ONE deploy: its whole ' +
          'estimated deploy on one stack and an attack, the same after its stacks beside it move in (`gather`), every ' +
          'stack attacking at once, a stack you attack moving out first (`dodges`), two opponents striking one territory ' +
          'together (teammates, a pact between them, or any two in a free-for-all when you lead: `jointFalls`), and under ' +
          'Multi-Attack each stack\'s most damaging chain. Each reply is tried with you moving first and with the opponent ' +
          'moving first unless a verified first mover says which (`firstMover`, resolved as warapp_plan_turn does; ' +
          'null with `firstMoverWhy`). ' +
          'Decide on the fields, not on the wording of `summary`: `safe` (true, false, or null when no reply could be ' +
          'tried), the `worst` reply and `otherReplies` that cost you something (territories `lost`, captures that fail or ' +
          'are `retaken`, bonuses, income, your commander), `atRisk` (to some single reply: only one happens), `plan` (what ' +
          'your orders do unanswered; `softened`: a failed attack a later order took), `blindBorders` (your territories next ' +
          'to the fog: nothing could be tested; `blindCaptures` for those your orders take), `exposedNextTurn` (taken ' +
          'next turn through the territory in between), `eliminationsFailed`, `headroom` (each border\'s smallest single ' +
          'deploy that takes it, weakest first), `enemyDeploy` (each opponent\'s estimate, `cardBonus` and `sanctionApplied` ' +
          'apart), `commander` (where it ends and the armies it `needs` against every reply, as warapp_submit_turn checks ' +
          'it; `commander.fogged` against unknown opponents the fog may hide, never changing `safe`), `belowPlan` (the ' +
          'borders these orders leave below what the default plan made now leaves standing there, largest shortfall first) ' +
          'and `localDeployment` (deploys the submit would refuse, which make `safe` false). With `staging: true`, ' +
          '`staging` lists bonuses within two steps and what they need (needs, not a verdict). In a free-for-all a truce ' +
          'partner is still tried: a reply that attacks a covered territory is `breaksTruce`, and `safeIfTruceHolds` judges ' +
          'the rest; a Diplomacy 2 ally is such a truce too. An opponent whose estimate one observation broke (see ' +
          'warapp_plan_turn) is tried at the larger of what it implied and your income (`enemyDeploy` source `untrusted`). ' +
          'A Sanctions card in the orders is projected onto next turn (`sanctionsPlayed`). When this server kept your pick ' +
          'list, `award` says what the award of picks showed (the proven starts stand on the board tried) and ' +
          '`award.firstMover` who moves first under a `Cycle` order. `alternatives` compares ' +
          'several order sets in one call. Exact with no luck and straight rounding; otherwise battles are ' +
          `resolved at their expectation and \`exact\` is false. It does not try: ${CHECK_PLAN_NOT_COVERED.join('; ')}. ` +
          'In a game of more than 16 opponents `unseenOpponents` lists those near your land and `scale` sums the rest. ' +
          `Refuses outside a turn phase. ${FROZEN_TAB_LINE} Read-only on ` +
          'war.app; it never submits orders. `prepare_submit: true` (single `orders` only) adds `submit`: warapp_submit_turn\'s own ' +
          'preview and confirmToken for these orders (confirm with warapp_confirm, expect_tool warapp_submit_turn); it only mints the token, and a token is not approval. ' +
          '`since_check` (an earlier answer\'s `checkId`) leaves out what that answer showed.',
      ),
      _meta: lookupMeta(['check my plan', 'stress test my orders', 'what can my opponent do to this turn', 'is this plan safe']),
      annotations: readAnnotations('Stress-test a war.app turn'),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: playerArg,
        orders: turnOrdersArg.describe(
          'The orders to test, in the order you would submit them: deploys and moves by territory id or name (the ' +
            '`orders` array warapp_plan_turn returns). An Order Priority card play makes your first order run before ' +
            "everyone's; an Airlift (`from`, `to`, `armies`) is carried out at its phase — after every deploy, before every " +
            'move: its source loses the armies, its destination gains them, and they cannot move again that turn — so ' +
            'every reply is tried against the board it leaves; other card plays and discards are ignored by the test ' +
            '(a Bomb is carried out at its phase too — after every deploy, its target keeps half its armies, rounded down; an ' +
            'Emergency Blockade before the moves and a Blockade after them turn their territory neutral at its armies × the ' +
            "game's multiplier; a wall whose multiplier the settings do not give is named " +
            'in `warnings` as not simulated; in a team game, a card your teammate has ' +
            "already entered is warned of). A move's options (mode, percent, commander, " +
            'attack_teammates) are carried out as war.app would.',
        ),
        alternatives: z
          .array(turnOrdersArg)
          .min(1)
          .max(MAX_ALTERNATIVES)
          .optional()
          .describe(
            `One or two more order sets (each like \`orders\`) to compare with \`orders\` in this one call (#791): the answer is then ` +
              'only `compare`, one row per set (`orders` first) on the same board, estimates and replies: `safe`, `captures`, ' +
              '`failedAttacks`, `shortOrders` (and `limitedBy`: each order cut short, by id, and why), `deployed`, `worst` (the opponent, kind, territories lost, income and bonuses lost, ' +
              'commander), `harmful`, `atRisk` (counts and the bonuses), `exposedNextTurn` (count), `nextIncome` (unanswered: base, ' +
              'per-territory and every bonus held after the orders), `nextIncomeIfWorst`, `belowPlan` (count) and `warnings`: the ' +
              "single check's warnings as codes with ids (breaks-truce, cap-over, avoided, attacks-ally, refused, bait, claimed-card, " +
              'deploy-mismatch, ld-pool: deploys Local Deployment refuses, which make the row not safe), and `breaksTruce: true` on a set that attacks a territory a recorded truce covers. Only `orders` is ' +
              'kept in the decision log. Without it the answer is exactly the single check.',
          ),
        enemy_deploy: z.coerce
          .number()
          .int()
          .min(0)
          .max(MAX_ENEMY_DEPLOY)
          .optional()
          .describe(
            'Armies every opponent is assumed to deploy this turn. Default, per opponent: the estimate ' +
              'warapp_plan_turn uses (base income plus the bonuses it visibly holds, or its observed or tracked ' +
              'income when larger; in a 1v1 that started even, an opponent bordering the fog at least your own income; while an ' +
              'observation has made its estimate untrusted, the larger of what it implied and your own income). ' +
              'Income in the fog is unseen, so raise it to test a stronger opponent.',
          ),
        known_income: knownIncomeArg,
        income: z.coerce
          .number()
          .int()
          .min(0)
          .max(MAX_ENEMY_DEPLOY)
          .optional()
          .describe(
            'Your own income, as warapp_submit_turn takes it (#849): after war.app refused the modelled total (error 11), ' +
              'the "armies per turn" the game shows, before card plays. The deploy-total check and the Local Deployment ' +
              '"anywhere" pool use it (plus played Reinforcement armies) instead of the model. Opponents: known_income.',
          ),
        fogged_attackers: foggedAttackersArg.describe(
          `With your commander on the board: how many unknown opponents the fog may hide within two moves of where it ends ` +
            `strike it together (default ${DEFAULT_FOGGED_ATTACKERS} in a free-for-all of eight or more players under fog, as warapp_plan_turn; else 0, which skips the test). Each is taken as a player's start ` +
            "(the game's starting armies, else your largest stack) plus a deploy of your income. Reported as `commander.fogged`; " +
            'never changes `safe`.',
        ),
        avoid_territories: avoidTerritoriesArg,
        avoid_players: avoidPlayersArg,
        land_last: landLastArg,
        first_mover: z
          .enum(['me', 'opponent'])
          .optional()
          .describe(
            'Who moves first this turn, when you know (under cyclic move order it alternates every turn). Omit to ' +
              'use the resolved first mover when verified, else try both.',
          ),
        staging: z
          .boolean()
          .optional()
          .describe(
            'true: add `staging` (the bonuses the orders leave within two steps, what each still needs, the threat beside it) ' +
              'and `stagingNote`, to the single check and to each `compare` row (short). Off by default (#808: ~1 KB a call).',
          ),
        assume_enemy_cards: z
          .enum(['none', 'clock'])
          .optional()
          .describe(
            '"clock" (default): each opponent the Reinforcement card clock says may hold a card (one due, none of its plays ' +
              'seen since) deploys that card on top of its estimate; "none": the replies are sized without it. Each ' +
              "`enemyDeploy` entry shows the card apart as `cardBonus`, so run both to see which risks rest on a guessed card.",
          ),
        game_note: z
          .string()
          .max(MAX_GAME_NOTE_CHARS * 4)
          .optional()
          .describe(
            'With prepare_submit only: warapp_submit_turn\'s `game_note`, kept in the prepared submit (its preview shows it) and saved ' +
              'once the orders are sent. Refused without prepare_submit (a check saves nothing).',
          ),
        override_reason: z
          .string()
          .max(MAX_OVERRIDE_REASON)
          .optional()
          .describe(
            "With prepare_submit only: warapp_submit_turn's `override_reason`, kept in the prepared submit, logged once the orders are sent.",
          ),
        override_by: z
          .enum(['hand', 'agent'])
          .optional()
          .describe("With prepare_submit only: warapp_submit_turn's `override_by`, kept in the prepared submit, logged once the orders are sent."),
        prepare_submit: z
          .boolean()
          .optional()
          .describe(
            'true: also return warapp_submit_turn\'s preview of these orders and its confirmToken (`submit`), so the next call ' +
              'can confirm (warapp_confirm with the token and expect_tool). Single `orders` only, never with `alternatives`. Sends nothing; ' +
              'the token is not approval (`submit.approval`). A submit refusal is `submit.refused`; so is any game flagged `owner_approves` ' +
              '(warapp_set_game_note). By default the answer folds its lists and the preview\'s repeated warnings (`folded`, ' +
              '`submit.previewFolded`; the orders and token whole); view "full" has all.',
          ),
        since_check: z
          .string()
          .max(32)
          .optional()
          .describe(
            'The `checkId` of an earlier check of this game this turn whose answer you still have in front of you: fields it ' +
              'already showed are left out and named in `unchanged.fields` (they stand as you read them; `gone`: had then, not ' +
              'now). Pass it on every repeat check, above all on prepare_submit after a check of the same orders. Never an id ' +
              'another agent gave you. An id no longer kept gives the whole answer (`sinceNote`). Not with `alternatives`.',
          ),
        view: viewArg(
          VIEWS,
          `compact (default) gives the verdict, the worst reply and up to ${COMPACT_OTHERS} more; "full" adds every ` +
            'reply listed, each order\'s result unanswered and the rules assumed.',
        ),
      }),
    },
    callScoped(async ({ game_id, player, orders, alternatives, enemy_deploy, known_income, income: givenIncome, fogged_attackers, avoid_territories, avoid_players, land_last, first_mover, assume_enemy_cards, staging: stagingArg, prepare_submit, since_check, game_note, override_reason, override_by, view }, toolCtx: ServerContext) => {
      if (game_note !== undefined && prepare_submit !== true) {
        throw new McpToolError('game_note is saved only with the orders, so it needs prepare_submit: true (a check saves nothing): nothing was checked.', {
          hint: 'Pass prepare_submit: true with it, or keep the note with warapp_set_game_note or warapp_submit_turn\'s game_note.',
        });
      }
      const overrideArgs = [...(override_reason !== undefined ? ['override_reason'] : []), ...(override_by !== undefined ? ['override_by'] : [])];
      if (overrideArgs.length && prepare_submit !== true) {
        throw new McpToolError(`${overrideArgs.join(' and ')} is logged only with the orders, so it needs prepare_submit: true (a check logs nothing): nothing was checked.`, {
          hint: "Pass prepare_submit: true with it, or give it to warapp_submit_turn's own call.",
        });
      }
      // A token for one order set only: refused before anything is read.
      if (prepare_submit === true && alternatives?.length) {
        throw new McpToolError('prepare_submit works with a single `orders` set, never with `alternatives`: nothing was checked.', {
          hint: 'Compare the sets first, then check the chosen one alone with prepare_submit: true.',
        });
      }
      if (since_check !== undefined && alternatives?.length) {
        throw new McpToolError('since_check shortens a single check, never one with `alternatives`: nothing was checked.', {
          hint: 'Leave since_check out to compare sets; pass it when you check one of them alone.',
        });
      }
      const stagingOn = stagingArg === true;
      const feed = await ctx.client.getGame(game_id, { settings: true });
      requireTurnPhase(feed);
      const map = mapOf(feed);
      const seat = await resolveMe(ctx, feed.players, player);
      requirePlayingSeat(feed, seat);
      // The teams: GameFeed's, else the game list's (asked once per game, kept).
      const { game, me, source: teamSource, known: teamsKnown } = await resolveTeamsFor(ctx, feed, seat);
      const turn = currentTurn(game);
      // #386: the avoid targets and stated incomes warapp_record_intel kept, as warapp_plan_turn applies them.
      const intel = resolveIntel(ctx.dataDir ? (await readLedger(ctx.dataDir, game.id, me.id))?.intel : undefined, turn, {
        ...(known_income !== undefined ? { knownIncome: known_income } : {}),
        ...(avoid_territories !== undefined ? { avoidTerritories: avoid_territories } : {}),
        ...(avoid_players !== undefined ? { avoidPlayers: avoid_players } : {}),
      });
      const [{ territories, info }, history] = await Promise.all([loadLiveGame(ctx, game), boardHistory(ctx, game, me, turn)]);
      const graph = graphOf(map);
      // As warapp_plan_turn does (#166): the opponent's starts the award of picks proves stand on
      // the board the orders are tried on; the history and tracks stay what war.app showed.
      const seen = withTeammateOrders(boardStateFromLive(territories, me, game.players), info, me, game.players);
      const award = await loadAward(ctx.dataDir, game, me, seen, turn, { decisionLog: ctx.decisionLog });
      // #270: a player out of the game whose seat no AI plays deploys and attacks nothing: its
      // territories are neutrals here (static armies), and it is tried as no opponent.
      const seats = staticSeats(game.players, game.endRules, me.id);
      const board = neutralizeSeats(award?.board ?? seen, seats);
      const opening = openingThreat(award, game, graph, seen, turn);
      // Live-play #3: who moves first, resolved as warapp_plan_turn resolves it (nothing written). Always reported;
      // the stress test is sized on it only when verified (`knownFirst`), else it tries both orders.
      const mover = await planFirstMover(ctx, {
        game, me, turn, seen, history, award, info, write: false, teamsKnown,
        ...(first_mover !== undefined ? { given: first_mover } : {}),
      });
      const firstMover = mover.firstMover !== undefined && mover.verified ? mover.firstMover : undefined;
      const firstMoverView = mover.view ? { firstMover: mover.view } : { firstMover: null, firstMoverWhy: mover.why ?? 'no source' };
      const settings = plannerSettings(game.settings);
      // #419: the past winners' pace, as warapp_plan_turn reads it (thin evidence's upper bound).
      const mapPace = await fogPaceFor(ctx.dataDir, opts.env, game.settings?.mapId ?? map.id, mapMatchOf(profileFormatOf(game.players), game.settings), turn === null ? null : turn - 1);
      // #568: past games' calibration of the tracked figures, as warapp_plan_turn reads it.
      const trackCalibration = await trackCalibrationFor(ctx.dataDir, opts.env, profileFormatOf(game.players));
      const plays = await readReinforcementPlays(ctx.dataDir, game, me, info, turn);

      const s = game.settings;
      // A team shares one hand (#163): mine and my teammates' cards.
      const hand = readHand(info, handOwners(game, me));
      // G3: the cards my teammates' entered orders already play or discard (V5, unverified live), warned of as
      // warapp_submit_turn does; a card named by its type is taken as one nobody entered when there is one.
      const { claimed } = teamHandLeft(hand, teamCardClaims(seen.teammateOrders, friendsOf(game.players, me)));
      // #956: in a team game, each teammate's entered orders (or why they are unavailable), checked against the orders below.
      const mates = teammatesOf(game.players, me);
      const mateOrders = mates.length ? teammateOrdersStatus(seen.teammateOrders, mates) : undefined;
      // The same per-opponent estimates warapp_plan_turn works from (stress-opponents.ts); an opponent's
      // Reinforcement card the clock adds is on top unless `assume_enemy_cards` is "none".
      const assumeCards = assume_enemy_cards ?? 'clock';
      const so = stressOpponents({
        graph,
        map,
        game,
        me,
        board,
        seen,
        boards: history.boards,
        previous: history.previous?.board,
        turn,
        settings,
        hand,
        info,
        // Every optional input is a plain property, never a conditional spread, so `satisfies` refuses a field
        // stressOpponents does not take (spread properties escape the excess-property check).
        opening,
        mapPace,
        // #568's damping and #775's lead gate follow the format inside stressOpponents, as warapp_plan_turn's.
        trackCalibration,
        // #427: the Reinforcement plays seen, as warapp_plan_turn reads them.
        reinforcementPlays: plays.reinforcementPlays,
        enemyDeploy: enemy_deploy,
        assumeCards,
        // #444: the stated incomes scale the other opponents' prior, as warapp_plan_turn has them.
        known: intel.knownIncome?.length ? intel.knownIncome : undefined,
      } satisfies StressOpponentsInput);
      const { tracks, income, effect, friend, teams, inView, leader, estimates } = so;
      // #275 (b): an opponent whose estimate an observation broke is tried at the larger of what tripped it
      // and my own income (never below its estimate). Read only: warapp_plan_turn keeps the marks.
      const tripTeams = teamsOf(game.players);
      const trip = await readTripwires({
        dataDir: ctx.dataDir,
        gameId: game.id,
        me: me.id,
        turn,
        graph,
        boards: turn !== null ? [...history.boards, { turn, board: seen }] : [],
        settings,
        ...(tripTeams ? { teams: tripTeams } : {}),
        estimates,
        ...(effect.diplomacy.length ? { peace: effect.diplomacy.map((d) => d.player) } : {}),
        ...(teamsKnown ? {} : { teamsKnown: false }),
        gameSettings: game.settings,
        map,
        staticSeats: staticSeats(game.players, game.endRules, me.id),
      });
      const untrustedOf = new Map(trip.tripwires.map((w) => [w.player, untrustedDeploy(w, income)]));
      // #368: an income the caller knows replaces the estimate (a Reinforcement card the clock adds on top),
      // before an untrusted mark; enemy_deploy, a what-if for everyone, wins over both. The commander check
      // below keeps the submit's sizing, so it never calls safe what warapp_submit_turn refuses.
      const knownOf = new Map((enemy_deploy === undefined ? (intel.knownIncome ?? []) : []).map((k) => [k.player, k.income]));
      const opponents = so.opponents.map((o) => {
        const known = knownOf.get(o.id);
        if (known !== undefined) return { ...o, deploy: known + (assumeCards === 'none' ? 0 : (o.card ?? 0)) };
        const untrusted = untrustedOf.get(o.id);
        return enemy_deploy !== undefined || untrusted === undefined ? o : { ...o, deploy: Math.max(untrusted, o.deploy) };
      });

      // B2 T6: the truces in force (the ledger, as warapp_plan_turn reads it). Their partners stay among
      // the opponents tried, so `safe` still means safe against a break; `safeIfTruceHolds` leaves the
      // breaks out. Only in a free-for-all, as the planner honours them: a team game is left out here,
      // and a game with two players still playing (a 1v1, or an FFA down to two) ends every agreement
      // in the ledger (`agreementState`: two-left), so what binds is always one the planner's 'ffa' honours.
      // `income` is the board's, card armies out — the same figure warapp_plan_turn passes.
      // PLAN-TEAMS D3: a Diplomacy card in effect that the decoder is sure of is a truce here in any format
      // (T9: the game enforces it). Its player stays among the opponents too: the decoder is unverified.
      // T9 too: a Diplomacy 2 mod alliance (read only in a game that runs the mod) is a truce the game enforces.
      const resolvedTruces = await truceRelations(ctx, {
        game, me, turn, graph, board: seen, boards: history.boards, myIncome: income, tracks, diplomacy: effect.diplomacy, diplomacyOthers: effect.diplomacyOthers,
      });
      // #680: two opponents at peace by a pact I am not in (reported, a Diplomacy card, a Diplomacy 2 alliance) are
      // tried striking one territory of mine together, as teammates are (counted in `safe` the same way).
      const opponentIds = new Set(opponents.map((o) => o.id));
      const pacts = pactPairs(foePacts(resolvedTruces?.pacts ?? [], game.players, me)).filter(([x, y]) => opponentIds.has(x) && opponentIds.has(y));
      const truces = resolvedTruces?.relations ?? [];
      const modRead = resolvedTruces?.mod;
      const binding = truces.filter(
        (r) =>
          !friend(r.player) &&
          (r.enforced
            ? r.enforcedUntil === undefined || turn === null || turn < r.enforcedUntil
            : teams.size === 0 && (r.state === 'active' || r.state === 'notice') && (r.endsTurn === undefined || turn === null || turn < r.endsTurn)),
      );
      // D3: the deploy total is checked against my income under the Sanctions on me.
      // #332: a commerce game's gold, read from the standing, already carries any Sanctions (war.app pays it).
      const sanction =
        so.commerce?.source === 'standing'
          ? { income, warnings: [] as string[], applied: false }
          : sanctionMyIncome(income, effect, { localDeployments: settings.localDeployments === true });

      /** Everything below depends on the orders: one run per order set (#791: `alternatives` runs it for each). */
      const runOrders = async (orders: TurnOrderInput[], log: boolean) => {
        const deploys: { territoryId: number; armies: number }[] = [];
        const moves: SimOrder[] = [];
        /** Options the game would refuse (#165): the orders are still tried, and the warning says so. */
        const refused = new Set<string>();
        /** #808: the same options by code, for a `compare` row. */
        const refusedCodes = new Set<RefusedOption>();
        const breakInputs = orders.flatMap((o) => (o.kind === 'break_alliance' ? [o.player] : []));
        const breakRead = modRead ?? (breakInputs.length ? await readModAlliances(ctx, game, me) : undefined);
        const allianceBreaks = breakRead ? alliancesBroken(breakRead, game, breakInputs) : [];
        const uses: { card: Card; kind: 'play' | 'discard' }[] = [];
        const useCard = (ref: string, kind: 'play' | 'discard') => {
          const guid = normalizeGuid(ref.trim());
          const type = guid === undefined ? cardTypeByName(ref) : undefined;
          const card = unclaimedFirst(hand, claimed).find(
            (c) => (guid !== undefined ? c.id === guid : c.type === type) && !uses.some((u) => u.card.id === c.id),
          );
          if (card) uses.push({ card, kind });
        };
        let orderPriority = false;
        /** Owner decision 2026-12-05: where each Order Delay play is written (its `before`; none: after every move). */
        const delayAt: number[] = [];
        const sanctionsTargets: number[] = [];
        const airlifts: CommanderAirlift[] = [];
        /** My Bombs' targets: carried out at their phase (30) by the stress test. */
        const bombs: number[] = [];
        /** My Emergency Blockades (phase 37) and Blockades (phase 60): carried out by the stress test with the game's multiplier. */
        const abandons: { target: number; multiplier: number }[] = [];
        const blockades: { target: number; multiplier: number }[] = [];
        const cardTargets: { kind: CardPlayKind; territory: number }[] = [];
        const ignored: string[] = [];
        const unsimulatedCards: string[] = [];
        const friends = friendsOf(game.players, me);
        const mine = new Set(board.territories.flatMap((t) => (t.owner.kind === 'player' && t.owner.playerId === me.id ? [t.territoryId] : [])));
        /** #952: each move's place in the given list (1-based), for the warnings that name an order. */
        const moveOrderNo: number[] = [];
        for (const [oi, o] of orders.entries()) {
          if (o.kind === 'deploy') {
            const t = resolveTerritory(map, o.territory);
            if (!mine.has(t.id)) {
              throw new McpToolError(`${untrustedText(t.name)} (${t.id}) is not yours on the live board, so nothing can be deployed there.`, {
                hint: 'Deploy only on territories you hold; warapp_get_live_board lists them.',
              });
            }
            deploys.push({ territoryId: t.id, armies: o.armies });
          } else if (o.kind === 'move') {
            // As warapp_submit_turn does (#165): attacking teammates needs a teammate.
            if (o.attack_teammates && !friends.size) {
              const [from, to] = [resolveTerritory(map, o.from), resolveTerritory(map, o.to)];
              throw new McpToolError(
                `${untrustedText(from.name)} (${from.id}) → ${untrustedText(to.name)} (${to.id}) sets attack_teammates, but you have no teammates in this game.`,
                { hint: 'Leave attack_teammates out: outside a team game every territory not yours is attacked anyway.' },
              );
            }
            moveOrderNo.push(oi + 1);
            moves.push({
              from: resolveTerritory(map, o.from).id,
              to: resolveTerritory(map, o.to).id,
              armies: o.armies,
              ...(o.mode === 'attack-only' || o.mode === 'transfer-only' ? { mode: o.mode } : {}),
              ...(o.percent ? { byPercent: true } : {}),
              ...(o.commander ? { withCommander: true } : {}),
              ...(o.units ? { withUnits: movingUnits(territories.find((t) => t.territoryId === resolveTerritory(map, o.from).id), inGameOf(me) ?? -1, o.units).map((u) => u.id) } : {}),
              ...(o.attack_teammates ? { attackTeammates: true } : {}),
            });
            const refuse = (code: RefusedOption, text: string) => {
              refused.add(text);
              refusedCodes.add(code);
            };
            if (o.mode === 'transfer-only' && s?.allowTransferOnly !== true) refuse('transfer-only', 'Transfer Only (AllowTransferOnly is off)');
            if (o.mode === 'attack-only' && s?.allowAttackOnly !== true) refuse('attack-only', 'Attack Only (AllowAttackOnly is off)');
            if (o.percent && s?.allowPercentageAttacks !== true) refuse('percent', 'a percentage order (AllowPercentageAttacks is off)');
            if (o.commander && s?.commanders !== true) refuse('commander', 'a commander move (this game has no commanders)');
          } else if (o.kind === 'discard') {
            useCard(o.card, 'discard');
          } else if (o.kind === 'card') {
            useCard(o.card, 'play');
            // By GUID it is looked up in my hand; by type name the name is enough (this is a what-if).
            const guid = normalizeGuid(o.card.trim());
            const type = guid !== undefined ? hand.find((c) => c.id === guid)?.type : cardTypeByName(o.card);
            // Owner request 2026-11-24: a Sanctions play's income change is projected on next turn (below).
            if (type === CARD_SANCTIONS && o.player !== undefined) {
              try {
                sanctionsTargets.push(resolvePlayer(game.players, o.player).id);
              } catch {
                // A player not in the game: warapp_submit_turn refuses it; nothing is projected.
              }
            }
            const unsimulated = type !== undefined ? UNSIMULATED_CARDS.get(type) : undefined;
            if (unsimulated) {
              let on = '';
              try {
                if (o.target !== undefined) on = ` on ${resolveTerritory(map, o.target).id}`;
              } catch {
                // A target not on the map: warapp_submit_turn refuses it; the warning names no territory.
              }
              unsimulatedCards.push(unsimulated(on));
            }
            // #274: the commander check simulates my Airlifts, and names a Blockade or Gift of the commander's
            // territory, as warapp_submit_turn does.
            const kindOf = type !== undefined ? COMMANDER_CARD_KINDS.get(type) : undefined;
            try {
              if (kindOf === 'Airlift' && o.from !== undefined && o.to !== undefined)
                airlifts.push({
                  from: resolveTerritory(map, o.from).id,
                  to: resolveTerritory(map, o.to).id,
                  armies: o.armies ?? 0,
                  ...(o.commander ? { commander: true } : {}),
                });
              else if (kindOf && kindOf !== 'Airlift' && o.target !== undefined) cardTargets.push({ kind: kindOf, territory: resolveTerritory(map, o.target).id });
            } catch {
              // A territory not on the map: warapp_submit_turn refuses it; the check goes without it.
            }
            if (type === CARD_ORDER_DELAY) delayAt.push(o.before ?? Number.POSITIVE_INFINITY);
            if (type !== undefined && type === ORDER_PRIORITY) orderPriority = true;
            else if (type === BOMB) {
              try {
                if (o.target !== undefined) bombs.push(resolveTerritory(map, o.target).id);
              } catch {
                // A target not on the map: warapp_submit_turn refuses it; the test goes without it.
              }
            } else if (type === EMERGENCY_BLOCKADE || type === BLOCKADE) {
              const key = type === BLOCKADE ? 'BlockadeCard' : 'EmergencyBlockadeCard';
              const multiplier = wallMultiplier(game.settings?.raw, key);
              const name = type === BLOCKADE ? 'Blockade' : 'Emergency Blockade';
              try {
                const target = o.target !== undefined ? resolveTerritory(map, o.target).id : undefined;
                if (target !== undefined && multiplier !== undefined) (type === BLOCKADE ? blockades : abandons).push({ target, multiplier });
                else if (target !== undefined)
                  unsimulatedCards.push(`The ${name} on ${target} is not simulated: the game's settings give no multiplier for it.`);
              } catch {
                // A target not on the map: warapp_submit_turn refuses it; the test goes without it.
              }
            } else if (kindOf === 'Airlift') {
              // Owner request 2026-11-24: the stress test carries the Airlift out at its phase (below).
            } else if (type === undefined || cardTypeName(type) !== 'Reinforcement') ignored.push('a card play other than Order Priority, Reinforcement, Airlift, Bomb or a Blockade');
          }
        }
        // Owner decision 2026-12-05: `land_last` names moves of `orders` (refused otherwise); the Order Delay must sit above the first.
        let landLastLine: string | undefined;
        if (log && land_last?.length) {
          checkLandLast(land_last, moves, "the orders' moves");
          landLastLine = landLastWarning(land_last, moves, delayAt, hand.some((c) => c.type === CARD_ORDER_DELAY));
        }

        // #842: Local Deployment, by the check warapp_submit_turn refuses on (poolOverspend, as validateTurn reads it): the
        // pools from the territories I hold at the start and the income. #844 item 6: that income is the submit's own
        // (`deployIncome`: the modelled income plus the armies of the Reinforcement cards the orders play), so a short or
        // long deploy is judged as the submit judges it; #849: a given `income` replaces the model there, as on the
        // submit. Refused, only what the pools allow is tried; when the pools may be off (overridden bonuses, an army cap) the submit only warns, and the deploys are tried as given.
        const given = deploys.reduce((n, d) => n + d.armies, 0);
        const deployedOn = new Map<number, number>();
        for (const d of deploys) deployedOn.set(d.territoryId, (deployedOn.get(d.territoryId) ?? 0) + d.armies);
        const rules = cardRules(game.settings);
        const cardArmies = uses.reduce(
          (n, u) => n + (u.kind === 'play' && u.card.type === CARD_REINFORCEMENT ? (reinforcementArmies(u.card, rules) ?? 0) : 0),
          0,
        );
        // A mod's purchases come out of the gold the deploys are bought with.
        const modOrders = await buildModOrders(ctx, game, orders.filter((o) => o.kind === 'mod'), {
          map, board: territories, me: inGameOf(me) ?? -1, myName: me.name, hand: unclaimedFirst(hand, claimed), used: new Set(uses.map((u) => u.card.id)),
        });
        for (const { card } of modOrders) if (card) uses.push({ card, kind: 'play' });
        // What they put down before this turn's attacks stands in every reply tried.
        const boardNow = withModEffects(board, modOrders, me.id);
        const commerce = commerceAfter(game, so.commerce, modOrdersGold(modOrders, so.commerce));
        const modelledDeploy = commerce ? commerce.armies : sanction.income;
        const submitIncome = deployIncome(modelledDeploy, cardArmies, givenIncome);
        const ld = settings.localDeployments ? poolOverspend(graph, mine, submitIncome, deployedOn) : undefined;
        const ldUncertain = ld
          ? [...overrideUncertainties(game.settings), ...[armyCapPoolsUncertainty(so.incomeOnBoard.cap, true)].filter((r): r is string => r !== undefined)]
          : [];
        const ldRefused = ld !== undefined && !ldUncertain.length;
        const simulatedOn = ld && ldRefused ? clipToPools(deployedOn, ld) : deployedOn;
        if (ld && ldRefused) {
          const order = [...new Set(deploys.map((d) => d.territoryId))];
          deploys.length = 0;
          for (const t of order) if (simulatedOn.get(t)) deploys.push({ territoryId: t, armies: simulatedOn.get(t)! });
        }

        const played = sanctionsPlayed(sanctionsTargets, {
          settings: game.settings,
          me: me.id,
          friends,
          myIncome: sanction.income,
          estimateOf: (p) => so.estimates.find((e) => e.playerId === p)?.estimate,
        });

        // #1048: in the plan pool's worker thread (8 replies, each a simulated turn, plus look-ahead): other calls are answered meanwhile.
        const report = await planPool().run('stressPlan', {
          graph,
          board: boardNow,
          me: me.id,
          deploys,
          moves,
          opponents,
          settings,
          ...(teams.size ? { teams } : {}),
          ...(firstMover !== undefined ? { firstMover } : {}),
          orderPriority,
          ...(airlifts.length ? { airlifts } : {}),
          ...(bombs.length ? { bombs } : {}),
          ...(abandons.length ? { abandons } : {}),
          ...(blockades.length ? { blockades } : {}),
          ...(settings.localDeployments ? { localDeployments: true, baseIncome: gameBaseIncome(settings) } : {}),
          ...(settings.localDeployments && (settings.bonusArmyPer ?? 0) > 0 ? { perTerritoryIncome: true } : {}),
          leader,
          ...(binding.length ? { truces: binding.map((r) => ({ player: r.player, covered: r.coveredMine })) } : {}),
          ...(pacts.length ? { pacts } : {}),
          // #997: my attacks on a player a Diplomacy card with me covers are skipped by the game, so they never read as
          // landing. One way only: that player's replies are still tried (the decoder is confirmed live once, #163).
          ...(effect.diplomacy.length ? { blockedAttacks: effect.diplomacy.map((d) => ({ player: me.id, against: d.player })) } : {}),
        } satisfies StressInput);
        // #274: my commander, by the check warapp_submit_turn refuses on (commander-check.ts): the same
        // opponents, each reply at the larger of its estimate and my income (enemy_deploy only raises it,
        // and so does an untrusted opponent's figure, #275),
        // both move orders whatever first_mover says, my Airlifts simulated.
        // #1065: in the plan pool's worker, as the stress test above.
        // #1066 review: a worker failure is a warning below (only with my commander on the board), never read as safe.
        const checkedRaw = await commanderCheckOffThread({
          graph,
          me: me.id,
          settings,
          so: { ...commanderOpponents(so), board: withModEffects(so.board, modOrders, me.id) },
          income,
          deploys,
          moves,
          orderPriority,
          ...(enemy_deploy !== undefined ? { floor: enemy_deploy } : {}),
          // #275: an untrusted opponent at the figure its tripwire gave it, as the stress test tries it
          // (enemy_deploy aside, the floor stays: never below what warapp_submit_turn tries).
          ...(untrustedOf.size ? { untrusted: untrustedOf } : {}),
          airlifts,
          cardTargets,
        });
        const commanderUnchecked =
          isCommanderUnchecked(checkedRaw) && myCommanderTerritory(board, me.id) !== undefined ? commanderUncheckedLine(checkedRaw) : undefined;
        const checked = isCommanderUnchecked(checkedRaw) ? undefined : checkedRaw;
        const guard = checked?.safety;
        // #791 item 9: the bonuses these orders stage for next turn, on the board they leave unanswered (report only).
        // #808 item 10: only when asked for (`staging: true`), since it costs ~1 KB a call.
        const staging = stagingOn
          ? stagingReport({
              graph,
              after: report.baseline.after,
              me: me.id,
              friends,
              deployOf: (p) => opponents.find((o) => o.id === p)?.deploy ?? 0,
              settings,
            })
          : [];
        // #437: the decision log keeps this check's verdict for the turn (the latest run wins). Writes only the
        // log, never the board cache. A what-if (enemy_deploy or known_income given) is marked so.
        if (turn !== null && log)
          await captureCheck(ctx, game.id, me.id, turn, checkPlanLog(report, { whatIf: enemy_deploy !== undefined || known_income !== undefined }));

        const name = namer(map);
        const playerName = new Map(game.players.map((p) => [p.id, p.name]));
        /** #573: a player in a warning sentence, by name (delimited) and id, as warapp_track_opponents names it. */
        const playerNamed = playerNamer(game.players);
        const who = (id: number) => ({ id, name: playerName.get(id) ?? String(id) });
        const bonusOf = (id: number) => {
          const b = map.bonuses.find((x) => x.id === id);
          return { id, name: b?.name ?? String(id), value: b?.value ?? 0 };
        };
        const needs = (r: StressReply): 'you' | 'opponent' | 'either' =>
          r.firstMover === undefined ? 'either' : r.firstMover === 'me' ? 'you' : 'opponent';
        const signed = (n: number) => `${n >= 0 ? '+' : ''}${n}`;
        /** Ids in a sentence, the first few and then a count. */
        const some = (ids: readonly number[]) => `${ids.slice(0, LIST_MAX).join(', ')}${ids.length > LIST_MAX ? ` and ${ids.length - LIST_MAX} more` : ''}`;
        const capped = (ids: readonly number[]) => ids.slice(0, LIST_MAX).map(name);
        /** One reply in a sentence, by id (the names are in the fields beside it). */
        const sentence = (r: StressReply): string => {
          const act =
            r.kind === 'reinforce'
              ? `deploys ${r.deploy} on territory ${r.deployTo} and holds`
              : r.kind === 'gather'
                ? `${r.deploy > 0 ? `deploys ${r.deploy} on territory ${r.deployTo} and ` : ''}moves ${(r.movedIn ?? [])
                    .map((m) => `${m.armies} in from territory ${m.from}`)
                    .join(' and ')} onto territory ${r.deployTo}`
              : r.kind === 'attack'
                ? `deploys ${r.deploy} on territory ${r.deployTo} and attacks territory ${r.to} with ${r.armies}`
                : r.kind === 'dodge'
                  ? `deploys ${r.deploy} on territory ${r.deployTo} and moves it out first, ${r.armies} into territory ${r.to}`
                  : r.kind === 'chain'
                    ? `deploys ${r.deploy} on territory ${r.deployTo} and attacks on through territories ${r.path!.slice(1).join(' → ')}`
                    : r.kind === 'joint'
                      ? `and player ${r.partner} strike territory ${r.to} together from territories ${r.from} and ${r.partnerDeployTo} (deploying ${r.deploy} and ${r.partnerDeploy})`
                      : `attacks with every stack at once (${r.attacks!.length} attacks), its ${r.deploy} on territory ${r.deployTo}`;
          const when =
            (needs(r) === 'you' ? ', and you move first' : needs(r) === 'opponent' ? `, and ${r.kind === 'joint' ? 'they move' : 'it moves'} first` : '') +
            (r.firstOpponent !== undefined ? `, player ${r.firstOpponent} before the other` : '');
          // With my commander gone everything is: the rest is not listed.
          const cost = r.commanderLost
            ? ['you lose your commander and the game']
            : [
                ...(r.lost.length ? [`you lose territor${r.lost.length === 1 ? 'y' : 'ies'} ${some(r.lost)}`] : []),
                ...(r.bonusesLost.length
                  ? [`bonus${r.bonusesLost.length === 1 ? '' : 'es'} ${r.bonusesLost.slice(0, LIST_MAX).map((b) => `${b.id} (${signed(b.value)})`).join(', ')}`]
                  : []),
                ...(r.capturesFailed.length ? [`your capture of ${some(r.capturesFailed)} fails`] : []),
                ...(r.retaken.length ? [`${some(r.retaken)} is taken straight back`] : []),
                ...(r.eliminationsFailed.length ? [`player ${r.eliminationsFailed.join(', player ')} stays in the game`] : []),
              ];
          return `If player ${r.opponent} ${act}${when}: ${cost.join('; ')}.`;
        };
        const replyView = (r: StressReply) => ({
          text: sentence(r),
          opponent: who(r.opponent),
          kind: r.kind,
          deploy: r.deploy,
          deployTo: name(r.deployTo),
          ...(r.kind === 'attack' || r.kind === 'dodge' || r.kind === 'chain' ? { attack: { from: name(r.from!), to: name(r.to!), armies: r.armies } } : {}),
          // #593 5c: the stacks a gather moved into the target, and what arrived from each.
          ...(r.movedIn ? { movedIn: r.movedIn.map((m) => ({ from: name(m.from), armies: m.armies })) } : {}),
          // #180: a chain's every territory, and a joint strike's second opponent.
          ...(r.path ? { path: r.path.map(name) } : {}),
          ...(r.partner !== undefined
            ? {
                partner: who(r.partner),
                partnerDeploy: r.partnerDeploy,
                partnerDeployTo: name(r.partnerDeployTo!),
                ...(r.firstOpponent !== undefined ? { firstOpponent: who(r.firstOpponent) } : {}),
              }
            : {}),
          // Every stack attacked: only the attacks on what was lost are listed, with the count of all.
          ...(r.attacks && r.kind === 'all-attack'
            ? {
                attacks: r.attacks
                  .filter((a) => r.lost.includes(a.to) || r.retaken.includes(a.to) || r.capturesFailed.includes(a.to))
                  .slice(0, LIST_MAX)
                  .map((a) => ({ from: name(a.from), to: name(a.to) })),
                attacksTried: r.attacks.length,
              }
            : {}),
          needsFirstMove: needs(r),
          // B2 T6: the reply breaks a truce (a partner attacks a territory of yours it covers).
          ...(r.breaksTruce ? { breaksTruce: true } : {}),
          lost: capped(r.lost),
          ...(r.lost.length > LIST_MAX ? { lostMore: r.lost.length - LIST_MAX } : {}),
          capturesFailed: capped(r.capturesFailed),
          retaken: capped(r.retaken),
          bonusesLost: r.bonusesLost.slice(0, LIST_MAX).map((b) => bonusOf(b.id)),
          incomeLost: r.incomeLost,
          commanderLost: r.commanderLost,
          eliminationsFailed: r.eliminationsFailed.map(who),
          armies: { you: r.myArmies, opponent: r.theirArmies },
        });
        /** #180: a dodge in a sentence, by id. */
        const dodgeText = (d: StressDodge): string => {
          const hit = d.strikes.length ? ` Your ${plural(d.strikes.length, 'strike', 'strikes')} on territory ${d.stack} then ${d.strikes.map((x) => x.result).join(', ')}.` : '';
          return d.took
            ? `Player ${d.opponent} can move its ${d.armies} ${plural(d.armies, 'army', 'armies')} on territory ${d.stack}${d.deploy > 0 ? `, plus a deploy of up to ${d.deploy} (its estimate),` : ''} out first into territory ${d.exit} (${d.exitOwner}), ${d.escaped} getting away${d.commander ? ' with its commander' : ''}.${hit}`
            : `Player ${d.opponent} moving its stack on territory ${d.stack} out first into territory ${d.exit} (${d.exitOwner}) fails.${hit}`;
        };
        const dodgeView = (d: StressDodge) => ({
          text: dodgeText(d),
          opponent: who(d.opponent),
          stack: name(d.stack),
          exit: name(d.exit),
          exitOwner: d.exitOwner,
          armies: d.armies,
          deploy: d.deploy,
          sent: d.sent,
          took: d.took,
          escaped: d.escaped,
          commander: d.commander,
          strikes: d.strikes.map((x) => ({ from: name(x.from), result: x.result, sent: x.sent })),
          harmful: d.harmful,
        });
        /** #180: a territory two opponents take together, in a sentence. */
        const jointText = (j: StressJoint): string =>
          `Players ${j.opponents[0]} and ${j.opponents[1]}${j.pact ? ' (at peace by a pact, #680)' : ''} together take territory ${j.territory} (${j.armies} there) with ${j.attackers[0]} from ` +
          `territory ${j.from[0]} and ${j.attackers[1]} from territory ${j.from[1]}: it needs ${j.needs} to hold${
            j.bonusesLost.length ? `, or bonus${j.bonusesLost.length === 1 ? '' : 'es'} ${j.bonusesLost.map((b) => `${b.id} (${signed(b.value)})`).join(', ')} goes with it` : ''
          }.`;
        const jointView = (j: StressJoint) => ({
          text: jointText(j),
          territory: name(j.territory),
          armies: j.armies,
          needs: j.needs,
          opponents: j.opponents.map(who),
          from: j.from.map(name),
          attackers: j.attackers,
          bonusesLost: j.bonusesLost.map((b) => bonusOf(b.id)),
          incomeLost: j.incomeLost,
          ...(j.pact ? { pact: true } : {}),
        });
        /** One exposure in a sentence, by id. */
        const exposure = (e: StressExposure): string =>
          `Next turn player ${e.opponent} can reach territory ${e.territory} (${e.armies} there) with ${e.attackers} from territory ${e.from} ` +
          `by taking territory ${e.via} this turn: it needs ${e.needs} to hold${
            e.bonusesLost.length ? `, or bonus${e.bonusesLost.length === 1 ? '' : 'es'} ${e.bonusesLost.map((b) => `${b.id} (${signed(b.value)})`).join(', ')} goes with it` : ''
          }.`;
        const exposureView = (e: StressExposure) => ({
          text: exposure(e),
          territory: name(e.territory),
          armies: e.armies,
          needs: e.needs,
          attackers: e.attackers,
          from: name(e.from),
          via: name(e.via),
          opponent: who(e.opponent),
          bonusesLost: e.bonusesLost.map((b) => bonusOf(b.id)),
          incomeLost: e.incomeLost,
          ...(e.breaksTruce ? { breaksTruce: true } : {}),
        });
        const orderView = (e: SimEvent) => ({
          order: e.index + 1,
          from: name(e.from),
          to: name(e.to),
          ordered: e.ordered,
          sent: e.sent,
          result: e.result,
          ...(e.reason ? { reason: e.reason } : {}),
          // 9d: what cut it short, as a code and a line by id (report only: the orders are never changed).
          ...limitView(e),
        });
        // A percentage order's count is a percentage: short only when it sent nothing (#165).
        const short = report.baseline.log.filter(
          (e) => e.result === 'skipped' || (moves[e.index]?.byPercent ? e.sent === 0 : e.sent < e.ordered),
        );
        const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
        const nb = report.blindBorders.length;
        const nc = report.blindCaptures.length;
        const takes = `${nc} ${plural(nc, 'territory', 'territories')} your orders take`;
        const blind = nb
          ? ` ${nb} of your territories ${plural(nb, 'borders', 'border')} the fog and ${plural(nb, 'was', 'were')} not tested${nc ? `; so ${plural(nc, 'does', 'do')} ${takes}` : ''}.`
          : nc
            ? ` ${takes} ${plural(nc, 'borders', 'border')} the fog: not tested.`
            : '';
        const inexact = report.exact ? '' : ' Battles are not exact in this game (luck or weighted rounding): each was resolved at its expectation.';
        // #376: an exposure only a truce break reaches is counted apart, after the real ones.
        const reachable = report.exposedNextTurn.filter((x) => !x.breaksTruce);
        const ifBroken = report.exposedNextTurn.length - reachable.length;
        const brokenLine = ifBroken ? ` ${ifBroken} more only if a truce breaks.` : '';
        const ahead = reachable.length
          ? ` Next turn: ${reachable.length} ${plural(reachable.length, 'territory is', 'territories are')} within reach of a stack two steps away if you add nothing (see exposedNextTurn). First: ${exposure(reachable[0]!)}${brokenLine}`
          : ifBroken
            ? ` Next turn: ${ifBroken} ${plural(ifBroken, 'territory is', 'territories are')} within reach of a stack two steps away only if a truce breaks (see exposedNextTurn).`
            : '';
        // #180: stacks you attack that can step out of the way first.
        const escapes = report.dodges.filter((d) => d.took && d.escaped > 0);
        const escapingStacks = new Set(escapes.map((d) => d.stack)).size;
        const dodged = escapingStacks
          ? ` ${escapingStacks} of the stacks you attack can move out first and get away (see dodges).`
          : '';
        // B2 T6: what the verdict is if every truce holds.
        const truceLine =
          report.safeIfTruceHolds === undefined
            ? ''
            : report.safe === false && report.safeIfTruceHolds === true
              ? ` Only a break of a truce costs you something: if every truce holds, nothing tried does (safeIfTruceHolds).`
              : report.safe === false && report.safeIfTruceHolds === null
                ? ' Every reply tried breaks a truce (safeIfTruceHolds is null).'
                : '';
        // The count and `needs` come from one run (the commander check's), so the line never pairs a count
        // the full run found with armies the targeted run says hold.
        const commanderLine = guard ? commanderText(guard, guard.killers) : undefined;
        // Part 5 (mega game): my commander against unknown opponents in the fog striking it together (report only).
        const fogged = guard
          ? foggedCommanderOn({
              graph,
              board,
              me: me.id,
              settings,
              deploys,
              moves,
              count: fogged_attackers ?? defaultFoggedCount(game),
              stack: foggedStack(game.settings?.initialPlayerArmiesPerTerritory, myLargestStack(board, me.id)),
              deploy: income,
            })
          : undefined;
        const summary =
          (ld && ldRefused
            ? `Local Deployment: warapp_submit_turn refuses these deploys (${ld.excess} too many outside the bonus pools); the replies were tried against what the pools allow. `
            : '') +
          (guard && (guard.killers > 0 || guard.lostUnanswered) && commanderLine ? `${commanderLine} ` : '') +
          (fogged && !fogged.safe ? `${foggedCommanderText(fogged)} ` : '') +
          (report.safe === null
            ? `Nothing could be tested this turn: no opposing stack in view touches you.${blind}${ahead}`
            : report.safe
              ? `None of the ${report.considered} ${plural(report.considered, 'reply', 'replies')} tried costs you a territory, a capture or a bonus.${blind}${inexact}${dodged}${ahead}`
              : `${report.harmful} of the ${report.considered} ${plural(report.considered, 'reply', 'replies')} tried ${plural(report.harmful, 'costs', 'cost')} you something. Worst: ${sentence(report.worst!)}${truceLine}${inexact}${dodged}${ahead}`);
        // The orders' own total (#842: before any Local Deployment cut).
        const deployed = given;
        // #275 (a): the smallest single deploy that takes each border of mine after these orders.
        const headroomRun = await headroomOffThread({
          graph,
          board: boardNow,
          me: me.id,
          deploys,
          moves,
          settings,
          ...(teams.size ? { teams } : {}),
          ...(firstMover !== undefined ? { firstMover } : {}),
          orderPriority,
          // #618: the Airlifts land before the moves, as the stress test above carries them out.
          ...(airlifts.length ? { airlifts } : {}),
        });
        // #1066 follow-up: a table the worker could not make is said, never read as no border falling.
        const headroom = headroomRun.rows;
        // #275 pattern 3: each border these orders leave below what the default plan leaves there (one plan per call).
        const belowPlan = await bordersBelowPlan(ctx, { game, map, me, turn, territories, info, history, teamsKnown, given: { deploys, moves }, ...(opts.env ? { env: opts.env } : {}) });
        // #375: an order into a territory to avoid, or one an avoided player holds.
        const avoidT = new Set((intel.avoidTerritories ?? []).map((t) => resolveTerritory(map, t).id));
        const avoidP = new Set(intel.avoidPlayers ?? []);
        const ownerOf = (id: number) => {
          const o = board.territories.find((t) => t.territoryId === id)?.owner;
          return o?.kind === 'player' ? o.playerId : undefined;
        };
        // A Diplomacy 2 ally's territory (owner at the start of the turn): the game skips the attack, its armies sit idle.
        const allyHits = modRead ? attacksOnAllies(modRead, moves, ownerOf) : [];
        const avoidedHits = [...new Set(moves.map((m) => m.to))].filter(
          (to) => !mine.has(to) && (avoidT.has(to) || avoidP.has(ownerOf(to) ?? Number.NaN)),
        );
        // A territory cap I promised a truce partner, which these orders go over (armies moved off are taken to leave).
        const capOver = territoryCapOverruns(binding, {
          mine,
          armiesOf: (t) => board.territories.find((x) => x.territoryId === t)?.armies ?? 0,
          deploys,
          moves,
        });
        // #808 item 2: an attack (or a Bomb) of mine on a territory a recorded truce covers: warapp_submit_turn refuses it
        // unless break_agreement is true. The ledger's agreements only; a Diplomacy card or a Diplomacy 2 alliance is the
        // game's to enforce (the ally line below).
        const truceHits = truceAttacks(binding, moves, bombs);
        // #970: an attack on a thin-read opponent's territory (frontier coverage under 0.4), sized for what the fog may
        // hide, as the planner sizes it. Not under enemy_deploy (a what-if for everyone), nor for a known income.
        const thinHits =
          enemy_deploy === undefined
            ? thinAttacks({ graph, board, mine, moves, estimates: estimates.filter((e) => !knownOf.has(e.playerId)), settings, friend })
            : [];
        const claimedUses = claimedCardUses(uses, claimed);
        // #956: these orders against my teammates' entered orders — `null` when none were read (unknown, never "none").
        const mateConflicts =
          mateOrders && anyTeammateRead(mateOrders)
            ? briefConflicts({
                g: graph,
                board: seen,
                me: me.id,
                allies: friends,
                moves: moves.flatMap((m, i) => {
                  const o = seen.territories.find((t) => t.territoryId === m.to)?.owner;
                  if (m.mode === 'transfer-only' || mine.has(m.to) || (o?.kind === 'player' && friends.has(o.playerId))) return [];
                  const armies = m.byPercent ? (report.baseline.log.find((e) => e.index === i)?.sent ?? 0) : m.armies;
                  return [{ kind: 'attack' as const, to: m.to, armies }];
                }),
                bonusesCompleted: paidCompletions(
                  graph,
                  report.baseline.heldBonuses.filter((b) => !bonusTerritories(graph, b).every((t) => mine.has(t))),
                ),
              })
            : null;
        const mateConflictLine = mateConflicts ? teammateConflictWarning(mateConflicts) : undefined;
        // An unread teammate's conflicts are unknown, never "none" (play-session review of #956).
        const mateUncheckedLine = mateOrders ? teammateUncheckedWarning(mateOrders) : undefined;
        // #849 item 2: against the submit's own figure (card armies in; a given `income` for the model).
        const deployMismatch = deployed !== submitIncome && !(so.commerce && deployed < submitIncome);
        // #593 5c: a capture its owner can fail by moving its stacks beside it in first (the stress test's `gather`).
        const bait = [...new Set(report.replies.filter((r) => r.kind === 'gather').flatMap((r) => [...r.capturesFailed, ...r.retaken]))].sort(
          (x, y) => x - y,
        );
        const rowWarnings: RowWarning[] = [
          ...truceHits.map((t) => ({ code: 'breaks-truce' as const, territories: t.territories, players: [t.player], agreements: [t.agreement] })),
          ...(capOver.length ? [{ code: 'cap-over' as const, territories: [...new Set(capOver.map((c) => c.territory))].sort((x, y) => x - y) }] : []),
          ...(avoidedHits.length ? [{ code: 'avoided' as const, territories: [...avoidedHits].sort((x, y) => x - y) }] : []),
          ...(allyHits.length ? [{ code: 'attacks-ally' as const, territories: [...new Set(allyHits.map((a) => a.to))].sort((x, y) => x - y) }] : []),
          ...(refusedCodes.size ? [{ code: 'refused' as const, options: [...refusedCodes] }] : []),
          ...(bait.length ? [{ code: 'bait' as const, territories: bait }] : []),
          ...(claimedUses.length ? [{ code: 'claimed-card' as const, cards: claimedUses.length }] : []),
          ...(deployMismatch ? [{ code: 'deploy-mismatch' as const, deployed, income: submitIncome }] : []),
          ...(ld
            ? [
                {
                  code: 'ld-pool' as const,
                  territories: ld.territories.map((t) => t.territoryId),
                  bonuses: ld.short.map((p) => p.bonusId),
                  excess: ld.excess,
                  ...(ldRefused ? {} : { uncertain: true as const }),
                },
              ]
            : []),
        ];
        const cut = ld ? ld.territories.filter((t) => (simulatedOn.get(t.territoryId) ?? 0) !== t.deployed) : [];
        const ldLine = !ld
          ? undefined
          : ldRefused
            ? `${localDeployProblem(ld, false)} warapp_submit_turn refuses them; the test tried only what the pools allow: ` +
              `${cut.map((t) => `${simulatedOn.get(t.territoryId) ?? 0} on ${t.territoryId}`).join(', ')}.`
            : `${localDeployProblem(ld, false)} The modelled pools may be off (${ldUncertain.join(' ')}), so warapp_submit_turn only ` +
              'warns of it; the test tried the deploys as given.';
        const modChecked = await modCheckWarnings(ctx, game, {
          board: territories,
          me: inGameOf(me) ?? -1,
          moves,
          income: sanction.income,
          ...goldLeftOf(commerce, given - cardArmies),
        });
        const warnings = [
          // #842: a deploy warapp_submit_turn refuses is the first thing said.
          ...(ldLine ? [ldLine] : []),
          ...(commanderUnchecked ? [commanderUnchecked] : []),
          ...(headroomRun.unchecked ? [headroomUncheckedLine(headroomRun.unchecked)] : []),
          // The owner, 2026-11-17: while an older build stands in for a client this server cannot read, say so first.
          ...[standInLine(standInOf(ctx))].filter((w): w is string => w !== undefined),
          ...intel.warnings,
          ...(landLastLine ? [landLastLine] : []),
          ...capOver.map(
            (c) =>
              `These orders leave ${c.armies} on ${name(c.territory).name} (#${c.territory}), above the cap of ${c.max} you agreed with player ${c.player}${c.agreement ? ` (agreement ${c.agreement})` : ''}: deploy or move less there, or record the cap lifted (caps_remove) once the partner agrees.`,
          ),
          ...truceHits.map(
            (t) =>
              `These orders attack ${t.territories.join(', ')}, which your truce with player ${t.player} (agreement ${t.agreement}) covers: ` +
              'that breaks it, and warapp_submit_turn refuses it unless break_agreement is true (or partner_approved, when the partner agreed).',
          ),
          // #999: a small strike (a known amount of at most 3 armies or a tenth of my income) gets no line of its own.
          ...thinCheckLines(thinHits, income, (t) => `${name(t).name} (#${t})`),
          ...(avoidedHits.length
            ? [`These orders attack ${avoidedHits.map((t) => name(t)).join(', ')}, which you asked to avoid (avoid_territories / avoid_players).`]
            : []),
          ...(allyHits.length
            ? [
                `These orders attack a ${allyHits[0]!.mod} ally — ${allyHits.map((a) => allyAttackLine(a, (t) => name(t).name)).join('; ')}: ` +
                  'the game skips each such attack and its armies sit idle this turn (warapp_submit_turn refuses it unless attack_ally is true).',
              ]
            : []),
          ...(modRead ? modAllianceWarnings(modRead) : []),
          ...(modRead ? modProposalWarnings(modRead, game, moves, ownerOf, (t) => name(t).name) : []),
          ...(breakRead ? allianceBreakWarnings(breakRead, allianceBreaks) : []),
          ...modOrderWarnings(modOrders),
          ...modChecked,
          ...(mateConflictLine ? [mateConflictLine] : []),
          ...(mateUncheckedLine ? [mateUncheckedLine] : []),
          // #275 (b): an untrusted estimate is the first thing said (not under an explicit enemy_deploy).
          ...(enemy_deploy === undefined ? tripwireWarnings(trip.tripwires, (w) => untrustedOf.get(w.player) ?? untrustedDeploy(w, income), (p) => estimates.find((x) => x.playerId === p)?.estimate) : []),
          // #567: a known income that moved another opponent's estimate through #444's scale, by how much.
          ...[statedShiftWarning(so.statedShifts, playerNamed)].filter((w): w is string => w !== null),
          // #567: an opponent tried at an income its tracker holds below what a turn surely read (not one given known_income).
          ...(enemy_deploy === undefined
            ? (tracks ?? [])
                .filter((t) => t.observedLow && t.income !== null && !knownOf.has(t.playerId) && inView.has(t.playerId))
                .map((t) => observedLowWarning(playerNamed(t.playerId), t.income!, t.observedLow!, t.incomeMethod))
            : []),
          ...(award ? assumedWarning(award) : []),
          // #270: the static seats whose territories the test read as neutrals.
          ...[...seatTerritories(award?.board ?? seen, seats)]
            .sort((a, b) => a[0] - b[0])
            .map(
              ([p, n]) =>
                `Player ${p} is out (${seats.get(p)}) and no AI plays its seat: its ${n} territor${n === 1 ? 'y was' : 'ies were'} tried as neutrals, and it makes no reply.`,
            ),
          ...modsWarning(game.settings),
          // As plan/submit do (#165); a percentage order counts what it sent unanswered.
          ...guardOffWarnings(
            graph,
            map,
            board,
            me.id,
            friends,
            game.settings,
            deploys,
            moves.map((m, i) => ({
              from: m.from,
              to: m.to,
              armies: m.byPercent ? (report.baseline.log.find((e) => e.index === i)?.sent ?? 0) : m.armies,
            })),
            airlifts,
          ),
          ...(refused.size
            ? [`These orders use ${[...refused].join(', ')}: war.app would refuse them in this game, and warapp_submit_turn does; the test ran them anyway.`]
            : []),
          ...sanction.warnings,
          ...played.warnings,
          // #505: orders that delay the nearest bonus say by how many turns (advice only).
          ...[bonusDelayWarning(belowPlan?.bonusDelay)].filter((w): w is string => w !== undefined),
          ...effect.unsure,
          // #997: each of my attacks a Diplomacy card cancels, by id.
          ...[diplomacyCheckWarning(report.baseline.log, me.id, effect.diplomacy, (i) => moveOrderNo[i] ?? i + 1)].filter((w): w is string => w !== undefined),
          ...[claimedCardWarning(claimedUses)].filter((w): w is string => w !== undefined),
          ...unsimulatedCards,
          // #952: a bonus worth 0 or less these orders complete (report only; the game's values, overrides applied).
          ...bonusCostWarnings(
            bonusCosts({ graph, board, me: me.id, after: report.baseline.after, log: report.baseline.log, orderNumber: (i) => moveOrderNo[i] ?? i + 1 }),
          ),
          // An attack that run scores as failing, which would complete one if it landed.
          ...bonusRiskWarnings(
            bonusRisks({ graph, board, me: me.id, after: report.baseline.after, moves, orderNumber: (i) => moveOrderNo[i] ?? i + 1 }),
          ),
          // #332: in a commerce game a smaller deploy saves gold, so only a larger one is worth a line.
          ...(deployMismatch
            ? [
                `The orders deploy ${deployed} and your income is ${submitIncome}${incomeBasis(givenIncome, modelledDeploy, cardArmies)}: the test used the orders as given (a Reinforcement card played adds to the income; otherwise war.app refuses a wrong total).`,
              ]
            : []),
        ];
        const atRiskList = <T>(rows: readonly T[]) => rows.slice(0, LIST_MAX);

        // Scale: a large game (more than LARGE_GAME_OPPONENTS opponents) lists only the opponents near my land and
        // sums the rest in `scale`; every other game is unchanged.
        const scope = opponentScope(graph, seen, me.id, opponents.map((o) => o.id));
        const inScope = (p: number) => !scope.large || scope.near.includes(p);
        const build = (rung: View) => ({
          ...(scope.large
            ? {
                scale: {
                  opponents: scope.near.length + scope.far.length,
                  near: scope.near.length,
                  far: farSummary(scope.far, (p) => opponents.find((o) => o.id === p)?.deploy),
                },
              }
            : {}),
          game: { id: game.id, name: game.name ?? null, turn },
          player: { id: me.id, name: me.name },
          // #842: deploys warapp_submit_turn refuses are never safe (`localDeployment` says why).
          safe: ldRefused ? false : report.safe,
          // B2 T6: with a truce in force, the verdict over the replies that break none (absent with no truce).
          ...(report.safeIfTruceHolds !== undefined
            ? {
                safeIfTruceHolds: report.safeIfTruceHolds,
                truces: binding.map((r) => ({
                  player: who(r.player),
                  ...(r.agreement ? { agreement: r.agreement } : {}),
                  ...(r.card ? { card: r.card } : {}),
                  ...(r.enforced ? { enforced: true, ...(r.enforcedUntil !== undefined ? { enforcedUntil: r.enforcedUntil } : {}), verified: false } : {}),
                  state: r.state,
                  covered: r.coveredMine.length,
                })),
              }
            : {}),
          summary,
          // Partner-approved truce exceptions on this turn: normal targets (mine), or open to the partner (theirs).
          ...(binding.some((r) => r.exceptions?.length)
            ? {
                relations: binding
                  .filter((r) => r.exceptions?.length)
                  .map((r) => ({
                    player: who(r.player),
                    ...(r.agreement ? { agreement: r.agreement } : {}),
                    exceptions: r.exceptions!.map((e) => ({ direction: e.direction, territories: e.territories.map(name) })),
                  })),
              }
            : {}),
          exact: report.exact,
          // Where the teams came from (GameFeed, else the game list), in a team game only.
          ...(teamSource !== 'none' ? { teamSource } : {}),
          // #956: each teammate's entered orders (or `unavailable` with the reason) and these orders' conflicts with
          // them (`null`: none read, so unknown). Team games only.
          ...(mateOrders
            ? {
                teammateOrders: teammateOrdersView(mateOrders, name, (id) => ({ id, name: untrustedText(playerName.get(id) ?? String(id)) })),
                teammateConflicts: mateConflicts
                  ? conflictsView(mateConflicts, name, (id) => ({ ...bonusOf(id) }), (id) => ({ id, name: untrustedText(playerName.get(id) ?? String(id)) }))
                  : null,
              }
            : {}),
          ...firstMoverView,
          // #166: what the award of picks showed, the move order it implies included (absent with no pick list kept).
          ...(award ? { award: awardView(award, game, turn, name) } : {}),
          orderPriority,
          // #277: what I may deploy this turn, after any Sanctions on me (as warapp_plan_turn reports it).
          income: sanction.income,
          // #849 item 1: my own income as given (war.app's figure), which the deploy checks used instead of the model.
          ...(givenIncome !== undefined ? { incomeGiven: givenIncome } : {}),
          // Owner request 2026-11-24: the Sanctions these orders play, with the income they change next turn.
          ...(played.entries.length ? { sanctionsPlayed: played.entries } : {}),
          deployed,
          warnings,
          // #842: the deploys Local Deployment's pools refuse (absent when they are allowed).
          ...(ld
            ? {
                localDeployment: {
                  refused: ldRefused,
                  excess: ld.excess,
                  anywhere: ld.anywhere,
                  territories: ld.territories.map((t) => ({
                    territory: t.territoryId,
                    deployed: t.deployed,
                    simulated: simulatedOn.get(t.territoryId) ?? 0,
                    pools: t.bonuses.map((b) => b.bonusId),
                  })),
                  pools: ld.short.map((p) => ({ bonus: p.bonusId, earned: p.value, deployed: p.used })),
                },
              }
            : {}),
          // #386: the intel warapp_record_intel kept and what this check did with it (absent when none is kept).
          ...(intel.report ? { intel: intel.report } : {}),
          // Only an opponent with a stack in view can be given a reply; the others are named apart.
          enemyDeploy: opponents
            .filter((o) => inView.has(o.id))
            .map((o) => ({
              player: { id: o.id, name: playerName.get(o.id) ?? String(o.id) },
              deploy: o.deploy,
              source: enemy_deploy !== undefined ? 'enemy_deploy' : knownOf.has(o.id) ? 'known_income' : untrustedOf.has(o.id) ? 'untrusted' : 'estimate',
              // The Reinforcement card the clock says it may hold, apart: in `deploy` under assume_enemy_cards "clock" only.
              ...(o.cardBonus !== undefined && enemy_deploy === undefined
                ? { cardBonus: o.cardBonus, ...(o.cardBonusBasis !== undefined ? { cardBonusBasis: o.cardBonusBasis } : {}) }
                : {}),
              // Sanctions on it: its estimate's income before and after the cut (the card left out).
              ...(o.sanctioned?.applied && o.sanctioned.after !== undefined
                ? { sanctionApplied: { player: o.id, percentage: sanctionPercentage(o.sanctioned.percentages), before: o.sanctioned.before, after: o.sanctioned.after } }
                : {}),
              // #567: the uncapped low end its tracker read above the income it holds (reported only).
              ...(() => {
                const t = tracks?.find((x) => x.playerId === o.id);
                return t?.observedLow && enemy_deploy === undefined && !knownOf.has(o.id) ? { observedLow: t.observedLow } : {};
              })(),
              // #567: its estimate without the known incomes that scaled its fog prior (#444).
              ...(() => {
                const sh = so.statedShifts.find((x) => x.player === o.id);
                return sh ? { statedScaled: { was: sh.was, by: sh.by.map((b) => b.id) } } : {};
              })(),
            })),
          // Whether the replies carry the card the clock adds (default "clock").
          assumeEnemyCards: assumeCards,
          // #180: in a free-for-all, whether you lead (any two opponents are then tried together).
          leader,
          unseenOpponents: opponents.filter((o) => !inView.has(o.id) && inScope(o.id)).map((o) => ({ id: o.id, name: playerName.get(o.id) ?? String(o.id) })),
          ...(scope.large ? { unseenOpponentsMore: opponents.filter((o) => !inView.has(o.id) && !inScope(o.id)).length } : {}),
          plan: {
            captures: report.baseline.captured.map(name),
            failedAttacks: report.baseline.failed.map(name),
            // Failed attacks on a territory a later order of mine took: softeners, not failures.
            softened: report.baseline.softened.map(name),
            // Orders that sent fewer armies than ordered, or none: a typo, or armies that are not there.
            shortOrders: short.map(orderView),
            ...(rung === 'full' ? { orders: report.baseline.log.map(orderView), bonusesHeld: report.baseline.heldBonuses.map(bonusOf) } : {}),
          },
          worst: report.worst ? replyView(report.worst) : null,
          // The next most damaging replies (the worst one is above, not repeated here).
          otherReplies: report.replies.slice(1, rung === 'full' ? report.replies.length : 1 + COMPACT_OTHERS).map(replyView),
          harmful: report.harmful,
          considered: report.considered,
          atRisk: {
            commander: report.atRisk.commander,
            territories: atRiskList(report.atRisk.territories).map((t) => ({ territory: name(t.id), replies: t.replies })),
            ...(report.atRisk.territories.length > LIST_MAX ? { territoriesMore: report.atRisk.territories.length - LIST_MAX } : {}),
            captures: atRiskList(report.atRisk.captures).map((t) => ({ territory: name(t.id), replies: t.replies })),
            ...(report.atRisk.captures.length > LIST_MAX ? { capturesMore: report.atRisk.captures.length - LIST_MAX } : {}),
            bonuses: atRiskList(report.atRisk.bonuses).map((b) => ({ ...bonusOf(b.id), replies: b.replies })),
            ...(report.atRisk.bonuses.length > LIST_MAX ? { bonusesMore: report.atRisk.bonuses.length - LIST_MAX } : {}),
          },
          // #180: each stack you attack moving out first (compact: those that get away), and
          // territories two opponents take together.
          dodges: (rung === 'full' ? report.dodges : escapes).slice(0, LIST_MAX).map(dodgeView),
          // #274: my commander (only when it is on the board): where it ends up, the armies there and what holds it.
          ...(guard
            ? {
                commander: {
                  text: commanderLine!,
                  territory: name(guard.territory),
                  armies: guard.armies,
                  needs: guard.needs,
                  replies: guard.killers,
                  distance: guard.distance,
                  // The deploy the worst reply was sized at: as warapp_submit_turn sizes it.
                  replyDeploy: checked!.replyDeploy,
                  sizing: COMMANDER_SIZING,
                  // A Blockade or Gift of its territory, which the check does not simulate (the submit refuses it).
                  ...(checked!.cards ? { cards: checked!.cards } : {}),
                  // Part 5: against unknown opponents the fog may hide within two moves, striking together.
                  ...(fogged
                    ? {
                        fogged: {
                          text: foggedCommanderText(fogged),
                          safe: fogged.safe,
                          needs: fogged.needs,
                          armies: fogged.armies,
                          attackers: fogged.attackers,
                          from: fogged.from.map((f) => ({ territory: name(f.territory), ...(f.via !== undefined ? { via: name(f.via) } : {}), armies: f.armies })),
                          stack: fogged.stack,
                          deploy: fogged.deploy,
                        },
                      }
                    : {}),
                },
              }
            : {}),
          jointFalls: report.jointFalls.slice(0, LIST_MAX).map(jointView),
          ...(report.jointFalls.length > LIST_MAX ? { jointFallsMore: report.jointFalls.length - LIST_MAX } : {}),
          // #275 (a): each border's headroom, the weakest first (compact: the first few).
          headroom: headroomView(headroom, map, income, rung === 'full', !teamsKnown, (p) => estimates.find((e) => e.playerId === p)?.estimate),
          ...(rung !== 'full' && headroom.length > HEADROOM_COMPACT ? { headroomMore: headroom.length - HEADROOM_COMPACT } : {}),
          // #275 pattern 3: absent when the default plan could not be made.
          ...(belowPlan
            ? {
                belowPlan: belowPlan.rows
                  .slice(0, LIST_MAX)
                  .map((r) => ({ territory: name(r.territory), planLeaves: r.planLeaves, left: r.left, short: r.short })),
                ...(belowPlan.rows.length > LIST_MAX ? { belowPlanMore: belowPlan.rows.length - LIST_MAX } : {}),
                belowPlanAgainst: belowPlan.against,
                ...(belowPlan.bonusDelay
                  ? {
                      bonusDelay: {
                        bonus: belowPlan.bonusDelay.bonus,
                        bonusId: belowPlan.bonusDelay.bonusId,
                        dropped: belowPlan.bonusDelay.dropped.map((t) => name(t)),
                        // #927 review: the bonus the dropped captures advance, beside them.
                        nearest: { id: belowPlan.bonusDelay.nearestId, name: untrustedText(belowPlan.bonusDelay.nearest) },
                        plannedTurn: belowPlan.bonusDelay.plannedTurn,
                        givenTurn: belowPlan.bonusDelay.givenTurn,
                        // #505: every bonus whose finish the orders move (named; map names are untrusted), and the net by the horizon.
                        delays: belowPlan.bonusDelay.delays.map((s) => ({ ...s, bonus: untrustedText(s.bonus) })),
                        gains: belowPlan.bonusDelay.gains.map((s) => ({ ...s, bonus: untrustedText(s.bonus) })),
                        net: belowPlan.bonusDelay.net,
                        horizon: belowPlan.bonusDelay.horizon,
                      },
                    }
                  : {}),
                ...(rung === 'full' ? { belowPlanBasis: BELOW_PLAN_BASIS } : {}),
              }
            : {}),
          blindBorders: report.blindBorders.map(name),
          // Territories the orders take beside the fog: nothing there was tested either.
          blindCaptures: report.blindCaptures.map(name),
          // One turn ahead (#156): what the orders leave within reach of a stack two steps away.
          exposedNextTurn: report.exposedNextTurn.slice(0, LIST_MAX).map(exposureView),
          ...(report.exposedNextTurn.length > LIST_MAX ? { exposedMore: report.exposedNextTurn.length - LIST_MAX } : {}),
          // #791 item 9: what the orders stage for next turn (absent when no bonus is within two steps).
          ...(staging.length ? { staging: staging.map((e) => stagingView(e, bonusOf)), stagingNote: STAGING_NOTE } : {}),
          notCovered: [...CHECK_PLAN_NOT_COVERED, ...new Set(ignored)],
          ...(rung === 'full' ? { assumptions: report.assumptions } : {}),
        });
        return {
          build,
          row: compareRow({
            report,
            belowPlan,
            guard,
            deployed,
            nextIncome: nextIncomeAfter(graph, game.settings, mine, report, [...abandons, ...blockades]),
            name,
            bonusOf,
            staging,
            warnings: rowWarnings,
          }),
        };
      };
      const main = await runOrders(orders, true);
      if (!alternatives?.length) {
        const def = prepare_submit === true ? submitTurnDefinition(ctx) : undefined;
        // The owner approves this game's turns: no token is minted here; he sees submit_turn's own preview.
        const ownerOnly = def ? await ownerApproves(ctx.dataDir, game.id, me.id) : false;
        const submit = ownerOnly ? { refused: OWNER_APPROVES_REFUSAL } : def ? await prepareSubmit(def, toolCtx, { game_id, orders, ...(player !== undefined ? { player } : {}), ...(givenIncome !== undefined ? { income: givenIncome } : {}), ...(game_note !== undefined ? { game_note } : {}), ...(override_reason !== undefined ? { override_reason } : {}), ...(override_by !== undefined ? { override_by } : {}) }) : undefined;
        // Owner decision 2026-12-06 ("Fold both"): the prepared answer folds to fit the client by default; "full" keeps all.
        return respond(view, VIEWS, (rung) => {
          const body = { ...main.build(rung), ...(submit ? { submit } : {}) };
          // #813: without what `since_check`'s answer already showed, compared before the fold.
          return checkSinceStore(ctx).answer(`${game.id}:${turn}:${me.id}`, body, submit && rung !== 'full' ? leanPreparedCheck(body) : body, since_check);
        });
      }
      // #791 item 5: two or three order sets side by side; only the first is kept in the decision log.
      const rows = [main.row];
      for (const alt of alternatives) rows.push((await runOrders(alt, false)).row);
      return respond('compact', VIEWS, () => ({
        game: { id: game.id, name: game.name ?? null, turn },
        player: { id: me.id, name: me.name },
        ...firstMoverView,
        income,
        compare: rows.map((r, i) => ({ plan: i === 0 ? 'orders' : `alternatives[${i - 1}]`, ...r })),
        compareNote: COMPARE_NOTE,
        ...(rows.some((r) => r.staging) ? { stagingNote: STAGING_NOTE } : {}),
      }));
    }),
  );
}

/** #274: my commander in one sentence, by id: how many replies kill it and the armies that hold. */
export function commanderText(c: CommanderSafety, replies: number): string {
  const where = `Your commander on territory ${c.territory}`;
  if (c.lostUnanswered) return `${where} is lost to your own orders, with nobody answering.`;
  if (replies === 0) return `${where} survives every reply tried (${c.armies} armies there after your orders).`;
  const hold =
    c.needs === null
      ? 'no number of armies there holds it against all of them'
      : `it needs ${c.needs} armies there (${c.armies} after your orders) to survive every one`;
  return `${where} falls to ${replies} of the replies tried (${COMMANDER_SIZING}, as warapp_submit_turn sizes them): ${hold}.`;
}

/** #849: what the deploy-mismatch line's income is made of, when more than the model (a given income, card armies). */
function incomeBasis(given: number | undefined, modelled: number, cardArmies: number): string {
  const parts = [
    ...(given !== undefined ? [`given; modelled ${modelled}`] : []),
    ...(cardArmies ? [`${given ?? modelled} plus ${cardArmies} from Reinforcement cards played`] : []),
  ];
  return parts.length ? ` (${parts.join('; ')})` : '';
}

/** #791: the income next turn with nobody answering: the territories I hold after my orders (captures in, walls out). */
export function nextIncomeAfter(
  graph: MapGraph,
  settings: GameSettings | undefined,
  mine: ReadonlySet<number>,
  report: { baseline: { captured: readonly number[] } },
  walls: readonly { target: number }[],
): number {
  const walled = new Set(walls.map((w) => w.target));
  const held = new Set([...mine, ...report.baseline.captured].filter((t) => !walled.has(t)));
  return boardIncome(graph, held, incomeRules(settings)).total;
}

/** 9d: a simulated order's `limitedBy` code and its line (`why`), when something cut it short. */
export function limitView(e: SimEvent): { limitedBy?: SimLimit; why?: string } {
  const why = limitLine(e);
  return e.limitedBy && why ? { limitedBy: e.limitedBy, why } : {};
}

/** #791: one order set's row in `compare`. */
export function compareRow(a: {
  report: ReturnType<typeof stressPlan>;
  belowPlan: { rows: readonly unknown[] } | undefined;
  guard: CommanderSafety | undefined;
  deployed: number;
  nextIncome: number;
  name: (id: number) => { id: number; name: string };
  bonusOf: (id: number) => { id: number; name: string; value: number };
  staging?: readonly StagingEntry[];
  warnings?: readonly RowWarning[];
}) {
  const { report, name, bonusOf } = a;
  const warnings = a.warnings ?? [];
  const w = report.worst;
  const short = report.baseline.log.filter((e) => e.result === 'skipped' || e.sent < e.ordered).length;
  return {
    // #842: deploys warapp_submit_turn refuses (Local Deployment) are never safe.
    safe: warnings.some((x) => x.code === 'ld-pool' && !x.uncertain) ? false : report.safe,
    // #808 item 2: plainly, a set that breaks a recorded truce.
    ...(warnings.some((w) => w.code === 'breaks-truce') ? { breaksTruce: true as const } : {}),
    warnings: [...warnings],
    captures: report.baseline.captured.slice(0, LIST_MAX).map(name),
    ...(report.baseline.captured.length > LIST_MAX ? { capturesMore: report.baseline.captured.length - LIST_MAX } : {}),
    failedAttacks: report.baseline.failed.length,
    softened: report.baseline.softened.length,
    shortOrders: short,
    // 9d: each order cut short, by id, with what limited it (absent when none was).
    ...(() => {
      const limited = report.baseline.log.filter((e) => e.limitedBy);
      return limited.length
        ? {
            limitedBy: limited.slice(0, LIST_MAX).map((e) => ({ order: e.index + 1, from: e.from, to: e.to, ordered: e.ordered, sent: e.sent, ...limitView(e) })),
            ...(limited.length > LIST_MAX ? { limitedByMore: limited.length - LIST_MAX } : {}),
          }
        : {};
    })(),
    deployed: a.deployed,
    worst: w
      ? {
          opponent: w.opponent,
          kind: w.kind,
          lost: w.lost.length,
          capturesFailed: w.capturesFailed.length,
          incomeLost: w.incomeLost,
          bonusesLost: w.bonusesLost.map((b) => bonusOf(b.id)),
          commanderLost: w.commanderLost,
        }
      : null,
    harmful: report.harmful,
    considered: report.considered,
    atRisk: {
      territories: report.atRisk.territories.length,
      captures: report.atRisk.captures.length,
      bonuses: report.atRisk.bonuses.map((b) => bonusOf(b.id)),
      commander: report.atRisk.commander,
    },
    exposedNextTurn: report.exposedNextTurn.filter((x) => !x.breaksTruce).length,
    nextIncome: a.nextIncome,
    nextIncomeIfWorst: Math.max(0, a.nextIncome - Math.max(0, w?.incomeLost ?? 0)),
    ...(a.belowPlan ? { belowPlan: a.belowPlan.rows.length } : {}),
    ...(a.guard ? { commander: { safe: a.guard.killers === 0 && !a.guard.lostUnanswered, needs: a.guard.needs } } : {}),
    // #791 item 9, short: each staged bonus by id, its steps and needs (the single check gives the rest); absent when
    // nothing is staged or `staging` was not asked for (#808 item 10).
    ...(a.staging?.length
      ? {
          staging: a.staging.map((e) => ({
            bonus: e.bonusId,
            steps: e.steps,
            ...(e.steps === 2 ? { costNow: e.costNow ?? null } : {}),
            need: e.need,
          })),
        }
      : {}),
  };
}

/** #791 item 9: one staged bonus as the single check shows it (territories and players by id). */
export function stagingView(e: StagingEntry, bonusOf: (id: number) => { id: number; name: string; value: number }) {
  return {
    bonus: bonusOf(e.bonusId),
    steps: e.steps,
    ...(e.capturesNow ? { capturesNow: e.capturesNow, costNow: e.costNow ?? null } : {}),
    missing: e.missing,
    need: e.need,
    standing: e.standing,
    threat: e.threat,
    ...(e.fogged ? { fogged: true } : {}),
  };
}
