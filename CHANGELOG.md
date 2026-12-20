# 更新记录 · What’s new

## [1.4.0] · 2026-12-20

- **深度投资分析工作台**：新增时间加权（TWRR）与年化资金加权（XIRR）及择时差对比，支持叠加标普 500（`^GSPC`）、纳斯达克 100（`^NDX`）、沪深 300（`000300.SH`）基准 100 走势并诚实提示离线降级状态；提供零误差守恒的三因子收益归因（价格 + 汇率 + 税后分红 - 费用 = 总盈亏）、24 个月股息日历与成本股息率（YoC）预测，以及交互式多因子情景压力测试与一次性投入 vs 分期定投收敛沙盒。
- **智能管家与直连模型升级**：新增直连 HTTPS 模型 API Key 配置（支持 OpenAI 兼容、Anthropic 与 Gemini 协议，密钥仅加密存于本机操作系统凭据库），并支持在「完整数据共享模式」与「脱敏摘要模式」间随时切换；新增定期巡检与跨端加密同步周报（自动汇总 11 项账本核查、配置偏离与未来 7 天财报窗口）以及「一句话极速记账」结构化确认预览流程。
- **物理隔离演示沙盒**：空账本欢迎页与设置中新增「一键体验演示账本」，使用独立隔离的示例数据库（`gildstep-demo.sqlite`）展示跨市场持仓与深度分析，顶部常驻提示栏并强制禁用多端同步与券商直连，一键退出即彻底清理示例库并返回真实账本。
- **扩展券商与基金 CSV 模板与策略标签**：CSV 导入新增嘉信理财、雪盈证券、华泰证券（涨乐财富通）、招商证券（智远一户通）、中信证券（信e投）、微信理财通与蛋卷/雪球基金预设模板（共 18 套），支持预览/下载示例 CSV；持仓页新增「策略与目标桶」标签管理（内置核心长期、卫星主题、养老金、教育金、流动备用并支持自定义分组）。
- **低门槛云盘与 S3 加密覆盖同步**：支持自动探测本机 Google Drive、OneDrive、iCloud Drive 与 Dropbox 目录一键加密快照同步（`gildstep-sync-snapshot.gsenc`），同时新增零外部 SDK 依赖的 S3 兼容对象存储加密同步（Cloudflare R2 / 阿里云 OSS / 腾讯云 COS / AWS S3 / MinIO）。跨端同步锁定为「快照覆盖模式」，每次推送或拉取覆盖前均强制弹出对比确认框并自动生成本地回退备份，券商 API 账户严格单列保护不受覆盖影响。
- **macOS 原生桌面支持与性能减重**：新增 macOS（Apple Silicon 与 Intel）`.dmg` 安装包、原生应用菜单与 `Cmd+,` 快捷键适配；同步优化桌面端冷启动主进程与渲染进程懒加载拆分，降低初始解析体积与内存占用。

- **Deep Investment Analytics**: Added TWRR vs annualized MWRR (XIRR) and investor timing-gap analysis with Base-100 benchmark overlays (`^GSPC`, `^NDX`, `000300.SH`) and honest offline degradation notices; exact zero-residual 3-factor return attribution (Price + FX + Net Dividends - Fees = Total P&L); 24-month dividend calendar, 12-month passive income projection, and Yield on Cost (YoC); plus an interactive What-If stress test and Lump-Sum vs N-month DCA sandbox.
- **Smart Steward & Direct API Key**: Added HTTPS Direct API Key configuration (OpenAI-compatible, Anthropic, and Gemini protocols with keys encrypted solely in your OS secure vault), a clear switch between **Full Data Sharing** and **Redacted Summary** modes, scheduled **Weekly Patrol & Briefs** synced end-to-end across devices, and **Natural Language Quick Entry** with mandatory structured confirmation before committing to SQLite.
- **Physically Isolated Demo Sandbox**: Launch a multi-market sample portfolio with one click from the empty-ledger welcome screen or Settings inside a physically separated demo database (`gildstep-demo.sqlite`). A persistent top banner indicates Demo Mode, sync and broker connections are hard-blocked, and exiting cleanly deletes the demo database without touching your real books.
- **18 Broker & Fund CSV Presets + Strategy Tags**: Added Charles Schwab CSV, Snowball X, Huatai Securities, China Merchants Securities, CITIC Securities, WeChat Wealth, and Danjuan/Xueqiu Fund presets (18 total) with built-in Sample CSV preview/download, plus **Custom Strategy Tags & Goal Buckets** (Core Long-Term, Satellite Theme, Retirement, Education Fund, Liquid Reserve, and custom tags).
- **Cloud Drive & S3 Encrypted Overwrite Sync**: Automatically detects local Google Drive, OneDrive, iCloud Drive, and Dropbox folders for one-click encrypted snapshot sync (`gildstep-sync-snapshot.gsenc`), alongside zero-dependency AWS SigV4 S3-compatible object sync (Cloudflare R2, Aliyun OSS, Tencent COS, AWS S3, MinIO). Sync operates strictly in **Locked Snapshot Overwrite Mode** with a mandatory before/after confirmation modal, automatic pre-overwrite local recovery backups, and separate isolation so Broker API accounts are never overwritten.
- **macOS Support & Performance Optimizations**: Added macOS Apple Silicon (`arm64`) and Intel (`x64`) `.dmg` builds with native menus and `Cmd+,` shortcuts, along with lazy-loaded main/renderer bundles and bounded in-memory caches for faster startup and leaner memory usage.

## [1.3.0] · 2026-12-20

- **聚焦投资组合与个人净资产**：原信用卡管理、账单追踪与还款提醒功能已正式独立拆分为姊妹应用「卡阶 · CardStep」，星阶不再内置信用卡管理、信用卡记账、信用卡提醒及相关设置项，界面与工作流更加清爽专注。
- **保留周期账单与现金预留**：定期定投计划、定存/理财到期与固定必付款预留（及个人真实可投现金核算）继续完整可用，并支持独立的新增、核销与单笔撤销。
- **智能管家同步精简**：历史账单查错与本地助手能力同步移除信用卡条目，继续提供 11 项账本规则体检、小白持仓体检与可逆修复体验。

- **Focused on investment portfolios and net worth**: Credit card tracking, billing statements, and card due-date reminders have been extracted into our standalone sister app **CardStep (卡阶 · CardStep)**. Gildstep no longer includes credit card UI, card bookkeeping, card reminders, or card settings, keeping your investment workspace clean and focused.
- **Recurring plans and cash reserves preserved**: Recurring investment plans (DCA), maturing deposit reminders, mandatory cash reserves, and real investable cash tracking remain fully supported with dedicated creation, payment, and single-entry reversal flows.
- **Streamlined Smart Steward**: Ledger contradiction checks and local assistant workflows are updated accordingly with 11 focused portfolio and ledger audit rules plus plain-language portfolio checkups.

## [1.2.0] · 2026-12-20

- 桌面端新增「智能管家」与增强的本地 MCP 双向协同：支持 12 项历史账单矛盾自动纠察与预览修复、通俗易懂的持仓体检与实时行情提醒、运行状态监控与切源建议，以及全权托管 / 逐批确认切换与一键撤销回滚；高危操作与券商实盘委托依然保留人工弹窗确认。
- Android 推出按架构拆分的 64 位精简安装包（约 18.2 MB，减重约 28%），完整保留离线中英文识别，同时保留 32 位与通用包，应用内更新自动匹配对应架构。
- 双端启动速度、内存占用与大账本读写全面优化：桌面端拆离闲置语种包与冷路径模块、消除全账本读缓存深拷贝，双端加密备份均改为流式读写。
- 修复多项账本与极端边界问题：包括桌面端撤销或编辑卖出后的重启校验、同日多笔交易排序与历史买入编辑、Android 锁屏防弹窗穿透与选文件/旋转状态保留、后台定时 WebDAV 同步、双端跨市场标的识别与基金穿透隔离，以及券商令牌并发刷新稳定性。

- Added the desktop **Smart Steward** and upgraded local MCP collaboration: 12-rule historical ledger contradiction checks with dry-run & one-click reversible repairs, plain-language portfolio checkups and live market guidance, runtime health monitoring, and a switchable full-delegation / confirm-each-batch policy with a top takeover bar and one-click undo (destructive actions and live broker intents always require explicit confirmation).
- Introduced split-ABI Android packages (`arm64-v8a` ~18.2 MB, ~28% smaller while retaining full offline Chinese/English OCR, alongside `armeabi-v7a` and universal fallback APKs) with automatic ABI selection in Software Updates.
- Improved cold-start speed and memory usage across both platforms: lazy locale & cold-path module loading on desktop, zero-clone ledger read cache, Android baseline startup profile, and streaming encrypted backups on both platforms.
- Fixed edge cases across accounting, sync, lock security, and brokers: desktop reversal verification and intraday trade ordering, historical BUY editing, Android lock-screen dialog isolation and state retention across rotation/file pickers, background WebDAV sync, cross-market symbol & fund look-through isolation, and concurrent broker token refresh stability.

## [1.1.0] · 2026-12-20

- 设置新增独立的「软件更新与关于」页面，Windows 与 Android 均可随时查看版本说明、校验并安装更新；便携版会在校验完成后打开文件所在位置。
- 券商实盘下单默认关闭并归入可选的测试版（Beta）开关，连接券商保持默认只读；若下单回执不明确或超时，会通过「待核对订单」卡片提醒先在券商核对，减少重复提交风险。
- 行情行新增清晰的来源与时效标签（如 `Yahoo · 3 分钟前`、`上次收盘`、`上次可用`、`手动`），总览支持一键查看缺价持仓；刷新行情时保留手动填写的价格与汇率。
- 同步页按设备与同步目标展示各自进度、待同步数与冲突提醒，同步中断后可以继续完成。

- Added a dedicated **About & Updates** / **Software Updates** page in Settings to review release notes, verify downloads, and install updates on Windows and Android; the portable edition opens the folder containing the verified file.
- Placed broker live order placement behind an opt-in **Beta** switch (read-only by default), and added a **Pending Order Check** reminder whenever a broker response is unclear or times out so you can verify orders before retrying.
- Added clear quote source and freshness tags (such as `Yahoo · 3m ago`, `Prev close`, `Last available`, and `Manual`) alongside a one-click jump to missing-price holdings, while preserving manual prices and exchange rates across refreshes.
- Added per-destination sync progress with pending counts and individual retry actions, plus recovery for interrupted syncs.

## [1.0.0] · 2026-12-16

星阶首次发布。可以从已有持仓开始，导入对账单，查看收益和待还账单。Windows 与 Android 都能离线使用，也可以开启加密同步。

The first release of Gildstep lets you start with existing holdings, import statements and track investment returns and upcoming bills. Windows and Android both work offline, with optional encrypted sync.
