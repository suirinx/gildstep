package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.QdiiQuotaItem
import io.github.suirinx.gildstep.market.QdiiQuotaStatus
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.DcaPlanRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import java.math.BigInteger
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth

/**
 * Deterministic Multi-Fund Auto-SIP scheduling & official-NAV settlement engine (Round 5 Batch 3).
 *
 * Guarantees:
 * - Supports `daily_trading_day`, `weekly`, `biweekly`, `monthly` schedules with exchange holiday deferral.
 * - Flags QDII daily subscription quota warnings when planned amount exceeds a verified daily cap or when fund is paused.
 * - Uses exact `BigInteger` + Half-Even fixed-scale arithmetic (`QTY_SCALE = 1e8`, `PRICE_SCALE = 1e6`) for `amount / officialNav`.
 * - Strictly idempotent on `plan.lastSettledNavDate`: once settled for `navDate`, subsequent runs NEVER double-post.
 */
object AutoSipSettlementEngine {

    const val FREQ_DAILY_TRADING_DAY = "daily_trading_day"
    const val FREQ_WEEKLY = "weekly"
    const val FREQ_BIWEEKLY = "biweekly"
    const val FREQ_MONTHLY = "monthly"

    val SUPPORTED_FREQUENCIES: List<String> = listOf(
        FREQ_DAILY_TRADING_DAY,
        FREQ_WEEKLY,
        FREQ_BIWEEKLY,
        FREQ_MONTHLY,
    )

    data class AutoSipQuotaWarning(
        val exceedsDailyLimit: Boolean,
        val isPaused: Boolean,
        val dailyLimitMinor: Long?,
        val messageZh: String?,
        val messageEn: String?,
    )

    data class AutoSipSettlementCandidate(
        val plan: DcaPlanRecord,
        val asset: AssetRecord,
        val navDate: String,
        val officialNavScaled: Long,
        val computedSharesScaled: Long,
        val nextRunDateAfterSettle: String,
        val alreadySettled: Boolean,
        val quotaWarning: AutoSipQuotaWarning,
    )

    data class AutoSipSummaryKpis(
        val activePlanCount: Int,
        val pausedPlanCount: Int,
        val dailyPlannedMinor: Long,
        val todayActualPostedMinor: Long,
        val monthActualCount: Int,
        val monthPlannedCount: Int,
        val quotaWarningCount: Int,
        val duePendingCount: Int,
    )

    fun isTradingDay(
        date: LocalDate,
        market: String = "CN",
        holidaysByMarket: Map<String, Set<String>> = MarketHubAnalytics.DEFAULT_EXCHANGE_HOLIDAYS,
    ): Boolean {
        if (date.dayOfWeek == DayOfWeek.SATURDAY || date.dayOfWeek == DayOfWeek.SUNDAY) return false
        val normMarket = when {
            market.uppercase().startsWith("US") -> "US"
            market.uppercase().startsWith("HK") -> "HK"
            market.uppercase().startsWith("JP") -> "JP"
            else -> "CN"
        }
        val holidays = holidaysByMarket[normMarket].orEmpty()
        return date.toString() !in holidays
    }

    fun adjustToTradingDay(
        date: LocalDate,
        market: String = "CN",
        holidaysByMarket: Map<String, Set<String>> = MarketHubAnalytics.DEFAULT_EXCHANGE_HOLIDAYS,
    ): LocalDate {
        var cursor = date
        var guard = 0
        while (!isTradingDay(cursor, market, holidaysByMarket) && guard < 31) {
            cursor = cursor.plusDays(1)
            guard += 1
        }
        return cursor
    }

    /**
     * Computes the next trading-day execution date strictly AFTER [fromDateIso].
     */
    fun computeNextRunDate(
        frequency: String,
        dayOfPeriod: Int,
        fromDateIso: String,
        market: String = "CN",
        holidaysByMarket: Map<String, Set<String>> = MarketHubAnalytics.DEFAULT_EXCHANGE_HOLIDAYS,
    ): String {
        val base = runCatching { LocalDate.parse(fromDateIso) }.getOrElse { LocalDate.now() }
        val rawNext = when (frequency.lowercase()) {
            FREQ_DAILY_TRADING_DAY -> base.plusDays(1)
            FREQ_WEEKLY -> {
                val targetDow = DayOfWeek.of(dayOfPeriod.coerceIn(1, 5))
                var candidate = base.plusDays(1)
                while (candidate.dayOfWeek != targetDow) {
                    candidate = candidate.plusDays(1)
                }
                candidate
            }
            FREQ_BIWEEKLY -> {
                val targetDow = DayOfWeek.of(dayOfPeriod.coerceIn(1, 5))
                var candidate = base.plusWeeks(2)
                val diff = targetDow.value - candidate.dayOfWeek.value
                candidate = candidate.plusDays(diff.toLong())
                if (!candidate.isAfter(base)) candidate = candidate.plusWeeks(2)
                candidate
            }
            else -> {
                // Monthly (default): clamp dayOfPeriod to target month's length
                val nextYm = YearMonth.from(base).plusMonths(1)
                val dom = dayOfPeriod.coerceIn(1, nextYm.lengthOfMonth())
                nextYm.atDay(dom)
            }
        }
        return adjustToTradingDay(rawNext, market, holidaysByMarket).toString()
    }

    /**
     * Computes exact fixed-scale shares `amount / officialNav` using `BigInteger` Half-Even rounding.
     *
     * Formula:
     * `sharesScaled = roundHalfEven( (amountMinor * PRICE_SCALE * QTY_SCALE) / (10^minorDigits * officialNavScaled) )`
     */
    fun computeSharesForOfficialNav(
        amountMinor: Long,
        currency: String,
        officialNavScaled: Long,
    ): Long {
        if (amountMinor <= 0L || officialNavScaled <= 0L) return 0L
        val minorFactor = BigInteger.valueOf(MoneyMath.currencyMinorFactor(currency))

        val numerator = BigInteger.valueOf(amountMinor)
            .multiply(BigInteger.valueOf(MoneyMath.PRICE_SCALE))
            .multiply(BigInteger.valueOf(MoneyMath.QTY_SCALE))
        val denominator = minorFactor.multiply(BigInteger.valueOf(officialNavScaled))
        val res = divideHalfEven(numerator, denominator)
        require(res >= BigInteger.valueOf(Long.MIN_VALUE) && res <= BigInteger.valueOf(Long.MAX_VALUE)) {
            "Computed shares overflow 64-bit fixed scale"
        }
        return res.toLong()
    }

    fun evaluateQuotaWarning(
        plan: DcaPlanRecord,
        quotaItem: QdiiQuotaItem?,
    ): AutoSipQuotaWarning {
        if (quotaItem == null) {
            return AutoSipQuotaWarning(
                exceedsDailyLimit = false,
                isPaused = false,
                dailyLimitMinor = null,
                messageZh = null,
                messageEn = null,
            )
        }
        if (quotaItem.status == QdiiQuotaStatus.SUSPENDED) {
            return AutoSipQuotaWarning(
                exceedsDailyLimit = true,
                isPaused = true,
                dailyLimitMinor = 0L,
                messageZh = "该基金当前暂停申购，本次定投可能无法成交",
                messageEn = "Fund subscriptions are currently suspended; scheduled SIP may not execute",
            )
        }
        val limitMinor = quotaItem.dailyLimitMinor
        if (limitMinor != null && limitMinor > 0L) {
            val formattedCap = MoneyMath.formatCanonicalMinor(limitMinor, quotaItem.currency)
            if (plan.currency.equals(quotaItem.currency, ignoreCase = true) && plan.amountMinor > limitMinor) {
                return AutoSipQuotaWarning(
                    exceedsDailyLimit = true,
                    isPaused = false,
                    dailyLimitMinor = limitMinor,
                    messageZh = "计划金额超出单日限额 $formattedCap ${quotaItem.currency}，请拆单或调低金额",
                    messageEn = "Planned amount exceeds daily cap $formattedCap ${quotaItem.currency}; split or reduce amount",
                )
            }
            return AutoSipQuotaWarning(
                exceedsDailyLimit = false,
                isPaused = false,
                dailyLimitMinor = limitMinor,
                messageZh = null,
                messageEn = null,
            )
        }
        return AutoSipQuotaWarning(
            exceedsDailyLimit = false,
            isPaused = false,
            dailyLimitMinor = null,
            messageZh = null,
            messageEn = null,
        )
    }

    /**
     * Evaluates all active `autoPostOnNav` plans against confirmed official NAV snapshots.
     * Returns settlement candidates (including idempotency flag `alreadySettled`).
     */
    fun evaluateDueSettlements(
        plans: List<DcaPlanRecord>,
        assetsById: Map<String, AssetRecord>,
        officialQuotesByInstrumentId: Map<String, QuoteSnapshotRecord>,
        quotaByFundCode: Map<String, QdiiQuotaItem> = emptyMap(),
        todayIso: String = LocalDate.now().toString(),
        holidaysByMarket: Map<String, Set<String>> = MarketHubAnalytics.DEFAULT_EXCHANGE_HOLIDAYS,
    ): List<AutoSipSettlementCandidate> {
        val out = mutableListOf<AutoSipSettlementCandidate>()
        for (plan in plans) {
            if (!plan.active || !plan.autoPostOnNav) continue
            val asset = assetsById[plan.assetId] ?: continue
            val quote = officialQuotesByInstrumentId[asset.instrumentId] ?: continue
            // Round 6 H-06 (R6-21): Strictly allow ONLY confirmed official NAV / EOD close quotes!
            // Reject spot, intraday, reference estimates, estimated, stale, unavailable, and currency mismatches.
            if (quote.priceScaled <= 0L) continue
            val normalizedPriceType = quote.priceType.trim().lowercase()
            if (normalizedPriceType !in setOf("nav", "official_nav", "close", "eod")) {
                continue
            }
            val normalizedQuality = quote.quality.trim().lowercase()
            if (normalizedQuality in setOf("estimated", "reference_estimate", "stale", "unavailable")) {
                continue
            }
            if (!quote.currency.equals(plan.currency, ignoreCase = true)) {
                continue
            }
            val navDate = quote.marketTradeDate.take(10)
            if (navDate.length != 10) continue
            // Plan must be due on or before the confirmed official NAV date, and not in the future
            if (plan.nextRunDate > navDate || navDate > todayIso) continue

            val alreadySettled = plan.lastSettledNavDate != null && plan.lastSettledNavDate >= navDate
            val shares = computeSharesForOfficialNav(
                amountMinor = plan.amountMinor,
                currency = plan.currency,
                officialNavScaled = quote.priceScaled,
            )
            if (shares <= 0L) continue

            val normCode = asset.symbol.trim().uppercase().removeSuffix(".OF")
            val quotaWarning = evaluateQuotaWarning(plan, quotaByFundCode[normCode])
            val nextRun = computeNextRunDate(
                frequency = plan.frequency,
                dayOfPeriod = plan.dayOfPeriod,
                fromDateIso = navDate,
                market = asset.market,
                holidaysByMarket = holidaysByMarket,
            )
            out += AutoSipSettlementCandidate(
                plan = plan,
                asset = asset,
                navDate = navDate,
                officialNavScaled = quote.priceScaled,
                computedSharesScaled = shares,
                nextRunDateAfterSettle = nextRun,
                alreadySettled = alreadySettled,
                quotaWarning = quotaWarning,
            )
        }
        return out
    }

    /**
     * Computes top summary KPIs for the Multi-Fund Auto-SIP Management dashboard.
     */
    fun computeSummaryKpis(
        plans: List<DcaPlanRecord>,
        assetsById: Map<String, AssetRecord>,
        quotaByFundCode: Map<String, QdiiQuotaItem>,
        activeEvents: List<LedgerEventRecord>,
        eventGrossMinorById: Map<String, Long>,
        todayIso: String = LocalDate.now().toString(),
    ): AutoSipSummaryKpis {
        val activePlans = plans.filter { it.active }
        val pausedCount = plans.size - activePlans.size
        val todayYm = todayIso.take(7)

        // Daily planned equivalent: daily_trading_day counts directly; due today plans also count
        var dailyPlanned = 0L
        var quotaWarnings = 0
        var duePending = 0
        var monthPlannedRuns = 0

        for (p in activePlans) {
            if (p.frequency.equals(FREQ_DAILY_TRADING_DAY, ignoreCase = true) || p.nextRunDate == todayIso) {
                dailyPlanned += p.amountMinor
            }
            if (p.nextRunDate <= todayIso && (p.lastSettledNavDate == null || p.lastSettledNavDate < p.nextRunDate)) {
                duePending += 1
            }
            val asset = assetsById[p.assetId]
            val normCode = asset?.symbol?.trim()?.uppercase()?.removeSuffix(".OF").orEmpty()
            if (evaluateQuotaWarning(p, quotaByFundCode[normCode]).exceedsDailyLimit) {
                quotaWarnings += 1
            }
            monthPlannedRuns += when (p.frequency.lowercase()) {
                FREQ_DAILY_TRADING_DAY -> 21
                FREQ_WEEKLY -> 4
                FREQ_BIWEEKLY -> 2
                else -> 1
            }
        }

        val sipBuyEvents = activeEvents.filter { ev ->
            ev.materializedStatus == "active" &&
                ev.eventType == "BUY" &&
                ev.brokerOrderId?.startsWith("autosip:") == true
        }
        val todayPosted = sipBuyEvents
            .filter { it.businessDate == todayIso }
            .sumOf { eventGrossMinorById[it.id] ?: 0L }
        val monthActualCount = sipBuyEvents.count { it.businessDate.startsWith(todayYm) }

        return AutoSipSummaryKpis(
            activePlanCount = activePlans.size,
            pausedPlanCount = pausedCount,
            dailyPlannedMinor = dailyPlanned,
            todayActualPostedMinor = todayPosted,
            monthActualCount = monthActualCount,
            monthPlannedCount = monthPlannedRuns,
            quotaWarningCount = quotaWarnings,
            duePendingCount = duePending,
        )
    }

    private fun divideHalfEven(numerator: BigInteger, denominator: BigInteger): BigInteger {
        val qr = numerator.divideAndRemainder(denominator)
        val q = qr[0]
        val r = qr[1].abs()
        if (r == BigInteger.ZERO) return q
        val cmp = r.shiftLeft(1).compareTo(denominator.abs())
        return when {
            cmp < 0 -> q
            cmp > 0 -> if (numerator.signum() >= 0) q.add(BigInteger.ONE) else q.subtract(BigInteger.ONE)
            else -> {
                if (q.testBit(0)) {
                    if (numerator.signum() >= 0) q.add(BigInteger.ONE) else q.subtract(BigInteger.ONE)
                } else {
                    q
                }
            }
        }
    }
}
