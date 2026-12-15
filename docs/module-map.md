# 星阶 · Gildstep Module Lookup Map

> Map a change task directly to its first-read files and exact targeted Vitest command (run from `desktop/`).

| Task / Domain | Primary First-Read Files (under `desktop/`) | Exact Targeted Vitest Command (`cd desktop`) |
| :--- | :--- | :--- |
| **Fixed-scale money / FX / rounding** | `src/shared/engine/money.ts`, `src/shared/engine/accounting.ts` | `npx vitest run tests/engine/money.test.ts` |
| **Ledger events, trades, reversals, positions & read cache** | `src/shared/engine/ledger.ts`, `src/main/db/repositories/{portfolioRepo,portfolioReadCache}.ts`, `src/renderer/components/modals/TransactionModal.tsx` | `npx vitest run tests/engine/ledger.test.ts tests/main/repositories.test.ts` |
| **Month-End Reconciliation Lock & retro-edit guard** | `src/shared/engine/reconciliation.ts`, `src/main/db/repositories/reconciliationRepo.ts`, `src/renderer/components/v7/ReconciliationLockPanel.tsx` | `npx vitest run tests/engine/v7-engines.test.ts tests/main/v7-features.test.ts` |
| **Overview KPIs, XIRR, Forward-Only TWR** | `src/shared/engine/returns.ts`, `src/shared/engine/accounting.ts`, `src/renderer/views/OverviewView.tsx` | `npx vitest run tests/engine/returns.test.ts` |
| **Return Waterfall, Data Health & Four-Bucket Liquidity** | `src/shared/engine/attributionWaterfall.ts`, `src/main/db/repositories/portfolioInsights.ts`, `src/renderer/components/v7/AttributionAndBucketsSection.tsx` | `npx vitest run tests/engine/v7-engines.test.ts tests/main/v7-features.test.ts tests/renderer/v7-ui.test.ts` |
| **Portfolio Risk 6-Flag Dashboard & Watchlist Next-Actions** | `src/shared/engine/riskExposure.ts`, `src/main/db/repositories/portfolioInsights.ts`, `src/renderer/components/v7/RiskExposureBar.tsx`, `components/v4/WatchlistPanel.tsx` | `npx vitest run tests/engine/v7-engines.test.ts tests/main/v7-features.test.ts tests/renderer/v7-ui.test.ts` |
| **Benchmarks, Heatmap, Drawdown, Sankey, X-Ray, Carino** | `src/shared/engine/analytics.ts`, `src/renderer/components/analytics/AnalyticsPanelsSection.tsx`, `BenchmarkBlendModal.tsx` | `npx vitest run tests/engine/analytics.test.ts` |
| **FIRE & DCA Monte Carlo simulator** | `src/shared/engine/fire.ts`, `src/renderer/components/analytics/FireSimulatorPanel.tsx` | `npx vitest run tests/engine/fire.test.ts` |
| **Stress test & Forward-Only correlation** | `src/shared/engine/stressTest.ts`, `src/main/ipc/registerIpc.ts`, `src/renderer/components/analytics/StressAndCorrelationPanel.tsx` | `npx vitest run tests/engine/stressTest.test.ts` |
| **Rebalance Lab & multi-dim taxonomy** | `src/shared/engine/rebalance.ts`, `src/shared/engine/taxonomy.ts`, `src/renderer/views/RebalanceView.tsx`, `components/v4/TaxonomyManagerPanel.tsx` | `npx vitest run tests/engine/rebalance.test.ts tests/engine/taxonomy.test.ts` |
| **Credit cards, bills, repayments, investable cash** | `src/shared/engine/obligations.ts`, `src/main/db/repositories/obligationsRepo.ts`, `src/renderer/views/ObligationsView.tsx` | `npx vitest run tests/engine/obligations.test.ts tests/main/repositories.test.ts` |
| **Income calendar, dividend tax adj, YoC** | `src/shared/engine/income.ts`, `src/renderer/components/income/IncomeCalendarPanel.tsx` | `npx vitest run tests/engine/income.test.ts` |
| **Fund / ETF single-layer look-through** | `src/shared/engine/lookthrough.ts`, `src/renderer/components/v4/LookthroughPanel.tsx` | `npx vitest run tests/engine/lookthrough.test.ts` |
| **Watchlist & price/drawdown alert rules** | `src/shared/engine/alerts.ts`, `src/main/db/repositories/settingsAlertsRepo.ts`, `src/renderer/views/AlertsView.tsx`, `components/v4/WatchlistPanel.tsx` | `npx vitest run tests/engine/alerts.test.ts tests/main/repositories.test.ts` |
| **Monthly 3-min Quick Check-in** | `src/shared/engine/checkin.ts`, `src/renderer/components/modals/QuickCheckinModal.tsx` | `npx vitest run tests/engine/checkin.test.ts` |
| **CSV / TSV / clipboard broker import** | `src/shared/engine/csv.ts`, `src/shared/engine/importPresets.ts`, `src/renderer/components/modals/CsvImportModal.tsx` | `npx vitest run tests/engine/csv.test.ts tests/engine/importPresets.test.ts` |
| **Markdown report export** | `src/shared/engine/report.ts` | `npx vitest run tests/engine/report.test.ts` |
| **Market quotes, FX adapters & quote proxy** | `src/main/services/quotes/{sessionClient,adapters,quoteService}.ts` | `npx vitest run tests/main/quotes.test.ts` |
| **Market Intel RSS & 13F/KOL sandbox** | `src/shared/engine/intel.ts`, `src/main/services/intel/intelService.ts`, `src/renderer/views/MarketIntelView.tsx` | `npx vitest run tests/engine/intel.test.ts tests/main/v5-services.test.ts` |
| **Privacy-safe Share Card PNG** | `src/shared/engine/shareCard.ts`, `src/main/db/repositories/portfolioRepo.ts`, `src/renderer/components/modals/ShareCardModal.tsx` | `npx vitest run tests/engine/shareCard.test.ts` |
| **Screenshot OCR (Tesseract / Ollama / BYOK)** | `src/shared/engine/ocrParser.ts`, `src/main/services/ocr/ocrService.ts`, `src/renderer/components/settings/V5SettingsSections.tsx` | `npx vitest run tests/engine/ocrParser.test.ts tests/main/v5-services.test.ts` |
| **Local Agent Decision Workbench, Signals & Outcomes** | `src/shared/engine/{agentContext,decisionSignals}.ts`, `src/main/db/repositories/{agentResearchRepo,agentContextBuilder}.ts`, `src/main/services/agent/localAgentService.ts`, `src/renderer/components/v7/AgentDecisionWorkbench.tsx` | `npx vitest run tests/engine/v7-engines.test.ts tests/main/v7-agent.test.ts tests/renderer/v7-ui.test.ts` |
| **Local read-only MCP bridge (9 tools + stdio + Skill Pack)** | `src/main/services/mcp/{mcpService,stdioBridge}.ts`, `src/renderer/components/settings/V5SettingsSections.tsx`, `../SKILL.md`, `../plugin/` | `npx vitest run tests/main/v5-services.test.ts tests/main/v7-agent.test.ts tests/main/ipc-router.test.ts` |
| **Sandbox Backup Drill & Manual GitHub Update Check** | `src/main/services/backup/backupDrillService.ts`, `src/main/services/updateCheckService.ts`, `src/renderer/components/v7/V7SettingsSections.tsx` | `npx vitest run tests/main/v7-ops.test.ts` |
| **Offline encrypted Emergency Kit HTML** | `src/shared/engine/emergencyKit.ts`, `src/main/services/emergency/emergencyKitService.ts` | `npx vitest run tests/engine/emergencyKit.test.ts tests/main/v5-services.test.ts` |
| **Cross-device encrypted Sync Mirror v1** | `src/main/services/sync/syncMirrorService.ts`, `src/renderer/components/settings/SyncMirrorSection.tsx`, `../docs/cross-device-sync-protocol.md` | `npx vitest run tests/main/v6-sync.test.ts` |
| **SQLite Schema v7 (43 tables), migrations, `.gsbackup`, quarantine** | `src/main/db/{schema,migrations,engine,guard,backup,profiles}.ts`, `src/renderer/components/layout/RecoveryScreen.tsx` | `npx vitest run tests/main/db-safety.test.ts` |
| **IPC router, Zod schemas, Preload bridge** | `src/shared/schemas/ipc.ts`, `src/shared/types/ipc.ts`, `src/main/ipc/registerIpc.ts`, `src/preload/index.ts` | `npx vitest run tests/main/ipc-router.test.ts tests/main/preload-shell.test.ts` |
| **Device PIN lock, SecurityGuard, Privacy Blur** | `src/main/security/{guard,lockStore}.ts`, `src/main/services/notifier.ts`, `src/renderer/stores/useAppStore.ts`, `components/common/{MaskedValue,MaskedNumberInput}.tsx` | `npx vitest run tests/main/security.test.ts tests/renderer/store-security.test.ts` |
| **Startup ordering, Step 0 probe, GPU safe mode, `React.lazy`** | `src/main/index.ts`, `src/main/window/desktopShell.ts`, `src/renderer/App.tsx`, `components/common/AppErrorBoundary.tsx` | `npx vitest run tests/main/startup-hardening.test.ts tests/renderer/startup-resilience.test.ts` |
| **Build slimming, `@electron/fuses`, `asarUnpack`, CI** | `package.json`, `electron.vite.config.ts`, `electron-builder.yml`, `scripts/prune-locales.cjs`, `../.github/workflows/{ci,release}.yml` | `npm run typecheck && npm run test` |

## Fast Full Verification Commands

```powershell
# Typecheck (main + preload + renderer)
npm --prefix desktop run typecheck

# Full Vitest suite (all 36 test files)
npm --prefix desktop test

# Windows NSIS + Portable build (only when packaging release artifacts)
npm --prefix desktop run dist:win
```
