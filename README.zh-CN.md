<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="星阶 Gildstep 图标" width="88" height="88" />

# 星阶 · Gildstep

### 属于你自己的多市场个人资产与投资账本（Windows & Android）

*这个月总资产涨了不少——到底有多少是真正赚到的，又有多少只是自己新转进去的？*

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/ci.yml?branch=main&style=flat-square&label=Windows%20CI)](https://github.com/suirinx/gildstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/gildstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/gildstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88-14191b?style=flat-square)](./PRIVACY.md)

**[下载 v1.0.0](https://github.com/suirinx/gildstep/releases/latest)** · **[English](./README.md)** · **[实机界面](#界面一览)** · **[核心特性](#星阶有什么不一样)** · **[本地构建](#从源码构建)**

<br />

<img src="./docs/screenshots/desktop-overview-zh.png" alt="星阶 Gildstep 桌面端资产总览" width="100%" />

</div>

---

## 为什么做「星阶」？

如果你的资产分散在好几个地方——美股券商里有一部分 ETF、场内/场外有几只纳指和黄金基金、银行卡里留着应急现金、还要记着几张信用卡的还款日——想搞清楚「我现在到底有多少钱、今年真正赚了几个点」，往往是一件特别折腾的事。

自己维护 Excel 碰到汇率和分红就容易算乱；云端记账软件动辄要注册、要月费，甚至要把全部身家明文传到别人的服务器上；很多工具把新转入的本金和投资收益混在一起，看着账户变大却算不清真实回报。

**星阶 · Gildstep** 想做一款反过来的产品：**完全开源、永久免费、数据只留在你自己手里，而且每天打开都很舒服。**

- **不用注册账号，没有订阅墙**：下载打开，30 秒录好第一笔持仓或导入对账单就能用，没有虚构的“演示假数据”添乱。
- **数据 100% 留在你的设备里**：账本直接存在本机 SQLite 里，不上传云端、无追踪统计、无广告；断网也能照常记账和复盘。
- **诚实算账，绝不糊弄**：严格区分「新存本金」和「真实收益」；遇到缺失行情或汇率，明明白白告诉你，绝不按 `1:1` 凑数或凭空编造涨跌。
- **电脑和手机都是完整独立端**：通勤路上用手机顺手录一笔或截图 OCR 导入，回家在电脑大屏看全盘配置与走势——想同步时，通过端到端加密直接在你自己的设备间同步。

---

## 界面一览

### Windows 桌面端

<table>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-market-zh.png" alt="全球行情与 8 维恐贪情绪驾驶舱" />
      <p align="center"><b>全球行情与 8 维恐贪情绪驾驶舱</b><br /><sub>核心指数、6 大选基研究工具、CNN 恐贪表盘、VIX/SKEW 与 52 周回撤</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-heatmap-zh.png" alt="美股龙头板块热力图" />
      <p align="center"><b>美股龙头板块热力图</b><br /><sub>30 只核心龙头标的，支持按涨跌幅、按市值、按我的持仓一键切换</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-prediction-zh.png" alt="事件概率与预测市场只读观察" />
      <p align="center"><b>事件概率（预测市场只读追踪）</b><br /><sub>美联储利率决议、宏观经济与科技大事件实时隐含概率与 24h 成交额</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-disclosures-zh.png" alt="机构 13F、高管 Form 4 与议员持仓披露" />
      <p align="center"><b>机构 13F / 高管 / 议员持仓披露</b><br /><sub>伯克希尔等 22 家机构季报持仓明细与新建、增减仓变动实时追踪</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="./docs/screenshots/desktop-newsflash-zh.png" alt="48 小时 7×24 实时财经快讯" />
      <p align="center"><b>48 小时 7×24 实时财经快讯</b><br /><sub>支持全市场、与我相关、美股、A/港股、宏观筛选，可接入 Agent 摘要</sub></p>
    </td>
    <td width="50%">
      <img src="./docs/screenshots/desktop-sync-zh.png" alt="私有端到端加密跨设备同步" />
      <p align="center"><b>私有端到端加密同步</b><br /><sub>支持 Tailscale 私有组网、Google Drive 隐藏空间、局域网与 WebDAV</sub></p>
    </td>
  </tr>
</table>

### Android 独立端（仅 25 MB，内置离线中英 OCR）

<table>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-sentiment-zh.png" alt="Android 8 维恐贪情绪驾驶舱" />
      <sub><b>8 维恐贪情绪监测台</b><br />CNN 恐贪表盘、VIX/SKEW 与近 1 年趋势</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-heatmap-zh.png" alt="Android 美股龙头热力图" />
      <sub><b>美股 Top 30 龙头热力图</b><br />按涨跌幅、市值、我的持仓面积加权</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-kline-zh.png" alt="Android 专业交互 K 线" />
      <sub><b>专业交互 K 线</b><br />5 分至月线、MA / BOLL / MACD / RSI / KDJ</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-prediction-zh.png" alt="Android 事件概率追踪" />
      <sub><b>事件概率（预测市场）</b><br />美联储议息与宏观热点实时隐含概率</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-disclosures-zh.png" alt="Android 持仓披露与伯克希尔 13F 明细" />
      <sub><b>持仓披露明细</b><br />13F 机构持仓、高管 Form 4 与议员申报</sub>
    </td>
    <td width="33%" align="center">
      <img src="./docs/screenshots/android-newsflash-zh.png" alt="Android 7×24 实时财经快讯" />
      <sub><b>48 小时 7×24 实时快讯</b><br />新浪·东财·Yahoo 聚合快讯实时滚动</sub>
    </td>
  </tr>
</table>

---

## 星阶有什么不一样？

- **一张屏看清所有资产**：支持 A 股、港股、美股、ETF、场外/QDII 基金、黄金、加密资产、银行现金与信用卡账单/还款日提醒，内置 5 套精致主题与一键中英文切换。
- **免费行情与研究工具开箱即用**：内置多路公网免费行情源并支持手动切换测速；提供 5 分至月线及 `30D/60D/200D/250D` 窗口的专业 K 线（`MA / BOLL / VOL / MACD / RSI / KDJ`）、三模式面积加权美股热力图、8 维市场情绪（恐惧贪婪 + VIX）、48 小时双语实时快讯、近 7 日美股 Top 50 财报日历、基金重仓穿透与 13F / 高管 Form 4 / 议员披露查询。
- **怎么顺手怎么记**：搜代码自动带出实时参考价并自动算总金额，支持券商 CSV/TSV 批量导入；Android 端更内置 **100% 本地离线中英 OCR**，直接识别持仓或成交截图，图片绝不上传任何云端。
- **随时保护你的隐私**：点击顶部小眼睛（桌面端按 `P` 键）瞬间隐藏全站金额与盈亏；支持应用 PIN / 生物识别锁、可选防截屏开关，并在极端数据库异常时自动切入只读保护防止二次损坏。
- **可选券商直连，默认只读防误操作**：支持按需接入 **嘉信理财（Charles Schwab）** 与 **盈透证券（IBKR Flex / Client Portal Gateway）**，每项可读数据权限均有独立开关，且双端默认锁定 `Order Limit = 0` 只读状态，防止任何意外下单。
- **多端同步，不经过第三方服务器**：手机扫桌面端二维码并核对 6 位短码即可建立加密信任，通过 **Tailscale**、**局域网 Wi-Fi**、**Google Drive 专属隐藏空间** 或 **WebDAV** 同步；所有记录在离开你的设备前均已完成 **AES-256-GCM** 端到端加密。
- **日常清爽，进阶够深**：默认只保留干净的日常导航；需要时在设置里一键开启**专业模式**，解锁目标权重再平衡、定投历史回测、策略实验室与本地只读 MCP 接口。

---

## 下载体验

前往 **[GitHub Releases](https://github.com/suirinx/gildstep/releases/latest)** 直接下载（全部免费开源）：

| 安装包 | 适用平台 | 大小 |
| :--- | :--- | ---: |
| `Gildstep-Setup-1.0.0.exe` | Windows x64 安装版 | 约 105 MB |
| `Gildstep-1.0.0-portable.exe` | Windows x64 绿色便携版（免安装） | 约 105 MB |
| `Gildstep-Android-1.0.0.apk` | Android 8.0+ 真机（`arm64-v8a` / `armeabi-v7a`，内置离线 OCR） | 约 25 MB |
| `SHA256SUMS.txt` | 发行包 SHA-256 完整性校验清单 | — |

下载后可用以下命令核对文件完整性：

```powershell
Get-FileHash .\Gildstep-Setup-1.0.0.exe -Algorithm SHA256
```

---

## 从源码构建

<details>
<summary><b>开发者本地构建命令（Windows PowerShell）</b></summary>

```powershell
# 1. 安装桌面端依赖
npm --prefix desktop ci

# 2. 运行洁净室与图标校验
node scripts/check-clean-room.mjs
node scripts/verify-icons.mjs

# 3. 桌面端类型检查、单元测试与打包
npm --prefix desktop run typecheck
npm --prefix desktop test
npm --prefix desktop run dist:win

# 4. Android Lint、单元测试、Release APK 与 16 KB 页对齐校验
Push-Location android
.\gradlew.bat :app:lintDebug :app:testDebugUnitTest :app:assembleRelease
Pop-Location
python scripts/check-apk-16kb.py android\app\build\outputs\apk\release\app-release.apk
```

</details>

---

## 隐私、安全与开源许可

- 请参阅 [PRIVACY.md](./PRIVACY.md) 与 [SECURITY.md](./SECURITY.md) 了解本地优先隐私边界、数据库保护机制与安全问题反馈方式。
- 本项目基于 **MIT License** 开源 — 详见 [LICENSE](./LICENSE) 与 [desktop/THIRD-PARTY-LICENSES.txt](./desktop/THIRD-PARTY-LICENSES.txt)。
