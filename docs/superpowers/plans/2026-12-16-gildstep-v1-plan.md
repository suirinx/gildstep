# 星阶 · Gildstep v1.0.0 Implementation Plan

> **For agentic workers:** Executed via `/swarm` multi-agent parallel orchestration with strict disjoint file ownership (`infra-brand`, `core-sync`, `android-app`, `desktop-app`, `verifier`). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and locally L3-verify **星阶 · Gildstep v1.0.0** as a clean standalone repo (`<repo-root>`) with K2 brand icons, zero-demo onboarding, everyday-first 5-tab Desktop + full-featured offline Android apps (with zero-GMS offline OCR & broker CSV presets), and a peer-to-peer Operation Log v1 sync engine across 5 transports (Google Drive, Tailscale, LAN, WebDAV, SAF Folder) — stopping cleanly before public GitHub push & old repo privatization.

**Architecture:** Clean-room fork/refactor from read-only reference `<prior-reference-repo>` into a fresh single-root git repo `apps/gildstep` (`schemaVersion = 1`, `syncProtocolVersion = 1`, `rulesVersion = 1`). Four strict dependency layers separate pure deterministic fixed-scale finance (`BigInt`/`BigInteger`), transport-agnostic Operation Log v1 sync + 14-case bucket-scoped conflict engine, 6 isolated `NetworkPolicy` silos + 5 `SyncTransport` adapters, and thin Desktop (Electron 45 / React 19 / `node:sqlite`) & Android (Kotlin 2.3.20 / Compose / `SQLiteOpenHelper` WAL) UIs.

**Tech Stack:** Electron 45.7 + React 19 + TypeScript 5.8 + Tailwind 4 + `node:sqlite` + Vitest 5 + Playwright; Android AGP 9.0.1 + Kotlin 2.3.20 + Jetpack Compose BOM 2026.03.01 + Material 3 + `SQLiteOpenHelper` WAL + OkHttp 4.12 + BouncyCastle 1.79 + CameraX 1.4.2 + ZXing 3.5.3 + bundled zero-GMS ML Kit Chinese OCR (`16.0.1` or verified 16KB-aligned offline OCR) + WorkManager + Glance.

**Spec:** [gildstep_v1_design.md](../specs/2026-12-16-gildstep-v1-design.md) (mirrored into `apps/gildstep/docs/superpowers/specs/2026-12-16-gildstep-v1-design.md` in Task 1).

## Global Constraints

- **Brand & IDs**: Chinese `星阶`, English `Gildstep`, GitHub `suirinx/gildstep`, Desktop `appId` & Android `applicationId`/`namespace` = `io.github.suirinx.gildstep`, Desktop data root `%APPDATA%\Gildstep\data\gildstep.db`, Android DBs `gildstep_ledger.db` + `gildstep_market_cache.db`, Android `versionCode = 10000`, `versionName = "1.0.0"`, `minSdk = 26`, `targetSdk = 35`, `compileSdk = 36`.
- **Single-Source Versions**: `schemaVersion = 1`, `syncProtocolVersion = 1`, `rulesVersion = 1`, backup ext `.gsbackup` (magic `GSBACKUP`), op packet `.gsop` (magic `GSOP1`).
- **Fixed-Scale Math**: `QTY_SCALE = 1e8`, `PRICE_SCALE = 1e6`, `FX_SCALE = 1e6`, `BPS_SCALE = 1e4`, `Half-Even` rounding via `BigInt`/`BigInteger`, 0-decimal `JPY`/`KRW`, canonical decimal strings on wire, `920xxx -> BJ` everywhere, zero `1:1` FX fallback, zero look-ahead bias (`firstAvailableAt`).
- **Clean-Room & Privacy Redlines**: Zero `prior-baseline` / `旧基线` / `.legacy-backup` / `.legacy-draft` / competitor names / internal codenames / secrets / `.db` / `.keystore` in `apps/gildstep`; zero legacy release-policy references anywhere; zero Emoji UI icons; contrast `>= 4.5:1`; `tabular-nums`; Privacy Blur canary `8362517` zero leak across UI/modals/inputs/validation errors/widgets/notifications/logs; Android `FLAG_SECURE` + `allowBackup="false"` + `dataExtractionRules`.
- **Verification Environment**: Windows PowerShell 5.1 host; Android AVD at `ANDROID_AVD_HOME=<ANDROID_AVD_HOME>` (Pixel 6 API 35); **HARD STOP before any `git push` to public GitHub or making `<prior-archive-repo>` private**.

## Review Focus

1. **Orphan `-wal`/`-shm`/unrecognized file without main DB on cold start**: Must trigger isolated-copy Read-Only Recovery, never first-run 3-step onboarding (pinned in Tasks 6 & 17).
2. **Revoked/lost device replaying old `GSOP1` or forging `DEVICE_REVOKE` on passive cloud stores**: Must be rejected because revocation requires `AdminRevocationKey` derived from Recovery Passphrase and surviving devices reject revoked `actorId`s (pinned in Tasks 5 & 11).
3. **Two-legged cross-currency transfer interrupted mid-sync across multiple transports**: `batchId` atomic staging must hold single arrived leg in `Pending` with zero half-legged cash distortion until companion leg arrives (pinned in Tasks 11 & 16).
4. **Historical BUY backfilled on/before an existing `as_of_date` opening holding snapshot**: Must detect overlap, show exact delta calibration preview before commit, and never double-count shares across Desktop or Android (pinned in Tasks 7 & 17).
5. **App lock triggered mid-OCR/AI/sync or formatted currency paste (`"¥1,234.56\u00A0"`) into JPY/KRW field under Privacy Blur**: Sensitive AI/OCR immediately aborts on lock, paste sanitizer strips formatting & rejects decimals on JPY/KRW with zero-digit-leak copy, and canary `8362517` never leaks (pinned in Tasks 8, 10 & 19).

---

## File Ownership Map (Swarm Disjoint Boundaries)

| Worker | Owned Paths inside `<repo-root>` | Must NOT Edit |
| :--- | :--- | :--- |
| **`infra-brand`** | Repo init/rebrand scaffold, root docs/configs, `.github/`, `scripts/`, `desktop/scripts/generate-icon.mjs`, `desktop/resources/icon.*`, `android/app/src/main/res/{drawable,mipmap-*}` | `desktop/src/main/services/sync/*`, `android/app/src/main/kotlin/*`, `desktop/src/renderer/*` (after Phase 0 baseline scrub) |
| **`core-sync`** | `docs/{financial-golden-vectors.json,sync-protocol-v1.md,schema-v1.sql}`, `desktop/src/shared/{engine,types,schemas}/*`, `desktop/src/main/services/sync/*`, `desktop/tests/{engine,sync,chaos}/*` | `android/`, `desktop/src/renderer/*` |
| **`android-app`** | `android/**` (excluding launcher icon drawables/mipmaps owned by `infra-brand`) | `desktop/`, root `.github/` |
| **`desktop-app`** | `desktop/src/renderer/**`, `desktop/src/main/{index.ts,db/**,ipc/**,security/**,window/**,services/{quotes,backup,ocr,agent,mcp,updateCheckService.ts,scheduler.ts}}`, `desktop/src/preload/**`, `desktop/tests/{main,renderer}/**` | `android/`, `desktop/src/main/services/sync/**` (consumes `SyncCoordinator` interface) |
| **`verifier`** | Read-only across entire `apps/gildstep` + writes verification evidence to `docs/acceptance.md` & `SHA256SUMS.txt` at L3 gate | Never edits source code; reports failures to owning worker on the board |

---

## Phase 0: Clean Repo Bootstrap, K2 Icon Master & High-Risk Verification (`infra-brand`)

### Task 1: Bootstrap Clean `apps/gildstep` Repo, Clean-Room Guard & 16KB ELF Script

**Files:**
- Create: `<repo-root>\` (fresh `git init -b main`)
- Create: `scripts/check-clean-room.mjs`
- Create: `scripts/check-apk-16kb.py`
- Create: `docs/superpowers/specs/2026-12-16-gildstep-v1-design.md`, `docs/superpowers/plans/2026-12-16-gildstep-v1-plan.md`
- Modify: `desktop/package.json`, `desktop/electron-builder.yml`, `desktop/src/main/appVersion.ts`, `desktop/src/main/services/updateCheckService.ts`, `android/app/build.gradle.kts`, `android/settings.gradle.kts`, `README.md`, `README.zh-CN.md`, `.github/workflows/{ci,release}.yml`
- Test: `scripts/check-clean-room.mjs`

**Interfaces:**
- Produces: Clean compilable `apps/gildstep` repo baseline with zero legacy brand names/competitor names/legacy-policy references; `node scripts/check-clean-room.mjs` exit 0; `python scripts/check-apk-16kb.py <apk>` verifies every `.so` ELF `PT_LOAD` `p_align >= 16384`.

- [ ] **Step 1: Initialize fresh repo & selective clean copy from `<prior-reference-repo>`**
  Copy source trees (`desktop/src`, `desktop/tests`, `desktop/scripts`, `desktop/resources`, `desktop/*.json`, `desktop/*.ts`, `desktop/*.yml`, `android/app`, `android/gradle`, `android/*.kts`, `android/gradlew*`, `plugin/`, `.github/`), excluding `.git`, `node_modules`, `desktop/out`, `desktop/release`, `android/.gradle`, `android/build`, `android/app/build`, `legacy-release-policy.md`, and legacy demo seeds/tests. Copy `gildstep_v1_design.md` & `gildstep_v1_plan.md` into `docs/superpowers/`.
- [ ] **Step 2: Global brand & package identifier migration**
  Rename all `prior-baseline` -> `Gildstep`, `prior-baseline` -> `gildstep`, `旧基线` -> `星阶`, `.legacy-backup` -> `.gsbackup`, `LEGACY_BACKUP` -> `GSBACKUP`, `io.github.suirinx.prior-baseline` -> `io.github.suirinx.gildstep`, `version` -> `1.0.0`, `versionCode` -> `10000`, `updateCheckService` repo -> `suirinx/gildstep`, storage root -> `%APPDATA%\Gildstep` (`data/gildstep.db`). Rename Android Kotlin package directory `io/github/<prior-archive-repo>` -> `io/github/suirinx/gildstep`. Strip any competitor names or legacy-policy references from docs/workflows/comments.
- [ ] **Step 3: Write `scripts/check-clean-room.mjs` & `scripts/check-apk-16kb.py`**
  `check-clean-room.mjs` recursively scans tracked files (excluding `node_modules`/binaries/Third-Party licenses) and fails on any occurrence of legacy brand names, `.legacy-backup`, `.legacy-draft`, competitor names, internal codenames, or secret patterns. `check-apk-16kb.py` unpacks APK `lib/arm64-v8a/*.so` & `lib/x86_64/*.so`, parses ELF64 program headers (`PT_LOAD`), and fails if any `p_align < 16384`.
- [ ] **Step 4: Install Desktop dependencies & verify clean baseline**
  Run `npm --prefix desktop ci` (or `npm install`) and `node scripts/check-clean-room.mjs`.
  Expected: `check-clean-room.mjs` exits 0 with zero violations.
- [ ] **Step 5: Commit initial Phase 0 scaffold**
  `git add -A && git commit -m "chore: initialize clean Gildstep v1.0.0 workspace"`

### Task 2: K2 Master Vector Icon (1024px SVG) + 9-Size Windows `.ico` + Android Adaptive/Monochrome Icons

**Files:**
- Create: `docs/assets/gildstep-k2-master.svg`
- Modify: `desktop/scripts/generate-icon.mjs`
- Create/Update: `desktop/resources/icon.ico`, `desktop/resources/icon.png`
- Create/Update: `android/app/src/main/res/drawable/{ic_launcher_background.xml,ic_launcher_foreground.xml,ic_launcher_monochrome.xml}` and `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher*.webp`
- Test: `scripts/verify-icons.mjs`

**Interfaces:**
- Produces: K2 exact vector geometry (matte pine-charcoal `#14191B` squircle + symmetric satin champagne-brass `#D6B872` open vault ring + sage-emerald `#75B89A` / warm-ivory `#F0EBDD` / brushed-brass `#D6B872` three stepped rounded bars + glowing emerald-gold 4-pointed star spark above the right bar), exported to Windows `.ico` with all 9 sizes (`16, 20, 24, 32, 40, 48, 64, 128, 256`) and Android Adaptive (`66dp` safe zone) + Monochrome + WebP mipmaps.

- [ ] **Step 1: Write `scripts/verify-icons.mjs` (failing test)**
  Asserts `desktop/resources/icon.ico` contains exact 9 directory entries (`16,20,24,32,40,48,64,128,256`), `icon.png` is 512×512 RGBA, `gildstep-k2-master.svg` is valid 1024×1024 SVG, and Android `ic_launcher_{background,foreground,monochrome}.xml` exist and stay within `66/108` safe zone.
- [ ] **Step 2: Author `docs/assets/gildstep-k2-master.svg` and upgrade `desktop/scripts/generate-icon.mjs`**
  Use K2 ([gildstep-k2-master.svg](../../assets/gildstep-k2-master.svg)) as visual blueprint; generate supersampled 9-size `.ico`, 512px PNG, Android VectorDrawables, and Android mipmap WebPs + generate a visual contrast proof sheet (`dark`, `light`, `gray`, `accent` backgrounds).
- [ ] **Step 3: Run `node desktop/scripts/generate-icon.mjs` and `node scripts/verify-icons.mjs`**
  Expected: All 9 ICO sizes and Android icon assertions PASS.
- [ ] **Step 4: Commit K2 brand icon assets**

---

## Phase 1: Unified Financial Kernel & Operation Log v1 Protocol (`core-sync`)

### Task 3: Cross-Language Financial Golden Vectors & `InstrumentIdentity` (`920xxx -> BJ`)

**Files:**
- Create: `docs/financial-golden-vectors.json`
- Modify: `desktop/src/shared/engine/money.ts`
- Modify: `desktop/src/shared/engine/instrumentIdentity.ts`
- Modify: `desktop/src/main/services/quotes/adapters.ts` (fix `920xxx -> BJ`)
- Test: `desktop/tests/engine/golden-vectors.test.ts`

**Interfaces:**
- Produces:
  - `docs/financial-golden-vectors.json`: canonical test cases for `PRICE_SCALE=1e6` (`12.34` round-trip), `QTY_SCALE=1e8`, `FX_SCALE=1e6`, `JPY`/`KRW` 0-decimal minor units, `Half-Even` rounding, `>6`-decimal price rejection with zero raw digits in error string, 8-field `InstrumentIdentity` (`920xxx -> BJ`, `CN_A`/`HK`/`US`/`JP`/`KR`/`GOLD_CN`/`GOLD_INTL`/`CRYPTO`/`CN_FUND`), intraday deterministic ordering (causal DAG -> optional `intradaySequence` -> `SPLIT > DEPOSIT/BUY > DIVIDEND > SELL/WITHDRAW > FEE` -> `operationHash ASC`), WAC cost basis, realized P&L, and oversell detection.
  - `compareIntradayOperations(a: CanonicalOp, b: CanonicalOp): number` in `desktop/src/shared/engine/ordering.ts`.

- [ ] **Step 1: Write `docs/financial-golden-vectors.json` and failing `golden-vectors.test.ts`**
- [ ] **Step 2: Fix `adapters.ts` (`920xxx` -> `BJ`), extend 8-field `InstrumentIdentity` (`assetType`, `providerSymbolMap`), add `desktop/src/shared/engine/ordering.ts`, and verify strict `>6` decimal rejection with zero-digit-leak localized error**
- [ ] **Step 3: Run `npm --prefix desktop test -- tests/engine/golden-vectors.test.ts`**
  Expected: PASS 100%.
- [ ] **Step 4: Commit**

### Task 4: Canonical `schemaVersion = 1` DDL & Eliminate Desktop P1-01 In-Place Mutations

**Files:**
- Create: `docs/schema-v1.sql`
- Modify: `desktop/src/main/db/schema.ts`, `desktop/src/main/db/migrations.ts`
- Modify: `desktop/src/shared/engine/ledger.ts`
- Modify: `desktop/src/main/db/repositories/portfolioRepo.ts`
- Test: `desktop/tests/engine/immutable-ledger-ops.test.ts`

**Interfaces:**
- Produces: Clean `schemaVersion = 1` schema including `accounts.default_tracking_mode`, `ledger_operations` (with `key_epoch`, `actor_id`, `actor_epoch`, `actor_seq`, `dependencies_json`, `hlc`, `batch_id`, `base_version`, `business_date`, `intraday_sequence`, `rules_version`, `previous_hash`, `operation_hash`), `ledger_events`, `position_entries`, `cash_entries`, `corporate_actions`, `holdings_snapshots` (mandatory `as_of_date`), `cash_checkpoints`, `reconciliation_locks`, `fund_disclosures`, `rebalance_targets`, `csv_import_presets`, `sync_outbox`, `sync_inbox`, `sync_cursors` (5 states), `sync_conflicts`, `trusted_devices`, `vault_key_ring`.
- Removes local `MAX+1` intraday assignment and in-place mutation of tags, transfers, and stock splits; replaces with immutable operations + `batchId` atomic transfers + `corporate_actions`.

- [ ] **Step 1: Write failing test `immutable-ledger-ops.test.ts`** (asserting transfer `batchId` atomicity, split via `corporate_actions` without mutating historical rows, deterministic intraday order without wall-clock or `MAX+1`, and `accounts.default_tracking_mode` persistence).
- [ ] **Step 2: Write `docs/schema-v1.sql` and update `schema.ts` / `migrations.ts` to fresh `schemaVersion = 1`**
- [ ] **Step 3: Refactor `ledger.ts` & `portfolioRepo.ts` to emit immutable operations and materialize projections deterministically**
- [ ] **Step 4: Run `npm --prefix desktop test -- tests/engine/immutable-ledger-ops.test.ts`** -> PASS.
- [ ] **Step 5: Commit**

### Task 5: Operation Log v1 Crypto Spec (`GSOP1` / `GSBACKUP`), Key Ring & Passphrase-Authorized Revocation

**Files:**
- Create: `docs/sync-protocol-v1.md`
- Create: `docs/sync-crypto-golden-vectors.json`
- Create: `desktop/src/main/services/sync/KeyManager.ts`
- Create: `desktop/src/main/services/sync/OperationValidator.ts`
- Test: `desktop/tests/sync/crypto-and-revocation.test.ts`

**Interfaces:**
- Produces:
  - `deriveSubkeys(masterKey: Uint8Array): { opEncKey, checkpointEncKey, backupEncKey, deviceMgmtSubkey }` (HKDF-SHA256)
  - `wrapMasterKeyWithPassphrase(masterKey, passphrase)` / `unwrapMasterKeyWithPassphrase(envelope, passphrase)` (`scrypt(16384,8,1,32)` + `AES-256-GCM`)
  - `encodeGsopPacket(header, plaintext, keyRing)` / `decodeGsopPacket(bytes, keyRing)` (`GSOP1` frame + full header AAD + `keyEpoch`)
  - `encodeGsbackupArchive` / `decodeGsbackupArchive` (`GSBACKUP` frame)
  - `issueDeviceRevocation(passphrase, revokedDeviceId, survivingDevices, keyRing)` -> derives `AdminRevocationKey` from passphrase, mints `keyEpoch + 1`, X25519-wraps new master key per surviving device (excluding revoked device), rejects forged revocations from revoked/non-admin keys (Review Focus #2!).

- [ ] **Step 1: Write failing tests in `crypto-and-revocation.test.ts`** (golden vector round-trip, zero plaintext metadata assertion, tampered AAD rejection, revoked device replay & forged counter-revocation rejection, historical `keyEpoch=1` readability after rotating to `keyEpoch=2`).
- [ ] **Step 2: Author `docs/sync-protocol-v1.md`, `docs/sync-crypto-golden-vectors.json`, `KeyManager.ts`, and `OperationValidator.ts`**
- [ ] **Step 3: Run `npm --prefix desktop test -- tests/sync/crypto-and-revocation.test.ts`** -> PASS.
- [ ] **Step 4: Commit**

---

## Phase 2: Full-Featured Offline Standalone Android App (`android-app`)

### Task 6: Android Local SQLite WAL (`gildstep_ledger.db` + `gildstep_market_cache.db`) & Fail-Closed Corruption Guard

**Files:**
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/data/database/{GildstepLedgerDbHelper.kt,MarketCacheDbHelper.kt,CorruptionRecoveryGuard.kt}`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/data/repositories/{AccountRepository.kt,LedgerRepository.kt,SyncStateRepository.kt,PreferencesRepository.kt}`
- Delete: `android/app/src/main/kotlin/io/github/suirinx/gildstep/domain/DemoProjectionFactory.kt`, `storage/LocalVaultStore.kt` (plaintext `vault-state.json` P0-02 eliminated!)
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/DatabaseDurabilityAndRecoveryTest.kt`

**Interfaces:**
- Consumes: `docs/schema-v1.sql`
- Produces: Atomic single-transaction economic writes (`writeOperationAndProject`), custom fail-closed `DatabaseErrorHandler` that NEVER deletes corrupted DBs, orphan `-wal`/`-shm` detection forcing Read-Only Recovery (Review Focus #1!), zero plaintext transaction files, 4 automatic local backup triggers.

- [ ] **Step 1: Write failing JUnit tests for 100 consecutive offline commits, simulated crash atomicity, corrupted DB read-only isolation, and orphan `-wal` file blocking onboarding**
- [ ] **Step 2: Implement `GildstepLedgerDbHelper`, `MarketCacheDbHelper`, `CorruptionRecoveryGuard`, and Repositories (all IO off main thread)**
- [ ] **Step 3: Run `./gradlew :app:testDebugUnitTest --tests "*DatabaseDurabilityAndRecoveryTest"`** -> PASS.
- [ ] **Step 4: Commit**

### Task 7: Android `MoneyMath.kt`, `InstrumentIdentity.kt`, `LedgerEngine.kt` (15 Independent Calculations) & Golden Vectors

**Files:**
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/domain/money/{MoneyMath.kt,InstrumentIdentity.kt}`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/domain/ledger/{LedgerEngine.kt,IntradayOrdering.kt,OverlapDetector.kt,ReturnsCalculator.kt,AttributionCalculator.kt,DataHealthEngine.kt}`
- Delete: `android/app/src/main/kotlin/io/github/suirinx/gildstep/domain/OptimisticProjectionMerger.kt` (P0-05 eliminated!)
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/FinancialGoldenVectorTest.kt`

**Interfaces:**
- Consumes: `docs/financial-golden-vectors.json`
- Produces: Exact parity with Desktop TS for all 15 calculations (holdings, cost basis, market value, realized/unrealized P&L, dividends/interest, fees/taxes, daily P&L, cash flows, Total Assets, Net Worth with `investment` vs `net_worth` isolation, True Investable Cash, PnL Calendar, TWR, XIRR when cash flows complete, Price+FX attribution), Point-in-Time historical replay, `OverlapDetector` (Review Focus #4!), and 11-item `DataHealthEngine`.

- [ ] **Step 1: Write `FinancialGoldenVectorTest.kt` loading `docs/financial-golden-vectors.json` (verifying `12.34` at `1e6`, `JPY`/`KRW` 0-decimal, `920xxx -> BJ`, oversell quarantine, overlap preview delta, and XIRR hiding under incomplete snapshot history)**
- [ ] **Step 2: Implement `MoneyMath`, `InstrumentIdentity`, `LedgerEngine`, `IntradayOrdering`, `OverlapDetector`, `ReturnsCalculator`, `AttributionCalculator`, `DataHealthEngine`**
- [ ] **Step 3: Run `./gradlew :app:testDebugUnitTest --tests "*FinancialGoldenVectorTest"`** -> PASS.
- [ ] **Step 4: Commit**

### Task 8: Android Fail-Closed Security Lock (Biometric + Mandatory PIN), Zero-Plaintext Privacy & Split ViewModels

**Files:**
- Modify: `android/app/src/main/kotlin/io/github/suirinx/gildstep/MainActivity.kt`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/security/{DeviceLockManager.kt,KeystoreVaultKeyWrapper.kt}`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/viewmodel/{OnboardingViewModel.kt,OverviewViewModel.kt,HoldingsViewModel.kt,LedgerViewModel.kt,ReturnsViewModel.kt,PlanViewModel.kt,QuickRecordViewModel.kt,ImportOcrViewModel.kt,SyncViewModel.kt,SettingsViewModel.kt}`
- Modify: `android/app/src/main/kotlin/io/github/suirinx/gildstep/widget/{GildstepGlanceWidget.kt,WidgetSnapshotStore.kt}`
- Delete: `LegacyMainViewModel.kt`
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/SecurityAndPrivacyCanaryTest.kt`

**Interfaces:**
- Produces: Strict Fail-Closed `DeviceLockManager` (`P0-04` + Gate #21: biometric exception/unavailable NEVER unlocks; local `scrypt` PIN fallback; Keystore failure keeps sync/OAuth/biometric locked; app lock immediately cancels active OCR/AI coroutines per Review Focus #5!), zero-demo `WidgetSnapshotStore` (zero amounts & zero sensitive memos, canary `8362517` verified).

- [ ] **Step 1: Write failing tests for Fail-Closed biometric exception, Keystore failure locking sync while allowing PIN offline read, immediate AI/OCR cancellation on lock, paste sanitization for JPY/KRW with zero-digit-leak error strings, and canary `8362517` absence across widget/notification/log outputs**
- [ ] **Step 2: Implement `DeviceLockManager`, `KeystoreVaultKeyWrapper`, updated `MainActivity` (`FLAG_SECURE`), `WidgetSnapshotStore`, and task-scoped ViewModels**
- [ ] **Step 3: Run `./gradlew :app:testDebugUnitTest --tests "*SecurityAndPrivacyCanaryTest"`** -> PASS.
- [ ] **Step 4: Commit**

### Task 9: Android Zero-Demo 3-Step Onboarding & 5-Tab Labeled Everyday Compose UI

**Files:**
- Create/Update: `android/app/src/main/kotlin/io/github/suirinx/gildstep/ui/{GildstepApp.kt,theme/GildstepTheme.kt}`
- Create/Update: `android/app/src/main/kotlin/io/github/suirinx/gildstep/ui/screens/{OnboardingScreen.kt,RecoveryScreen.kt,OverviewScreen.kt,HoldingsScreen.kt,AssetDetailScreen.kt,LedgerScreen.kt,ReturnsScreen.kt,PlanScreen.kt,QuickRecordSheet.kt,DataHealthScreen.kt,ConflictResolutionScreen.kt,SyncSettingsScreen.kt,SettingsScreen.kt}`
- Test: `android/app/src/androidTest/kotlin/io/github/suirinx/gildstep/GildstepComposeUiTest.kt`

**Interfaces:**
- Produces: K2 charcoal-champagne dark theme & warm ivory light theme; 3-step zero-demo onboarding (inline account creation, valuation timezone, task-oriented Step 3); 5-tab labeled bottom nav (`总览 · 持仓 · ＋ · 流水 · 收益`); Overview `投资资产 / 个人净资产` toggle + curve + `今日变化` + top sync badge; Holdings collapsible asset-class cards + Asset Detail (ETF lookthrough `fund_disclosures`, Time Machine date replay, alerts); Ledger compact 2-line cards (reversal inside detail overflow menu, zero giant dual buttons); Returns attribution waterfall + PnL calendar; top overflow for Plan (goals/DCA/obligations/advanced rebalance), 11-item Data Health Center, Sync, Settings; `imePadding()`, `>=48dp` targets, `fontScale=1.3–1.5`, TalkBack semantics, colorblind `+/-` indicators.

- [ ] **Step 1: Implement K2 theme + all Compose screens with state preservation across back/rotation/keyboard dismiss & bilingual zh-CN/en resources (zero jargon, zero Emoji icons)**
- [ ] **Step 2: Write Compose UI tests covering clean install zero-demo onboarding, inline account + trade creation, 5 labeled tabs, privacy blur canary `8362517`, and `fontScale=1.3` layout**
- [ ] **Step 3: Compile & run unit tests (`./gradlew :app:testDebugUnitTest :app:lintDebug`)** -> PASS.
- [ ] **Step 4: Commit**

### Task 10: Android Bundled Zero-GMS Offline OCR + Full Broker CSV Import Presets

**Files:**
- Modify: `android/gradle/libs.versions.toml`, `android/app/build.gradle.kts` (add bundled `com.google.mlkit:text-recognition-chinese:16.0.1` + lazy initializer; verify ELF 16 KB alignment via `scripts/check-apk-16kb.py` and switch/patch if any `.so` fails 16KB!)
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/domain/importer/{OcrEngine.kt,OcrBrokerParser.kt,CsvImportPresets.kt,CsvImportEngine.kt,ClipboardPasteParser.kt}`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/ui/screens/ImportAndOcrScreen.kt`
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/OfflineOcrAndBrokerCsvTest.kt`

**Interfaces:**
- Produces: Lazy-loaded zero-GMS offline Chinese/English OCR + optional BYOK/Ollama vision provider; full broker CSV/TSV preset parity with Desktop (`importPresets.ts` presets + custom `csv_import_presets` sync + clipboard paste + `.gsbackup` restore); every import path funnels into the same structured Quick Record confirmation form (Confirm-Once rule) with 4-layer deduplication.

- [ ] **Step 1: Write failing tests for broker CSV presets (A-share/HK/US/IBKR/Schwab/custom mapping), clipboard paste parsing, OCR text-to-trade extraction, and duplicate file/row hash detection**
- [ ] **Step 2: Add offline OCR dependency, implement `OcrEngine`, `OcrBrokerParser`, `CsvImportPresets`, `CsvImportEngine`, `ImportAndOcrScreen`**
- [ ] **Step 3: Build debug/release APK and run `python scripts/check-apk-16kb.py` + unit tests**
  Expected: All unit tests PASS and EVERY `.so` in APK passes `p_align >= 16384`.
- [ ] **Step 4: Commit**

---

## Phase 3: Peer-to-Peer Operation Log Sync Engine + LAN / WebDAV / SAF (`core-sync` & `android-app`)

### Task 11: Desktop 9-Module Sync Engine Refactor, 14-Case Merge/Conflict Engine & 7-Endpoint HTTP Server (`core-sync`)

**Files:**
- Delete: `desktop/src/main/services/sync/syncMirrorService.ts` (monolith replaced!)
- Create: `desktop/src/main/services/sync/{SyncCoordinator.ts,OperationStore.ts,MergeEngine.ts,ConflictResolver.ts,CheckpointService.ts,DeviceRegistry.ts,RecoveryService.ts,SyncTransport.ts,NetworkPolicies.ts,SyncHttpServer.ts}`
- Create: `desktop/src/main/services/sync/transports/{LanTransport.ts,WebDavTransport.ts,FolderTransport.ts}`
- Test: `desktop/tests/sync/{merge-14-conflicts.test.ts,http-7-endpoints-and-pairing.test.ts,transports-lan-webdav-folder.test.ts}`

**Interfaces:**
- Produces:
  - `SyncTransport`: `{ id, capabilities, connect(), discoverChanges(cursor), upload(objects), download(refs), publishProgress(progress), disconnect() }`
  - 6 isolated `NetworkPolicy` silos (`MarketQuotePolicy`, `MarketIntelPolicy`, `GoogleDrivePolicy`, `WebDavPolicy`, `LocalLanPolicy`, `TailscalePolicy`) — ZERO `0.0.0.0` wildcard binds!
  - All 14 conflict rules + bucket-scoped quarantine (`entityId`, `(accountId, instrumentId)`, `(accountId, currency)`) + 5-state cursors (`Received`, `Validated`, `Applied`, `Pending`, `Acknowledged`) + atomic `batchId` transfer staging (Review Focus #3!) + dual-non-empty vault safe adoption wizard (auto `.gsbackup` + CSV export before switching) + full-history compacted checkpoints + ACK-gated remote pruning.
  - 7 authenticated endpoints (`POST /v1/{handshake,sync/summary,sync/push,sync/pull,sync/ack,checkpoints/get,devices/revoke}`) with Noise-style Ed25519+X25519 permanent device pairing (QR carries zero passphrase/master key, 6-digit SAS confirmation, 7 per-request security checks).

- [ ] **Step 1: Write failing tests covering all 14 conflict cases, bucket-scoped quarantine isolation, 5-state cursor gap (`101`+`103` missing `102`), `batchId` half-transfer staging, 7 HTTP endpoints, permanent pairing/revocation, and LAN/WebDAV/Folder transports**
- [ ] **Step 2: Implement the 9 modules, 6 NetworkPolicies, `SyncHttpServer`, and `Lan/WebDav/Folder` transports**
- [ ] **Step 3: Run `npm --prefix desktop test -- tests/sync/`** -> PASS.
- [ ] **Step 4: Commit**

### Task 12: Android Peer Sync Engine, Cross-Language Crypto Vectors, Permanent QR Pairing & LAN/WebDAV/SAF (`android-app`)

**Files:**
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/sync/{protocol/SyncCrypto.kt,operations/OperationStore.kt,operations/OperationValidator.kt,merge/MergeEngine.kt,conflicts/ConflictResolver.kt,pairing/DevicePairingManager.kt,SyncCoordinator.kt,SyncTransport.kt,NetworkPolicies.kt}`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/sync/transports/{DirectHttpTransport.kt,WebDavTransport.kt,SafFolderTransport.kt}`
- Modify: `android/app/src/main/kotlin/io/github/suirinx/gildstep/worker/SyncWorker.kt` (`ExistingWorkPolicy.KEEP` + shared `SyncCoordinator` mutex eliminating P0-03!)
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/{SyncCryptoGoldenVectorTest.kt,AndroidMergeAndTransportTest.kt}`

**Interfaces:**
- Consumes: `docs/sync-protocol-v1.md`, `docs/sync-crypto-golden-vectors.json`, Desktop's 7 HTTP endpoints.
- Produces: Byte-for-byte compatible `GSOP1`/`GSBACKUP`/key-ring crypto in Kotlin (BouncyCastle `SCrypt` + `AES/GCM/NoPadding` + Ed25519/X25519), Android client-initiated bidirectional push+pull over single connection (no persistent Android HTTP server), CameraX+ZXing QR pairing with 6-digit SAS confirm, SAF `ACTION_OPEN_DOCUMENT_TREE` directory persistence, dual-non-empty vault safe adoption flow, and 1-click conflict resolution UI.

- [ ] **Step 1: Write failing tests verifying `docs/sync-crypto-golden-vectors.json`, 14 conflict cases, `batchId` staging, MockWebServer 7-endpoint bidirectional sync, WebDAV RFC 9110 `ETag`/`If-Match`, and WorkManager concurrency exclusion**
- [ ] **Step 2: Implement Android sync engine, transports, QR pairing, and `SyncWorker`**
- [ ] **Step 3: Run `./gradlew :app:testDebugUnitTest --tests "*Sync*"`** -> PASS.
- [ ] **Step 4: Commit**

---

## Phase 4: Real-Time Quotes/FX, Google Drive, Tailscale & 10,000-Case Chaos Suite (`android-app` & `core-sync`)

### Task 13: Android Independent Multi-Market Real-Time Quotes & FX Engine + Desktop Parallel Upgrade (`android-app` & `desktop-app`)

**Files:**
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/market/{models/UnifiedQuote.kt,providers/EastMoneyProvider.kt,providers/TencentProvider.kt,providers/YahooProvider.kt,providers/CnFundOfficialNavProvider.kt,providers/CryptoProvider.kt,providers/FxProvider.kt,CircuitBreaker.kt,MarketQuoteService.kt}`
- Modify: `desktop/src/main/services/quotes/quoteService.ts` (upgrade sequential loops to bounded concurrency + circuit breaker + 13-field `UnifiedQuote` + 8 redlines)
- Test: `android/app/src/test/kotlin/io/github/suirinx/gildstep/MarketQuoteAndFxRedlinesTest.kt`, `desktop/tests/main/quotes.test.ts`

**Interfaces:**
- Produces: 13-field `UnifiedQuote` (`observedAt` unknown when absent — never faked with `fetchedAt`), bounded concurrent batch fetcher with per-request + per-batch timeouts, circuit breaker, and all 8 mandatory redlines (SGE `CNY/g` vs XAU `USD/oz` isolation, no spot-vs-futures swap, `USD` vs `USDT` isolation, explicit `CNY` vs `CNH` policy, zero `1:1` FX fallback, `JPY/100` normalization, no premature OTC fund shares, `firstAvailableAt` no look-ahead bias).

- [ ] **Step 1: Write failing MockWebServer/Vitest tests pinning all 8 redlines, circuit breaker tripping, `observedAt=unknown` honesty, and zero `1:1` FX fallback**
- [ ] **Step 2: Implement Android `market/` package and upgrade Desktop `quoteService.ts`**
- [ ] **Step 3: Run both Android & Desktop quote test suites** -> PASS.
- [ ] **Step 4: Commit**

### Task 14: Google Drive Native Sync Transport (Desktop + Android) (`core-sync` & `android-app`)

**Files:**
- Create: `desktop/src/main/services/sync/transports/GoogleDriveTransport.ts`, `desktop/src/main/services/sync/GoogleDriveOAuth.ts`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/sync/transports/{GoogleDriveTransport.kt,GoogleDriveOAuthManager.kt}`
- Test: `desktop/tests/sync/google-drive-transport.test.ts`, `android/app/src/test/kotlin/io/github/suirinx/gildstep/GoogleDriveTransportTest.kt`

**Interfaces:**
- Produces:
  - REST API v3 `drive.appdata` default sync (`appDataFolder/<opaque-vault-id>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<random>.bin`) + opt-in `drive.file` encrypted `.gsbackup` export.
  - `changes.list` incremental pull (expired token -> full rescan), `files.generateIds` idempotent upload, 64–256 KiB batching (2–5s debounce), resumable upload for checkpoints, `401/403(auth vs quota)/429/5xx` backoff, ACK-gated remote pruning.
  - Desktop OAuth PKCE + loopback `127.0.0.1:<ephemeral>` supporting **both `Client ID + Client Secret`** via build env (`GDRIVE_OAUTH_CLIENT_ID_DESKTOP`, `GDRIVE_OAUTH_CLIENT_SECRET_DESKTOP`) OR BYO UI wizard stored in DPAPI `safeStorage` + 5-step BYO project migration wizard.
  - Android OAuth (`GDRIVE_OAUTH_CLIENT_ID_ANDROID` build injection / self-build BYO; prebuilt APK without official project honestly surfaces Tailscale/LAN/WebDAV/SAF as primary and never spoofs Desktop Client ID).

- [ ] **Step 1: Write failing contract tests against mock Drive v3 API covering `drive.appdata`, `drive.file`, `changes.list` expiry, `files.generateIds` retry after disconnect, `403` auth vs quota, BYO 5-step migration, opaque filenames (zero metadata leak), and ACK-gated pruning**
- [ ] **Step 2: Implement Desktop & Android Google Drive OAuth + Transport**
- [ ] **Step 3: Run Desktop & Android Drive transport tests** -> PASS.
- [ ] **Step 4: Commit**

### Task 15: Tailscale Native Sync Transport (Serve HTTPS + Direct IP) (`core-sync` & `android-app`)

**Files:**
- Create: `desktop/src/main/services/sync/transports/TailscaleTransport.ts`, `desktop/src/main/services/sync/TailscaleProbe.ts`
- Create: `android/app/src/main/kotlin/io/github/suirinx/gildstep/sync/transports/TailscaleTransport.kt`
- Test: `desktop/tests/sync/tailscale-transport.test.ts`, `android/app/src/test/kotlin/io/github/suirinx/gildstep/TailscaleTransportTest.kt`

**Interfaces:**
- Produces: Isolated `TailscalePolicy` allowing `100.64.0.0/10`, `fd7a:115c:a1e0::/48`, `*.ts.net` ONLY with mutual Ed25519/X25519 auth + E2EE; schema-tolerant `tailscale status --json` probe (never persists peer lists or logs real hostnames); Mode A (`127.0.0.1:<port>` + opt-in `tailscale serve` HTTPS with CT privacy warning, never clobbering existing Serve rules); Mode B (bind ONLY confirmed Tailscale interface IP, never `0.0.0.0`); Android client connecting seamlessly over Tailscale IP / MagicDNS using the 7 bidirectional sync endpoints.

- [ ] **Step 1: Write failing tests for `TailscalePolicy` rejecting unsigned/wrong-ledger requests, `tailscale status --json` unknown/missing field tolerance, non-clobbering Serve check, strict interface IP binding, and live local `tailscale` probe detection**
- [ ] **Step 2: Implement Desktop & Android Tailscale transport & probe**
- [ ] **Step 3: Run Desktop & Android Tailscale tests** -> PASS.
- [ ] **Step 4: Commit**

### Task 16: 10,000-Group Randomized Out-of-Order Sync Chaos Suite (`core-sync`)

**Files:**
- Create: `desktop/tests/chaos/sync-chaos-10k.test.ts`

**Interfaces:**
- Produces: Deterministic seeded PRNG chaos harness running **10,000 groups** of random dual-device creates, edits, reversals, two-legged transfers (`batchId`), splits, and concurrent oversells delivered in randomized order across 3 simulated transports with duplicates, delays, disconnects, clock skew, checkpoint restore, and mid-flight drops — asserting all **7 invariants** (effective op set, holding qty, cash entries, realized P&L, conflict set, zero duplicate bookings, zero silent data loss) + Gate #06–#11, #22–#24.

- [ ] **Step 1: Implement `sync-chaos-10k.test.ts` asserting all 7 invariants across 10,000 randomized scenarios**
- [ ] **Step 2: Run `npm --prefix desktop test -- tests/chaos/sync-chaos-10k.test.ts`**
  Expected: 10,000/10,000 scenarios PASS with zero invariant violations.
- [ ] **Step 3: Commit**

---

## Phase 5: Desktop Zero-Demo Everyday UX Overhaul & 27-Gate L3 Verification (`desktop-app` & `verifier`)

### Task 17: Desktop Zero-Demo Removal, Fail-Closed Recovery, 3-Step Onboarding & Real Tracking Mode (`desktop-app`)

**Files:**
- Delete: `desktop/src/main/services/demoSeed.ts`, `desktop/src/renderer/components/v194/WelcomeOnboardingModal.tsx` (and all demo profile code paths in `profiles.ts`, `index.ts`, `useAppStore.ts`)
- Create: `desktop/src/renderer/components/onboarding/{OnboardingWizard.tsx,TrackingModeCards.tsx,OverlapCalibrationModal.tsx}`
- Modify: `desktop/src/main/index.ts`, `desktop/src/main/db/{profiles.ts,guard.ts,backup.ts}`, `desktop/src/renderer/components/modals/AccountModal.tsx`
- Test: `desktop/tests/main/zero-demo-and-recovery.test.ts`

**Interfaces:**
- Produces: Zero demo DB/profile/switcher in production; orphan `-wal`/`-shm` / corrupted DB triggers isolated-copy Read-Only Recovery (Review Focus #1!); 3-step onboarding with inline minimal account form & dynamic empty overview; real persisted `accounts.default_tracking_mode` (`balance_only` / `holdings_snapshot` / `transactions_full`) + XIRR hiding on incomplete snapshots + opening-snapshot `as_of_date` overlap calibration preview (Review Focus #4!); 4 automatic local backup triggers.

- [ ] **Step 1: Write failing tests for clean zero-demo launch, orphan `-wal` forcing Recovery, `default_tracking_mode` round-trip persistence, and backfill overlap preview**
- [ ] **Step 2: Remove demo infrastructure and implement onboarding, recovery, and tracking mode persistence**
- [ ] **Step 3: Run `npm --prefix desktop test -- tests/main/zero-demo-and-recovery.test.ts`** -> PASS.
- [ ] **Step 4: Commit**

### Task 18: Desktop 5-Item Everyday Nav, Collapsible「专业模式」, 11-Item Health Center, Sync UI & 9 Perf Optimizations (`desktop-app`)

**Files:**
- Modify: `desktop/src/renderer/App.tsx`, `desktop/src/renderer/components/layout/{Sidebar.tsx,TitleBar.tsx,StatusBar.tsx,AiCopilotDrawer.tsx}`
- Modify: `desktop/src/renderer/views/{OverviewView.tsx,HoldingsView.tsx,JournalView.tsx,SettingsView.tsx}`
- Create: `desktop/src/renderer/views/{ReturnsView.tsx,PlanView.tsx}`, `desktop/src/renderer/components/settings/{SyncCenterSection.tsx,GoogleDriveByoModal.tsx,TailscalePairingModal.tsx,ConflictCenterModal.tsx}`
- Modify: `desktop/src/renderer/components/v195/HealthCenterModal.tsx` (expand to all 11 checks)
- Modify: `desktop/src/main/workers/analyticsWorker.ts` (offload heavy attribution & Time Machine replay)
- Test: `desktop/tests/renderer/everyday-ux-and-pro-mode.test.ts`

**Interfaces:**
- Produces: 5 everyday primary tabs (`总览 · 持仓 · 流水 · 收益 · 计划`) + `⌘K` Chinese/Pinyin search + `+ 记一笔` + privacy eye + plain-language sync badge; Settings「专业模式」toggle (default OFF) folding Rebalance/22 Quant/180d K-line/Multi-Model AI/Broker APIs/Market Intel/isolated `paper.db` + MCP in Developer Settings; 7 AI redlines (immediate cancel on lock per Review Focus #5!); unified 11-item Data Health Center; dual-scope Return Attribution Waterfall; Sync Center UI promoting Tailscale + Google Drive (with BYO Client ID+Secret & 5-step migration) and collapsing LAN/WebDAV/Folder under "More sync options"; K2 charcoal-champagne & warm ivory themes; all 9 Windows performance optimizations (lazy research, viewport charts, 100k virtualized ledger, incremental historical recalc, worker offload, non-blocking startup).

- [ ] **Step 1: Write failing tests verifying default 5-tab nav with Pro Mode OFF, Pro Mode toggle exposing advanced modules, AI cancellation on device lock, all 11 Data Health checks, zero jargon in bilingual UI, and canary `8362517` zero leak**
- [ ] **Step 2: Implement Desktop UX overhaul, Sync Center UI, and performance optimizations**
- [ ] **Step 3: Run `npm --prefix desktop run typecheck && npm --prefix desktop test`** -> PASS.
- [ ] **Step 4: Commit**

### Task 19: Full 27-Gate L3 Acceptance, Packaged Windows EXE + Android R8 APK & AVD Live Verification (`verifier`)

**Files:**
- Create: `docs/acceptance.md`, `SHA256SUMS.txt` (generated from real built artifacts)
- Run (read-only verification + evidence capture):
  1. `node scripts/check-clean-room.mjs` (Gate #27, zero legacy/competitor/legacy-policy/secrets)
  2. `npm --prefix desktop run typecheck && npm --prefix desktop test` (including `sync-chaos-10k.test.ts` + golden vectors + Agent eval + `8362517` privacy canary)
  3. `npm --prefix desktop run dist:win && npm --prefix desktop run smoke:packaged && npm --prefix desktop run test:e2e:packaged` (Windows NSIS Setup + Portable EXE, cold start P95 ≤ 2s, idle RAM < 450 MB, zero demo, bilingual E2E)
  4. `cd android && .\gradlew.bat testDebugUnitTest lintDebug assembleRelease` + `python ..\scripts\check-apk-16kb.py` (all JUnit + golden vectors + 16 KB ELF alignment + R8 Release APK)
  5. Live Android verification on Pixel 6 API 35 AVD (`ANDROID_AVD_HOME=<ANDROID_AVD_HOME>`): install R8 APK, zero-demo cold start, offline create 100 tx / process kill durability, `font_scale=1.3`, offline OCR + broker CSV test, LAN/Tailscale sync test against packaged Desktop, privacy blur `8362517` screenshot check
  6. Compute real `SHA-256` digests for Setup EXE, Portable EXE, and Release APK -> write `SHA256SUMS.txt` and complete 27-gate verification ledger in `docs/acceptance.md`
  7. **HARD STOP**: Report full L3 acceptance receipt & artifacts to user and WAIT for final explicit approval before creating/pushing public `suirinx/gildstep` (`v1.0.0`) or setting `<prior-archive-repo>` to `PRIVATE`.
