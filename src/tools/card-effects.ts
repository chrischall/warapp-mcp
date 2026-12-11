// PLAN-TEAMS D3: the cards in effect on the live board that warapp_plan_turn and warapp_check_plan
// rely on — a Diplomacy card between me and a player (T9) and Sanctions on me — read by the
// unverified active-card decoder (`readActiveCards`, #163) and kept only when `cardsInEffect` is
// sure of them. Never throws: an unreadable board means no card.

import { cardDuration, cardsInEffect, sanctionedIncome, type CardsInEffect, type EffectPlayer } from '../analysis/cards-in-effect.js';
import { readActiveCards, type ActiveCard } from '../cards.js';
import { playersByInGameId } from '../live.js';
import type { Game, Player } from '../normalize.js';

/** {@link cardsInEffect} for `me` in `game` from a decoded LatestGameInfo; empty when nothing reads. */
export function boardCardsInEffect(game: Pick<Game, 'players' | 'settings'>, me: Pick<Player, 'id'>, turn: number | null, info: unknown): CardsInEffect {
  let active: ReturnType<typeof readActiveCards> = [];
  try {
    active = readActiveCards(info);
  } catch {
    active = [];
  }
  const players = new Map<number, EffectPlayer>();
  for (const [inGame, p] of playersByInGameId(game.players))
    players.set(inGame, { id: p.id, ...(p.team !== undefined ? { team: p.team } : {}), ...(p.state !== undefined ? { state: p.state } : {}) });
  return cardsInEffect({ active, players, me: me.id, turn, settings: game.settings });
}

/** The warning every plan relying on a decoded card carries. */
export const CARDS_IN_EFFECT_UNVERIFIED =
  'The cards in effect are read from the live board by an unverified decoder (#163, PLAN-TEAMS D3): check them in the game.';

/**
 * My income this turn under the Sanctions on me (the client bundle's rule), with the warning that says
 * so — or the income unchanged and why not, under Local Deployment (how the cut is taken from the
 * bonus pools is not modelled).
 */
export function sanctionMyIncome(
  income: number,
  effect: CardsInEffect,
  opts: { localDeployments?: boolean },
): { income: number; applied: boolean; unmodelled: boolean; warnings: string[] } {
  if (!effect.sanctionsOnMe.length) return { income, applied: false, unmodelled: false, warnings: [] };
  const pcts = effect.sanctionsOnMe.map((s) => s.percentage);
  const pctText = pcts.map((p) => `${Math.round(p * 100)}%`).join(' then ');
  const until = Math.max(...effect.sanctionsOnMe.map((s) => s.untilTurn));
  if (opts.localDeployments)
    return {
      income,
      applied: false,
      unmodelled: true,
      warnings: [
        `Sanctions are on you (${pctText}, until turn ${until}): under Local Deployment the plan does not know which pools the cut comes from, so it plans on ${income} — deploy what the game shows.`,
      ],
    };
  const cut = sanctionedIncome(income, pcts);
  return {
    income: cut,
    applied: true,
    unmodelled: false,
    warnings: [`Sanctions are on you (${pctText}, until turn ${until}): the plan's income is ${cut}, not ${income} (the client's rule, rounded to the nearest).`],
  };
}

/** #997: one card in effect as the tools show it, players by GameFeed id (`null`: an id this game does not seat). */
export interface ActiveCardRow {
  card: string;
  playedBy: number | null;
  /** Diplomacy: the two players who cannot attack each other. */
  players?: (number | null)[];
  /** Sanctions: the player whose income it cuts. */
  target?: number | null;
  /** The first turn it binds (`untilTurn` − the game's Duration for the card), when the settings give a Duration. */
  fromTurn?: number;
  /** The turn it is gone by (the client's "Expires turn N"). */
  untilTurn?: number;
  /** It names me. */
  onMe: boolean;
  /** The plan relies on it (`cardsInEffect` is sure of it: a Diplomacy card cancels attacks, Sanctions cut income). */
  relied: boolean;
}

export interface ActiveCardsView {
  cards: ActiveCardRow[];
  /** Why a card naming me was read but not relied on (`cardsInEffect`'s `unsure`). */
  unsure?: string[];
  note: string;
}

/** #997: the note beside every list of cards in effect. */
export const ACTIVE_CARDS_NOTE =
  "The cards in effect on the board, from the live board's ActiveCards (#163): a Diplomacy card was confirmed live once in the " +
  "game's card panel; the decoder's other fields are not. `relied`: the plan acts on it (no attack on a Diplomacy partner, Sanctions cut income).";

/**
 * #997: every card in effect the board's ActiveCards carry, sure or not — card, who played it, whom it names, the turns
 * it binds — for warapp_get_game, warapp_plan_turn and the turn queue. `undefined` when none reads (or the read fails).
 */
export function activeCardsView(game: Pick<Game, 'players' | 'settings'>, me: Pick<Player, 'id'>, turn: number | null, info: unknown): ActiveCardsView | undefined {
  let active: ActiveCard[] = [];
  try {
    active = readActiveCards(info);
  } catch {
    return undefined;
  }
  if (!active.length) return undefined;
  const byInGame = playersByInGameId(game.players);
  const feed = (inGame: number | undefined): number | null => (inGame === undefined ? null : (byInGame.get(inGame)?.id ?? null));
  const effect = boardCardsInEffect(game, me, turn, info);
  const cards = active.map((c): ActiveCardRow => {
    const players = c.players?.map(feed);
    const target = c.target !== undefined ? feed(c.target) : undefined;
    const duration = cardDuration(game.settings, c.card);
    const fromTurn = c.untilTurn !== undefined && duration !== undefined ? c.untilTurn - duration : undefined;
    const named = [...(players ?? []), ...(target !== undefined ? [target] : [])];
    const onMe = named.includes(me.id);
    let relied = false;
    if (c.card === 'Diplomacy' && players && players.length === 2) {
      const other = players[0] === me.id ? players[1] : players[1] === me.id ? players[0] : undefined;
      relied =
        other !== undefined
          ? effect.diplomacy.some((d) => d.player === other && d.untilTurn === c.untilTurn)
          : (effect.diplomacyOthers ?? []).some(
              (d) => d.untilTurn === c.untilTurn && d.players.includes(players[0] as number) && d.players.includes(players[1] as number),
            );
    } else if (c.card === 'Sanctions' && target != null) {
      relied = [...effect.sanctionsOnMe, ...effect.sanctionsOnOthers].some((x) => x.player === target && x.untilTurn === c.untilTurn);
    }
    return {
      card: c.card,
      playedBy: feed(c.playedBy),
      ...(players ? { players } : {}),
      ...(target !== undefined ? { target } : {}),
      ...(fromTurn !== undefined ? { fromTurn } : {}),
      ...(c.untilTurn !== undefined ? { untilTurn: c.untilTurn } : {}),
      onMe,
      relied,
    };
  });
  return { cards, ...(effect.unsure.length ? { unsure: effect.unsure } : {}), note: ACTIVE_CARDS_NOTE };
}

/** #997: the cards in effect in one line for the turn queue ("Diplomacy 7176543229↔me until turn 6 (relied)"). */
export function activeCardsLine(view: ActiveCardsView, me: number): string {
  const who = (p: number | null | undefined) => (p === me ? 'me' : p === null || p === undefined ? '?' : String(p));
  return view.cards
    .map((c) => {
      const on = c.players ? c.players.map(who).join('↔') : c.target !== undefined ? `on ${who(c.target)}` : '';
      const turns = c.untilTurn !== undefined ? ` until turn ${c.untilTurn}` : '';
      return `${c.card}${on ? ` ${on}` : ''}${turns}${c.relied ? ' (relied)' : ''}`;
    })
    .join('; ');
}
