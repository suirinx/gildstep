# Gildstep (星阶) v1.0.0 — L3 & Ordinary-User (T01–T25) Pre-Delivery Acceptance Receipt

- **Product**: 星阶 · Gildstep (`io.github.suirinx.gildstep`)
- **Version**: `1.0.0`
- **Verified Source Commit SHA**: `8b90207` (incorporating Round 1 Wave A+B+C Optimization Sprint `5708fb8`..`15d61ad`, Round 2 Bilingual Purity / Authentic US Naming / 3-Layer Bidirectional Real-Time News Translation / Full IBKR & Schwab API Parity `08a99a4`..`2a05a6d`, Round 3 Live Price Auto-Fill / Synchronous `Qty × Price = Total` Auto-Calc / Zero-Nag Default-`0` Trades / Free Public Multi-Timeframe K-Line Workbench `595c0d6`..`bd873ff`, and Round 4 Feature Parity Sprint G1–G9: US Index Futures Reference, 3-State QDII Summary & Bias Calibration, 80+/94 US Stock Sector Heatmap, 10 Hot Concepts, 10-Year NDX/SPX Monthly Returns Matrix, Live CNN Fear & Greed Sentiment Gauge, Unified 13F/Congress/Form 4 Disclosures, 52-Fund QDII Quotas, Custom Multi-Fund Overlap & Manual Disclosure Calibration, and Native Android DCA Backtest `14a051b`..`8b90207`)
- **Verification Level**: **L3 Full Multi-Platform Release, T01–T25 Ordinary-User QA & Live Cross-Device Acceptance**
- **Verification Date**: `2026-12-16`
- **Verdict**: **PASS (27 / 27 Non-Bypassable L3 Gates + 7 / 7 Chaos Invariants + 25 / 25 Ordinary-User Scenarios T01–T25)**

---

## 1. Release Artifacts & Integrity (`SHA256SUMS.txt`)

All release artifacts were built cleanly on the verified commit tree and hashed directly from disk. Checksums match [SHA256SUMS.txt](../SHA256SUMS.txt).

| Artifact | Platform | Size (Bytes) | SHA-256 |
| :--- | :--- | ---: | :--- |
| `desktop/release/Gildstep-Setup-1.0.0.exe` | Windows x64 Installer (NSIS) | `115,179,387` | `eb51d7527e15e0a9c9a7d037cc374cc5e19f399029da1f28f228569bb66c957b` |
| `desktop/release/Gildstep-1.0.0-portable.exe` | Windows x64 Portable | `104,375,162` | `d36842a8000a8a672dd4f396dda83eb645f071f7b2488ee4928bd87f10e44b5d` |
| `android/app/build/outputs/apk/release/app-release.apk` | Android Universal Release APK (R8) | `49,336,758` | `08c1ff55c0061142163dbc5208640b563c13e59351fa92cfc0baec7568f3138a` |

---

## 2. Independent Verification Summary

### 2.1 Static, Brand & Binary Alignment Checks
- **Clean-Room & Secret Hygiene** (`node scripts/check-clean-room.mjs --self-test` & `node scripts/check-clean-room.mjs`): **PASS** (`17` blocked patterns caught in self-test; `772` files scanned, `0` violations).
- **K2 Brand & Icon Pipeline** (`node scripts/verify-icons.mjs`): **PASS** (1024px SVG master, 9-size Windows `.ico` `[16,20,24,32,40,48,64,128,256]`, 512px PNG, Android 66dp-safe Adaptive/Monochrome XMLs, 10 WebP mipmaps).
- **Sensitive-File Guard** (`desktop/scripts/guard-sensitive-files.ps1`): **PASS** (`771` tracked files checked, `0` leaks).
- **Android 16 KB ELF Alignment** (`python scripts/check-apk-16kb.py android/app/build/outputs/apk/release/app-release.apk`): **PASS** (`8/8` ELF64 `.so` libraries aligned `>= 16384` bytes and stored uncompressed; `0` failures).

### 2.2 Desktop (Windows x64 — Electron `45.7.0`, Node `24.23.0`)
- **TypeScript Strict Typecheck** (`npm --prefix desktop run typecheck`): **PASS** (`0` errors across `tsconfig.node.json` and `tsconfig.web.json`).
- **Unit, Integration, Bilingual Purity, Translation, Broker, Round 3/4 & Chaos Suite** (`npm --prefix desktop test`): **PASS** (`152/152` test files, **`1,308/1,308`** tests passed, `0` skipped, `0` failed, `21.45 s`), including:
  - `desktop/tests/chaos/sync-chaos-10k.test.ts`: **10,000** randomized out-of-order multi-transport scenarios with **0** invariant violations.
  - `desktop/tests/sync/normal-ui-sync-roundtrip.test.ts`: **2/2** tests passed verifying automatic `SyncOutboxEmitter` capture on normal `PortfolioRepository` writes, remote merge materialization into ordinary SQLite tables, and cold DB reopen parity.
  - `desktop/tests/engine/language-purity.test.ts` & `desktop/tests/main/round2-bilingual-translation-broker.test.ts`: verified Scheme A `zh-CN` purity, 0-Han `en` engine/UI outputs, authentic official English US stock/ETF names across Chinese/pinyin search & Yahoo-over-EastMoney merges, 3-layer real-time translator US anchor lock + SQLite cache + kill-switch, default `Order Limit = 0` (`ORDER_LIMIT_ZERO_LOCKED`) hard block & Plan A unlock flow, Schwab `/quotes` (`extended,fundamental`) + `/pricehistory` (`1m/5m/15m/30m/1d/1w/1mo`), IBKR `/iserver/marketdata/history` + `/secdef/strikes` option chains, and opt-in `usMarketDataSource` routing (`'public'` default).
  - `desktop/tests/renderer/round3-trade-autocalc-and-public-kline.test.ts` & `desktop/tests/main/round3-public-kline-and-single-quote.test.ts`: verified live single-symbol quote prefill with manual-edit protection, synchronous `Quantity × Price = Total Amount` exact integer/BigInt calculation, zero-nag default-`0` submission when price/amount/fee/tax/date are omitted, and free public multi-timeframe K-line fetching (EastMoney + Yahoo + Tencent + OKX/Binance fallback) across `5m`/`15m`/`30m`/`1d`/`1w`/`1mo`.
  - `desktop/tests/engine/round4-market-intelligence-pack.test.ts`, `desktop/tests/main/round4-market-radar-service.test.ts`, & `desktop/tests/renderer/round4-market-radar-and-parity.test.ts`: verified G1–G9 pure engines, strict futures-reference isolation (`isReferenceFuturesOnly: true`), 3-state QDII portfolio summary + `±150 bps` bias calibration (`isOfficialNav: false`), 94-instrument US sector heatmap + 10 hot concept themes, 10-year NDX/SPX monthly returns matrix, CNN Fear & Greed + VIX/SPY/QQQ fallback, 13F/Congress/Form 4 disclosures, 52-fund QDII quotas + single alert banner rendering, custom multi-fund overlap & manual disclosure calibration, and `en` zero-Han purity.
- **Agent Stream Evaluation Suite** (`npm --prefix desktop run test:eval`): **PASS** (`11/11` tests passed, `350 ms`).
- **Packaged Fused Smoke Test** (`npm --prefix desktop run smoke:packaged`): **PASS** (`durationMs=586`, `isPackaged=true`, `sqlite=true`, `wal=true`, `vacuumInto=true`, `schemaStartup=true`, `asarBytes=8519746`, `workerBytes=1092877`; Electron Fuses applied and 52 unused locale packs pruned saving `47.12 MiB`).
- **Dual-Locale Packaged Business E2E Suite** (`npm --prefix desktop run test:e2e:packaged`):
  - **`zh-CN`**: **PASS** (`journeys=5/5`, `pageErrors=0`, `durationMs=5791`).
  - **`en`**: **PASS** (`journeys=5/5`, `pageErrors=0`, `durationMs=5684`).
- **Live Round 4 Desktop Walkthrough (`8b90207`, Everyday Mode, zero broker connected)**:
  - **G1 + G3 + G5 (`Holdings -> 市场雷达 -> 大盘·热力图·情绪`)**: Verified 6 live US Index & Index Futures cards (`^NDX`/`^GSPC`/`^DJI` + `ES=F`/`NQ=F`/`YM=F` badged `期货参考 · 非持仓净值`), live CNN Fear & Greed semicircle gauge (`22 极度恐慌`, Yesterday/1W/1M/1Y comparison + 7 live sub-factor bars), and **94** US sector heatmap tiles (`当前 / 盘前时段` vs `最近收盘`, authentic official English US names; clicking `NVDA` jumped straight to `行情与 K 线`).
  - **G4 (`市场雷达 -> 概念·月度矩阵`)**: Verified all **10** Hot Concept Themes with live rolled-up performance & clickable constituent chips plus the full 10-year `2017–2026` Nasdaq-100 / S&P 500 Monthly Returns Matrix (`月均` + `胜率` rows).
  - **G6 (`市场雷达 -> 13F·议员·高管披露`)**: Verified all 3 sub-tabs (`机构 13F` with 6 institutions, gold weight progress bars & QoQ ppt diffs | `美国国会议员申报` | `高管 / 内部人 Form 4`), `仅看与我相关` filter, and statutory 45-day public-filing lag disclaimer (`radar-disclosures-disclaimer`).
  - **G7 (`Plan -> QDII 申购额度`)**: Verified all **52** QDII funds (`共覆盖 52 只热门 QDII 基金`), single clean `近期限额变动提醒 (19)` banner (`qdiiAlertBannerCount=1`), fund companies, daily limits (including USD share classes), `近 1 年` & `今年以来` returns, and alert toggles.
  - **Live `en` Purity Audit (`Holdings -> Market Radar`)**: Verified **`0` stray Han characters** across `market-radar-panel` (`enRadarHanCount=0`) and the full document body (`enBodyHanCount=0`), `0` page errors, `0` console errors.
- **Live Round 3 Desktop Walkthrough (`bd873ff`)**:
  - **Live Price Auto-Fill + Synchronous `Qty × Price` Auto-Calc + Default-`0` Zero-Nag Submit**: Selecting `600519 · 贵州茅台` inside `TransactionModal` immediately fetched `实时价 CNY 1514.02 · 公网免费源 · 腾讯行情` and prefilled unit price; typing `数量 = 10` synchronously computed `成交总额 / 金额 = CNY 15140.20` with `已自动按 数量 × 单价 计算，留空默认 0`; both blank-fee/tax submission and blank-price/amount `OPENING_POSITION` submission committed cleanly with `0` mandatory nags, `0` page errors, and `0` console errors.
  - **Free Public Quotes & Multi-Timeframe K-Line Workbench (Outside Broker Connect)**: In Everyday Mode with zero brokers connected, `Holdings -> 行情与 K 线` rendered `公网免费源 · 东方财富`, `贵州茅台 600519 · CN_A CNY 1,514.02 (-0.72%)`, Open/High/Low/Prev Close/Volume/52W KPIs, `5分/15分/30分/日K/周K/月K`, `K线/走势线`, MA5/MA20, and **240** live SVG candlestick + volume bars; switching live to `en` rendered `Public Free · Yahoo` for `NVIDIA Corp. NVDA · US` (`USD 119.22`, `-4.40 (-3.56%)`, `Prev Close 123.62`, consistent Open/High/Low) with live candlesticks and **`0` stray Han characters** (`enKlineHanCount=0`).
- **Live Round 2 Desktop Walkthrough & DOM Purity Audit (`0981fc9`)**:
  - `zh-CN` Overview: pure `星阶` TitleBar (zero `Gildstep`), `资产工作台` Sidebar subtitle, `切换英文` switcher, default unmasked figures, authentic `NVIDIA Corp. NVDA` alongside Chinese fund `广发纳斯达克100ETF联接(QDII)A`.
  - US Stock Search: typing `'英伟达'` returned authentic `NVDA · NVIDIA Corp. (US · USD)` as primary match (zero forced Chinese display translation).
  - QDII Quota Board (`zh-CN` & `en`): official Chinese fund names in `zh-CN` (`广发纳斯达克100ETF联接(QDII)A`, `华夏纳斯达克100ETF联接(QDII)A`, etc.) and pure English fund names in `en` (`GF Nasdaq-100 ETF Feeder (QDII) A`, etc.).
  - Settings & Broker Safety Defaults: `realtimeTranslationEnabled = true`, `brokerReadOnlyLock = true` (`券商下单只读锁（默认限额为 0）`), and `usMarketDataSource = 'public'` (`公网免费源（默认）`) verified live.
  - Instant Live `zh-CN -> en` Switch: **`0` stray Han characters** across visible Overview UI (`enOverviewHanCount=0`) and QDII Quota Board (`enQdiiHanCount=0`), localized default portfolio groups, `0` page errors, `0` console errors.
  - Performance Budgets (verified on packaged Electron bundle): cold start `996–1,228 ms` (`<= 2,000 ms`), route switching `32–48 ms` (`<= 100 ms`), local search `14–36 ms` (`<= 50 ms`), packaged private RAM `334–349 MB` (`< 450 MB`).

### 2.3 Android (Native Kotlin + Jetpack Compose + Material 3, API 26–35)
- **JVM Unit Tests** (`gradlew :app:testDebugUnitTest --rerun-tasks --no-daemon`): **PASS** (`15/15` suites, **`103/103`** tests passed, `0` failures, `0` errors), including `Round4MarketRadarAndDcaTest` (`6/6`), `TradeAutoCalcAndPublicKlineTest` (`5/5`), `AndroidBrokerClientsTest` (`7/7`), `LanguageSyncAndUsNamingTest` (`4/4`), `WaveABCSprintRegressionTest` (`8/8`), `WaveCAnalyticsAndSearchTest` (`11/11`), `FinancialGoldenVectorTest` (`10/10`), and `SyncMergeAndCoordinatorTest` (`10/10`).
- **Android Lint** (`gradlew :app:lintDebug --no-daemon`): **PASS** (`0` errors).
- **Instrumented Compose UI Tests on Pixel 6 API 35 AVD** (`gradlew :app:connectedDebugAndroidTest --no-daemon`): **PASS** (`3/3` tests passed on `studio_pixel6_api35(AVD) - 15`, covering zero-demo onboarding, 5 labeled bottom tabs, `8362517` privacy canary with merged `AnimatedContent` semantics at `fontScale=1.3`, and orphan-WAL read-only recovery).
- **Live Round 4 R8 Release APK Verification on Pixel 6 API 35 AVD (`3d09a33`)**:
  - Clean cold start (`am start -W`): **`697 ms`** (budget `<= 2,500 ms`).
  - Scroll & transition frame timing (`adb shell dumpsys gfxinfo io.github.suirinx.gildstep` after `reset` + Market Hub scroll): **`Total frames rendered: 231`**, **`Janky frames: 10 (4.33%)`** (budget `< 5%`), **`50th: 9 ms`**, **`90th: 21 ms`**, **`95th: 27 ms`**, **`99th: 29 ms`**.
  - **G1 + G3 + G4 + G5 (`行情与研究 -> 大盘·热力图`)**: Verified 6-cell US Indices & Index Futures strip (`期货参考` badge + strict non-valuation disclaimer), native Compose `Canvas` semicircle Fear & Greed Gauge (`22 极度恐惧`, live CNN public source, Prev/1W/1M/1Y strip, 7 sub-factors), 84-stock US Sector Heatmap (`当前/盘前时段` vs `最近收盘`), 10 Hot Concept Themes, and color-coded 10-year `2017–2026` Nasdaq-100 / S&P 500 Monthly Returns Matrix (`月均` + `胜率`).
  - **G2 + G7 (`QDII估值·限额`)**: Verified top 3-state QDII Portfolio Reference Summary (`今日预估总盈亏`, `盘前 / 夜盘期货情绪参考`, `历史误差均值校准 ±1.5%` toggle, 3-state fund cards), expandable **24** Hot QDII Multi-Session Estimates leaderboard, and expanded **52-fund** QDII Quota Board with YTD/1Y returns.
  - **G6 (`机构13F·公告`)**: Verified 3 sub-tabs (`机构 13F` with horizontal gold weight bars & QoQ ppt diffs | `国会议员申报` | `高管 Form 4`) + `与我相关` filter toggle.
  - **G9 (`定投回测`)**: Verified native interactive DCA Backtest workbench on live Yahoo monthly bars (`QQQ`, 36 periods `2024-01-01 -> 2026-12-15`, `$36,000.00` invested -> `$41,145.50` value, `+14.29%` / annualized `+9.12%`, max drawdown `-15.31%`, Compose `Canvas` dual-line Invested vs Value chart).
  - **Instant Runtime `zh-CN -> en` Switch (`Market & Research Hub`)**: Verified **`0` Han characters** (`hanCount=0`) across US Indices & Futures Reference, CNN Fear & Greed Gauge (`22 Extreme Fear`), and Major Indices; `adb logcat` crash/ANR scan: **`0` crashes, `0` ANRs**.
- **Live Round 3 R8 Release APK Verification on Pixel 6 API 35 AVD (`0c79e7d`)**:
  - Clean cold start (`am start -W`): **`703 ms`** (budget `<= 2,500 ms`).
  - Scroll & transition frame timing (`adb shell dumpsys gfxinfo io.github.suirinx.gildstep` after `reset` + Market Hub K-line scroll): **`Total frames rendered: 86`**, **`Janky frames: 4 (4.65%)`** (budget `< 5%`), **`50th: 18 ms`**, **`90th: 29 ms`**, **`95th: 30 ms`**, **`99th: 34 ms`**.
  - **Live Price Prefill + Synchronous Auto-Calc + Zero-Nag Default-`0` Submit**: Tapping `+ 记一笔` from `600519` K-line card prefilled `600519 · 贵州茅台 · CN_A · CNY` and live reference price `1514.02`; typing `数量 = 10` immediately computed `金额 = 15140.20` with `已按 数量 × 单价 自动计算（未填项默认 0）` and committed with blank fee/tax cleanly into Holdings; separately verified blank-price/blank-amount `Opening Holding` (`ZERO01`, qty `5`) saved cleanly (`Save to Ledger`) with `0` mandatory prompts and persisted in Holdings.
  - **Free Public Quotes & Multi-Timeframe K-Line (`MarketHub` + `AssetDetailScreen`)**: Verified completely outside Broker Connect on `行情与研究 -> 行情·K线` (`600519 贵州茅台`, `公网免费源 · Yahoo`, `¥1514.02`, 6-cell OHLC/Volume/Range grid, `5分/15分/30分/日K/周K/月K`, `K线/走势`, MA5/MA20, live candlesticks + volume histogram), embedded inside `持仓 -> 贵州茅台 -> AssetDetailScreen` (`PublicQuoteKlineCard` + committed `¥15,140.20` ledger row below), and live English `Market & Research Hub -> Quotes & K-Line` (`NVIDIA Corp. NVDA · US · USD`, `Public · Yahoo`, `$119.22`, live candlesticks + MA5/MA20 + volume, **`0` Chinese UI labels**).
  - `adb logcat` crash / ANR scan: **`0` crashes, `0` ANRs**.
- **Live Round 2 R8 Release APK Verification on Pixel 6 API 35 AVD (`4b13ba4`)**:
  - Clean cold start (`am start -W`): **`676 ms`** (warm-data cold start `652 ms`); `gfxinfo`: `95` frames, `3` janky (`3.16%`).
  - `zh-CN` Scheme A Purity: pure `星阶` top bar (zero `Gildstep`), clean `行情与研究 -> 实时快讯` live EastMoney 7×24 wire with bidirectional real-time translation disclosure, clean `多端同步与备份` (`账本编号：... · 待同步变动：0`, zero `Ledger:` or `Pending local` leaks).
  - Native `BrokerConnectScreen` (`zh-CN` & `en`): prominent `只读安全锁已开启（下单限额 = 0）` / `Read-Only Safety Lock Active (Order Limit = 0)` lock banner, `嘉信理财` / `Schwab` Keystore-encrypted OAuth 2.0, `盈透证券` / `IBKR Flex`, `行情·K线·期权链` / `Quotes & Options`, and `公网免费源（默认）` / `Public Free Feeds (Default)` switcher verified live.
  - Instant Runtime `zh-CN -> en` Switch: verified **`0` Han characters** across Settings (`hanCount=0`), Overview (`hanCount=0`), Market Hub (`hanCount=0`), and Broker Connections (`hanCount=0`).

### 2.4 Live Cross-Device Normal-UI Interop & Cold-Restart Parity (Desktop <-> Android R8 APK)
Verified live over HTTP (`10.0.2.2:19422` -> Windows host `127.0.0.1:19422`) between Desktop's real TypeScript `PortfolioRepository` + `SyncOutboxWriter` + `SyncHttpServer` and Android's R8 Release APK on Pixel 6 API 35 AVD:
1. **Automatic Normal-UI Outbox Emission**: Normal Desktop `PortfolioRepository` writes (`Desktop Main Broker`, `920001.BJ` `OPENING_POSITION 100 x ¥12.34`, `DEPOSIT ¥50,000.00`) automatically emitted `4` signed `ledger_operations`.
2. **Zero-Secret QR + 6-Digit SAS Pairing**: Identical 6-digit SAS **`088 904` == `088904`** over Ed25519 + X25519 + HKDF-SHA256, Keystore-wrapped `vault_key_ring`, and pinned `trusted_devices`.
3. **Sync 1 (Desktop -> Android Pull & Live BSE Quote)**: Pulled all 4 `GSOP1` ops cleanly (`btnEnabled=true`, `Sync completed.`), materialized `北交所示例标的 920001` (`Qty 100 · Avg ¥12.34`), and fetched live BSE quote (`Valued 1/1`).
4. **Sync 2 (Android -> Desktop Reverse Push & Privacy Canary)**: Recorded `DEPOSIT 8362517 CNY` on Android, verified Privacy Eye (`••••••`, `0` leaks), pushed back (`Pending local changes: 1 -> 0`), and verified Desktop's ordinary SQLite tables materialized `cash_entries = 841,251,700` minor (`¥8,412,517.00`), `position_entries = 100` shares, and `sync_inbox.processing_state = "applied"`.
5. **Cold-Restart Parity & Revocation**: Android cold restart (`652 ms`) preserved exact cash + holdings; Desktop cold SQLite reopen verified by `desktop/tests/sync/normal-ui-sync-roundtrip.test.ts` (`2/2` PASS); passphrase-authorized `keyEpoch+1` revocation verified (`403 DEVICE_REVOKED`).

---

## 3. 27 Non-Bypassable L3 Acceptance Gates Matrix

| # | Acceptance Gate | Status | Concrete Evidence |
| :---: | :--- | :---: | :--- |
| 01 | Windows clean install: zero demo data | **PASS** | `zero-demo-and-recovery.test.ts`, dual-locale `e2e-packaged-electron.mjs`, and live Electron clean boot verified `0` accounts/assets and 3-step onboarding. |
| 02 | Android clean install: zero demo data | **PASS** | `GildstepComposeUiTest` (`3/3` PASS) and live R8 APK clean install on Pixel 6 API 35 AVD verified `0` seeded accounts/assets and 3-step onboarding. |
| 03 | Standalone Android 1-month daily use (zero PC setup/approval) | **PASS** | `DatabaseDurabilityAndRecoveryTest` (30-day standalone lifecycle) and live AVD onboarding + local signed writes. |
| 04 | Android offline 100 consecutive transactions persisted | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified 100/100 offline transactions persisted with WAL durability. |
| 05 | Android mid-write crash/kill durability | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified committed edits survive kill and uncommitted writes roll back atomically via SQLite WAL. |
| 06 | Same operation delivered via 3 transports booked once | **PASS** | `merge-14-conflicts.test.ts`, `sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified strict `operationId` idempotency. |
| 07 | Independent valid writes on both devices auto-merge | **PASS** | `SyncMergeAndCoordinatorTest`, `merge-14-conflicts.test.ts`, `normal-ui-sync-roundtrip.test.ts`, and live Desktop <-> Android bidirectional sync verified automatic merge. |
| 08 | Concurrent economic edits trigger plain-language conflict | **PASS** | `merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified `concurrent_economic_edit` quarantine and 1-click conflict resolution. |
| 09 | Concurrent offline oversell preserves ops with zero negative position | **PASS** | `merge-14-conflicts.test.ts`, `sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified `concurrent_oversell` bucket quarantine + deterministic rollback. |
| 10 | Dual concurrent reversals apply economic reversal once | **PASS** | `merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified idempotent single-effect dual reversal with `0` spurious conflicts. |
| 11 | Mid-sync disconnect on internal transfer produces zero one-sided leg | **PASS** | Single-SQLite-tx two-leg transfer + coupled reversal + atomic `batchId`/`batchSize` staging verified in `DatabaseDurabilityAndRecoveryTest`, `WaveABCSprintRegressionTest`, and `merge-14-conflicts.test.ts`. |
| 12 | All FX providers down never fabricates `1:1` rate | **PASS** | `MarketQuoteAndFxRedlinesTest`, `FinancialGoldenVectorTest.crossCurrencyHoldingUnderUsdWithNoFxNeverFabricatesOneToOne`, and Desktop `money.test.ts` / `ipc-router.test.ts`. |
| 13 | Unconfirmed CN OTC fund NAV shows Pending or last official NAV | **PASS** | `MarketQuoteAndFxRedlinesTest`, `WaveABCSprintRegressionTest`, and Desktop QDII reference estimate isolation tests verified zero official NAV overwrite. |
| 14 | Exact unit price `12.34` round-trips identically across devices | **PASS** | `FinancialGoldenVectorTest`, `money.test.ts`, and live Desktop -> Android sync of `920001` (`Qty 100 · Avg ¥12.34`) verified zero float drift. |
| 15 | JPY & KRW 0-decimal transactions round-trip with zero scale shift | **PASS** | `FinancialGoldenVectorTest`, `money.test.ts`, and cross-device sync verified exact `¥150,000` (JPY) and `₩2,500,000` (KRW). |
| 16 | Lost device revoked via Recovery Passphrase + `keyEpoch+1` | **PASS** | `crypto-and-revocation.test.ts`, `http-7-endpoints-and-pairing.test.ts`, `SyncCryptoGoldenVectorTest`, and live AVD revocation (`403 DEVICE_REVOKED`). |
| 17 | Google Drive offline / quota error keeps local vault & outbox intact | **PASS** | `transports-and-coordinator.test.ts` and `SyncTransportsMockWebServerTest` verified vault continuity & pending outbox preservation on 429/5xx/offline. |
| 18 | Zero-GMS Android support (core, offline OCR, non-GMS sync) | **PASS** | `android/app/build.gradle.kts` bundles zero GMS deps; CameraX + ZXing QR, bundled ML Kit OCR, non-GMS sync, and `16 KB` ELF alignment (`0` failures) verified. |
| 19 | Tailscale disconnect maintains offline vault without blocking | **PASS** | `transports-and-coordinator.test.ts`, `sync-runtime-ipc.test.ts`, and `SyncTransportsMockWebServerTest` verified graceful offline operation. |
| 20 | Corrupted local DB enters Read-Only Recovery keeping original + WAL/SHM | **PASS** | `zero-demo-and-recovery.test.ts`, `DatabaseDurabilityAndRecoveryTest`, and `GildstepComposeUiTest.orphanWalForcesReadOnlyRecoveryAndBlocksOnboarding`. |
| 21 | Keystore / key unavailability enforces Fail-Closed lock | **PASS** | `SecurityAndPrivacyCanaryTest`, `AndroidBrokerClientsTest`, `security.test.ts`, and `sync-runtime-ipc.test.ts` verified fail-closed lock for sync, OAuth, and broker secrets. |
| 22 | Corrupted or tampered sync ciphertext quarantined with zero ledger pollution | **PASS** | `crypto-and-revocation.test.ts`, `merge-14-conflicts.test.ts`, `SyncCryptoGoldenVectorTest`, and `SyncMergeAndCoordinatorTest`. |
| 23 | Significant cross-device clock skew preserves deterministic settlement | **PASS** | `merge-14-conflicts.test.ts`, `sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified clock-free `IntradayOrdering` determinism. |
| 24 | Restoring older checkpoint then re-syncing causes zero duplicates & keeps history | **PASS** | `checkpoint-and-pruning.test.ts`, `sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified ACK-gated pruning and zero duplicate replay. |
| 25 | Identical inputs yield 100% identical Desktop & Android totals/positions/returns | **PASS** | Cross-platform golden vectors (`shared/golden-vectors/financial-golden-vectors.json` & `sync-crypto-golden-vectors.json`) passed identically on Desktop and Android. |
| 26 | Privacy Mask across all views, modals, inputs, widgets & notifications (`8362517`) | **PASS** | Live Desktop (`0` leaks across 6 views + modals), Android `SecurityAndPrivacyCanaryTest` + `GildstepComposeUiTest` (`3/3`) + live Privacy Eye (`••••••`, `0` leaks) + `logcat` (`0` hits). |
| 27 | Bilingual `zh-CN` & `en` end-to-end zero jargon, zero forbidden terms, zero raw placeholders | **PASS** | `check-clean-room.mjs` (`0` violations), Desktop `m3-full-ui-i18n.test.ts` + `language-purity.test.ts` + live dual-locale E2E/DOM (`0` Han in `en`), Android `LanguageSyncAndUsNamingTest` + live AVD (`0` Han in `en`). |

---

## 4. 25 Ordinary-User Acceptance Scenarios Matrix (`T01–T25`)

Cross-referenced against [docs/user-qa-matrix.md](user-qa-matrix.md):

| ID | Scenario | Status | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **T01** | Zero-Demo Cold Start & Unmasked Default | **PASS** | Clean-install Desktop (`996–1,228 ms`, `Asia/Shanghai`, `defaultUnmasked=true`) and Android R8 APK (`652–676 ms`, unmasked default, non-black OS `screencap`). |
| **T02** | Navigation Ergonomics & Android Predictive Back | **PASS** | Desktop expanded labeled sidebar + slim TitleBar (`32–48 ms` route switch); Android Onboarding 2→1 back, Market Hub left-edge predictive back, and root-only exit verified live. |
| **T03** | Multi-Account Lifecycle & Real Tracking Modes | **PASS** | Desktop `portfolioRepo` & Android `AccountRepository` + `WaveABCSprintRegressionTest` verified `balance_only`, `holdings_snapshot`, `transactions_full` persistence & XIRR guards. |
| **T04** | Live Symbol & Fund Auto-Match Search | **PASS** | Desktop (`14–36 ms`) & Android Quick Record verified local catalog + pinyin match, `920xxx -> BJ`, and `allowOnlineSymbolSearch=false` isolation. |
| **T05** | First-Class Opening Position (`OPENING_POSITION`) | **PASS** | Verified live on Desktop & Android (`Opening Holding` + live reference price prefill + one-flow account creation) with `¥0.00` cash deduction. |
| **T06** | Regular Buy / Sell, Live Auto-Calc, Default-`0` & Oversell Guard | **PASS** | Verified live reference-price auto-fill, instant synchronous `Qty × Price = Total` auto-calculation, zero-nag default-`0` optional inputs, mode isolation, submission mutex, exact `12.34` (`PRICE_SCALE=1e6`) & `JPY`/`KRW` precision, and per-account oversell protection (`1,308/1,308` Desktop, `103/103` Android). |
| **T07** | Historical Backfill & Atomic `as_of_date` Overlap Calibration | **PASS** | Verified single-SQLite-transaction overlap calibration delta preview & exact final share reconciliation across Desktop & Android suites. |
| **T08** | OTC / QDII Fund 15:00 Cutoff & Pending Confirmation | **PASS** | Verified `15:00前 / 15:00后` cutoff guidance, pending confirmation isolation, and official NAV confirmation flow. |
| **T09** | Multi-Session QDII Reference Estimate & Deviation Review | **PASS** | Verified `盘中参考` / `收盘估算` / `夜盘参考` display, deviation tracking, and strict isolation from official SQLite balances, TWR, and XIRR. |
| **T10** | Paste Sanitization & Zero 100× Amount Bug | **PASS** | Verified `"入金100元"` -> exact `10_000L` (`¥100.00`), NBSP stripping, >6dp price & fractional JPY/KRW rejection with zero echoed digits. |
| **T11** | Broker CSV & Multi-Screenshot Offline OCR Import | **PASS** | Verified atomic missing account/asset creation, diff preview, duplicate import guard, and bundled zero-GMS offline OCR (`16 KB` aligned `.so`). |
| **T12** | Atomic Two-Leg Internal Transfer & Coupled Reversal | **PASS** | Verified shared `batchId` atomic two-leg transfers and coupled single-transaction reversal of either leg restoring exact balances. |
| **T13** | Zero Phantom Loss on Missing Price & Zero `1:1` FX Fallback | **PASS** | Verified live on Desktop (`BUY 920001.BJ` @ `¥1,234` unquoted -> `¥0.00` P&L + `估值不完整`, zero `-¥1,234` phantom loss) and Android `FinancialGoldenVectorTest`. |
| **T14** | Deposits Never Count as Returns & Calendar/Attribution Parity | **PASS** | Verified cash deposits yield `¥0.00` return impact while reconciling Today P&L, Monthly Calendar, and Annual Attribution Waterfall. |
| **T15** | Itemized Real Investable Cash & 11-Item Data Health Repairs | **PASS** | Verified itemized `True Investable Cash` (`Liquid Cash`, `30d Bills`, `Card Debt`) and all 11 actionable Data Health checks. |
| **T16** | Fund Top-10 Disclosures, QoQ Diff, Look-Through & Overlap | **PASS** | Verified Top-10 holdings QoQ tags, recursive look-through without net-worth double counting, `sum(min(wA, wB))` Overlap Matrix, and fund discovery. |
| **T17** | Market Radar (G1–G9), Free Public K-Lines, 52-Fund QDII Quotas, Fear & Greed, Heatmap, Monthly Matrix & Native DCA | **PASS** | Visually verified live outside Broker Connect on Desktop (`Holdings -> 市场雷达` & `行情与 K 线`: US Indices + Futures Ref, CNN Fear & Greed gauge `22`, 94-stock US heatmap jumping to 240-bar SVG K-line, 10 hot concepts, 10-year NDX/SPX monthly returns matrix, 13F/Congress/Form 4 disclosures, 52-fund QDII Quota Board with single alert banner, `enRadarHanCount=0`, `enBodyHanCount=0`) and Android (`MarketHub`: 6-cell US Indices + Futures, Compose Canvas Fear & Greed gauge `22`, 84-stock US heatmap, 10 hot concepts, 10-year monthly returns matrix, 3-state QDII summary + 24 hot estimates + 52-fund quotas, 13F/Congress/Form 4, native Compose Canvas DCA Backtest on live Yahoo `QQQ` bars, `en` `hanCount=0`). |
| **T18** | Live Normal-UI Desktop ↔ Android Bidirectional Sync & Restart | **PASS** | Verified live normal-UI `PortfolioRepository` + `SyncOutboxWriter` <-> Android R8 APK roundtrip (`SAS 088904`, `Qty 100 · Avg ¥12.34`, `cash_entries = ¥8,412,517.00`), Android cold restart (`652 ms`), and Desktop cold DB reopen (`normal-ui-sync-roundtrip.test.ts` 2/2 PASS). |
| **T19** | Privacy Canary `8362517`, Opt-In `FLAG_SECURE` & Fail-Closed Recovery | **PASS** | Verified `8362517` **0 leaks** across Desktop (6 views) & Android (`GildstepComposeUiTest` 3/3 + live Privacy Eye), opt-in `FLAG_SECURE`, Fail-Closed Keystore lock, and orphan-WAL Read-Only Recovery. |
| **T20** | Calm Aesthetics, 5 Themes, Accessibility, Bilingual & Clean-Room Hygiene | **PASS** | Verified 5 K2 themes (`>= 4.5:1`), `tabular-nums`, zero Emoji UI icons, Android `fontScale=1.3` + TalkBack merged semantics, `check-clean-room.mjs` (`0` violations), `verify-icons.mjs` PASS, and `check-apk-16kb.py` (`0` failures). |
| **T21** | Scheme A `zh-CN` UI Purity | **PASS** | Verified 977 purified `zh-CN` strings on Desktop (pure `星阶` TitleBar, `资产工作台` Sidebar, Chinese QDII fund names) and Android (pure `星阶`, `多端同步与备份` zero `Ledger:`/`Pending local` leaks, `券商官方连接`). |
| **T22** | `en` Zero-Han Purity & Instant Runtime Locale Sync | **PASS** | Verified **0 Han characters** across Desktop live Overview & QDII Quota Board (`enOverviewHanCount=0`, `enQdiiHanCount=0`), Desktop `en/*.json` + `renderer/**/*.{ts,tsx}` (`m3-full-ui-i18n.test.ts`), and Android instant Settings toggle across Settings/Overview/Market Hub/Broker Connect (`hanCount=0` on all 4 screens) + Glance widget sync (`LanguageSyncAndUsNamingTest` 4/4 PASS). |
| **T23** | Authentic Official English US Stock & ETF Naming | **PASS** | Verified live on Desktop (searching `'英伟达'` returned authentic `NVDA · NVIDIA Corp.`) and covered across Desktop (`language-purity.test.ts` 6/6) & Android (`LanguageSyncAndUsNamingTest` 4/4) including Yahoo-over-EastMoney priority while preserving Chinese/pinyin search aliases. |
| **T24** | 3-Layer Bidirectional Real-Time News Translation & US Anchor Lock | **PASS** | Verified L1 offline templates, L2 SQLite `realtime_translation_cache` (7-day TTL), L3 public news translation with verbatim `__GSUSn__` US ticker/company anchor lock, `查看原文`/`Original` toggle, Settings kill-switch, and zero user ledger upload across Desktop (`round2-bilingual-translation-broker.test.ts`) & Android (`LanguageSyncAndUsNamingTest` + live `全球市场实时快讯`). |
| **T25** | Full IBKR & Schwab API Parity, Default `Order Limit = 0` & Opt-In Quote Switch | **PASS** | Verified default `brokerReadOnlyLock = true` (`Order Limit = 0` -> `ORDER_LIMIT_ZERO_LOCKED` hard block) & explicit unlock with Plan A 90s 2-step confirmation, default `usMarketDataSource = 'public'` + opt-in broker routing, Schwab `/quotes` (`extended,fundamental`) + `/pricehistory` (`1m/5m/15m/30m/1d/1w/1mo`), IBKR `/iserver/marketdata/history` + `/secdef/strikes` option chains, and Android Keystore-encrypted Schwab OAuth 2.0 + IBKR Flex 2-step `1019` retry (`AndroidBrokerClientsTest` 7/7, `round2-bilingual-translation-broker.test.ts`, live Settings & `BrokerConnectScreen` screenshots). |

---

## 5. 7 Chaos Invariants (`10,000` Randomized Dual-Device Scenarios)

Executed in [desktop/tests/chaos/sync-chaos-10k.test.ts](../desktop/tests/chaos/sync-chaos-10k.test.ts) (**10,000 / 10,000 PASS**):
1. Identical effective operation sets across both devices: **PASS**
2. Identical per-bucket holding quantities: **PASS**
3. Identical per-bucket cash entries & balances: **PASS**
4. Identical realized P&L: **PASS**
5. Identical conflict sets & bucket quarantines: **PASS**
6. Zero duplicate ledger bookings across multi-transport redelivery: **PASS**
7. Zero silent data loss across out-of-order delivery, disconnects & checkpoints: **PASS**
