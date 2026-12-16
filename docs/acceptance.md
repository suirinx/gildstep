# Gildstep (星阶) v1.0.0 — L3 & Ordinary-User (T01–T20) Pre-Delivery Acceptance Receipt

- **Product**: 星阶 · Gildstep (`io.github.suirinx.gildstep`)
- **Version**: `1.0.0`
- **Verified Source Commit SHA**: `7e7417d` (incorporating Wave A+B+C Optimization Sprint `5708fb8`..`6213b20`, Desktop B07 copy polish `6d30331`, Android semantics/ViewModel-race/MarketHub fix `cac1e2a`, and AVD locale-independent canary test fix `7e7417d`)
- **Verification Level**: **L3 Full Multi-Platform Release, T01–T20 Ordinary-User QA & Live Cross-Device Acceptance**
- **Verification Date**: `2026-12-16`
- **Verdict**: **PASS (27 / 27 Non-Bypassable L3 Gates + 7 / 7 Chaos Invariants + 20 / 20 Ordinary-User Scenarios T01–T20)**

---

## 1. Release Artifacts & Integrity (`SHA256SUMS.txt`)

All release artifacts were built cleanly on the verified commit tree and hashed directly from disk. Checksums match [SHA256SUMS.txt](../SHA256SUMS.txt).

| Artifact | Platform | Size (Bytes) | SHA-256 |
| :--- | :--- | ---: | :--- |
| `desktop/release/Gildstep-Setup-1.0.0.exe` | Windows x64 Installer (NSIS) | `115,112,954` | `6752a05c0d363a2c7a0c46f4522cd2b762bc81a1670b0137c9d2259e556e1966` |
| `desktop/release/Gildstep-1.0.0-portable.exe` | Windows x64 Portable | `104,320,050` | `8b774e5326c4d46fb445b32c31f414a353e79bfcba3cf35dea00b54e06b03d94` |
| `android/app/build/outputs/apk/release/app-release.apk` | Android Universal Release APK (R8) | `49,107,306` | `53deb43110f86b6ca81b269052dcab69e9c4bbb3c876f211b5e9c482e76b4dd8` |

---

## 2. Independent Verification Summary

### 2.1 Static, Brand & Binary Alignment Checks
- **Clean-Room & Secret Hygiene** (`node scripts/check-clean-room.mjs --self-test` & `node scripts/check-clean-room.mjs`): **PASS** (`740` files scanned, `0` violations).
- **K2 Brand & Icon Pipeline** (`node scripts/verify-icons.mjs`): **PASS** (1024px SVG master, 9-size Windows `.ico` `[16,20,24,32,40,48,64,128,256]`, 512px PNG, Android 66dp-safe Adaptive/Monochrome XMLs, 10 WebP mipmaps).
- **Android 16 KB ELF Alignment** (`python scripts/check-apk-16kb.py android/app/build/outputs/apk/release/app-release.apk`): **PASS** (`8/8` ELF64 `.so` libraries aligned `>= 16384` bytes and stored uncompressed; `0` failures).

### 2.2 Desktop (Windows x64 — Electron `45.7.0`, Node `24.23.0`)
- **TypeScript Strict Typecheck** (`npm --prefix desktop run typecheck`): **PASS** (`0` errors across `tsconfig.node.json` and `tsconfig.web.json`).
- **Unit, Integration, Normal-UI Sync & Chaos Suite** (`npm --prefix desktop test`): **PASS** (`145/145` test files, `1,269/1,269` tests passed, `0` skipped, `0` failed), including:
  - `desktop/tests/chaos/sync-chaos-10k.test.ts`: **10,000** randomized out-of-order multi-transport scenarios with **0** invariant violations.
  - `desktop/tests/sync/normal-ui-sync-roundtrip.test.ts`: **2/2** tests passed verifying automatic `SyncOutboxEmitter` capture on normal `PortfolioRepository` writes, remote merge materialization into ordinary SQLite tables, and cold DB reopen parity.
- **Agent Stream Evaluation Suite** (`npm --prefix desktop run test:eval`): **PASS** (`11/11` tests passed).
- **Packaged Fused Smoke Test** (`npm --prefix desktop run smoke:packaged`): **PASS** (`durationMs=898`, `isPackaged=true`, `sqlite=true`, `wal=true`, `vacuumInto=true`, `schemaStartup=true`, `asarBytes=8198811`, `workerBytes=1069052`; Electron Fuses applied and 52 unused locale packs pruned saving `47.12 MiB`).
- **Packaged Business E2E Suite** (`npm --prefix desktop run test:e2e:packaged`): **PASS** (`journeys=5/5`, `pageErrors=0`, `durationMs=10383`).
- **Live Packaged Desktop Walkthrough & Performance Budgets**:
  - Cold start to interactive Onboarding Wizard: **`996 ms` – `1,228 ms`** (budget `<= 2,000 ms`).
  - Route switching (`Returns`, `Plan`): **`32 ms` – `48 ms`** (budget `<= 100 ms`; first lazy-loaded `Holdings` chunk `117 ms` – `187 ms`).
  - Local Pinyin / ticker search (`gzmt` -> `600519 贵州茅台`): **`14 ms` – `36 ms`** (budget `<= 50 ms`).
  - Total private memory across all 4 packaged `Gildstep.exe` processes (`app.getAppMetrics()`): **`334 MB` – `349 MB`** (budget `< 450 MB`).
  - Default `zh-CN` timezone `Asia/Shanghai`, expanded labeled sidebar, slim TitleBar, honest `本机账本` + `行情待更新` pill, default unmasked numbers, P0-14 zero phantom `-¥1,234` loss on unquoted `920001.BJ`, Wave C panels (`PortfolioHeatmapPanel`, `DcaBacktestPanel`, `QdiiQuotaBoardPanel` highlighting held `270042`), `TransactionModal` plain everyday copy (`6d30331`), and `8362517` privacy canary across all 6 views verified with `0` page/console errors, `0` jargon hits, `0` Emoji UI icons, and `0` leaks.

### 2.3 Android (Native Kotlin + Jetpack Compose + Material 3, API 26–35)
- **JVM Unit Tests** (`gradlew :app:testDebugUnitTest --rerun-tasks --no-daemon`): **PASS** (`11/11` suites, `81/81` tests passed, `0` failures; includes `WaveABCSprintRegressionTest` 8/8, `FinancialGoldenVectorTest` covering cross-currency missing-FX non-fabrication, and `SyncViewModel` concurrent `ledgerRevision` stress regression).
- **Android Lint** (`gradlew lintDebug --no-daemon`): **PASS** (`0` errors).
- **Instrumented Compose UI Tests on Pixel 6 API 35 AVD** (`gradlew connectedDebugAndroidTest --no-daemon`): **PASS** (`3/3` tests passed on `studio_pixel6_api35(AVD) - 15`, covering zero-demo onboarding, 5 labeled bottom tabs, `8362517` privacy canary with merged `AnimatedContent` semantics at `fontScale=1.3`, and orphan-WAL read-only recovery).
- **Live R8 Release APK Verification on Pixel 6 API 35 AVD**:
  - Clean cold start (`am start -W`): **`652 ms` – `828 ms`** (budget `<= 2,500 ms`).
  - Scroll & transition frame timing (`adb shell dumpsys gfxinfo io.github.suirinx.gildstep` after `reset` + Market Hub scroll): **`Total frames rendered: 97`**, **`Janky frames: 3 (3.09%)`** (budget `< 5%`), **`50th percentile: 17 ms`**, **`90th percentile: 25 ms`**, **`95th percentile: 27 ms`**.
  - Default unmasked numbers & OS screenshot allowed by default (`screencap` non-black until user opts into `FLAG_SECURE` or enters sensitive PIN / passphrase / recovery screens).
  - Left-edge predictive back gesture (`input swipe 8 1200 480 1200 220`) verified cleanly popping `Market & Research Hub` back to Overview without exiting the app; Onboarding Step 2 sticky `Continue` CTA + Back 2→1 verified without scrolling.
  - Polished Wave C `Market & Research Hub` visually inspected: concise non-truncating 5-market exchange pills (`CN Open`, `HK Open`, `US Closed`, `JP Closed`, `KR Closed`) and crisp 2dp index quotes (`3,630.14`, `10,836.31`, `2,366.66`, `21,984.73`, `23,106.43`, `6,893.46`).
  - `Quick Record` `ModalBottomSheet` live pinyin search (`gzmt` -> `贵州茅台 (600519)`) with automatic live reference price prefill and one-flow account creation verified.
  - `adb logcat` crash & privacy canary (`8362517` / `8,362,517`) scan: **`0` crashes, `0` leaks**.

### 2.4 Live Cross-Device Normal-UI Interop & Cold-Restart Parity (Desktop <-> Android R8 APK)
Executed live over HTTP (`10.0.2.2:19422` -> Windows host `127.0.0.1:19422`) between Desktop's real TypeScript `PortfolioRepository` + `SyncOutboxWriter` + `SyncHttpServer` and Android's R8 Release APK (`cac1e2a`) on Pixel 6 API 35 AVD:
1. **Automatic Normal-UI Outbox Emission (Zero Manual Op Injection)**: Normal Desktop `PortfolioRepository` calls (`upsertAccount("Desktop Main Broker")`, `upsertAsset("920001.BJ")`, `recordTrade(OPENING_POSITION, 100 x ¥12.34)`, `recordTrade(DEPOSIT, ¥50,000.00)`) automatically emitted **`4` signed `ledger_operations`** via `SyncOutboxWriter`.
2. **Zero-Secret QR + 6-Digit SAS Pairing**: Pasted live Desktop `gildstep://pair/v1?p=...` URI into Android QR Scanner; both devices independently derived identical 6-digit SAS **`088 904` == `088904`** over Ed25519 + X25519 + HKDF-SHA256; after confirmation, Android decrypted `VaultBootstrapPayload`, adopted Desktop's `ledgerId`, wrapped `vault_key_ring` via Android Keystore, and pinned Desktop's Ed25519 key in `trusted_devices`.
3. **Sync 1 (Desktop -> Android Pull & Live BSE Quote Match)**: Tapped `Sync Now` (`btnEnabled=true` cleanly restored after completion with `Sync completed.`); Android pulled all 4 `GSOP1` ops, verified canonical SHA-256 hashes & Ed25519 signatures, materialized `Desktop Main Broker`, `北交所示例标的 920001` (**`Qty 100 · Avg ¥12.34`**), and `¥50,000.00` cash, and Android's `MarketQuoteCoordinator` automatically resolved live BSE quote (`¥9.21`–`¥9.25`, `Valued 1/1`).
4. **Local Android Record + Privacy Canary + Sync 2 (Android -> Desktop Reverse Push)**: Recorded `DEPOSIT 8362517 CNY` locally on Android (`Pending local changes: 1`); verified unmasked Overview (`¥8,413,439.00` invested / `¥8,412,517.00` cash) and Privacy Mask ON (`••••••`, **`0` leaks** of `8362517` or `8412517`); tapped `Sync Now` (`Sync 2`); Android pushed the signed `GSOP1` op and cleanly cleared `Pending local changes: 0` (`btnEnabled=true`, `Sync completed.`). Desktop's **ordinary SQLite tables** materialized Android's deposit immediately (`totalOps=5`, `remoteOps=1`, `materialized=1`, `sync_inbox.processing_state="applied"`, `cash_entries` sum = **`841,251,700` minor (`¥8,412,517.00`)**, `position_entries` = **`10,000,000,000` (`100` shares, `gross_minor=123,400`)**, `ledger_events=3`).
5. **Cold-Restart Parity**: Force-stopped and cold-relaunched Android (`am force-stop` + `am start -W`, **`652 ms`**) -> Overview & Holdings preserved exact `¥8,412,517.00` cash + `Desktop Main Broker` + `北交所示例标的 920001` (`Qty 100 · Avg ¥12.34`, `Valued 1/1`). Desktop cold SQLite close & reopen persistence is independently verified by `desktop/tests/sync/normal-ui-sync-roundtrip.test.ts` (**2/2 PASS**).
6. **Device Revocation & Key Epoch Rotation**: Covered by `desktop/tests/sync/crypto-and-revocation.test.ts`, `desktop/tests/sync/http-7-endpoints-and-pairing.test.ts`, `SyncCryptoGoldenVectorTest`, and live AVD revocation verification (`activeKeyEpoch 1 -> 2`, `403 DEVICE_REVOKED`).

---

## 3. 27 Non-Bypassable L3 Acceptance Gates Matrix

| # | Acceptance Gate | Status | Concrete Evidence |
| :---: | :--- | :---: | :--- |
| 01 | Windows clean install: zero demo data | **PASS** | `desktop/tests/main/zero-demo-and-recovery.test.ts`, `desktop/scripts/e2e-packaged-electron.mjs`, and live Electron clean boot verified `0` accounts, `0` assets, `0` demo banners, and 3-step `OnboardingWizard`. |
| 02 | Android clean install: zero demo data | **PASS** | `android/app/src/androidTest/kotlin/io/github/suirinx/gildstep/GildstepComposeUiTest.kt` (`3/3` PASS) and live R8 APK clean install on Pixel 6 API 35 AVD verified `0` seeded accounts/assets and 3-step onboarding. |
| 03 | Standalone Android 1-month daily use (zero PC setup/approval) | **PASS** | `DatabaseDurabilityAndRecoveryTest` (30-day standalone lifecycle without PC) and live AVD onboarding + account creation + local Ed25519/GSOP1 writes. |
| 04 | Android offline 100 consecutive transactions persisted | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified 100/100 offline transactions persisted with WAL durability and zero loss. |
| 05 | Android mid-write crash/kill durability | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified committed edits survive process kill and uncommitted writes roll back atomically via SQLite WAL. |
| 06 | Same operation delivered via 3 transports booked once | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified strict `operationId` idempotency across multiple transports. |
| 07 | Independent valid writes on both devices auto-merge | **PASS** | `SyncMergeAndCoordinatorTest`, `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/sync/normal-ui-sync-roundtrip.test.ts`, and live Desktop <-> Android bidirectional sync verified automatic non-conflicting merge with zero manual approval. |
| 08 | Concurrent economic edits trigger plain-language conflict | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified `concurrent_economic_edit` quarantine and 1-click conflict resolution. |
| 09 | Concurrent offline oversell preserves ops with zero negative position | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified `concurrent_oversell` position-bucket quarantine + deterministic baseline rollback (never clamped to 0). |
| 10 | Dual concurrent reversals apply economic reversal once | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified idempotent single-effect dual reversal with `0` spurious conflicts. |
| 11 | Mid-sync disconnect on internal transfer produces zero one-sided leg | **PASS** | `LedgerRepository.recordAtomicTransfer` single-SQLite-tx + coupled two-leg reversal + atomic `batchId`/`batchSize` staging verified in `DatabaseDurabilityAndRecoveryTest`, `WaveABCSprintRegressionTest`, `SyncMergeAndCoordinatorTest`, and `desktop/tests/sync/merge-14-conflicts.test.ts`. |
| 12 | All FX providers down never fabricates `1:1` rate | **PASS** | `MarketQuoteAndFxRedlinesTest`, `FinancialGoldenVectorTest.crossCurrencyHoldingUnderUsdWithNoFxNeverFabricatesOneToOne`, and Desktop `money.test.ts` / `ipc-router.test.ts` verified explicit missing-FX reporting without `1:1` fallback. |
| 13 | Unconfirmed CN OTC fund NAV shows Pending or last official NAV | **PASS** | `MarketQuoteAndFxRedlinesTest`, `WaveABCSprintRegressionTest`, and Desktop fund NAV / QDII estimate isolation tests verified zero unconfirmed intraday estimate overwrite into official ledger values. |
| 14 | Exact unit price `12.34` round-trips identically across devices | **PASS** | `FinancialGoldenVectorTest`, `desktop/tests/engine/money.test.ts`, and live Desktop -> Android sync of `920001` (`Qty 100 · Avg ¥12.34`) verified zero float drift. |
| 15 | JPY & KRW 0-decimal transactions round-trip with zero scale shift | **PASS** | `FinancialGoldenVectorTest`, `desktop/tests/engine/money.test.ts`, and cross-device sync tests verified exact `¥150,000` (JPY) and `₩2,500,000` (KRW) 0-decimal precision. |
| 16 | Lost device revoked via Recovery Passphrase + `keyEpoch+1` | **PASS** | `desktop/tests/sync/crypto-and-revocation.test.ts`, `desktop/tests/sync/http-7-endpoints-and-pairing.test.ts`, `SyncCryptoGoldenVectorTest`, and live AVD revocation verification (`activeKeyEpoch 1 -> 2`, `403 DEVICE_REVOKED`, historical ops intact). |
| 17 | Google Drive offline / quota error keeps local vault & outbox intact | **PASS** | `desktop/tests/sync/transports-and-coordinator.test.ts` and `SyncTransportsMockWebServerTest` verified local vault continuity and pending outbox preservation on 429/5xx/offline. |
| 18 | Zero-GMS Android support (core, offline OCR, non-GMS sync) | **PASS** | `android/app/build.gradle.kts` bundles zero GMS play-services deps; CameraX + ZXing QR, bundled ML Kit text recognition, and Tailscale/LAN/WebDAV/SAF sync verified on Android with 16 KB ELF alignment. |
| 19 | Tailscale disconnect maintains offline vault without blocking | **PASS** | `desktop/tests/sync/transports-and-coordinator.test.ts`, `desktop/tests/main/sync-runtime-ipc.test.ts`, and `SyncTransportsMockWebServerTest` verified graceful offline operation on Tailscale drop. |
| 20 | Corrupted local DB enters Read-Only Recovery keeping original + WAL/SHM | **PASS** | `desktop/tests/main/zero-demo-and-recovery.test.ts`, `desktop/tests/main/ipc-router.test.ts`, `DatabaseDurabilityAndRecoveryTest`, and `GildstepComposeUiTest.orphanWalForcesReadOnlyRecoveryAndBlocksOnboarding` verified read-only recovery screen and immutable preservation of original DB/WAL/SHM. |
| 21 | Keystore / key unavailability enforces Fail-Closed lock | **PASS** | `SecurityAndPrivacyCanaryTest` (Android), `desktop/tests/main/security.test.ts`, and `desktop/tests/main/sync-runtime-ipc.test.ts` verified fail-closed biometric/Keystore/sync/OAuth lockdown and recovery routing. |
| 22 | Corrupted or tampered sync ciphertext quarantined with zero ledger pollution | **PASS** | `desktop/tests/sync/crypto-and-revocation.test.ts`, `desktop/tests/sync/merge-14-conflicts.test.ts`, `SyncCryptoGoldenVectorTest`, and `SyncMergeAndCoordinatorTest` verified AEAD tag & canonical hash tamper quarantine with zero corruption of healthy ledger state. |
| 23 | Significant cross-device clock skew preserves deterministic settlement | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified clock-free `IntradayOrdering` determinism. |
| 24 | Restoring older checkpoint then re-syncing causes zero duplicates & keeps history | **PASS** | `desktop/tests/sync/checkpoint-and-pruning.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified ACK-gated pruning, zero duplicate replay, and full Time Machine integrity. |
| 25 | Identical inputs yield 100% identical Desktop & Android totals/positions/returns | **PASS** | Cross-platform golden vectors (`shared/golden-vectors/financial-golden-vectors.json` & `sync-crypto-golden-vectors.json`) passed identically in Desktop Vitest and Android `FinancialGoldenVectorTest` + `SyncCryptoGoldenVectorTest`. |
| 26 | Privacy Mask across all views, modals, inputs, widgets & notifications (`8362517`) | **PASS** | Live Desktop verification (`0` leaks across 6 views, `TransactionModal` `MaskedNumberInput`, LockScreen), Android `SecurityAndPrivacyCanaryTest` + `GildstepComposeUiTest` (`3/3` PASS) + live Privacy Eye (`canaryLeak=False`, `••••••`) + `adb logcat` (`0` hits for `8362517`). |
| 27 | Bilingual `zh-CN` & `en` end-to-end zero jargon, zero forbidden terms, zero raw placeholders | **PASS** | `node scripts/check-clean-room.mjs` (`0` violations), Desktop `tests/i18n/*` + `6d30331` everyday copy polish + live DOM scan (`0` jargon hits, `0` Emoji UI icons), and Android localized screens verified live on AVD. |

---

## 4. 20 Ordinary-User Acceptance Scenarios Matrix (`T01–T20`)

Cross-referenced against [docs/user-qa-matrix.md](user-qa-matrix.md):

| ID | Scenario | Status | Verification Evidence |
| :---: | :--- | :---: | :--- |
| **T01** | Zero-Demo Cold Start & Unmasked Default | **PASS** | Clean-install Desktop (`996–1,228 ms`, `Asia/Shanghai`, `defaultUnmasked=true`) and Android R8 APK (`652–828 ms`, unmasked default, non-black OS `screencap`, preferences persisted across restart). |
| **T02** | Navigation Ergonomics & Android Predictive Back | **PASS** | Desktop expanded labeled sidebar + slim 5-item TitleBar (`32–48 ms` route switch); Android Onboarding 2→1 back, Market Hub left-edge predictive back swipe (`input swipe 8 1200 480 1200 220`), and root-only exit verified live on AVD. |
| **T03** | Multi-Account Lifecycle & Real Tracking Modes | **PASS** | Desktop `portfolioRepo` & Android `AccountRepository` + `WaveABCSprintRegressionTest` verified `balance_only`, `holdings_snapshot`, `transactions_full` persistence, archive/restore, and snapshot XIRR guard. |
| **T04** | Live Symbol & Fund Auto-Match Search | **PASS** | Desktop (`14–36 ms` `gzmt -> 600519 贵州茅台`) and Android Quick Record (`gzmt -> 贵州茅台 (600519) · CN_A · CNY · Fast`) verified instant local catalog + pinyin match, `920xxx -> BJ`, and `allowOnlineSymbolSearch=false` network isolation. |
| **T05** | First-Class Opening Position (`OPENING_POSITION`) | **PASS** | Verified live on both Desktop (`TransactionModal` quick mode `录入已有持仓`) and Android (`Opening Holding` + live reference price prefill + auto-account creation) with `¥0.00` cash deduction. |
| **T06** | Regular Buy / Sell, Oversell Guard & Mode Isolation | **PASS** | Verified mode field reset, submission mutex, exact `12.34` (`PRICE_SCALE=1e6`) & `JPY`/`KRW` precision, and per-account oversell protection in Desktop Vitest (`1,269/1,269`) and Android unit tests (`81/81`). |
| **T07** | Historical Backfill & Atomic `as_of_date` Overlap Calibration | **PASS** | Verified single-SQLite-transaction overlap calibration delta preview & exact final share reconciliation in Desktop `overlapCalibration` & Android `WaveABCSprintRegressionTest`. |
| **T08** | OTC / QDII Fund 15:00 Cutoff & Pending Confirmation | **PASS** | Verified `15:00前 / 15:00后` cutoff guidance, pending confirmation isolation (`pendingConfirmation`), and official NAV confirmation flow in Desktop & Android tests. |
| **T09** | Multi-Session QDII Reference Estimate & Deviation Review | **PASS** | Verified `盘中参考` / `收盘估算` / `夜盘参考` display, deviation tracking, and strict isolation from official SQLite ledger balances, TWR, and XIRR (`MarketQuoteAndFxRedlinesTest` + Desktop QDII estimate tests). |
| **T10** | Paste Sanitization & Zero 100× Amount Bug | **PASS** | Verified `"入金100元"` -> exact `10_000L` (`¥100.00`, never `¥10,000.00`), NBSP/currency symbol stripping, >6dp price & fractional JPY/KRW rejection with zero echoed digits in `WaveABCSprintRegressionTest` and Desktop `money.test.ts`. |
| **T11** | Broker CSV & Multi-Screenshot Offline OCR Import | **PASS** | Verified atomic missing account/asset creation, diff preview, duplicate import guard, and bundled zero-GMS offline OCR (`16 KB` aligned `.so`) across Desktop & Android test suites. |
| **T12** | Atomic Two-Leg Internal Transfer & Coupled Reversal | **PASS** | Verified shared `batchId` atomic two-leg transfers and coupled single-transaction reversal of either leg restoring exact balances in `WaveABCSprintRegressionTest` and Desktop ledger/sync tests. |
| **T13** | Zero Phantom Loss on Missing Price & Zero `1:1` FX Fallback | **PASS** | Verified live on Desktop (`BUY 920001.BJ` @ `¥1,234` with no quote -> `¥0.00` P&L + `估值不完整`, zero `-¥1,234` phantom loss) and Android `FinancialGoldenVectorTest` (zero `1:1` FX fallback). |
| **T14** | Deposits Never Count as Returns & Calendar/Attribution Parity | **PASS** | Verified `¥8,362,517` + `¥50,000` cash deposits yield `¥0.00` return impact while reconciling Today P&L, Monthly Calendar, and Annual Attribution Waterfall across scopes. |
| **T15** | Itemized Real Investable Cash & 11-Item Data Health Repairs | **PASS** | Verified live itemized `True Investable Cash` (`Liquid Cash`, `30d Bills`, `Card Debt`) on Android Overview and all 11 actionable Data Health checks on Desktop & Android. |
| **T16** | Fund Top-10 Disclosures, QoQ Diff, Look-Through & Overlap | **PASS** | Verified Top-10 holdings QoQ tags, recursive look-through without net-worth double counting, `sum(min(wA, wB))` Overlap Matrix, and theme/company fund discovery across Desktop & Android Wave C suites. |
| **T17** | QDII Quota Board, Heatmap, Index Drawdown, Calendar & DCA Backtest | **PASS** | Visually inspected live on Desktop (`desktop_v2_wavec_market.png`: `QDII 申购额度与限购看板` flagging held `270042` + `DcaBacktestPanel` + `PortfolioHeatmapPanel` + `.ics` calendar) and Android (`avd_v2_market_hub_wavec.png`: 5 exchange sessions, 2dp major indices + 52W drawdown, QDII/Overlap/13F tabs). |
| **T18** | Live Normal-UI Desktop ↔ Android Bidirectional Sync & Restart | **PASS** | Live R8 APK ↔ Desktop normal-UI `PortfolioRepository` + `SyncOutboxWriter` roundtrip verified (`SAS 088904`, `Sync 1` pull `Qty 100 · Avg ¥12.34` + live BSE quote, `Sync 2` push `DEPOSIT 8362517` -> Desktop `cash_entries = 841,251,700` minor `¥8,412,517.00`), Android cold restart (`652 ms`), and Desktop cold DB reopen (`normal-ui-sync-roundtrip.test.ts` 2/2 PASS). |
| **T19** | Privacy Canary `8362517`, Opt-In `FLAG_SECURE` & Fail-Closed Recovery | **PASS** | Verified `8362517` **0 leaks** across all 6 Desktop views, Android live Privacy Eye (`••••••`, `canaryLeak=False`), `GildstepComposeUiTest` (`3/3` PASS), opt-in `FLAG_SECURE`, Fail-Closed Keystore/biometric lock, and orphan-WAL Read-Only Recovery. |
| **T20** | Calm Aesthetics, 5 Themes, Accessibility, Bilingual & Clean-Room Hygiene | **PASS** | Verified all 5 K2 themes (`>= 4.5:1`), `tabular-nums`, zero Emoji UI icons, Android `fontScale=1.3` + TalkBack merged semantics, `zh-CN`/`en` zero jargon, `check-clean-room.mjs` (`0` violations), `verify-icons.mjs` PASS, and `check-apk-16kb.py` (`0` failures). |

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
