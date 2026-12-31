// The big per-game JSON files (the decision logs, src/decision-log.ts; the board caches, src/trend.ts) stored
// brotli-packed. mcp-host saves a hosted data directory as one snapshot of at most 256 MiB, counted by file size, and
// plain logs and boards passed it (2026-12-15), so nothing written after that was saved. Measured on 28 real logs
// (36.7 MB): brotli at quality 9 packs 21.8×, 9 ms a log, under 1 ms to unpack; zstd at 9 17.8×, gzip 8.1×; zstd at 19
// packs 22.8× but takes 24 times as long.
//
// A packed file keeps its name. It is MAGIC, the text's own header (everything up to and including `"turns":`), a
// newline, then the whole text packed, so a caller that needs only the header still reads just the head of the file.
// A file without MAGIC is plain JSON (written before this, or too small to be worth packing) and reads as it is.
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, brotliDecompressSync, constants } from 'node:zlib';
import { withPathLock } from './path-lock.js';

const compress = promisify(brotliCompress);
const MAGIC = 'warapp-br1 ';
const TURNS = '"turns":';
/** A header longer than this is not one; the text is then kept plain. */
const MAX_HEADER = 1024;
/** Text under this many bytes stays plain: it takes one disk block either way. */
export const PACK_MIN_BYTES = 4096;

export const isPacked = (bytes: Uint8Array): boolean => Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, MAGIC.length)).toString('latin1') === MAGIC;

/** The bytes to store for `text`: packed, or the text itself when it is small or has no header. */
export async function packText(text: string): Promise<Buffer> {
  const plain = Buffer.from(text, 'utf8');
  const at = text.slice(0, MAX_HEADER).indexOf(TURNS);
  const head = text.slice(0, at + TURNS.length);
  if (plain.length < PACK_MIN_BYTES || at < 0 || head.includes('\n')) return plain;
  const body = await compress(plain, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 9,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: plain.length,
    },
  });
  return Buffer.concat([Buffer.from(`${MAGIC}${head}\n`, 'utf8'), body]);
}

/** The text's bytes from a stored file's; plain ones are given back as they are. Throws on a damaged packed file. */
export function unpackBytes(bytes: Buffer): Buffer {
  return isPacked(bytes) ? brotliDecompressSync(bytes.subarray(bytes.indexOf(0x0a) + 1)) : bytes;
}

/** A stored file's text, packed or plain. */
export async function readStoredText(path: string): Promise<string> {
  return unpackBytes(await readFile(path)).toString('utf8');
}

/** The first `bytes` bytes of a stored file as text; of a packed one, its header, ending in `"turns":`. */
export async function readHead(path: string, bytes: number): Promise<string> {
  const fh = await open(path, 'r');
  try {
    const buf = Buffer.alloc(bytes + MAGIC.length);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead);
    if (!isPacked(head)) return head.subarray(0, bytes).toString('utf8');
    const end = head.indexOf(0x0a);
    return head.subarray(MAGIC.length, end < 0 ? undefined : end).toString('utf8');
  } finally {
    await fh.close();
  }
}

/** Write `bytes` to `path` through a temporary file no other writer shares (0600, in a 0700 folder). */
async function replaceFile(path: string, bytes: Buffer, times?: { atime: Date; mtime: Date }): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, bytes, { mode: 0o600 });
    if (times) await utimes(tmp, times.atime, times.mtime);
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Store `body` as JSON at `path`, packed. */
export async function writePackedJson(path: string, body: unknown): Promise<void> {
  await replaceFile(path, await packText(JSON.stringify(body)));
}

/**
 * Pack a plain file in place under its path lock, its time kept (pruning goes by it). The packed bytes are unpacked
 * and compared before they replace the only copy. Never throws.
 */
export async function packExisting(path: string): Promise<'packed' | 'unchanged' | 'failed'> {
  try {
    return await withPathLock(path, async () => {
      const { size, atime, mtime } = await stat(path);
      if (size < PACK_MIN_BYTES) return 'unchanged';
      const plain = await readFile(path);
      if (isPacked(plain)) return 'unchanged';
      const packed = await packText(plain.toString('utf8'));
      if (!isPacked(packed)) return 'unchanged';
      if (!unpackBytes(packed).equals(plain)) return 'failed';
      await replaceFile(path, packed, { atime, mtime });
      return 'packed';
    });
  } catch {
    return 'failed';
  }
}
