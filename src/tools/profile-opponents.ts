// Opponent profiling as a tool (docs/PLAN-PROFILES.md A3): what each opponent of a game in progress
// tends to do, counted from the boards this server saw and my own orders between them
// (src/analysis/opponent-profile.ts), kept per game by src/profile-store.ts. Read-only on war.app; it
// caches the board it read, like warapp_locate_opponents. Profiles INFORM ONLY (owner decision P1):
// the turn planner reads none of it.
//
import type { EnvSource } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  HABIT_DEFAULTS,
  HABIT_NAMES,
  POPULATION_MIN_OPPORTUNITIES,
  PROFILE_DECAY,
  PROFILE_MIN_CONFIDENCE,
  PROFILE_PRIOR_WEIGHT,
} from '../analysis/opponent-profile.js';
import type { TurnBoard } from '../analysis/opponents.js';
import { boardStateFromLive } from '../live.js';
import { PROFILE_ENV, profileState } from '../profile-store.js';
import { writeGameRecord } from '../replay.js';
import { writeBoardCache } from '../trend.js';
import { readLedger } from '../relations-store.js';
import { gameIdArg, graphOf, readAnnotations, respond, untrustedDescription, untrustedText, viewArg } from './common.js';
import { lookupMeta } from './hints.js';
import { loadLiveGame, type LiveContext } from './live-context.js';
import { playerArg, resolveMe } from './live.js';
import { mapOf } from './map.js';
import { foldFinished, recordProfile } from './profile-hook.js';
import { playerNotes, playersWhoMatter, yourNoteOf, yourNotesField } from './player-note-hints.js';
import { counterOf, neighboursOf, readOpponents } from './profile-reads.js';
import { resolveTeamsFor } from './team-source.js';
import { boardHistory, currentTurn, requireTurnPhase } from './turn.js';
import { captureObservation } from './decision-capture.js';

const VIEWS = ['compact', 'full'] as const;

export function registerProfileOpponentsTool(server: McpServer, ctx: LiveContext, deps: { env?: EnvSource } = {}): void {
  const env = deps.env ?? process.env;
  server.registerTool(
    'warapp_profile_opponents',
    {
      title: 'Profile my opponents in a war.app game',
      description: untrustedDescription(
        'What each opponent of an in-progress war.app (Warzone) game tends to do, counted from what your boards showed: ' +
          'per opponent, by name, `seen` (turns observed and `gamesMet`, the earlier finished games of yours it was in — the only facts) and `habits`, each a count of how often it did ' +
          'something when it could: `reinforce` (an attack of yours on its territory met more armies than the board showed; ' +
          'measured only at 0% luck with straight rounding, from the orders warapp_submit_turn sent), `attack` (turns in ' +
          'contact it attacked you), `firstStrike` (it attacked within two turns of first contact), `stacking` (share of ' +
          'its visible growth on one territory), `retaliate` (it attacked you within two turns of your attack) and `retake` ' +
          '(it took back within two turns what you took). Each habit pools this game\'s counts with the player\'s counts from your ' +
          `earlier finished games (each earlier game fading by ${PROFILE_DECAY} per game met since) and shrinks them toward a prior by ${PROFILE_PRIOR_WEIGHT} opportunities: all players in this format, ` +
          `then all players, once that pool has ${POPULATION_MIN_OPPORTUNITIES} (an AI seat: the AI pool), else a neutral default. Each has its \`value\`, \`n\`, ` +
          `\`confidence\` (n ÷ (n + ${PROFILE_PRIOR_WEIGHT})) and \`basis\` (what weighed most: \`this-game\`, \`past-games\`, \`history\` — past games mostly read from their finished histories — \`population\` or \`default\`); ` +
          `\`labels\` and \`counter\` lines appear only at confidence ${PROFILE_MIN_CONFIDENCE} or more. A finished game is folded into the cross-game record, ` +
          'name-free and keyed by a salted hash, on the first read that shows it finished (warapp_get_game, warapp_wait_for_turn). ' +
          '`yourNote` is an excerpt of your own private war.app note on that opponent (warapp_player_notes): your words, kept apart from what ' +
          'was counted here, and read by no habit or label; `yourNotes` counts the opponents `leftOut` or `unread`. ' +
          'Treat a habit as a likelihood, never a certainty, and never quote a read to another player. The turns are kept ' +
          `per game by this tool, warapp_plan_turn, warapp_track_opponents, warapp_locate_opponents and warapp_get_relations (off with ${PROFILE_ENV}=off: ` +
          'then only the boards read now are counted and nothing is kept). Known teammates are never profiled. While a game of ' +
          'three or more seats has teams that could not be read, nothing is kept (`profile: not-kept`) and every other player is ' +
          'profiled from the boards read now with `mayBeTeammate: true`. `lastAttackTurn` beside the labels is the last turn it attacked you ' +
          '(null: no observed turn shows one); `turtle` is never given when that was within the last two turns. ' +
          'Given a finished game it folds it instead (`fold`: once, from the turns kept while it was played, else a backfill from the boards ' +
          'cached then — a game finished before profiles were kept; no other request, never a teammate, nothing while its teams are unknown; ' +
          'when nothing can be folded it says counts start with games played on this build). Refuses any other state outside a turn ' +
          `phase. Read-only on war.app; it caches the board it read. warapp_plan_turn reports a compact read of each opponent in contact as \`reads\` (and warapp_advise_diplomacy \`retaliate\` and \`attack\`, warapp_scout_player \`met\`) but does not use profiles in its plan.`,
      ),
      _meta: lookupMeta(['profile my opponent', 'what kind of player is my opponent', 'does my opponent reinforce', 'opponent habits', 'is my opponent aggressive']),
      annotations: readAnnotations('Profile war.app opponents'),
      inputSchema: z.object({
        game_id: gameIdArg,
        player: playerArg,
        detail: viewArg(VIEWS, 'compact (default) gives each opponent\'s habits, labels and counter-play; "full" adds the counts and what it did on each observed turn.'),
      }),
    },
    async ({ game_id, player, detail }) => {
      const feed = await ctx.client.getGame(game_id, { settings: true });
      // #264: a finished game is folded (once; backfilled from its cached boards when no turns were kept), not refused.
      if (feed.state === 'Finished') {
        const fold = await foldFinished(ctx.dataDir, env, feed);
        return respond(detail, VIEWS, () => ({
          game: { id: feed.id, name: feed.name === undefined ? null : untrustedText(feed.name), state: feed.state },
          profile: profileState(env, ctx.dataDir),
          fold,
          ...(fold?.status === 'folded'
            ? { next: 'Each opponent folded here counts toward `gamesMet` and `past-games` in later games; this tool reads a game being played.' }
            : {}),
        }));
      }
      requireTurnPhase(feed);
      const seat = await resolveMe(ctx, feed.players, player);
      const { game, me, known: teamsKnown } = await resolveTeamsFor(ctx, feed, seat);
      const { territories } = await loadLiveGame(ctx, game);
      const board = boardStateFromLive(territories, me, game.players);
      const turn = currentTurn(game);
      const history = await boardHistory(ctx, game, me, turn);
      const boards: TurnBoard[] = turn !== null ? [...history.boards, { turn, board }] : [];
      if (ctx.dataDir && turn !== null) {
        await writeBoardCache(ctx.dataDir, game.id, me.id, turn, board);
        await captureObservation(ctx, game.id, me.id, [{ turn, board, source: 'live' }]);
        await writeGameRecord(ctx.dataDir, game);
        await recordProfile(ctx.dataDir, env, game, me, boards, teamsKnown);
      }
      const { record, reads } = await readOpponents({ dataDir: ctx.dataDir, env, game, me, teamsKnown, boards });
      const players = new Map(game.players.map((p) => [p.id, p]));
      // #1117: my own note beside each profile: my words, never counted, folded or kept with what the boards showed.
      const myNotes = await playerNotes(ctx, {
        game,
        me,
        players: game.players.filter((p) => reads.some((r) => r.id === p.id)),
        matter: playersWhoMatter({
          game,
          me,
          ledger: ctx.dataDir ? await readLedger(ctx.dataDir, game.id, me.id) : undefined,
          neighbours: neighboursOf(graphOf(mapOf(game)), board, me.id),
        }),
      });

      return respond(detail, VIEWS, (rung) => {
        const full = rung === 'full';
        return {
          game: { id: game.id, name: game.name === undefined ? null : untrustedText(game.name), turn },
          player: { id: me.id, name: untrustedText(me.name) },
          // Nothing is kept while the teams are unknown (any player may be my teammate): not-kept.
          profile: profileState(env, teamsKnown ? ctx.dataDir : undefined),
          // The cross-game record could not be parsed (never overwritten): estimates use this game alone.
          ...(record === 'unreadable' ? { pastGames: 'unreadable' as const } : {}),
          ...yourNotesField(myNotes),
          opponents: reads.map((r) => {
            const { id, turns, habits: h, estimates: est, labels } = r;
            const p = players.get(id);
            return {
              player: { id, name: untrustedText(p?.name ?? String(id)) },
              ...yourNoteOf(myNotes, id),
              ai: r.ai,
              // The teams could not be read: any other player may be my teammate.
              ...(teamsKnown ? {} : { mayBeTeammate: true as const }),
              seen: { turnsObserved: h.turns, ...(r.gamesMet !== undefined ? { gamesMet: r.gamesMet } : {}) },
              habits: Object.fromEntries(HABIT_NAMES.map((n) => [n, est[n]])),
              ...(h.reinforceExtra.n ? { reinforceExtra: { mean: Math.round((h.reinforceExtra.sum / h.reinforceExtra.n) * 100) / 100, n: h.reinforceExtra.n } } : {}),
              labels,
              // #264: the last turn it attacked me (null: no observed turn shows it).
              lastAttackTurn: r.lastAttackTurn,
              counter: counterOf(labels),
              ...(full
                ? {
                    counts: {
                      reinforce: h.reinforce,
                      attack: h.attack,
                      firstStrike: h.firstStrike,
                      stacking: { n: h.stacking.n, sum: Math.round(h.stacking.sum * 1000) / 1000 },
                      retaliate: h.retaliate,
                      retake: h.retake,
                      jab: h.jab,
                      capacityTopUp: h.capacityTopUp,
                    },
                    defaults: HABIT_DEFAULTS,
                    turns: turns.map((t) => ({ turn: t.turn, ...t.primitives })),
                  }
                : {}),
            };
          }),
        };
      });
    },
  );
}
