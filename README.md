<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep Logo" width="88" height="88" />

# Gildstep

### A calm, local-first home for everything you own — on Windows & Android.

*Your total balance went up this month. How much did you actually earn — and how much did you simply deposit?*

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/ci.yml?branch=main&style=flat-square&label=Windows%20CI)](https://github.com/suirinx/gildstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/gildstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local--First-14191b?style=flat-square)](./PRIVACY.md)

**[Download v1.0.0](https://github.com/suirinx/gildstep/releases/latest)** · **[简体中文](./README.zh-CN.md)** · **[Screenshots](#a-look-inside)** · **[Features](#what-makes-gildstep-different)** · **[Build from Source](#build-from-source)**

<br />

<img src="./docs/screenshots/desktop-overview-en.png" alt="Gildstep Desktop Portfolio Overview" width="100%" />

</div>

---

## Why I built Gildstep

If you invest across more than one broker — say US ETFs in one account, domestic ETFs or mutual funds in another, plus bank savings and credit cards — keeping track of your real net worth quickly turns into a chore. Spreadsheets break the moment currencies move, cloud trackers ask for your broker passwords or a yearly subscription, and most apps mix deposits with investment gains until you have no idea how your portfolio is really doing.

**Gildstep** is built to be the opposite: **open-source, private by default, free forever, and genuinely pleasant to open every day.**

- **No account required.** Install it, add your first holding or import a CSV, and you're up and running in under a minute.
- **Your numbers stay on your devices.** Every trade, balance, and note lives in a local SQLite database on your PC or phone — zero cloud accounts, zero telemetry, zero ads, and full offline use.
- **Honest accounting, never guesswork.** Separate real investment returns from new cash deposits; if a quote or FX rate is temporarily offline, Gildstep tells you plainly instead of silently inventing numbers.
- **Both Windows and Android work 100% standalone.** Record a trade on your phone on the subway or review your whole allocation at your desk — and sync between your own devices with end-to-end encryption whenever you want.

---

## A Look Inside

### Windows Desktop

<table>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-market-en.png" alt="Global Market & 8-Factor Fear & Greed Sentiment Cockpit" />
      <p align="center"><b>Global Market &amp; Fear &amp; Greed Cockpit</b><br /><sub>Major indices, 8-factor US market sentiment (CNN F&amp;G, VIX, SKEW, 10Y) &amp; 52-week drawdowns</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-heatmap-en.png" alt="US Sector Leaders Market-Cap Heatmap" />
      <p align="center"><b>US Sector Leaders Heatmap</b><br /><sub>30 market leaders weighted by daily move %, market cap, or your own holdings</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-prediction-en.png" alt="Prediction Markets & Event Probabilities" />
      <p align="center"><b>Prediction Markets &amp; Event Probabilities</b><br /><sub>Live read-only implied odds for FOMC rate decisions, macro &amp; tech milestones</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-disclosures-en.png" alt="Institutional 13F, Form 4 & Congress Holdings Disclosures" />
      <p align="center"><b>13F, Form 4 &amp; Congress Disclosures</b><br /><sub>22 tracked institutions (Berkshire, Himalaya, Oaktree...) with quarterly holding diffs</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-newsflash-en.png" alt="48-Hour Live Market Wire" />
      <p align="center"><b>48-Hour Live Market Wire</b><br /><sub>24/7 real-time financial newsflash with US, Portfolio &amp; Macro filters</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-sync-en.png" alt="End-to-End Encrypted Multi-Device Sync" />
      <p align="center"><b>Private Cross-Device Sync</b><br /><sub>End-to-end encrypted sync via Tailscale, Google Drive AppData, LAN, or WebDAV</sub></p>
    </td>
  </tr>
</table>

### Android Companion (Standalone, 25 MB)

<table>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-market-en.png" alt="Android Market & Research Suite" />
      <sub><b>Market &amp; Research Suite</b><br />Global indices, research tools &amp; source switcher</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-sentiment-en.png" alt="Android 8D Fear & Greed Sentiment Cockpit" />
      <sub><b>8D Fear &amp; Greed Cockpit</b><br />Live CNN F&amp;G gauge, VIX, SKEW &amp; 1Y trend</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-heatmap-en.png" alt="Android US Top-30 Heatmap" />
      <sub><b>US Top-30 Heatmap</b><br />Weighted by move %, market cap, or holdings</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-kline-en.png" alt="Android Pro Interactive K-Line" />
      <sub><b>Pro Interactive K-Line</b><br />5m–1M, 30D–250D, MA, BOLL, VOL, MACD, RSI &amp; KDJ</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-prediction-en.png" alt="Android Event Probabilities" />
      <sub><b>Event Probabilities</b><br />Live FOMC, macro &amp; market prediction odds</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-disclosures-en.png" alt="Android 13F, Form 4 & Congress Disclosures" />
      <sub><b>Public Disclosures</b><br />13F institutions, insider Form 4 &amp; Congress PTR</sub>
    </td>
  </tr>
</table>

---

## What Makes Gildstep Different

- **One Calm Place for Every Asset** — Track US, HK, and CN equities, ETFs, mutual/QDII funds, gold, crypto, cash accounts, and credit card bills/due reminders side by side, with instant `zh-CN` / `English` switching and 5 curated themes.
- **Built-In Market Research (No Paywall, No API Key Required)** — Public free market feeds with manual source switching, multi-timeframe K-line charts (`5m` to `1M`, `30D/60D/200D/250D`, `MA`, `BOLL`, `VOL`, `MACD`, `RSI`, `KDJ`), US market-cap heatmap, 8-factor market sentiment (Fear & Greed + VIX), 48-hour live news with bilingual translation, 7-day US Top-50 earnings calendar, fund look-through, and public 13F / Form 4 / congressional disclosures.
- **Fast Entry — However You Prefer** — Search and add with auto-filled live prices, import broker CSV/TSV statements, or scan holdings screenshots with **100% on-device offline Chinese/English OCR** on Android (nothing is ever uploaded).
- **Privacy When You Need It** — One click (or press `P` on desktop) hides every balance across all views and modals; optional device PIN / biometric lock, opt-in screenshot protection, and fail-closed read-only recovery if a database file is ever corrupted.
- **Optional Broker Connect (`Order Limit = 0` by Default)** — Connect official **Charles Schwab** or **Interactive Brokers** (Flex XML / Client Portal Gateway) with granular per-endpoint read switches, single-channel import safety guards, and read-only trading lock enabled by default.
- **Sync Directly Between Your Own Devices** — Pair your Windows PC and Android phone with a QR code + 6-digit verification code over **Tailscale**, **LAN Wi-Fi**, **Google Drive** (hidden encrypted AppData only), **WebDAV**, or local folder backups. Every record is encrypted with **AES-256-GCM** before leaving your device — we never run a sync server and never see your data.
- **Everyday Mode by Default, Pro Tools When You Want Them** — Start with a clean 5-tab workspace. Flip on **Pro Mode** in Settings anytime to unlock target-weight rebalancing, DCA historical backtesting, custom strategy lab, and a local read-only MCP bridge.

---

## Download & Get Started

Grab the latest release from **[GitHub Releases](https://github.com/suirinx/gildstep/releases/latest)**:

| Package | Platform | Size |
| :--- | :--- | ---: |
| `Gildstep-Setup-1.0.0.exe` | Windows x64 Installer | ~105 MB |
| `Gildstep-1.0.0-portable.exe` | Windows x64 Portable (no install) | ~105 MB |
| `Gildstep-Android-1.0.0.apk` | Android 8.0+ (`arm64-v8a` / `armeabi-v7a`, offline OCR built-in) | ~25 MB |
| `SHA256SUMS.txt` | SHA-256 verification checksums | — |

Verify your download if you like:

```powershell
Get-FileHash .\Gildstep-Setup-1.0.0.exe -Algorithm SHA256
```

---

## Build from Source

<details>
<summary><b>Developer commands (Windows PowerShell)</b></summary>

```powershell
# 1. Install desktop dependencies
npm --prefix desktop ci

# 2. Verify repository hygiene & icons
node scripts/check-clean-room.mjs
node scripts/verify-icons.mjs

# 3. Desktop typecheck, full unit tests & Windows build
npm --prefix desktop run typecheck
npm --prefix desktop test
npm --prefix desktop run dist:win

# 4. Android lint, unit tests, Release APK & 16 KB ELF page alignment check
Push-Location android
.\gradlew.bat :app:lintDebug :app:testDebugUnitTest :app:assembleRelease
Pop-Location
python scripts/check-apk-16kb.py android\app\build\outputs\apk\release\app-release.apk
```

</details>

---

## Privacy, Security & License

- Read [PRIVACY.md](./PRIVACY.md) and [SECURITY.md](./SECURITY.md) for our local-first privacy commitment, database recovery model, and vulnerability disclosure process.
- Released under the **MIT License** — see [LICENSE](./LICENSE) and [desktop/THIRD-PARTY-LICENSES.txt](./desktop/THIRD-PARTY-LICENSES.txt).
