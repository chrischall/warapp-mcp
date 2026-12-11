#!/usr/bin/env node
// LOCAL research script (never in CI), #870: free-for-all arena games, one seat a variant of the planner and every
// other seat today's planner, against the same seed played with today's planner on every seat (the baseline).
// Usage: npm run build && node scripts/arena-ffa.mjs --players 3 --seeds 1-100 --fog --config weak-cleanup [--turns 40] [--big-bonuses] [--boost 1.8]
// `--config` is a comma list of `PlanOptions.experiments` names joined by `+` (`base` for the baseline alone).
// Prints one JSON line per game: {players, seed, seat, config, turns, fog, result} (seat -1 for the baseline).
// Summary: node scripts/arena-ffa.mjs --summarize games.jsonl [more.jsonl …] prints one JSON line per config and
// player count (`ffaPairedSummary`): each variant game against the same seat of the baseline game of its seed, turn
// limit and fog (lines without turns/fog, from before they were recorded, pair on players and seed alone), as
// `outcome` (won, then alive, then others eliminated) and `standing` (won > alive > out, then final income), each with
// better/worse/same and a two-sided sign-test p; `definitions` spells both out.
import { readFileSync } from 'node:fs';
import { ffaPairedSummary, playArenaFfa, plannerBot } from '../dist/analysis/arena.js';

const args = process.argv.slice(2);
const at = args.indexOf('--summarize');
if (at >= 0) {
  const lines = args
    .slice(at + 1)
    .filter((f) => !f.startsWith('--'))
    .flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  for (const s of ffaPairedSummary(lines)) console.log(JSON.stringify(s));
  process.exit(0);
}
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const n = Number(opt('--players', '3'));
const [lo, hi] = opt('--seeds', '1-10').split('-').map(Number);
const turns = Number(opt('--turns', '40'));
const fog = args.includes('--fog');
const bigBonuses = args.includes('--big-bonuses'); // #978: bonuses too costly to finish
const configs = opt('--config', 'base').split(',');
// #777: a lead position — seat 0's income × the factor every turn; the variant then plays seat 0 only.
const boostFactor = opt('--boost', null);
const boost = boostFactor === null ? undefined : { seat: 0, factor: Number(boostFactor) };

for (let seed = lo; seed <= hi; seed++)
  for (const config of configs) {
    if (config === 'base') {
      const bots = Array.from({ length: n }, (_, i) => plannerBot(`p${i}`));
      const result = playArenaFfa({ seed, bots, maxTurns: turns, fog, bigBonuses, boost });
      console.log(JSON.stringify({ players: n, seed, seat: -1, config, turns, fog, result }));
      continue;
    }
    const experiments = config.split('+');
    for (let seat = 0; seat < (boost ? 1 : n); seat++) {
      const bots = Array.from({ length: n }, (_, i) => (i === seat ? plannerBot(config, { experiments }) : plannerBot(`p${i}`)));
      const result = playArenaFfa({ seed, bots, maxTurns: turns, fog, bigBonuses, boost });
      console.log(JSON.stringify({ players: n, seed, seat, config, turns, fog, result }));
    }
  }
