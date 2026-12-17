<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep K2 Icon" width="96" height="96" />

# 星阶 · Gildstep

### Local-First Multi-Market Personal Portfolio & Wealth App for Windows & Android

**Your balance went up this month — how much did you actually earn, and how much did you put in?**

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20Android-14191b?style=flat-square)](https://github.com/suirinx/gildstep/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Build Attestations](https://img.shields.io/badge/Provenance-SLSA%20Verified-4f6b92?style=flat-square)](https://github.com/suirinx/gildstep/attestations)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local--First-14191b?style=flat-square)](./PRIVACY.md)

**[Download Windows & Android](https://github.com/suirinx/gildstep/releases/latest)** · **[简体中文](./README.zh-CN.md)** · **[Quick Start](#quick-start)** · **[Peer-to-Peer Sync](#peer-to-peer-encrypted-sync)** · **[Changelog](./CHANGELOG.md)**

</div>

---

## Why Gildstep?

**星阶 · Gildstep** brings your equities, ETFs, mutual funds, gold, crypto, cash accounts, credit cards, and wealth plans into one fast, local-first ledger on **Windows** and **Android** — **zero account sign-up, zero subscription, zero telemetry, zero demo clutter, and 100% offline-capable on every device**.

### Three Permanent Product Invariants
1. **Commit Anywhere, Immediately**: Every confirmed entry recorded on either Windows or Android immediately posts to that device's local SQLite ledger and refreshes holdings, cash, and returns — no waiting on another device for manual approval.
2. **Never Silently Drop or Fabricate Data**: Missing quotes, missing FX rates (never defaulted to `1:1`), network drops, sync conflicts, or database corruption are always surfaced honestly and protected fail-closed.
3. **Zero-Friction Offline Sovereignty**: Full core portfolio tracking works on both Windows and Android with zero login, zero cloud dependency, and zero required AI keys.

---

## Core Capabilities

| Area | Highlights |
| :--- | :--- |
| **Zero-Demo Cold Start & Calm Defaults** | Fresh installs start cleanly with a 3-step self-guided setup (language, base currency, color convention, 5 curated themes, `Asia/Shanghai` default timezone for `zh-CN`, and optional first opening holding/trade with inline account creation), displaying real unmasked numbers by default with instant 1-click Privacy Mask. |
| **Unified Fixed-Scale Financial Kernel** | Deterministic `BigInt` / `BigInteger` (`Half-Even`) accounting across Windows TypeScript and Android Kotlin (`QTY_SCALE=1e8`, `PRICE_SCALE=1e6`, `FX_SCALE=1e6`, 0-decimal `JPY`/`KRW`, canonical 8-field `InstrumentIdentity` with `920xxx -> BJ`, clock-free intraday total ordering, atomic `as_of_date` overlap calibration, and zero phantom loss on missing quotes). |
| **Everyday-First Windows Desktop** | Expanded labeled 5-item primary navigation (**Overview · Holdings · Ledger · Returns · Plan**), slim 44px TitleBar, live `<50ms` local + debounced online symbol/fund search with authentic official US English names, `+ Record`, 3-layer bidirectional real-time news translation (with US ticker/name lock & `Original` toggle), isolated multi-session QDII reference estimates, QDII quota board, fund Top-10 QoQ look-through & overlap matrix, Market Calendar (`.ics`), DCA historical backtest, 11-item Data Health Center, and collapsible **Pro Mode** (off by default). |
| **Standalone Offline-First Android App** | Independent `SQLiteOpenHelper` WAL ledger (`gildstep_ledger.db`) and rebuildable market cache (`gildstep_market_cache.db`), 15 independent local calculations, 5-tab labeled bottom nav with predictive left-edge back, instant `zh-CN <-> en` runtime UI & Glance widget sync, 3-layer real-time news translation, native Schwab OAuth 2.0 + IBKR Flex broker connect, bundled zero-GMS offline Chinese/English OCR (verified 16 KB ELF page alignment), full broker CSV presets, Fail-Closed biometric + mandatory PIN lock, and opt-in screenshot guard. |
| **Dual-Broker Official APIs (`Order Limit = 0` Default + Readable Scope Matrix + Opt-In Live Trading)** | Optional official **Charles Schwab Trader & Market Data API** (`api.schwabapi.com` OAuth 2.0: accounts, positions, orders, transactions, option chains, optional quotes, `1m–1mo` K-line on Desktop / `5m–1mo` on Android with `1m` hidden, plus opt-in movers, market hours, and fundamentals; Schwab public REST API does not expose a news feed) and **Interactive Brokers** (Desktop: local loopback `127.0.0.1`/`localhost` Client Portal Gateway + 7-day executions + opt-in FYI notifications + Flex; Android: IBKR Flex + Client Portal Gateway over allowed private hosts — loopback, RFC1918 LAN, link-local, Tailscale, or restricted local/LAN hostnames — supporting either system CA-trusted HTTPS or self-signed pinned SHA-256 leaf certificate fingerprint mode; IBKR OAuth Direct is disabled for live order submission on Android). Every readable API capability is gated by a user-controllable **Broker Readable Data Scope Matrix** (Schwab & IBKR Gateway enforce endpoint- and query-level suppression with zero HTTP calls for disabled scopes; IBKR Flex filters sections locally from the fetched Flex XML and makes zero HTTP calls when all 5 sections are disabled). Live order submission is locked read-only (`Order Limit = 0`) by default on both platforms; explicit unlock + mandatory 2-step confirmation (Desktop: 90s Plan A TTL, single-use nonce, full canonical SHA-256 digest, stateful IBKR reply review, and allowlisted redacted `broker-live-audit.jsonl`; Android: 120s frozen What-If preview & confirmation) guard every live order. |
| **Peer-to-Peer Encrypted Sync (`Operation Log v1`)** | End-to-end encrypted (`scrypt` + HKDF-SHA256 + `AES-256-GCM`) `.gsop` (`GSOP1`) and `.gsbackup` (`GSBACKUP`) envelopes, automatic normal-UI outbox publishing, 5-state sync cursors, 14-case bucket-scoped conflict engine, atomic `batchId` transfers, passphrase-authorized `keyEpoch` rotation & device revocation, across **Tailscale** (Serve HTTPS / Direct IP), **Google Drive** (`drive.appdata` / opt-in `drive.file`), **LAN**, **HTTPS WebDAV**, and **SAF Folder**. |

---

## Quick Start

### End Users
1. Download `Gildstep-Setup-1.0.0.exe` (Windows Installer), `Gildstep-1.0.0-portable.exe` (Windows Portable), or `Gildstep-Android-1.0.0.apk` (Android 8.0+ / API 26+, Zero-GMS, 16 KB page-aligned) from the [latest GitHub Release](https://github.com/suirinx/gildstep/releases/latest).
2. Verify downloads against `SHA256SUMS.txt` and GitHub Build Provenance Attestations.
3. Launch Gildstep and complete the optional 3-step setup — add a holding, record a trade, import broker CSV/screenshots, or pair an existing device over Tailscale / LAN / Google Drive.

### Developers (Windows PowerShell)

```powershell
# Install desktop dependencies
npm --prefix desktop install

# Run clean-room & K2 icon verification
node scripts/check-clean-room.mjs
node scripts/verify-icons.mjs

# Desktop typecheck, unit tests & production build
npm --prefix desktop run typecheck
npm --prefix desktop test
npm --prefix desktop run dist:win

# Android lint, unit tests, R8 Release APK & 16 KB ELF alignment check
Push-Location android
.\gradlew.bat lintDebug testDebugUnitTest assembleRelease
Pop-Location
python scripts/check-apk-16kb.py android\app\build\outputs\apk\release\app-release.apk
```

---

## Peer-to-Peer Encrypted Sync

- **Tailscale (Recommended)**: Private cross-network sync via Serve HTTPS (`127.0.0.1`) or direct Tailscale interface IP (`100.64.0.0/10` / `fd7a:115c:a1e0::/48`) with Noise-style Ed25519+X25519 permanent device trust and 6-digit SAS pairing verification.
- **Google Drive REST v3**: Opaque zero-metadata encrypted objects in `appDataFolder` (`drive.appdata`), with opt-in visible `.gsbackup` export (`drive.file`) and BYO Google Cloud OAuth support.
- **More Channels**: Local LAN Wi-Fi, HTTPS WebDAV (`ETag`/`If-Match`), and Android SAF directory trees (`ACTION_OPEN_DOCUMENT_TREE`).

---

## Quality Assurance, Security & Privacy

See [docs/user-qa-matrix.md](./docs/user-qa-matrix.md) for the 25 ordinary-user acceptance scenarios (T01–T25) and smoothness budgets, and see [PRIVACY.md](./PRIVACY.md) and [SECURITY.md](./SECURITY.md) for our threat model, fail-closed database corruption recovery guarantees, and private vulnerability reporting instructions.

## License

MIT License — see [LICENSE](./LICENSE) and [desktop/THIRD-PARTY-LICENSES.txt](./desktop/THIRD-PARTY-LICENSES.txt).
