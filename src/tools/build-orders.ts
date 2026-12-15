// #814: warapp_build_orders — the orders warapp_submit_turn accepts, built from intents (take / hold / strike / move /
// deploy, cards to play, moves to send late). The pure part is src/analysis/build-orders.ts; this reads the game as
// warapp_plan_turn does (livePlanSetup, award not read or written: the same board, income, card armies and estimates),
// plays the cards, builds the orders and runs warapp_submit_turn's own validator (`validateTurn`) on them.
// Read-only: it writes nothing (no board cache, award, outlook or decision log).
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { buildOrders, holdStates, type BuildIntent } from '../analysis/build-orders.js';
import { neutralizeSeats, staticSeats } from '../analysis/static-seats.js';
import { CARD_ORDER_PRIORITY, CARD_REINFORCEMENT, cardsToShed, cardTypeByName, cardTypeName, normalizeGuid, reinforcementArmies, type Card } from '../cards.js';
import { inGameOf } from '../live.js';
import { gameIdArg, readAnnotations, respond, untrustedDescription, viewArg } from './common.js';
import { lookupMeta } from './hints.js';
import { loadLiveGame, type LiveContext } from './live-context.js';
import { resolveMe } from './live.js';
import { mapOf } from './map.js';
import { resolveTerritory } from './resolve.js';
import { resolveTeamsFor } from './team-source.js';
import { truceBreaksIn } from '../analysis/relations.js';
import { ledgerTruces, readLedger } from '../relations-store.js';
import { teamCardLimit } from '../team-cards.js';
import { teammatesOf } from '../teams.js';
import { allyAttackLine, attacksOnAllies, readModAlliances } from './mod-alliances.js';
import { commanderUncheckedLine, isCommanderUnchecked } from './off-thread.js';
import {
  boardHistory,
  breaksText,
  commanderCheck,
  currentTurn,
  friendsOf,
  livePlanSetup,
  mustPlayCard,
  requirePlayingSeat,
  requireTurnPhase,
  validateTurn,
} from './turn.js';

/**
 * #829: why warapp_submit_turn would refuse the built orders, by the submit's own checks: `orders` its validator
 * (`validateTurn`), `must-use-card` the hand left over the limit (error 51), `truce` an attack on a territory an active
 * or in-notice agreement covers, `attack-ally` one on a Diplomacy 2 ally, `commander-risk` my commander left takeable.
 * `override` names the submit argument that sends them anyway (ask the owner first).
 */
export type BuildRefusalCode = 'orders' | 'must-use-card' | 'truce' | 'attack-ally' | 'commander-risk';

const VIEWS = ['compact', 'full'] as const;
/** The most intents one call takes. */
export const MAX_INTENTS = 60;
/** Cards this tool plays by name: the ones with no target. */
const UNTARGETED = new Set([CARD_REINFORCEMENT, CARD_ORDER_PRIORITY]);

const ref = z.union([z.number(), z.string().min(1).max(200)]);
const chanceArg = z.number().min(0.01).max(1);
const intentArg = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('take'),
    territory: ref.describe('Territory to capture (neutral or enemy): id or name.'),
    armies: z.coerce.number().int().min(1).optional().describe('Attackers to send; default the fewest that win at `win_chance`.'),
    win_chance: chanceArg.optional().describe("Size for this chance (0–1); default the planner's: certain without luck, 0.95 with it."),
    from: ref.optional().describe('Your territory to attack from; default the stack beside it with the most armies free.'),
  }),
  z.object({
    kind: z.literal('strike'),
    territory: ref.describe("An enemy territory: sized to take it even if its owner deploys its whole estimate there first."),
    win_chance: chanceArg.optional(),
    from: ref.optional(),
  }),
  z.object({
    kind: z.literal('hold'),
    territory: ref.describe('Your territory to hold.'),
    against: z
      .union([z.enum(['stacks', 'deploy']), z.coerce.number().int().min(0)])
      .optional()
      .describe('"deploy" (default): the strongest opponent\'s stacks beside it plus its whole deploy estimate; "stacks": its stacks alone; a number: that many attackers.'),
  }),
  z.object({
    kind: z.literal('move'),
    from: ref,
    to: ref.describe('A neighbour: yours (a transfer) or not (an attack, sent as given).'),
    armies: z.union([z.coerce.number().int().min(1), z.literal('all')]).describe('Armies, or "all" free to move (its own and deploys, less the guard and any hold).'),
  }),
  z.object({
    kind: z.literal('deploy'),
    territory: ref,
    armies: z.coerce.number().int().min(1),
  }),
]);

type IntentArg = z.infer<typeof intentArg>;

export function registerBuildOrdersTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_build_orders',
    {
      title: 'Build valid orders from intents in a war.app game',
      description: untrustedDescription(
        'Turn what you want this turn into the `orders` warapp_submit_turn (and warapp_check_plan) take, in an in-progress ' +
          'war.app (Warzone) game, keeping the rules hand-built orders trip on. `intents`, funded in the order given (explicit ' +
          'deploys first): `take` (sized at the game\'s kill rates, luck and rounding — the fewest attackers that win at ' +
          '`win_chance`, certain without luck — from the stack beside it with the most armies free, the shortfall deployed ' +
          'there), `strike` (an enemy territory, sized to land even if its owner deploys its whole estimate there first), ' +
          '`hold` (deploys until it stands against the strongest opponent\'s stacks beside it plus its deploy, or `against`), ' +
          '`move` (a transfer or attack as given; "all" = what is free to move), `deploy`. Deploys stay within the income ' +
          '(the card armies played included) and, under Local Deployment, within each held bonus\'s pool; one army stays as ' +
          'the guard; without Multi-Attack armies that moved in this turn never move on; under No-Split one order per ' +
          'territory, sized for its whole stack (a hold there and an order out of it are never both ordered). Two intents ' +
          'on one source and target are sent as one order. Moves are ordered: transfers, sure captures, neutrals, attacks into stacks, then `late` territories\' ' +
          'moves last. `cards` plays Reinforcement / Order Priority cards by name or id (default: what warapp_plan_turn plays, ' +
          'forced discards included); targeted cards go into the orders by hand. Every army of the income is deployed ' +
          '(`leftover`: inside each pool, then on `leftover_to`, else your busiest deploy). Returns `orders`, `unfunded` ' +
          '(each intent not ordered: what it needs, the most it could have, the shortfall, why — nothing is spent on it, ' +
          'but a `deploy` places the part the income or its pool allows), `holds` (each `hold` intent: `holds` already, `funded` with its ' +
          '`deploy`, or `unfunded`), `leftover`, and `valid`: false when ' +
          'warapp_submit_turn would refuse the orders, by its own checks — `refusals` (code `orders` its validator, ' +
          '`must-use-card` the hand over the limit, `truce` a truce-covered target, `attack-ally` a Diplomacy 2 ally, ' +
          '`commander-risk` the commander left takeable; `override` names the submit argument that sends them anyway) and ' +
          '`refusal` (the first). Read-only.',
      ),
      _meta: lookupMeta(['build orders', 'make orders', 'orders from intents', 'size my attacks', 'valid orders']),
      annotations: readAnnotations('Build war.app orders from intents'),
      inputSchema: z.object({
        game_id: gameIdArg,
        intents: z.array(intentArg).min(1).max(MAX_INTENTS),
        cards: z.array(z.string().min(1).max(64)).max(10).optional().describe('Cards to play (Reinforcement, Order Priority), by type name or id. Default: as warapp_plan_turn.'),
        late: z.array(ref).max(MAX_INTENTS).optional().describe('Territories whose moves (into or out of them) go after every other move.'),
        leftover_to: ref.optional().describe('Your territory for armies no intent uses (after each Local Deployment pool\'s own).'),
        view: viewArg(VIEWS, 'compact (default): orders, unfunded intents, leftover, validity; "full" adds one row per intent.'),
      }),
    },
    async ({ game_id, intents, cards: cardRefs, late, leftover_to, view }) => {
      const feed = await ctx.client.getGame(game_id, { settings: true });
      requireTurnPhase(feed);
      const map = mapOf(feed);
      const seat = await resolveMe(ctx, feed.players, undefined);
      requirePlayingSeat(feed, seat);
      const { game, me, known: teamsKnown } = await resolveTeamsFor(ctx, feed, seat);
      const turn = currentTurn(game);
      const [{ territories, info }, history] = await Promise.all([loadLiveGame(ctx, game), boardHistory(ctx, game, me, turn)]);
      const setup = await livePlanSetup(ctx, { game, map, me, turn, territories, info, history, award: false, teamsKnown });
      const tid = (r: string | number) => resolveTerritory(map, r).id;
      const named = (id: number) => ({ id, name: map.territories.find((t) => t.id === id)?.name ?? String(id) });

      // The cards: as warapp_plan_turn plays them, or the ones named.
      const warnings: string[] = [];
      // #837 item 7: the income warapp_submit_turn checks (`modelled`): what my gold buys in a commerce game, else the
      // board's income after the Sanctions on me. The deploy total and the commander check both read it.
      const base = setup.commerce ? setup.commerce.armies : setup.sanction.income;
      let plays: Card[] = setup.cards.plays;
      let discards: Card[] = setup.cards.discards;
      if (cardRefs) {
        plays = [];
        discards = [];
        for (const r of cardRefs) {
          const guid = normalizeGuid(r.trim());
          const type = guid === undefined ? cardTypeByName(r) : undefined;
          const card = setup.myCards.find((c) => (guid !== undefined ? c.id === guid : c.type === type) && !plays.includes(c));
          if (!card) throw new McpToolError(`No card "${r}" left in your hand to play.`, { hint: 'warapp_plan_turn lists your hand under `cards`.' });
          if (!UNTARGETED.has(card.type))
            throw new McpToolError(`${cardTypeName(card.type)} needs a target: add its play to the orders by hand.`, {
              hint: 'warapp_submit_turn takes targeted card plays (card, target, player, from/to).',
            });
          plays.push(card);
        }
      }
      const cardArmies = plays.reduce((s, c) => s + (c.type === CARD_REINFORCEMENT ? (reinforcementArmies(c, setup.rules) ?? 0) : 0), 0);
      const income = base + cardArmies;

      const toIntent = (a: IntentArg): BuildIntent => {
        switch (a.kind) {
          case 'take':
            return { kind: 'take', territory: tid(a.territory), ...(a.armies !== undefined ? { armies: a.armies } : {}), ...(a.win_chance !== undefined ? { winChance: a.win_chance } : {}), ...(a.from !== undefined ? { from: tid(a.from) } : {}) };
          case 'strike':
            return { kind: 'strike', territory: tid(a.territory), ...(a.win_chance !== undefined ? { winChance: a.win_chance } : {}), ...(a.from !== undefined ? { from: tid(a.from) } : {}) };
          case 'hold':
            return { kind: 'hold', territory: tid(a.territory), ...(a.against !== undefined ? { against: a.against } : {}) };
          case 'move':
            return { kind: 'move', from: tid(a.from), to: tid(a.to), armies: a.armies };
          case 'deploy':
            return { kind: 'deploy', territory: tid(a.territory), armies: a.armies };
        }
      };
      const board = neutralizeSeats(setup.board, staticSeats(game.players, game.endRules, me.id));
      const built = buildOrders({
        graph: setup.graph,
        board,
        me: me.id,
        friends: friendsOf(game.players, me),
        income,
        estimateOf: (p) => setup.estimates.find((e) => e.playerId === p)?.estimate,
        settings: setup.settings,
        intents: intents.map(toIntent),
        ...(late?.length ? { late: late.map(tid) } : {}),
        ...(leftover_to !== undefined ? { leftover: tid(leftover_to) } : {}),
      });

      const orders = [
        ...discards.map((c) => ({ kind: 'discard' as const, card: c.id })),
        ...plays.map((c) => ({ kind: 'card' as const, card: c.id })),
        ...built.deploys.map((d) => ({ kind: 'deploy' as const, territory: d.territory, armies: d.armies })),
        ...built.moves.map((m) => ({ kind: 'move' as const, from: m.from, to: m.to, armies: m.armies })),
      ];
      // warapp_submit_turn's own checks on the result (#829): the validator (its deploy total, pools, sources, guard,
      // No-Split), the hand limit, the truces, the Diplomacy 2 allies and the commander's safety, as the submit runs them.
      const refusals: { code: BuildRefusalCode; text: string; override?: string }[] = [];
      // The hand limit (error 51): the team's in a team game, binding only on the last to commit, as the submit counts it.
      const used = plays.length + discards.length;
      const teamLimit =
        setup.owners.length > 1 ? teamCardLimit(setup.hand, setup.rules, teammatesOf(game.players, me), setup.seen.teammateOrders) : undefined;
      const shed = teamLimit ? (teamLimit.binding ? teamLimit.shed : 0) : cardsToShed(setup.hand, setup.rules);
      if (used < shed)
        refusals.push({ code: 'must-use-card', text: mustPlayCard(teamLimit ? teamLimit.left : setup.hand, setup.rules, shed, used, teamLimit !== undefined).message });
      const sentMoves = built.moves.map((m) => ({ from: m.from, to: m.to }));
      if (ctx.dataDir && turn !== null) {
        const breaks = truceBreaksIn({
          agreements: ledgerTruces(await readLedger(ctx.dataDir, game.id, me.id)),
          graph: setup.graph,
          board: setup.seen,
          me: me.id,
          turn,
          players: game.players.map((p) => ({
            id: p.id,
            isAI: p.isAI,
            humanTurnedIntoAI: p.humanTurnedIntoAI,
            ...(p.state !== undefined ? { state: p.state } : {}),
            ...(p.team !== undefined ? { team: p.team } : {}),
          })),
          moves: sentMoves,
          bombs: [],
        });
        if (breaks.length)
          refusals.push({
            code: 'truce',
            text: breaksText(breaks, built.moves.map((m) => ({ from: { id: m.from }, to: { id: m.to } }))),
            override: 'break_agreement',
          });
      }
      const allyOwner = (id: number) => {
        const o = setup.seen.territories.find((t) => t.territoryId === id)?.owner;
        return o?.kind === 'player' ? o.playerId : undefined;
      };
      const allyHits = attacksOnAllies(await readModAlliances(ctx, game, me), sentMoves, allyOwner);
      if (allyHits.length)
        refusals.push({
          code: 'attack-ally',
          text: `These orders attack a ${allyHits[0]!.mod} ally: ${allyHits.map((a) => allyAttackLine(a, (t) => `${t}`)).join('; ')}.`,
          override: 'attack_ally',
        });
      if (game.settings?.commanders === true) {
        const checked = await commanderCheck(ctx, {
          game,
          me,
          map,
          seen: setup.seen,
          turn,
          info,
          hand: setup.hand,
          income: base,
          ...(teamsKnown ? {} : { teamsKnown: false }),
          deploys: built.deploys.map((d) => ({ territoryId: d.territory, armies: d.armies })),
          moves: built.moves.map((m) => ({ from: m.from, to: m.to, armies: m.armies })),
          orderPriority: plays.some((c) => c.type === CARD_ORDER_PRIORITY),
        });
        // #1066 review: a check the plan worker could not run is said, never read as safe.
        if (isCommanderUnchecked(checked)) warnings.push(commanderUncheckedLine(checked));
        else if (checked?.risk && checked.text) refusals.push({ code: 'commander-risk', text: checked.text, override: 'accept_commander_risk' });
      }
      const myInGameId = inGameOf(me);
      if (myInGameId !== undefined) {
        try {
          const v = validateTurn({
            map,
            board: territories,
            myInGameId,
            income,
            guard: game.settings?.oneArmyStandsGuard ?? true,
            deploys: built.deploys.map((d) => ({ territory: named(d.territory), armies: d.armies })),
            moves: built.moves.map((m) => ({ from: named(m.from), to: named(m.to), armies: m.armies })),
            localDeployments: game.settings?.localDeployments ?? false,
            noSplit: game.settings?.noSplit ?? false,
            multiAttack: game.settings?.multiAttack ?? false,
          });
          warnings.push(...v.warnings);
        } catch (e) {
          refusals.unshift({ code: 'orders', text: e instanceof Error ? e.message : String(e) });
        }
      }
      const holds = holdStates(built.rows);
      return respond(view, VIEWS, (v) => ({
        game: { id: game.id },
        ...(turn !== null ? { turn } : {}),
        income,
        ...(cardArmies ? { cardArmies } : {}),
        orders,
        unfunded: built.unfunded.map(({ status: _s, ...u }) => u),
        // #842 item 4: one line per hold intent (stands already / funded with n / unfunded); absent without one.
        ...(holds.length ? { holds } : {}),
        ...(built.leftover.length ? { leftover: built.leftover } : {}),
        valid: refusals.length ? false : myInGameId === undefined ? null : true,
        ...(refusals.length ? { refusal: refusals[0]!.text, refusals } : {}),
        ...(warnings.length ? { warnings } : {}),
        ...(v === 'full' ? { intents: built.rows } : {}),
      }));
    },
  );
}
