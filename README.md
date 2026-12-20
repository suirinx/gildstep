<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep" width="80" height="80" />

# Gildstep

See your investments, cash and recurring plans in one place.

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Windows CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/ci.yml?branch=main&style=flat-square&label=Windows%20CI)](https://github.com/suirinx/gildstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/gildstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Privacy: Local-First](https://img.shields.io/badge/Privacy-Local--First-14191b?style=flat-square)](./PRIVACY.md)

**[Downloads](#downloads-and-updates) · [What’s new](./CHANGELOG.md) · [简体中文](./README.zh-CN.md)**

<img src="./docs/screenshots/desktop-overview-en.png" alt="Gildstep overview" width="100%" />

</div>

## How much did your investments earn this month?

A transfer from savings and a dividend can both make your balance go up. Gildstep separates deposits, investment returns and currency effects. You can also set aside cash for recurring obligations so you know how much is genuinely available to invest.

> Looking for dedicated credit card statement tracking and due-date reminders? Credit card management has been extracted into our standalone sister app **CardStep (卡阶 · CardStep)** so Gildstep stays focused on investment portfolios and personal net worth.

### Start with one holding

1. Choose a base currency and add an account. Enter opening positions if you don’t have your full trading history.
2. Import a statement and review the entries before saving. You can also add a trade on your phone as it happens.
3. Open the overview to see your allocation and returns. Each quote shows its source and freshness, and missing prices are highlighted with a one-click jump to review or fill them in.

Windows and Android each work on their own. No sign-up is required, and you can keep records offline. Your ledger stays on your device by default. Turn on end-to-end encrypted sync to use both devices, see sync progress per device or folder, and resume if a sync is interrupted. Before switching devices, export an encrypted backup and keep the passphrase somewhere safe.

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
| **Android 64-bit APK (Recommended)** | Android 8.0+ (`arm64-v8a`) | Compact ~18.2 MB build with full offline OCR and optional encrypted sync; 32-bit and universal APKs are also on the releases page |

In Settings, open **About & Updates** (or **Software Updates** on Android) to review release notes and automatically match, verify and install updates. Desktop also includes a built-in **Smart Steward** and optional guarded local MCP collaboration for historical ledger contradiction checks, beginner portfolio checkups, and one-click undo rollback.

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
