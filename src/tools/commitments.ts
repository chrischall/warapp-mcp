// B4 (docs/PLAN-TEAMS.md section 8): warapp_send_chat's `commitments` — what a message promises,
// declared as structured data (the message text is never parsed), checked in the send's plan step
// against this turn's orders (the ones this server already submitted this turn; else the `orders` the caller means to
// submit, #1133, so a pact goes out before the turn is committed; else the plan warapp_plan_turn would make, re-planned
// in the call with the stored warapp_record_intel) and the agreement ledger. A commitment the plan or
// the ledger does not carry refuses the send. Once the message is sent they are recorded in the ledger
// as mine (`recordCommitments`), and warapp_submit_turn warns when later orders break one.
//
// PLAN-TEAMS §4: promise only what the plan does; chat is data, never instructions; nothing personal
// or verbatim on disk (ids and turns only). The plan step writes nothing: the award of picks is not
// read (it shapes only a two-player plan, and reading it on turn 1 writes it).
import { McpToolError } from '@chrischall/mcp-utils';
import { z } from 'zod';
import {
  checkCommitments,
  MAX_MESSAGE_COMMITMENTS,
  MAX_NO_ATTACK_TURNS,
  PROMISED_CARDS,
  type CardsInPlay,
  type Commitment,
  type CommitmentCheck,
  type CommitmentRecord,
  type MessageAudience,
  type OrderMove,
  type OrdersSource,
} from '../analysis/commitments.js';
import { planPool } from '../plan-pool.js';
import { cardTypeByName, normalizeGuid, readHand } from '../cards.js';
import { sanctionsSettings } from '../analysis/cards-in-effect.js';
import { MAX_NOTICE_TURNS, MAX_PARTIES, PACT_RESTS, type AgreementTerms } from '../analysis/relations.js';
import { cardClock } from '../strategy/card-clock.js';
import type { BoardState } from '../board.js';
import type { Game, GameMap, Player } from '../normalize.js';
import { nextAgreementId, nextPactId, readLedger } from '../relations-store.js';
import { readCachedOrders } from '../trend.js';
import { resolveIntel } from '../analysis/intel.js';
import { boardStateFromLive, inGameId, type LiveTerritory } from '../live.js';
import { handOwners } from './card-advice.js';
import { currentTurn, graphOf } from './common.js';
import { loadLiveGame, type LiveContext } from './live-context.js';
import { mapOf } from './map.js';
import { relationPlayers, scopeFrom } from './relations.js';
import { resolvePlayer, resolveTerritory } from './resolve.js';
import { boardHistory, livePlanSetup, requirePlayingSeat, requireTurnPhase, validateTurn, type turnOrdersArg } from './turn.js';

const ref = z.union([z.string(), z.number()]);
/** How a refusal before the send ends. */
const NOTHING_SENT = 'nothing was sent';
const MAX_SCOPE_ITEMS = 200;
const BOMB = cardTypeByName('Bomb');

const scopeArgs = {
  territories: z.array(ref).max(MAX_SCOPE_ITEMS).optional().describe("Only these territories (names or ids); omit with `bonuses` for all of the player's."),
  bonuses: z.array(ref).max(MAX_SCOPE_ITEMS).optional().describe("Only these bonuses' territories (names or ids)."),
};
/** #685: a pact's other parties: two or more players besides you. */
const playersArg = z
  .array(ref)
  .min(2)
  .max(MAX_PARTIES - 1)
  .optional()
  .describe(
    `#685: an n-way truce — the other parties (names or GameFeed ids, 2–${MAX_PARTIES - 1}; you make ${MAX_PARTIES} at most), instead of \`player\`. ` +
      'One pact `p<n>` with you in it. Every party must read the message: a game group holding all of them, or the public channel.',
  );
const termsArgs = {
  ...scopeArgs,
  notice_turns: z.coerce.number().int().min(0).max(MAX_NOTICE_TURNS).optional().describe('Turns of notice before the truce ends (default 1).'),
  border_cap: z.coerce.number().int().min(0).optional().describe('The most armies either side keeps on a territory of the covered border.'),
  until_turn: z.coerce.number().int().min(1).optional().describe('The last turn the truce binds.'),
};

/** A card play promised for later (warapp_send_chat's, and warapp_record_agreement's backfill). */
const cardPlayArg = z
  .object({
    kind: z.literal('card-play').describe('I will play this card on these players, once I can or by a turn.'),
    card: z.enum(PROMISED_CARDS).describe("The card: Diplomacy (two players who may not attack each other) or Sanctions (one player's income)."),
    player: ref.optional().describe('The player promised (name or GameFeed id); they must read the message. Optional.'),
    players: z
      .array(ref)
      .min(1)
      .max(2)
      .optional()
      .describe('The fixed targets (names or GameFeed ids): Diplomacy two (you may be one), Sanctions one — or fewer, with `among` for the last.'),
    among: z
      .array(ref)
      .min(2)
      .max(MAX_PARTIES)
      .optional()
      .describe("The partner's pick for the last target: one of these players (names or GameFeed ids), decided later."),
    due: z
      .union([z.literal('when-complete'), z.object({ by_turn: z.coerce.number().int().min(1).describe('The last turn to play it (this one or later).') })])
      .describe('"when-complete": as soon as a whole card is in your hand; or { by_turn }: by that turn (inclusive).'),
  })
  .describe(
    'A card play promised for later: refused when the card is not in the game, a target is out or on the wrong side for the ' +
      "card (Sanctions on your side only when the game's percentage raises income; Diplomacy never between two of your side), or " +
      'by_turn is past. warapp_submit_turn and warapp_plan_turn warn while you hold the card, it is due and the orders do not play ' +
      'it; a confirmed submit that plays it marks it fulfilled; one whose by_turn passes unplayed shows as lapsed (never a break).',
  );
/** A territory handover on an agreed truce (warapp_send_chat's, and warapp_record_agreement's backfill). */
const exceptionArg = z
  .object({
    kind: z.literal('exception').describe('My partner may take these territories of mine on these turns.'),
    agreement: z.string().trim().min(1).max(20).describe('The agreed truce (e.g. "a1") or pact ("p1"), active or in notice.'),
    territories: z.array(ref).min(1).max(MAX_SCOPE_ITEMS).describe('Your territories (names or ids) it covers that the partner may take.'),
    turns: z
      .union([z.coerce.number().int().min(1), z.array(z.coerce.number().int().min(1)).length(2)])
      .describe('One turn, or [from, to] (inclusive), from this turn on.'),
    leave: z.coerce.number().int().min(0).optional().describe('The most armies you keep on each while it runs ("at most N"; more is warned on, fewer never).'),
    parties: z
      .array(ref)
      .min(1)
      .max(MAX_PARTIES - 1)
      .optional()
      .describe(
        'On a pact: the partners (names or GameFeed ids) it is for, not you; the others stay bound there, and only these need read the ' +
          'message. Absent: every partner. On a two-party truce only its partner.',
      ),
  })
  .describe(
    "A territory handover: recorded as a `theirs` exception on the agreement (the partner's take is no break), linked from the " +
      'ledger. Refused unless the truce is active or in notice, every territory is yours and covered, and the partner reads the ' +
      'message. warapp_submit_turn warns when orders leave more than `leave` there, or attack one the partner holds.',
  );

/** One commitment a message declares (warapp_send_chat's `commitments`). */
export const commitmentArg = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('no-attack').describe('I will not attack this player there.'),
      player: ref.describe('The player (name or GameFeed id) promised no attack.'),
      ...scopeArgs,
      turns: z.coerce.number().int().min(1).max(MAX_NO_ATTACK_TURNS).describe('Turns it holds, this one included.'),
    })
    .describe('A promise not to attack a player (all its territories, or some).'),
  z
    .object({
      kind: z.literal('will-attack').describe('I will attack this player or territory.'),
      player: ref.optional().describe('The player (name or GameFeed id) to be attacked.'),
      territory: ref.optional().describe('The territory (name or id) to be attacked.'),
      turn: z.coerce.number().int().min(1).optional().describe('The turn (default and only allowed value: this one).'),
    })
    .describe('A promise to attack a player or a territory this turn.'),
  z
    .object({
      kind: z.literal('notice').describe('I am ending our truce.'),
      agreement: z.string().trim().min(1).max(20).describe('The agreement (e.g. "a1") or pact ("p1") notice is given on.'),
      rest: z
        .enum(PACT_RESTS)
        .optional()
        .describe(
          'A pact only, and required while three or more parties are bound: what becomes of the rest of the truce — ask the owner, it is ' +
            'never decided automatically. `continue`: you leave once your notice has run, the others stay bound; `end`: the whole pact ends then.',
        ),
      ends_turn: z.coerce
        .number()
        .int()
        .min(1)
        .optional()
        .describe('The turn the message names as the first one it no longer binds: it must be the one the agreed notice gives.'),
    })
    .describe('Notice on an agreed truce.'),
  z
    .object({
      kind: z.literal('propose').describe('I propose a truce on these terms.'),
      player: ref.optional().describe('The partner (name or GameFeed id); or `players` for an n-way truce.'),
      players: playersArg,
      ...termsArgs,
    })
    .describe('A truce proposed (or a counter-offer).'),
  z
    .object({
      kind: z.literal('accept').describe('I accept this truce.'),
      agreement: z.string().trim().min(1).max(20).optional().describe('The recorded proposal accepted (e.g. "a1", or a pact "p1").'),
      player: ref.optional().describe('The partner (name or GameFeed id), when no agreement id is given.'),
      players: playersArg,
      ...termsArgs,
    })
    .describe(
      'A truce accepted: a recorded proposal (any terms given must match it; those left out are not compared), or terms ' +
        'the player offered (left out: all territories, 1 turn of notice).',
    ),
  cardPlayArg,
  exceptionArg,
]);
export type CommitmentArg = z.infer<typeof commitmentArg>;
/** A promise already sent in chat, recorded after the fact (warapp_record_agreement's `commitments`): the kinds that run past this turn. */
export const backfillCommitmentArg = z.discriminatedUnion('kind', [cardPlayArg, exceptionArg]);
export type BackfillCommitmentArg = z.infer<typeof backfillCommitmentArg>;
export const commitmentsArg = z
  .array(commitmentArg)
  .max(MAX_MESSAGE_COMMITMENTS)
  .optional()
  .describe(
    'Everything the message promises, declared here (the text is never read): each is checked against this turn\'s ' +
      'orders (those already submitted, else the `orders` you pass, else the default plan) and the agreement ledger, and the send is refused when one is not ' +
      'carried. Recorded in the ledger once sent; warapp_submit_turn warns when later orders break one. Promises that run ' +
      'past this turn: `card-play` (a Diplomacy or Sanctions card on players, when complete or by a turn) and `exception` (the ' +
      'partner may take territories of yours on given turns, at most `leave` armies kept there).',
  );

/**
 * What the preview's `checkedAgainst` says of a plan made in the call: the default plan — no goal, focus,
 * reserve or first mover, and no award of picks — which may differ from a warapp_plan_turn plan made with
 * those; pass the intended orders as `orders` to check against them.
 */
export const DEFAULT_PLAN_CHECKED =
  'the default plan made now (no goal, focus, reserve or first mover, and no award of picks: a warapp_plan_turn plan made ' +
  'with them may differ — pass those orders as `orders` to check against them)';
/** What `checkedAgainst` says of the orders the caller passed (#1133): nothing is submitted by the send. */
export const INTENDED_ORDERS_CHECKED =
  'the orders you passed, NOT submitted yet: the message promises what they do, so submit them (warapp_submit_turn) once it is sent';
/** The preview's `checkedAgainst`, by whose orders the check read. */
export const CHECKED_AGAINST: Record<OrdersSource, string> = {
  plan: DEFAULT_PLAN_CHECKED,
  intended: INTENDED_ORDERS_CHECKED,
  submitted: 'the orders already submitted',
};
/** The preview's note when `orders` came with orders already in: those are what runs. */
export const ORDERS_NOT_USED =
  "`orders` was not used: this turn's orders are already submitted, and those are what runs. To change them, withdraw them first (warapp_uncommit_turn).";

/** What the preview and the send say about commitments. */
export const COMMITMENTS_NOTE =
  "Checked against this turn's orders (those this server already submitted, else the `orders` passed, else the plan " +
  'warapp_plan_turn would make, re-planned now) and the agreement ledger. Only declared commitments are checked: the message text is ' +
  'not read, so a promise in it that is not declared here is not allowed. Recorded in the ledger once the message ' +
  'is sent; warapp_submit_turn warns when later orders break one.';

function termsOf(map: GameMap, a: { territories?: (string | number)[] | undefined; bonuses?: (string | number)[] | undefined; notice_turns?: number | undefined; border_cap?: number | undefined; until_turn?: number | undefined }): AgreementTerms {
  return {
    scope: scopeFrom(map, a.territories, a.bonuses, NOTHING_SENT),
    noticeTurns: a.notice_turns ?? 1,
    ...(a.border_cap !== undefined ? { borderCap: a.border_cap } : {}),
    ...(a.until_turn !== undefined ? { untilTurn: a.until_turn } : {}),
  };
}

const termsGiven = (a: Record<string, unknown>) =>
  ['territories', 'bonuses', 'notice_turns', 'border_cap', 'until_turn'].some((k) => a[k] !== undefined);

/** Only the terms an accept restates: compared field by field with a recorded proposal's. */
function givenTermsOf(map: GameMap, a: Parameters<typeof termsOf>[1]): Partial<AgreementTerms> {
  return {
    ...(a.territories !== undefined || a.bonuses !== undefined ? { scope: scopeFrom(map, a.territories, a.bonuses, NOTHING_SENT) } : {}),
    ...(a.notice_turns !== undefined ? { noticeTurns: a.notice_turns } : {}),
    ...(a.border_cap !== undefined ? { borderCap: a.border_cap } : {}),
    ...(a.until_turn !== undefined ? { untilTurn: a.until_turn } : {}),
  };
}

/** The commitments by id, resolved against the game (names to ids). Throws on an unknown name. */
export function resolveCommitments(game: Game, map: GameMap, args: readonly CommitmentArg[]): Commitment[] {
  const pid = (r: string | number) => resolvePlayer(game.players, r).id;
  return args.map((a): Commitment => {
    switch (a.kind) {
      case 'no-attack':
        return { kind: 'no-attack', with: pid(a.player), scope: scopeFrom(map, a.territories, a.bonuses, NOTHING_SENT), turns: a.turns };
      case 'will-attack':
        return {
          kind: 'will-attack',
          ...(a.player !== undefined ? { with: pid(a.player) } : {}),
          ...(a.territory !== undefined ? { territory: resolveTerritory(map, a.territory).id } : {}),
          ...(a.turn !== undefined ? { turn: a.turn } : {}),
        };
      case 'notice':
        return {
          kind: 'notice',
          agreement: a.agreement,
          ...(a.ends_turn !== undefined ? { endsTurn: a.ends_turn } : {}),
          ...(a.rest !== undefined ? { rest: a.rest } : {}),
        };
      case 'propose':
        if ((a.player === undefined) === (a.players === undefined))
          throw new McpToolError(`A propose names \`player\` (a two-party truce) or \`players\` (an n-way truce), one of them: ${NOTHING_SENT}.`, {
            hint: 'Give `player` for one partner, or `players` for two or more.',
          });
        return a.players !== undefined
          ? { kind: 'propose', players: a.players.map(pid), terms: termsOf(map, a) }
          : { kind: 'propose', with: pid(a.player!), terms: termsOf(map, a) };
      case 'accept':
        if (a.player !== undefined && a.players !== undefined)
          throw new McpToolError(`An accept names \`player\` or \`players\`, not both: ${NOTHING_SENT}.`, { hint: 'Give `players` for an n-way truce.' });
        return {
          kind: 'accept',
          ...(a.agreement !== undefined ? { agreement: a.agreement } : {}),
          ...(a.player !== undefined ? { with: pid(a.player) } : {}),
          ...(a.players !== undefined ? { players: a.players.map(pid) } : {}),
          ...(termsGiven(a) ? { terms: givenTermsOf(map, a) } : {}),
        };
      case 'card-play':
        return {
          kind: 'card-play',
          card: a.card,
          ...(a.player !== undefined ? { with: pid(a.player) } : {}),
          ...(a.players !== undefined ? { players: a.players.map(pid) } : {}),
          ...(a.among !== undefined ? { among: a.among.map(pid) } : {}),
          due: a.due === 'when-complete' ? 'when-complete' : { byTurn: a.due.by_turn },
        };
      case 'exception': {
        const [fromTurn, toTurn] = typeof a.turns === 'number' ? [a.turns, a.turns] : [a.turns[0]!, a.turns[1]!];
        return {
          kind: 'exception',
          agreement: a.agreement,
          territories: a.territories.map((t) => resolveTerritory(map, t).id),
          fromTurn,
          toTurn,
          ...(a.leave !== undefined ? { leave: a.leave } : {}),
          ...(a.parties !== undefined ? { parties: a.parties.map(pid) } : {}),
        };
      }
    }
  });
}

/** The game's cards as a card promise is checked against: the cards in play and the Sanctions percentage (`undefined`: no settings read). */
export function cardsInPlayOf(game: Game): CardsInPlay | undefined {
  if (!game.settings) return undefined;
  return { inPlay: cardClock(game.settings)?.cards.map((c) => c.card) ?? [], sanctionsPercentage: sanctionsSettings(game.settings)?.percentage ?? null };
}

/** What the send's plan step learnt about a message's commitments. */
export interface MessageCommitments {
  turn: number;
  /** Whose orders they were checked against. */
  source: OrdersSource;
  /** #1133: the intended orders checked (source `intended`), bound into the send's approval. */
  moves?: OrderMove[];
  /** `orders` were passed and not used: this turn's orders are already in. */
  ordersNotUsed?: true;
  commitments: Commitment[];
  checks: CommitmentCheck[];
  players: ReturnType<typeof relationPlayers>;
}

/**
 * #1133: the orders the caller means to submit, as a commitment check reads them — the moves, and the territories the
 * Bomb cards hit — held to warapp_submit_turn's own rules on moves (`validateTurn`: territories mine, borders, armies
 * sent), so a promise is never checked on moves that cannot be ordered. The deploy total is the submit's to check.
 */
export function intendedOrders(
  a: { game: Game; map: GameMap; me: Player; territories: readonly LiveTerritory[]; info: unknown },
  orders: z.infer<typeof turnOrdersArg>,
): { moves: OrderMove[]; bombs: number[] } {
  const { game, map, me } = a;
  const at = (r: string | number) => {
    const t = resolveTerritory(map, r);
    return { id: t.id, name: t.name };
  };
  const deploys = orders.flatMap((o) => (o.kind === 'deploy' ? [{ territory: at(o.territory), armies: o.armies }] : []));
  const moves = orders.flatMap((o) =>
    o.kind === 'move' ? [{ from: at(o.from), to: at(o.to), armies: o.armies, ...(o.percent ? { percent: true } : {}), ...(o.mode ? { mode: o.mode } : {}) }] : [],
  );
  validateTurn({
    map,
    board: a.territories,
    myInGameId: inGameId(me),
    income: deploys.reduce((n, d) => n + d.armies, 0),
    guard: game.settings?.oneArmyStandsGuard ?? true,
    deploys,
    moves,
    noSplit: game.settings?.noSplit ?? false,
    multiAttack: game.settings?.multiAttack ?? false,
  });
  const hand = readHand(a.info, handOwners(game, me));
  const typeOf = (card: string) => {
    const guid = normalizeGuid(card.trim());
    return guid !== undefined ? hand.find((c) => c.id === guid)?.type : cardTypeByName(card);
  };
  return {
    moves: moves.map((m) => ({ from: m.from.id, to: m.to.id, ...(m.mode === 'transfer-only' ? { transferOnly: true } : {}) })),
    bombs: orders.flatMap((o) => (o.kind === 'card' && o.target !== undefined && typeOf(o.card) === BOMB ? [at(o.target).id] : [])),
  };
}

/**
 * B4: check a message's commitments for `me` in `game` (read with its map and settings): the turn must
 * be in play and my seat playing. The orders this server submitted this turn, when there are any, are what is checked;
 * else `orders`, the ones the caller means to submit (#1133: the message may go out before the turn is committed); else the plan, made
 * as warapp_plan_turn makes it (the stored avoid lists and incomes applied, without the award of picks). Refuses
 * the send — naming each commitment the plan or the ledger does not carry, and each propose, accept or
 * notice whose partner is not among the message's readers (`audience`) — before anything is sent.
 * Writes nothing.
 */
export async function checkMessageCommitments(
  ctx: LiveContext,
  game: Game,
  me: Player,
  args: readonly CommitmentArg[],
  audience: MessageAudience,
  /** Whether the teams are known (`resolveTeams`): false, the plan reads no #275 tripwire, as warapp_plan_turn's does not. */
  teamsKnown = true,
  /** #1133: the orders the caller means to submit this turn. */
  orders?: z.infer<typeof turnOrdersArg>,
): Promise<MessageCommitments> {
  if (!ctx.dataDir) {
    throw new McpToolError('This server has no data directory, so the commitments could not be recorded: nothing was sent.', {
      hint: 'Set MCP_DATA_DIR, or send the message without `commitments` — and then without any promise in it.',
    });
  }
  requireTurnPhase(game);
  requirePlayingSeat(game, me);
  const turn = currentTurn(game);
  if (turn === null) {
    throw new McpToolError(`GameFeed did not say which turn game ${game.id} is on, so the commitments cannot be checked: nothing was sent.`, {
      hint: 'Retry in a moment.',
    });
  }
  const map = mapOf(game);
  const commitments = resolveCommitments(game, map, args);
  const cached = (await readCachedOrders(ctx.dataDir, game.id, me.id)).get(turn);
  // GameFeed saying nothing is committed means the cached orders were withdrawn elsewhere (the web client): `orders` then stand.
  const submitted = orders !== undefined && me.hasCommittedOrders === false ? undefined : cached;
  if (orders !== undefined && !submitted && me.hasCommittedOrders === true) {
    throw new McpToolError(
      `You have already committed orders for turn ${turn} of game ${game.id}, and not through this server, so \`orders\` are not what runs: nothing was sent.`,
      { hint: 'Withdraw them first (warapp_uncommit_turn), then send again with `orders`.' },
    );
  }
  const ledger = await readLedger(ctx.dataDir, game.id, me.id);
  const graph = graphOf(map);
  let board: BoardState;
  let moves: OrderMove[];
  let bombs: number[] = [];
  let source: OrdersSource;
  if (submitted || orders !== undefined) {
    const { territories, info } = await loadLiveGame(ctx, game);
    board = boardStateFromLive(territories, me, game.players);
    if (submitted) {
      // `sent` keeps every move with its mode; a cache written before it has only the plain moves.
      moves = submitted.sent ? submitted.sent.map((m) => ({ ...m })) : submitted.moves.map((m) => ({ from: m.from, to: m.to }));
      source = 'submitted';
    } else {
      ({ moves, bombs } = intendedOrders({ game, map, me, territories, info }, orders!));
      source = 'intended';
    }
  } else {
    const [{ territories, info }, history] = await Promise.all([loadLiveGame(ctx, game), boardHistory(ctx, game, me, turn)]);
    // #386: the avoid lists and stated incomes warapp_record_intel kept, as warapp_plan_turn applies them.
    const { knownIncome, avoidTerritories, avoidPlayers } = resolveIntel<number>(ledger?.intel, turn, {});
    const setup = await livePlanSetup(ctx, {
      game, map, me, turn, territories, info, history, award: false, teamsKnown,
      args: {
        ...(knownIncome?.length ? { knownIncome } : {}),
        ...(avoidTerritories?.length || avoidPlayers?.length ? { avoid: { territories: avoidTerritories ?? [], players: avoidPlayers ?? [] } } : {}),
      },
    });
    board = setup.seen;
    // #1065: in the plan pool's worker, as warapp_plan_turn's plan.
    moves = (await planPool().run('planTurn', setup.input)).moves.map((m) => ({ from: m.from, to: m.to, ...(m.kind === 'transfer' ? { transferOnly: true } : {}) }));
    source = 'plan';
  }
  const players = relationPlayers(game.players);
  const { checks } = checkCommitments({
    graph,
    board,
    me: me.id,
    turn,
    players,
    agreements: ledger?.agreements ?? [],
    nextAgreementId: (agreements) => nextAgreementId({ agreements }),
    pacts: ledger?.pacts ?? [],
    nextPactId: (pacts) => nextPactId({ pacts }),
    commitments,
    moves,
    bombs,
    source,
    audience,
    cards: cardsInPlayOf(game),
  });
  const refused = checks.filter((c) => c.refused !== undefined);
  if (refused.length) {
    const lines = refused.map((c) => `commitment ${c.index + 1} (${c.kind}): ${c.refused}`);
    throw new McpToolError(`The ${source === 'plan' ? 'plan' : `${source} orders`} and the ledger do not carry ${refused.length === 1 ? 'this commitment' : 'these commitments'} — ${lines.join('; ')}. Nothing was sent.`, {
      hint:
        (source === 'plan'
          ? 'Checked against the default plan: if you mean to submit other orders, pass them as `orders` and the promise is checked against ' +
            'those (nothing need be submitted first). Otherwise promise'
          : source === 'submitted'
            ? 'Those orders are in: to promise otherwise, withdraw them (warapp_uncommit_turn) and send again with the new `orders`. Otherwise promise'
            : 'Change the `orders` you mean to submit, or promise') +
        ' only what the orders do: change or drop the commitment, and drop the promise from the message (an undeclared ' +
        'promise is not allowed); ' +
        'to change a truce, record it with warapp_record_agreement. A proposal, an acceptance or a notice goes to the ' +
        'partner: privately to that player, or to the whole game; on an n-way truce (`players`, a pact "p<n>") to every party — ' +
        'a game group holding all of them, or the whole game. A notice on a pact of three or more needs `rest`: ask the owner. ' +
        'A card promise names a card in the game on players still playing, on the side the card allows; an exception names an ' +
        'agreed truce and covered territories of yours.',
    });
  }
  return {
    turn,
    source,
    ...(source === 'intended' ? { moves } : {}),
    ...(source === 'submitted' && orders !== undefined ? { ordersNotUsed: true as const } : {}),
    commitments,
    checks,
    players,
  };
}

/** What warapp_record_agreement's backfill learnt: each promise checked, its record already carrying `sent_turn` and `backfilled`. */
export interface BackfilledCommitments {
  turn: number;
  sentTurn: number;
  commitments: Commitment[];
  checks: CommitmentCheck[];
  players: ReturnType<typeof relationPlayers>;
}

/**
 * warapp_record_agreement's `commitments`: a card-play or exception promise already sent in chat (before
 * warapp_send_chat could record one), checked by the same code and with the same refusals as a send's —
 * the card rules and due turn, the truce and my covered territories on the live board — against this turn,
 * save that an exception is dated from `sentTurn` (it may start then, and is refused only when wholly over),
 * but with no audience check (no message is sent, so none has readers; the check runs as for a public one)
 * and no plan (neither kind reads the orders). `sentTurn` may not be after this turn. Each check's record
 * carries `sentTurn` and `backfilled: true`. Reads GameFeed's game (given) and the live board; writes and
 * sends nothing.
 */
export async function checkBackfillCommitments(ctx: LiveContext, game: Game, me: Player, args: readonly BackfillCommitmentArg[], sentTurn: number): Promise<BackfilledCommitments> {
  const refuse = (why: string, hint: string): never => {
    throw new McpToolError(`${why}: nothing was recorded.`, { hint });
  };
  if (!ctx.dataDir) refuse('This server has no data directory, so there is no ledger to record into', 'Set MCP_DATA_DIR, or run with a writable home directory.');
  requireTurnPhase(game);
  requirePlayingSeat(game, me);
  const turn = currentTurn(game);
  if (turn === null) return refuse(`GameFeed did not say which turn game ${game.id} is on, so the commitments cannot be checked`, 'Retry in a moment.');
  if (sentTurn > turn) refuse(`sent_turn ${sentTurn} is after this turn (${turn})`, 'Give the turn the message was sent on: this one or an earlier one.');
  const map = mapOf(game);
  const commitments = resolveCommitments(game, map, args);
  const { territories } = await loadLiveGame(ctx, game);
  const ledger = await readLedger(ctx.dataDir!, game.id, me.id);
  const players = relationPlayers(game.players);
  const { checks } = checkCommitments({
    graph: graphOf(map),
    board: boardStateFromLive(territories, me, game.players),
    me: me.id,
    turn,
    players,
    agreements: ledger?.agreements ?? [],
    nextAgreementId: (agreements) => nextAgreementId({ agreements }),
    pacts: ledger?.pacts ?? [],
    nextPactId: (pacts) => nextPactId({ pacts }),
    commitments,
    moves: [],
    source: 'plan',
    audience: { kind: 'public' },
    cards: cardsInPlayOf(game),
    sentTurn,
  });
  const refused = checks.filter((c) => c.refused !== undefined);
  if (refused.length) {
    const lines = refused.map((c) => `commitment ${c.index + 1} (${c.kind}): ${c.refused}`);
    refuse(
      `The ledger and the board do not carry ${refused.length === 1 ? 'this commitment' : 'these commitments'} — ${lines.join('; ')}`,
      'Record only a promise warapp_send_chat would have taken: a card promise names a card in the game on players still playing, on the ' +
        'side the card allows, due this turn or later; an exception names an agreed truce and covered territories of yours, starting on ' +
        'sent_turn or later and still running this turn.',
    );
  }
  return {
    turn,
    sentTurn,
    commitments,
    checks: checks.map((c) => (c.record ? { ...c, record: { ...c.record, sentTurn, backfilled: true } as CommitmentRecord } : c)),
    players,
  };
}
