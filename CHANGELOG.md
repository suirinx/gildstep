# 更新记录 · What’s new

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
