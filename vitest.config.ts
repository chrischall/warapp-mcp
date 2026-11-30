import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Claude Code puts agent worktrees, each a full copy of the repo, under .claude/worktrees/: without this a
    // root `vitest run` runs every copy's tests too.
    exclude: [...configDefaults.exclude, '**/.claude/**'],
    // Refuses every outbound connection but loopback (see the file's header).
    setupFiles: ['./tests/setup/no-network.ts'],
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
