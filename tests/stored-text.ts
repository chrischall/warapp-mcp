import { readFileSync } from 'node:fs';
import { unpackBytes } from '../src/packed-file.js';

/** A decision log's or board cache's text, packed or plain. */
export const storedText = (path: string): string => unpackBytes(readFileSync(path)).toString('utf8');
