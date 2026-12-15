---
name: gildstep-analyst
description: Use Gildstep's guarded local MCP server (24 read-only tools + 11 opt-in full-control tools) or a copied prompt to review personal portfolio risk, manage ledgers/watchlists/paper execution when authorized, compare strategy lenses, and prepare importable Decision Dashboard JSON.
---

# 星阶 · Gildstep Analyst Skill

Use this skill to review a portfolio, watchlist, risk exposure or the `AnalysisContextPack` in a prompt copied from **星阶 · Gildstep**. Gildstep needs no model API key for this workflow. The selected agent may use a remote model.

> **Scope & Disclaimer**: Gildstep is a local-first personal recordkeeping, analytics, and decision-support workbench (`个人总资产 / 个人净资产 / 个人真实可投现金`). Outputs are analytical research aids, **not** investment advice or trade execution instructions.

---

## 1. Connecting to Gildstep (Zero API Key)

There are two supported data paths. Always respect the user's chosen privacy mode.

### Path A: Guarded Local MCP Server (Live Session, 35 Tools)
In **Settings & Backup**, enable Local MCP and the local HTTP endpoint, choose an access mode (`privacy_ratio_only` default, `full_amounts`, or explicit opt-in `full_control`), save the settings, and verify the listener is running. Rotate the bearer token and configure it privately in the client. Both HTTP and stdio require this loopback listener on `127.0.0.1`. It is off by default. Never ask the user to paste their token into chat.

1. **Loopback HTTP JSON-RPC**:
   - Endpoint: `http://127.0.0.1:19450/mcp` (default port `19450`, configurable)
   - Auth header: `Authorization: Bearer <rotated-token>`
   - Rate limit: `60 req/min`
   - Screen lock and system suspend rotate the token and abort requests even without a PIN or automatic sleep lock. Profile and access-mode changes also revoke access. After revocation, rotate again and update the client.

2. **Bundled Stdio Bridge (`mcp-stdio-bridge.js`)**:
   **Copy Command** provides a command template with the bridge path, port and a `<rotated-token>` placeholder. **Copy Token** copies the newly issued secret separately. Use the active port and token locally. Prefer `GILDSTEP_MCP_PORT` and `GILDSTEP_MCP_TOKEN`. Each falls back to `FOLIO_MCP_PORT` or `FOLIO_MCP_TOKEN` respectively when unset.
   ```powershell
   # Windows PowerShell
   $env:GILDSTEP_MCP_PORT="19450"
   $env:GILDSTEP_MCP_TOKEN="<rotated-token>"
   node "<gildstep-install-dir>/resources/app.asar.unpacked/out/main/mcp-stdio-bridge.js"
   ```
   ```bash
   # POSIX shell
   GILDSTEP_MCP_PORT=19450 GILDSTEP_MCP_TOKEN="<rotated-token>" node "<gildstep-install-dir>/resources/app.asar.unpacked/out/main/mcp-stdio-bridge.js"
   ```

### Path B: Copy a prompt from the Decision Workbench
Choose the analysis target and privacy mode first. **Copy prompt** copies the combined instructions and embedded `AnalysisContextPack` JSON, which may also include an output schema. Read the context within that prompt. With **One symbol**, use only the matching ticker details and aggregate portfolio indicators. Never request unrelated positions, file paths or a raw database.

---

## 2. Guarded Local MCP Tools (All 35: 24 Read-Only + 9 Write + 2 Destructive)

Never request SQL queries, filesystem paths, `.db` files, PINs, backup passphrases, or WebDAV/OCR/broker credentials.

### Access Modes & 3 Ironclad Bottom Lines
- **Cautious Read-Only Modes (`privacy_ratio_only` [default] & `full_amounts`)**: Only the **24 read-only tools** are permitted. Calling any of the 11 write or destructive tools immediately fails with `FORBIDDEN` and logs `outcome: "blocked"` to `security/mcp-action-audit.jsonl`. Switching to or from `full_control` automatically rotates the Bearer token.
- **Opt-In Full-Control Mode (`full_control`)**: Explicitly unlocked in **Settings & Backup** with a confirmation dialog. Enables the **9 standard write tools** (with 5-minute throttled verified SQLite pre-write backups) and **2 high-risk destructive tools** (which block until the user clicks **Approve** in the Desktop **High-Risk Agent Action Approval Modal**, taking a mandatory pre-write backup first).
- **3 Ironclad Bottom Lines (Always Enforced, Even in `full_control`)**:
  1. **Zero Credential / PIN / Passphrase Access**: Never returns, accepts, or mutates PINs, backup passphrases, DPAPI/WebDAV/OCR/broker secrets, or security files.
  2. **Instant Vault-Lock Revocation**: Locking the app, OS sleep/suspend, profile switch, or mode change immediately aborts every in-flight call, rotates the Bearer token, and cancels all pending destructive approvals (`status: "cancelled"`).
  3. **Zero Real Live Broker Dispatch**: `manage_paper_execution` operates strictly on the isolated paper-trading sandbox and unconditionally rejects `executionMode: "live_bridge"` with `LIVE_DISPATCH_FORBIDDEN`.

### A. Read-Only Tools (1–24, Available in All Enabled Modes)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 1 | `get_portfolio_ratios` | Returns, drawdown, combined equity and fund weight, combined fixed income and cash weight, and asset class count | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 2 | `get_allocation_breakdown` | `byAssetClass` and `byCurrency` weights. Use `get_risk_exposure` for markets. | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 3 | `get_risk_and_performance` | Drawdown, volatility, Sharpe/Sortino/Calmar ratios, and monthly win/loss counts | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 4 | `get_cashflow_status` | Shortfall, overdue, active card and recurring obligation counts. Full access adds FX coverage and reserve and investable amounts when available. | `{}` |
| 5 | `get_anonymized_journals` | Journal and review counts plus strategy and emotion tag frequencies. Only `privacy_ratio_only` maps tags outside fixed allowlists to `other`. Full access preserves custom tag names. Neither returns journal notes. | `{}` |
| 6 | `get_watchlist_status` | Severity counts and items with change, status and next action labels, target distance, drawdown and active signal action and score | `{}` |
| 7 | `get_risk_exposure` | 6-Flag portfolio risk dashboard (`single_concentration`, `category_concentration`, `drawdown`, `stop_loss_or_target`, `defensive_ai_signal`, `price_fx_quality`) plus full non-zero market & currency exposure | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 8 | `get_analysis_context_pack` | Returns `mode`, `promptHash` and `pack` (enriched with zero-price technical indicators, anti-lookahead research memory, and global market regime when cached). One focus symbol restricts details to that ticker across accounts and markets. | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string`, `strategyLens?: string`, `focusSymbols?: string[]` |
| 9 | `list_research_reports` | Report summaries and signal details. Each `signalCount` counts all stored signals for that report, including inactive ones. | `limit?: number` |
| 10 | `get_instrument_dossier` | Single-instrument research dossier aggregating position/watchlist summary, latest-vs-previous report diff, 5-lens consensus/disagreement, and matched headlines (`privacy_ratio_only` redacts monetary fields & free-text notes). | `symbol: string`, `market?: string`, `assetId?: string` |
| 11 | `get_ohlcv_indicators` | Cached daily OHLCV bars and deterministic technical indicators (MA5/10/20/60, bias & anti-chase flag, RSI14, MACD, Bollinger, ATR14, volume ratio, 60d/180d levels, `buyZoneSignal`). In `privacy_ratio_only`, raw prices are omitted and only dimensionless ratios/flags are returned. | `symbol: string`, `market: string`, `adjMode?: "qfq" \| "none" \| "hfq"`, `limitBars?: number` |
| 12 | `get_signal_evaluation_stats` | Auditable 3d/7d/30d/60d trading-day signal evaluation hit rates, benchmark excess return, MFE/MAE excursion stats, and `sampleSufficient` (`N >= 10`) indicators. | `strategyLens?: string`, `symbol?: string` |
| 13 | `get_research_memory` | Historical auditable research memory entries per symbol/lens including 30d outcome verdict/return (`privacy_ratio_only` omits free-text thesis/invalidation fields). | `symbol?: string`, `market?: string`, `strategyLens?: string`, `limit?: number` |
| 14 | `get_market_regime_snapshot` | Multi-market macro regime (`risk_on` / `balanced` / `cautious` / `risk_off`) & index breadth across CN, HK, US, JP, KR, and Gold benchmarks (`privacy_ratio_only` sets raw `latestClose: null`). | `{}` |
| 15 | `get_data_diagnostics` | Privacy-safe Data Capability overview (quote/FX freshness, market coverage, local Agent CLI availability, MCP tool count) with zero local paths, balances, or bearer tokens. | `{}` |
| 16 | `simulate_pretrade_impact` | Read-only pre-trade impact simulation checking 30-day obligation reserve redline, weight/drift shifts, look-through ETF overlap, stress-test drawdown delta, and MA5 anti-chase tranches (`privacy_ratio_only` strips all monetary amounts and prices). | `symbol: string`, `market: string`, `action: "buy" \| "sell"`, `plannedAmountMinor?: number`, `tranches?: number` |
| 17 | `get_quant_signals_snapshot` | Zero-LLM deterministic multi-factor screening scores/ranks and ETF dual-momentum rotation regime & target weights (zero raw prices). | `strategyId?: "quality_value" \| "low_vol_dividend" \| "momentum_anti_chase"`, `topN?: number` |
| 18 | `get_trading_behavior_summary` | Personal real-trade post-buy/post-sell 5d/20d/60d performance, Emotion × Strategy matrix, chase-buy & sold-early discipline ratios (`privacy_ratio_only` strips fee minor units and maps tags through fixed allowlists). | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string` |
| 19 | `get_chip_distribution` | Deterministic CYQ chip distribution metrics (`winnerRatioPct`, `concentration90Pct`, `concentration70Pct`, `chipState`); in `privacy_ratio_only`, raw prices and price bins are omitted. | `symbol: string`, `market: string`, `adjMode?: "qfq" \| "none" \| "hfq"` |
| 20 | `get_short_term_sentiment` | Public short-term market emotion cycle (`ice_point`..`divergence_retreat`), limit-up / broken-board / limit-down counts, seal rate, consecutive board ladder & leading themes (strictly read-only public market telemetry). | `{}` |
| 21 | `get_fundamentals_snapshot` | Public valuation fundamentals (`peTtm`, `pbRatio`, `dividendYieldPct`, `roePct`, `valuationBand`) with multi-source fallback, 15-minute TTL caching and offline fallback (`privacy_ratio_only` strips market cap & omits name). | `symbol: string`, `market: string`, `forceRefresh?: boolean` |
| 22 | `get_symbol_catalysts` | Zero-API-key public symbol announcements, SEC EDGAR / EastMoney filings, and catalyst news (`status`: `ok` / `empty_confirmed` / `source_failed` / `offline_cache`, 15-minute TTL cache, zero personal PII). | `symbol: string`, `market: string`, `limit?: number`, `forceRefresh?: boolean` |
| 23 | `get_annual_attribution` | Annual portfolio return attribution (Market Price / FX Currency / Dividends & Interest / Fees & Tax / TWR vs XIRR timing gap), multi-currency FX breakdown, informational FIFO short/long-term realized P&L by market, US 30-day wash sale flags, and rebalance execution progress (`privacy_ratio_only` strips all monetary amounts, quantities, and account/asset names while preserving ratios, bps, counts, and alignment score). | `scope?: "investment" \| "net_worth"`, `groupScopeKey?: string`, `period?: number \| "trailing_12m" \| "all_time"`, `usDividendWithholdingRateBps?: number`, `rebalanceLookbackDays?: number` |
| 24 | `get_cross_asset_context` | Cross-asset macro context across 6 factors (`us10y`, `dxy`, `vix`, `gold`, `oil`, `equity_breadth`), macro regime classification (`risk_on` / `neutral` / `tightening` / `risk_off` / `stagflation_watch` / `unavailable`), bilingual market/sector transmission summary, and optional fail-open 7x24 public market newsflash (zero personal PII, available in all enabled modes). | `market?: string`, `sector?: string`, `assetClass?: string`, `forceRefresh?: boolean`, `includeNewsflash?: boolean`, `newsflashScope?: "all" \| "cn" \| "global"`, `newsflashLimit?: number` |

### B. Standard Write Tools (25–33, Require `full_control` + Automatic Pre-Write Backup)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 25 | `record_trade_event` | Record `BUY` / `SELL` / `DIVIDEND` / `INTEREST` ledger event (rejects future dates and any secret/credential fields) | `eventType`, `eventDate`, `accountId`, `assetId`, `quantityScaled`, `unitPriceScaled`, `grossAmountMinor`, `currency` |
| 26 | `manage_watchlist` | Add, update, or remove watchlist items | `action: "add" \| "update" \| "remove"`, `symbol`, `market`, `id?`, `targetBuyPriceScaled?` |
| 27 | `manage_asset_or_account` | Non-destructive create or update of an account or asset | `entity: "account" \| "asset"`, `name`, `market?`, `symbol?`, `accountId?` |
| 28 | `trigger_market_sync` | Sync daily OHLCV bars, refresh holdings/watchlist quotes, or refresh A-share short-term sentiment | `target: "ohlcv" \| "quotes" \| "watchlist_quotes" \| "short_term_sentiment"`, `symbol?`, `market?` |
| 29 | `manage_paper_execution` | Manage isolated paper-trading rules and orders (`executionMode: "live_bridge"` unconditionally rejected with `LIVE_DISPATCH_FORBIDDEN`) | `action: "upsert_rule" \| "delete_rule" \| "place_order" \| "confirm_order" \| "cancel_order"`, `executionMode?: "paper"` |
| 30 | `update_signal_or_reassess` | Transition decision signal lifecycle status or trigger 3d/7d/30d/60d outcome evaluation | `action: "update_status" \| "evaluate_outcomes"`, `signalId?`, `status?`, `asOfDate?` |
| 31 | `save_research_session_note` | Append a structured Q&A turn or research note to Schema v10 persistent research sessions | `symbol`, `market`, `sessionId?`, `question?`, `answerText?`, `note?` |
| 32 | `create_verified_backup` | Create a verified `VACUUM INTO` SQLite hot backup snapshot on demand | `label?`, `category?: "manual" \| "auto" \| "pre_restore"` |
| 33 | `update_app_preferences` | Update allowlisted non-secret display/behavior preferences (`displayCurrency`, `theme`, `colorConvention`, `obligationReserveWindowDays`, privacy/idle settings; never touches PINs or credentials) | `displayCurrency?`, `theme?`, `colorConvention?`, `obligationReserveWindowDays?` |

### C. High-Risk Destructive Tools (34–35, Require `full_control` + Explicit Desktop Popup Secondary Confirmation)

| # | Tool Name | Purpose | Common Arguments |
| --- | --- | --- | --- |
| 34 | `destructive_delete_entity` | Archive account/asset, delete research report/session, or reset paper account — pauses until user approves in the Desktop popup modal (60s timeout) | `entityKind: "account" \| "asset" \| "research_report" \| "research_session" \| "paper_account_reset"`, `id?`, `reason` |
| 35 | `destructive_restore_or_reset` | Critical action: reset demo profile or restore verified SQLite backup — pauses until user approves in the Desktop popup modal with mandatory pre-write backup | `action: "reset_demo_profile" \| "restore_verified_backup"`, `backupPath?`, `reason` |

### Privacy & Data-Integrity Rules
- **Respect `privacy_ratio_only`**: When monetary amounts are stripped, analyze strictly using weights, ratios, percentages, and risk flags — set `entryPriceScaled`, `targetPriceScaled`, and `stopLossPriceScaled` to `null`, and never guess or fabricate currency amounts.
- **Respect `unavailable` flags**: In `get_risk_exposure`, `price_fx_quality` or any risk flag may be `unavailable` when quotes/FX are stale or missing. **Never** report `normal` or fabricate prices when coverage is incomplete; call out the data gap explicitly in `riskWarnings`.
- **Personal terminology only**: Use `个人总资产 / 个人净资产 / 个人真实可投现金` (Personal Net Worth / Personal Real Investable Cash).

---

## 3. Built-in Strategy Lenses

Anchor your analysis to the requested `strategyLens` (default `rebalance_value` if unspecified):

1. `rebalance_value` — Target-weight drift discipline, valuation margin of safety, and tax/fee-aware rebalancing.
2. `quality_growth` — Durable earnings quality, moat consistency, and position-sizing discipline.
3. `trend_anti_chase` — Trend confirmation paired with strict anti-chase guardrails against FOMO entries.
4. `crisis_hedge` — Tail-risk protection, liquidity buffer adequacy, currency/gold hedging, and drawdown control.
5. `dividend_cashflow` — Sustainable yield-on-cost (YoC), payout coverage, and predictable cashflow alignment with personal obligations.

---

## 4. Structured Decision Dashboard Output Contract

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
1. Verify all numeric claims come directly from MCP tool outputs or the pasted `AnalysisContextPack`.
2. Ensure `schemaVersion` is numeric `1`, `summary` is present, `rawAction` uses the exact 8-state enum (`strong_buy | buy | accumulate | hold | watch | trim | reduce | sell`), and price fields use `PRICE_SCALE = 1e6` integers or `null`.
3. For import, return one JSON object without Markdown fences or commentary. Include the summary, guardrails and invalidation conditions within the supported JSON fields.
