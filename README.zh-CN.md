<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="星阶 · Gildstep" width="80" height="80" />

# 星阶 · Gildstep

把分散在不同账户里的投资、现金和周期计划放在一起看。

[![版本](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=%E7%89%88%E6%9C%AC)](https://github.com/suirinx/gildstep/releases/latest)
[![Windows CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/ci.yml?branch=main&style=flat-square&label=Windows%20CI)](https://github.com/suirinx/gildstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/gildstep/actions/workflows/android-ci.yml)
[![MIT 许可](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-75b89a?style=flat-square)](./LICENSE)
[![本地优先隐私](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88-14191b?style=flat-square)](./PRIVACY.md)

**[下载安装](#下载与更新) · [更新记录](./CHANGELOG.md) · [English](./README.md)**

<img src="./docs/screenshots/desktop-overview-zh.png" alt="星阶资产总览" width="100%" />

</div>

## 这个月多出来的钱，有多少是赚的？

月初转进一笔钱，月底又收到分红。打开星阶，你能把存入的本金、投资收益和汇率变化分开看。每月固定支出快到期时，还可以看看留足预留之后，手上有多少钱可以安排。

> 如需专门管理多张信用卡账单与还款日提醒，原信用卡功能已独立拆分为姊妹应用 **卡阶 · CardStep**，让星阶更专注于投资组合、现金预留与个人净资产。

### 从一笔持仓开始

1. 选好记账币种，建一个账户。已有的股票或基金可以直接填期初持仓，不用从第一笔交易补起。
2. 有对账单就导入，核对预览再保存。平时也可以直接在手机上记一笔。
3. 打开总览看资产分布和收益。每条行情都会标明来源与更新时间，遇到缺价时在总览就能一键跳转查看或手动补上。

Windows 和 Android 都能单独使用。无需注册，离线也能记账。账本默认保存在本机，需要时可以开启端到端加密同步，按设备或目录查看同步进度，中断后也能继续。换机前记得导出加密备份，妥善保管口令。

### 桌面端界面

<table>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-market-zh.png" alt="全球行情" /><br /><sub>全球行情</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-heatmap-zh.png" alt="板块热力图" /><br /><sub>板块热力图</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-prediction-zh.png" alt="市场预期" /><br /><sub>市场预期</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-disclosures-zh.png" alt="持仓披露" /><br /><sub>持仓披露</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-newsflash-zh.png" alt="财经快讯" /><br /><sub>财经快讯</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-sync-zh.png" alt="设备同步" /><br /><sub>设备同步</sub></td>
  </tr>
</table>

### Android 端界面

<table>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-sentiment-zh.png" alt="市场情绪" /><br /><sub>市场情绪</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-heatmap-zh.png" alt="板块热力图" /><br /><sub>板块热力图</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-kline-zh.png" alt="行情与 K 线" /><br /><sub>行情与 K 线</sub></td>
  </tr>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-prediction-zh.png" alt="市场预期" /><br /><sub>市场预期</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-disclosures-zh.png" alt="持仓披露" /><br /><sub>持仓披露</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-newsflash-zh.png" alt="财经快讯" /><br /><sub>财经快讯</sub></td>
  </tr>
</table>

## 下载与更新

| 版本 | 适用平台 | 说明 |
| :--- | :--- | :--- |
| **Windows 安装版** | Windows 10 / 11 (x64) | 标准安装向导，前往[发布页](https://github.com/suirinx/gildstep/releases/latest)下载 |
| **Windows 便携版** | Windows 10 / 11 (x64) | 免安装单文件，优先保障冷启动打开速度，更新校验完成后直接打开文件所在位置 |
| **Android 64 位安装包（推荐）** | Android 8.0+ (`arm64-v8a`) | 约 18.2 MB 精简包，完整内置离线中英文识别，独立离线可用；发布页另附 32 位与通用包 |

在设置中打开「软件更新与关于」（Android 为「软件更新」），即可查看更新说明、自动匹配对应安装包并决定何时下载、校验和安装。桌面端同时内置「智能管家」与可选的本地受控 MCP 协同能力，可一键排查历史账单矛盾、做持仓体检并随时一键撤销。

## 连接券商之前

连接嘉信理财或盈透证券是可选的，默认只读。券商实盘下单默认关闭，仅在手动开启测试版（Beta）开关后供测试使用。行情可能存在延迟，发出委托也不代表已经成交。如果没有收到明确回执或请求超时，星阶会暂停继续下单并弹出「待核对订单」提醒，方便你先在券商处核对委托和成交记录，避免重复下单。

## 开源与隐私

项目采用 [MIT 许可](./LICENSE)。查看[隐私说明](./PRIVACY.md)、[安全反馈](./SECURITY.md)、[第三方许可](./desktop/THIRD-PARTY-LICENSES.txt)或[参与开发](./CONTRIBUTING.md)。

<details>
<summary>从源码构建（Windows PowerShell）</summary>

```powershell
npm --prefix desktop ci
npm --prefix desktop run dist:win
Push-Location android
.\gradlew.bat assembleRelease
Pop-Location
```

</details>
