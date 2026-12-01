// The local secret mixed into the border guess's seed (src/analysis/guess.ts `guessSeed`). The code
// is public, so a seed from the game id and turn alone could be reproduced by an opponent who reads
// it; with this salt the draw stays the same when a turn is planned again here, and unreadable
// elsewhere. Kept at `<dataDir>/guess-salt` (0600, atomic); without a data directory, or when it
// cannot be written, a salt for this process only. Never logged, never in a tool result.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withPathLock } from './path-lock.js';

const SALT = /^[0-9a-f]{32}$/;
let processSalt: string | undefined;
const cached = new Map<string, string>();

export const guessSaltPath = (dir: string) => join(dir, 'guess-salt');

/**
 * The salt {@link guessSalt} would return, without creating one: `undefined` when none exists yet (no
 * guess has been drawn with it). For a reader that must write nothing (#275 pattern 3). Never throws.
 */
export async function peekGuessSalt(dir: string | undefined): Promise<string | undefined> {
  if (!dir) return processSalt;
  const hit = cached.get(dir);
  if (hit) return hit;
  try {
    const text = (await readFile(guessSaltPath(dir), 'utf8')).trim();
    if (SALT.test(text)) return text;
  } catch {
    // Not there.
  }
  // A salt that could not be kept falls back to this process's (guessSalt).
  return processSalt;
}

/** The salt for `dir` (created on first use), else this process's. Never throws. */
export async function guessSalt(dir: string | undefined): Promise<string> {
  const fallback = () => (processSalt ??= randomBytes(16).toString('hex'));
  if (!dir) return fallback();
  const hit = cached.get(dir);
  if (hit) return hit;
  const path = guessSaltPath(dir);
  // Under the file's path lock: callers asking together read the one salt the first of them made,
  // never each a salt of its own (the later rename would leave the earlier callers' salt unkept).
  return withPathLock(path, async () => {
    const made = cached.get(dir);
    if (made) return made;
    try {
      const text = (await readFile(path, 'utf8')).trim();
      if (SALT.test(text)) {
        cached.set(dir, text);
        return text;
      }
    } catch {
      // Not there yet.
    }
    const salt = randomBytes(16).toString('hex');
    const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(tmp, salt, { mode: 0o600 });
      await rename(tmp, path);
      cached.set(dir, salt);
      return salt;
    } catch {
      try {
        await rm(tmp, { force: true });
      } catch {
        // No folder to leave it in.
      }
      return fallback();
    }
  });
}
