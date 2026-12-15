# Contributing to 星阶 · Gildstep

Thank you for your interest in contributing to **Gildstep · 星阶** (MIT License)!

Our contribution philosophy is simple: **AI-assisted, human-owned, lightweight, and zero bureaucracy (欢迎 AI 辅助、真人负责、轻量不折腾).**

Whether you are fixing a rounding edge case, improving documentation, adding a strategy lens, or reporting a bug, we value clear, verified, privacy-respecting changes over heavy process.

---

## 1. Non-Goals & Project Guardrails

Before opening an issue or PR, please make sure your proposal aligns with Gildstep's boundaries:

- **Personal-only terminology**: Use personal wealth terms (`个人总资产 / 个人净资产 / 个人真实可投现金`, *Personal Net Worth / Personal Real Investable Cash*).
- **Local-first & zero mandatory cloud**: Core ledger, analytics, and backup workflows must work offline with zero mandatory cloud accounts.
- **Not financial advice / no brokerage execution**: Gildstep is a personal recordkeeping, analytics, and decision-support workbench. Do not add order routing, brokerage credential storage, or return-guarantee claims.
- **Consistent release compatibility (from `v1.0.0` onward)**: Preserve `appId: io.github.suirinx.gildstep`, `productName: Gildstep`, and default `%APPDATA%\Gildstep` data paths across releases unless an explicit migration plan is agreed upon.
- **Strict privacy & no secrets**: Never commit real financial data, local `.db` / `.gsbackup` files, API keys, WebDAV credentials, personal machine paths, or unmasked financial screenshots.

---

## 2. Local Development Setup

### Prerequisites
- **Node.js 24+** (matches Electron 45's built-in `node:sqlite`; zero `node-gyp` native build toolchain required)
- **Git**
- Windows 10/11 (primary desktop target)

### Common Commands

Run all commands from the repository root:

```powershell
# Install dependencies
npm --prefix desktop ci

# Launch development app (uses isolated Gildstep-Dev userData directory)
npm --prefix desktop run dev

# TypeScript check (main + preload + renderer)
npm --prefix desktop run typecheck

# Run full Vitest suite
npm --prefix desktop test

# Build Windows NSIS installer + Portable EXE
npm --prefix desktop run dist:win
```

### Quick Tips
- Always test UI or ledger flows against isolated synthetic fixture data.
- Keep pure financial math and schema logic under `desktop/src/shared/engine/` with unit tests under `desktop/tests/engine/`.
- Follow [desktop/DESIGN.md](./desktop/DESIGN.md) for UI tokens, `tabular-nums`, Privacy Blur (`MaskedValue` / `MaskedNumberInput`), and `lucide-react` iconography (no emoji UI icons).

---

## 3. AI-Assisted Contributions & Human Responsibility

AI coding tools (Antigravity, Codex, Claude Code, Cursor, etc.) are **warmly welcomed** in this repository. However, every PR must be **owned and verified by a human contributor**:

1. **Understand what you submit**: You should be able to explain why the change is needed and how it works.
2. **Verify locally**: Run `npm --prefix desktop run typecheck` and `npm --prefix desktop test` before opening a PR. For UI changes, verify the running app in both Light/Dark themes and Privacy Blur (`P`) mode.
3. **Keep diffs focused**: One PR = one clear purpose. Avoid drive-by refactors or unrelated formatting churn.
4. **Disclose AI assistance honestly**: Check the AI-assisted confirmation box in the PR template so reviewers know how to focus their review.

---

## 4. Commit & Pull Request Conventions

We follow [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` New user-facing feature or engine capability
- `fix:` Bug fix or edge-case correction
- `docs:` Documentation, templates, or skill pack updates
- `refactor:` Internal restructuring with no behavior change
- `test:` Adding or strengthening automated tests
- `perf:` Performance or bundle-size improvements
- `ci:` GitHub Actions workflow or build pipeline changes
- `chore:` Maintenance, dependency updates, or release prep

### Pull Request Flow
1. Fork the repository and branch from `main` (e.g., `fix/waterfall-rounding` or `feat/mcp-watchlist-tool`).
2. Implement your change with targeted tests.
3. Run `npm --prefix desktop run typecheck` and `npm --prefix desktop test`.
4. Confirm zero secrets, zero real personal data, and zero local machine paths appear in `git diff`.
5. Open a Pull Request using the repository PR template and link any related issue.

---

## 5. Reporting Security Issues

Do **not** report security vulnerabilities in public issues or PRs. Please follow [SECURITY.md](./SECURITY.md) and submit them via **GitHub Private Vulnerability Reporting**.
