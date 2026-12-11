// #791 item 7: warapp_move_order — where each of my attack/transfer orders falls in this turn's move sequence against
// every other player's moves, with Order Priority / Order Delay plays (mine, or others' when known or stated). Read-only:
// one GameFeed read (no map) and this server's own stores (the decision log's kept turns, #693; the kept first mover,
// #127). Pure model: src/analysis/move-timing.ts.
import { ordersMoves } from '../analysis/static-seats.js';
import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { moveTiming, type Relation, type TimingPlayer } from '../analysis/move-timing.js';
import type { WarappClient } from '../client.js';
import { readDecisionLog } from '../decision-log.js';
import { projectFirstMover, readFirstMover } from '../move-order.js';
import { currentTurn, gameIdArg, readAnnotations, respond, untrustedDescription } from './common.js';
import { lookupMeta } from './hints.js';
import { turnOrderFor } from './turn-order.js';

/** My moves reported when none are named. */
export const DEFAULT_TIMING_MOVES = 5;

export const SNAKE_NOTE =
  'The rounds (VERIFIED live 2026-12-01 on 247 attack phases of finished games): moves run one per player per round in ' +
  "the turn's order, reversed every round (A B C, C B A, …), so a player's j-th move runs in round j. Against your move k " +
  'its moves 1..k-1 run before, its move k before when it is before you in the turn order and k is odd (or after you and ' +
  'k even), the rest after. An order that cannot run hands its slot to that player\'s next order, so count the orders ' +
  'that will run. Players by GameFeed id.';

export const CARD_NOTE =
  "Card plays are applied from the client's own help text (read from its code, not verified live): Order Priority puts " +
  'its players first in the turn order (more cards before fewer; equal counts keep the drawn order); an Order Delay holds ' +
  "its player's moves below the card until the other players' have run, and when several play one the delayed moves mix " +
  'as they would have run. One Order Delay per player is modelled. These answers are approximate.';

const RANDOM_NOTE = 'This game draws its move order afresh every turn (Random): nothing kept says this turn\'s; give `move_order` if you know it.';

const cardArg = z.object({
  player: z.number().int().optional().describe('GameFeed id of the player who plays it; omit for me.'),
  card: z.enum(['Order Priority', 'Order Delay']),
  count: z.number().int().min(1).max(10).optional().describe('Order Priority only: how many that player plays (default 1).'),
  before: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe("Order Delay only: the card sits above that player's move `before` (1-based, as warapp_submit_turn takes it); omit for the end of the list (no effect)."),
});

interface Basis {
  player: number;
  relation: Relation | null;
  source: 'given' | 'projected' | `first-mover:${string}` | 'unknown';
  /** Whether the relation rests on the verified rule (a kept turn projected, or a first mover the user gave). */
  verified: boolean;
  fromTurn?: number;
  conflict?: true;
}

export function registerMoveTimingTool(
  server: McpServer,
  client: WarappClient,
  dir: () => string,
  identity: () => Promise<number | undefined>,
): void {
  server.registerTool(
    'warapp_move_order',
    {
      title: 'Where my orders fall in the war.app move order',
      description: untrustedDescription(
        "Say where each of my attack/transfer orders falls in this turn's move sequence against every other player's " +
          'moves — for timing a move with an ally ("he leaves by his 4th move; my attack must run after"). For each of my ' +
          'moves (`moves`, 1-based, default 1–5): its round, its place in the round when every relation is known, and per ' +
          'player `theirMovesBefore` (its moves 1..n run before mine, `all`, or null with `either` when its place in the ' +
          'order is unknown) and a line. Each player\'s place this turn comes from `move_order` when given (this turn\'s ' +
          'order, first mover first, me included), else the turns this server kept, projected by the verified cycle rule, ' +
          'else (two players) the kept first mover; `basis` says which. `cards` applies Order Priority / Order Delay plays ' +
          "(mine or others'); those answers are `approximate` (the client's help text, not verified live). Read-only: one " +
          'GameFeed read, no board read.',
      ),
      _meta: lookupMeta(['move order', 'turn order', 'who moves first', 'order timing', 'order delay', 'order priority']),
      annotations: readAnnotations('Where my war.app orders fall in the move order'),
      inputSchema: z.object({
        game_id: gameIdArg,
        moves: z.array(z.number().int().min(1).max(200)).min(1).max(30).optional().describe('My moves to place, 1-based in my list (default 1–5).'),
        move_order: z
          .array(z.number().int())
          .min(2)
          .max(200)
          .optional()
          .describe("This turn's move order before any card, first mover first, as GameFeed ids, me included (e.g. read from the game's Move Order, or stated by a player)."),
        cards: z.array(cardArg).max(40).optional().describe('Order Priority / Order Delay plays this turn, mine or (when known or stated) others\'.'),
        players: z.array(z.number().int()).max(200).optional().describe('List only these players (GameFeed ids); default every other player still playing. `slot` always counts every opponent still playing.'),
      }),
    },
    async ({ game_id, moves, move_order, cards, players: only }) => {
      const game = await client.getGame(game_id, { settings: true, map: false });
      const turn = currentTurn(game);
      if (game.state !== 'Playing' || turn === null) {
        throw new McpToolError(`Game ${game.id} is not being played (state ${game.state}): there is no turn to order.`);
      }
      const log = await readDecisionLog(dir(), game.id).catch(() => undefined);
      const me = log?.playerId ?? (await identity());
      if (me === undefined) throw new McpToolError('Cannot tell which seat is yours: no turn of this game is kept and the signed-in account did not read.');
      if (game.players.find((p) => p.id === me)?.state !== 'Playing') throw new McpToolError(`Your seat (${me}) is not playing in game ${game.id}.`);
      const seated = new Set(game.players.map((p) => p.id));
      // #971: an AI playing a surrendered or booted seat still moves; a static seat does not.
      const others = game.players.filter((p) => p.id !== me && ordersMoves(p, game.endRules)).map((p) => p.id);
      for (const id of [...(only ?? []), ...(cards ?? []).flatMap((c) => (c.player === undefined ? [] : [c.player]))]) {
        if (!seated.has(id)) throw new McpToolError(`Player ${id} is not in game ${game.id}.`);
      }
      if (move_order && (!move_order.includes(me) || move_order.some((id) => !seated.has(id)) || new Set(move_order).size !== move_order.length)) {
        throw new McpToolError('`move_order` must list players of this game once each, you included (GameFeed ids, first mover first).');
      }

      const basis = await basisFor({ dir: dir(), game, me, turn, others, moveOrder: move_order, log });
      const shown = only ? basis.filter((b) => only.includes(b.player)) : basis;
      const plays = (who: number | undefined) => (cards ?? []).filter((c) => (c.player ?? me) === (who ?? me));
      const priorityOf = (who: number) => plays(who).filter((c) => c.card === 'Order Priority').reduce((n, c) => n + (c.count ?? 1), 0);
      const delayOf = (who: number) => {
        const at = plays(who)
          .filter((c) => c.card === 'Order Delay' && c.before !== undefined)
          .map((c) => c.before!);
        return at.length ? Math.min(...at) : undefined;
      };
      // #793: the slot is my place among every opponent still playing, so every one is timed; `players` filters the output only.
      const timingPlayers: TimingPlayer[] = basis.map((b) => {
        const priority = priorityOf(b.player);
        const delayBefore = delayOf(b.player);
        return { player: b.player, relation: b.relation, ...(priority ? { priority } : {}), ...(delayBefore !== undefined ? { delayBefore } : {}) };
      });
      const myPriority = priorityOf(me);
      const myDelay = delayOf(me);
      const result = moveTiming({
        moves: moves ?? Array.from({ length: DEFAULT_TIMING_MOVES }, (_, i) => i + 1),
        players: timingPlayers,
        me: { ...(myPriority ? { priority: myPriority } : {}), ...(myDelay !== undefined ? { delayBefore: myDelay } : {}) },
      });
      const notes = [SNAKE_NOTE, ...(result.approximate ? [CARD_NOTE] : []), ...(!cyclicOf(game) && !move_order ? [RANDOM_NOTE] : [])];
      return respond(undefined, ['compact'], () => ({
        game: { id: game.id, moveOrder: game.settings?.moveOrder ?? null },
        turn,
        me,
        approximate: result.approximate,
        basis: shown,
        moves: only ? result.moves.map((m) => ({ ...m, players: m.players.filter((x) => only.includes(x.player)) })) : result.moves,
        notes,
      }));
    },
  );
}

async function basisFor(a: {
  dir: string;
  game: Parameters<typeof turnOrderFor>[0]['game'];
  me: number;
  turn: number;
  others: number[];
  moveOrder: number[] | undefined;
  log: Awaited<ReturnType<typeof readDecisionLog>> | undefined;
}): Promise<Basis[]> {
  const { me, others, turn } = a;
  if (a.moveOrder) {
    const mine = a.moveOrder.indexOf(me);
    return others.map((player) => {
      const i = a.moveOrder!.indexOf(player);
      return { player, relation: i < 0 ? null : i < mine ? 'before' : 'after', source: i < 0 ? 'unknown' : 'given', verified: false };
    });
  }
  const read = a.log ? await turnOrderFor({ dataDir: a.dir, game: a.game, me, log: a.log }) : undefined;
  const kept = others.length === 1 && cyclicOf(a.game) ? await readFirstMover(a.dir, a.game.id, me) : undefined;
  return others.map((player): Basis => {
    const o = read?.perOpponent.find((p) => p.player === player);
    if (o?.thisTurn) return { player, relation: o.thisTurn, source: 'projected', verified: true, ...(o.fromTurn !== undefined ? { fromTurn: o.fromTurn } : {}) };
    if (kept) {
      const first = projectFirstMover(kept, turn);
      return {
        player,
        relation: first === 'me' ? 'after' : 'before',
        source: `first-mover:${kept.source}`,
        // As #215 judges it (verifiedFirstMover): one the user gave; the award and an inference are not verified.
        verified: kept.source === 'explicit',
        fromTurn: kept.turn,
      };
    }
    return { player, relation: null, source: 'unknown', verified: false, ...(o?.conflict ? { conflict: true as const } : {}) };
  });
}

const cyclicOf = (game: { settings?: { moveOrder?: string } }) => game.settings?.moveOrder === 'Cycle' || game.settings?.moveOrder === 'NoLuckCycle';
