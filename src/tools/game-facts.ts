import type { GameModSettings } from '../mod-state.js';
import type { DetailsSeat } from '../surrender-pending.js';
// What this process remembers about a game so it is not asked again (the request audit of 2026-12-04). Only facts that
// cannot change once the game has started (`gameStarted`: being played, or finished — never a lobby or the picking
// stage, whose settings the host can still change), and the GetHistory reads that gave nothing. In memory only, one set
// per server (`LiveContext.gameFacts`), each bounded: the least recently used entry goes first.

/** A Map that keeps at most `max` entries, dropping the least recently read or written. */
export class BoundedMemo<K, V> {
  private readonly entries = new Map<K, V>();
  constructor(readonly max: number) {}

  get(key: K): V | undefined {
    if (!this.entries.has(key)) return undefined;
    const v = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, v);
    return v;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  delete(key: K): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as K);
  }
}

/**
 * How long a GetHistory read that gave nothing is remembered (#878 review). A turn of a multi-day game lasts a day or
 * two, and an empty answer can be transient (history not ready yet, a short reply, or a board cache pruned since), so
 * it is not trusted for the rest of the turn: it is asked again after this.
 */
export const HISTORY_ASKED_TTL_MS = 15 * 60_000;

/** Games whose facts are kept, at most. */
export const MAX_GAME_FACTS = 200;
/** GetHistory reads remembered as giving nothing, at most (game, account and turn). */
export const MAX_HISTORY_ASKED = 500;

export interface GameFacts {
  /** A started game's mod settings (mod id → `Mod.Settings` text) and the cards its mods added, as GetGameSettings answered them. */
  modSettings: BoundedMemo<number, GameModSettings>;
  /** A started game's mod ids (GameFeed's settings), as warapp_recent_events read them. */
  modIds: BoundedMemo<number, readonly number[]>;
  /**
   * `game:account:turn` keys whose GameFeed `GetHistory` read answered without a board for any turn it was asked for,
   * with when it answered: not asked again for {@link HISTORY_ASKED_TTL_MS} (use {@link historyAskedRecently}).
   */
  historyAsked: BoundedMemo<string, number>;
  /**
   * #875 item 3 (owner decision 2026-12-10): a game's details seats as warapp_my_games last read them, for
   * {@link SURRENDER_MEMO_TTL_MS}, kept with the account and the list's last turn they were read for. Dropped by a push
   * for the game and by every confirm-gated write ({@link dropSurrenderMemos}); warapp_accept_surrender never reads it.
   */
  surrenderSeats: BoundedMemo<number, SurrenderSeatsMemo>;
}

/** #875 item 3: how long warapp_my_games trusts a game's details seats (pending surrenders, votes) it read. */
export const SURRENDER_MEMO_TTL_MS = 60_000;

/** One remembered details read: who asked, on which turn of the list, when, and the seats. */
export interface SurrenderSeatsMemo {
  me: number;
  lastTurn: number;
  at: number;
  seats: readonly DetailsSeat[];
}

/** Every set of facts made in this process, so a write of ours can drop the surrender memos in each. */
const everyFacts = new Set<WeakRef<GameFacts>>();

/** #875 item 3: a write of ours may change a surrender or a vote: forget every remembered details read. */
export function dropSurrenderMemos(): void {
  for (const ref of everyFacts) {
    const facts = ref.deref();
    if (facts) facts.surrenderSeats.clear();
    else everyFacts.delete(ref);
  }
}

export function createGameFacts(): GameFacts {
  const facts: GameFacts = {
    modSettings: new BoundedMemo(MAX_GAME_FACTS),
    modIds: new BoundedMemo(MAX_GAME_FACTS),
    historyAsked: new BoundedMemo(MAX_HISTORY_ASKED),
    surrenderSeats: new BoundedMemo(MAX_GAME_FACTS),
  };
  everyFacts.add(new WeakRef(facts));
  return facts;
}

/** Whether a game (GameFeed state) has started: its settings and mods are fixed. A lobby or picking game has not. */
export function gameStarted(state: string | undefined): boolean {
  return state === 'Playing' || state === 'Finished';
}

/** Whether an empty GetHistory answer for `key` was had within {@link HISTORY_ASKED_TTL_MS}; an older one is dropped. */
export function historyAskedRecently(facts: GameFacts | undefined, key: string, now = Date.now()): boolean {
  const at = facts?.historyAsked.get(key);
  if (at === undefined) return false;
  if (now - at < HISTORY_ASKED_TTL_MS) return true;
  facts!.historyAsked.delete(key);
  return false;
}
