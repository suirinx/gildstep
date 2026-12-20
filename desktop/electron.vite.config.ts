import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@main': resolve('src/main')
      }
    },
    build: {
      minify: true,
      externalizeDeps: false,
      rollupOptions: {
        // Main-process entries: the Electron app, the standalone local MCP stdio bridge
        // (`out/main/mcp-stdio-bridge.js`, unpacked from app.asar), and the quant backtest worker.
        input: {
          index: resolve('src/main/index.ts'),
          'mcp-stdio-bridge': resolve('src/main/services/mcp/stdioBridge.ts'),
          'quant-backtest-worker': resolve('src/main/services/quant/quantBacktestWorker.ts')
        },
        external: ['electron', 'node:sqlite', /^node:.*/],
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/')
            if (normalized.includes('/src/shared/i18n/')) {
              return 'i18n-core'
            }
            return undefined
          }
        }
      }
    }
  },
  preload: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      // Sandboxed preload cannot resolve arbitrary node_modules at runtime; bundle preload deps cleanly.
      minify: true,
      externalizeDeps: false
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': resolve('src/shared'),
        '@renderer': resolve('src/renderer')
      }
    },
    build: {
      minify: true,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/')
            const coreLocaleFiles = [
              '/common.json',
              '/errors.json',
              '/agent.json',
              '/alerts.json',
              '/dialogs.json',
              '/backend.json',
              '/services.json',
              '/planning.json',
              '/ledger.json',
              '/market.json',
              '/taxonomy.json',
              '/shareCard.json'
            ]
            const isCoreLocaleFile = coreLocaleFiles.some((suffix) => normalized.endsWith(suffix))
            if (
              normalized.endsWith('/src/shared/i18n/locales/en.ts') ||
              (normalized.includes('/src/shared/i18n/locales/en/') && !isCoreLocaleFile)
            ) {
              return 'locale-en'
            }
            if (
              normalized.endsWith('/src/shared/i18n/locales/zh-CN.ts') ||
              (normalized.includes('/src/shared/i18n/locales/zh-CN/') && !isCoreLocaleFile)
            ) {
              return 'locale-zh'
            }
            if (isCoreLocaleFile && normalized.includes('/src/shared/i18n/locales/')) {
              return 'locale-core'
            }
            if (normalized.includes('/node_modules/')) {
              if (
                normalized.includes('/node_modules/react/') ||
                normalized.includes('/node_modules/react-dom/') ||
                normalized.includes('/node_modules/scheduler/')
              ) {
                return 'vendor-react'
              }
              if (
                normalized.includes('/node_modules/recharts/') ||
                normalized.includes('/node_modules/d3-') ||
                normalized.includes('/node_modules/victory-vendor/') ||
                normalized.includes('/node_modules/decimal.js-light/') ||
                normalized.includes('/node_modules/eventemitter3/') ||
                normalized.includes('/node_modules/recharts-scale/') ||
                normalized.includes('/node_modules/lodash/') ||
                normalized.includes('/node_modules/@reduxjs/') ||
                normalized.includes('/node_modules/immer/') ||
                normalized.includes('/node_modules/es-toolkit/') ||
                normalized.includes('/node_modules/reselect/')
              ) {
                return 'vendor-recharts'
              }
              if (normalized.includes('/node_modules/lucide-react/')) {
                return 'vendor-lucide'
              }
              if (
                normalized.includes('/node_modules/i18next/') ||
                normalized.includes('/node_modules/react-i18next/')
              ) {
                return 'vendor-i18n'
              }
            }
            return undefined
          }
        }
      }
    },
    plugins: [react(), tailwindcss()]
  }
})
