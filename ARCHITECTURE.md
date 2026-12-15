# 星阶 · Gildstep — Architecture Map

> Desktop architecture for Gildstep `v1.7.0` (Schema v10).
> Task-to-file & test lookup table: [docs/module-map.md](docs/module-map.md).

## 1. Process Topology & Trust Boundaries

星阶 · Gildstep (`io.github.suirinx.gildstep`, official release line since v0.9.0) is a local-first Windows Electron desktop workbench (`Electron 45`, embedded `Node 24` with native `node:sqlite`, zero `node-gyp` native addons).

```text
+-------------------------------------------------------------------------+
| Renderer Process (React 19 + Tailwind CSS v4 + Zustand + Recharts)      |
|  - sandbox=true, contextIsolation=true, nodeIntegration=false           |
|  - Self-hosted IBM Plex Sans/Mono (.woff2) under font-src 'self' CSP    |
|  - React.lazy code splitting (Overview eager; 8 views + 10 modals lazy) |
|  - Zero direct FS, SQLite, or HTTP access; calls window.folioApi only   |
+------------------------------------+------------------------------------+
                                     | IPC (contextBridge, typed IpcClientContext)
+------------------------------------v------------------------------------+
| Preload Bridge (desktop/src/preload/index.ts, externalizeDeps: false)   |
|  - Thin invoke() / on() proxy exposing FolioApi; zero Node built-ins    |
+------------------------------------+------------------------------------+
                                     | ipcMain.handle (senderFrame + SecurityGuard)
+------------------------------------v------------------------------------+
| Main Process (desktop/src/main/*)                                       |
|  - IPC Router: ipc/registerIpc.ts (+ 4 domain registrars: SecurityBackup,|
|    PortfolioCrud, QuotesMarket, ObligationsJournal + ResearchExecution)  |
|  - Security: security/guard.ts, security/lockStore.ts                   |
|  - Storage: db/{engine,guard,schema,migrations,backup,profiles,         |
|    marketCacheDb,paperTradingDb}.ts                                     |
|  - Repositories: portfolioRepo (+ 8 domain helpers, attributionHelpers, |
|    portfolioReadCache, portfolioInsights, watchlistRepoHelpers,         |
|    agentContextBuilder), reconciliationRepo, agentResearchRepo,         |
|    obligationsRepo, settingsAlertsRepo, dossierRepo,                    |
|    researchSessionsRepo                                                 |
|  - Services: quotes (+ multi-source OHLCV/fundamentals fallback),       |
|    intel (+ symbolCatalystService sentiment + 7x24 newsflash), ocr,     |
|    mcp (35 tools across mcpToolMetadata, approvalManager,               |
|    privacyHelpers, read/write handlers + audit + stdio bridge), broker  |
|    (IBKR/Schwab/Firstrade read-only sync + read-only US options +       |
|    ephemeral in-memory self-signed 127.0.0.1 HTTPS OAuth listener +     |
|    fs.watch), agent (claude/codex/agy/custom CLI streaming runner +     |
|    Multi-Lens arbitration/risk override + 8-scenario eval), quant       |
|    (+ customStrategyStore + custom strategy walk-forward backtest +     |
|    quantBacktestWorker off-main-thread runner), market (breadth/        |
|    sectors), decision, execution (paper + Scheme A read-only live       |
|    preview), diagnostics, backup (sandbox drill), updateCheck/updater,  |
|    emergency, sync, scheduler                                           |
|  - Shell: window/desktopShell.ts (Skia/WARP default on Windows 2D)      |
+------------------------------------+------------------------------------+
                                     | Imports pure deterministic math
+------------------------------------v------------------------------------+
| Shared Pure Core (desktop/src/shared/*)                                 |
|  - types/domain.ts -> domain/{core,security,market,portfolio,broker,    |
|    quant,agent}.ts (strict acyclic DAG), types/ipc.ts, schemas/ipc.ts,  |
|    engine/*.ts (50 pure modules incl. crossAssetContext.ts)             |
|  - Zero Electron, DOM, SQLite, or Node-FS dependencies                  |
+-------------------------------------------------------------------------+
```

### Network Session Partition Isolation
Outbound HTTP traffic NEVER uses `globalThis.fetch` / `net.fetch` and NEVER shares cookies or proxy rules across trust domains:

| Partition / Transport | Owner Module | Isolation & Hardening Contract |
| :--- | :--- | :--- |
| `persist:market-quotes` | `services/quotes/sessionClient.ts` | Strict `ALLOWED_QUOTE_HOSTS` allowlist for live quotes/FX only; never polluted by RSS/AI/WebDAV. |
| `persist:market-intel` | `services/intel/intelService.ts`, `services/updateCheckService.ts` | HTTPS/443 only, private/metadata IPv4/IPv6 blocking, `<= 2` per-hop validated redirects, ETag/304, 403/429 backoff, byte caps, zero DTD/ENTITY; GitHub Release update check & opt-in SHA-256 verified update downloads enforce strict GitHub release host allowlists (initial + final URL). |
| `persist:byok-ai` | `services/ocr/ocrService.ts` | Opt-in user-confirmed BYOK vision API (async-ready `safeStorage` wrapper); offline Tesseract uses `execFile(..., { shell: false })`; local Ollama uses loopback `http.request` only. |
| `persist:sync-webdav` | `services/sync/syncMirrorService.ts` | HTTPS WebDAV (3xx blocked against Basic Auth leaks, async-ready `safeStorage` wrapper); optional LAN HTTP still blocks `169.254.0.0/16` & `fe80::/10`; streaming byte cap & body timeout. |
| `persist:broker-sync` | `services/broker/brokerSyncService.ts` | Strict HTTPS host allowlist (`ndcdyn.interactivebrokers.com`, `gdcdyn.interactivebrokers.com`, `api.schwabapi.com`), manual redirect validation, automatic ephemeral in-memory self-signed `127.0.0.1` loopback HTTPS OAuth callback listener (zero disk cert writes, Host header & constant-time CSRF `state` guard + manual paste fallback), read-only US equity options parsing/display strictly isolated from SQLite spot ledger, zero password scraping (Firstrade offline CSV/OFX & debounced symlink-safe `fs.watch` drop-folder watcher only), DPAPI `safeStorage` write-only encrypted token storage (`security/broker-sync-config.json`, fail-closed), bound one-time `previewToken` & single-transaction atomic commit. |
| Loopback HTTP (`127.0.0.1`) & Stdio Bridge | `services/mcp/mcpService.ts`, `out/main/mcp-stdio-bridge.js` | Default OFF, default `privacy_ratio_only`, 35 tools total (24 read-only including `get_symbol_catalysts`, `get_annual_attribution`, and `get_cross_asset_context` + 9 opt-in `full_control` write tools with throttled pre-write `VACUUM INTO` backups + 2 destructive tools gated by Desktop Popup Secondary Confirmation via `event:mcpApprovalRequested`), modularized across `mcpToolMetadata`, `mcpApprovalManager`, `mcpPrivacyHelpers`, `mcpReadToolHandlers`, and `mcpWriteToolHandlers`; `Host`/`Origin` checked, constant-time Bearer token, 60 req/min limit, append-only `mcp-action-audit.jsonl`, 3 Ironclad Bottom Lines (zero credential/PIN access, instant lock revocation/approval cancellation, `live_bridge` hard-rejected); standalone `mcp-stdio-bridge.js` unpacked via `asarUnpack`; paired with repo-level `SKILL.md` & `plugin/`; never opens SQLite directly. |
| Local Agent CLI Runner | `services/agent/localAgentService.ts` | First-class detection & binding for `claude`, `codex`, and `agy`, plus `custom_cli` and `manual_paste`. Uses `shell: false` with stdin or a temporary `prompt.txt` inside a per-run directory in the captured profile's `.staging` folder for both full analysis and locked-symbol follow-up Q&A, cleaning up in `finally` and retrying cleanup on startup. Single-symbol prompts restrict details to matching tickers. The selected agent may forward data to a remote model. |
| Off-Main-Thread Quant Worker | `services/quant/quantBacktestWorker.ts` | Dedicated Node `worker_threads` worker running deterministic zero-LLM backtests and parameter-stability grids off the Electron main-process event loop so UI IPC stays responsive. |
| Isolated Paper & Live Bridge Preview | `services/execution/autoExecutionService.ts` | Operates strictly against isolated `trading/paper-execution*.db` (never touches `gildstep.db`). In v1.0.1 (Scheme A), live broker real-order dispatch is disabled (read-only preview mode with loopback-only URL & query-credential firewall); `demo` profile is hard-blocked from live bridge. |

Cross-session proxy updates in `registerIpc.ts` synchronize every session partition; partial failure blocks outbound traffic rather than leaving mixed proxy state.

### Renderer Shell Topology (`desktop/src/renderer/`)
- **State Store**: `stores/useAppStore.ts` (thin 106-line composition root) combines 6 modular Zustand slices under `stores/slices/` (`sharedTypes`, `securitySlice`, `portfolioSlice`, `researchSlice`, `quantSlice`, `brokerAndUpdaterSlice`) holding UI preferences, `activeProfile`, `ledgerGeneration`, `dbHealth`, `privacyBlur`, view state, and domain slices calling `window.folioApi`, with atomic lock/profile-switch purge invariants.
- **Shell Chrome**: `TitleBar` (44px drag bar, scope/group/currency switchers, `Ctrl+K`), `Sidebar` (216px/60px rail, 3 quick triggers, 9 nav views), `StatusBar` (28px telemetry), `LockScreen`, `RecoveryScreen`, `AppErrorBoundary`, plus an isolated `<Suspense>` boundary for `AssetReviewDrawer` (modularized from 4,241 → 1,214 lines across 6 focused sub-panels in `components/dossier/`).
- **9 Primary Views**: `OverviewView` (eager; includes Return Attribution Waterfall, Data Health, Four-Bucket Liquidity, Global Index Pulse & Macro Risk Factors), plus 8 `React.lazy` views: `HoldingsView` (includes Risk Exposure 6-Flag Bar, Reconciliation Lock & OCR Watchlist Batch Import), `RebalanceView` (includes lazy-loaded `AnnualAttributionPanel` with Annual Attribution, FIFO Realized P&L, US 30-day Wash Sale flags, Rebalance Execution Progress & privacy-masked CSV/Markdown export), `ObligationsView`, `JournalView` (includes Personal Trading Behavior Analytics), `AlertsView` (includes Watchlist 3-segment Next-Action), `MarketIntelView` (hosts Local Agent Decision Workbench with Cross-Asset Macro Context & Multi-Lens Disagreement / Risk Override, Zero-LLM Quant Lab with Custom Declarative Strategy Walk-Forward Backtest, News & 13F Sandbox), `ShortTermTradingView` (CYQ / Limit-Up Ladder / LHB / Isolated Paper & Live Bridge Preview), `SettingsView` (includes Broker Sync with ephemeral loopback HTTPS & read-only US options table, Backup Sandbox Drill, Data Capability / System Doctor & GitHub Release Updater).

## 2. Data Ownership & Storage Layout

Packaged Windows builds persist under `%APPDATA%\Gildstep` (`app.setName('Gildstep')` runs before any `app.getPath('userData')` call). Non-packaged dev/preview runs isolate into `Gildstep-Dev` unless `GILDSTEP_USER_DATA_DIR` or `GILDSTEP_STEP0_PROBE=1` is set. The probe always uses an isolated temporary directory. Set `GILDSTEP_STEP0_OUT` to the JSON verdict path and `GILDSTEP_LOCALE` to `en` or `zh-CN` for a session-only language override. GPU overrides use `GILDSTEP_ENABLE_GPU` / `GILDSTEP_DISABLE_GPU`. Setting either suppresses both legacy GPU variables. The stdio bridge prefers `GILDSTEP_MCP_PORT` and `GILDSTEP_MCP_TOKEN`, falling back to the corresponding `FOLIO_*` value only when unset.

```text
<userData>/
  locale-config.json        # Device-only language preference
  data/
    gildstep.db            # Real ledger (SQLite WAL, foreign_keys=ON, Schema v10 / 46 tables)
    demo.db                 # Isolated synthetic demo ledger (never synced or mixed with real)
  cache/
    market-cache.db         # Independent rebuildable OHLCV / technicals / macro cache (excluded from .gsbackup & sync)
  trading/
    paper-execution.db      # Isolated paper simulation & live-preview audit log (profile-scoped; never mixed with personal ledger or .gsbackup)
  backups/
    auto/                   # Daily real VACUUM INTO hot snapshots (max 15 retained)
    demo/                   # Isolated demo backup partition
    pre-migration/          # Automatic pre-upgrade snapshot taken before schema migration
    corrupted/              # Quarantined corrupted DB artifacts (never silently overwritten)
  security/
    lock-config.json        # Independent scrypt PIN hash + exponential lockout state
    sync-config.json        # Sync mode, anonymous Desktop-XXXX alias, target binding metadata
    sync-secrets.enc.json   # Windows DPAPI (safeStorage) encrypted sync & WebDAV secrets
    broker-sync-config.json # Multi-broker read-only config & Windows DPAPI encrypted IBKR/Schwab tokens (zero plaintext secrets)
    custom-strategies.json  # User-imported Zod-validated declarative JSON/YAML custom strategies (zero eval)
    ocr-config.json         # OCR engine preference & BYOK endpoint binding
    ocr-byok.bin            # Windows DPAPI (safeStorage) encrypted BYOK API key
    mcp-config.json         # Opt-in MCP toggle & access mode (default privacy_ratio_only; opt-in full_control)
    mcp-action-audit.jsonl  # Append-only sanitized MCP tool call & approval audit log
    agent-config.json       # Local CLI preferences and approved executable path
    last-backup-drill-<profile>.json  # Per-ledger drill result with source basename and counts
  logs/                     # Local runtime diagnostics (zero monetary payloads)
```

### Schema v10 Table Groups (46 Tables in `desktop/src/main/db/schema.ts`)
- **v1 Core Ledger, Obligations & Alerts (24)**: `app_meta`, `portfolio_groups`, `accounts`, `assets`, `ledger_events`, `position_entries`, `cash_entries`, `cash_checkpoints`, `calibration_entries`, `trade_journals`, `quotes_cache`, `fx_rates`, `fx_history`, `portfolio_snapshots`, `rebalance_targets`, `credit_cards`, `credit_card_statements`, `recurring_obligations`, `obligation_instances`, `repayment_payments`, `payment_allocations`, `alert_rules`, `alert_events`, `reminder_dispatches`.
- **v3 Instruments & Imports (4)**: `instruments`, `price_observations`, `import_rules`, `checkin_batches`.
- **v4 Benchmarks (2)**: `benchmark_definitions`, `benchmark_points`.
- **v5 Income, Taxonomy, Watchlist & Look-Through (6)**: `income_announcements`, `taxonomy_dimensions`, `taxonomy_nodes`, `asset_taxonomy_assignments`, `watchlist_items`, `fund_disclosures`.
- **v6 Market Intel & 13F/KOL Sandbox (3)**: `intel_feeds`, `intel_items_cache`, `kol_portfolios`.
- **v7 / v8 Reconciliation & Local Agent Decision Workbench (4)**: `reconciliation_locks`, `agent_analysis_reports`, `decision_signals`, `decision_signal_outcomes` (v8 adds composite query indexes).
- **v9 Auditable Research Memory (1)**: `research_memory_entries`.
- **v10 Persistent Multi-Turn Research Sessions (2)**: `research_sessions`, `research_messages` (`ON DELETE CASCADE`, canonical `identity_key` matching, plus `'claude'` in `agent_analysis_reports` provider constraint).
- **Separate Isolated Databases (Never Merged Into Primary Ledger or `.gsbackup`)**:
  - `market-cache.db` (`db/marketCacheDb.ts`): Rebuildable historical OHLCV bars, calendar metadata, valuation fundamentals cache, and macro risk factor cache.
  - `trading/paper-execution*.db` (`db/paperTradingDb.ts`): Profile-isolated paper account, paper positions, conditional auto-order rules, execution orders, and append-only trigger-protected audit logs.
- Migrations (`db/migrations.ts`) snapshot to `backups/pre-migration/` first and execute `PRAGMA integrity_check` + `PRAGMA foreign_key_check` **before** final commit so failed upgrades roll back atomically.
- **Revision-Keyed Single-Read Cache (`db/repositories/portfolioReadCache.ts`)**: Keyed by `app_meta['ledger_generation']` + SQLite `total_changes()` (bypassed inside transactions, invalidated on writes) so back-to-back dashboard reads (`getOverview`, `listPositions`, `listCashBalances`, `getRiskExposure`, `getWaterfallAndHealth`, `getFourBuckets`) share one ledger load.

## 3. Ledger Write Boundaries & IPC Contract

1. **Single Guarded Gateway (`main/ipc/registerIpc.ts` + domain registrars)**: Every IPC handler (delegated across `registerSecurityBackupIpc`, `registerPortfolioCrudIpc`, `registerQuotesMarketIpc`, `registerObligationsJournalIpc`, and `registerResearchAndExecutionIpc`) runs via `SecurityGuard.runGuardedIpc`, checking trusted `senderFrame`, lock state, `dbHealth === 'healthy'` (unless explicitly recovery/security), Zod input schema (`shared/schemas/ipc.ts`), and `IpcClientContext` (`expectedProfile`, `expectedLedgerGeneration`).
2. **IPC Channel Namespaces**:
   - Core/Ledger: `app:*` (incl. `app:checkGithubUpdate`), `window:*`, `profile:*`, `portfolio:*`, `ledger:*`, `reconciliation:*`, `checkin:*`, `csv:*`
   - Obligations & Analytics: `obligations:*`, `quotes:*`, `analytics:*` (incl. Waterfall/Health, Four-Buckets, 6-Flag Risk Exposure, `analytics:getAnnualAttribution`), `income:*`, `taxonomy:*`, `watchlist:*` (incl. 3-segment Next-Actions), `lookthrough:*`, `alerts:*`, `report:*`
   - Ecosystem, Agent & Security: `intel:*`, `kol:*`, `agent:*` (local CLI runner, context packs, reports, decision signals & outcomes, locked-symbol multi-turn follow-up), `researchSessions:*`, `strategies:*` (10 declarative strategies + 9 candlestick patterns + Bayesian calibration & reassessment), `marketBreadth:*`, `brokerSync:*` (6 compliant multi-broker read-only sync & reconciliation channels), `share:*`, `ocr:*`, `mcp:*` (incl. `mcp:listPendingApprovals`, `mcp:resolveApproval`, `mcp:listActionAudit` + push `event:mcpApprovalRequested`), `emergency:*`, `sync:*`, `backup:*` (incl. isolated Sandbox Restore Drill), `security:*`
3. **Serialized Write Gate**: Any channel with `mutatesDb: true` acquires `WriteGate.runWrite` before touching SQLite; profile switches, restores, and demo resets call `beginDrain()` before closing or swapping DB handles.
4. **Immutable Event Sourcing**: Economic mutations append `ledger_events` plus linked `position_entries` / `cash_entries` inside one SQLite transaction. Corrections emit `REVERSAL` compensation events while preserving original events (and their external-ID uniqueness keys so re-importing reversed CSV rows flags duplicates cleanly instead of throwing `UNIQUE` constraint errors).
5. **Two-Tier Generation & Mutation Revision Counters**:
   - **Session / DB-lifecycle generation** (`SecurityGuard.getLedgerGeneration()`, passed via `IpcClientContext.expectedLedgerGeneration`): advances strictly on profile switches, restores, demo resets, and DB re-opens to invalidate cross-ledger IPC calls with `CONFLICT`.
   - **Economic mutation revision** (`ledgerMutationRevision` synchronized with `app_meta['ledger_generation']`): advances on every economic mutation (trades, reversals, calibrations, repayments, statements, monthly check-ins, CSV commits, tax adjustments) and binds into CSV preview tokens so stale previews fail with `INVALID_PREVIEW_TOKEN`.
6. **Strict Non-Auto-Write Boundaries**:
   - Future-dated actual economic trades (`eventDate > today`) are rejected in both UI and IPC so Holdings and Overview (`<= today`) stay consistent.
   - CSV/clipboard imports and OCR captures ALWAYS require user preview + explicit confirmation (zero auto-commit).
   - Market Intel KOL/13F portfolios (`simulateKolPortfolio`) are strictly read-only sandboxes with a mandatory non-dismissible disclaimer.

## 4. Accounting & Privacy Invariants

- **Exact Fixed-Scale Integer Math (`shared/engine/money.ts`)**: `QTY_SCALE = 1e8` (1 satoshi), `PRICE_SCALE = 1e6`, `FX_SCALE = 1e6`, `BPS_SCALE = 1e4`; all scaled arithmetic uses `BigInt`, half-to-even rounding (`mulDivHalfEven`), and `Number.MAX_SAFE_INTEGER` guards.
- **Personal Dual-View Scope Isolation**: Always use personal terminology (`个人总资产 / 个人净资产 / 个人真实可投现金`); separate **Personal Total Net Worth** (`net_worth`) from **Pure Financial Portfolio** (`investment`) and optional `portfolio_groups`, strictly excluding `real_estate` / `liability` / non-investment accounts from pure investment metrics.
- **Liability Conservation & Stress-Test Identity (`shared/engine/stressTest.ts`)**: `assetClass === 'liability'` holdings are never summed into positive total assets; a `0%` price & FX shock MUST yield `stressedNetWorthMinor === baselineNetWorthMinor` (`deltaMinor === 0`). Missing direct FX resolves via `accounting.ts` inverse/cross rates (never silent `1:1`).
- **Zero Lookahead Bias**: Historical valuation, snapshots, and `price_observations` correlation (`minOverlap = 5`) strictly filter `observedDate <= asOfDate`.
- **Market Unit & NAV Discipline**: Domestic gold (`GOLD_CN`, `CNY/gram`) and international gold (`GOLD_INTL`, `USD/oz`) never mix; OTC funds (`CN_OTC_FUND`) use official NAV with pending confirmation (`fundgz` is permanently banned).
- **3-Layer Credit Cards & Obligations (`shared/engine/obligations.ts`)**: Single source of truth for statement cycles, recurring obligations (`dca | fixed_maturity | other_mandatory`), `validateRepaymentConservation` (blocking overpayment), cumulative per-account shortfall simulation, and Personal Real Investable Cash (`obligationsRepo.ts` delegates directly here).
- **Returns, Attribution & Share Card Privacy**: Forward-Only BOD TWR (`returns.ts`), XIRR, Carino attribution (`analytics.ts`), and BigInt largest-remainder conservation (`taxonomy.ts`, Sankey). Share Cards (`shareCard.ts`) preserve return gaps (never bridging missing intervals), respect dirty snapshots, and run structured field-level whitelist auditing stripping all monetary values, prices, quantities, and account names.
- **Full-Surface Privacy Blur (`P`)**: `MaskedValue`, `MaskedNumberInput`, Recharts ticks/tooltips, raw CSV paste inputs, localized validation errors (`formatMoneyErrorLocalized`), and OS notifications (`PrivacyNotifier`) never leak raw amounts while masked.

## 5. Lock, Profile, Recovery & Cross-Device Sync Boundaries

- **Device Lock & Session Revocation**: `SecurityGuard` tracks monotonic `sessionEpoch` and `ledgerGeneration`, enforcing pre-flight and pre-return checks. Locking, OS sleep/lock (`powerMonitor`), profile switch, restore, or MCP access-level changes immediately call `mcpService.revokeAllInFlight` / `invalidateTokensOnContextChange` (rotating HTTP Bearer tokens).
- **Profile Isolation**: `ProfileManager` strictly separates `real` (`gildstep.db`) and `demo` (`demo.db`). `diagnoseDatabaseOnIsolatedCopy` verifies `app_meta.profile === expectedProfile` prior to opening; demo databases are never synced.
- **Read-Only Quarantine & Atomic Restore**: `openProfileDatabaseWithGuard` inspects an isolated temp copy first. Unhealthy databases enter `corrupted_readonly`, `file_locked`, `schema_too_new`, or `engine_unavailable` (zero silent overwrite). Restores decrypt/verify `.gsbackup` (`scrypt N=16384,r=8,p=1` + `AES-256-GCM` with header AAD) in staging, write a `.restore-ops` journal, and perform idempotent swap/rollback. `RecoveryScreen` preserves passphrases verbatim (no `.trim()`).
- **Cross-Device Sync Mirror v1 (`docs/cross-device-sync-protocol.md`)**:
  - **Single-writer primary (PC) + multi-device / future Android read-only restore**.
  - Remote storage holds ciphertext `.gsbackup` files plus zero-amount `gildstep-sync-manifest.json` using anonymous `Desktop-XXXX` aliases (legacy pre-v0.6.1 hostnames auto-anonymized on config v2 load).
  - Sync accepts the exact manifest identifiers `scrypt` and `aes-256-gcm` and compares the downloaded length and authenticated schema and profile before restore. See the [upgrade procedure](docs/cross-device-sync-protocol.md) for v0.9.0 manifests. Restore actions bind to displayed `(expectedRevision, expectedSha256)` (`SYNC_SNAPSHOT_CHANGED` on drift).
  - Saved WebDAV passwords and BYOK API keys bind to target service identity `(protocol, host, port, username/path)`; target changes refuse transmitting old secrets, and `safeStorage` decryption failures surface explicit errors instead of blank fallback.
  - Folder mode retains `conflict-r*` copies on explicit force-overwrite and prunes old snapshots; WebDAV v1 performs single-writer push/pull with optimistic revision & SHA-256 verification without claiming remote conflict-copy retention or pruning.
  - Future Android companion stores secrets via Android Keystore + Tink / Encrypted DataStore (explicitly excluded from Android Auto Backup) and reuses the exact `.gsbackup` binary frame.

- **Recovery tests** use the same 256 MiB ceiling as restore, including SQLite companion files. Emergency HTML uses PBKDF2-SHA256 (default 600,000 iterations) and AES-256-GCM. Verification checks the supported offline HTML template and authenticates its encrypted content.

### Structured Error & Health State Contracts

| Layer | Canonical States / Error Codes | Behavioral Guarantee |
| :--- | :--- | :--- |
| DB Health (`DbHealthState`) | `healthy`, `corrupted_readonly`, `file_locked`, `schema_too_new`, `engine_unavailable` | Non-healthy states block all DB writes and route UI to `RecoveryScreen` without mutating user files. |
| Security & Fences (`IpcErrorCode`) | `LOCKED`, `CONFLICT`, `VALIDATION_ERROR`, `FORBIDDEN_ORIGIN`, `DB_READONLY_CORRUPTED`, `DB_FILE_LOCKED`, `DB_SCHEMA_TOO_NEW` | Checked both before execution and before returning sensitive payloads. |
| Accounting & Sync | `OVERSELL_ERROR`, `OVERPAYMENT_ERROR`, `MISSING_FX_RATE`, `SYNC_SNAPSHOT_CHANGED` | Reject invalid financial mutations or drifted remote snapshots atomically; localized messages never echo raw monetary digits under Privacy Blur. |

## 6. Startup, Packaging & AI Reading Rules

- **Startup Ordering (`main/index.ts`)**: `registerIpcHandlers()` and persisted theme/privacy settings load strictly BEFORE creating/loading the BrowserWindow; `VACUUM INTO` hot auto-backup, snapshot freshness check (`MAX(valuation_as_of)`), and `BackgroundScheduler` execute post-load inside independent `try/catch` boundaries. Windows 2D defaults to Skia/WARP software compositing (`desktopShell.ts`).
- **Packaged Electron Smoke Gate (`npm --prefix desktop run smoke:packaged`)**: Canonical Release gate executed by `release.yml` (60s timeout) via `desktop/scripts/smoke-packaged-electron.mjs` against `win-unpacked/Gildstep.exe` (with Electron Fuses active and `GILDSTEP_STEP0_PROBE=1`). Verifies required packaged files (`Gildstep.exe`, `resources/app.asar`, unpacked `mcp-stdio-bridge.js`, ASAR `quant-backtest-worker.js`), `node:sqlite`, WAL, `VACUUM INTO`, `persist:market-quotes` session, integrity checks, and real Schema v10 startup query (`realSchemaStartupQueryOk`).
- **Automated 5-Journey Electron Business E2E Suite (`npm --prefix desktop run test:e2e:packaged`)**: Executed by both `ci.yml` and `release.yml` via `playwright-core` (`desktop/scripts/e2e-packaged-electron.mjs`) against the built production Electron bundle (`out/main/index.js` + `out/preload/index.js` + `out/renderer/index.html`) in an isolated temp `userData` directory (zero browser downloads, zero host `%APPDATA%` writes), verifying Cold Boot, Privacy Mask (`P`) & Profile Switch, Lazy Views + Annual Attribution (including Markdown clipboard & CSV export) + Market Intel Cross-Asset Context Card, Settings subsystems, and PIN Lock/Unlock while leaving all 5 `@electron/fuses` intact on `win-unpacked/Gildstep.exe`.
- **Slim Distribution & Electron Hardening**:
  - Renderer dependencies (`react`, `react-dom`, `recharts`, `lucide-react`, `zustand`) live in `devDependencies` (bundled & minified into `out/renderer` with `React.lazy` view/modal code splitting), with `zod`, `i18next` and `react-i18next` in production `dependencies`. The main bundle uses `externalizeDeps: true`.
  - `electron-builder.yml` unpacks `out/main/mcp-stdio-bridge.js` via `asarUnpack` so external MCP hosts can invoke the stdio bridge cleanly from packaged builds.
  - `scripts/prune-locales.cjs` (`afterPack`) trims Chromium `locales/` to `zh-CN.pak`, `zh-TW.pak`, and `en-US.pak` while leaving all DLLs, ANGLE/WARP/SwiftShader, `icudtl.dat`, and `resources.pak` intact, and flips `@electron/fuses` (`RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `OnlyLoadAppFromAsar=true`).
  - `THIRD-PARTY-LICENSES.txt` (IBM Plex OFL-1.1 + runtime notices) ships inside the packaged bundle.
- **CI & Supply-Chain Guardrails**:
  - `.github/workflows/ci.yml` (`contents: read`) runs a tracked sensitive-file guard scan, `npm ci`, `typecheck`, `test`, `npm run build`, and `test:e2e:packaged` (5-journey Playwright Electron E2E) on `main` pushes and pull requests.
  - `.github/workflows/release.yml` pins all Node 24 Actions by 40-char commit SHA (`persist-credentials: false`), caches Electron/electron-builder binaries, runs `smoke:packaged` + `test:e2e:packaged`, uploads exact versioned EXE artifacts (`compression-level: 0`), and re-verifies `SHA256SUMS.txt` in the `release` job before publishing.
- **Explicit Product Non-Goals**: Never add mortgages (`房贷`), on-chain crypto wallet scraping, statutory FIFO/LIFO tax-lot filing engines, broker/bank credential scraping, `fundgz`, or daily micro-expense tracking.

### AI Reading Rules (Follow on Every Task)
1. **Start here**: Read `ARCHITECTURE.md` and `docs/module-map.md` first — never scan `desktop/src/` wholesale.
2. **Slice giant files**: `portfolioRepo.ts`, `backup.ts`, `ledger.ts`, `accounting.ts`, and `registerIpc.ts` are multi-thousand-line modules; grep by symbol and read only the needed line window.
3. **Edit outward from pure core**: `shared/types` + `shared/engine` → `main/db` or `main/services` → `main/ipc/registerIpc.ts` + `preload` → `renderer`.
4. **Test narrowly, then broadly**: Run the exact targeted Vitest file from `docs/module-map.md` first, then run `npm --prefix desktop run typecheck` and `npm --prefix desktop test`.
5. **Preserve hard invariants**: Personal-only scope terminology (`个人总资产 / 个人净资产 / 个人真实可投现金`), zero real data or machine paths in git, `appId: io.github.suirinx.gildstep` and `productName: Gildstep` immutable.
