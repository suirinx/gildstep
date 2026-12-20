package io.github.suirinx.gildstep.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import io.github.suirinx.gildstep.data.repositories.AccountRepository
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.importer.BuiltinCsvPresetId
import io.github.suirinx.gildstep.domain.ledger.OverlapDetector
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AppThemePreset
import io.github.suirinx.gildstep.model.PortfolioGroupRecord
import io.github.suirinx.gildstep.model.SyncConflictRecord
import io.github.suirinx.gildstep.model.ThemeMode
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.UsMarketDataSource
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * Resolves whether the active Compose UI configuration locale is Chinese (`zh`),
 * keeping inline copy 100% synchronized with `stringResource(...)` (Gate #27).
 */
@Composable
fun isChineseLocale(): Boolean {
    val cfg = LocalConfiguration.current
    val loc = cfg.locales.takeIf { !it.isEmpty }?.get(0) ?: java.util.Locale.getDefault()
    return loc.language.equals("zh", ignoreCase = true)
}

/**
 * Masks sensitive text inputs whenever Privacy Blur is active (Gate #26).
 */
fun sensitiveInputVisualTransformation(privacyMasked: Boolean): VisualTransformation =
    if (privacyMasked) PasswordVisualTransformation('•') else VisualTransformation.None

fun localizedAccountType(type: AccountType, isZh: Boolean): String = when (type) {
    AccountType.BROKER -> if (isZh) "券商" else "Broker"
    AccountType.FUND_PLATFORM -> if (isZh) "基金平台" else "Fund"
    AccountType.BANK -> if (isZh) "银行" else "Bank"
    AccountType.CRYPTO_EXCHANGE -> if (isZh) "加密账户" else "Crypto"
    AccountType.CASH_WALLET -> if (isZh) "现金钱包" else "Cash"
    AccountType.OTHER -> if (isZh) "其他" else "Other"
}

fun localizedEventType(eventType: String, isZh: Boolean): String = when (eventType.trim().uppercase()) {
    "BUY" -> if (isZh) "买入" else "Buy"
    "SELL" -> if (isZh) "卖出" else "Sell"
    "DIVIDEND" -> if (isZh) "分红" else "Dividend"
    "INTEREST" -> if (isZh) "利息" else "Interest"
    "DEPOSIT" -> if (isZh) "转入" else "Deposit"
    "WITHDRAW" -> if (isZh) "转出" else "Withdraw"
    "TRANSFER_INTERNAL" -> if (isZh) "账户互转" else "Transfer"
    "TRANSFER_EXTERNAL" -> if (isZh) "外部转入" else "External Transfer"
    "OPENING_POSITION", "OPENING_SNAPSHOT", "HOLDINGS_SNAPSHOT" -> if (isZh) "期初持仓" else "Opening Holding"
    "FEE" -> if (isZh) "费用" else "Fee"
    "REVERSAL" -> if (isZh) "冲销" else "Reversal"
    "SPLIT", "CORPORATE_ACTION" -> if (isZh) "拆股/公司行动" else "Split / Action"
    "DRIP" -> if (isZh) "红利再投" else "DRIP"
    "CONTRIBUTION" -> if (isZh) "定投/追加" else "Contribution"
    "REDEMPTION" -> if (isZh) "赎回" else "Redemption"
    "FUND_SUBSCRIBE_PENDING" -> if (isZh) "基金申购待确认" else "Pending Subscription"
    "FUND_SUBSCRIBE_CONFIRM" -> if (isZh) "基金份额确认" else "Fund Confirmed"
    "REPAYMENT" -> if (isZh) "还款" else "Repayment"
    "CALIBRATION" -> if (isZh) "期初校准" else "Calibration"
    "ADJUSTMENT" -> if (isZh) "调整" else "Adjustment"
    else -> if (isZh) "其他记录" else "Other Entry"
}

fun localizedThemeMode(mode: ThemeMode, isZh: Boolean): String = when (mode) {
    ThemeMode.DARK -> if (isZh) "深色" else "Dark"
    ThemeMode.LIGHT -> if (isZh) "浅色" else "Light"
    ThemeMode.SYSTEM -> if (isZh) "跟随系统" else "System"
}

fun localizedThemePreset(preset: AppThemePreset, isZh: Boolean): String = when (preset) {
    AppThemePreset.K2_CHAMPAGNE -> if (isZh) "松烟香槟" else "Pine & Champagne"
    AppThemePreset.IVORY_DAYLIGHT -> if (isZh) "宣纸雅白" else "Ivory Daylight"
    AppThemePreset.N2_SLATE -> if (isZh) "雾灰青岚" else "Slate Mist"
    AppThemePreset.K2_STONE -> if (isZh) "茶墨温棕" else "Warm Stone"
    AppThemePreset.K1_LAVENDER -> if (isZh) "暮梅暗紫" else "Dusk Plum"
}

fun localizedOverviewSection(sectionKey: String, isZh: Boolean): String = when (sectionKey) {
    "hero_net_worth" -> if (isZh) "总资产与净资产主卡片" else "Net Worth Hero Card"
    "qdii_reference" -> if (isZh) "今日参考估值卡片" else "Today's Reference Valuation"
    "official_returns_summary" -> if (isZh) "正式收益摘要卡片" else "Official Returns Summary"
    "investable_cash" -> if (isZh) "个人真实可投现金" else "True Investable Cash"
    "top_holdings" -> if (isZh) "持仓估值列表" else "Holdings Valuation List"
    "recent_activity" -> if (isZh) "近期交易流水" else "Recent Activity"
    "market_hub_entry" -> if (isZh) "行情与研究快捷横幅" else "Market Hub Banner"
    "curve" -> if (isZh) "历史资产走势曲线" else "Net Worth Curve"
    "today_breakdown" -> if (isZh) "今日盈亏拆分" else "Today's Breakdown"
    else -> sectionKey
}

fun localizedAlertRuleKind(kind: String, isZh: Boolean): String = when (kind.lowercase()) {
    "price_above" -> if (isZh) "价格高于" else "Price Above"
    "price_below" -> if (isZh) "价格低于" else "Price Below"
    "daily_change_pct" -> if (isZh) "单日涨跌幅" else "Daily Change %"
    "drift_bps" -> if (isZh) "配置偏离" else "Allocation Drift"
    "low_balance" -> if (isZh) "余额低于" else "Low Balance"
    "shortfall" -> if (isZh) "资金缺口" else "Funding Shortfall"
    else -> if (isZh) "价格提醒" else "Price Alert"
}

fun localizedOverlapAction(action: String, isZh: Boolean): String = when (action) {
    OverlapDetector.ACTION_CALIBRATE_OPENING_SNAPSHOT ->
        if (isZh) "自动校准期初快照余额（避免重复计算份额）" else "Calibrate opening snapshot residual (prevents double-counting)"
    OverlapDetector.ACTION_RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT ->
        if (isZh) "补录买入数量大于期初快照，请先更新期初快照或补录卖出" else "Backfilled buy exceeds opening snapshot; update snapshot or add missing sell"
    OverlapDetector.ACTION_APPEND_POST_SNAPSHOT ->
        if (isZh) "按正常后续交易入账" else "Append as normal post-snapshot trade"
    else -> if (isZh) "需要确认后入账" else "Review before saving"
}

fun localizedAttributionBucket(key: String, isZh: Boolean): String = when (key.lowercase()) {
    "net_contribution", "contributions", "contribution" -> if (isZh) "净投入本金" else "Net Contributions"
    "price_change", "price", "market_price" -> if (isZh) "标的涨跌贡献" else "Price Change"
    "dividends", "dividend_interest", "income" -> if (isZh) "分红与利息收入" else "Dividends & Interest"
    "fx", "fx_impact", "currency" -> if (isZh) "汇率波动影响" else "Currency Impact"
    "fees_tax", "fees", "fee_tax" -> if (isZh) "交易费用与税费" else "Fees & Taxes"
    "net_profit", "total_profit" -> if (isZh) "真实净收益" else "True Profit"
    else -> if (isZh) "收益分项" else "Return Component"
}

fun localizedCsvPreset(preset: BuiltinCsvPresetId, isZh: Boolean): String = when (preset) {
    BuiltinCsvPresetId.GENERIC -> if (isZh) "通用表格" else "Generic CSV"
    BuiltinCsvPresetId.FUTU_CN -> if (isZh) "富途牛牛" else "Futu / moomoo"
    BuiltinCsvPresetId.TIGER_BROKERS -> if (isZh) "老虎证券" else "Tiger Brokers"
    BuiltinCsvPresetId.IBKR_ACTIVITY -> if (isZh) "盈透证券" else "IBKR"
    BuiltinCsvPresetId.SCHWAB_CSV -> if (isZh) "嘉信理财" else "Charles Schwab"
    BuiltinCsvPresetId.EASTMONEY_CN -> if (isZh) "东方财富" else "Eastmoney"
    BuiltinCsvPresetId.TONGHUASHUN_CN -> if (isZh) "同花顺" else "Tonghuashun"
    BuiltinCsvPresetId.CN_BROKER_GB -> if (isZh) "A股通用交割单" else "A-Share Broker"
    BuiltinCsvPresetId.TIANTIAN_FUND -> if (isZh) "天天基金" else "Tiantian Fund"
    BuiltinCsvPresetId.ALIPAY_FUND -> if (isZh) "支付宝基金" else "Alipay Fund"
    BuiltinCsvPresetId.OKX_SPOT -> if (isZh) "OKX 现货" else "OKX Spot"
    BuiltinCsvPresetId.BINANCE_SPOT -> if (isZh) "币安现货" else "Binance Spot"
    BuiltinCsvPresetId.SNOWBALL_X -> if (isZh) "雪盈证券" else "Snowball X"
    BuiltinCsvPresetId.HUATAI_CN -> if (isZh) "华泰证券" else "Huatai Securities"
    BuiltinCsvPresetId.CMB_SEC_CN -> if (isZh) "招商证券" else "CMB Securities"
    BuiltinCsvPresetId.CITIC_CN -> if (isZh) "中信证券" else "CITIC Securities"
    BuiltinCsvPresetId.WECHAT_LCT -> if (isZh) "微信理财通" else "WeChat Wealth"
    BuiltinCsvPresetId.DANJUAN_FUND -> if (isZh) "蛋卷/雪球基金" else "Danjuan Fund"
}

fun localizedCsvPresetById(presetId: String, isZh: Boolean): String {
    val found = BuiltinCsvPresetId.entries.firstOrNull { it.id.equals(presetId, ignoreCase = true) }
    return if (found != null) localizedCsvPreset(found, isZh) else if (isZh) "自定义模板" else "Custom Template"
}

fun localizedOcrConfidence(confidence: String, isZh: Boolean): String = when (confidence.lowercase()) {
    "high" -> if (isZh) "高置信" else "High"
    "medium" -> if (isZh) "中置信" else "Medium"
    "low" -> if (isZh) "待核对" else "Review"
    else -> if (isZh) "待核对" else "Review"
}

fun localizedConflictKind(kind: String, isZh: Boolean): String = when (kind.lowercase()) {
    "broker_order_mismatch" -> if (isZh) "同订单金额不一致" else "Order Amount Mismatch"
    "concurrent_economic_edit" -> if (isZh) "多端同时修改金额/数量" else "Concurrent Amount Edit"
    "edit_vs_reversal" -> if (isZh) "修改与冲销冲突" else "Edit vs Reversal"
    "concurrent_oversell" -> if (isZh) "离线卖出超出持仓" else "Concurrent Oversell"
    "archived_account_write" -> if (isZh) "已归档账户新写入" else "Write to Archived Account"
    "reconciliation_lock_violation" -> if (isZh) "历史已锁定日期修改" else "Locked Period Edit"
    "unknown_op_type" -> if (isZh) "检测到新版同步记录" else "Newer Sync Version Required"
    "operation_hash_tampering" -> if (isZh) "同步记录完整性校验未通过" else "Integrity Verification Failed"
    "divergent_conflict_resolution" -> if (isZh) "多端冲突处理选择不一致" else "Divergent Conflict Choices"
    "missing_prerequisite_entity" -> if (isZh) "关联账户尚未同步" else "Missing Linked Account"
    else -> if (isZh) "同步差异待确认" else "Sync Difference to Review"
}

fun localizedBucketType(bucketType: String, isZh: Boolean): String = when (bucketType.lowercase()) {
    "entity" -> if (isZh) "单笔记录" else "Single Record"
    "position" -> if (isZh) "持仓数量" else "Holding Quantity"
    "cash" -> if (isZh) "现金余额" else "Cash Balance"
    "account" -> if (isZh) "账户状态" else "Account Status"
    "reconciliation_lock" -> if (isZh) "对账锁定期" else "Reconciliation Lock"
    "security" -> if (isZh) "安全校验" else "Security Check"
    "protocol" -> if (isZh) "版本兼容" else "Version Compatibility"
    else -> if (isZh) "账本范围" else "Ledger Scope"
}

fun localizedConflictStatus(status: String, isZh: Boolean): String = when (status.lowercase()) {
    "open" -> if (isZh) "待确认" else "Needs Review"
    "escalated" -> if (isZh) "需优先处理" else "Escalated"
    "resolved" -> if (isZh) "已处理" else "Resolved"
    else -> if (isZh) "待确认" else "Review"
}

fun localizedConflictSummary(conflict: SyncConflictRecord, isZh: Boolean, privacyMasked: Boolean): String {
    val base = when (conflict.conflictKind.lowercase()) {
        "concurrent_oversell" -> if (isZh) {
            "多台设备在离线期间同时卖出了同一标的，已暂停该持仓计算并回退到一致基线，请选择保留哪一端记录。"
        } else {
            "Multiple devices sold the same holding while offline. That holding is paused at the last consistent baseline until you choose which record to keep."
        }
        "concurrent_economic_edit" -> if (isZh) {
            "两台设备同时修改了同一笔交易的关键金额或数量，请选择保留本机或远端版本。"
        } else {
            "Two devices edited the amount or quantity of the same entry concurrently. Choose which version to keep."
        }
        "edit_vs_reversal" -> if (isZh) {
            "一端修改了该交易，另一端将其冲销，请选择最终保留状态。"
        } else {
            "One device edited this entry while another reversed it. Choose which outcome to keep."
        }
        "broker_order_mismatch" -> if (isZh) {
            "检测到相同的券商订单号对应了不同金额，请核对后选择正确记录。"
        } else {
            "The same broker order reference arrived with different amounts. Review and select the accurate entry."
        }
        "archived_account_write" -> if (isZh) {
            "在账户归档的同时有另一台设备写入了新交易，请选择是否保留该笔交易。"
        } else {
            "A new trade was recorded while this account was archived on another device. Choose how to proceed."
        }
        "reconciliation_lock_violation" -> if (isZh) {
            "检测到针对已对账锁定日期之前的历史写入，已被安全隔离等待确认。"
        } else {
            "A backdated entry arrived on or before a locked reconciliation date and was isolated for your review."
        }
        "divergent_conflict_resolution" -> if (isZh) {
            "多台设备对同一冲突选择了不同处理方案，请统一确认最终结果。"
        } else {
            "Different resolution choices were picked on separate devices. Confirm the final unified decision."
        }
        "operation_hash_tampering" -> if (isZh) {
            "收到校验签名不匹配的异常同步包，系统已自动拦截并拒绝入账。"
        } else {
            "An incoming record failed authenticity verification and was blocked from modifying your ledger."
        }
        "unknown_op_type" -> if (isZh) {
            "收到较新版本客户端产生的记录类型，请先升级星阶后再同步。"
        } else {
            "A record from a newer version of Gildstep arrived. Update the app before applying it."
        }
        else -> if (isZh) {
            "检测到多端同步差异，仅影响当前条目，其他资产不受影响。"
        } else {
            "A sync difference was isolated to this item while all other assets remain unaffected."
        }
    }
    return if (privacyMasked) PrivacyFormatters.maskSensitiveText(base, true) else base
}

fun localizedRecoveryReason(reasonCode: String, isZh: Boolean): String = when (reasonCode.uppercase()) {
    "ORPHAN_LEDGER_FILES" -> if (isZh) "检测到未完成的账本残留文件" else "Incomplete Ledger Files Detected"
    "UNRECOGNIZED_LEDGER_ARTIFACTS" -> if (isZh) "检测到待核查的恢复文件" else "Unexpected Recovery Artifacts Detected"
    "INVALID_SQLITE_HEADER" -> if (isZh) "主账本文件头损坏或截断" else "Ledger File Header Corrupted"
    "RUNTIME_SQLITE_CORRUPTION" -> if (isZh) "运行期间检测到文件异常" else "Storage Integrity Issue Detected"
    "INTEGRITY_CHECK_FAILED" -> if (isZh) "账本完整性自检未通过" else "Integrity Self-Check Failed"
    "FOREIGN_KEY_CHECK_FAILED" -> if (isZh) "账本关联数据不一致" else "Ledger Reference Integrity Issue"
    else -> if (isZh) "检测到存储异常（已启用只读保护）" else "Storage Issue Detected (Read-Only Protection)"
}

fun localizedDcaFrequency(freq: String, isZh: Boolean): String = when (freq.lowercase()) {
    "daily", "daily_trading_day" -> if (isZh) "每个交易日" else "Each Trading Day"
    "weekly" -> if (isZh) "每周定投" else "Weekly"
    "biweekly" -> if (isZh) "每两周定投" else "Biweekly"
    "monthly" -> if (isZh) "每月定投" else "Monthly"
    else -> if (isZh) "定投计划" else "Recurring"
}

fun localizedMarketLabel(market: String, isZh: Boolean): String = when (market.trim().uppercase()) {
    "CN_A", "CN" -> if (isZh) "A股" else "CN A-Share"
    "CN_ETF" -> if (isZh) "场内ETF" else "CN ETF"
    "CN_OTC_FUND" -> if (isZh) "场外基金" else "CN OTC Fund"
    "HK" -> if (isZh) "港股" else "HK"
    "US" -> if (isZh) "美股" else "US"
    "JP" -> if (isZh) "日股" else "JP"
    "KR" -> if (isZh) "韩股" else "KR"
    "GOLD_CN" -> if (isZh) "国内黄金" else "CN Gold"
    "GOLD_INTL" -> if (isZh) "国际黄金" else "Intl Gold"
    "CASH_FI" -> if (isZh) "现金与固收" else "Cash & Fixed Income"
    "CRYPTO" -> if (isZh) "加密资产" else "Crypto"
    "NON_STANDARD" -> if (isZh) "非标资产" else "Other Asset"
    "GLOBAL" -> if (isZh) "全球市场" else "Global"
    else -> market
}

fun localizedTargetLevel(level: String, isZh: Boolean): String = when (level.lowercase()) {
    "asset_class" -> if (isZh) "按资产大类" else "By Asset Class"
    "holding" -> if (isZh) "按单个标的" else "By Holding"
    else -> if (isZh) "目标配置" else "Allocation"
}

fun localizedDeviceStatus(status: String, isZh: Boolean): String = when (status.lowercase()) {
    "active" -> if (isZh) "已信任" else "Trusted"
    "revoked" -> if (isZh) "已撤销" else "Revoked"
    else -> if (isZh) "待确认" else "Pending"
}

fun localizedAssetClassLabel(assetClass: String, isZh: Boolean): String = when (assetClass.lowercase()) {
    "equity_cn" -> if (isZh) "A股" else "CN Equities"
    "equity_hk" -> if (isZh) "港股" else "HK Equities"
    "equity_us" -> if (isZh) "美股" else "US Equities"
    "equity_global" -> if (isZh) "全球股票" else "Global Equities"
    "etf" -> "ETF"
    "mutual_fund" -> if (isZh) "公募基金" else "Mutual Funds"
    "cash" -> if (isZh) "现金" else "Cash"
    "fixed_income" -> if (isZh) "固收/债券" else "Fixed Income"
    "gold" -> if (isZh) "黄金" else "Gold"
    "crypto" -> if (isZh) "加密资产" else "Crypto"
    "bank_wealth" -> if (isZh) "银行理财" else "Bank Wealth"
    "real_estate" -> if (isZh) "房产" else "Real Estate"
    "liability" -> if (isZh) "负债" else "Liabilities"
    else -> if (isZh) "其他" else "Other"
}

/**
 * Formats stored JSON basis-point target weights (`{"equity_cn":3500,"cash":1000}`)
 * into clean human-readable labels (`CN Equities 35% · Cash 10%`) — NEVER raw JSON!
 */
fun formatTargetWeightsHumanReadable(rawJson: String, isZh: Boolean): String {
    val parsed = runCatching { Json.parseToJsonElement(rawJson).jsonObject }.getOrNull()
        ?: return if (isZh) "已配置自定义权重" else "Custom target weights configured"
    if (parsed.isEmpty()) return if (isZh) "暂无配置权重" else "No weights set"
    return parsed.entries.joinToString(" · ") { (k, v) ->
        val bps = v.jsonPrimitive.intOrNull ?: 0
        val pct = if (bps % 100 == 0) "${bps / 100}%" else "${bps / 100.0}%"
        "${localizedAssetClassLabel(k, isZh)} $pct"
    }
}

/**
 * Dynamically localizes built-in default portfolio group IDs (`grp_investment`, `grp_net_worth`)
 * so switching to English never displays hardcoded Chinese group names stored in SQLite (T22).
 */
fun localizedPortfolioGroupName(groupId: String, rawName: String, isZh: Boolean): String = when (groupId) {
    AccountRepository.DEFAULT_INVESTMENT_GROUP_ID -> if (isZh) "投资资产" else "Investment Portfolio"
    AccountRepository.DEFAULT_NET_WORTH_GROUP_ID -> if (isZh) "生活与负债" else "Personal & Liabilities"
    else -> rawName
}

fun localizedPortfolioGroupName(group: PortfolioGroupRecord, isZh: Boolean): String =
    localizedPortfolioGroupName(group.id, group.name, isZh)

fun localizedUsMarketDataSource(source: UsMarketDataSource, isZh: Boolean): String = when (source) {
    UsMarketDataSource.PUBLIC -> if (isZh) "自动" else "Auto"
    UsMarketDataSource.SCHWAB -> if (isZh) "嘉信（需授权）" else "Schwab (sign in)"
}

fun localizedMarketDataSourcePreference(pref: MarketDataSourcePreference, isZh: Boolean): String = when (pref) {
    MarketDataSourcePreference.AUTO -> if (isZh) "自动" else "Auto"
    MarketDataSourcePreference.TENCENT -> if (isZh) "腾讯" else "Tencent"
    MarketDataSourcePreference.YAHOO -> "Yahoo"
    MarketDataSourcePreference.EASTMONEY -> if (isZh) "东方财富" else "EastMoney"
}
