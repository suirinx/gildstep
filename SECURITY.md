# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **星阶 · Gildstep**, please do **not** open a public GitHub issue with exploit details.

Instead, please report it privately via **GitHub Private Vulnerability Reporting** (Security tab → *Report a vulnerability*) so it can be investigated and patched before public disclosure.

### Important Reminder Before Submitting Any Report or Issue
- **NEVER** attach real `.db` / `.db-wal` / `.gsbackup` ledger files, `sync-config.json`, `sync-secrets.enc.json`, `ocr-byok.bin`, `lock-config.json`, API keys, WebDAV passwords, or unmasked financial screenshots to any GitHub Issue, Pull Request, or report.
- Use synthetic sample data when reproducing issues.

## Security Boundaries & Design Guarantees
- **Process Isolation**: Electron Renderer runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict navigation blocking, and an explicit preload IPC allowlist.
- **Network Session Isolation**: Live market quotes (`persist:market-quotes`), market intel RSS/13F (`persist:market-intel`), optional BYOK OCR (`persist:byok-ai`), and WebDAV sync (`persist:sync-webdav`) run in four isolated Electron sessions with fail-closed proxy enforcement.
- **Credential Binding**: Optional WebDAV passwords and BYOK API keys are encrypted via Electron `safeStorage` and strictly bound to their target service identity (changing host/port/protocol/username never reuses previous credentials).
- Active SQLite ledgers (`gildstep.db`) and automatic `.db` backups are unencrypted on disk. Use BitLocker or Windows Device Encryption for protection at rest. Encrypted `.gsbackup` exports and sync snapshots use `scrypt + AES-256-GCM` with authenticated headers. Offline Emergency Kit HTML uses `PBKDF2-SHA256` (600,000 iterations by default) + `AES-256-GCM`. Never enter passwords, PINs, private keys or seed phrases in free-text instructions or notes. Pattern checks cannot detect all secrets.
- Local MCP is disabled by default, binds to `127.0.0.1` and defaults to ratio-only access. It aborts active requests and rotates bearer tokens on lock, profile or access-level changes, and on OS lock or suspend regardless of PIN and sleep-lock settings.
