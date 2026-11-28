import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globalSetup: ['test/global-setup.js'],
    setupFiles: ['test/setup.js'],
    fileParallelism: false, // todos os arquivos usam o mesmo banco
    testTimeout: 20_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      // pontos de entrada finos (só chamam createApp/migrate/criarAdmin, que são testados)
      exclude: ['src/server.js', 'src/scripts/**'],
      reporter: ['text', 'html'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
    },
  },
});
