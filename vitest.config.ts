import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// The fleet preset excludes `.claude/**` (agent worktrees), node_modules and dist.
export default defineFleetConfig({
  // Refuses every outbound connection but loopback (see the file's header).
  setupFiles: ['./tests/setup/no-network.ts'],
  test: {
    // One temporary folder per run, removed at the end (tests leaked ~1M folders into the system temp).
    globalSetup: ['./tests/setup/temp-dir.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      // #133: the level at the time (97.1 / 91.3 / 97.5 / 98.4) less a small margin, so coverage
      // cannot slide unnoticed. Raise these as coverage rises; never lower them to pass.
      thresholds: { statements: 96, branches: 90, functions: 96, lines: 97 },
    },
  },
});
