// Private files under the data directory: `0700` directories and atomic `0600` writes, shared by the client-bundle
// cache (bundle.ts) and the client-build archive (bundle-archive.ts).
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';

/** This process's unfinished writes (temporary files not yet renamed into place). */
const writing = new Set<string>();

/** Whether this process is still writing the temporary file `file`. */
export const isBeingWritten = (file: string): boolean => writing.has(file);

/**
 * Create `dir` (and missing parents) `0700`; when it already exists with group/other bits
 * and this process owns it, tighten it to `0700` (a `mkdir` mode never changes an existing
 * directory). No-op on Windows, which has no POSIX modes.
 */
export async function ensurePrivateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32' || typeof process.getuid !== 'function') return;
  const st = await stat(dir);
  if ((st.mode & 0o077) !== 0 && st.uid === process.getuid()) await chmod(dir, 0o700);
}

/** Write `data` to `file` `0600` through a fresh temporary file and a rename. */
export async function writePrivateAtomic(file: string, data: Buffer | string): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  writing.add(tmp);
  try {
    await writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  } finally {
    writing.delete(tmp);
  }
}
