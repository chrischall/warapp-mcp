// The outlook log (#178): per game, the strength ratio of every turn this server planned and the
// latest outlook, plus the final result once a game this server logs is seen finished and, when
// it was lost, how (#274: `loss`, read from the cached boards; a log may hold only that). Local
// only, at `<dataDir>/outlook/<gameId>.json`, and name-free (player ids and figures, no names):
// it is the data the outlook's thresholds are to be calibrated from (OUTLOOK_RATIO is borrowed).
// Best effort: never throws.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { updateJson } from './map-store.js';
import type { HowLost } from './analysis/how-lost.js';
import type { LeaderTier } from './analysis/leader-read.js';
import {
  loggedHopeless,
  splitReading,
  type SURRENDER_TURNS_AI,
  type GameOutlook,
  type HopelessCheck,
  type OutlookEvidence,
  type OutlookLean,
  type OutlookState,
} from './analysis/outlook.js';
import type { SurrenderBecomes } from './normalize.js';
import { isRecord } from './scalars.js';

/** Turns kept per game (a long game is still a small file). */
const OUTLOOK_LOG_TURNS = 500;

export const outlookLogPath = (dir: string, gameId: number) => join(dir, 'outlook', `${gameId}.json`);

export interface OutlookLogTurn {
  /** My strength. */
  mine: number;
  /** The strongest opponent's strength range (`high` `null`: unbounded). */
  low: number | null;
  high: number | null;
  ratio: { low: number; high: number | null };
  /** #454: winning, losing, even or stalemate only. */
  state: OutlookState;
  /** #454: the income lean beside an `even` state (additive); absent when the state already says it. */
  lean?: OutlookLean;
  /** #312: the state was read on the likely high (an estimate, not a bound). Absent otherwise, and on turns logged before #312. */
  estimated?: true;
  /**
   * #283: the armies and income behind the strengths (an opponent's in view only), and which side the
   * strongest was (its lowest player id; `team` in a team game). Absent on turns logged before #283.
   */
  figures?: {
    mine: { armies: number; income: number };
    strongest: { playerId: number; team?: number; armies: number; income: number } | null;
  };
  /**
   * #304: what the state rested on — the incomes compared, each opponent's income and the share of its
   * frontier read, and whether that was thin (ids and figures; the coverage's words are left out).
   * Absent on turns logged before #304.
   */
  evidence?: LoggedEvidence;
  /**
   * #436: my income against the strongest opponent's (its range and estimate), the lean, and whether the
   * estimate was calibrated. Absent on turns logged before #436.
   */
  income?: {
    mine: number;
    low: number;
    high: number;
    estimate: number;
    lean: string;
    calibrated: boolean;
    /** #986: the outlook's own calibration basis (tracked figure, band, undamped estimate ÷ truth). */
    calibration?: { tracked: number; band: string; geoMean: number; damping: number };
    /** #522: the side the range is for (its lowest player id; `team` in a team game). Absent on turns logged before #522. */
    playerId?: number;
    team?: number;
  };
  /**
   * #522: in a large game, the strongest opponent side ANYWHERE by estimate, which the surrender line judges
   * against when it is not the outlook's own (nearby) side. Absent otherwise.
   */
  surrender?: { playerId: number; team?: number; low: number; estimate: number; calibrated: boolean };
  /** #623: under the surrender line on the incomes, but not counted toward it (`opening` or `strength`). */
  surrenderHeld?: 'opening' | 'strength';
  /**
   * Owner decision 2026-12-06: under the surrender line on a thin read (the outlook's `surrenderThin`): not judged, so
   * the streak skips it. Absent on turns logged before it (`surrenderStreak` then tells from the evidence when it can).
   */
  surrenderThin?: true;
  /**
   * #955: the turn's hopeless check (my side, the strongest side, the ratio, the coverage, solid/thin/opening). The
   * latest turn's is written each time it is planned; an earlier turn keeps the one it was logged with. Absent on turns
   * logged before #955. Read through `loggedHopeless`, so a bad entry is ignored.
   */
  hopeless?: HopelessCheck;
}

/** #304: {@link OutlookEvidence} as logged: name-free, without the words. */
export interface LoggedEvidence {
  incomes: OutlookEvidence['incomes'];
  opponents: { playerId: number; income: number; source: 'tracked' | 'visible'; coverage: number | null; thin: boolean }[];
  thin: boolean;
}

const logged = (e: OutlookEvidence): LoggedEvidence => ({
  incomes: e.incomes ? { ...e.incomes, ...(e.incomes.players ? { players: [...e.incomes.players] } : {}) } : null,
  opponents: e.opponents.map(({ playerId, income, source, coverage, thin }) => ({ playerId, income, source, coverage, thin })),
  thin: e.thin,
});

/** #984: the hopeless streak as the log keeps it beside the latest outlook: counts and flags, ids only. */
export interface LoggedHopelessStreak {
  streak: number;
  solidStreak: number;
  needed: number;
  hopeless: boolean;
  /** #1113: never hopeless, because a surrendered seat goes to an AI here. */
  reason?: typeof SURRENDER_TURNS_AI;
  allied?: number[];
}

/** The log as read back: the outlook log's turns and latest outlook, the result and the loss. */
export interface OutlookLog {
  gameId: number;
  playerId: number;
  turns: Record<string, OutlookLogTurn>;
  /** The outlook of the newest turn planned. */
  latest?: {
    turn: number;
    state: OutlookState | null;
    /** #454: the income lean beside an `even` state (additive); absent when the state already says it. */
    lean?: OutlookLean;
    heldTurns: number;
    basis: string;
    evidence?: LoggedEvidence;
    /** #436: the surrender line (advice only) on the newest turn, when under it. */
    surrenderLine?: { crossed: boolean; turnsBelow: number; line: number; thin?: true; reason?: typeof SURRENDER_TURNS_AI };
    /** #1113: what my seat becomes if I surrender, as that plan read it (absent on logs before it). */
    surrenderBecomes?: SurrenderBecomes;
    /** #1089: who led the opponents on income in that plan, and how sure (additive; free-for-alls only). */
    leader?: { tier: LeaderTier; player: number | null };
    /** #984: the hopeless streak on the newest turn (advice only; its check is that turn's `hopeless`). */
    hopeless?: LoggedHopelessStreak;
  };
  /** My GameFeed state once the game was seen finished (e.g. `Won`, `Eliminated`, `SurrenderAccepted`). */
  result?: string;
  /**
   * How the game was lost, read from the cached boards once it was seen finished (#274): ids and
   * figures only, so it outlives the board cache.
   */
  loss?: HowLost;
}

/** The log of `gameId` as `playerId` played it; `undefined` when absent, another player's, or unusable. */
export async function readOutlookLog(dir: string, gameId: number, playerId: number): Promise<OutlookLog | undefined> {
  try {
    return outlookLogOf(JSON.parse(await readFile(outlookLogPath(dir, gameId), 'utf8')), gameId, playerId);
  } catch {
    return undefined;
  }
}

/** {@link readOutlookLog} on a file already parsed (`undefined`: absent or unreadable). */
function outlookLogOf(c: unknown, gameId: number, playerId: number): OutlookLog | undefined {
  if (!isRecord(c) || c.gameId !== gameId || c.playerId !== playerId || !isRecord(c.turns)) return undefined;
  return contractStates(c as unknown as OutlookLog);
}

/**
 * Change the log of `gameId` under the file's path lock: `change` gets the file as read under the lock
 * (`raw`) and `playerId`'s log in it, and returns the log to write, or `true` (nothing to write, kept as
 * it is) / `false` (refused, nothing written). Written atomically through a unique temp file, so
 * overlapping writers of one game in this process all land. Throws on a failed write.
 */
async function updateLog(
  dir: string,
  gameId: number,
  playerId: number,
  change: (log: OutlookLog | undefined, raw: unknown) => OutlookLog | boolean,
): Promise<boolean> {
  let verdict = true;
  await updateJson(outlookLogPath(dir, gameId), join(dir, 'outlook'), (raw) => {
    const next = change(outlookLogOf(raw, gameId, playerId), raw);
    if (typeof next !== 'boolean') return next;
    verdict = next;
    return undefined;
  });
  return verdict;
}

/**
 * #454: a log written while #453 put the income lean in the state (`ahead`, `behind`, `unknown`) reads as
 * `even` with that lean, per turn and on the latest; every other entry is left as it is.
 */
function contractStates(log: OutlookLog): OutlookLog {
  const fix = <T extends { state: OutlookState | null; lean?: OutlookLean }>(e: T): T => {
    const { state, lean } = splitReading(e.state);
    return lean && e.lean === undefined ? { ...e, state, lean } : e;
  };
  for (const [k, t] of Object.entries(log.turns)) if (isRecord(t)) log.turns[k] = fix(t);
  if (isRecord(log.latest)) log.latest = fix(log.latest);
  return log;
}

/** Add the outlook's turns to the log and make it the latest. Best effort. */
export async function recordOutlook(dir: string, gameId: number, playerId: number, outlook: GameOutlook): Promise<void> {
  try {
    await updateLog(dir, gameId, playerId, (kept) => withOutlook(kept ?? { gameId, playerId, turns: {} }, outlook));
  } catch {
    // The log is optional.
  }
}

/**
 * #852: the log one outlook alone makes (pure): what {@link recordOutlook} would add for it, so a caller can read the
 * outlook it just made exactly as a reader of the log reads it.
 */
export function outlookLogFrom(gameId: number, playerId: number, outlook: GameOutlook): OutlookLog {
  return withOutlook({ gameId, playerId, turns: {} }, outlook);
}

/** `log` with the outlook's turns added and made the latest (changed in place). */
function withOutlook(log: OutlookLog, outlook: GameOutlook): OutlookLog {
  const latestTurn = outlook.turns.at(-1)?.turn;
  for (const t of outlook.turns) {
    // #955: an earlier turn keeps the hopeless check it was logged with (that turn's alliances); the latest is rewritten.
    const kept = log.turns[String(t.turn)]?.hopeless;
    const made = outlook.hopelessChecks?.find((c) => c.turn === t.turn);
    const check: HopelessCheck | undefined =
      t.turn !== latestTurn && kept && loggedHopeless(kept) ? kept : made ? (({ turn: _t, ...c }) => c)(made) : undefined;
    log.turns[String(t.turn)] = {
      mine: t.mine,
      low: t.strongest?.low ?? null,
      high: t.strongest?.high ?? null,
      ratio: t.ratio,
      state: t.state,
      ...(t.lean ? { lean: t.lean } : {}),
      ...(t.estimated ? { estimated: true as const } : {}),
      ...(t.figures
        ? {
            figures: {
              mine: { ...t.figures.mine },
              strongest:
                t.figures.strongest && t.strongest
                  ? {
                      playerId: t.strongest.playerId,
                      ...(t.strongest.team !== undefined ? { team: t.strongest.team } : {}),
                      ...t.figures.strongest,
                    }
                  : null,
            },
          }
        : {}),
      ...(t.evidence ? { evidence: logged(t.evidence) } : {}),
      ...(t.income
        ? {
            income: {
              mine: t.income.mine,
              low: t.income.theirs.low,
              high: t.income.theirs.high,
              estimate: t.income.theirs.estimate,
              lean: t.income.lean,
              calibrated: t.income.calibrated,
              ...(t.income.calibration ? { calibration: { ...t.income.calibration } } : {}),
              playerId: t.income.theirs.playerId,
              ...(t.income.theirs.team !== undefined ? { team: t.income.theirs.team } : {}),
            },
          }
        : {}),
      ...(t.surrenderHeld ? { surrenderHeld: t.surrenderHeld } : {}),
      ...(t.surrenderThin ? { surrenderThin: true as const } : {}),
      ...(t.surrenderSide
        ? {
            surrender: {
              playerId: t.surrenderSide.playerId,
              ...(t.surrenderSide.team !== undefined ? { team: t.surrenderSide.team } : {}),
              low: t.surrenderSide.low,
              estimate: t.surrenderSide.estimate,
              calibrated: t.surrenderSide.calibrated,
            },
          }
        : {}),
      ...(check ? { hopeless: check } : {}),
    };
  }
  const keep = Object.keys(log.turns)
    .map(Number)
    .sort((a, b) => b - a)
    .slice(0, OUTLOOK_LOG_TURNS);
  log.turns = Object.fromEntries(keep.sort((a, b) => a - b).map((k) => [String(k), log.turns[String(k)]!]));
  const last = outlook.turns.at(-1);
  if (last)
    log.latest = {
      turn: last.turn,
      state: outlook.state,
      ...(outlook.lean ? { lean: outlook.lean } : {}),
      heldTurns: outlook.heldTurns,
      basis: outlook.basis,
      ...(outlook.evidence ? { evidence: logged(outlook.evidence) } : {}),
      // #436: the surrender line as it stood (advice only), figures only.
      ...(outlook.surrenderLine
        ? {
            surrenderLine: {
              crossed: outlook.surrenderLine.crossed,
              turnsBelow: outlook.surrenderLine.turnsBelow,
              line: outlook.surrenderLine.line,
              ...(outlook.surrenderLine.thin ? { thin: true as const } : {}),
              ...(outlook.surrenderLine.reason ? { reason: outlook.surrenderLine.reason } : {}),
            },
          }
        : {}),
      ...(outlook.surrenderBecomes ? { surrenderBecomes: outlook.surrenderBecomes } : {}),
      ...(outlook.leader ? { leader: { ...outlook.leader } } : {}),
      // #984: the hopeless streak, so the turn queue and the lean plan carry it every turn.
      ...(outlook.hopeless
        ? {
            hopeless: {
              streak: outlook.hopeless.streak,
              solidStreak: outlook.hopeless.solidStreak,
              needed: outlook.hopeless.needed,
              hopeless: outlook.hopeless.hopeless,
              ...(outlook.hopeless.reason ? { reason: outlook.hopeless.reason } : {}),
              ...(outlook.hopeless.allied ? { allied: [...outlook.hopeless.allied] } : {}),
            },
          }
        : {}),
    };
  return log;
}

/**
 * #312: the final outlook line as the end-of-game record keeps it — the newest planned turn's state, how
 * long it held, its ratio, and whether it rested on an estimate or thin evidence. Name-free: no player id
 * and none of the basis's words. `undefined` when the log holds no latest outlook. Pure.
 */
export interface FinalOutlook {
  turn: number;
  state: OutlookState | null;
  /** #454: the income lean beside an `even` state (additive); absent when the state already says it. */
  lean?: OutlookLean;
  heldTurns: number;
  ratio?: { low: number; high: number | null };
  estimated?: true;
  thin?: true;
}

/** #454: a final outlook read back from a finished record: one written with the lean as the state reads as `even` with that lean. */
export function contractFinalOutlook(o: FinalOutlook): FinalOutlook {
  const { state, lean } = splitReading(o.state);
  return lean && o.lean === undefined ? { ...o, state, lean } : o;
}

export function finalOutlookOf(log: OutlookLog): FinalOutlook | undefined {
  const l = log.latest;
  if (!l || typeof l.turn !== 'number') return undefined;
  const t = log.turns[String(l.turn)];
  return {
    turn: l.turn,
    state: l.state ?? null,
    ...(l.lean ? { lean: l.lean } : {}),
    heldTurns: typeof l.heldTurns === 'number' ? l.heldTurns : 0,
    ...(t?.ratio ? { ratio: { low: t.ratio.low, high: t.ratio.high } } : {}),
    ...(t?.estimated ? { estimated: true as const } : {}),
    ...(l.evidence?.thin ? { thin: true as const } : {}),
  };
}

/** Record the final result of a game the log already holds; `true` when written. Best effort. */
export async function recordResult(dir: string, gameId: number, playerId: number, result: string): Promise<boolean> {
  try {
    return await updateLog(dir, gameId, playerId, (log) => (!log ? false : log.result === result ? true : { ...log, result }));
  } catch {
    return false;
  }
}

/** The player whose log `gameId` is; `undefined` when there is none. Never throws. */
export async function readOutlookPlayer(dir: string, gameId: number): Promise<number | undefined> {
  try {
    return outlookPlayerOf(JSON.parse(await readFile(outlookLogPath(dir, gameId), 'utf8')), gameId);
  } catch {
    return undefined;
  }
}

const outlookPlayerOf = (c: unknown, gameId: number): number | undefined =>
  isRecord(c) && c.gameId === gameId && typeof c.playerId === 'number' ? c.playerId : undefined;

/**
 * Keep how `gameId` was lost (#274) in its log, starting one when this server logged no outlook for
 * it (the boards were cached by another tool); `true` when written, `false` (nothing written) when the
 * log is another account's. Name-free: ids and figures. Best effort.
 */
export async function recordLoss(dir: string, gameId: number, playerId: number, loss: HowLost): Promise<boolean> {
  try {
    return await updateLog(dir, gameId, playerId, (kept, raw) => {
      // Another account's log (its calibration turns) is never replaced.
      const owner = outlookPlayerOf(raw, gameId);
      if (owner !== undefined && owner !== playerId) return false;
      const log = kept ?? { gameId, playerId, turns: {} };
      return JSON.stringify(log.loss) === JSON.stringify(loss) ? true : { ...log, loss };
    });
  } catch {
    return false;
  }
}

/**
 * When `game` is finished and this server logs it, record the logged player's final GameFeed state
 * as the result; `true` when written. Best effort.
 */
export async function recordFinalResult(
  dir: string,
  game: { id: number; state: string; players: ReadonlyArray<{ id: number; state?: string }> },
): Promise<boolean> {
  if (game.state !== 'Finished') return false;
  try {
    const c: unknown = JSON.parse(await readFile(outlookLogPath(dir, game.id), 'utf8'));
    if (!isRecord(c) || typeof c.playerId !== 'number') return false;
    const playerId = c.playerId;
    const state = game.players.find((p) => p.id === playerId)?.state;
    return state === undefined ? false : await recordResult(dir, game.id, playerId, state);
  } catch {
    return false;
  }
}
