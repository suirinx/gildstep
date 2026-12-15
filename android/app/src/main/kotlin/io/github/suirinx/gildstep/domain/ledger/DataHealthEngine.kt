package io.github.suirinx.gildstep.domain.ledger

import io.github.suirinx.gildstep.model.CashCheckpointRecord
import io.github.suirinx.gildstep.model.CorporateActionRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.SyncConflictRecord
import java.time.Duration
import java.time.Instant

enum class HealthCheckId {
    MISSING_PRICE,
    STALE_FX,
    BALANCE_MISMATCH,
    DUPLICATE_IMPORT,
    UNPAIRED_TRANSFER,
    UNCONFIRMED_CORPORATE_ACTION,
    PENDING_OTC_FUND_NAV,
    MISSING_COST_BASIS,
    SYNC_CONFLICTS,
    BACKUP_STALE_OR_MISSING,
    DATABASE_ANOMALY,
}

enum class HealthSeverity {
    OK,
    WARN,
    CRITICAL,
}

data class HealthCheckItem(
    val id: HealthCheckId,
    val severity: HealthSeverity,
    val issueCount: Int,
    val titleZh: String,
    val titleEn: String,
    val summaryZh: String,
    val summaryEn: String,
    val actionLabelZh: String,
    val actionLabelEn: String,
    val affectedIds: List<String> = emptyList(),
    val technicalDetail: String? = null,
)

data class DataHealthReport(
    val checks: List<HealthCheckItem>,
    val passedCount: Int,
    val totalCount: Int,
    val score: Int,
)

/**
 * Unified 11-item Data Health Center engine (Spec §4.4):
 * 1. Missing price  2. Stale/missing FX  3. Account balance mismatch
 * 4. Suspected duplicate import  5. Unpaired cross-account transfer
 * 6. Unconfirmed split/dividend  7. Pending OTC fund NAV
 * 8. Missing cost basis  9. Sync conflicts needing review
 * 10. Backup missing or stale  11. Database anomaly
 */
object DataHealthEngine {

    fun evaluate(
        summary: PortfolioValuationSummary,
        events: List<LedgerEventRecord>,
        cashCheckpoints: List<CashCheckpointRecord>,
        corporateActions: List<CorporateActionRecord>,
        fxSnapshots: Map<String, FxSnapshotRecord>,
        openConflicts: List<SyncConflictRecord>,
        lastBackupAtUtc: String?,
        databaseCorruptedOrWarning: String?,
        nowUtc: Instant = Instant.now(),
        dismissedIds: Set<HealthCheckId> = emptySet(),
    ): DataHealthReport {
        val checks = mutableListOf<HealthCheckItem>()

        // 1. Missing Price
        val missingPrices = summary.missingPriceSymbols
        checks += buildItem(
            id = HealthCheckId.MISSING_PRICE,
            count = missingPrices.size,
            critical = false,
            dismissed = HealthCheckId.MISSING_PRICE in dismissedIds,
            titleZh = "缺少最新行情价",
            titleEn = "Missing Market Prices",
            okZh = "全部持仓均已有可用行情价",
            okEn = "All active holdings have a usable market price",
            warnZh = "有 ${missingPrices.size} 项持仓暂无最新行情，暂按待估值显示",
            warnEn = "${missingPrices.size} holding(s) lack a market price and are excluded from total valuation",
            actionZh = "刷新或手动填价",
            actionEn = "Refresh or enter price",
            affected = missingPrices,
            detail = if (missingPrices.isNotEmpty()) "Missing quotes: ${missingPrices.joinToString(", ")}" else null,
        )

        // 2. Stale or Missing FX (> 48h old or completely missing)
        val staleFx = mutableListOf<String>()
        staleFx.addAll(summary.missingFxCurrencies.map { "$it/${summary.baseCurrency}" })
        for ((pair, fx) in fxSnapshots) {
            val fetched = runCatching { Instant.parse(fx.fetchedAt) }.getOrNull()
            if (fetched != null && Duration.between(fetched, nowUtc).toHours() > 48L) {
                if (pair !in staleFx) staleFx += pair
            }
        }
        checks += buildItem(
            id = HealthCheckId.STALE_FX,
            count = staleFx.size,
            critical = summary.missingFxCurrencies.isNotEmpty(),
            dismissed = HealthCheckId.STALE_FX in dismissedIds,
            titleZh = "汇率缺失或已过期",
            titleEn = "Missing or Stale FX Rates",
            okZh = "外币汇率均有效且在 48 小时内更新",
            okEn = "All foreign currency FX rates are available and fresh",
            warnZh = "有 ${staleFx.size} 组汇率缺失或超过 48 小时未更新（绝不按 1:1 估算）",
            warnEn = "${staleFx.size} FX pair(s) are missing or older than 48h (never approximated at 1:1)",
            actionZh = "更新汇率",
            actionEn = "Update FX",
            affected = staleFx,
            detail = if (staleFx.isNotEmpty()) "FX pairs needing update: ${staleFx.joinToString(", ")}" else null,
        )

        // 3. Account Balance Mismatch vs latest CashCheckpoint
        val cashMap = summary.cashBuckets.associateBy { "${it.accountId}:${it.currency}" }
        val latestCheckpointByKey = cashCheckpoints
            .groupBy { "${it.accountId}:${it.currency}" }
            .mapValues { (_, list) -> list.maxBy { it.observedDate } }
        val mismatchedAccounts = mutableListOf<String>()
        for ((key, cp) in latestCheckpointByKey) {
            val computed = cashMap[key]?.balanceNativeMinor ?: 0L
            if (computed != cp.observedTotalBalanceMinor) {
                mismatchedAccounts += key
            }
        }
        checks += buildItem(
            id = HealthCheckId.BALANCE_MISMATCH,
            count = mismatchedAccounts.size,
            critical = false,
            dismissed = HealthCheckId.BALANCE_MISMATCH in dismissedIds,
            titleZh = "账户余额与核对点不一致",
            titleEn = "Account Balance Mismatch",
            okZh = "全部账户余额与最近余额核对点一致",
            okEn = "All account balances match their latest balance checkpoints",
            warnZh = "有 ${mismatchedAccounts.size} 个账户的流水合计与您记录的余额存在差异",
            warnEn = "${mismatchedAccounts.size} account balance(s) differ from the latest checkpoint",
            actionZh = "核对余额",
            actionEn = "Reconcile balance",
            affected = mismatchedAccounts,
            detail = if (mismatchedAccounts.isNotEmpty()) "Mismatched cash buckets: ${mismatchedAccounts.joinToString(", ")}" else null,
        )

        // 4. Suspected Duplicate Import (duplicate active contentFingerprint)
        val activeEvents = events.filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
        val duplicateGroups = activeEvents
            .groupBy { it.contentFingerprint }
            .filter { it.key.isNotBlank() && it.value.size > 1 }
        val duplicateIds = duplicateGroups.values.flatten().map { it.id }
        checks += buildItem(
            id = HealthCheckId.DUPLICATE_IMPORT,
            count = duplicateGroups.size,
            critical = false,
            dismissed = HealthCheckId.DUPLICATE_IMPORT in dismissedIds,
            titleZh = "疑似重复录入或导入",
            titleEn = "Suspected Duplicate Entries",
            okZh = "未发现内容完全重复的交易流水",
            okEn = "No duplicate transaction fingerprints detected",
            warnZh = "发现 ${duplicateGroups.size} 组日期、标的与金额完全相同的记录，建议核对",
            warnEn = "Found ${duplicateGroups.size} group(s) of identical records to review",
            actionZh = "逐项核对",
            actionEn = "Review entries",
            affected = duplicateIds,
            detail = if (duplicateGroups.isNotEmpty()) "Duplicate fingerprints: ${duplicateGroups.size}" else null,
        )

        // 5. Unpaired Cross-Account Transfer (TRANSFER_INTERNAL without matching batch partner)
        val internalTransfers = activeEvents.filter { it.eventType == "TRANSFER_INTERNAL" }
        val transfersByBatch = internalTransfers.groupBy { it.batchId }
        val unpairedTransfers = internalTransfers.filter { ev ->
            ev.batchId.isNullOrBlank() || (transfersByBatch[ev.batchId]?.size ?: 0) < 2
        }.map { it.id }
        checks += buildItem(
            id = HealthCheckId.UNPAIRED_TRANSFER,
            count = unpairedTransfers.size,
            critical = false,
            dismissed = HealthCheckId.UNPAIRED_TRANSFER in dismissedIds,
            titleZh = "未配对的跨账户转账",
            titleEn = "Unpaired Account Transfers",
            okZh = "全部跨账户转账均已成对入账",
            okEn = "All internal transfers have matching paired legs",
            warnZh = "有 ${unpairedTransfers.size} 笔内部转账缺少对应的转入或转出记录",
            warnEn = "${unpairedTransfers.size} internal transfer(s) are missing a companion leg",
            actionZh = "补全配对",
            actionEn = "Pair transfer",
            affected = unpairedTransfers,
            detail = if (unpairedTransfers.isNotEmpty()) "Unpaired transfer event IDs: ${unpairedTransfers.joinToString(", ")}" else null,
        )

        // 6. Unconfirmed Corporate Action (split / dividend pending confirmation)
        val pendingCorpActions = corporateActions
            .filter { it.status == "pending_confirm" }
            .map { it.id }
        checks += buildItem(
            id = HealthCheckId.UNCONFIRMED_CORPORATE_ACTION,
            count = pendingCorpActions.size,
            critical = false,
            dismissed = HealthCheckId.UNCONFIRMED_CORPORATE_ACTION in dismissedIds,
            titleZh = "待确认的拆股或分红",
            titleEn = "Unconfirmed Splits & Dividends",
            okZh = "暂无待确认的公司行动记录",
            okEn = "No pending stock splits or dividends awaiting confirmation",
            warnZh = "有 ${pendingCorpActions.size} 条拆股或分红记录等待您核对确认",
            warnEn = "${pendingCorpActions.size} corporate action(s) await confirmation",
            actionZh = "去确认",
            actionEn = "Confirm now",
            affected = pendingCorpActions,
            detail = if (pendingCorpActions.isNotEmpty()) "Pending corporate action IDs: ${pendingCorpActions.joinToString(", ")}" else null,
        )

        // 7. Pending OTC Fund NAV (FUND_SUBSCRIBE_PENDING without matching confirm)
        val pendingOtcEvents = activeEvents
            .filter { it.eventType == "FUND_SUBSCRIBE_PENDING" }
            .map { it.id }
        checks += buildItem(
            id = HealthCheckId.PENDING_OTC_FUND_NAV,
            count = pendingOtcEvents.size,
            critical = false,
            dismissed = HealthCheckId.PENDING_OTC_FUND_NAV in dismissedIds,
            titleZh = "场外基金待确认净值与份额",
            titleEn = "Pending OTC Fund Confirmations",
            okZh = "全部场外基金申购均已确认官方份额",
            okEn = "All OTC mutual fund subscriptions have confirmed official shares",
            warnZh = "有 ${pendingOtcEvents.size} 笔场外基金申购在途，待官方净值公布后确认份额",
            warnEn = "${pendingOtcEvents.size} OTC fund subscription(s) are awaiting official NAV confirmation",
            actionZh = "查看待确认",
            actionEn = "View pending",
            affected = pendingOtcEvents,
            detail = if (pendingOtcEvents.isNotEmpty()) "Pending OTC event IDs: ${pendingOtcEvents.joinToString(", ")}" else null,
        )

        // 8. Missing Cost Basis
        val missingCostHoldings = summary.holdings
            .filter { it.quantityScaled > 0L && it.costBasisNativeMinor <= 0L && it.assetClass != "cash" }
            .map { it.symbol }
        checks += buildItem(
            id = HealthCheckId.MISSING_COST_BASIS,
            count = missingCostHoldings.size,
            critical = false,
            dismissed = HealthCheckId.MISSING_COST_BASIS in dismissedIds,
            titleZh = "持仓缺少成本基础",
            titleEn = "Holdings Missing Cost Basis",
            okZh = "全部持仓均有完整成本记录",
            okEn = "All active holdings have recorded cost basis",
            warnZh = "有 ${missingCostHoldings.size} 项持仓未填写买入成本，收益统计可能不完整",
            warnEn = "${missingCostHoldings.size} holding(s) have no cost basis recorded",
            actionZh = "补充成本",
            actionEn = "Fill cost basis",
            affected = missingCostHoldings,
            detail = if (missingCostHoldings.isNotEmpty()) "Holdings with 0 cost: ${missingCostHoldings.joinToString(", ")}" else null,
        )

        // 9. Sync Conflicts
        val activeConflicts = openConflicts.filter { it.status == "open" || it.status == "escalated" }
        checks += buildItem(
            id = HealthCheckId.SYNC_CONFLICTS,
            count = activeConflicts.size,
            critical = activeConflicts.isNotEmpty(),
            dismissed = HealthCheckId.SYNC_CONFLICTS in dismissedIds,
            titleZh = "多端同步冲突需核对",
            titleEn = "Sync Conflicts Needing Review",
            okZh = "多端账本完全一致，无待核对冲突",
            okEn = "No pending multi-device sync conflicts",
            warnZh = "有 ${activeConflicts.size} 项同步变更存在冲突，相关标的已安全隔离，等待您选择保留版本",
            warnEn = "${activeConflicts.size} sync conflict(s) isolated safely; tap to resolve with 1 click",
            actionZh = "一键处理冲突",
            actionEn = "Resolve conflicts",
            affected = activeConflicts.map { it.conflictId },
            detail = if (activeConflicts.isNotEmpty()) {
                "Open conflicts: ${activeConflicts.joinToString(", ") { "${it.conflictKind}@${it.bucketKey}" }}"
            } else null,
        )

        // 10. Backup Missing or Stale (> 7 days)
        val lastBackupInstant = lastBackupAtUtc?.let { runCatching { Instant.parse(it) }.getOrNull() }
        val backupStale = lastBackupInstant == null || Duration.between(lastBackupInstant, nowUtc).toDays() >= 7L
        checks += buildItem(
            id = HealthCheckId.BACKUP_STALE_OR_MISSING,
            count = if (backupStale) 1 else 0,
            critical = false,
            dismissed = HealthCheckId.BACKUP_STALE_OR_MISSING in dismissedIds,
            titleZh = "本地备份未完成或过旧",
            titleEn = "Local Backup Missing or Stale",
            okZh = "近 7 天内已完成本地加密/快照备份",
            okEn = "A verified local backup completed within the last 7 days",
            warnZh = if (lastBackupInstant == null) "尚未创建本地备份，建议立即备份账本以防设备丢失" else "距离上次本地备份已超过 7 天，建议立即更新备份",
            warnEn = if (lastBackupInstant == null) "No local backup created yet; create one to protect against device loss" else "Last local backup is over 7 days old",
            actionZh = "立即备份",
            actionEn = "Back up now",
            affected = if (backupStale) listOf("local_backup") else emptyList(),
            detail = "Last backup UTC: ${lastBackupAtUtc ?: "never"}",
        )

        // 11. Database Anomaly
        val hasDbAnomaly = !databaseCorruptedOrWarning.isNullOrBlank()
        checks += buildItem(
            id = HealthCheckId.DATABASE_ANOMALY,
            count = if (hasDbAnomaly) 1 else 0,
            critical = hasDbAnomaly,
            dismissed = false, // Database anomalies can NEVER be silently dismissed
            titleZh = "本地数据库完整性",
            titleEn = "Local Database Integrity",
            okZh = "本地账本数据库完整性校验正常",
            okEn = "Local SQLite WAL ledger passed integrity verification",
            warnZh = "检测到数据库异常，已保护原始文件并暂停写入",
            warnEn = "Database anomaly detected; original files preserved in read-only mode",
            actionZh = "进入恢复中心",
            actionEn = "Open recovery",
            affected = if (hasDbAnomaly) listOf("gildstep_ledger.db") else emptyList(),
            detail = databaseCorruptedOrWarning,
        )

        val passedCount = checks.count { it.severity == HealthSeverity.OK }
        val score = ((passedCount * 100) / checks.size).coerceIn(0, 100)
        return DataHealthReport(
            checks = checks,
            passedCount = passedCount,
            totalCount = checks.size,
            score = score,
        )
    }

    private fun buildItem(
        id: HealthCheckId,
        count: Int,
        critical: Boolean,
        dismissed: Boolean,
        titleZh: String,
        titleEn: String,
        okZh: String,
        okEn: String,
        warnZh: String,
        warnEn: String,
        actionZh: String,
        actionEn: String,
        affected: List<String>,
        detail: String?,
    ): HealthCheckItem {
        val effectiveCount = if (dismissed) 0 else count
        val severity = when {
            effectiveCount == 0 -> HealthSeverity.OK
            critical -> HealthSeverity.CRITICAL
            else -> HealthSeverity.WARN
        }
        return HealthCheckItem(
            id = id,
            severity = severity,
            issueCount = effectiveCount,
            titleZh = titleZh,
            titleEn = titleEn,
            summaryZh = if (effectiveCount == 0) okZh else warnZh,
            summaryEn = if (effectiveCount == 0) okEn else warnEn,
            actionLabelZh = actionZh,
            actionLabelEn = actionEn,
            affectedIds = affected,
            technicalDetail = detail,
        )
    }
}
