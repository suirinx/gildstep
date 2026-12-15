# Changelog

All notable changes to **星阶 · Gildstep** are documented in this file.

## [1.0.0] - 2026-12-16

### Added
- **Clean-Room v1.0.0 Identity & Brand System**: Official **星阶 · Gildstep** (`io.github.suirinx.gildstep`) desktop and Android release line with the K2 vector master icon (`16–256px` 9-size Windows `.ico`, 512px PNG, Android 108dp Adaptive with 66dp safe zone, Android 13+ Monochrome, and all-density WebP mipmaps).
- **Zero-Demo Cold Start & 3-Step Self-Guided Onboarding**: Clean initial install on both Windows and Android with zero fabricated accounts, holdings, or transactions; fail-closed isolated-copy Read-Only Recovery whenever database files or WAL/SHM companions exist.
- **Unified Fixed-Scale Financial Kernel (`schemaVersion = 1`, `rulesVersion = 1`)**: Deterministic `BigInt` / `BigInteger` (`Half-Even`) accounting shared across TypeScript (Desktop) and Kotlin (Android) with `QTY_SCALE = 1e8`, `PRICE_SCALE = 1e6`, `FX_SCALE = 1e6`, 0-decimal `JPY`/`KRW`, canonical 8-field `InstrumentIdentity` (`920xxx -> BJ`), and clock-free intraday total ordering.
- **Full-Featured Offline-First Android App**: Standalone `SQLiteOpenHelper` WAL ledger (`gildstep_ledger.db`) and rebuildable market cache (`gildstep_market_cache.db`), 15 independent financial calculations, 5-tab labeled everyday Compose UI, zero-GMS bundled offline Chinese/English OCR (verified 16 KB ELF page alignment), full broker CSV presets, Fail-Closed biometric + mandatory PIN lock, and zero-plaintext Glance widgets.
- **Peer-to-Peer Operation Log v1 Sync Engine (`syncProtocolVersion = 1`)**: End-to-end encrypted (`scrypt` + HKDF-SHA256 + `AES-256-GCM`) `.gsop` (`GSOP1`) and `.gsbackup` (`GSBACKUP`) envelopes, passphrase-authorized `keyEpoch` rotation and device revocation, 5-state cursors, 14-case bucket-scoped conflict engine, atomic `batchId` transfers, and 5 transports (Tailscale Serve/Direct IP, Google Drive REST v3, LAN, HTTPS WebDAV, SAF Folder).
- **Everyday-First Windows Desktop Experience**: Clean 5-item primary navigation (`Overview · Holdings · Ledger · Returns · Plan`), collapsible Pro Mode (default OFF), unified 11-item Data Health Center, plain-language Return Attribution Waterfall, and Privacy Blur zero-leak guardrails.
