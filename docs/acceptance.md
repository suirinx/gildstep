# Gildstep (星阶) v1.0.0 — L3 Pre-Delivery Acceptance Receipt

- **Product**: 星阶 · Gildstep (`io.github.suirinx.gildstep`)
- **Version**: `1.0.0`
- **Verified Commit SHA**: `3b63bf5` (source tip prior to recording this receipt)
- **Verification Level**: **L3 Full Multi-Platform Release & Live Cross-Device Acceptance**
- **Verification Date**: `2026-12-16`
- **Verdict**: **PASS (27 / 27 Non-Bypassable Acceptance Gates + 7 / 7 Chaos Invariants)**

---

## 1. Release Artifacts & Integrity (`SHA256SUMS.txt`)

All release artifacts were built cleanly on the verified commit tree and hashed directly from disk. Checksums match [SHA256SUMS.txt](../SHA256SUMS.txt).

| Artifact | Platform | Size (Bytes) | SHA-256 |
| :--- | :--- | ---: | :--- |
| `desktop/release/Gildstep-Setup-1.0.0.exe` | Windows x64 Installer (NSIS) | `115,051,221` | `705db5dacc54534fcd85240f012e6dd97f7a922bea62350d73478cbc7e758b77` |
| `desktop/release/Gildstep-1.0.0-portable.exe` | Windows x64 Portable | `104,280,119` | `03e760d89e402d03fd37734f24ce3e0a829de3b55023af3918af945dab3eff81` |
| `android/app/build/outputs/apk/release/app-release.apk` | Android Universal Release APK (R8) | `48,726,098` | `129125a2a38df8b385ec9e6e83ac7de959abf982427c1a052f00c2161a6f09ac` |

---

## 2. Independent Verification Summary

### 2.1 Static, Brand & Binary Alignment Checks
- **Clean-Room & Secret Hygiene** (`node scripts/check-clean-room.mjs`): **PASS** (`707` files scanned, `0` violations).
- **K2 Brand & Icon Pipeline** (`node scripts/verify-icons.mjs`): **PASS** (1024px SVG master, 9-size Windows `.ico` `[16,20,24,32,40,48,64,128,256]`, 512px PNG, Android 66dp-safe Adaptive/Monochrome XMLs, 10 WebP mipmaps).
- **Android 16 KB ELF Alignment** (`python scripts/check-apk-16kb.py android/app/build/outputs/apk/release/app-release.apk`): **PASS** (`8/8` ELF64 `.so` libraries aligned `>= 16384` bytes and stored uncompressed; `0` failures).

### 2.2 Desktop (Windows x64 — Electron `45.7.0`, Node `24.23.0`)
- **TypeScript Strict Typecheck** (`npm --prefix desktop run typecheck`): **PASS** (`0` errors across `tsconfig.node.json` and `tsconfig.web.json`).
- **Unit, Integration & Chaos Suite** (`npm --prefix desktop test`): **PASS** (`139/139` test files, `1,235/1,235` tests passed, `0` skipped, `0` failed), including `desktop/tests/chaos/sync-chaos-10k.test.ts` (**10,000** randomized out-of-order multi-transport scenarios with **0** invariant violations).
- **Agent Stream Evaluation Suite** (`npm --prefix desktop run test:eval`): **PASS** (`11/11` tests passed).
- **Packaged Fused Smoke Test** (`npm --prefix desktop run smoke:packaged`): **PASS** (`durationMs=575`, `isPackaged=true`, `sqlite=true`, `wal=true`, `vacuumInto=true`, `schemaStartup=true`, `asarBytes=7906963`, `workerBytes=1037587`).
- **Packaged Business E2E Suite** (`npm --prefix desktop run test:e2e:packaged`): **PASS** (`journeys=5/5`, `pageErrors=0`, `durationMs=6763`).
- **Live Desktop Performance & UI Audit**:
  - Cold start to interactive Onboarding Wizard: **`730 ms` – `791 ms`** (target `<= 2000 ms`).
  - Idle Private Working Set across all 4 packaged `Gildstep.exe` processes: **`204.2 MB`** (`84.5 + 65.1 + 8.0 + 46.6 MB`; target `< 450 MB`).
  - Live scannable ISO/IEC 18004 QR SVG (`gildstep://pair/v1?p=...`), Copy Pairing Link, live SAS polling, Pro Mode toggle ON/OFF, bilingual `zh-CN` / `en`, PIN Lock/Unlock with K2 LockScreen mark, and `8362517` privacy canary verified with `0` console/page errors and `0` leaks.

### 2.3 Android (Native Kotlin + Jetpack Compose + Material 3, API 26–35)
- **JVM Unit Tests** (`gradlew :app:testDebugUnitTest --rerun-tasks --no-daemon`): **PASS** (`9/9` suites, `62/62` tests passed, `0` failures; includes `FinancialGoldenVectorTest.crossCurrencyHoldingUnderUsdWithNoFxNeverFabricatesOneToOne`).
- **Android Lint** (`gradlew lintDebug --no-daemon`): **PASS** (`0` errors).
- **Instrumented Compose UI Tests on Pixel 6 API 35 AVD** (`gradlew connectedDebugAndroidTest --no-daemon`): **PASS** (`3/3` tests passed on `studio_pixel6_api35(AVD) - 15`, covering zero-demo onboarding, 5 labeled bottom tabs, `8362517` privacy canary, and `fontScale=1.3`).
- **Live R8 Release APK Verification on Pixel 6 API 35 AVD**:
  - Clean cold start (`am start -W`): **`1,159 ms` – `1,753 ms`** (target `<= 2,500 ms`).
  - `FLAG_SECURE` verified live via SurfaceFlinger blackout capture + `setRecentsScreenshotEnabled(false)` on API 33+.
  - `font_scale=1.3` visually verified across Overview and Quick Record with zero clipping or overlap.
  - `adb logcat` privacy canary (`8362517`) & passphrase scan: **`0` hits**.

### 2.4 Live Cross-Device Interop (Desktop TS `SyncHttpServer` <-> Android R8 Release APK)
Executed live over HTTP (`10.0.2.2:19421` -> Windows host `127.0.0.1:19421`) between Desktop's real TypeScript `SyncHttpServer` and Android's R8 Release APK on Pixel 6 API 35 AVD:
1. **Zero-Secret QR + 6-Digit SAS Pairing**: Pasted live Desktop `gildstep://pair/v1?p=...` URI into Android QR Scanner; both devices independently derived identical 6-digit SAS **`852 827` == `852827`** over Ed25519 + X25519 + HKDF-SHA256; after confirmation, Android decrypted `VaultBootstrapPayload`, adopted Desktop's `ledgerId` (`b3ac08f7...`), wrapped `vault_key_ring` via Android Keystore, and pinned Desktop's Ed25519 key in `trusted_devices`.
2. **Desktop -> Android Pull & Materialization**: Android executed permanent-session `/v1/handshake` -> `/v1/sync/summary` -> `/v1/sync/pull` -> `/v1/sync/ack` (`GSOP1` AES-256-GCM + gzip + HMAC-SHA256), verified Desktop's Ed25519 signatures and canonical SHA-256 hashes, and materialized `920001` (`Qty 100 · Avg ¥12.34`), `¥150,000` (JPY 0-decimal), and `₩2,500,000` (KRW 0-decimal) directly onto Android's Holdings and Ledger screens.
3. **Android -> Desktop Reverse Push**: Recorded `DEPOSIT 8362517.00 CNY` locally on Android (`Pending local changes: 1`), pushed real Ed25519-signed `GSOP1` wire JSON to Desktop -> Desktop decrypted, validated canonical SHA-256 hash & Ed25519 signature, ingested `grossAmount: "8362517.00"` (`totalOpsOnDesktop: 5`, `remoteOpsReceivedCount: 1`), and Android cleared `Pending local changes: 0` only after confirming Desktop's `serverReceivedVector`.
4. **Device Revocation & Key Epoch Rotation**: Desktop issued passphrase-authorized `EpochRotationBundle` (`activeKeyEpoch: 1 -> 2`, Android marked `revoked`, sessions invalidated); Android's next sync was immediately rejected with `Device is revoked or not paired` (`403 DEVICE_REVOKED`).

---

## 3. 27 Non-Bypassable Acceptance Gates Matrix

| # | Acceptance Gate | Status | Concrete Evidence |
| :---: | :--- | :---: | :--- |
| 01 | Windows clean install: zero demo data | **PASS** | `desktop/tests/main/zero-demo-and-recovery.test.ts`, `desktop/scripts/e2e-packaged-electron.mjs`, and live Electron clean boot verified `0` accounts, `0` assets, `0` demo banners, and 3-step `OnboardingWizard`. |
| 02 | Android clean install: zero demo data | **PASS** | `android/app/src/androidTest/kotlin/io/github/suirinx/gildstep/GildstepComposeUiTest.kt` and live R8 APK clean install on Pixel 6 API 35 AVD verified `0` seeded accounts/assets and 3-step onboarding. |
| 03 | Standalone Android 1-month daily use (zero PC setup/approval) | **PASS** | `DatabaseDurabilityAndRecoveryTest` (30-day standalone lifecycle without PC) and live AVD onboarding + account creation + local Ed25519/GSOP1 writes. |
| 04 | Android offline 100 consecutive transactions persisted | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified 100/100 offline transactions persisted with WAL durability and zero loss. |
| 05 | Android mid-write crash/kill durability | **PASS** | `DatabaseDurabilityAndRecoveryTest` verified committed edits survive process kill and uncommitted writes roll back atomically via SQLite WAL. |
| 06 | Same operation delivered via 3 transports booked once | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified strict `operationId` idempotency across multiple transports. |
| 07 | Independent valid writes on both devices auto-merge | **PASS** | `SyncMergeAndCoordinatorTest`, `desktop/tests/sync/merge-14-conflicts.test.ts`, and live Desktop <-> Android bidirectional sync verified automatic non-conflicting merge with zero manual approval. |
| 08 | Concurrent economic edits trigger plain-language conflict | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified `concurrent_economic_edit` quarantine and 1-click conflict resolution. |
| 09 | Concurrent offline oversell preserves ops with zero negative position | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified `concurrent_oversell` position-bucket quarantine + deterministic baseline rollback (never clamped to 0). |
| 10 | Dual concurrent reversals apply economic reversal once | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts` and `SyncMergeAndCoordinatorTest` verified idempotent single-effect dual reversal with `0` spurious conflicts. |
| 11 | Mid-sync disconnect on internal transfer produces zero one-sided leg | **PASS** | `LedgerRepository.recordAtomicTransfer` single-SQLite-tx + atomic `batchId`/`batchSize` staging verified in `DatabaseDurabilityAndRecoveryTest`, `SyncMergeAndCoordinatorTest`, and `desktop/tests/sync/merge-14-conflicts.test.ts`. |
| 12 | All FX providers down never fabricates `1:1` rate | **PASS** | `MarketQuoteAndFxRedlinesTest`, `FinancialGoldenVectorTest.crossCurrencyHoldingUnderUsdWithNoFxNeverFabricatesOneToOne` (100 × ¥12.34 CNY under USD base with empty FX -> `missingFx=true`, `costBasisBaseMinor=null`, `marketValueBaseMinor=null`, `HoldingsViewModel.computeGroupSubtotalBaseMinor() == null`, renders `--` / `FX Pending`, NEVER `$1,234.00`), and Desktop `money.test.ts` / `ipc-router.test.ts`. |
| 13 | Unconfirmed CN OTC fund NAV shows Pending or last official NAV | **PASS** | `MarketQuoteAndFxRedlinesTest` and `desktop/tests/main/v140-broker-sync-service.test.ts` / fund NAV logic verified zero unconfirmed intraday estimate overwrite. |
| 14 | Exact unit price `12.34` round-trips identically across devices | **PASS** | `FinancialGoldenVectorTest`, `desktop/tests/engine/money.test.ts`, and live Desktop -> Android sync of `920001` (`Qty 100 · Avg ¥12.34`) verified zero float drift. |
| 15 | JPY & KRW 0-decimal transactions round-trip with zero scale shift | **PASS** | `FinancialGoldenVectorTest`, `desktop/tests/engine/money.test.ts`, and live Desktop -> Android sync verified exact `¥150,000` (JPY) and `₩2,500,000` (KRW). |
| 16 | Lost device revoked via Recovery Passphrase + `keyEpoch+1` | **PASS** | `desktop/tests/sync/crypto-and-revocation.test.ts`, `desktop/tests/sync/http-7-endpoints-and-pairing.test.ts`, `SyncCryptoGoldenVectorTest`, and live AVD revocation test (`activeKeyEpoch 1 -> 2`, Android rejected `403 DEVICE_REVOKED`, historical ops intact). |
| 17 | Google Drive offline / quota error keeps local vault & outbox intact | **PASS** | `desktop/tests/sync/transports-and-coordinator.test.ts` and `SyncTransportsMockWebServerTest` verified local vault continuity and pending outbox preservation on 429/5xx/offline. |
| 18 | Zero-GMS Android support (core, offline OCR, non-GMS sync) | **PASS** | `android/app/build.gradle.kts` bundles zero GMS play-services deps; CameraX + ZXing QR, bundled ML Kit text recognition, and Tailscale/LAN/WebDAV/SAF sync verified on Android. |
| 19 | Tailscale disconnect maintains offline vault without blocking | **PASS** | `desktop/tests/sync/transports-and-coordinator.test.ts`, `desktop/tests/main/sync-runtime-ipc.test.ts`, and `SyncTransportsMockWebServerTest` verified graceful offline operation on Tailscale drop. |
| 20 | Corrupted local DB enters Read-Only Recovery keeping original + WAL/SHM | **PASS** | `desktop/tests/main/zero-demo-and-recovery.test.ts`, `desktop/tests/main/ipc-router.test.ts`, and `DatabaseDurabilityAndRecoveryTest` verified read-only recovery screen and immutable preservation of original DB/WAL/SHM. |
| 21 | Keystore / key unavailability enforces Fail-Closed lock | **PASS** | `SecurityAndPrivacyCanaryTest` (Android), `desktop/tests/main/security.test.ts`, and `desktop/tests/main/sync-runtime-ipc.test.ts` verified fail-closed biometric/Keystore/sync/OAuth lockdown and recovery routing. |
| 22 | Corrupted or tampered sync ciphertext quarantined with zero ledger pollution | **PASS** | `desktop/tests/sync/crypto-and-revocation.test.ts`, `desktop/tests/sync/merge-14-conflicts.test.ts`, `SyncCryptoGoldenVectorTest`, and `SyncMergeAndCoordinatorTest` verified AEAD tag & canonical hash tamper quarantine with zero corruption of healthy ledger state. |
| 23 | Significant cross-device clock skew preserves deterministic settlement | **PASS** | `desktop/tests/sync/merge-14-conflicts.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified clock-free `IntradayOrdering` determinism. |
| 24 | Restoring older checkpoint then re-syncing causes zero duplicates & keeps history | **PASS** | `desktop/tests/sync/checkpoint-and-pruning.test.ts`, `desktop/tests/chaos/sync-chaos-10k.test.ts`, and `SyncMergeAndCoordinatorTest` verified ACK-gated pruning, zero duplicate replay, and full Time Machine integrity. |
| 25 | Identical inputs yield 100% identical Desktop & Android totals/positions/returns | **PASS** | Cross-platform golden vectors (`shared/golden-vectors/financial-golden-vectors.json` & `sync-crypto-golden-vectors.json`) passed identically in Desktop Vitest and Android `FinancialGoldenVectorTest` + `SyncCryptoGoldenVectorTest`. |
| 26 | Privacy Mask across all views, modals, inputs, widgets & notifications (`8362517`) | **PASS** | Live Desktop verification (`0` leaks across 6 views, `TransactionModal` `MaskedNumberInput`, LockScreen), Android `SecurityAndPrivacyCanaryTest` + `GildstepComposeUiTest` + live `FLAG_SECURE` + `adb logcat` (`0` hits for `8362517`). |
| 27 | Bilingual `zh-CN` & `en` end-to-end zero jargon, zero forbidden terms, zero raw placeholders | **PASS** | `node scripts/check-clean-room.mjs` (`0` violations), Desktop `tests/i18n/*` + live bilingual DOM scan (`0` jargon hits, `0` Emoji UI icons), and Android localized screens verified live on AVD (`en-US` and `zh-CN`). |

---

## 4. 7 Chaos Invariants (`10,000` Randomized Dual-Device Scenarios)

Executed in [desktop/tests/chaos/sync-chaos-10k.test.ts](../desktop/tests/chaos/sync-chaos-10k.test.ts) (`2,142 ms`, **10,000 / 10,000 PASS**):
1. Identical effective operation sets across both devices: **PASS**
2. Identical per-bucket holding quantities: **PASS**
3. Identical per-bucket cash entries & balances: **PASS**
4. Identical realized P&L: **PASS**
5. Identical conflict sets & bucket quarantines: **PASS**
6. Zero duplicate ledger bookings across multi-transport redelivery: **PASS**
7. Zero silent data loss across out-of-order delivery, disconnects & checkpoints: **PASS**
