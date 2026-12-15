# 星阶 · Gildstep — Repository Engineering Guidelines

This repository hosts **星阶 · Gildstep**, an open-source local-first personal multi-market wealth and investment portfolio application for Windows and Android.

## Repository Layout
- `desktop/` — Windows Desktop client (Electron 45 / Node 24 `node:sqlite` `schemaVersion = 1` / React 19 / TypeScript / Tailwind CSS v4). Pure fixed-scale financial math lives in `desktop/src/shared/engine/`; decoupled 9-module Operation Log v1 sync lives in `desktop/src/main/services/sync/`; isolated rebuildable caches (`cache/market-cache.db`, optional `research.db`, `paper.db`) stay strictly separate from `data/gildstep.db`, `.gsbackup`, and `.gsop`.
- `android/` — Native standalone offline-first Android client (Kotlin 2.3.20 / Jetpack Compose / Material 3 / `SQLiteOpenHelper` WAL `gildstep_ledger.db` + `gildstep_market_cache.db`, zero GMS, bundled offline Chinese/English OCR verified for 16 KB ELF alignment, full broker CSV presets, and peer-to-peer Operation Log v1 sync).
- `docs/` — Design specification & implementation plan (`docs/superpowers/`), K2 vector icon master (`docs/assets/gildstep-k2-master.svg`), financial golden vectors (`docs/financial-golden-vectors.json`), canonical DDL (`docs/schema-v1.sql`), sync protocol specification (`docs/sync-protocol-v1.md`), module lookup map (`docs/module-map.md`), and acceptance ledger (`docs/acceptance.md`).
- `scripts/` — Clean-room guardrail (`scripts/check-clean-room.mjs`), icon verification (`scripts/verify-icons.mjs`), and Android 16 KB ELF page-alignment checker (`scripts/check-apk-16kb.py`).
- `.github/workflows/` — SHA-pinned Desktop CI (`ci.yml`), Android CI (`android-ci.yml`), and Release packaging (`release.yml`).

## Product Scope & Boundaries
- **Personal Scope Only**: Use「个人总资产 / 个人净资产 / 个人真实可投现金 / 个人资产应急交接包」consistently. Use `investment` and `net_worth` for the two scopes.
- **Zero-Demo Cold Start**: Clean installations start completely empty with zero fabricated accounts, holdings, trades, or curves; 3-step self-guided onboarding leads users straight into real recordkeeping.
- **Explicit Non-Goals**: No hosted SaaS sync wall, no mortgage amortization, no on-chain crypto wallet custody, no statutory tax-lot filing engine, no broker credential scraping, no discontinued OTC fund intraday APIs (`fundgz`), and no `1:1` missing-FX fallback.

## Privacy, Security & Engineering Guardrails
1. **Zero Personal Data in Git**: Never commit runtime settings or `last-backup-drill-*.json` receipts, `.db*`, `.gsbackup*`, `.gsop*`, `.gsdelta*`, `.env*`, private keys or keystores (`.keystore`, `.jks`, `.p12`, `.pfx`, `.p8`, `.pem`, `.key`), machine-specific absolute paths, hostnames, usernames, or real financial records.
2. **Isolated Network Policies**: Keep the 6 network policy domains physically isolated (`MarketQuotePolicy`, `MarketIntelPolicy`, `GoogleDrivePolicy`, `WebDavPolicy`, `LocalLanPolicy`, `TailscalePolicy`) with zero `0.0.0.0` wildcard binds.
3. **Zero-Plaintext Sync & Privacy Canary**: All `.gsop` (`GSOP1`) and `.gsbackup` (`GSBACKUP`) payloads are authenticated E2EE (`scrypt` + HKDF-SHA256 + `AES-256-GCM`); all views, modals, inputs, validation errors, widgets, notifications, and logs must pass privacy-mask canary `8362517` zero-leak verification.
4. **Official Release Line**: Gildstep starts cleanly at `v1.0.0` (`appId` / `applicationId` = `io.github.suirinx.gildstep`, `productName` = `Gildstep`, `%APPDATA%\Gildstep\data\gildstep.db`, Android `versionCode = 10000`, `versionName = "1.0.0"`, `schemaVersion = 1`, `syncProtocolVersion = 1`, `rulesVersion = 1`).
5. **Verification Before Release**: Run `node scripts/check-clean-room.mjs`, `node scripts/verify-icons.mjs`, `npm --prefix desktop run typecheck`, `npm --prefix desktop test`, `npm --prefix desktop run dist:win`, `npm --prefix desktop run smoke:packaged`, `npm --prefix desktop run test:e2e:packaged`, Android `./gradlew lintDebug testDebugUnitTest assembleRelease`, and `python scripts/check-apk-16kb.py` before tagging `vX.Y.Z`.
