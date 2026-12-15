// Alliances kept by a mod the game runs (Diplomacy 2, mod 191: src/mods/diplomacy-2.ts) for the turn and diplomacy
// tools, and the read-only warapp_get_mod_alliances. Where the data lives: src/mod-alliances.ts. Alliances and proposals VERIFIED live 2026-12-15; breaks and alerts not.
//
// A game that does not run such a mod (its GameFeed settings' mod ids, src/normalize.ts) costs nothing: no
// request, no change to any plan. In a game that does, one GameRefresh (details, no chat) per read.
// Never throws: a failed or unreadable read is `unreadable`, never "no alliance".

import { McpToolError } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Game, Player } from '../normalize.js';
import { inGameOf, playersByInGameId } from '../live.js';
import { readMyOrderList } from '../my-orders.js';
import { fetchModData } from './mod-state.js';
import {
  allianceMismatches,
  allyAttacksIn,
  allianceStateOf,
  breakAlerts,
  breaksInOrders,
  modPairs,
  myAllies,
  othersAlliances,
  type AllyAttack,
} from '../mod-alliances.js';
import { allianceModOf, type AllianceMod } from '../mod-host/registry.js';
import type { ModAllianceState } from '../mod-sdk.js';
import { currentTurn, gameIdArg, readAnnotations, respond, untrustedDescription, untrustedText } from './common.js';
import { lookupMeta } from './hints.js';
import { readLatestBoard, type LiveContext } from './live-context.js';
import { resolveMe } from './live.js';
import { resolvePlayer } from './resolve.js';

/** How every result that carries mod alliances says where they come from. */
export const modAlliancesNote = (mod: AllianceMod): string =>
  `${mod.name} (mod ${mod.id}) alliances, ` + "read from the game details (the web client's GameRefresh: the mod's public " +
  'data and your own): alliances and proposals to you verified live 2026-12-15; the rules here are the mod\'s published ' +
  'source, UNVERIFIED live. The game skips every attack between allies (owners at the start ' +
  'of the turn), both ways; a break is an order in the breaker\'s own turn that applies at its end, so an ally can ' +
  'attack from the next turn and no one else sees a break coming. Proposals you sent are in the other player\'s ' +
  'private data and are not shown; the mod keeps no turn for an alliance, only its order (`id`).';

/** What one read of the mod's alliances gave. */
export type ModAlliancesRead =
  | { status: 'no-mod' }
  | { status: 'unreadable'; mod: AllianceMod; reason: string }
  | {
      status: 'read';
      mod: AllianceMod;
      state: ModAllianceState;
      /** My in-game id (undefined: my seat has none). */
      me: number | undefined;
      /** My allies, by GameFeed id (an ally whose id cannot be mapped is left out and counted). */
      allies: number[];
      /** Allies whose in-game id maps to no GameFeed player. */
      unmapped: number;
      /** GameFeed id of an in-game id (`null`: not known). */
      feedOf: (inGame: number) => number | null;
    };

/**
 * The alliances in `game` as `me` sees them. `no-mod` (no request) when the game's settings list no mod that keeps
 * alliances; `unreadable` when the request failed or the reply was not understood. Never throws.
 */
export async function readModAlliances(
  ctx: Pick<LiveContext, 'rpc' | 'bundle'>,
  game: Pick<Game, 'id' | 'players' | 'settings'>,
  me: Pick<Player, 'id' | 'feedId'>,
): Promise<ModAlliancesRead> {
  const mod = allianceModOf(game.settings?.modIds);
  if (!mod) return { status: 'no-mod' };
  let state: ModAllianceState | undefined;
  try {
    const data = await fetchModData(ctx, game.id);
    state = data && allianceStateOf(mod, data);
  } catch (e) {
    return { status: 'unreadable', mod, reason: e instanceof Error ? e.message : String(e) };
  }
  if (!state) return { status: 'unreadable', mod, reason: `the game details carried no ${mod.name} data this server understands` };
  const byInGame = playersByInGameId(game.players);
  const feedOf = (inGame: number): number | null => byInGame.get(inGame)?.id ?? null;
  const mine = inGameOf(me);
  const ids = mine === undefined ? [] : myAllies(state, mine);
  const allies = ids.map(feedOf).filter((x): x is number => x !== null);
  return { status: 'read', mod, state, me: mine, allies, unmapped: ids.length - allies.length, feedOf };
}

/**
 * #680: the mod's alliances between two other players, by GameFeed id (each pair ascending): pacts between
 * them, report only. Only a read that worked; a player whose in-game id maps to no GameFeed player is left out.
 */
export function modPacts(read: ModAlliancesRead): [number, number][] {
  if (read.status !== 'read') return [];
  return othersAlliances(read.state, read.me).flatMap(([x, y]) => {
    const [a, b] = [read.feedOf(x), read.feedOf(y)];
    return a === null || b === null || a === b ? [] : [[a, b].sort((p, q) => p - q) as [number, number]];
  });
}

/** The warnings a turn tool adds in a game whose mod keeps alliances (none for `no-mod`). */
export function modAllianceWarnings(read: ModAlliancesRead): string[] {
  if (read.status === 'no-mod') return [];
  if (read.status === 'unreadable')
    return [
      `This game runs the ${read.mod.name} mod, but its alliances could not be read (${read.reason}): no alliance is honoured ` +
        'here. An attack on an ally is skipped by the game and its armies sit idle — check the mod\'s menu in the web client.',
    ];
  const out: string[] = [];
  if (read.unmapped) out.push(`${read.unmapped} ${read.mod.name} ${read.unmapped === 1 ? 'ally' : 'allies'} could not be matched to a player in this game: not honoured.`);
  const breaks = breakAlerts(read.mod, read.state);
  if (breaks.length)
    out.push(
      `Notice: the ${read.mod.name} mod reports ${breaks.length === 1 ? 'a broken alliance' : `${breaks.length} broken alliances`} with you ` +
        `(${breaks.map((b) => untrustedText(b.message)).join('; ')}). That player is an ordinary opponent now.`,
    );
  return out;
}

/**
 * Each player whose alliance proposal waits on my answer, and which of these moves attack them: until I accept they are an
 * ordinary opponent, so a plan may. One line per player still playing; none for an ally.
 */
export function modProposalWarnings(
  read: ModAlliancesRead,
  game: Pick<Game, 'players'>,
  moves: readonly { from: number; to: number; mode?: string }[],
  ownerAt: (territory: number) => number | undefined,
  name: (territory: number) => string,
): string[] {
  if (read.status !== 'read') return [];
  const playing = new Set(game.players.filter((p) => (p.state ?? 'Playing') === 'Playing').map((p) => p.id));
  const from = new Set(read.state.proposalsToMe.map((p) => read.feedOf(p.from)).filter((id): id is number => id !== null && playing.has(id) && !read.allies.includes(id)));
  return [...from].map((id) => {
    const hits = [...new Set(allyAttacksIn(moves, new Set([id]), ownerAt).map((a) => a.to))];
    return (
      `Player ${id} has proposed a ${read.mod.name} alliance to you and waits for an answer. Until you accept they are an ordinary opponent` +
      `${hits.length ? `, and these orders attack them at ${hits.map(name).join(', ')}` : ''}. Read what you wrote to each other ` +
      '(warapp_get_chat, channel private), then let the owner choose: warapp_mod_diplomacy accept or decline.'
    );
  });
}

/** One of my alliances, broken by these orders: the other player, and the mod's own order for it. */
export interface AllianceBreak {
  player: { id: number; name: string };
  order: { kind: 'custom'; message: string; payload: string; modId: number };
}

/**
 * The `break_alliance` orders of a turn, checked against the mod's alliances as just read: refused in a game whose mods
 * keep none, when they cannot be read, for a player I am not allied with, and for the same player twice.
 */
export function alliancesBroken(
  read: ModAlliancesRead,
  game: Pick<Game, 'id' | 'players'>,
  named: readonly (string | number)[],
): AllianceBreak[] {
  if (!named.length) return [];
  if (read.status === 'no-mod') throw noAllianceMod(game.id, ', so nothing was sent');
  if (read.status === 'unreadable') {
    throw new McpToolError(`The ${read.mod.name} alliances of game ${game.id} could not be read (${read.reason}), so no break can be checked and nothing was sent.`, {
      hint: 'Retry in a moment, or leave the break_alliance order out.',
    });
  }
  const out: AllianceBreak[] = [];
  for (const ref of named) {
    const p = resolvePlayer(game.players, ref);
    const inGame = inGameOf(p);
    if (inGame === undefined || !read.allies.includes(p.id)) {
      throw new McpToolError(`You have no ${read.mod.name} alliance with player ${p.id}, so there is nothing to break and nothing was sent.`, {
        hint: 'warapp_get_mod_alliances lists your allies.',
      });
    }
    if (out.some((b) => b.player.id === p.id)) {
      throw new McpToolError(`The orders break the alliance with player ${p.id} twice: nothing was sent.`, { hint: 'Give one break_alliance order per player.' });
    }
    out.push({ player: { id: p.id, name: p.name }, order: { kind: 'custom', ...read.mod.alliances.breakOrder({ id: inGame, name: p.name }), modId: read.mod.id } });
  }
  return out;
}

/** What each break does and when, for a preview (players by id). `active`: the players a recorded agreement still binds. */
export function allianceBreakWarnings(read: ModAlliancesRead, breaks: readonly AllianceBreak[], active: ReadonlySet<number> = new Set()): string[] {
  if (read.status !== 'read') return [];
  return breaks.flatMap(({ player: { id } }) => [
    `This breaks your ${read.mod.name} alliance with player ${id}: it applies at the end of this turn (attacks between you are ` +
      'still skipped this turn), either of you can attack from the next turn, and the game then tells them and shows it to everyone. UNVERIFIED live.',
    ...(active.has(id)
      ? [`Your recorded agreement with player ${id} is still active: breaking the alliance gives no notice of it. If you agreed to give notice, give it first (warapp_record_agreement status notice-by-me).`]
      : []),
  ]);
}

/** An attack on an ally, and the mod that allies us. */
export type ModAllyAttack = AllyAttack & { mod: string };

/** Each ally attack named for a person, by territory and player id. */
export const allyAttackLine = (a: ModAllyAttack, name: (t: number) => string): string =>
  `move ${a.index + 1} attacks ${name(a.to)} from ${name(a.from)}, held by player ${a.ally} (a ${a.mod} ally)`;

/** The attacks of `moves` on my allies at the start of this turn (owners by GameFeed id on `ownerAt`). */
export function attacksOnAllies(
  read: ModAlliancesRead,
  moves: readonly { from: number; to: number; mode?: string }[],
  ownerAt: (territory: number) => number | undefined,
): ModAllyAttack[] {
  return read.status === 'read' ? allyAttacksIn(moves, new Set(read.allies), ownerAt).map((a) => ({ ...a, mod: read.mod.name })) : [];
}

/**
 * The mod's alliances beside the ledger's agreements (warapp_get_relations, warapp_advise_diplomacy): `undefined` in a
 * game without the mod. `live`: the ledger's agreements active or in notice. `who`: a GameFeed id for the result.
 */
export function modRelationsView<P>(read: ModAlliancesRead, live: readonly { id: string; with: number }[], who: (id: number) => P) {
  if (read.status === 'no-mod') return undefined;
  if (read.status === 'unreadable') return { source: 'mod' as const, read: false, reason: read.reason, alliances: null, note: modAlliancesNote(read.mod) };
  const mine = read.me;
  const alliances = read.state.alliances
    .filter((a) => mine !== undefined && (a.proposer === mine || a.accepter === mine))
    .sort((x, y) => x.id - y.id)
    .flatMap((a) => {
      const other = read.feedOf(a.proposer === mine ? a.accepter : a.proposer);
      return other === null ? [] : [{ source: 'mod' as const, player: who(other), proposedBy: a.proposer === mine ? ('me' as const) : ('them' as const), id: a.id }];
    });
  const mismatches = allianceMismatches(read.allies, live).map((m) => ({
    player: who(m.player),
    kind: m.kind,
    ...(m.agreement ? { agreement: m.agreement } : {}),
    line:
      m.kind === 'mod-only'
        ? `allied in the ${read.mod.name} mod with no agreement recorded: the game enforces it, but its terms (notice, until) are not in the ledger`
        : 'an agreement is active or in notice but the mod shows no alliance: the game does not enforce it — the player may have broken the alliance, or it was never made in the mod',
  }));
  const notices = breakAlerts(read.mod, read.state).map((a) => ({ id: a.id, message: untrustedText(a.message) }));
  return {
    source: 'mod' as const,
    read: true,
    alliances,
    ...(read.state.proposalsToMe.length
      ? {
          proposalsToMe: read.state.proposalsToMe.flatMap((p) => {
            const from = read.feedOf(p.from);
            return from === null ? [] : [{ player: who(from), id: p.id }];
          }),
        }
      : {}),
    mismatches,
    // An ally's break shows only once it applied: the mod's alert to me, kept until the web client shows it.
    ...(notices.length ? { notices } : {}),
    note: modAlliancesNote(read.mod),
  };
}

/** The refusal for a game whose mods keep no alliances. */
export const noAllianceMod = (gameId: number, consequence = ''): McpToolError =>
  new McpToolError(`Game ${gameId} runs no mod that keeps alliances (as Diplomacy 2, mod 191, does)${consequence}.`, {
    hint: 'warapp_get_relations shows the agreements recorded with warapp_record_agreement.',
  });

/** warapp_get_mod_alliances. */
export function registerModAlliancesTool(server: McpServer, ctx: LiveContext): void {
  server.registerTool(
    'warapp_get_mod_alliances',
    {
      title: 'Read Diplomacy 2 mod alliances in a war.app game',
      description: untrustedDescription(
        'The alliances of the "Diplomacy 2" mod (mod 191) in a war.app (Warzone) game that runs it: each pair with its ' +
          '`state` — `allied` (the game skips every attack between them this turn), `breaking` (your own break order is ' +
          'entered this turn: it still holds this turn, and either side can attack from `endsTurn`) or `pending` (a ' +
          'proposal to you, not yet answered) — who `proposer` was, and `id`, the mod\'s counter (the order they were ' +
          'made in: the mod keeps no turn). Also `allies` (yours) and `alerts` (the mod\'s notices to you, such as a ' +
          'player who broke an alliance with you). Alerts and breaks are UNVERIFIED live. Proposals you sent and an ally\'s break before it ' +
          'applies are not visible. Propose, accept or decline with warapp_mod_diplomacy; break with a `break_alliance` order in ' +
          'warapp_submit_turn. A game without the mod is refused. Read-only.',
      ),
      _meta: lookupMeta(['mod alliances', 'diplomacy 2', 'who is allied', 'alliance mod', 'my allies']),
      annotations: readAnnotations('Read Diplomacy 2 alliances'),
      inputSchema: z.object({ game_id: gameIdArg }),
    },
    async ({ game_id }) => {
      const game = await ctx.client.getGame(game_id, { settings: true, map: false });
      const mod = allianceModOf(game.settings?.modIds);
      if (!mod) throw noAllianceMod(game.id);
      const me = await resolveMe(ctx, game.players, undefined);
      const read = await readModAlliances(ctx, game, me);
      if (read.status !== 'read') {
        return respond(undefined, ['compact'], () => ({
          game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), state: game.state },
          alliances: null,
          warnings: modAllianceWarnings(read),
          readNote: modAlliancesNote(mod),
        }));
      }
      const turn = currentTurn(game);
      // My own break orders this turn (only while a turn is played: the orders live on the live board).
      let breaksByMe: number[] = [];
      const warnings = modAllianceWarnings(read);
      if (game.state === 'Playing' && turn !== null && read.me !== undefined) {
        try {
          const { info } = await readLatestBoard(ctx, game.id);
          breaksByMe = breaksInOrders(readMyOrderList(info) ?? []);
        } catch (e) {
          warnings.push(`Your orders could not be read (${e instanceof Error ? e.message : String(e)}): a break you entered this turn would not show as breaking.`);
        }
      }
      const who = (inGame: number) => {
        const feed = read.feedOf(inGame);
        const p = feed === null ? undefined : game.players.find((x) => x.id === feed);
        return { id: feed, inGameId: inGame, name: p ? untrustedText(p.name) : null };
      };
      return respond(undefined, ['compact'], () => ({
        game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), state: game.state, turn },
        player: { id: me.id, name: untrustedText(me.name) },
        alliances: modPairs(read.state, read.me, turn, breaksByMe).map((p) => ({
          players: p.players.map(who),
          state: p.state,
          proposer: who(p.proposer),
          id: p.id,
          ...(p.endsTurn !== undefined ? { endsTurn: p.endsTurn } : {}),
        })),
        allies: read.allies.map((id) => {
          const p = game.players.find((x) => x.id === id);
          return { id, name: p ? untrustedText(p.name) : null };
        }),
        alerts: read.state.alerts.map((a) => ({ id: a.id, message: untrustedText(a.message) })),
        ...(warnings.length ? { warnings } : {}),
        modDiplomacy: 'propose, accept or decline with warapp_mod_diplomacy; break with a break_alliance order in warapp_submit_turn (UNVERIFIED live).',
        readNote: modAlliancesNote(read.mod),
      }));
    },
  );
}
