// Data audit 2026-12-01: one opponent's level and boot rate, read once per game at a planned turn (small games only).
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readDecisionLog, recordSeats } from '../src/decision-log.js';
import { scoutAtFirstContact } from '../src/tools/scout.js';

const ME = 4412345677;
const FOE = 7176543229;
const FOE2 = 8812345688;
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'first-contact-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const seat = (id: number) => ({ id, name: 'x', isAI: false, humanTurnedIntoAI: false, state: 'Playing' });

describe('scoutAtFirstContact', () => {
  it('reads one opponent the log has no level for, keeps it, and reads nobody twice', async () => {
    const html = await readFile(join(__dirname, 'fixtures', 'scout-profile.html'), 'utf8');
    const asked: string[] = [];
    const ctx = { dataDir: dir, fetchPage: async (url: string) => (asked.push(url), html) } as never;
    const game = { id: 9, numberOfTurns: 3, players: [seat(ME), seat(FOE), seat(FOE2)] } as never;
    await recordSeats(dir, 9, ME, { turn: 4, players: [seat(ME), seat(FOE), seat(FOE2)], create: true });
    expect(await scoutAtFirstContact(ctx, game, ME)).toBe(true);
    expect(await scoutAtFirstContact(ctx, game, ME)).toBe(true);
    expect(await scoutAtFirstContact(ctx, game, ME)).toBe(false);
    expect(asked).toHaveLength(2);
    const log = await readDecisionLog(dir, 9, ME);
    expect(typeof log?.opponents?.[String(FOE)]?.level).toBe('number');
  });

  it('reads nothing in a game of more than four seats, or with no log', async () => {
    const ctx = { dataDir: dir, fetchPage: async () => '' } as never;
    const many = [ME, FOE, FOE2, 1, 2].map(seat);
    expect(await scoutAtFirstContact(ctx, { id: 9, numberOfTurns: 3, players: many } as never, ME)).toBe(false);
    expect(await scoutAtFirstContact(ctx, { id: 10, numberOfTurns: 3, players: [seat(ME), seat(FOE)] } as never, ME)).toBe(false);
  });

  it("takes the log warapp_plan_turn already read, and reads it when that call's read found none (a log it started)", async () => {
    const html = await readFile(join(__dirname, 'fixtures', 'scout-profile.html'), 'utf8');
    const asked: string[] = [];
    const ctx = { dataDir: dir, fetchPage: async (url: string) => (asked.push(url), html) } as never;
    const game = { id: 11, numberOfTurns: 3, players: [seat(ME), seat(FOE)] } as never;
    await recordSeats(dir, 11, ME, { turn: 4, players: [seat(ME), seat(FOE)], create: true });
    const read = await readDecisionLog(dir, 11, ME);
    // The given log says FOE was read already: nobody is asked (the file on disk is not read).
    const known = { ...read!, opponents: { [String(FOE)]: { firstSeen: 1, level: 12 } } } as never;
    expect(await scoutAtFirstContact(ctx, game, ME, { log: Promise.resolve(known) })).toBe(false);
    expect(asked).toHaveLength(0);
    // None read at the start: the log on disk (started since) is read.
    expect(await scoutAtFirstContact(ctx, game, ME, { log: Promise.resolve(undefined) })).toBe(true);
    expect(asked).toHaveLength(1);
  });
});
