package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.domain.ledger.ComputedHolding
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate

/**
 * Pure deterministic engine for **Batch 5 Pro Alerts, Disclosure Inbox & Morning Daily Brief**
 * (Pro P5 / P6 / P7 / P8):
 * - Outage-immune QDII quota change detector (`UNAVAILABLE` never triggers false alerts)
 * - 52W/Peak Drawdown Hysteresis state machine (`ARMED -> TRIGGERED -> REARMED`)
 * - Idempotent Disclosure Inbox merge by `filingId`
 * - Structured Morning Daily Brief with strictly privacy-safe lock-screen notification copy
 *   (Privacy Canary `8362517` guaranteed zero-leak!)
 */
object ProAlertsAndBriefEngine {

    @Serializable
    enum class HysteresisState {
        ARMED,
        TRIGGERED,
    }

    @Serializable
    data class DrawdownAlertRule(
        val id: String,
        val symbol: String,
        val displayNameZh: String,
        val displayNameEn: String,
        val triggerDrawdownBps: Int, // negative or magnitude; e.g. -1000 = -10.0% from 52W peak
        val rearmDrawdownBps: Int = -500, // rebounds above -5.0% -> re-arms!
        val state: HysteresisState = HysteresisState.ARMED,
        val enabled: Boolean = true,
        val lastTriggeredAtUtc: String? = null,
    )

    data class DrawdownEvalResult(
        val updatedRule: DrawdownAlertRule,
        val didFireNow: Boolean,
        val didRearmNow: Boolean,
        val observedDrawdownBps: Int?,
    )

    @Serializable
    data class QuotaSnapshotMemory(
        val fundCode: String,
        val lastConfirmedStatus: String, // "OPEN" | "LIMITED" | "SUSPENDED"
        val lastConfirmedLimitMinor: Long? = null,
        val updatedAtUtc: String,
    )

    data class QuotaChangeAlert(
        val fundCode: String,
        val fundNameZh: String,
        val fundNameEn: String,
        val previousStatus: String,
        val currentStatus: String,
        val previousLimitMinor: Long?,
        val currentLimitMinor: Long?,
        val summaryZh: String,
        val summaryEn: String,
    )

    @Serializable
    data class DisclosureInboxItem(
        val filingId: String,
        val category: String, // "13F" | "FORM4" | "PTR"
        val entityId: String,
        val entityName: String,
        val periodOrDate: String,
        val summaryZh: String,
        val summaryEn: String,
        val sourceUrl: String,
        val read: Boolean = false,
        val createdAtUtc: String,
    )

    @Serializable
    data class BriefHoldingDelta(
        val symbol: String,
        val name: String,
        val pnlBaseMinor: Long,
        val returnBps: Int?,
    )

    @Serializable
    data class BriefMarketIndexLine(
        val code: String,
        val nameZh: String,
        val nameEn: String,
        val changeBps: Int?,
        val drawdownFrom52wHighBps: Int?,
    )

    @Serializable
    data class DailyBriefConfig(
        val enabled: Boolean = false,
        val pushHour: Int = 8,
        val pushMinute: Int = 30,
        val nasdaqMoveThresholdBps: Int = 150, // 1.50%
    )

    @Serializable
    data class MorningDailyBrief(
        val id: String,
        val dateIso: String,
        val baseCurrency: String,
        val portfolioDailyPnlBaseMinor: Long?,
        val portfolioDailyReturnBps: Int?,
        val topContributors: List<BriefHoldingDelta>,
        val topDetractors: List<BriefHoldingDelta>,
        val marketLines: List<BriefMarketIndexLine>,
        val nasdaqThresholdAlertTriggered: Boolean,
        val generatedAtUtc: String,
    )

    fun defaultDrawdownRules(): List<DrawdownAlertRule> = listOf(
        DrawdownAlertRule(
            id = "dd-ndx-10",
            symbol = "NDX",
            displayNameZh = "纳斯达克 100",
            displayNameEn = "Nasdaq-100",
            triggerDrawdownBps = -1000,
            rearmDrawdownBps = -500,
            enabled = false,
        ),
        DrawdownAlertRule(
            id = "dd-spx-10",
            symbol = "SPX",
            displayNameZh = "标普 500",
            displayNameEn = "S&P 500",
            triggerDrawdownBps = -1000,
            rearmDrawdownBps = -500,
            enabled = false,
        ),
        DrawdownAlertRule(
            id = "dd-dji-10",
            symbol = "DJI",
            displayNameZh = "道琼斯工业",
            displayNameEn = "Dow Jones",
            triggerDrawdownBps = -1000,
            rearmDrawdownBps = -500,
            enabled = false,
        ),
    )

    /**
     * Outage-immune QDII quota change detector:
     * Ignores `DataQuality.UNAVAILABLE` / unverified probes so network outages NEVER clear last confirmed state
     * or fire bogus restore alerts when connectivity returns!
     */
    fun detectQdiiQuotaChanges(
        watchedFundCodes: Set<String>,
        previousMemory: Map<String, QuotaSnapshotMemory>,
        latestQuotas: List<QdiiQuotaItem>,
        nowUtc: String = Instant.now().toString(),
    ): Pair<Map<String, QuotaSnapshotMemory>, List<QuotaChangeAlert>> {
        val nextMemory = previousMemory.toMutableMap()
        val alerts = mutableListOf<QuotaChangeAlert>()
        val normWatched = watchedFundCodes.map { it.trim().uppercase() }.toSet()

        for (item in latestQuotas) {
            val code = item.fundCode.trim().uppercase()
            if (code !in normWatched) continue
            // Outage immunity: skip unverified / unavailable items without mutating memory!
            if (item.dataQuality == DataQuality.UNAVAILABLE) continue

            val curStatus = item.status.name
            val prev = previousMemory[code]
            if (prev == null) {
                nextMemory[code] = QuotaSnapshotMemory(
                    fundCode = code,
                    lastConfirmedStatus = curStatus,
                    lastConfirmedLimitMinor = item.dailyLimitMinor,
                    updatedAtUtc = nowUtc,
                )
                continue
            }

            val statusChanged = prev.lastConfirmedStatus != curStatus
            val limitChanged = prev.lastConfirmedLimitMinor != item.dailyLimitMinor &&
                (item.dailyLimitMinor != null || prev.lastConfirmedLimitMinor != null)
            if (statusChanged || limitChanged) {
                alerts += QuotaChangeAlert(
                    fundCode = code,
                    fundNameZh = item.fundName,
                    fundNameEn = item.fundNameEn.ifBlank { "Fund $code" },
                    previousStatus = prev.lastConfirmedStatus,
                    currentStatus = curStatus,
                    previousLimitMinor = prev.lastConfirmedLimitMinor,
                    currentLimitMinor = item.dailyLimitMinor,
                    summaryZh = "${item.fundName}($code) 申购额度由 ${localizeQuotaStatus(prev.lastConfirmedStatus, true)} 调整为 ${localizeQuotaStatus(curStatus, true)}",
                    summaryEn = "${item.fundNameEn.ifBlank { code }} quota changed from ${localizeQuotaStatus(prev.lastConfirmedStatus, false)} to ${localizeQuotaStatus(curStatus, false)}",
                )
            }
            nextMemory[code] = QuotaSnapshotMemory(
                fundCode = code,
                lastConfirmedStatus = curStatus,
                lastConfirmedLimitMinor = item.dailyLimitMinor,
                updatedAtUtc = nowUtc,
            )
        }
        return nextMemory to alerts
    }

    /**
     * Hysteresis evaluator for 52W / Peak Drawdown alerts:
     * - `ARMED` & `drawdownBps <= triggerDrawdownBps` -> transitions to `TRIGGERED` & fires once!
     * - `TRIGGERED` & `drawdownBps <= triggerDrawdownBps` -> stays `TRIGGERED`, does NOT re-fire!
     * - `TRIGGERED` & `drawdownBps >= rearmDrawdownBps` -> rebounds & transitions back to `ARMED`!
     */
    fun evaluateDrawdownRule(
        rule: DrawdownAlertRule,
        observedDrawdownBps: Int?,
        nowUtc: String = Instant.now().toString(),
    ): DrawdownEvalResult {
        if (!rule.enabled || observedDrawdownBps == null) {
            return DrawdownEvalResult(rule, didFireNow = false, didRearmNow = false, observedDrawdownBps = observedDrawdownBps)
        }
        val trigger = -kotlin.math.abs(rule.triggerDrawdownBps)
        val rearm = -kotlin.math.abs(rule.rearmDrawdownBps).coerceAtMost(kotlin.math.abs(trigger))
        return when (rule.state) {
            HysteresisState.ARMED -> {
                if (observedDrawdownBps <= trigger) {
                    DrawdownEvalResult(
                        updatedRule = rule.copy(state = HysteresisState.TRIGGERED, lastTriggeredAtUtc = nowUtc),
                        didFireNow = true,
                        didRearmNow = false,
                        observedDrawdownBps = observedDrawdownBps,
                    )
                } else {
                    DrawdownEvalResult(rule, didFireNow = false, didRearmNow = false, observedDrawdownBps = observedDrawdownBps)
                }
            }

            HysteresisState.TRIGGERED -> {
                if (observedDrawdownBps >= rearm) {
                    DrawdownEvalResult(
                        updatedRule = rule.copy(state = HysteresisState.ARMED),
                        didFireNow = false,
                        didRearmNow = true,
                        observedDrawdownBps = observedDrawdownBps,
                    )
                } else {
                    DrawdownEvalResult(rule, didFireNow = false, didRearmNow = false, observedDrawdownBps = observedDrawdownBps)
                }
            }
        }
    }

    /**
     * Idempotently merges newly fetched disclosure updates into the persisted inbox without creating duplicates.
     */
    fun mergeDisclosureInboxItems(
        existing: List<DisclosureInboxItem>,
        incoming: List<DisclosureInboxItem>,
        maxItems: Int = 150,
    ): Pair<List<DisclosureInboxItem>, List<DisclosureInboxItem>> {
        val existingIds = existing.map { it.filingId }.toSet()
        val genuinelyNew = incoming.filter { it.filingId !in existingIds }.distinctBy { it.filingId }
        val merged = (genuinelyNew + existing).take(maxItems)
        return merged to genuinelyNew
    }

    fun generateMorningDailyBrief(
        dateIso: String = LocalDate.now().toString(),
        baseCurrency: String,
        portfolioDailyPnlBaseMinor: Long?,
        portfolioDailyReturnBps: Int?,
        holdings: List<ComputedHolding>,
        majorIndices: List<MajorIndexSnapshot>,
        config: DailyBriefConfig,
        nowUtc: String = Instant.now().toString(),
    ): MorningDailyBrief {
        val withDaily = holdings.mapNotNull { h ->
            val pnl = h.dailyPnlBaseMinor ?: return@mapNotNull null
            BriefHoldingDelta(
                symbol = h.symbol,
                name = h.name,
                pnlBaseMinor = pnl,
                returnBps = h.returnBps,
            )
        }
        val contributors = withDaily.filter { it.pnlBaseMinor > 0L }.sortedByDescending { it.pnlBaseMinor }.take(3)
        val detractors = withDaily.filter { it.pnlBaseMinor < 0L }.sortedBy { it.pnlBaseMinor }.take(3)

        val focusCodes = setOf("NDX", "SPX", "DJI", "CSI300", "HSTECH")
        val marketLines = majorIndices
            .filter { it.code.uppercase() in focusCodes }
            .map { idx ->
                BriefMarketIndexLine(
                    code = idx.code,
                    nameZh = idx.nameZh,
                    nameEn = idx.nameEn,
                    changeBps = if (idx.isLive) idx.changeBps else null,
                    drawdownFrom52wHighBps = if (idx.isLive && idx.peak52wVerified) idx.drawdownFromPeakBps else null,
                )
            }

        val ndxChange = majorIndices.firstOrNull { it.code.equals("NDX", ignoreCase = true) && it.isLive }?.changeBps
        val ndxTriggered = ndxChange != null && kotlin.math.abs(ndxChange) >= kotlin.math.abs(config.nasdaqMoveThresholdBps)

        return MorningDailyBrief(
            id = "brief-$dateIso",
            dateIso = dateIso,
            baseCurrency = baseCurrency,
            portfolioDailyPnlBaseMinor = portfolioDailyPnlBaseMinor,
            portfolioDailyReturnBps = portfolioDailyReturnBps,
            topContributors = contributors,
            topDetractors = detractors,
            marketLines = marketLines,
            nasdaqThresholdAlertTriggered = ndxTriggered,
            generatedAtUtc = nowUtc,
        )
    }

    /**
     * Strictly privacy-safe OS / lock-screen notification copy for Morning Daily Brief.
     * NEVER includes user balances, absolute P&L, holding names, or account details (Canary `8362517` zero-leak!).
     */
    fun formatPrivacySafeDailyBriefNotification(
        brief: MorningDailyBrief,
        isZh: Boolean,
    ): Pair<String, String> {
        val title = if (isZh) "星阶 · 今日持仓日报已生成" else "Gildstep · Daily Brief Ready"
        val body = if (brief.nasdaqThresholdAlertTriggered) {
            if (isZh) {
                "${brief.dateIso} 持仓日报已就绪（触发纳指波动关注阈值），点击打开应用查看详情。"
            } else {
                "${brief.dateIso} brief ready (Nasdaq-100 volatility threshold noted). Tap to view privately."
            }
        } else {
            if (isZh) {
                "${brief.dateIso} 持仓日报与市场参考已生成，金额受隐私保护，点击查看。"
            } else {
                "${brief.dateIso} portfolio brief and market digest ready. All figures remain private."
            }
        }
        return title to body
    }

    private fun localizeQuotaStatus(status: String, isZh: Boolean): String = when (status.uppercase()) {
        QdiiQuotaStatus.OPEN.name -> if (isZh) "正常申购" else "Open"
        QdiiQuotaStatus.LIMITED.name -> if (isZh) "限制大额" else "Limited"
        QdiiQuotaStatus.SUSPENDED.name -> if (isZh) "暂停申购" else "Suspended"
        else -> if (isZh) "待核实" else "Pending"
    }
}
