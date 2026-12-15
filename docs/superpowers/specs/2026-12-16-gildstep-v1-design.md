# 星阶 · Gildstep v1.0.0 全面重塑正式设计文档

> **版本**：v1.0.0（Design Lock — 已通过 Builder Check 架构审查）
> **日期**：2026-12-16
> **状态**：已完成 `/grill-me` 全部决策锁定、历史审计吸收与独立构建审查（Builder Check），**待你最终批准后立即进入分阶段实施计划并启动 `/swarm` 多智能体并行推进**。
> **只读参考底座**：`<prior-reference-repo>`（完整保留不动，绝不反向污染）；全新干净仓库将建于 `<repo-root>`（批准后将本文档同步提交至新仓 `docs/superpowers/specs/2026-12-16-gildstep-v1-design.md`）。

---

## 1. 产品意图、永久原则与品牌身份锁定

### 1.1 为什么彻底重塑
现有底座已沉淀扎实的底层金融工程（定点数运算、复式账本、冲销、可投现金瀑布、22 套量化策略、46-tool 本地 MCP、多市场行情、损坏只读保护、离线中文拼音检索、组合时光机等），但普通个人投资者在双端感受到的体验与底层实力存在严重断层：
1. 首次启动强行展示虚构示范账本与重度工程工作台，普通人无法零负担开始记账；
2. Android 端缺乏独立 SQLite 主账本、独立实时行情与完整写能力，被迫依赖桌面端人工审阅草稿队列，且底层投影人为截断为近 100 条流水 / 12 个月日历 / 365 个净值点；
3. 缺少原生 Google Drive 与 Tailscale 同步，且源码审计暴露出 6 项 P0 缺陷（含双端价格精度相差 100 倍、明文待传草稿、整文件覆盖竞态、生物识别异常放行等）与多项 P1 事件溯源原位改写隐患。

### 1.2 三条永久产品公理（Product Invariants）
1. **任意设备录入即正式入账**：用户在任意一台已解锁设备上确认提交的正常交易，立即成为该设备的正式账本记录并刷新全部持仓、现金与收益，绝不等待另一台设备人工二次审批。
2. **故障绝不静默丢账或造假**：任何软件异常、网络中断、同步冲突、行情缺失或数据库损坏，都绝不允许静默删除、覆盖或编造个人金融数据。
3. **零门槛完全离线可用**：用户始终可以在不注册账号、不联网、不配置 AI、不配对其他设备的情况下，完整使用桌面端与 Android 端的全部核心资产管理功能。

### 1.3 已锁定的品牌与物理隔离标识

| 维度 | 锁定值 | 说明 |
| :--- | :--- | :--- |
| **中文品牌名** | **星阶** | 紧扣 K2 图标的“三阶资产柱 + 柱顶四角星芒”，简短克制 |
| **英文品牌名** | **Gildstep** | `Gild`（拉丝香槟鎏金）+ `Step`（复利阶梯），全网软件/金融初筛零撞名（正式上架商店前按需做商标复核） |
| **目标 GitHub 仓库** | `suirinx/gildstep`（MIT 公开仓） | 本地全新开发目录 `<repo-root>`，单根干净历史直接 `v1.0.0` 起步 |
| **旧仓隐藏与切换时机** | `<prior-archive-repo>` → `PRIVATE` | **发版前硬停顿**：本地完成 6 阶段开发与全量 L3 打包验收后停在发版前，经用户最终拍板后再统一公开 `suirinx/gildstep` 发布 `v1.0.0` 并将 `<prior-archive-repo>` 切为 Private 私有归档 |
| **Desktop `appId` / `productName`** | `io.github.suirinx.gildstep` / `Gildstep` | Windows 数据目录 `%APPDATA%\Gildstep`，主账本 `data/gildstep.db`，更新检查指向 `suirinx/gildstep`，与旧目录完全物理隔离 |
| **Android `applicationId` / `namespace`** | `io.github.suirinx.gildstep` | `versionCode = 10000`，`versionName = "1.0.0"`，`minSdk = 26`，`targetSdk = 35`，`compileSdk = 36` |
| **协议与文件格式** | `schemaVersion = 1`、`syncProtocolVersion = 1`、`rulesVersion = 1` | 单一版本真源（杜绝文档与代码版本漂移）；离线备份 `.gsbackup`（魔数 `GSBACKUP`），操作日志包 `.gsop`（魔数 `GSOP1`） |
| **图标蓝本与多端母版** | **K2**（[gildstep-k2-master.svg](../../assets/gildstep-k2-master.svg)） | 重绘 1024×1024 精确矢量 SVG 母版：深松石炭黑底 `#14191B` + 对称拉丝香槟金开口护环 `#D6B872` + 鼠尾草绿/暖象牙/暖香槟三阶圆润柱 + 最高柱顶翠金四角星芒 |
| **Windows / Android 图标导出** | **EXE 9 档尺寸** + **APK 自适应/单色** | Windows `.ico` 覆盖 **`16 / 20 / 24 / 32 / 40 / 48 / 64 / 128 / 256` px**（含 125% DPI 所需的 `20`/`40`px）+ 512px PNG；Android 含 `108dp` Adaptive（主体严守 `66dp` 安全区）、Android 13+ Monochrome 单色矢量与全密度 WebP，并在深色/浅色/灰底/系统主题色下逐一验真 |
| **本地测试 AVD 约定** | `ANDROID_AVD_HOME=<ANDROID_AVD_HOME>` | 复用已就绪的 Pixel 6 API 35 AVD 做安装、冷启动、`font_scale=1.3` 与 UI 实测 |

### 1.4 永久红线（Clean-Room & Security Redlines）
- **洁净开源内容**：新仓全部源码、注释、界面文案、测试、`README`、`CHANGELOG`、`docs/acceptance.md` 与 Release Notes 中，**严禁出现任何竞品软件名、内部模型/工具代号、旧品牌 `prior-baseline` / `旧基线` / `.legacy-backup` / `.legacy-draft`**（同时完整保留所有开源依赖的第三方许可声明）。
- **零密钥入仓**：绝不提交任何 OAuth 机密、密钥文件、`.db`、`.keystore` 或用户私有数据。
- **隐私脱敏金丝雀**：全链路（桌面视图/弹窗/输入框/校验报错/分享卡 + Android 视图/微件/通知/日志）均通过金丝雀数值 **`8362517`** 零泄露自动化验证。
- **零 Emoji UI 图标**：所有界面图标统一使用矢量图标库（Lucide / Material Icons）或自定义 SVG，对比度 ≥ 4.5:1，数字强制等宽 `tabular-nums`。

---

## 2. 目标、非目标与架构总选型

### 2.1 非目标（Non-Goals）
- 不建设中心化托管 SaaS 同步服务器或付费订阅同步墙；
- 不在 Windows 宿主机运行 Apple/Xcode 构建（协议保持语言中立以兼容未来 macOS CI 扩展）；
- 不提供旧 `prior-baseline` 账本或 `.legacy-backup` 自动迁移；
- 不引入社区动态、资讯弹窗、理财广告或任何“首次打开先配 AI Key”的配置墙；
- 不允许在缺失汇率时以 `1:1` 原值兜底估值。

### 2.2 四项核心架构选型与边界

#### 1. 四条硬分层依赖边界（Hard Layering Boundaries）
- **金融核心层**：零依赖 UI、网络或 SQLite（纯函数 + 确定性定点数）；
- **同步核心层**：零依赖任何具体云盘或网络传输通道；
- **传输适配器层（`SyncTransport`）**：零理解交易或金融业务语义，只负责安全运送加密对象与进度头；
- **UI 展示层**：绝不直接读写 SQLite，全部通过类型化 Repository / Service / IPC。

#### 2. Android 持久化、离线全能定位与计算路线选型
- **选定**：继续 **原生 Kotlin `2.3.20` + Jetpack Compose + Material 3 + 原生 `SQLiteOpenHelper`（WAL + 自定义 Fail-Closed `DatabaseErrorHandler` + Android Keystore AES-256-GCM 封装敏感凭证与待传加密操作包）+ 原生 `BigInteger` 确定性金融内核**，并按用户确认的**「离线全能版」定位**（接受 R8 Release APK 体积在 25–40 MB+ 区间）内置零 GMS 离线 OCR 引擎与全套券商导入预设。
- **核心权衡与护栏**：
  - 持久化采用原生 `SQLiteOpenHelper`（与现有 AGP `9.0.1` + Kotlin `2.3.20` 零 KSP 插件冲突），严格落地等价 Room 护栏：彻底禁止破坏性自动迁移、严格接管 `DatabaseErrorHandler`（阻止系统删除损坏数据库文件，仅在隔离副本做完整性校验）、所有读写与计算强制 `Dispatchers.IO`/`Dispatchers.Default` 离主线程执行、显式分页查询 + `StateFlow` 响应式失效通知；
  - **零 GMS 离线 OCR + 16 KB 内存页强校验**：内置静态打包、不依赖 Google Play Services 的中英离线 OCR 引擎（首选 `com.google.mlkit:text-recognition-chinese` 最新静态包 + `androidx.camera:camera-core:1.4.2` 以上，同时在阶段 2/5 强制执行自动化 ELF `p_align >= 16384` 全量 `.so` 扫描；若该包内任何 `.so` 未满足 16 KB 对齐则自动切换至通过 16 KB 校验的纯离线中英 OCR 打包方案，并同时保留可选 Ollama / BYOK 视觉模型增强入口）；
  - **拆分单体 ViewModel**：将旧版单一 `LegacyMainViewModel.kt` 拆分为按任务划分的独立 ViewModel 与领域服务（`OnboardingViewModel`、`OverviewViewModel`、`HoldingsViewModel`、`LedgerViewModel`、`ReturnsViewModel`、`PlanViewModel`、`QuickRecordViewModel`、`ImportOcrViewModel`、`SyncViewModel`、`SettingsViewModel`），消除全局状态引起的过度重组。

#### 3. 混合对等同步引擎选型
- **选定**：**不可变金融操作日志（Operation Log v1）+ Outbox/Inbox + 因果版本向量（Version Vector）+ HLC（仅限非经济字段稳定排序）+ CRDT Set（标签与自选股）+ LWW（低风险展示偏好）+ 领域财务校验器（超卖/守恒/去重/对账锁定）+ 内容摘要与全历史压缩检查点**。
- **为什么拒绝纯 LWW 与纯单元格 CRDT**：纯 LWW 在双端离线改同一笔记录或同仓卖出时会静默丢单；纯单元格 CRDT 拆分证券成交的数量/单价/手续费会拼出两端都未录过的畸形交易。

#### 4. 双端总体架构图

```mermaid
flowchart TB
    subgraph Desktop["Windows 桌面端 (Electron 45 + React 19 + TS + node:sqlite)"]
        DUI["普通人 5 项主导航 + 零样本 3 步引导<br/>(设置中「专业模式」默认关闭: 22套量化/AI研报/46-tool MCP/券商直连)"]
        DK["TS 定点数金融内核 + 不可变 Operation Log<br/>+ 白话归因瀑布 + 11项数据健康中心 + 组合时光机"]
        DS["9 模块解耦同步引擎<br/>Coordinator / OpStore / Validator / Merge / Conflict / Checkpoint / Device / Key / Recovery"]
        DDB[("gildstep.db (主账本 WAL)<br/>market-cache.db (可重建缓存)<br/>research.db / paper.db (可选隔离库)")]
    end

    subgraph Android["原生 Android 离线全能端 (Kotlin 2.3 + Compose + SQLiteOpenHelper)"]
        AUI["5 项带文字标签底栏 + 零样本 3 步引导<br/>纯卡片化布局 + 离线 OCR & 全券商 CSV 导入 + 零明文 Glance 微件"]
        AK["Kotlin BigInteger 金融内核 (15项独立计算)<br/>+ 独立多市场行情/FX 容灾 + 不可变 Operation Log"]
        AS["对等 Sync Engine (Outbox/Inbox + 5状态游标 + WorkManager 唯一队列)"]
        ADB[("gildstep_ledger.db (主账本 WAL + Fail-Closed 保护)<br/>gildstep_market_cache.db (可重建缓存)")]
    end

    subgraph Transports["统一 SyncTransport (6 隔离 NetworkPolicy · 5 通道并行幂等 · E2EE 零明文)"]
        GD["Google Drive REST v3<br/>(构建注入位 + 桌面/自编译 BYO · drive.appdata + drive.file)"]
        TS["Tailscale 原生直连 (主推)<br/>(Serve HTTPS + IP 直连 + 永久设备信任 + 7 端点)"]
        OTH["更多同步方式<br/>局域网 LAN / HTTPS WebDAV / SAF 目录树"]
    end

    DUI --> DK --> DDB
    DK <--> DS
    AUI --> AK --> ADB
    AK <--> AS
    DS <--> GD & TS & OTH
    AS <--> GD & TS & OTH
```

---

## 3. 统一金融内核、表模型与 P0/P1 缺陷根治

### 3.1 语言中立定点数、标的身份与一致性契约
Desktop（TypeScript）与 Android（Kotlin）两套原生引擎必须 100% 通过同一份 **`docs/financial-golden-vectors.json`** 跨语言黄金测试集：

- **统一缩放常量与币种最小单位**：
  - `QTY_SCALE = 100_000_000`（`1e8`，8 位小数）
  - `PRICE_SCALE = 1_000_000`（`1e6`，6 位小数）
  - `FX_SCALE = 1_000_000`（`1e6`，6 位小数）
  - `BPS_SCALE = 10_000`（`1e4`）
  - 2 位小数货币：`CNY` / `USD` / `HKD` / `EUR` / `GBP` / `SGD`（`factor = 100`）；0 位小数货币：`JPY` / `KRW`（`factor = 1`）。
  - 超过 `PRICE_SCALE` 6 位小数的超低单价输入：**明确拒绝并提示精度边界（零静默截断，报错文案严禁回显原始输入数字）**；跨端协议层使用规范十进制字符串（如 `"12.340000"`），为未来扩展保留兼容。
- **舍入与缺失语义**：全链路 `BigInt` / `BigInteger` + 银行家舍入（`Half-Even`），杜绝浮点运算；缺失价格/汇率/估值必须表示为显式 `null` + 不可用状态，绝不用 `0` 填充或伪造数值。
- **日期分离**：所有交易与持仓快照显式区分 `businessDate`（交易所/经济发生日期 `YYYY-MM-DD`）与 `recordedAtUtc`（UTC 记录时间戳）。
- **8 字段全局唯一 `InstrumentIdentity`**：`(market, exchange, standardSymbol, assetType, currency, quoteUnit, tradingTimezone, providerSymbolMap)`。统一修复北交所 `920xxx`（及 `8xxxxx`/`43xxxx`）分裂缺陷——全链路唯一映射为 `BJ`，绝不再误判为 `SH`。
- **同日经济全序规则 `[工程拍板 2A]`**：
  - 为同时满足 P1-01（禁用本地 `MAX+1`）与 Gate #23（经济结算不依赖错误系统墙钟，亦不可按含毫秒墙钟的 UUIDv7 排序），同一 `businessDate` 内的事件排序严格遵循：
    1. 因果依赖优先（`dependencies` 版本向量偏序）；
    2. 无因果边时，优先尊重可选的用户显式 `intradaySequence` 字段；
    3. 其次按确定性金融操作优先级：`CORPORATE_ACTION / SPLIT` → `OPENING_SNAPSHOT / DEPOSIT / BUY` → `DIVIDEND` → `SELL / WITHDRAW` → `FEE / ADJUSTMENT`；
    4. 最终无时钟决胜键：`operationHash ASC`（SHA-256 十六进制字典序，完全独立于设备时钟与到达顺序）。
- **两层跨端一致性定义**：
  1. **账本一致性（同步后必须逐分逐股完全一致）**：有效操作集合、经济分录、持仓数量、分币种现金、成本基础、已实现盈亏、冲突集合；
  2. **估值一致性（在估值日期、行情快照、汇率快照、舍入规则与 `rulesVersion` 均相同时必须完全一致）**：市值、未实现盈亏、收益曲线与归因拆解。

### 3.2 根治 6 项 P0 与关键 P1 源码隐患

| 编号 | 原源码定位与故障 | v1.0.0 根治要求 |
| :--- | :--- | :--- |
| **P0-01** | `MobileSyncModels.kt:37` / `QuickRecordScreen.kt:842–870` 单价按 `1e8` 编码且金额硬编码 `×100`（与 Desktop `money.ts:8–13` `PRICE_SCALE=1e6` 相差 100 倍，并破坏 JPY/KRW） | Android 新建 `MoneyMath.kt` 严格对齐 `1e6/1e8/1e6` 与币种小数表；同步载荷使用规范十进制字符串；黄金测试验证 `12.34` 及 JPY/KRW 往返零偏差 |
| **P0-02** | `LocalVaultStore.kt:33–43,170–173` 将 `pendingDrafts` 明文写入 `vault-state.json` | 彻底删除 `vault-state.json`；交易原子落库 SQLite，待传 Outbox 入队即以账本主密钥 AES-256-GCM 加密，本机凭据严格由 Android Keystore 保护 |
| **P0-03** | `SyncReminderWorker.kt:38–99` 整文件读改写与前台录入产生覆写丢单竞态 | 全部状态迁入 SQLite WAL 事务；前台与后台共用 `SyncCoordinator` 互斥锁 + `WorkManager` `ExistingWorkPolicy.KEEP` 唯一任务队列 |
| **P0-04** | `MainActivity.kt:131–136,156–160` 生物识别异常/不可用时直接调用 `unlockWithBiometric()` 放行 | 严格 **Fail-Closed**：开启生物识别时强制配套本机 PIN；认证异常、取消或硬件/Keystore 不可用时一律保持锁定，绝不放行 |
| **P0-05** | `OptimisticProjectionMerger.kt:204–232,391–395` 混用 `Double`、外币现金算漏、超卖截断归零 | 删除该类；实现完整确定性 `LedgerEngine.kt`（`BigInteger` 移动加权成本、分币种现金桶、严格超卖检测与冲突隔离） |
| **P0-06** | `syncMirrorService.ts:4645–4748` 远端入账缺账户回退首账户、未知类型当买入、缺数量补 1 | 新建 `OperationValidator` 执行严格 Schema 与引用完整性校验，零默认猜值，缺前置实体入 `Pending` 待补齐或显式告警 |
| **P1-01** | Desktop `portfolioRepo.ts` / `wealthPlannerRepo.ts` / `ledger.ts` 存在本地 `MAX+1` 日内序号、原位改标签/配对/拆股历史数量 | 全部经济变更走不可变 `ledger_operations` + 独立 `corporate_actions`（分红/拆股）+ 转账原子 `batchId` 配对操作，禁用本地 `MAX+1` |
| **P1-02** | `AccountModal.tsx:39–76,232–236` 账户追踪模式 UI 未持久化到数据库 | `accounts` 表正式持久化 `default_tracking_mode`（`balance_only` / `holdings_snapshot` / `transactions_full`），并支持单标的覆盖 |
| **P1-03** | `LegacyMainViewModel.kt:876–882` 与 `WidgetSnapshotStore.kt:107–130` 缺缓存时回退 Demo 假资产 | 显式区分 `Empty / Unknown / Corrupted / Unsynced / Locked` 五种状态，生产代码彻底删除 Demo 工厂与任何假数据回退 |
| **P1-04** | `lanSyncService.ts:257–284` 监听 `0.0.0.0` 全网卡且硬编码仅 RFC1918 + 15 分钟令牌 | 禁止 `0.0.0.0` 泛监听；6 独立 `NetworkPolicy` 隔离；永久设备信任取代 15 分钟重扫 |

### 3.3 双端对齐的完整语义表模型（`schemaVersion = 1`）
- **主账本库**（Desktop `data/gildstep.db` / Android `gildstep_ledger.db`，WAL 模式）：
  - **事实与事件层**：`app_meta`、`accounts`（含 `default_tracking_mode` 与归档态）、`instruments`（8 字段身份）、`ledger_operations`（不可变操作日志，含 `keyEpoch`）、`ledger_events`、`position_entries`、`cash_entries`（均由操作日志确定性物化/重建）、`corporate_actions`（分红/拆股）、`holdings_snapshots`（含强制基准日 `as_of_date`）、`cash_checkpoints`、`reconciliation_locks`（月末对账锁定期间）
  - **规划、配置与分析同步层**：`goals`、`dca_plans`、`obligations`、`watchlist`、`alert_rules`、`tags`、**`fund_disclosures`**（ETF/基金单层重仓穿透）、**`rebalance_targets`**（资产再平衡目标配置）、**`csv_import_presets`**（自定义 CSV 映射预设）
  - **同步与密钥层**：`sync_outbox`、`sync_inbox`、`sync_cursors`（5 状态独立游标）、`sync_conflicts`、`trusted_devices`、**`vault_key_ring`**（多代 `keyEpoch` 历史密文密钥环）
- **独立可重建缓存库**（Desktop `cache/market-cache.db` / Android `gildstep_market_cache.db`，绝不同步）：`quote_snapshots`、`fx_snapshots`、`quote_history`、`valuation_snapshots`
- **本机非同步偏好**（`local_preferences`）：外观主题、字号、隐私默认遮罩、专业模式开关等；
- **Desktop 可选隔离库**：`research.db`（AI 研究与对话）、`paper.db`（模拟盘实验沙箱），均独立于 `data/` 与自动备份目录。

---

## 4. 零样本冷启动、损坏保护与普通人优先双端 UX

### 4.1 零样本红线（8 项冷启动清单）
生产构建中：零示范账户、零示范持仓、零模拟交易、零假收益曲线、零示范目标、零假研报、零预设个人金额、**冷启动零非预期外发网络请求**（仅静态市场/币种字典随包内置，不作为用户资产展示）。

### 4.2 严格启动与损坏只读恢复状态机（双端一致）
1. **锁屏与 Keystore 故障策略 `[工程拍板 3B]`**：
   - 桌面端保持本机 PIN 锁（不引入额外原生 WinRT 依赖）；Android 端开启生物识别锁时强制配套本机 PIN（本地 `scrypt` 校验）。
   - 若 Android Keystore / Windows DPAPI 失效或抛出异常：**生物识别、同步凭据与 OAuth 一律严格 Fail-Closed 保持锁定**；仅当本机 PIN 校验完好时可解锁离线本地查账并提示重新输入恢复口令或重新配对同步，若 PIN 记录亦不可读/损坏则强制停在锁定或只读恢复界面，**绝不放行**（严守 P0-04 与 Gate #21）。
2. **文件痕迹检测（优先于新手引导！）**：只要磁盘存在**主数据库、`-wal`、`-shm`、未完成恢复日志或任何无法识别的残留账本文件**，**绝对禁止进入首次新手引导**；
   - 完整性检测**仅在隔离副本上运行**；
   - 若损坏或不可读 → 立即进入**只读恢复界面**，完整保留原库及全部 `-wal`/`-shm` 伴生文件，立刻停止一切写入、同步与远端清理；
   - 恢复 `.gsbackup` 时先还原至独立临时 staging 路径并验真，通过后再原子切换生效。
3. **健康账本** → 直接进入总览页。
4. **确认全新空白安装** → 进入 **3 步极简自助引导**：
   - **Step 1 起点**：`新建我的账本` 或 `打开 / 恢复已有账本`（扫码配对 / 导入 `.gsbackup` / 连接已有云端账本）；零注册、零联网要求、零 AI 配置、零相机或无关权限弹窗；底部提供语言切换与隐私承诺。
   - **Step 2 基础偏好**：仅设 5 项且全预填智能默认值（可 1 秒跳过）——语言（简中/English）、本位币（默认 CNY）、涨跌配色（红涨绿跌 / 绿涨红跌 / 日韩红涨蓝跌）、深浅主题（深邃炭金 / 暖象牙白 / 跟随系统）、**估值时区**（按系统自动推荐）。
   - **Step 3 第一项资产（可跳过）**：任务导向 3 入口（`添加当前持仓` / `记录一笔交易` / `导入已有记录`）+ `稍后再添加`。**不设“必须先单独建户”的阻塞墙**：无账户时在当前表单内联快速建户（仅需账户名、类型、默认币种 3 项必填，隐藏完整卡号，校验通过前禁用提交）。
- **动态空态**：0 账户/0 持仓时不铺满空白 `¥0.00` 图表墙，随数据渐进展开模块，聚焦唯一清晰的下一步动作。

### 4.3 追踪模式与历史重叠预览
- 支持三种真实记账方式：银行/现金 `按余额记录`（`balance_only`）、场外基金 `按持仓记录`（`holdings_snapshot`）、券商证券 `按交易记录`（`transactions_full`），并配白话说明卡清晰展示维护成本与可用指标。
- `holdings_snapshot` 模式下若现金流历史不完整，**自动隐藏并白话说明暂不展示 XIRR/MWR**，绝不展示误导性收益率。
- 录入期初持仓必须带 `as_of_date`；后续补录早于或等于 `as_of_date` 的历史交易时，自动检测与期初持仓的重叠，**保存前预览精确差额与校准建议**，绝不简单累加。

### 4.4 双端精简导航、离线全能导入与核心留存能力
- **Windows 桌面端**：
  - 默认仅 5 项清爽主导航：**总览 · 持仓 · 流水 · 收益 · 计划** + 顶栏 `⌘K` 全局搜股（中文名 + 离线拼音首字母）+ 主按钮 **`+ 记一笔`** + 隐私一键脱敏 + 轻巧同步状态徽标。
  - **「专业模式」总开关（设置页，默认关闭）**：完整保留既有全部高阶能力并在开启后折叠展示——再平衡实验室（亦可从「计划 > 高级」进入）、22 套确定性量化策略与后验胜率共识、180 日 K 线 AI 狙击点位、多模型 AI 研报与仲裁、46-tool 本地 MCP（收进开发者设置，含作用域开关与活动日志）、IBKR/嘉信券商 API、市场情报 RSS/13F、模拟盘/短线交易（独立 `paper.db` 隔离实验模块）；既有 4 套主题预览卡、分红税前三向联动、零依赖可读 ZIP 导出、自定义 CSV 映射预设、组合时光机均予保留升级。
- **Android 离线全能端**：
  - 底部 5 项主导航（**全部强制显示清晰文字标签**）：**总览 · 持仓 · `＋`(快速记账) · 流水 · 收益**。
  - **总览页**：顶部支持 **`投资资产 / 个人净资产`** 双口径切换 + 隐私眼睛 + 顶栏轻同步徽标（同步绝不占底部 Tab）；Hero 总资产、今日/本月盈亏、可切周期曲线（近一周/一月/今年/全部）、`今日变化` 下钻、快捷入口（收益日历 / 持仓分布 / 个人真实可投现金）。
  - **持仓页**：按资产大类分组折叠小计 + 纯卡片双行紧凑列表（严禁横向滚动宽表），点进资产详情看成本/历史价/关联流水/快捷买卖分红/编辑持仓/**ETF 穿透**（同步 `fund_disclosures`）/自选与提醒，并支持**组合时光机（按历史日期回放持仓）**。
  - **快速记账与全能离线导入（一次确认原则）**：底部弹层提供 `[买入/卖出/分红/转入/转出/转账/添加持仓/更多]` + 顶部一句话中英离线自然语言记账 + **`[识别截图]`（内置零 GMS 离线 OCR 引擎 + 与桌面同源的交割单/持仓解析器，同时支持可选 Ollama/BYOK 视觉增强）** + **`[导入文件]`（完整移植桌面全部券商 CSV/TSV 映射预设 + 自定义映射 + 剪贴板粘贴记账 + `.gsbackup` 恢复）**；所有入口最终汇入**同一份结构化确认表单**，保存即刻入账，彻底废除每条流水常驻巨型双按钮（点击进详情编辑，冲销收入详情页更多菜单）。
  - **顶栏/更多菜单**：计划（目标 / 定投 / 信用卡与待付账单 / **高级再平衡**同步 `rebalance_targets`）、数据健康中心、多端同步与设备管理、外观与安全设置。
- **双端统一两大核心留存组件**：
  1. **白话收益归因瀑布**：支持 `投资资产` 与 `个人净资产` 双口径，拆解 **`新增投入 + 价格涨跌 + 分红利息 + 汇率影响 − 费用税费 = 真实赚到的钱`**，每项下钻至对应流水，并显式标示缺价/估值日差异。
  2. **11 项统一数据健康中心**：集中监测 ①缺行情价 ②汇率过期 ③账户余额不匹配 ④疑似重复导入 ⑤未配对跨账户转账 ⑥未确认拆股/分红 ⑦场外基金待确认净值 ⑧缺失成本基础 ⑨同步冲突需核对 ⑩备份未完成/过旧 ⑪数据库异常——白话说明 + 一键修复/逐项核对/忽略，底层技术诊断收进可展开详情。

### 4.5 AI 三层去门槛化与 7 条 AI 红线
- **L1（零配置离线即用）**：一句话自然语言记账、离线截图 OCR 记账、疑似重复交易提醒、月度资产变动白话摘要；
- **L2（按需主动启用，双端可选配）**：视觉模型增强 OCR、组合风险解读（本地 Agent / Ollama / BYOK）；
- **L3（桌面专业模式）**：多模型仲裁、量化策略、研究记忆与本地 MCP。
- **7 条 AI 红线**：①绝不绕过本地账本校验 ②绝不未经用户确认自动入账 ③外发前明确披露脱敏范围 ④默认最小化外发账户/金额/持仓 ⑤**用户锁定应用时立即中止所有敏感 AI 任务** ⑥数值结论严格源自确定性金融引擎（严禁 LLM 心算）⑦AI 只负责解释，缺数据时明确声明绝不编造。

---

## 5. Android 独立化、实时行情/FX 与 18 条工程约束

### 5.1 Android 端 15 项独立金融计算（完全不依赖电脑）
当前持仓数量、成本基础、最新市值、已实现盈亏、未实现盈亏、分红与利息、费用与税费、当日盈亏、现金净流入/流出、个人总资产、个人净资产（`investment` vs `net_worth` 严格隔离）、个人真实可投现金、每日红绿收益日历、前向 TWR、现金流完整时的 XIRR，以及价格 + 汇率收益归因。

### 5.2 统一多市场实时行情与汇率体系（13 字段模型 + 8 条金融红线）
- **13 字段统一行情模型**：`instrumentId`, `source`, `originalSymbol`, `market`, `currency`, `priceUnit`, `priceScaled`, `priceType`, `marketTradeDate`, `observedAt`, `firstAvailableAt`, `fetchedAt`, `quality`。
- **时间戳诚实原则**：若数据源未返回行情观测时间 `observedAt`，必须记为 `unknown`，**绝不用本机 `fetchedAt` 冒充行情时间**。
- **多市场主备容灾矩阵**：
  - A 股/场内 ETF：东方财富批量 → 腾讯行情 → 最近有效缓存/手动价
  - 港股：东方财富 → 腾讯 / Yahoo → 最近有效缓存
  - 美股/全球：Yahoo / 东方财富 → 腾讯 → 最近有效缓存
  - 中国场外公募基金：官方净值源 → 历史官方净值（**严禁盘中估算源**，未出净值标“待确认”）
  - 国内金 / 国际金：上金所合约（`CNY/克`）与 XAU 现货（`USD/盎司`）严格隔离 → Yahoo `XAUUSD`
  - 加密资产：OKX / Binance 公开行情 → CoinGecko
  - 跨币种汇率 FX：东方财富实时外汇（国内直连首选）→ Frankfurter（标明央行参考汇率）/ ExchangeRate-API → 最近有效缓存/手动汇率
- **8 条强制行情/汇率红线**：
  1. `CNY/克` 国内金与 `USD/盎司` 国际金严禁混算；
  2. **现货黄金严禁拿期货价格顶替**；
  3. `USD` 与 `USDT` 严禁隐式等价；
  4. **`CNY` 与 `CNH` 汇率源必须有明确选用与隔离策略**；
  5. **缺失汇率严禁 `1:1` 兜底**（展示原币金额、可算小计与缺口提示，并阻断不完整风险指标误报）；
  6. **日元每 100 单位（`JPY/100`）报价必须显式归一化**；
  7. **未确认的场外基金申购严禁提前伪造已确认份额**；
  8. **历史估值严禁前视偏差（No Look-Ahead Bias）**——绝不使用 `firstAvailableAt` 晚于目标估值日的行情/净值。
- **并发与容灾策略**：打开即 0 等待展示缓存并后台异步刷新；批量优先 + 有界并发 + 持仓与汇率分离刷新 + 单请求与整批双超时；**熔断器（Circuit Breaker）**自动暂停连续失败源；休市降低轮询频率，基金在净值公布窗口加强探测。

### 5.3 Android 18 条开发与测试必守约束
1. 零电脑配对 100% 独立可用；
2. 进程强杀事务级不丢单；
3. SQLite 损坏 Fail-Closed 只读保护；
4. WorkManager 唯一后台队列 + 诚实预期（周期任务最小 15 分钟且受系统 Doze 延迟，绝不承诺后台秒级常驻）；
5. 覆盖 Wi-Fi / 蜂窝 / VPN / 自定义代理网络实测；
6. 全隐私面覆盖：锁屏、**系统多任务最近缩略图（`FLAG_SECURE`）**、Glance 零明文微件、系统通知零明文；
7. 零明文金融字段落盘普通 JSON；
8. 金融数字键盘 + **粘贴清洗** + 多币种小数位 + **撤销支持** + `imePadding()` 防遮挡；
9. **相机权限按需申请**（仅打开扫码或拍照 OCR 时触发）；
10. 系统返回、取消选择器、收起键盘不丢失未提交表单输入；
11. 账户完整生命周期（新建 / 编辑 / 归档 / 历史查账）；
12. 无障碍全达标：`fontScale=1.3~1.5` 自适应缩放、**TalkBack 读屏语义**、色弱 `+`/`-` 方向标识、触控区 `≥ 48dp`；
13. 适配小屏、平板、折叠屏、横屏与系统栏 Insets；
14. 跨时区旅行、夏令时、节假日与跨市场交易日准确处理；
15. `allowBackup="false"` **+ `dataExtractionRules` 阻止系统自动云备份与未授权换机迁移**；
16. 适配 Android 新版局域网访问权限模型（仅启用 LAN 同步时申请）；
17. R8 混淆精简冗余资源，并对包含离线 OCR 在内的全部 `.so` 做自动化 **16 KB 内存页对齐（`p_align >= 16384`）校验**（接受离线全能 APK 体积 25–40 MB+）；
18. 覆盖低端机、无 GMS 国产 ROM、离线、强杀、升级与损坏恢复测试矩阵。

---

## 6. 对等无审批同步引擎、安全密钥与 5 大通道规格

### 6.1 不可变操作日志（Operation Log v1）完整字段与 5 状态游标
- **操作字段契约**：
  - `protocolVersion` (`1`), `ledgerId` (32B 随机十六进制不透明 ID), `operationId` (UUIDv7), `keyEpoch` (整数，起始为 `1`)
  - `actorId`（设备公钥指纹）, `actorEpoch`（**重装、备份恢复或克隆设备后强制递增或重铸 `actorId`，严禁复用历史序号**）, `actorSequence`（单调递增）
  - `dependencies`（因果版本向量 Map，如 `{"devA": 183, "devB": 97}`）
  - `hlc`（仅用于非经济字段稳定排序与冲突辅助，经济结算绝不依赖设备系统墙钟！）
  - `batchId`（原子多笔分组 ID，确保跨账户双向转账绝不出现单边半截状态）
  - `baseVersion`（编辑操作乐观并发基准）
  - `businessDate` (`YYYY-MM-DD`), `intradaySequence`（可选用户手工顺序）, `rulesVersion` (`1`), `opType`, `entityType`, `entityId`, `payload`（规范十进制 JSON）
  - `previousHash` & `operationHash`（单设备哈希链，防篡改与缺号检测）
- **5 状态独立游标（严禁坍缩为单一整数 revision）**：
  - 独立追踪 `Received`、`Validated`、`Applied`、`Pending`、`Acknowledged`。收到 `101` 与 `103` 但缺 `102` 时，连续应用游标绝不跃进至 `103`。

### 6.2 14 类冲突与并发处理矩阵 + 最小爆炸半径隔离协议
| 场景 | 确定性处理策略 |
| :--- | :--- |
| 1. 双端分别新增独立交易 | 自动合并（零审批） |
| 2. 同一操作经多通道重复到达 | 按 `operationId` + `(actorId, actorEpoch, actorSeq)` 自动幂等去重 |
| 3. 相同 `brokerOrderId` 且内容一致 | 合并为单一经济事实 |
| 4. 相同 `brokerOrderId` 但数量/金额矛盾 | 路由至「需核对冲突」 |
| 5. 双端修改同一笔交易的不同非核心字段（如备注/标签） | 自动合并（标签走 CRDT Set） |
| 6. 双端并发修改同一笔交易核心经济字段（量/价/额/币种/交易日） | 隔离冲突并提示双端任意一端核对 |
| 7. 一端编辑、另一端冲销同一笔交易 | 隔离冲突并提示双端任意一端核对 |
| 8. 双端并发冲销同一笔交易 | **经济冲销仅生效一次**（幂等） |
| 9. 双端离线卖出合计超过可用持仓 | **保留双笔原始操作、禁止负持仓、绝不截断归零**，触发冲突核对 |
| 10. 一端归档账户、另一端向其记账 | 保留交易不丢单，提示账户状态不一致核对 |
| 11. 双端编辑自选股 / 标签 | CRDT Set 自动合并 |
| 12. 历史记录触及已锁定对账月份（`reconciliation_locks`） | 路由至冲突核对（禁止静默穿透锁定月） |
| 13. 收到高版本客户端的未知 `opType` | 安全隔离并提示升级，不污染现有账本 |
| 14. 同一 `operationId` 出现不同密文/摘要 | 安全完整性告警 + 立即隔离远端对象 |

- **按资产桶最小隔离与收敛原则 `[工程拍板 2B / 2C]`**：
  1. **最小爆炸半径**：冲突隔离**仅向下游传播到受影响的经济桶**——同一 `entityId`、同一 `(accountId, instrumentId)` 持仓桶及同一 `(accountId, currency)` 现金桶，**绝不因单只股票冲突冻结其他无关标的或账户**；
  2. 受影响桶从**最近公共可验证基线**确定性渲染（与网络到达顺序完全无关）；
  3. 若本机此前已入账的记录因远端冲突进入隔离态，**必须显式提示用户**，绝不让用户刚记的账静默消失；
  4. 用户在任意一端解决冲突后写入新的 `CONFLICT_RESOLVE` 操作引用所有争议 `operationId`；若双端离线对同一冲突做出**相同决策**则幂等收敛，若做出**不同决策**则升级为二次冲突交由用户明确选择（严守公理 #2，绝不静默覆盖）。
- **4 层防重复入账**：操作级幂等 → 券商成交号唯一键 → 批量导入文件/行哈希 → 手工同日同标同价同量温和提示（允许真实分笔同价成交）。

### 6.3 加密帧格式、主密钥时机、吊销权限与前向密钥轮换 `[工程拍板 1 & 3A]`
- **KDF 与 4 子密钥**：锁定 **`scrypt(N=16384, r=8, p=1, keyLen=32)`**（Node 24 内置 `crypto.scryptSync` + Android 纯 JVM BouncyCastle `SCrypt`）包裹随机 256-bit `VaultMasterKey(keyEpoch)`，经 HKDF-SHA256 派生 `op-enc-key`、`checkpoint-enc-key`、`backup-enc-key`、`device-mgmt-subkey`。
- **冷启动零摩擦与按需设口令 `[工程拍板 3A]`**：
  - 纯离线新用户建账时，系统静默生成随机 `VaultMasterKey(epoch=1)` 并由本机 Android Keystore / Windows DPAPI 封装，**首次建账零口令摩擦**；
  - 仅在用户首次开启云盘/WebDAV/文件夹同步或手动导出便携 `.gsbackup` 时，引导设置**恢复口令**（修改口令只需重包主密钥信封，无需重加密历史日志）；
  - Tailscale/LAN 首次扫码配对完成 Noise 风格双向认证加密会话 + 6 位人工核对短码后，由已有设备在认证加密通道内直接向新设备传递 `VaultMasterKey`（二维码本身零口令零主密钥）。
- **设备吊销权威与前向密钥轮换 + 历史密钥环 `[工程拍板 1]`**：
  - 为防止遗失/被盗设备利用其持有的旧共享密钥在被动云存储（Google Drive / WebDAV / SAF）上伪造反向吊销：**吊销设备与轮换 `keyEpoch + 1` 必须由幸存设备在用户重新输入恢复口令后派生独立 `AdminRevocationKey` 签发**（遗失设备不持有明文恢复口令，无法伪造！）；
  - 轮换后，幸存端生成全新 `VaultMasterKey(epoch+1)`，逐台用其余**未被吊销的受信任设备 X25519 公钥**封包写入 `bootstrap/epoch-<N>.bin`（同时用恢复口令信封封存一份供未来新设备加入）；
  - 双端在本地 `vault_key_ring` 保留历史 `keyEpoch` 密钥，新写入的 `GSOP1` 携带新 `keyEpoch`，历史日志免重加密依然可读，而被吊销设备无法解密任何新操作与新检查点。
- **认证加密**：每次加密独立随机 12 字节 Nonce，`AES-256-GCM` + 完整头部作为 AAD；`GSOP1` 与 `GSBACKUP` 严禁明文业务字段。Google 登录仅授予网盘存取权，永不替代恢复口令。

### 6.4 9 模块同步解耦、6 隔离 `NetworkPolicy` 与双非空账本配对策略 `[工程拍板 5]`
- **Desktop 拆解旧 5,196 行巨石文件为 9 模块**：`SyncCoordinator`、`OperationStore`、`OperationValidator`、`MergeEngine`、`ConflictResolver`、`CheckpointService`、`DeviceRegistry`、`KeyManager`、`RecoveryService` + 5 个 `transports/*`。
- **6 个物理隔离的 `NetworkPolicy` 域**：`MarketQuotePolicy`、`MarketIntelPolicy`、`GoogleDrivePolicy`、`WebDavPolicy`、`LocalLanPolicy`、`TailscalePolicy`。
- **统一 `SyncTransport` 契约**：`capabilities`, `connect()`, `discoverChanges(cursor)`, `upload(objects)`, `download(refs)`, `publishProgress(progress)`, `disconnect()`。
- **双端均存在非空独立账本时的配对/连云策略 `[工程拍板 5]`**：
  - 任一端为空账本（如先用手机再用电脑，或先用电脑再用手机）→ 无缝采纳非空端账本；
  - 若两端均已积累独立真实交易（`ledgerId A ≠ ledgerId B`）→ 实行**严格单账本采纳 + 自动双保险备份**（不做易出错的跨账本静默强合并）：弹窗清晰对比两份账本概况供用户指定主账本，切换前**强制自动为次账本导出 `.gsbackup` + 完整 CSV 备份**（用户后续可随时按需把次账本 CSV 导入主账本），彻底零丢单。

### 6.5 五大同步通道细化规格

#### ① Google Drive 原生同步（构建期注入位 + 桌面/自编译 BYO）
- **平台真实约束与 OAuth 落地策略（已拍板）**：
  - 桌面端 OAuth Token 交换/刷新同步支持 **`Client ID + Client Secret`**（构建期预留环境变量注入位 `GDRIVE_OAUTH_CLIENT_ID_DESKTOP`、`GDRIVE_OAUTH_CLIENT_SECRET_DESKTOP`、`GDRIVE_OAUTH_CLIENT_ID_ANDROID`，零入仓；桌面 BYO 向导同时接收并经 Windows DPAPI `safeStorage` 加密存储，绝不明文落盘）；
  - 因 `appDataFolder` 按 Google Cloud 项目严格隔离，v1.0.0 默认按「预留统一官方项目注入位 + 桌面/自编译 BYO 向导」落地；**当公开预编译版本未注入统一官方项目凭据时，Android 预编译版诚实引导并主推 Tailscale / LAN / WebDAV / SAF 文件夹同步**（自编译用户可通过构建变量配置自有 Google Cloud 项目，绝不将 Desktop Client ID 伪装为 Android Client ID）；
  - 权限严格遵循最小化：默认仅 `drive.appdata` 隐形加密同步；仅在用户主动导出可见云备份时增量申请 `drive.file`。
- **零明文远端布局与全历史压缩检查点 `[工程拍板 4]`**：
  - `appDataFolder/<opaque-vault-id>/{bootstrap/epoch-<N>.bin, checkpoints/<random-id>.bin, operations/<random-id>.bin, heads/<opaque-device-id>.bin, acknowledgements/<opaque-device-id>.bin}`（全随机不透明文件名，零设备序号/金额/主机名泄露）。
  - **全历史压缩检查点语义 `[工程拍板 4]`**：检查点保存**全部有效规范操作 + 版本向量 + 已应用 `operationId` 集合**（压缩掉冗余传输分片而不截断历史交易），确保新设备加入与长期离线设备重入后仍享有 100% 完整历史与组合时光机，且完全满足 Gate #24 零重复入账。
  - **BYO 5 步安全迁移**：校验本机账本完整性 → 导出独立加密备份 → 切换项目凭据 → 初始化新远端空间 → 上传完整检查点（绝不把空项目空间误判为远端删除）。
  - **合批、限流与远端裁剪红线**：批次 64–256 KiB（2–5 秒防抖），大检查点走可续传分块上传；`files.generateIds` 防断网重复上传；`403` 区分权限与配额错误；`changes.list` 过期回退全扫描对账；**仅在活跃成员设备于 `acknowledgements/` 确认新检查点后，才可裁剪被其涵盖的冗余 `.gsop` 传输分片**。

#### ② Tailscale 原生同步（主推，全球跨网私密直连）
- **双模式自动探测**：
  - 解析 `tailscale status --json` 忽略未知字段、优雅降级，**绝不保存全网设备清单或记录真实主机名日志**；
  - **模式 A（首选）Serve HTTPS**：仅监听 `127.0.0.1:<port>`，经用户授权配置 `tailscale serve` 私网 HTTPS（启用前弹出证书透明日志主机名公开隐私提醒，绝不覆盖既有 Serve 规则）；
  - **模式 B（零配置兜底）Tailscale IP 直连**：仅绑定确认的本机 Tailscale 虚拟网卡 IP（`100.64.0.0/10` / `fd7a:115c:a1e0::/48`，严禁 `0.0.0.0`），强制双向认证 + E2EE + ACL + 体量限制 + 防重放。
- **永久设备信任与 7 端点双向同步 API**：
  - 二维码仅含 `{protocolVersion, randomPairingSessionId, ephemeralPairingPublicKey, oneTimeRandomChallenge, candidateAddresses, expiresAt}`；确认 6 位短码后写入 `trusted_devices`，日常同步经 Noise 风格双向 Ed25519 + X25519 临时会话密钥自动握手，彻底告别 15 分钟重扫。
  - **7 个标准双向同步端点**（Android 主动连 Desktop，单连接双向 push+pull，手机无需常驻 HTTP 服务端）：
    `POST /v1/handshake`、`POST /v1/sync/summary`、`POST /v1/sync/push`、`POST /v1/sync/pull`、`POST /v1/sync/ack`、`POST /v1/checkpoints/get`、`POST /v1/devices/revoke`，每次请求强制执行 7 项安全校验（账本身份、设备成员资格、会话有效性、防重放唯一性、操作序号连续性、载荷上限、协议版本兼容）。

#### ③ 更多同步方式 & 同步/备份严格分离 `[工程拍板 3C]`
- **局域网直连（LAN）**：复用 7 端点与永久信任，仅绑定本机 RFC1918 私网网卡并拦截 `169.254.0.0/16` / `fe80::/10`；
- **HTTPS WebDAV**：独占会话、RFC 9110 `ETag`/`If-Match`、拒绝 3xx 重定向与 URL 内嵌凭据、凭据严绑 `(protocol, host, port, username, basePath)`；
- **文件夹 / SAF 目录树**：强制 `ACTION_OPEN_DOCUMENT_TREE` 目录级持久权限（禁单文件 SAF），写入相同加密对象与独立进度头；
- **4 类自动本地备份 `[工程拍板 3C]`**：每日自动备份、数据库升级前、批量导入前、大规模历史重算前。未设恢复口令时在应用私有 `backups/auto/` 存为已校验 SQLite 快照，设置恢复口令后自动存为加密 `.gsbackup`；**全部手动导出与云端可见备份（`drive.file` / `.gsbackup`）一律强制口令加密**。

---

## 7. 性能预算、实施路线、Swarm 分工与 27 项非妥协发版门禁

### 7.1 性能预算与必做优化项
- **量化验收目标**：
  - Windows 冷启动可交互：`P95 ≤ 2s`；空闲工作集：`< 450 MB`；
  - Android 常规冷启动：`P95 ≤ 2.5s`；已解锁本地首屏渲染：`≤ 500ms`；
  - 单笔本地交易提交：`P95 ≤ 200ms`；
  - **100,000 条流水**：分页流畅操作，主线程不卡顿；
  - **局域网小批次同步**：双端在线时 **3 秒内可见**；核心离线页 100% 可交互。
- **Windows 9 项必做优化**：研究工作台全懒加载、图表仅视口渲染、万级流水虚拟列表、自受影响日起增量历史重算、定向 SQL 替代全库读取、重度归因与历史回放迁入 Worker 线程、主进程启动绝不等待网络服务、拆分研究/行情/总览缓存、隐藏页停止冗余刷新。
- **Android 8 项必做优化**：彻底移除 Demo 与冗余资源、分页查询、离主线程数据库与计算、`LazyColumn` 稳定 key、聚合值缓存、按任务拆分 ViewModel 消除全局重组、严禁全量流水+全量历史行情常驻内存、离线 OCR 模型按需懒初始化不拖慢冷启动。

### 7.2 6 阶段实施路线与批准后 `/swarm` 零碰撞角色划分
- **阶段 0**：全新干净建仓 `apps/gildstep` + K2 矢量母版与 EXE(9 档)/APK 图标 + 无 GMS Google Drive OAuth 与 16 KB 离线 OCR 依赖验证；
- **阶段 1**：双端统一金融内核、同日全序与 `InstrumentIdentity`（`920xxx -> BJ`）、`financial-golden-vectors.json` 与 `Operation Log v1`（含 `keyEpoch`、密钥环与吊销协议）跨语言互解密冻结；
- **阶段 2**：原生 Android 离线全能独立核心——SQLite 账本、15 项计算、完整 CRUD、Fail-Closed 生物识别+PIN 锁、零样本 3 步引导、5 项带标签底栏 UI、零 GMS 离线 OCR 截图识别、全券商 CSV 导入预设、ETF 穿透/再平衡同步与零明文 Glance 微件；
- **阶段 3**：Desktop 9 模块同步重构 + Android 对等同步引擎 + 14 类冲突按桶隔离与双端核对 UI + 永久配对/吊销 + 双非空账本安全向导 + LAN / WebDAV / SAF 目录树打通；
- **阶段 4**：Android 独立多市场行情/FX 容灾（8 红线）+ Google Drive REST v3（`drive.appdata`/`drive.file`/PKCE/BYO 迁移）+ Tailscale（Serve/IP/7 端点）+ **10,000 组混沌测试（7 不变量）**；
- **阶段 5**：Desktop 零样本引导、5 项清爽导航 + 专业模式折叠、11 项数据健康中心、白话归因瀑布、K2 视觉主题打磨 + **全量 27 项门禁 L3 打包实测验收**（产出 Windows Setup/Portable EXE + R8 Release APK + `SHA256SUMS.txt` + `docs/acceptance.md`），**停在 GitHub 公开推送与旧仓 `prior-baseline` 私有化前等待用户最终拍板**。

**批准后的 `/swarm` 并行角色（严格文件所有权隔离）**：
- `infra-brand`：新仓脚手架、K2 9 档 EXE + Android Adaptive/Monochrome 图标母版、CI 模板、洁净扫描与 16 KB ELF 校验脚本；
- `core-sync`：双端黄金向量、同步协议文档、Desktop 9 模块同步引擎与 5 通道、10,000 组混沌测试；
- `android-app`：`android/` 离线全能独立化（SQLite、MoneyMath/LedgerEngine、拆分 ViewModel、多市场行情/FX、零 GMS 离线 OCR + 全券商 CSV 预设、对等同步 + GDrive/Tailscale、Compose UI/微件）；
- `desktop-app`：`desktop/` 零样本改造、5 项主导航 + 专业模式折叠、追踪模式持久化、11 项健康中心、白话归因、9 项性能优化与同步设置 UI；
- `verifier`（只读验证官）：专职运行全套静态检查、Vitest、Gradle 单元测试与 Lint、16 KB `.so` 对齐检查、混沌测试、`8362517` 隐私金丝雀、洁净开源扫描、Windows 打包冒烟/E2E、Android Pixel 6 API 35 AVD 实机截图验收与 Agent Eval。

### 7.3 v1.0.0 必过 27 项非妥协验收门禁 & 7 项混沌不变量

| # | 验收场景 | 必过标准 |
| :---: | :--- | :--- |
| 01 | Windows 全新安装 | 零示范数据 |
| 02 | Android 全新安装 | 零示范数据 |
| 03 | 手机独立连续使用模拟 1 个月 | 零电脑建账、零电脑人工审批 |
| 04 | Android 离线连续记账 100 笔 | 100 笔全部持久化无丢失 |
| 05 | Android 修改交易后立刻强杀进程 | 已提交修改完整留存 |
| 06 | 同一笔交易经 3 条同步通道重复送达 | 仅入账一次 |
| 07 | 双端各自独立新增有效交易 | 自动无审批合并 |
| 08 | 双端并发修改同一交易核心经济字段 | 触发显式白话核对冲突 |
| 09 | 双端离线卖出合计超过原持仓 | 保留全部原始操作，零负持仓 |
| 10 | 双端并发冲销同一笔交易 | 经济冲销仅生效一次 |
| 11 | 跨账户转账同步中途断网 | 零单边半截转账状态（原子 `batchId`） |
| 12 | 所有汇率源同时失败 | 严禁生成 `1:1` 伪造汇率 |
| 13 | 中国场外基金净值未公布 | 显示“待确认”或上次官方确认净值 |
| 14 | 单价 `12.34` 双端往返同步 | 始终精确为 `12.34` |
| 15 | JPY / KRW 交易双端往返同步 | 0 位小数精确无错位 |
| 16 | 已配对设备遗失 | 经恢复口令签发吊销并轮换 `keyEpoch+1`，阻断后续访问且历史日志可读 |
| 17 | Google Drive 断网或超配额 | 本机正常可用，待传操作完整保留 |
| 18 | 无 GMS 安卓手机 | 全部核心功能、离线 OCR 与其余同步通道完整可用 |
| 19 | Tailscale 断开连接 | 自动维持本地离线账本不报错阻断 |
| 20 | 本机数据库文件损坏 | 强制进入只读恢复界面，原文件与 WAL/SHM 完整保留 |
| 21 | 设备 Keystore / 密钥不可用 | 同步/生物识别严格 Fail-Closed 锁定；无有效 PIN 则强制进入恢复流程 |
| 22 | 收到损坏或被篡改的同步密文包 | 隔离异常对象，健康账本零污染 |
| 23 | 双端系统时钟存在显著偏差 | 经济结算结果不依赖错误系统墙钟（含同日交易排序） |
| 24 | 恢复旧检查点后再次同步 | 零重复交易生成且历史时光机完整 |
| 25 | 同一账本+行情+汇率+`rulesVersion`+估值日 | 双端金额、持仓与收益结果 100% 一致 |
| 26 | 全部隐私脱敏界面、微件与通知 | 零金额泄露、零敏感备注泄露（通过金丝雀 `8362517`） |
| 27 | 中英文双语全流程 | 零工程术语（revision/投影/协议文件名）、零旧品牌名、零竞品名、零原始占位符 |

**10,000 组随机乱序混沌同步测试必须全部满足 7 项不变量**：①有效操作集合一致 ②持仓数量一致 ③现金分录一致 ④已实现盈亏一致 ⑤冲突集合一致 ⑥零重复入账 ⑦零静默丢数据。

---

## 8. 留给实施阶段（Builder）自主决断的细节边界
- SQLite 表内具体索引命名、外键级联细节与 WAL checkpoint 频率调优；
- 桌面端虚拟列表页大小与懒加载 chunk 切分策略；
- Android `SQLiteOpenHelper` 内部 DAO 封装细节与 WorkManager 退避参数；
- 单元测试目录划分与 MockServer 端口分配；
- 各行情源具体限流退避毫秒数（在熔断与双超时框架内）。
