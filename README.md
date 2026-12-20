<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep" width="80" height="80" />

# Gildstep

See your investments, cash and recurring plans in one place.

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/ci.yml?branch=main&style=flat-square&label=Desktop%20CI)](https://github.com/suirinx/gildstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/gildstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Privacy: Local-First](https://img.shields.io/badge/Privacy-Local--First-14191b?style=flat-square)](./PRIVACY.md)

**[Downloads](#downloads-and-updates) · [What’s new](./CHANGELOG.md) · [简体中文](./README.zh-CN.md)**

<img src="./docs/screenshots/desktop-overview-en.png" alt="Gildstep overview" width="100%" />

</div>

## How much did your investments earn this month?

A transfer from savings and a dividend can both make your balance go up. Gildstep separates deposits, investment returns and currency effects. You can also set aside cash for recurring obligations so you know how much is genuinely available to invest.

> Looking for dedicated credit card statement tracking and due-date reminders? Credit card management has been extracted into our standalone sister app **CardStep (卡阶 · CardStep)** so Gildstep stays focused on investment portfolios and personal net worth.

### Start with one holding — or try the isolated demo first

1. **Try Demo Portfolio** in one click from the welcome screen to explore multi-market analytics, dividend forecasts, and stress tests inside a physically separated demo database without touching your real books.
2. Or choose a base currency, add an account, and import statements from **18 built-in broker & fund CSV presets** (with sample CSV templates) or enter trades with **Natural Language Quick Entry** and review every parsed draft before saving.
3. Open **Overview** and **Deep Analytics** to compare TWRR vs annualized MWRR (XIRR) against S&P 500, Nasdaq-100, and CSI 300, inspect exact 3-factor attribution (Price + FX + Net Dividends - Fees), organize holdings with **Strategy Tags & Goal Buckets**, and test What-If market shocks or Lump-Sum vs DCA schedules.

Windows, macOS, and Android each work offline on their own with no sign-up required. Your ledger stays on your device by default. When you want end-to-end encrypted sync across devices, pick your local **Google Drive**, **OneDrive**, **iCloud Drive**, or **Dropbox** folder — or configure an **S3-compatible bucket** (Cloudflare R2, Aliyun OSS, Tencent COS, AWS S3, MinIO) — using **Locked Snapshot Overwrite Mode** (`gildstep-sync-snapshot.gsenc`): every push or pull shows a mandatory confirmation preview, automatically saves a local recovery backup first, and keeps **Broker API accounts listed and protected separately**.

### Desktop showcase

<table>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-market-en.png" alt="Markets" /><br /><sub>Markets</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-heatmap-en.png" alt="Sector heatmap" /><br /><sub>Sector heatmap</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-prediction-en.png" alt="Market expectations" /><br /><sub>Market expectations</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-disclosures-en.png" alt="Holdings disclosures" /><br /><sub>Holdings disclosures</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-newsflash-en.png" alt="News" /><br /><sub>News</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-sync-en.png" alt="Device sync" /><br /><sub>Device sync</sub></td>
  </tr>
</table>

### Android companion

<table>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-sentiment-en.png" alt="Market sentiment" /><br /><sub>Market sentiment</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-heatmap-en.png" alt="Sector heatmap" /><br /><sub>Sector heatmap</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-kline-en.png" alt="Price charts" /><br /><sub>Price charts</sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-prediction-en.png" alt="Market expectations" /><br /><sub>Market expectations</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-disclosures-en.png" alt="Holdings disclosures" /><br /><sub>Holdings disclosures</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-market-en.png" alt="Global markets" /><br /><sub>Global markets</sub></td>
  </tr>
</table>

## Downloads and updates

| Package | Platform | Notes |
| :--- | :--- | :--- |
| **Windows Installer** | Windows 10 / 11 (x64) | Standard setup wizard on the [releases page](https://github.com/suirinx/gildstep/releases/latest) |
| **Windows Portable** | Windows 10 / 11 (x64) | Single executable tuned for fast launch without installation; updates open the verified download folder |
| **macOS Apple Silicon** | macOS 13+ (`arm64` `.dmg`) | Native Apple Silicon build with macOS menus and `Cmd+,` shortcuts |
| **macOS Intel** | macOS 13+ (`x64` `.dmg`) | Native Intel Mac build on the [releases page](https://github.com/suirinx/gildstep/releases/latest) |
| **Android 64-bit APK (Recommended)** | Android 8.0+ (`arm64-v8a`) | Compact build with full offline OCR and optional encrypted cloud/S3 sync; 32-bit and universal APKs are also on the releases page |

In Settings, open **About & Updates** (or **Software Updates** on Android) to review release notes and automatically match, verify and install updates. The built-in **Smart Steward** supports optional Direct HTTPS API Keys (OpenAI-compatible, Anthropic, Gemini — encrypted strictly in your OS secure vault), local CLI assistants, switchable **Full Data Sharing** vs **Redacted Summary** modes, scheduled **Weekly Patrol Briefs**, and guarded local MCP collaboration with one-click undo rollback.

## Connecting a broker

Schwab and Interactive Brokers connections are optional and start in read-only mode. Live order placement is turned off by default behind an opt-in Beta switch for testing purposes only. Quotes may be delayed, and a submitted order may still be unfilled. If a broker response is unclear or times out, Gildstep pauses further orders and highlights a Pending Order Check reminder so you can verify orders and fills directly with your broker before retrying.

## Open source and privacy

Gildstep uses the [MIT license](./LICENSE). Read the [privacy guide](./PRIVACY.md), [security policy](./SECURITY.md) and [third-party notices](./desktop/THIRD-PARTY-LICENSES.txt), or [contribute](./CONTRIBUTING.md).

<details>
<summary>Build from source (Windows PowerShell)</summary>

```powershell
npm --prefix desktop ci
npm --prefix desktop run dist:win
Push-Location android
.\gradlew.bat assembleRelease
Pop-Location
```

</details>
