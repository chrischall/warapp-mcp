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

  set(key: K, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as K);
  }
}

/** Games whose facts are kept, at most. */
export const MAX_GAME_FACTS = 200;
/** GetHistory reads remembered as giving nothing, at most (game, account and turn). */
export const MAX_HISTORY_ASKED = 500;

export interface GameFacts {
  /** A started game's mod settings (mod id → `Mod.Settings` text), as GetGameSettings answered them. */
  modSettings: BoundedMemo<number, ReadonlyMap<number, string>>;
  /** A started game's mod ids (GameFeed's settings), as warapp_recent_events read them. */
  modIds: BoundedMemo<number, readonly number[]>;
  /**
   * `game:account:turn` keys whose GameFeed `GetHistory` read answered without a board for any turn it was asked for:
   * asked once per process (nothing new comes from asking again within the turn).
   */
  historyAsked: BoundedMemo<string, true>;
}

export function createGameFacts(): GameFacts {
  return {
    modSettings: new BoundedMemo(MAX_GAME_FACTS),
    modIds: new BoundedMemo(MAX_GAME_FACTS),
    historyAsked: new BoundedMemo(MAX_HISTORY_ASKED),
  };
}

/** Whether a game (GameFeed state) has started: its settings and mods are fixed. A lobby or picking game has not. */
export function gameStarted(state: string | undefined): boolean {
  return state === 'Playing' || state === 'Finished';
}
