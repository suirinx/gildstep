<div align="center">

<img src="./docs/assets/gildstep-k2-master.svg" alt="星阶 Gildstep K2 图标" width="96" height="96" />

# 星阶 · Gildstep

### 面向 Windows 与 Android 的本地优先多市场个人资产与投资账本

**这个月总资产涨了——到底哪些是真正赚到的，哪些只是新存进去的？**

[![Release](https://img.shields.io/github/v/release/suirinx/gildstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/gildstep/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20Android-14191b?style=flat-square)](https://github.com/suirinx/gildstep/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-75b89a?style=flat-square)](./LICENSE)
[![Build Attestations](https://img.shields.io/badge/Provenance-SLSA%20Verified-4f6b92?style=flat-square)](https://github.com/suirinx/gildstep/attestations)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local--First-14191b?style=flat-square)](./PRIVACY.md)

**[下载 Windows 与 Android](https://github.com/suirinx/gildstep/releases/latest)** · **[English](./README.md)** · **[快速开始](#快速开始)** · **[多端端到端加密同步](#多端端到端加密同步)** · **[更新日志](./CHANGELOG.md)**

</div>

---

## 为什么选择星阶（Gildstep）？

**星阶 · Gildstep** 将 A 股、港股、美股、ETF、场外基金、黄金、加密资产、银行现金与信用卡账单统一收拢在 **Windows 桌面端**与 **Android 独立端**的本地账本中——**无需注册账号、无订阅墙、零遥测、零虚构示范账本，双端 100% 离线可用**。

### 三条永久产品公理
1. **任意设备录入即正式入账**：在 Windows 或 Android 任意一端确认保存的交易，立即写入本机 SQLite 主账本并更新持仓、现金与收益，无需等待另一端人工审阅。
2. **故障绝不静默丢账或造假**：缺失行情、缺失汇率（绝不按 `1:1` 凑数）、网络中断、同步冲突或数据库损坏，一律诚实提示并执行 Fail-Closed 只读保护。
3. **零门槛完全离线可用**：不注册、不联网、不配置 AI Key、不配对其他设备，即可完整使用双端全部核心记账与分析功能。

---

## 核心能力

| 维度 | 能力说明 |
| :--- | :--- |
| **零样本冷启动** | 全新安装零虚构账户/持仓/收益曲线；通过 3 步极简引导快速设定语言、本位币、涨跌配色、主题与估值时区，支持在记账表单内联建户。 |
| **双端统一确定性金融内核** | Desktop（TypeScript `BigInt`）与 Android（Kotlin `BigInteger`）共享同一份黄金测试向量与银行家舍入（`QTY_SCALE=1e8`、`PRICE_SCALE=1e6`、`FX_SCALE=1e6`，`JPY`/`KRW` 0 位小数，8 字段 `InstrumentIdentity`，无时钟同日全序）。 |
| **Windows 清爽桌面端** | 默认 5 项清爽主导航（**总览 · 持仓 · 流水 · 收益 · 计划**）、`Ctrl+K` 中文/拼音搜股、`+ 记一笔`、`P` 键全域隐私脱敏、白话收益归因瀑布、11 项数据健康中心；设置页提供默认关闭的**「专业模式」**（再平衡实验室、22 套量化策略、多模型研报、券商 API、46-tool 本地 MCP 与独立模拟盘）。 |
| **Android 离线全能独立端** | 独立 `SQLiteOpenHelper` WAL 主账本（`gildstep_ledger.db`）与可重建行情缓存（`gildstep_market_cache.db`）、15 项本地独立计算、5 项带文字标签底栏（**总览 · 持仓 · ＋ · 流水 · 收益**）、内置零 GMS 离线中英 OCR 截图记账（全量 `.so` 通过 16 KB 内存页校验）、全券商 CSV 导入预设、Fail-Closed 生物识别 + 必填 PIN 锁、`FLAG_SECURE` 防截屏与零明文 Glance 微件。 |
| **双券商官方 API（默认只读锁 + 可读数据权限矩阵 + 可选实盘交易）** | 可选接入 **嘉信理财 Charles Schwab**（桌面端与 Android 手机独立直连 `api.schwabapi.com` OAuth 2.0：账户/持仓/委托/流水/期权链，按需开启实时行情、桌面端 `1m–1mo` / Android 端 `5m–1mo` K 线、涨跌榜、市场时段与基本面；注：Schwab 公开 REST API 不提供新闻流）与 **盈透证券 IBKR**（桌面端仅连本机回环 `127.0.0.1`/`localhost` Client Portal Gateway、7 日成交执行、按需 FYI 通知与官方 Flex；Android 端支持官方 Flex 及允许范围内的私有主机 Client Portal Gateway — 含回环、RFC1918 局域网、链路本地、Tailscale 及受限局域网域名 — 支持系统 CA 信任链 HTTPS 或自签名固定 SHA-256 证书指纹两种 TLS 模式，Android 端 IBKR OAuth Direct 禁用实盘下单）。全部可读接口均受用户可控的**可读 API 数据权限开关矩阵**约束（Schwab 与 IBKR Client Portal Gateway 在端点与查询参数层面严格阻断关闭项并实现零网络请求；IBKR Flex 按已开启分节过滤单次拉取的 Flex XML，全部分节关闭时零网络请求）。双端默认开启 `Order Limit = 0` 只读安全锁；显式解锁后仍强制执行两步人工确认（桌面端：90 秒 Plan A 超时、一次性随机数、完整规范订单 SHA-256 摘要、有状态 IBKR 风险提示复核，所有动作写入严格白名单脱敏的 `broker-live-audit.jsonl`；Android 端：120 秒冻结预览与二次确认）。 |
| **对等端到端加密同步（Operation Log v1）** | 采用 `scrypt + HKDF-SHA256 + AES-256-GCM` 封装 `.gsop`（`GSOP1`）与 `.gsbackup`（`GSBACKUP`），具备 5 状态独立游标、14 类按资产桶隔离冲突引擎、跨账户转账 `batchId` 原子配对、恢复口令签发的 `keyEpoch` 轮换与设备吊销，支持 **Tailscale**、**Google Drive**、**局域网 LAN**、**HTTPS WebDAV** 与 **SAF 目录树**。 |

---

## 快速开始

### 普通用户
1. 前往 [GitHub Releases](https://github.com/suirinx/gildstep/releases/latest) 下载 `Gildstep-Setup-1.0.0.exe`（Windows 安装包）、`Gildstep-1.0.0-portable.exe`（绿色便携版）或 `Gildstep-Android-1.0.0.apk`（Android 8.0+ / API 26+，零 GMS，16 KB 页对齐）。
2. 结合同版本 `SHA256SUMS.txt` 与 GitHub Build Provenance Attestations 校验文件完整性。
3. 打开应用完成 3 步快速设置，即可开始记录持仓/交易、导入券商 CSV/截图，或按需配对多端同步。

### 开发者本地构建（Windows PowerShell）

```powershell
# 安装桌面端依赖
npm --prefix desktop install

# 运行洁净开源扫描与 K2 图标校验
node scripts/check-clean-room.mjs
node scripts/verify-icons.mjs

# 桌面端类型检查、单元测试与打包
npm --prefix desktop run typecheck
npm --prefix desktop test
npm --prefix desktop run dist:win

# Android Lint、单元测试、R8 Release APK 与 16 KB ELF 校验
Push-Location android
.\gradlew.bat lintDebug testDebugUnitTest assembleRelease
Pop-Location
python scripts/check-apk-16kb.py android\app\build\outputs\apk\release\app-release.apk
```

---

## 多端端到端加密同步

- **Tailscale 直连（推荐）**：支持 Serve HTTPS（仅监听 `127.0.0.1`）与 Tailscale 虚拟网卡 IP 直连（`100.64.0.0/10` / `fd7a:115c:a1e0::/48`），通过 Ed25519+X25519 双向认证与 6 位短码确认建立永久设备信任。
- **Google Drive REST v3**：默认仅申请 `drive.appdata` 写入不透明随机命名密文对象，按需增量申请 `drive.file` 导出加密 `.gsbackup`，并支持桌面/自编译 BYO Google Cloud OAuth 配置。
- **更多同步方式**：局域网 LAN 直连、HTTPS WebDAV（`ETag`/`If-Match`）与 Android SAF 目录树（`ACTION_OPEN_DOCUMENT_TREE`）。

---

## 隐私与安全

请参阅 [PRIVACY.md](./PRIVACY.md) 与 [SECURITY.md](./SECURITY.md) 了解本地隔离边界、数据库损坏只读恢复机制以及安全漏洞私密披露流程。

## 开源许可

MIT License — 详见 [LICENSE](./LICENSE) 与 [desktop/THIRD-PARTY-LICENSES.txt](./desktop/THIRD-PARTY-LICENSES.txt)。
