import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main'),
      '@renderer': resolve(__dirname, 'src/renderer')
    }
  },
  test: {
    environment: 'node',
    pool: 'threads',
    setupFiles: ['./tests/renderer/i18nTestSetup.ts'],
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    globals: false,
    testTimeout: process.env.CI ? 90_000 : 20_000,
    // Modern GitHub-hosted standard runners (windows-latest / macos-15-intel / ubuntu-latest) provide 4 vCPUs.
    ...(process.env.CI ? { maxWorkers: 4 } : {})
  }
})
