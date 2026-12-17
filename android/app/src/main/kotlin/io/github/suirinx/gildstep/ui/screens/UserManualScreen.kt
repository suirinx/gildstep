package io.github.suirinx.gildstep.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.MenuBook
import androidx.compose.material.icons.rounded.Replay
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens

private data class ManualChapter(
    val id: String,
    val titleZh: String,
    val titleEn: String,
    val summaryZh: String,
    val summaryEn: String,
    val bulletsZh: List<String>,
    val bulletsEn: List<String>,
)

private val MANUAL_CHAPTERS: List<ManualChapter> = listOf(
    ManualChapter(
        id = "getting_started",
        titleZh = "第 1 章 · 快速上手与账户口径",
        titleEn = "Chapter 1 · Quick Start & Account Scopes",
        summaryZh = "理解「投资资产」与「个人净资产」双口径隔离，建立清晰账本结构。",
        summaryEn = "Understand strict isolation between Investment and Net Worth perspectives.",
        bulletsZh = listOf(
            "零示范数据启动：所有账户与持仓均由您亲手录入或导入，绝不混入任何虚构演示金额。",
            "投资资产口径：仅统计券商、基金平台、加密账户等投资账户，用于纯粹衡量投资收益率。",
            "个人净资产口径：汇总全部投资资产、银行活期现金与信用卡负债，并自动扣减 30 天刚性账单与信用卡未结欠款，算出「个人真实可投现金」。",
            "在「持仓 → ⋮ → 管理账户与分组」或「设置 → 账户管理」中可随时新建、编辑、归档或两步确认删除账户。",
        ),
        bulletsEn = listOf(
            "Zero-demo start: every account and holding comes strictly from your entries or imports.",
            "Investment scope tracks investment accounts only so returns stay pure.",
            "Net Worth scope aggregates investments, bank cash, and credit card debt to calculate True Investable Cash.",
            "Create, edit, archive, or 2-step delete accounts anytime in Holdings or Settings.",
        ),
    ),
    ManualChapter(
        id = "bookkeeping_and_credit_cards",
        titleZh = "第 2 章 · 记一笔、导入与信用卡记账",
        titleEn = "Chapter 2 · Recording, Imports & Credit Cards",
        summaryZh = "登记已有持仓、买卖流水、离线截图 OCR、券商 CSV 及信用卡消费还款全流程。",
        summaryEn = "Opening positions, trades, offline OCR, broker CSVs, and credit card spend/repay.",
        bulletsZh = listOf(
            "登记已有持仓（期初建仓）：直接录入现有份数与成本均价，绝不扣减账户现金。",
            "直接修改与删除持仓：在持仓详情页或持仓卡片 ⋮ 菜单中可随时「编辑持仓」或选择「清仓卖出 / 彻底删除」。",
            "信用卡记账：先创建「信用卡」类型账户，使用「信用卡消费」记录账单负债，还款时使用「信用卡还款」原子从借记卡扣款并冲减信用卡欠款。",
            "离线 OCR 与 CSV 导入：端侧离线识别主流券商/基金截图及 12 套券商账单格式，确认一次即可批量入账。",
        ),
        bulletsEn = listOf(
            "Opening Position records existing shares & average cost with zero cash deduction.",
            "Edit or delete any existing holding directly via Asset Detail or card overflow menus.",
            "Credit Cards: create a Credit Card account, log Credit Card Spend, and use Credit Card Repay to atomically pay from your bank account.",
            "Offline OCR & 12 built-in Broker CSV presets process statements entirely on-device.",
        ),
    ),
    ManualChapter(
        id = "valuation_returns_replay",
        titleZh = "第 3 章 · 估值、正式收益与历史持仓回看",
        titleEn = "Chapter 3 · Valuation, Official Returns & Replay",
        summaryZh = "区分盘中参考估值与官方净值正式收益，使用历史持仓回看复盘任意过往日期。",
        summaryEn = "Separate reference intraday estimates from official NAV returns and inspect past dates.",
        bulletsZh = listOf(
            "估值首页主卡与三宫格（总资产 / 流动现金 / 总负债）均可点击展开明细抽屉，一目了然。",
            "参考估值 vs 正式收益：QDII/公募盘中估算仅供参考；「账本 → 收益」中的 TWR、XIRR、收益归因瀑布图与收益日历严格以官方确认净值与实际成交价计算。",
            "历史持仓回看（原时光机）：在「账本 → 持仓 → ⋮」中选择任意历史日期或快捷节点（1周前/1个月前/年初/首次建仓日），只读还原当日持仓与市值，不影响当前账本。",
            "一键清空历史流水：在「流水 → ⋮」或「设置 → 数据管理」中支持两步安全确认清空（操作前自动创建本地备份）。",
        ),
        bulletsEn = listOf(
            "Tap the Overview hero card or any of the 3 Net Worth tiles to inspect full breakdowns.",
            "Reference intraday estimates are strictly isolated from Official Confirmed NAV Returns (TWR/XIRR/Calendar).",
            "Historical Holdings Replay lets you inspect read-only holdings on any past date via presets or Date Picker.",
            "Clear All History requires strict 2-step confirmation and always creates a local backup first.",
        ),
    ),
    ManualChapter(
        id = "market_charts_radar",
        titleZh = "第 4 章 · 行情、360日K线、8维情绪与披露目录",
        titleEn = "Chapter 4 · Market, 360d K-Line, Sentiment & Disclosures",
        summaryZh = "掌握多源实时行情切换、专业技术指标、市场情绪温度计、美股热力图与官方披露。",
        summaryEn = "Multi-source quotes, technical overlays, 8-factor sentiment, treemap & official filings.",
        bulletsZh = listOf(
            "多源直连与测速：在「设置 → 行情与数据源」可一键检测 6 大公开数据源连通与延迟，并按需切换自动/腾讯/Yahoo/东方财富。",
            "专业 K 线图：支持日 K 最多 360 根真实历史 K 线、MA5/10/20/60/120/200/250、布林带 BOLL、MACD、RSI 与 KDJ，支持双指缩放与十字准线查值。",
            "8 维综合情绪温度计：基于标普动量、波动率、避险情绪、中概/港股与大宗信号实时计算 0-100 情绪刻度。",
            "公开披露目录：直接同步美股 13F 机构持仓、SEC Form 4 高管增减持与美国国会官方 PTR 申报，绝不捏造任何交易日期或金额。",
        ),
        bulletsEn = listOf(
            "Probe all 6 public market sources and switch between Auto, Tencent, Yahoo, and EastMoney in Settings.",
            "K-Line charts load up to 360 real daily bars with MA5-MA250, BOLL, MACD, RSI, and KDJ overlays.",
            "8-factor Market Sentiment gauge computes a transparent 0-100 live score from real market signals.",
            "Public Disclosures fetch official SEC 13F, Form 4 insider filings, and House Clerk PTR records.",
        ),
    ),
    ManualChapter(
        id = "strategy_rebalance",
        titleZh = "第 5 章 · 策略配比与双模式再平衡",
        titleEn = "Chapter 5 · Target Strategy & Dual-Mode Rebalance",
        summaryZh = "自定义单标的或资产大类目标比例，按「全量调仓」或「纯后续补仓（只买不卖）」精确测算。",
        summaryEn = "Configure holding or asset-class targets with Full Rebalance or Buy-Only new cash allocation.",
        bulletsZh = listOf(
            "单标的配比：支持任意已持有及未持有标的（例如设定 QQQ 50% + VOO 50%），并可一键归一化至 100%。",
            "同指数合并开关：开启后，已持有的国内跟踪同一指数 ETF/联接基金（如 513100、016532）自动合并计入 QQQ 当前权重。",
            "模式一（变动现有资金）：同时计算超配标的卖出金额与低配标的买入金额，一步回到目标比例。",
            "模式二（纯后续补仓·只买不卖）：输入本次新增资金，严格不触发任何卖出操作，将新增资金优先精准分配给最欠配标的，并支持一键复制脱敏执行清单。",
        ),
        bulletsEn = listOf(
            "Configure custom holding-level targets (e.g. QQQ 50% + VOO 50%), including unheld tickers.",
            "Optional Index Equivalence Merge combines held ETFs/feeders tracking the same index into target weights.",
            "Full Rebalance computes exact buys & sells across existing capital.",
            "Incremental Buy-Only allocates new cash strictly to underweight targets with zero sells and copyable checklists.",
        ),
    ),
    ManualChapter(
        id = "health_backup_privacy",
        titleZh = "第 6 章 · 数据体检、本地备份、同步与隐私安全",
        titleEn = "Chapter 6 · Data Health, Backups, Sync & Privacy",
        summaryZh = "11 项数据健康一键修复、故障安全只读恢复、端到端加密同步与全站隐私脱敏。",
        summaryEn = "11-check Data Health repair, fail-closed recovery, E2E sync & full privacy masking.",
        bulletsZh = listOf(
            "数据健康中心（11 项核查）：缺失行情支持切源重试与单标的手动填价；缺失成本可直接弹窗补录；疑似重复/未配对转账可一键带筛选跳转流水页逐项处理。",
            "Fail-Closed 安全保护：数据库损坏或存在残留 WAL 文件时自动进入只读恢复模式，绝不静默删库；支持隔离副本自检与一键恢复本地快照。",
            "多端加密同步：采用 XChaCha20-Poly1305 端到端加密与 Ed25519 签名，支持本地局域网、WebDAV、SAF 文件夹与网盘同步，零云端锁定。",
            "隐私脱敏与设备锁：点击顶部眼睛按钮全站隐藏所有金额与份数；可在设置中配置 6 位以上本地 scrypt 安全密码与生物识别锁。",
        ),
        bulletsEn = listOf(
            "Data Health Center repairs missing quotes/FX/cost basis inline and deep-links ledger anomalies with filters.",
            "Fail-Closed Recovery protects original DB files on disk and runs isolated-copy integrity checks.",
            "Multi-device sync uses XChaCha20-Poly1305 E2E encryption with zero cloud lock-in.",
            "Privacy Mask hides every balance and input; configure scrypt local PIN & biometric lock in Settings.",
        ),
    ),
)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun UserManualScreen(
    onBack: () -> Unit,
    onReplayOnboarding: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    val isZh = isChineseLocale()
    var searchQuery by rememberSaveable { mutableStateOf("") }
    var expandedChapterIds by remember { mutableStateOf(setOf(MANUAL_CHAPTERS.first().id)) }

    val filteredChapters = remember(searchQuery, isZh) {
        val q = searchQuery.trim().lowercase()
        if (q.isEmpty()) {
            MANUAL_CHAPTERS
        } else {
            MANUAL_CHAPTERS.filter { ch ->
                val text = listOf(
                    ch.titleZh, ch.titleEn, ch.summaryZh, ch.summaryEn,
                    ch.bulletsZh.joinToString(" "), ch.bulletsEn.joinToString(" "),
                ).joinToString(" ").lowercase()
                text.contains(q)
            }
        }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .testTag("screen_user_manual"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.canvas,
                    titleContentColor = colors.inkPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(if (isZh) "星阶使用指南" else "Gildstep User Manual") },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                OutlinedTextField(
                    value = searchQuery,
                    onValueChange = { searchQuery = it },
                    leadingIcon = { Icon(Icons.Rounded.Search, null, tint = colors.inkMuted) },
                    placeholder = { Text(if (isZh) "搜索功能说明（如 信用卡 / 再平衡 / 回看 / 备份）" else "Search manual (credit card / rebalance / backup)") },
                    singleLine = true,
                    colors = gildstepFieldColors(),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("input_manual_search"),
                )
            }

            if (filteredChapters.isEmpty()) {
                item {
                    SectionCard {
                        Text(
                            text = if (isZh) "未找到匹配章节，请尝试其他关键词。" else "No matching chapters found.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = colors.inkMuted,
                        )
                    }
                }
            }

            items(filteredChapters, key = { it.id }) { chapter ->
                val expanded = searchQuery.isNotBlank() || chapter.id in expandedChapterIds
                SectionCard(
                    borderColor = if (expanded) colors.accentBorder else colors.border,
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                expandedChapterIds = if (chapter.id in expandedChapterIds) {
                                    expandedChapterIds - chapter.id
                                } else {
                                    expandedChapterIds + chapter.id
                                }
                            },
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            Icon(Icons.Rounded.MenuBook, null, tint = colors.accent, modifier = Modifier.size(18.dp))
                            Text(
                                text = if (isZh) chapter.titleZh else chapter.titleEn,
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                            )
                        }
                        Icon(
                            imageVector = if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                            contentDescription = null,
                            tint = colors.inkSecondary,
                        )
                    }
                    Spacer(modifier = Modifier.height(4.dp))
                    Text(
                        text = if (isZh) chapter.summaryZh else chapter.summaryEn,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                    if (expanded) {
                        HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 10.dp))
                        val bullets = if (isZh) chapter.bulletsZh else chapter.bulletsEn
                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            bullets.forEachIndexed { idx, line ->
                                Text(
                                    text = "${idx + 1}. $line",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                        }
                    }
                }
            }

            item {
                OutlinedButton(
                    onClick = onReplayOnboarding,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .testTag("btn_manual_replay_onboarding"),
                    shape = RoundedCornerShape(12.dp),
                    border = BorderStroke(1.dp, colors.accentBorder),
                    colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.accent),
                ) {
                    Icon(Icons.Rounded.Replay, null, modifier = Modifier.size(18.dp))
                    Spacer(modifier = Modifier.width(6.dp))
                    Text(if (isZh) "重新查看新手引导" else "Replay Onboarding Guide")
                }
            }
        }
    }
}
