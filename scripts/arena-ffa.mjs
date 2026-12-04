#!/usr/bin/env node
// LOCAL research script (never in CI), #870: free-for-all arena games, one seat a variant of the planner and every
// other seat today's planner, against the same seed played with today's planner on every seat (the baseline).
// Usage: npm run build && node scripts/arena-ffa.mjs --players 3 --seeds 1-100 --fog --config weak-cleanup [--turns 40]
// `--config` is a comma list of `PlanOptions.experiments` names joined by `+` (`base` for the baseline alone).
// Prints one JSON line per game: {players, seed, seat, config, result} (seat -1 for the baseline).
import { playArenaFfa, plannerBot } from '../dist/analysis/arena.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const n = Number(opt('--players', '3'));
const [lo, hi] = opt('--seeds', '1-10').split('-').map(Number);
const turns = Number(opt('--turns', '40'));
const fog = args.includes('--fog');
const configs = opt('--config', 'base').split(',');

for (let seed = lo; seed <= hi; seed++)
  for (const config of configs) {
    if (config === 'base') {
      const bots = Array.from({ length: n }, (_, i) => plannerBot(`p${i}`));
      const result = playArenaFfa({ seed, bots, maxTurns: turns, fog });
      console.log(JSON.stringify({ players: n, seed, seat: -1, config, result }));
      continue;
    }
    const experiments = config.split('+');
    for (let seat = 0; seat < n; seat++) {
      const bots = Array.from({ length: n }, (_, i) => (i === seat ? plannerBot(config, { experiments }) : plannerBot(`p${i}`)));
      const result = playArenaFfa({ seed, bots, maxTurns: turns, fog });
      console.log(JSON.stringify({ players: n, seed, seat, config, result }));
    }
  }
