// Cards: the type table, my hand read from the live board, the game's card
// rules from GameFeed settings, and which cards the planner plays.
//
// VERIFIED 2026-11-12 (docs/PLAN-CARDS-PUSH.md): the hand is a dict GUID →
// card instance (`warlight.shared.ReinforcementCardInstance { guid, type,
// armies }`, `warlight.shared.NoParameterCardInstance { guid, type }`) under the
// player entry keyed by the in-game id. Field names are minified, so instances
// are found by type name and their fields by kind and read order, and the
// reader stays loose: an unexpected shape yields fewer cards, never an error.

import { currentStanding } from './live.js';
import type { GameSettings } from './normalize.js';
import { fields, isObj, type DecodedRecord } from './protocol/decoded.js';
import { asInt } from './scalars.js';

/** Card type ids (the client's registry). */
export const CARD_TYPES: Readonly<Record<number, string>> = {
  1: 'Reinforcement',
  2: 'Spy',
  3: 'Emergency Blockade',
  4: 'Order Priority',
  5: 'Order Delay',
  6: 'Airlift',
  7: 'Gift',
  8: 'Diplomacy',
  9: 'Sanctions',
  10: 'Reconnaissance',
  11: 'Surveillance',
  12: 'Blockade',
  13: 'Bomb',
};

export const CARD_REINFORCEMENT = 1;
export const CARD_ORDER_PRIORITY = 4;
export const CARD_ORDER_DELAY = 5;
export const CARD_BLOCKADE = 12;

/** A card type's display name; `Card <id>` for an unknown id. */
export const cardTypeName = (type: number): string => CARD_TYPES[type] ?? `Card ${type}`;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '').replace(/card$/, '');
const BY_NAME = new Map(Object.entries(CARD_TYPES).map(([id, name]) => [squash(name), Number(id)]));

/** A card type id from its name (any case, spaces optional, a trailing "card" ignored). */
export function cardTypeByName(name: string): number | undefined {
  return BY_NAME.get(squash(name));
}

/** One card in a hand. */
export interface Card {
  /** The card instance GUID: 32 lowercase hex digits. */
  id: string;
  type: number;
  name: string;
  /** Armies a Reinforcement card adds, when the instance says. */
  armies?: number;
  /**
   * A team hand only (readHand given several ids): the in-game id the card was read under — mine when
   * it is under me at all. VERIFIED (V8, #310): war.app keeps each player's cards under that player's id.
   */
  owner?: number;
}

const GUID_RE = /^[0-9a-f]{32}$/;
/** A GUID as 32 lowercase hex digits (dashes and braces dropped), or `undefined`. */
export function normalizeGuid(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const hex = v.replace(/[-{}]/g, '').toLowerCase();
  return GUID_RE.test(hex) ? hex : undefined;
}

type Obj = DecodedRecord;
const CARD_INSTANCE = /CardInstance$/;
const MAX_DEPTH = 32;

function cardOf(o: Obj, key: unknown): Card | undefined {
  const values = fields(o);
  const id = values.map(normalizeGuid).find((g) => g !== undefined) ?? normalizeGuid(key);
  const ints = values.filter((v): v is number => typeof v === 'number' && Number.isInteger(v));
  // The card-instance base reader sets `Gb` (the card type) last among the integer fields; a
  // ReinforcementCardInstance prepends `tc` (its armies) in its subclass. So the TYPE is the last
  // integer and the Reinforcement armies are the first — never read the type from `ints[0]`, which
  // is `tc` for a Reinforcement card and collides with Order Delay's type id (5).
  const type = ints[ints.length - 1];
  if (id === undefined || type === undefined) return undefined;
  const card: Card = { id, type, name: cardTypeName(type) };
  if (type === CARD_REINFORCEMENT && ints.length >= 2) card.armies = ints[0];
  return card;
}

/**
 * My hand from a decoded LatestGameInfo: every card instance in its CURRENT
 * GameStanding (`currentStanding`, the same object the board is read from) under
 * the player entry keyed by `myInGameId` (or under no player key at all).
 *
 * VERIFIED 2026-11-12 (#20): only the current standing is the hand. The pending
 * orders, the last GameTurn (its receive/play-card orders) and the previous
 * standing still carry instances already played — playing one is refused with
 * error 50 `CardInstanceUnavailable` — so they are never walked. Empty when there
 * is no standing or it carries no cards; never throws.
 *
 * A team shares one hand and one card limit (the wiki's Team Games). Given several in-game
 * ids (mine and my teammates'), the hand is every card under any of them, each GUID once.
 * VERIFIED (V8, #310): the standing keeps each player's cards (`PlayerCards`) under that player's
 * id, and the client's own team hand (GameValidateOrders) is every teammate's entry merged, whole
 * cards by GUID; a live 2v2 board showed two cards under me and three under my teammate, none
 * repeated. Each card of a team hand carries the id it was read under (`owner`): the first id
 * given (mine) when it is under that one at all. The team's limit is `teamCardLimit` (src/team-cards.ts).
 */
export function readHand(info: unknown, myInGameId: number | readonly number[]): Card[] {
  const ids = typeof myInGameId === 'number' ? [myInGameId] : [...myInGameId];
  const owners = new Set(ids);
  const team = owners.size > 1;
  const out: Card[] = [];
  const seen = new Map<string, Card>();
  const walk = (v: unknown, owner: number | undefined, key: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (Array.isArray(v)) {
      for (const item of v) {
        if (Array.isArray(item) && item.length === 2 && (typeof item[0] === 'number' || typeof item[0] === 'string')) {
          walk(item[1], typeof item[0] === 'number' ? item[0] : owner, item[0], depth + 1);
        } else {
          walk(item, owner, undefined, depth + 1);
        }
      }
      return;
    }
    if (!isObj(v)) return;
    if (typeof v.$type === 'string' && CARD_INSTANCE.test(v.$type)) {
      if (owner !== undefined && !owners.has(owner)) return;
      const card = cardOf(v, key);
      if (!card) return;
      const known = seen.get(card.id);
      if (known) {
        if (team && owner === ids[0]) known.owner = owner;
        return;
      }
      if (team && owner !== undefined) card.owner = owner;
      seen.set(card.id, card);
      out.push(card);
      return;
    }
    for (const [k, f] of Object.entries(v)) if (k !== '$type') walk(f, owner, undefined, depth + 1);
  };
  const standing = currentStanding(info);
  if (standing) walk(standing, undefined, undefined, 0);
  return out;
}

/**
 * Whether my hand can be read at all: the current standing carries a player entry keyed by
 * `myInGameId` (a `[id, value]` pair). Without one, {@link readHand}'s empty hand means "unknown",
 * not "no cards" (#130). The entry appears to be absent until a player has pieces (seen live on
 * turn 1), so the tools read a missing entry as empty when the card rules allow no whole card yet
 * (`handEmptyByRule`, src/card-state.ts). Given several ids (a team's hand, as {@link readHand}
 * takes them), an entry under any of them will do.
 */
export function handReadable(info: unknown, myInGameId: number | readonly number[]): boolean {
  const owners = new Set(typeof myInGameId === 'number' ? [myInGameId] : myInGameId);
  let found = false;
  const walk = (v: unknown, depth: number): void => {
    if (found || depth > MAX_DEPTH) return;
    if (Array.isArray(v)) {
      if (v.length === 2 && typeof v[0] === 'number' && owners.has(v[0]) && v[1] !== null && typeof v[1] === 'object') {
        found = true;
        return;
      }
      for (const item of v) walk(item, depth + 1);
      return;
    }
    if (!isObj(v)) return;
    for (const [k, f] of Object.entries(v)) if (k !== '$type') walk(f, depth + 1);
  };
  const standing = currentStanding(info);
  if (standing) walk(standing, 0);
  return found;
}

/** The game's card rules, from GameFeed settings. */
export interface CardRules {
  /** Holding more whole cards than this, war.app requires a play or discard (error 51). */
  maxCardsHold?: number;
  cardsPerTurn?: number;
  /** Armies a Reinforcement card adds (`ReinforcementCard.FixedArmies`). */
  reinforcementArmies?: number;
  /** Card names in play (a card set to "none" is not). */
  inPlay: string[];
}

export function cardRules(settings: GameSettings | undefined): CardRules {
  const rules: CardRules = { inPlay: [] };
  if (!settings) return rules;
  const raw = settings.raw;
  const max = asInt(raw.MaxCardsHold);
  if (max !== undefined) rules.maxCardsHold = max;
  const per = asInt(raw.NumberOfCardsToReceiveEachTurn);
  if (per !== undefined) rules.cardsPerTurn = per;
  const r = raw.ReinforcementCard;
  if (isObj(r)) {
    const armies = asInt(r.FixedArmies);
    if (armies !== undefined) rules.reinforcementArmies = armies;
  }
  for (const name of settings.cards) {
    const type = cardTypeByName(name);
    rules.inPlay.push(type !== undefined ? cardTypeName(type) : name);
  }
  return rules;
}

/** Armies a Reinforcement card adds: its own count, else the game's setting. */
export function reinforcementArmies(card: Card, rules: CardRules): number | undefined {
  return card.armies ?? rules.reinforcementArmies;
}

/**
 * How many cards must leave the hand this turn (played or discarded) for war.app to
 * accept the orders: the whole cards held beyond `maxCardsHold`; 0 without a known limit.
 *
 * VERIFIED 2026-11-12 (#20): live, a turn with no card play was accepted at 4/4 whole
 * cards and refused (error 51) at 5/4; the client bundle's `GameValidateOrders` removes
 * every played or discarded instance from a copy of the hand and refuses while what is
 * left is still `> MaxCardsHold`. So the limit is strictly "over", and each card over it
 * needs its own play or discard. Counts only the real hand (see `readHand`).
 */
export const cardsToShed = (hand: readonly Card[], rules: CardRules): number =>
  rules.maxCardsHold !== undefined && rules.maxCardsHold > 0 ? Math.max(0, hand.length - rules.maxCardsHold) : 0;

/** Whether war.app requires a card play or discard this turn (error 51 otherwise): the hand is over the limit. */
export const playRequired = (hand: readonly Card[], rules: CardRules): boolean => cardsToShed(hand, rules) > 0;

/**
 * How much a card is worth keeping, for choosing a discard (lowest goes first). A heuristic
 * (#163): every ranking read keeps the timing and combat cards longest — Order Delay (an unplayed
 * one is a threat in itself), Order Priority, Emergency Blockade, Bomb and Airlift — and the
 * information cards go first. Order Priority sits below Order Delay because one that must go is
 * played, not thrown away. Reinforcement is kept only when its armies are unknown (or, in a team
 * game, when it is not auto-played) and is the last resort. {@link keepValue} adjusts it per game.
 */
const KEEP_VALUE: Readonly<Record<number, number>> = {
  2: 1, // Spy
  10: 2, // Reconnaissance
  11: 3, // Surveillance
  7: 4, // Gift
  8: 5, // Diplomacy
  9: 6, // Sanctions
  12: 7, // Blockade
  6: 8, // Airlift
  13: 9, // Bomb
  3: 10, // Emergency Blockade
  4: 11, // Order Priority
  5: 12, // Order Delay
  1: 13, // Reinforcement
};
const INFORMATION_CARDS = new Set([2, 10, 11]);
const ONE_V_ONE_CHEAP = new Set([7, 8]); // Gift, Diplomacy

/** The game around a hand, for the card policy (#163). Every field optional: unknown is "not". */
export interface CardGame {
  /** Players in the game (seats, eliminated included or not: only "two" matters). */
  players?: number;
  /** A team game: the team shares one hand and one card limit. */
  team?: boolean;
  /** GameFeed's `Fog` setting (`NoFog`, `Foggy`, …). */
  fog?: string;
  /**
   * A team game: my in-game id. A card read under another id (a teammate's, {@link Card.owner}) is
   * never played or discarded for me: war.app's order check takes it (V8, #310), but the planner leaves a
   * teammate's card to them and no such play has been sent live yet.
   */
  me?: number;
}

/** Whether a card is mine to play: not read under a teammate's id (V8, #310: the planner leaves theirs to them). */
export const isMyCard = (c: Card, me: number | undefined): boolean => me === undefined || c.owner === undefined || c.owner === me;

/**
 * A card's keep value in this game: the information cards (Spy, Reconnaissance, Surveillance)
 * are worth nothing without fog; Gift and Diplomacy are worth little in a 1v1 (there is no third
 * player to buy off or to set against the opponent), below the information cards.
 */
function keepValue(c: Card, game: CardGame = {}): number {
  if (game.fog === 'NoFog' && INFORMATION_CARDS.has(c.type)) return -2;
  if (game.players === 2 && !game.team && ONE_V_ONE_CHEAP.has(c.type)) return 0;
  return KEEP_VALUE[c.type] ?? 5;
}

export interface CardChoice {
  /** The hand is over the hold limit, so cards must be played or discarded. */
  required: boolean;
  plays: Card[];
  /** Cards to discard (lowest value first) to get under the hold limit when no play is useful. */
  discards: Card[];
  /** Armies the Reinforcement plays add to this turn's deploys. */
  extraArmies: number;
  warnings: string[];
}

/**
 * The cards the planner plays. Outside a team game, every Reinforcement card (it only adds
 * armies) — said to be a default, since holding one is a choice. In a team game (#163) the team
 * shares one hand, so a Reinforcement is played only when cards must be shed (one per card over
 * the limit, before any discard). Over the hold limit, with plays still short of what must leave
 * the hand, the lowest-value cards in this game ({@link keepValue}) leave it: discarded, except an
 * Order Priority, which is played (my first order goes first; one at most, a second is
 * discarded). Order Delay, Blockade and the targeted cards are never auto-played.
 */
export function chooseCardPlays(hand: readonly Card[], rules: CardRules, game: CardGame = {}): CardChoice {
  const shed = cardsToShed(hand, rules);
  const plays: Card[] = [];
  const discards: Card[] = [];
  const warnings: string[] = [];
  let extraArmies = 0;
  let heldForTeam = 0;
  const mineOnly = game.team ? game.me : undefined;
  for (const c of hand) {
    if (c.type !== CARD_REINFORCEMENT || !isMyCard(c, mineOnly)) continue;
    const armies = reinforcementArmies(c, rules);
    if (armies === undefined) {
      warnings.push(`Not playing Reinforcement card ${c.id}: the armies it adds are unknown.`);
      continue;
    }
    if (game.team && plays.length >= shed) {
      heldForTeam++;
      continue;
    }
    plays.push(c);
    extraArmies += armies;
  }
  if (heldForTeam) {
    warnings.push(
      `Holding ${heldForTeam === 1 ? 'a Reinforcement card' : `${heldForTeam} Reinforcement cards`}: in a team game the team shares one hand, ` +
        'so a teammate may need it more. Play it yourself (warapp_submit_turn) if the team agrees.',
    );
  }
  const defaults = plays.length - Math.min(plays.length, shed);
  if (!game.team && defaults > 0) {
    warnings.push(
      `Playing ${defaults === 1 ? 'the Reinforcement card' : `${defaults} Reinforcement cards`} by default (+${extraArmies} armies this turn): ` +
        'holding one is a choice — with no enemy in sight, or so the opponent undercounts your income — and the card keeps.',
    );
  }
  if (plays.length < shed) {
    const used = new Set(plays.map((c) => c.id));
    const rest = hand.filter((c) => !used.has(c.id) && isMyCard(c, mineOnly));
    // A stable sort: equal-value cards go in hand order. The lowest-value cards leave the hand; an
    // Order Priority that must go anyway is played rather than discarded.
    const byValue = rest
      .map((c, i) => ({ c, i }))
      .sort((a, b) => keepValue(a.c, game) - keepValue(b.c, game) || a.i - b.i);
    // At most one Order Priority is played: a second adds nothing over the first, and whether
    // war.app takes two plays of it in one turn is unverified, so the rest are discarded.
    const playOne = (c: Card): boolean => c.type === CARD_ORDER_PRIORITY && !plays.some((p) => p.type === CARD_ORDER_PRIORITY);
    const short = shed - plays.length;
    for (const { c } of byValue.slice(0, short)) (playOne(c) ? plays : discards).push(c);
    const theirs = short - Math.min(short, byValue.length);
    if (theirs > 0) {
      warnings.push(
        `${theirs} more card${theirs === 1 ? '' : 's'} must leave the team's hand from your teammates' cards: ` +
          "ask them to play or discard (war.app's order check takes a teammate's card too, but no such play has been sent live yet).",
      );
    }
  }
  const forced = plays.filter((c) => c.type === CARD_ORDER_PRIORITY);
  if (forced.length) {
    warnings.push(
      `You hold ${hand.length} cards (the limit is ${rules.maxCardsHold}), so ${shed} must be played or discarded this ` +
        `turn. Playing Order Priority because it is the card that must go (a play costs nothing a discard would keep), ` +
        'whatever the plan advises for it.',
    );
  }
  if (discards.length) {
    warnings.push(
      `You hold ${hand.length} cards (the limit is ${rules.maxCardsHold}), so ${shed} must be played or discarded this ` +
        `turn. Discarding ${discards.map((c) => c.name).join(', ')}, the cards worth least in this game (the timing and ` +
        'combat cards — Order Delay, Order Priority, Emergency Blockade, Bomb, Airlift — are kept longest). Swap in a card play if you prefer.',
    );
  }
  return { required: shed > 0, plays, discards, extraArmies, warnings };
}

/** Whether the chosen plays spend an Order Priority card anyway (the hand is over the limit and it must go). */
export function playsOrderPriority(choice: CardChoice): boolean {
  return choice.plays.some((c) => c.type === CARD_ORDER_PRIORITY);
}

/**
 * Whether I can play an Order Priority card this turn: one is in my hand and the chosen
 * card plays do not discard it (the planner advises it for a commander strike, #61).
 */
export function holdsOrderPriority(hand: readonly Card[], choice: CardChoice): boolean {
  const discarded = new Set(choice.discards.map((c) => c.id));
  return hand.some((c) => c.type === CARD_ORDER_PRIORITY && !discarded.has(c.id));
}

/**
 * The Order Priority card to add to the chosen plays when the plan advises one (a withdrawal
 * or a commander strike), so the orders carry it: one in my hand the choice neither discards
 * nor already plays. `undefined` when the choice already plays one, or none is left to play.
 */
export function advisedOrderPriority(hand: readonly Card[], choice: CardChoice): Card | undefined {
  if (choice.plays.some((c) => c.type === CARD_ORDER_PRIORITY)) return undefined;
  const discarded = new Set(choice.discards.map((c) => c.id));
  return hand.find((c) => c.type === CARD_ORDER_PRIORITY && !discarded.has(c.id));
}

/**
 * Owner decision (2026-12-05): a `last` attack on a player's territory needs the Order Delay only when
 * its win chance is below this; at or above it the attack lands whoever moves first.
 */
export const DELAY_WIN_BELOW = 0.9;

/** Why a move needs to land after the opponents' (the decision log's reason codes). */
/** `win-chance-unknown`: the plan gave the attack no win chance (played, cautiously; kept apart so the log shows how often). */
export type OrderDelayNeedWhy = 'neutral' | 'win-chance' | 'win-chance-unknown' | 'land-last';

/** Where to play an Order Delay this turn (#163). */
export interface OrderDelayAdvice {
  card: Card;
  /** The move (1-based, in the plan's order) the card goes above. */
  before: number;
  /** The attacks (1-based) the schedule put last (the opponent can answer them first). */
  attacks: number[];
  /**
   * The moves (1-based) that need to land last, and why; the card goes above the first. Empty only
   * when the hand must shed the card and none needs it: then it is played where it was before.
   */
  needs: Array<{ move: number; why: OrderDelayNeedWhy }>;
}

/** An Order Delay held and not played this turn: why, in one line. */
export interface OrderDelayKept {
  card: Card;
  kept: string;
}

/** A move as the card advice reads it. */
interface AdviceMove {
  from: number;
  to: number;
  kind: 'attack' | 'transfer';
  winChance?: number;
}

/** What `adviseOrderDelay` reads beside the plan: the board (owners), whether the hand must shed the card, and the owner's `land_last`. */
export interface OrderDelayContext {
  board: { territories: ReadonlyArray<{ territoryId: number; owner: { kind: string } }> };
  /** The card choice had to discard an Order Delay (the hand is over its limit). */
  mustShed: boolean;
  /** Moves the owner says must come after a partner's or opponent's stated move (each one of `moves`). */
  landLast?: ReadonlyArray<{ from: number; to: number }>;
}

/**
 * The Order Delay to play, and where (owner decision 2026-12-05: only when a move needs to land last).
 * A move needs it when (a) the schedule (#127) put an attack on a neutral `last` — it does so only when
 * another player's reach would take my survivors; (b) it put an attack on a player's territory `last`
 * and the attack's win chance is below `DELAY_WIN_BELOW` (none given counts as below); or (c) the owner
 * names it in `landLast`. Then the card goes above the FIRST such move, so only it and the later moves
 * wait. Otherwise, when the hand must shed the card, it is played as before #163's review — above every
 * order that is not urgent when an attack is `last`, else `undefined` (discarded); else the card is
 * kept (`kept`, why in one line) when an attack was `last`, and `undefined` when none was. Ownership is
 * read from the board. The planner never plays it: warapp_submit_turn writes the card after every
 * move, where it delays nothing, unless the card order carries `before` (#186).
 */
export function adviseOrderDelay(
  hand: readonly Card[],
  choice: CardChoice,
  moves: readonly AdviceMove[],
  moveSlots: readonly string[] | undefined,
  ctx: OrderDelayContext,
): OrderDelayAdvice | OrderDelayKept | undefined {
  const landLast = ctx.landLast ?? [];
  if (!moveSlots && !landLast.length) return undefined;
  const gone = new Set([...choice.plays, ...choice.discards].map((c) => c.id));
  const card = hand.find((c) => c.type === CARD_ORDER_DELAY && !gone.has(c.id));
  if (!card) return undefined;
  const slots = moveSlots ?? [];
  const attacks = moves.flatMap((m, i) => (m.kind === 'attack' && slots[i] === 'last' ? [i + 1] : []));
  const ownerKind = new Map(ctx.board.territories.map((t) => [t.territoryId, t.owner.kind]));
  const needs: OrderDelayAdvice['needs'] = [];
  moves.forEach((m, i) => {
    if (landLast.some((l) => l.from === m.from && l.to === m.to)) needs.push({ move: i + 1, why: 'land-last' });
    else if (m.kind !== 'attack' || slots[i] !== 'last') return;
    else if (ownerKind.get(m.to) !== 'player') needs.push({ move: i + 1, why: 'neutral' });
    else if (m.winChance === undefined) needs.push({ move: i + 1, why: 'win-chance-unknown' });
    else if (m.winChance < DELAY_WIN_BELOW) needs.push({ move: i + 1, why: 'win-chance' });
  });
  if (needs.length) return { card, before: needs[0]!.move, attacks, needs };
  if (!attacks.length) return undefined;
  if (ctx.mustShed) {
    const firstCalm = slots.findIndex((s) => s !== 'protected' && s !== 'early');
    return { card, before: firstCalm < 0 ? moves.length + 1 : firstCalm + 1, attacks, needs };
  }
  const which = `move${attacks.length === 1 ? '' : 's'} ${attacks.join(', ')}`;
  return {
    card,
    kept:
      `Order Delay kept: the attack${attacks.length === 1 ? '' : 's'} put last (${which}) ${attacks.length === 1 ? 'is' : 'are'} on players' ` +
      `territories at ${Math.round(DELAY_WIN_BELOW * 100)}%+ win chance, so none needs to land after the opponents' moves ` +
      "(name a move in `land_last` when it must come after a partner's or opponent's stated move).",
  };
}

/** A card in effect on the board (#163): Diplomacy, Sanctions and the like, while they last. */
export interface ActiveCard {
  /** The card's display name (`Diplomacy`, `Sanctions`, `Emergency Blockade`, …). */
  card: string;
  /** Diplomacy: the two players (in-game ids) who cannot attack each other. */
  players?: [number, number];
  /** Sanctions: the player (in-game id) whose income it cuts. */
  target?: number;
  /** Who played it (in-game id). */
  playedBy?: number;
  /** The raw `ExpiresAfterTurn` field. */
  expiresAfterTurn?: number;
  /**
   * The turn the card is gone by, as the client shows it ("Expires turn N", "you cannot attack this
   * player until turn N"): the bundle's ActiveCard returns `ExpiresAfterTurn` for a card whose expire
   * behaviour is BeginningOfNextTurn (Spy, Reconnaissance, Surveillance) and `ExpiresAfterTurn + 1`
   * for EndOfTurn (every other built-in card: Diplomacy, Sanctions, Emergency Blockade, …).
   */
  untilTurn?: number;
}

/** Card types whose ActiveCard expires at the beginning of the next turn (the bundle's `CardGame*` overrides). */
const EXPIRES_AT_NEXT_TURN = new Set([2, 10, 11]); // Spy, Reconnaissance, Surveillance

/** The client's play-order class suffixes (`GameOrderPlayCard<X>`) that are not the card's name. */
const ORDER_CARD: Readonly<Record<string, string>> = { Abandon: 'Emergency Blockade' };
const PLAY_ORDER = /GameOrderPlayCard([A-Za-z]+)$/;
const ACTIVE_CARD = /\.ActiveCard$/;

const intsOf = (o: Obj): number[] =>
  Object.entries(o)
    .filter(([k, v]) => k !== '$type' && typeof v === 'number' && Number.isInteger(v))
    .map(([, v]) => v as number);

function activeCardOf(o: Obj): ActiveCard | undefined {
  const order = Object.values(o).find((v): v is Obj => isObj(v) && typeof v.$type === 'string' && PLAY_ORDER.test(v.$type));
  if (!order) return undefined;
  const kind = PLAY_ORDER.exec(order.$type as string)![1]!;
  const type = cardTypeByName(kind);
  const card = ORDER_CARD[kind] ?? (type !== undefined ? cardTypeName(type) : kind);
  const ints = intsOf(order);
  const out: ActiveCard = { card };
  // The order's own fields are read before the base's card GUID and player: Diplomacy's two
  // players, Sanctions' target, then the player who played it (the last integer).
  if (kind === 'Diplomacy' && ints.length >= 3) out.players = [ints[0]!, ints[1]!];
  if (kind === 'Sanctions' && ints.length >= 2) out.target = ints[0]!;
  if (ints.length) out.playedBy = ints[ints.length - 1]!;
  const expires = intsOf(o)[0];
  if (expires !== undefined) {
    out.expiresAfterTurn = expires;
    out.untilTurn = type !== undefined && EXPIRES_AT_NEXT_TURN.has(type) ? expires : expires + 1;
  }
  return out;
}

/**
 * The cards in effect, from a decoded LatestGameInfo's CURRENT GameStanding (its `ActiveCards`:
 * each a `warlight.shared.ActiveCard { Card, ExpiresAfterTurn }`, the card being the play order
 * that started it). Fields are minified, so they are found by type name and read order (read from
 * the client bundle). Loose: an unexpected shape yields fewer entries, never an error.
 *
 * UNVERIFIED live (#163): the reader follows the client bundle's ActiveCard and play-order
 * readers, but no live board carrying an active card has been decoded yet, and whether a fogged
 * player sees the cards played on others (card plays can be fogged) is not known.
 */
export function readActiveCards(info: unknown): ActiveCard[] {
  const out: ActiveCard[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
      return;
    }
    if (!isObj(v)) return;
    if (typeof v.$type === 'string' && ACTIVE_CARD.test(v.$type)) {
      const card = activeCardOf(v);
      if (card) out.push(card);
      return;
    }
    for (const [k, f] of Object.entries(v)) if (k !== '$type') walk(f, depth + 1);
  };
  const standing = currentStanding(info);
  if (standing) walk(standing, 0);
  return out;
}

const GAME_TURN = /\.GameTurn$/;
const REINFORCEMENT_PLAY = /\.GameOrderPlayCardReinforcement$/;

/**
 * #427: who played a Reinforcement card in the last turn, from a decoded LatestGameInfo's `GameTurn` — the
 * turn just resolved: its order list, every player's orders in it that this player may see — and that
 * turn's number (1-based: the GameTurn carries it 0-based). In-game player ids, in order; `undefined` when
 * the info carries no readable GameTurn. Never walks my pending orders (the info's own order list).
 *
 * VERIFIED live 2026-11-22 (read-only GetLatestGameInfo on games in progress): the info carries one
 * `warlight.shared.GameTurn` { null, the order list, int32 turn (0-based: one less than the turns
 * completed), a date }; a card play there is `GameOrderPlayCard<X>` { its own fields, the card GUID, the
 * player (in-game id), its result (pointing back at the order), null } — a Reinforcement play has no own
 * field and no armies. In a game with `CardPlayingsFogged` false an opponent's Reinforcement play showed
 * though none of its deploys were in view. Whether a fogged game hides them was not seen; callers read
 * this only when the game does not fog card plays.
 */
export function readTurnReinforcementPlays(info: unknown): { turn: number; players: number[] } | undefined {
  if (!isObj(info)) return undefined;
  const turn = fields(info).find((v): v is DecodedRecord => isObj(v) && typeof v.$type === 'string' && GAME_TURN.test(v.$type));
  if (!turn) return undefined;
  const own = fields(turn);
  const ints = own.filter((v): v is number => typeof v === 'number' && Number.isInteger(v));
  const orders = own.find((v): v is unknown[] => Array.isArray(v));
  if (ints.length !== 1 || !orders) return undefined;
  const players: number[] = [];
  for (const o of orders) {
    if (!isObj(o) || typeof o.$type !== 'string' || !REINFORCEMENT_PLAY.test(o.$type)) continue;
    const player = fields(o).filter((v): v is number => typeof v === 'number' && Number.isInteger(v)).at(-1);
    if (player !== undefined) players.push(player);
  }
  return { turn: ints[0]! + 1, players };
}
