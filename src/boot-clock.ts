// #983: a player's boot clock as the web client's Clock dialog works it out (read from the client bundle
// locally, UNVERIFIED live). The game details' GamePlayer carries, per player, when its turn began
// (`turnStartedAt`), its banked time (`bankMs`) and its recent turn times (`turnTimesSec`). The client counts
// the time left as boot time + bank − the time since that player's turn began: the turn clock runs down
// first, then the bank, and a player is booted only once both reach 0. The game's `lastTurnTime` is not
// that turn start (live, a player's own turn start read hours later than it), so a boot worked out from it
// may be far off.
//
// Pure: no request, no clock of its own (`now` is passed in). Vacations are not counted (the client adds a
// vacation that runs past the boot; the details' vacation end is not read here).

/** One player's clock fields from the game details. */
export interface SeatClock {
  /** Banked time in milliseconds (0 without banking boot times); `null` when it did not read as a span. */
  bankMs: number | null;
  /** When this player's turn began; `null` when the details carry none. */
  turnStartedAt: Date | null;
  /** Its recent turns' lengths in seconds, newest last; `null` when absent. */
  turnTimesSec: number[] | null;
  /** It has committed its orders this turn. */
  committed: boolean;
}

/** A boot clock worked out for one player, in whole minutes. */
export interface BootClock {
  turnStartedAt: string;
  /** Minutes since its own turn began. */
  elapsedMinutes: number;
  /** Its whole bank. */
  bankMinutes: number;
  /** Against the direct boot (what the client's Clock dialog shows): the turn clock left, then the bank left. */
  turnClockMinutes?: number;
  bankLeftMinutes?: number;
  /** Minutes until each boot (boot + bank − elapsed), 0 when due; absent when the game has no such boot. */
  directBootInMinutes?: number;
  autoBootInMinutes?: number;
  directBootAt?: string;
  autoBootAt?: string;
  /** Its average turn over the turns the details list (`turnTimesSec`); absent with none. */
  averageTurnMinutes?: number;
}

/** A setting at or past this many minutes means that boot is off (ten years: war.app's "never"). */
const NEVER_MINUTES = 10 * 365 * 24 * 60;

const on = (m: number | undefined): m is number => m !== undefined && m > 0 && m < NEVER_MINUTES;

/**
 * The boot clock of a player from its details `clock`, the game's boot minutes and `now` (epoch ms);
 * `undefined` when the turn start or the bank did not read.
 */
export function bootClockOf(
  clock: SeatClock,
  rules: { directBootMinutes?: number | undefined; autoBootMinutes?: number | undefined },
  now: number,
): BootClock | undefined {
  if (clock.turnStartedAt === null || clock.bankMs === null) return undefined;
  const start = clock.turnStartedAt.getTime();
  if (!Number.isFinite(start)) return undefined;
  const elapsedMs = Math.max(0, now - start);
  const bankMs = Math.max(0, clock.bankMs);
  const out: BootClock = {
    turnStartedAt: new Date(start).toISOString(),
    elapsedMinutes: Math.floor(elapsedMs / 60_000),
    bankMinutes: Math.floor(bankMs / 60_000),
  };
  const leftMs = (bootMinutes: number) => Math.max(0, bootMinutes * 60_000 + bankMs - elapsedMs);
  if (on(rules.directBootMinutes)) {
    const left = leftMs(rules.directBootMinutes);
    // The client: past the bank's worth, the turn clock shows what is above it; below, the bank is being eaten.
    out.turnClockMinutes = Math.floor(Math.max(0, left - bankMs) / 60_000);
    out.bankLeftMinutes = Math.floor(Math.min(bankMs, left) / 60_000);
    out.directBootInMinutes = Math.ceil(left / 60_000);
    out.directBootAt = new Date(start + rules.directBootMinutes * 60_000 + bankMs).toISOString();
  }
  if (on(rules.autoBootMinutes)) {
    out.autoBootInMinutes = Math.ceil(leftMs(rules.autoBootMinutes) / 60_000);
    out.autoBootAt = new Date(start + rules.autoBootMinutes * 60_000 + bankMs).toISOString();
  }
  const times = clock.turnTimesSec?.filter((t) => Number.isFinite(t) && t >= 0) ?? [];
  if (times.length) out.averageTurnMinutes = Math.round(times.reduce((n, t) => n + t, 0) / times.length / 60);
  return out;
}
