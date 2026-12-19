<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="Gildstep" width="80" height="80" />

# Gildstep

See your investments, cash and upcoming bills in one place.

**[Download for Windows or Android](https://github.com/suirinx/gildstep/releases/latest) · [What’s new](./CHANGELOG.md) · [简体中文](./README.zh-CN.md)**

<img src="./docs/screenshots/desktop-overview-en.png" alt="Gildstep overview" width="100%" />

</div>

## How much did your investments earn this month?

A transfer from savings and a dividend can both make your balance go up. Gildstep separates deposits, investment returns and currency effects. You can also see how much cash you have left after setting aside money for upcoming bills.

### Start with one holding

1. Choose a base currency and add an account. Enter opening positions if you don’t have your full trading history.
2. Import a statement and review the entries before saving. You can also add a trade on your phone as it happens.
3. Open the overview to see your allocation and returns. Data Health flags missing prices and stale exchange rates so you can check them.

Windows and Android each work on their own. No sign-up is required, and you can keep records offline. Your ledger stays on your device by default. Turn on end-to-end encrypted sync to use both devices. Before switching devices, export an encrypted backup and keep the passphrase somewhere safe.

### A look inside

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

<details>
<summary>See the Android app</summary>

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

</details>

## Downloads and updates

Choose the Windows installer, portable edition or Android APK on the [releases page](https://github.com/suirinx/gildstep/releases/latest). In the 1.1 test edition, open **Settings → Software updates** to review the latest stable release. Downloads are verified before installation. Lab and stable editions use separate ledgers and update packages.

## Connecting a broker

Schwab and Interactive Brokers connections are optional and start in read-only mode. Quotes may be delayed. A submitted order may still be unfilled. If a response is unclear, check orders and fills at your broker before trying again.

## Open source and privacy

Gildstep uses the [MIT license](./LICENSE). Read the [privacy guide](./PRIVACY.md), [security policy](./SECURITY.md) and [third-party notices](./desktop/THIRD-PARTY-LICENSES.txt), or [contribute](./CONTRIBUTING.md).

<details>
<summary>Build the separate Lab edition</summary>

```powershell
npm --prefix desktop ci
npm --prefix desktop run dist:lab
Push-Location android
.\gradlew.bat assembleRelease -PgildstepLab=true
Pop-Location
```

</details>
