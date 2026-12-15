---
name: "星阶 · Gildstep"
version: "1.8.0"
theme: "Signature Dark & Light — N1 Brass & Sage"
description: "Local-first matte private-wealth desktop workstation for multi-market personal accounting, Forward-Only TWR analytics, and zero-API-key local Agent research"
colors:
  # Dark Signature Matte Layers (Default Theme)
  canvas-dark: "#0f0f10"
  chrome-dark: "#0c0c0d"
  surface-dark: "#1a1a1c"
  subtle-dark: "#202022"
  hover-dark: "#252529"
  active-dark: "#2b2b30"
  drawer-dark: "#151517"
  border-hairline-dark: "#262629"
  border-strong-dark: "#323236"
  surface-rim-dark: "rgba(255, 255, 255, 0.07)"
  ink-primary-dark: "#f4f4f5"
  ink-secondary-dark: "#b4b4ba"
  ink-muted-dark: "#9898a0"
  ink-inverse-dark: "#0b0b0b"
  cta-primary-bg-dark: "#f5f5f5"
  cta-primary-hover-dark: "#e4e4e7"
  cta-primary-ink-dark: "#0b0b0b"

  # Light Signature Matte Layers
  canvas-light: "#f8f8f8"
  chrome-light: "#f3f3f3"
  surface-light: "#fdfdfd"
  subtle-light: "#ececec"
  hover-light: "#e6e6e6"
  active-light: "#dedede"
  drawer-light: "#f9f9f9"
  border-hairline-light: "#e6e6e6"
  border-strong-light: "#d4d4d8"
  surface-rim-light: "rgba(255, 255, 255, 0.85)"
  ink-primary-light: "#121212"
  ink-secondary-light: "#4a4a50"
  ink-muted-light: "#5c5c63"
  ink-inverse-light: "#ffffff"
  cta-primary-bg-light: "#2a2a2a"
  cta-primary-hover-light: "#18181b"
  cta-primary-ink-light: "#ffffff"

  # Default N1 Accent: Signature Brass & Sage
  n1-brass-dark: "#d4b66a"
  n1-brass-hover-dark: "#e2c782"
  n1-brass-text-light: "#85681f"
  n1-brass-hover-light: "#6d5417"
  n1-brass-chart-light: "#aa8c3e"
  n1-sage-dark: "#86c09c"
  n1-sage-light: "#357941"

  # Selectable Accent Presets (N2 / K1 / K2)
  n2-slate-dark: "#8ea6cf"
  n2-slate-light: "#4f6b92"
  k1-lavender-dark: "#b2a3d9"
  k1-lavender-light: "#706189"
  k2-stone-dark: "#a8a59b"
  k2-stone-light: "#625f56"

  # Orthogonal Muted PnL (Default China Red-Up / Green-Down; swappable to Intl Green-Up)
  pnl-up-dark: "#f08a7e"
  pnl-down-dark: "#86c09c"
  pnl-up-light: "#b3261e"
  pnl-down-light: "#357941"
  heatmap-up-dark: "#7e3d39"
  heatmap-up-border-dark: "#a3534e"
  heatmap-down-dark: "#2f4d3b"
  heatmap-down-border-dark: "#4b785d"
  heatmap-up-light: "#d19a92"
  heatmap-up-border-light: "#bc7f76"
  heatmap-down-light: "#98b3a2"
  heatmap-down-border-light: "#7c9b87"

  # Semantic Status
  status-ok-dark: "#86c09c"
  status-warn-dark: "#e8b262"
  status-danger-dark: "#f08a7e"
  status-ok-light: "#357941"
  status-warn-light: "#8a5a12"
  status-danger-light: "#b3261e"
typography:
  hero-figure:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "36px–42px"
    fontWeight: 600
    lineHeight: 1.08
    letterSpacing: "-0.025em"
    fontFeature: '"tnum" 1'
  hero-secondary:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "26px–30px"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.02em"
    fontFeature: '"tnum" 1'
  view-heading:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.02em"
  panel-heading:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.01em"
  body:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif"
    fontSize: "11.5px"
    fontWeight: 500
    lineHeight: 1.3
  mono:
    fontFamily: "'IBM Plex Mono', 'JetBrains Mono', 'Cascadia Mono', ui-monospace, monospace"
    fontSize: "12px"
    fontWeight: 500
    lineHeight: 1.35
    fontFeature: '"tnum" 1'
  kbd:
    fontFamily: "'IBM Plex Mono', 'JetBrains Mono', 'Cascadia Mono', ui-monospace, monospace"
    fontSize: "10.5px"
    fontWeight: 500
    lineHeight: 1
rounded:
  xs: "4px"
  sm: "6px"
  md: "10px"
  lg: "12px"
  pill: "9999px"
shell:
  titlebarHeight: "44px"
  sidebarCollapsedWidth: "56px"
  sidebarExpandedWidth: "196px"
  statusbarHeight: "26px"
  aiDrawerWidth: "396px"
---

# Design System: 星阶 · Gildstep (`v1.8.0`)

## Overview

**Creative North Star: "Signature Dark & Light — N1 Brass & Sage"**

星阶 · Gildstep (`io.github.suirinx.gildstep`) is a local-first Windows desktop wealth workstation built around matte architectural neutrality, high-signal numeric restraint, and verifiable accounting truth. Surfaces step cleanly through graphite neutral layers with a hairline `0.5px` top specular rim (`--surface-rim`), allowing financial hierarchies—net worth, real investable cash, Forward-Only BOD TWR curves, attribution waterfalls, semi-circle allocation gauges, and local Agent research briefs—to command attention without decorative glow, glassmorphism, or consumer-fintech noise.

Primary actions use a high-contrast monochrome pill CTA (`#f5f5f5` on `#0b0b0b` ink in Dark; `#2a2a2a` on `#ffffff` ink in Light) rather than competing with market color semantics. The default **N1 (Signature Brass & Sage)** accent anchors active states, chart strokes, and editorial highlights, while users can switch atomically between **4 accent presets** (`brass`, `slate`, `lavender`, `stone`), **Dark / Light / System** themes, and **China Red-Up / International Green-Up** PnL conventions without losing WCAG AA legibility.

## Color Architecture (`src/renderer/styles/tokens.css`)

### Matte Neutral Surfaces & Specular Rim
- **Dark Mode (Default Showcase Aesthetic):**
  - Canvas `--bg-canvas`: `#0f0f10`
  - Shell Chrome `--bg-chrome`: `#0c0c0d` (TitleBar, Sidebar rail, StatusBar, Drawer header)
  - Card Surface `--bg-surface`: `#1a1a1c` with `inset 0 0.5px 0 rgba(255, 255, 255, 0.07)` (`--surface-rim`)
  - Subtle Well `--bg-subtle`: `#202022` (segmented tracks, factor cards, disclaimer bars)
  - Hover / Active `--bg-hover` / `--bg-active`: `#252529` / `#2b2b30`
  - Opaque AI Drawer `--bg-drawer`: `#151517` (zero backdrop dimming, zero blur)
  - Structural Hairlines `--border-hairline` / `--border-strong`: `#262629` / `#323236`
- **Light Mode:**
  - Canvas `#f8f8f8`, Chrome `#f3f3f3`, Surface `#fdfdfd` (with `rgba(255, 255, 255, 0.85)` top specular rim), Subtle `#ececec`, Hover `#e6e6e6`, Active `#dedede`, Drawer `#f9f9f9`, Borders `#e6e6e6` / `#d4d4d8`.

### WCAG AA Calibrated Ink Hierarchy
- **Dark Mode:** `--ink-primary: #f4f4f5`, `--ink-secondary: #b4b4ba`, `--ink-muted: #9898a0` (`>= 4.92:1` on `--bg-active` `#2b2b30`, `>= 6.1:1` on `--bg-surface` `#1a1a1c`).
- **Light Mode:** `--ink-primary: #121212`, `--ink-secondary: #4a4a50`, `--ink-muted: #5c5c63` (`>= 5.6:1` on canvas, surface, and subtle fills).

### N1 Default Accent & Selectable Presets
- **N1 — Signature Brass & Sage (`brass`, default):**
  - Dark: `--accent: #d4b66a` (`8.85:1` on `#1a1a1c`), `--chart-primary: #d4b66a`, Sage `--chart-series-3: #86c09c`.
  - Light: `--accent: #85681f` (`5.16:1` WCAG AA text & icons on `#fdfdfd`), `--chart-primary: #aa8c3e` (**strictly for chart strokes, area gradients, and progress bars — never text on light backgrounds**), Sage `--chart-series-3: #357941`.
- **N2 — Slate Platinum (`slate`):** `#8ea6cf` dark / `#4f6b92` light.
- **K1 — Muted Lavender Ink (`lavender`):** `#b2a3d9` dark / `#706189` light.
- **K2 — Warm Stone Etch (`stone`):** `#a8a59b` dark / `#625f56` light.

### Orthogonal Muted PnL Palette
- **Default China Red-Up (`cn_red_up`):**
  - Dark: Gain `--pnl-up: #f08a7e`, Loss `--pnl-down: #86c09c`; Heatmap tiles `#7e3d39` (border `#a3534e`) vs `#2f4d3b` (border `#4b785d`).
  - Light: Gain `--pnl-up: #b3261e`, Loss `--pnl-down: #357941`; Heatmap tiles `#d19a92` (border `#bc7f76`) vs `#98b3a2` (border `#7c9b87`).
- **International Green-Up (`intl_green_up`):** Swaps `--pnl-up` / `--pnl-down` and `--heatmap-up-*` / `--heatmap-down-*` tokens atomically while keeping neutral chrome and accent presets untouched.

### Primary Pill CTA Rule
- `.fv-btn-primary` renders as a calm monochrome pill (`--radius-pill: 9999px`) using `--btn-primary-bg` (`#f5f5f5` dark / `#2a2a2a` light) and `--btn-primary-ink` (`#0b0b0b` dark / `#ffffff` light) so the primary action is unmistakable without injecting bright brand saturation into the financial canvas.

## Typography

- **UI & Display Sans:** Self-hosted `IBM Plex Sans` (`400 / 500 / 600` `.woff2`) with CJK-aware fallback (`'Inter', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei UI', system-ui, sans-serif`).
- **Financial Mono:** Self-hosted `IBM Plex Mono` (`400 / 500` `.woff2`) paired with `font-variant-numeric: tabular-nums` (`"tnum" 1`).
- **Offline CSP Compliance:** 100% bundled `.woff2` assets under strict `font-src 'self'`; zero remote font fetches.

## Desktop Shell & Core Workstations

### 1. Frameless Desktop Shell
- **TitleBar (`44px`):** Brand mark, single-line clickable Global Indices ticker (`.app-no-drag`, up to 4 indices at `xl`), inline Demo Ledger isolation pill (`demo.db` indicator + one-click return to Personal + reset), unclipped Scope / Group / Currency pill (`min-w-[136px] max-w-[172px]` so `全口径个人净资产` and `Personal Net Worth` never truncate), `Ctrl+K` Command Palette pill, Quote Refresh, Privacy Blur (`P`), Local AI Copilot drawer toggle (`Ctrl+I`), high-contrast monochrome pill `+ Record` CTA with quick-action menu, and native-proportioned Windows caption controls.
- **Left Navigation Rail (`56px` collapsed default / `196px` expanded):** Warm-brass `30 × 30px` monogram badge, 5 core icons (`Overview`, `Holdings`, `Rebalance`, `Obligations`, `Market Intelligence`) plus pinned `Settings` at bottom, theme cycler, and expand/collapse toggle. Active nav items use matte `--accent-soft` fill + full `1px solid var(--accent-border)` + `--accent` icon (**never** a one-sided vertical side bar). Advanced modules (`quantLab`, `shortTerm`, `kol13f`, `alertsJournalNav`) follow progressive disclosure (`false` by default) and appear cleanly when opted in.
- **Bottom StatusBar (`26px`):** Active ledger profile, base currency, System Doctor trigger, quote freshness & proxy status, and keyboard shortcut legend (`Ctrl+K · P · R · N`).

### 2. Opaque Local AI Copilot Drawer (`396px`, `AiCopilotDrawer.tsx`)
- Docks cleanly between TitleBar (`44px`) and StatusBar (`26px`) at `396px` width (`max-w-[34vw]`, `min-w-[320px]`), completely opaque (`--bg-drawer`) with zero backdrop dimming so users cross-reference their ledger while reading or asking follow-up questions.
- Smooth `160ms cubic-bezier(0.16, 1, 0.3, 1)` slide-in (`@keyframes fv-drawer-in`), automatically disabled under `prefers-reduced-motion: reduce`.
- Structured into three matte sub-cards: (1) Auditable Real Investable Cash waterfall (consistent prose rows, negative tabular deductions, hairline divider above bold total) + Per-Symbol Risk Guardrail badge + Cross-Asset Macro coverage chip; (2) Latest Local Research Brief with localized provider labels (`Antigravity`, `Codex`, `Claude`, `Custom CLI`, `Manual Paste`); (3) Quick Ask composer with live streaming preview and strict Privacy Blur masking.

### 3. High-Density Overview Workstation (`OverviewView.tsx`)
- **Row 1 — Borderless Hero Strip:** Top-baseline aligned (`lg:items-start`) 2-part layout (`8/4` split): Left displays Personal Net Worth / Portfolio Value (`36px–42px` tabular figure), inline muted PnL daily-change pill (preserving honest stale-date labeling), and a compact single-line secondary metrics bar (`Total Assets · Liabilities | XIRR · Max Drawdown · Cumulative TWR · P&L breakdown`, zero orphan trailing dots). Right displays Real Investable Cash (`26px–30px`), buffer status badge, inline reserve summary, expandable cash waterfall, and Share / Quick Check-in ghost actions.
- **Row 2 — 68% / 32% Analytics Stage:**
  - Left (`col-span-8`): Forward-Only BOD TWR Curve (`214px` chart height) with a compact **2-row header** (Row 1: title + `NAV / Scale` toggle on left, benchmark `<select>` + blend/sync/snapshot ghost icons on right; Row 2: `1W · 1M · 3M · 6M · YTD · 1Y · All` segmented bar using AA-compliant `var(--accent)` active ink + optional benchmark Alpha pill). Gaps for missing quotes or non-positive denominators break honestly (`connectNulls={false}`).
  - Right (`col-span-4`): Annual Attribution mini-bars (`Market Price`, `Dividends & Interest`, `FX Impact`, `Fees & Tax`) with reconciliation status badge and net P&L footer.
- **Row 3 — Precision Core Holdings Table:** Hairline table (`All / Equities / Fixed Income / Cash` filter pills) engineered so the top 4 holdings sit 100% intact above the `1440 × 900` fold. Each row displays Asset, Weight bar, Market Value, P&L, and an **honest zero-centered Return Magnitude Bar** (or genuine polyline when `>= 2` historical price points are provided — **never** synthesized curves from a scalar return).

### 4. Holdings Insights (`HoldingsInsightsBoard.tsx`)
- **Row 1 — Three Semi-Circle Arc Gauges:** Equal-width 3-column matte panels (`Currency`, `Account`, `Asset Class`) using `180°` SVG semi-circle arcs in harmonious N1 series tones (`--chart-series-1..4`), centered lead-share callout, and 4-row tabular legend (top 3 + aggregated `Other`). Under Privacy Blur (`P`), account names mask to `•••••• #N` and monetary figures mask to `••••••`.
- **Row 2 — Squarified Portfolio Heatmap Treemap:** `340px` proportional canvas measured via `ResizeObserver` with strict pixel-safe responsive templates:
  - **Short tiles** (`rect.height < 18%` or `< 58px` height): tight `px-2 py-1` **single-row horizontal flex** showing only truncated `symbol` + tabular `return%` (when width allows) — zero vertically sliced text.
  - **Medium tiles** (`18% <= rect.height < 32%`): tidy 2-line hierarchy (`px-2 py-1.5`, `leading-tight`) adapting cleanly to narrow vs. wide proportions.
  - **Large tiles** (`rect.height >= 32%` and `rect.width >= 28%`): full 3-line editorial hierarchy (`symbol + return%`, asset name, bottom `weight% + market value`).

### 5. Research-First Market Intelligence (`MarketIntelView.tsx` & `AgentDecisionWorkbench.tsx`)
- Progressive-disclosure header subtitle (only advertising 13F/KOL sandbox when `advancedModules.kol13f` is enabled), non-dismissible matte compliance banner, and calm segmented tabs (`Local Agent Decision Workbench`, `Market Breadth`, `Portfolio News`, plus optional `Quant Lab` / `13F Sandbox`).
- Inside the decision tab, `AgentDecisionWorkbench` renders a single compact action strip (active engine readiness pill, privacy mode badge, `Engine Setup`, and pill `+ New Research` — omitting duplicated headings) with Composer and Engine Setup collapsed by default so saved reports, multi-lens arbitration, and the `3 × 2` `CrossAssetContextCard` grid (`sm:grid-cols-2 lg:grid-cols-3`, zero single-character orphan wraps) dominate above the fold.
- Active saved report rows use matte `--bg-active` fill + full `1px solid var(--accent-border)` (no left border stripe), and report footer disclaimers deduplicate overlapping non-advice clauses automatically across both `zh-CN` and `en`.

## Craft Floor & Safety Redlines

- **Zero Emoji UI Icons:** All UI iconography comes strictly from `lucide-react` (`11px–18px`, `1.75–2.0` stroke) and the brand SVG mark.
- **Zero One-Sided Border Stripes on Rounded Containers:** Active nav items, list selections, and cards never use `border-left` / `border-top` accent stripes inside rounded frames; use full `1px` `--accent-border` + subtle tonal fill instead.
- **Zero Fabricated Data Visuals:** Never invent sparkline waves from scalar returns, never interpolate across missing TWR snapshot dates, and never fabricate `1:1` FX rates.
- **WCAG AA Contrast Everywhere:** Maintain `>= 4.5:1` for all text in both Dark and Light themes (`--accent` for light-mode accent text; reserve `--chart-primary` strictly for chart strokes/bars).
- **Zero-Leak Privacy Masking (`P`):** Every monetary value, account name in gauges, chart axis/tooltip, research title/summary, and numeric input (`MaskedValue` / `MaskedNumberInput`) masks cleanly without layout jitter, and `lockApp()` clears both sensitive memory and the AI drawer state.
- **Reduced Motion:** All spinners, width transitions, and the AI drawer slide-in obey `@media (prefers-reduced-motion: reduce)`.
