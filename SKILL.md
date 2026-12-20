---
name: gildstep-analyst
description: Use Gildstep's guarded local MCP v2 server (63 tools: 38 read-only + 21 opt-in full-control with snapshot Undo Journal + 2 destructive + 2 Plan A human-confirmed broker tools, 4 gildstep:// resources, Loopback SSE live telemetry) or a copied prompt to audit ledger contradictions, coach beginners, manage ledgers/watchlists/rebalance when authorized, compare strategy lenses, and prepare importable Decision Dashboard JSON.
---

# 星阶 · Gildstep Analyst Skill

Use this skill to review a portfolio, audit historical ledger contradictions, coach beginners in plain language, inspect live runtime health, or work from an `AnalysisContextPack` copied from **星阶 · Gildstep**. Gildstep needs no model API key for this workflow. The selected agent may use a remote model.

> **Scope & Disclaimer**: Gildstep is a local-first personal recordkeeping, analytics, and decision-support workbench (`个人总资产 / 个人净资产 / 个人真实可投现金`). Outputs are analytical research aids, **not** investment advice or autonomous trade execution instructions.

---

## 1. Connecting to Gildstep (Zero API Key)

There are two supported data paths. Always respect the user's chosen privacy mode.

### Path A: Guarded Local MCP v2 Server (Live Session, 63 Tools + 4 Resources + Loopback SSE)
In **Settings & Backup**, enable Local MCP and the local HTTP endpoint, choose an access mode (`privacy_ratio_only` default, `full_amounts`, or explicit opt-in `full_control`), configure domain permissions, save the settings, and verify the listener is running. Rotate the bearer token and configure it privately in the client. Both HTTP and stdio require this loopback listener on `127.0.0.1`. It is off by default. Never ask the user to paste their token into chat.

1. **Loopback HTTP JSON-RPC**:
   - Endpoint: `http://127.0.0.1:19450/mcp` (default port `19450`, configurable)
   - Capabilities: `tools`, `resources` (`resources/list`, `resources/read`, `subscribe: true`)
   - Auth header: `Authorization: Bearer <rotated-token>`
   - Rate limit: `60 req/min`
   - Screen lock, OS suspend, emergency kill switch, profile switch, and access-mode changes immediately rotate/invalidate the token, abort in-flight requests, cancel pending modals, and close active SSE streams. After revocation, rotate again and update the client.

2. **Loopback SSE Live Event Stream**:
   - Endpoint: `GET http://127.0.0.1:19450/mcp/events`
   - Requires the exact same `Authorization: Bearer <rotated-token>` header and loopback `Host` / `Origin` checks.
   - Pushes privacy-sanitized JSON events:
     - `runtime_health` — runtime errors, quote degradation/fallback, sync errors, broker pending checks, and self-healing actions
     - `ledger_mutated` — immediate notification whenever any MCP or Copilot mutation or rollback updates the SQLite ledger
     - `ui_state_changed` — sanitized active view, modal, selected symbol, and scope changes
     - `takeover_state` — active agent task status, autonomy mode, pause/resume state, and latest Undo Journal handle
   - Immediately torn down on lock, OS suspend, profile switch, kill switch, or server stop.

3. **Bundled Stdio Bridge (`mcp-stdio-bridge.js`)**:
   **Copy Command** provides a command template with the bridge path, port and a `<rotated-token>` placeholder. **Copy Token** copies the newly issued secret separately. Prefer `GILDSTEP_MCP_PORT` and `GILDSTEP_MCP_TOKEN` (each falls back to `FOLIO_MCP_PORT` / `FOLIO_MCP_TOKEN` when unset). Request timeout defaults to **95,000 ms** (configurable via `GILDSTEP_MCP_TIMEOUT_MS`) so 60-second Desktop approval modals never time out over stdio.
   ```powershell
   # Windows PowerShell
   $env:GILDSTEP_MCP_PORT="19450"
   $env:GILDSTEP_MCP_TOKEN="<rotated-token>"
   # Optional: $env:GILDSTEP_MCP_TIMEOUT_MS="95000"
   node "<gildstep-install-dir>/resources/app.asar.unpacked/out/main/mcp-stdio-bridge.js"
   ```
   ```bash
   # POSIX shell
   GILDSTEP_MCP_PORT=19450 GILDSTEP_MCP_TOKEN="<rotated-token>" node "<gildstep-install-dir>/resources/app.asar.unpacked/out/main/mcp-stdio-bridge.js"
   ```

### Path B: Copy a prompt from the Decision Workbench
Choose the analysis target and privacy mode first. **Copy prompt** copies the combined instructions and embedded `AnalysisContextPack` JSON, which may also include an output schema. Read the context within that prompt. With **One symbol**, use only the matching ticker details and aggregate portfolio indicators. Never request unrelated positions, file paths or a raw database.

---

## 2. 4-Tier Autonomy, Undo Rollback Journal & Ironclad Redlines

Never request SQL queries, filesystem paths, `.db` files, PINs, backup passphrases, master keys, or WebDAV/OCR/broker credentials.

### 4-Tier Autonomy Model
- **Tier 0 — Read, Audit & Coaching (38 Read-Only Tools + 4 MCP Resources)**: Available whenever MCP is enabled (`privacy_ratio_only`, `full_amounts`, or `full_control`). Strictly redacts monetary amounts, raw quantities, and account names in `privacy_ratio_only`.
- **Tier 1 — UI Control & Self-Healing (`navigate_desktop_ui`, `switch_quote_source`, plus read-only `run_system_doctor`)**: Guides the Desktop UI through allowlisted navigation/focus/highlight actions and recovers degraded quote providers.
- **Tier 2 — Full-Delegation Ledger Repair & Operations (21 Write Tools in `full_control` with Instant Undo)**:
  - Requires explicit `full_control` opt-in plus the matching domain permission (`ledgerWrite`, `marketSync`, `wealthPlanning`).
  - Before any ledger mutation, Gildstep automatically captures a verified SQLite snapshot (`VACUUM INTO`) in the bounded **15-entry Agent Session Undo Journal** and emits `event:ledgerMutated` so the Desktop UI refreshes immediately.
  - Prefer `batch_repair_ledger` with `dryRun: true` first to preview multi-step fixes; revert any recent agent mutation cleanly via `undo_last_agent_action` (which verifies database integrity, drains active writes, atomically restores the pre-mutation snapshot, and broadcasts live refresh).
- **Tier 3 — Human-Modal Gated Critical Actions (4 Tools — NEVER Bypassable)**:
  - `destructive_delete_entity` and `destructive_restore_or_reset` ALWAYS pause until the human clicks **Approve** in the Desktop approval modal (60s timeout) with a mandatory pre-write backup.
  - `request_broker_live_order` and `request_broker_cancel_order` ALWAYS require Plan A one-time nonce verification + Beta live-trading opt-in + human confirmation in the Desktop broker modal; MCP can never bypass human confirmation or dispatch orders directly.

### 3 Ironclad Bottom Lines (Always Enforced)
1. **Zero Credential / PIN / Passphrase / Path Access**: Never returns, accepts, or mutates PINs, backup passphrases, master keys, DPAPI/WebDAV/OCR/broker secrets, raw SQL, or local filesystem paths.
2. **Instant Vault-Lock Revocation**: Locking the app, OS sleep/suspend, profile switch, mode change, or toggling the emergency kill switch immediately aborts every in-flight call, closes all Loopback SSE streams, rotates/invalidates tokens, and cancels all pending approvals.
3. **Zero Unconfirmed Live Execution**: `manage_paper_execution` runs strictly in the paper sandbox (`executionMode: "live_bridge"` is rejected with `LIVE_DISPATCH_FORBIDDEN`); live broker intents always route through Plan A human confirmation.

---

## 3. MCP v2 Resources (`resources/list` & `resources/read`)

| URI | Name | Description |
| --- | --- | --- |
| `gildstep://runtime/health-feed` | Runtime Health Feed | Privacy-sanitized ring buffer (cap 200) of runtime errors, quote degradations, sync issues, broker pending checks, and self-heal actions |
| `gildstep://runtime/ui-state` | Desktop UI Runtime State | Sanitized renderer view/modal/symbol/scope snapshot plus live agent takeover status and autonomy mode |
| `gildstep://audit/ledger-contradictions` | 11-Rule Ledger Contradiction Audit | Deterministic 11-rule historical contradiction report with beginner explanations and repair suggestions (strictly redacted in `privacy_ratio_only`) |
| `gildstep://agent/undo-journal` | Agent Session Rollback Journal | Bounded 15-entry snapshot rollback journal of recent agent ledger mutations (zero filesystem paths, privacy-safe summaries) |

---

## 4. Guarded Local MCP v2 Tools (All 63: 38 Read + 21 Write + 2 Destructive + 2 Broker Plan A)

### A. Read-Only Tools (1–38, Available in All Enabled Modes)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 1 | `get_portfolio_ratios` | Returns, drawdown, combined equity/fund weight, combined fixed-income/cash weight, and asset class count | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 2 | `get_allocation_breakdown` | `byAssetClass` and `byCurrency` weights (use `get_risk_exposure` for market breakdown) | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 3 | `get_risk_and_performance` | Drawdown, volatility, Sharpe/Sortino/Calmar ratios, and monthly win/loss counts | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 4 | `get_cashflow_status` | Shortfall, overdue, and active recurring obligation counts (full mode adds FX coverage and reserve/investable amounts) | `{}` |
| 5 | `get_anonymized_journals` | Journal/review counts plus strategy & emotion tag frequencies (no free-text notes returned) | `{}` |
| 6 | `get_watchlist_status` | Severity counts and watchlist items with change, status, next action, target distance, drawdown, and active signal | `{}` |
| 7 | `get_risk_exposure` | 6-Flag portfolio risk dashboard plus non-zero market & currency exposure | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 8 | `get_analysis_context_pack` | Returns `mode`, `promptHash`, and `pack` (technical indicators, anti-lookahead research memory, global regime) | `scope?`, `groupScopeKey?`, `strategyLens?`, `focusSymbols?` |
| 9 | `list_research_reports` | Report summaries and stored signal counts/details | `limit?: number` |
| 10 | `get_instrument_dossier` | Single-instrument dossier aggregating position/watchlist summary, latest-vs-previous diff, 5-lens consensus, and headlines | `symbol: string`, `market?: string` |
| 11 | `get_ohlcv_indicators` | Cached daily OHLCV bars and deterministic indicators (MA, RSI14, MACD, Bollinger, ATR14, `buyZoneSignal`; raw prices omitted in `privacy_ratio_only`) | `symbol: string`, `market: string`, `adjMode?` |
| 12 | `get_signal_evaluation_stats` | Auditable 3d/7d/30d/60d signal hit rates, excess return, MFE/MAE, and `sampleSufficient` | `strategyLens?: string` |
| 13 | `get_research_memory` | Historical auditable research memory entries with 30d outcome verdicts | `symbol?`, `market?`, `strategyLens?`, `limit?` |
| 14 | `get_market_regime_snapshot` | Multi-market macro regime & index breadth across CN, HK, US, JP, KR, and Gold | `{}` |
| 15 | `get_data_diagnostics` | Privacy-safe Data Capability overview (quote/FX freshness, market coverage, MCP tool count) with zero paths or balances | `{}` |
| 16 | `simulate_pretrade_impact` | Read-only pre-trade simulation checking obligation reserve redline, weight drift, ETF overlap, stress delta, and anti-chase tranches | `symbol`, `market`, `action: "buy" \| "sell"`, `plannedAmountMinor?`, `tranches?` |
| 17 | `get_quant_signals_snapshot` | Zero-LLM multi-factor screening scores/ranks and ETF dual-momentum rotation weights | `strategyId?`, `topN?` |
| 18 | `get_trading_behavior_summary` | Real-trade post-buy/sell 5d/20d/60d performance, Emotion × Strategy matrix, chase-buy & sold-early discipline ratios | `scope?`, `groupScopeKey?` |
| 19 | `get_chip_distribution` | Deterministic CYQ chip distribution metrics (`winnerRatioPct`, `concentration90Pct/70Pct`, `chipState`) | `symbol`, `market`, `adjMode?` |
| 20 | `get_short_term_sentiment` | Public short-term market emotion cycle, limit-up/broken/limit-down counts, seal rate, and consecutive board ladder | `{}` |
| 21 | `get_fundamentals_snapshot` | Public valuation fundamentals (`peTtm`, `pbRatio`, `dividendYieldPct`, `roePct`, `valuationBand`) with offline fallback | `symbol`, `market`, `forceRefresh?` |
| 22 | `get_symbol_catalysts` | Zero-API-key public symbol announcements, filings, and catalyst news | `symbol`, `market`, `limit?`, `forceRefresh?` |
| 23 | `get_annual_attribution` | Annual return attribution (Price / FX / Income / Fees / TWR vs XIRR), FIFO realized P&L, wash-sale flags, rebalance alignment | `scope?`, `groupScopeKey?`, `period?` |
| 24 | `get_cross_asset_context` | Cross-asset 6-factor macro regime (`us10y`, `dxy`, `vix`, `gold`, `oil`, `equity_breadth`) + optional 7x24 public newsflash | `market?`, `sector?`, `includeNewsflash?` |
| 25 | `parse_nl_bookkeeping_drafts` | Deterministic natural-language bookkeeping & alert draft parser (zero writes) | `rawText: string`, `referenceDate?` |
| 26 | `get_portfolio_xray` | Portfolio X-Ray: ETF look-through overlap, currency/market concentration, dividend calendar, and cash-flow health | `scope?`, `groupScopeKey?` |
| 27 | `get_broker_live_status` | Read-only status of configured read-only/Beta broker connections (zero secrets) | `{}` |
| 28 | `get_broker_live_positions_and_analytics` | Read-only broker live positions & exposure analytics (redacted in `privacy_ratio_only`) | `providers?`, `includeLocalLedgerDiff?`, `forceRefresh?` |
| 29 | `get_broker_live_orders` | Read-only working/open orders across connected brokers | `provider?` |
| 30 | `get_broker_live_quotes_or_options` | Read-only broker quotes or option chain snapshot | `provider`, `mode: "quotes" \| "option_chain"`, `symbol?`, `symbols?` |
| 31 | `preview_broker_order_whatif` | Read-only broker what-if margin/commission preview (zero order placement) | `provider`, `accountId`, `action`, `symbol`, `quantity`, `orderType`, `limitPrice?` |
| 32 | `trigger_broker_sync_preview` | Read-only broker reconciliation preview comparing remote holdings vs local ledger (zero writes) | `providers?`, `forceRefresh?` |
| 33 | `list_ledger_events` | Paginated query of historical ledger events with optional date/type/account/asset/search filters (strictly redacted in `privacy_ratio_only`) | `fromDate?`, `toDate?`, `eventTypes?`, `accountId?`, `assetId?`, `search?`, `includeReversed?`, `limit?`, `offset?` |
| 34 | `audit_ledger_contradictions` | Runs the **11-Rule Historical Order Contradiction Engine** and returns bilingual beginner explanations, severity, evidence, and dry-run-capable repair suggestions | `asOfDate?`, `rulesFilter?` |
| 35 | `get_beginner_portfolio_brief` | Plain-language beginner coaching pack: health score, top risks (concentration, ETF overlap, cash buffer, missing prices/FX, contradictions), top movers/freshness warnings, 7-day Top-50 held earnings, and prioritized next actions | `scope?`, `groupScopeKey?`, `asOfDate?` |
| 36 | `get_runtime_health_feed` | Queries the privacy-sanitized runtime telemetry ring buffer (filtered by severity/kind) | `limit?`, `severity?`, `kind?`, `since?` |
| 37 | `get_ui_runtime_state` | Reads sanitized Desktop renderer UI snapshot (`activeView`, `activeModal`, `selectedSymbol`, `viewScope`, `displayCurrency`) and live takeover state | `{}` |
| 38 | `run_system_doctor` | Read-only comprehensive self-diagnostics across DB integrity, quote/FX freshness, proxy sanity, and local CLI capability (zero local paths or secrets) | `includeProxyProbe?` |

### B. Standard Write, UI Control & Snapshot-Backed Repair Tools (39–59, Require `full_control`)

All ledger-mutating tools below automatically capture a pre-write SQLite snapshot in the **Agent Undo Journal** and push `event:ledgerMutated` to refresh the Desktop UI immediately.

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 39 | `record_trade_event` | Record `BUY` / `SELL` / `DIVIDEND` / `INTEREST` ledger event | `eventType`, `eventDate`, `accountId`, `assetId`, `quantityScaled`, `unitPriceScaled`, `grossAmountMinor`, `currency` |
| 40 | `manage_watchlist` | Add, update, or remove watchlist items | `action: "add" \| "update" \| "remove"`, `symbol`, `market`, `id?`, `targetBuyPriceScaled?` |
| 41 | `manage_asset_or_account` | Non-destructive create or update of an account or asset | `entityKind: "account" \| "asset"`, `name`, `market?`, `symbol?`, `accountId?` |
| 42 | `trigger_market_sync` | Sync daily OHLCV bars, refresh holdings/watchlist quotes, or refresh A-share sentiment | `target: "ohlcv" \| "quotes" \| "watchlist_quotes" \| "short_term_sentiment"`, `symbol?`, `market?` |
| 43 | `manage_paper_execution` | Manage isolated paper-trading rules/orders (`live_bridge` unconditionally rejected) | `action`, `executionMode?: "paper"` |
| 44 | `update_signal_or_reassess` | Transition decision signal lifecycle status or run 3d/7d/30d/60d outcome evaluation | `action: "update_status" \| "evaluate_outcomes"`, `signalId?`, `status?`, `asOfDate?` |
| 45 | `save_research_session_note` | Append a structured Q&A turn or research note to persistent research sessions | `symbol`, `market`, `sessionId?`, `question?`, `answerText?`, `note?` |
| 46 | `create_verified_backup` | Create a verified `VACUUM INTO` SQLite hot backup snapshot on demand | `label?`, `category?: "manual" \| "auto" \| "pre_restore"` |
| 47 | `update_app_preferences` | Update allowlisted non-secret display/behavior preferences | `displayCurrency?`, `theme?`, `colorConvention?`, `obligationReserveWindowDays?` |
| 48 | `manage_wealth_goals_or_sip` | Create, update, or delete wealth goals and recurring SIP plans | `entityKind: "goal" \| "sip"`, `action: "upsert" \| "delete"`, `id?`, `name?`, `targetAmountMinor?` |
| 49 | `navigate_desktop_ui` | Execute allowlisted Desktop UI commands (`navigate`, `open_modal`, `focus_symbol`, `highlight_events`, `refresh_data`) | `action`, `view?`, `modal?`, `symbol?`, `market?`, `eventIds?`, `reasonZh?`, `reasonEn?` |
| 50 | `switch_quote_source` | Switch market data source preference (`auto` / `tencent` / `yahoo` / `eastmoney`) for quote self-healing | `preference`, `refreshQuotesNow?` |
| 51 | `edit_ledger_event` | Snapshot-backed reversal + replacement edit of a historical ledger event | `eventId`, `eventDate?`, `quantityScaled?`, `unitPriceScaled?`, `amountMinor?`, `feeMinor?`, `taxMinor?`, `note?` |
| 52 | `reverse_ledger_event` | Snapshot-backed immutable reversal of a historical ledger event | `eventId`, `reason?` |
| 53 | `batch_repair_ledger` | Multi-operation safe ledger repair batch supporting `dryRun: true` preview before snapshot-backed commit | `dryRun?: boolean`, `operations: SafeRepairOperationInput[]` |
| 54 | `link_transfer_pairs` | Pair matching cross-account outflow/inflow events into linked internal transfers | `pairs: Array<{ outflowEventId, inflowEventId }>` |
| 55 | `apply_stock_split` | Apply a historical stock split adjustment ratio to an asset | `assetId`, `eventDate`, `ratioNumerator`, `ratioDenominator`, `note?` |
| 56 | `confirm_pending_fund` | Confirm or cancel a pending OTC/QDII fund subscription with official NAV/units | `pendingEventId`, `confirmDate`, `officialNavScaled`, `confirmedUnitsScaled`, `status: "confirmed" \| "cancelled"`, `feeMinor?`, `note?` |
| 57 | `set_manual_price_or_fx` | Set manual price override for an asset or manual FX rate for a currency pair | `kind: "price" \| "fx"`, `assetId?`, `priceScaled?`, `pair?`, `rateMicros?` |
| 58 | `manage_rebalance_targets` | Save or update portfolio rebalance target allocation templates | `groupScopeKey`, `targetLevel`, `targetWeightsBps`, `driftThresholdBps`, `minTradeMinor`, `templateName?` |
| 59 | `undo_last_agent_action` | Atomically roll back the latest (or specified `entryId`) agent mutation from the verified SQLite Undo Journal and refresh UI | `entryId?: string` |

### C. High-Risk Destructive Tools (60–61, Require `full_control` + Explicit Desktop Modal Approval)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 60 | `destructive_delete_entity` | Archive account/asset, delete research report/session, or reset paper account — blocks until human approves in Desktop modal (60s timeout) | `entityKind`, `id?`, `reason` |
| 61 | `destructive_restore_or_reset` | Critical action: reset demo profile or restore verified SQLite backup — blocks until human approves in Desktop modal with mandatory pre-write backup | `action: "reset_demo_profile" \| "restore_verified_backup"`, `backupPath?`, `reason` |

### D. Plan A Human-Confirmed Broker Live Trade Tools (62–63, Require Beta Opt-In + Human Modal Confirmation)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 62 | `request_broker_live_order` | Submit a Plan A live broker order intent to the Desktop human-confirmation modal (one-time nonce; NEVER auto-executes) | `provider`, `accountId`, `action`, `symbol`, `quantity`, `orderType`, `limitPrice?`, `tif?` |
| 63 | `request_broker_cancel_order` | Submit a Plan A cancel-order intent to the Desktop human-confirmation modal (one-time nonce; NEVER auto-executes) | `provider`, `accountId`, `orderId`, `symbol` |

---

## 5. 11-Rule Historical Order Contradiction Engine

`audit_ledger_contradictions` (and `gildstep://audit/ledger-contradictions`) checks 11 deterministic rules:
1. `amount_formula_mismatch` — `|qty × unitPrice ± fee/tax - grossAmount|` mismatch (catches 100x scale / wrong unit errors)
2. `price_vs_ohlcv_outlier` — trade `unitPrice` far outside historical OHLCV `[low, high]` or adjacent trade cluster
3. `split_unadjusted_ledger_jump` — unadjusted pre/post-split price & share discontinuity
4. `broad_and_near_duplicates` — exact and ±1 day near-duplicate ledger entries across trade/cash/income events
5. `chronological_oversell_or_same_day_order` — intermediate oversell or same-day SELL sequenced before BUY
6. `intermediate_negative_cash` — intermediate-date negative cash spikes or missing trade cash leg
7. `orphan_or_dangling_records` — zero-leg events, dangling/double `REVERSAL`, stuck `FUND_SUBSCRIBE_PENDING` (> 7 trading days), or duplicate active assets for the same `(account, canonical instrument)`
8. `missing_or_stale_tx_fx` — foreign-currency events with default `1.0` FX and zero `baseAmountMinor`, or extreme FX deviation
9. `abnormal_fee_or_tax_ratio` — fee + tax > 10% of gross trade amount, or zero unit price on non-gift BUY/SELL
10. `snapshot_vs_replay_drift` — non-dirty `portfolio_snapshots` net worth materially diverging from historical replay
11. `reconciliation_lock_breach` — events created/updated after a reconciliation seal targeting `eventDate <= lockedThroughDate`

### Privacy & Data-Integrity Rules
- **Respect `privacy_ratio_only`**: When monetary amounts are stripped, analyze strictly using weights, ratios, percentages, and risk flags — set `entryPriceScaled`, `targetPriceScaled`, and `stopLossPriceScaled` to `null`, and never guess or fabricate currency amounts.
- **Respect `unavailable` flags**: In `get_risk_exposure`, `price_fx_quality` or any risk flag may be `unavailable` when quotes/FX are stale or missing. **Never** report `normal` or fabricate prices when coverage is incomplete; call out the data gap explicitly in `riskWarnings`.
- **Personal terminology only**: Use `个人总资产 / 个人净资产 / 个人真实可投现金` (Personal Net Worth / Personal Real Investable Cash).

---

## 6. Built-in Strategy Lenses

Anchor your analysis to the requested `strategyLens` (default `rebalance_value` if unspecified):

1. `rebalance_value` — Target-weight drift discipline, valuation margin of safety, and tax/fee-aware rebalancing.
2. `quality_growth` — Durable earnings quality, moat consistency, and position-sizing discipline.
3. `trend_anti_chase` — Trend confirmation paired with strict anti-chase guardrails against FOMO entries.
4. `crisis_hedge` — Tail-risk protection, liquidity buffer adequacy, currency/gold hedging, and drawdown control.
5. `dividend_cashflow` — Sustainable yield-on-cost (YoC), payout coverage, and predictable cashflow alignment with personal obligations.

---

## 7. Structured Decision Dashboard Output Contract

When producing an importable research report for Gildstep's Decision Workbench (`importManualResult` / `parseAndValidateResearchArtifact`), output a **single valid JSON object** (no trailing comments, no extra keys outside `RESEARCH_ARTIFACT_JSON_SCHEMA`).

### 8-State Signal Vocabulary & 5-Tier Canonical Normalization
- **8-State Expressive Actions (`rawAction` enum)**:
  - `strong_buy` → canonical `strong_buy`
  - `buy`, `accumulate` → canonical `buy`
  - `hold`, `watch` → canonical `watch`
  - `trim`, `reduce` → canonical `reduce`
  - `sell` → canonical `sell`
- **Risk Guardrail Alignment**:
  - `rawScore` is an integer in `0–100` and must align logically with `rawAction`. On import, Gildstep's deterministic guardrail engine computes `adjustedScore`, `finalAction`, `guardrailApplied`, and `guardrailReason` whenever score vs. action diverge.
- **Fixed-Scale Price Levels (`PRICE_SCALE = 1_000_000`)**:
  - `entryPriceScaled`, `targetPriceScaled`, and `stopLossPriceScaled` are positive integers multiplied by `1,000,000` (e.g. `102.50` → `102500000`), or `null` when unavailable or when `privacy_ratio_only` is active.
- **Lifecycle & Outcome Evaluation**:
  - New signals start `active`. An opposite active signal can be invalidated only for the same strategy lens and instrument. When both asset IDs exist, they must match. Otherwise both markets must be present and equal and the normalized symbols must match. A ticker alone is insufficient. Evaluation horizons are `3d`, `7d` and `30d`.

### Importable JSON Template (Validates Against `RESEARCH_ARTIFACT_JSON_SCHEMA`)

```json
{
  "schemaVersion": 1,
  "title": "Personal Portfolio Rebalance & Risk Check",
  "summary": "Core equity weights remain aligned with long-term targets, while single-asset concentration and stale FX coverage warrant disciplined pacing before deploying incremental personal investable cash.",
  "marketRegime": "Range-bound consolidation with elevated cross-currency volatility",
  "portfolioDiagnosis": [
    "Core broad-market holdings maintain balanced exposure relative to target weights.",
    "Single-asset concentration flag is in warning state; avoid adding to overweight leaders."
  ],
  "actionPlan": [
    "Prioritize incremental Personal Real Investable Cash toward underweight broad-market ETFs.",
    "Refresh stale quotes/FX before executing cross-currency rebalancing."
  ],
  "riskWarnings": [
    "Single-asset concentration exceeds warning threshold; cap new entries until drift normalizes.",
    "Maintain full cash reserve coverage for upcoming mandatory obligations."
  ],
  "signals": [
    {
      "symbol": "VOO",
      "name": "Vanguard S&P 500 ETF",
      "market": "US",
      "rawScore": 74,
      "rawAction": "accumulate",
      "confidence": "medium",
      "horizonDays": 30,
      "thesis": "Underweight relative to target allocation with intact long-term earnings breadth.",
      "catalysts": [
        "Quarterly rebalance inflow from excess cash buffer",
        "Steady index earnings revision stability"
      ],
      "risks": [
        "Macro rate volatility compressing equity multiples",
        "USD/CNY exchange-rate fluctuation"
      ],
      "invalidationCondition": "Daily close breaks below stopLossPriceScaled or personal cash reserve falls below mandatory obligations.",
      "entryPriceScaled": 510000000,
      "targetPriceScaled": 565000000,
      "stopLossPriceScaled": 475000000
    }
  ],
  "disclaimer": "仅用于个人投资记录与研究辅助，不构成任何投资建议、收益承诺或交易指令。"
}
```

### Final Response Checklist
Before responding to the user:
1. Verify all numeric claims come directly from MCP tool outputs, MCP resources, or the pasted `AnalysisContextPack`.
2. Ensure `schemaVersion` is numeric `1`, `summary` is present, `rawAction` uses the exact 8-state enum (`strong_buy | buy | accumulate | hold | watch | trim | reduce | sell`), and price fields use `PRICE_SCALE = 1e6` integers or `null`.
3. For import, return one JSON object without Markdown fences or commentary. Include the summary, guardrails and invalidation conditions within the supported JSON fields.

---

## 8. v1.4.0 Capabilities & Safety Contracts

1. **Direct HTTPS API Key & Data Sharing Policy**: In addition to guarded local MCP and local CLI agents, Gildstep v1.4.0 supports direct HTTPS API keys (`openai_compatible`, `anthropic`, `gemini`) stored strictly in OS encrypted vaults (`safeStorage` on Desktop, Android Keystore on Android) and never synced or echoed. Users may switch between `full` (Full Data Sharing, default after provider opt-in) and `redacted` (Redacted Summary) anytime; local UI Privacy Mode masks on-screen amounts independently.
2. **Synced Weekly Patrol Brief (`ai_weekly_brief_v1`)**: Weekly patrol summaries aggregate the 11-rule audit count, max allocation drift, and upcoming 7-day earnings into a plain-text, sanitized (`<= 64 KiB`) envelope carried over E2E-encrypted sync without modifying financial holdings.
3. **Natural Language Quick Entry Preview (`nl_quick_entry_draft_v1`)**: Both rule-parsed and AI-assisted natural-language entries MUST produce a structured confirmation preview and NEVER write to SQLite until explicitly confirmed by the user.
4. **Physically Isolated Demo Sandbox & Locked Overwrite Sync**: Demo Mode uses an isolated database (`gildstep-demo.sqlite` / `gildstep_demo.db`) where all sync and broker actions are hard-blocked (`DEMO_MODE_SYNC_BLOCKED` / `DEMO_MODE_BROKER_BLOCKED`). Multi-device sync operates in Locked Snapshot Overwrite Mode (`gildstep-sync-snapshot.gsenc`) with mandatory user confirmation, pre-overwrite local backups, and separate Broker API account isolation.
