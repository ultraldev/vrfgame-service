import path from 'node:path'

import { defineConfig } from 'vitest/config'

const sourceDir = path.resolve(import.meta.dirname, 'src')
const testDir = path.resolve(import.meta.dirname, 'test')

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@test\//u, replacement: `${testDir}/` },
      { find: /^@\//u, replacement: `${sourceDir}/` },
    ],
  },
  test: {
    coverage: {
      exclude: ['**/*.d.ts', '**/dist/**', '**/node_modules/**', 'test/**'],
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html', 'lcov'],
      reportsDirectory: './coverage',
      thresholds: {
        branches: 15,
        functions: 25,
        lines: 30,
        statements: 30,
      },
    },
    environment: 'node',
    fileParallelism: false,
    include: ['test/**/*.test.ts'],
    restoreMocks: true,
  },
})
