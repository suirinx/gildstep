package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import java.math.BigInteger
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlinx.serialization.Serializable

/**
 * Market trading session classification for QDII / mutual fund intraday reference estimates.
 */
@Serializable
enum class EstimateSession {
    PRE_MARKET,
    INTRADAY,
    AFTER_HOURS,
    OVERNIGHT,
    CLOSE_ESTIMATE,
}

/**
 * Single disclosed constituent holding quote input used by [QdiiReferenceEstimator].
 */
@Serializable
data class WeightedHoldingQuoteInput(
    val symbol: String,
    val name: String,
    /** Portfolio weight in basis points (`10_000 bps = 100.00%`). */
    val weightBps: Int,
    /** Intraday constituent change in basis points (`+150 = +1.50%`), or `null` if unavailable. */
    val intradayChangeBps: Int? = null,
)

/**
 * Input bundle for computing a strictly isolated QDII / fund reference estimate.
 */
@Serializable
data class QdiiEstimateInput(
    val fundCode: String,
    val fundName: String,
    /** Most recent confirmed official NAV scaled by `PRICE_SCALE` (`1e6`). */
    val prevOfficialNavScaled: Long,
    /** Publicly disclosed holdings (typically quarterly Top-10). */
    val disclosedHoldings: List<WeightedHoldingQuoteInput> = emptyList(),
    /** Optional benchmark index / ETF intraday change in bps used as fallback for uncovered weight. */
    val proxyChangeBps: Int? = null,
    /** Target equity exposure ratio in bps (default `10_000` = 100%; typical QDII stock funds ~9200–9500). */
    val equityExposureBps: Int = 10_000,
    /** ISO disclosure date (e.g. `2026-09-30`). */
    val disclosureDate: String,
    /** Underlying primary exchange market (`US`, `HK`, `JP`, `KR`, `CN`). */
    val underlyingMarket: String = "US",
    /** Optional FX pair label (e.g. `USD/CNY`, `HKD/CNY`, `JPY/CNY`). */
    val fxPair: String? = null,
    /** Optional live FX intraday change in bps (`+35 = +0.35%`). */
    val fxChangeBps: Int? = null,
    /** Optional user holding quantity scaled by `QTY_SCALE` (`1e8`) for preview-only estimated P&L. */
    val holdingQuantityScaled: Long? = null,
    /** Optional user holding cost basis in minor units for preview-only holding return bps. */
    val holdingCostBasisMinor: Long? = null,
    /** Fund settlement currency (default `CNY`). */
    val currency: String = "CNY",
    /** Optional year-start official NAV (`PRICE_SCALE`) to compute preview YTD return bps. */
    val ytdBaseNavScaled: Long? = null,
    /** Optional precomputed YTD return bps override when `ytdBaseNavScaled` is not provided. */
    val ytdReturnBpsOverride: Int? = null,
    /** Explicit session override; if `null`, detected deterministically from [underlyingMarket] and [nowUtc]. */
    val sessionOverride: EstimateSession? = null,
)

/**
 * Strictly non-official intraday reference estimate for QDII / mutual funds.
 *
 * Financial Redline #7 isolation:
 * - [isOfficialNav] is ALWAYS `false` (enforced by `init`).
 * - [quoteKind] is ALWAYS `"reference_estimate"` (enforced by `init`).
 * - MUST NEVER be written into confirmed ledger events, TWR/XIRR, or share confirmations.
 */
@Serializable
data class QdiiReferenceEstimate(
    val fundCode: String,
    val fundName: String,
    val quoteKind: String = QdiiReferenceEstimator.QUOTE_KIND_REFERENCE_ESTIMATE,
    val session: EstimateSession,
    val sessionLabelZh: String,
    val sessionLabelEn: String,
    val estimatedNavScaled: Long,
    val prevOfficialNavScaled: Long,
    val estimatedChangeBps: Int,
    val estimatedHoldingPnlMinor: Long? = null,
    val holdingReturnBps: Int? = null,
    val ytdReturnBps: Int? = null,
    val coverageBps: Int,
    val disclosureDate: String,
    val fxPair: String? = null,
    val fxChangeBps: Int? = null,
    val asOfBeijingTime: String,
    val disclaimerZh: String = QdiiReferenceEstimator.DEFAULT_DISCLAIMER_ZH,
    val disclaimerEn: String = QdiiReferenceEstimator.DEFAULT_DISCLAIMER_EN,
    val isOfficialNav: Boolean = false,
    val dataQuality: DataQuality = DataQuality.REALTIME_ESTIMATE,
    val unavailableReasonZh: String? = null,
    val unavailableReasonEn: String? = null,
    val credibility: DataCredibility? = null,
) {
    init {
        require(!isOfficialNav) {
            "QdiiReferenceEstimate must strictly isolate from official NAV (isOfficialNav must remain false)"
        }
        require(quoteKind == QdiiReferenceEstimator.QUOTE_KIND_REFERENCE_ESTIMATE) {
            "QdiiReferenceEstimate quoteKind must be '${QdiiReferenceEstimator.QUOTE_KIND_REFERENCE_ESTIMATE}'"
        }
    }
}

/**
 * Historical comparison record between an intraday reference estimate and the subsequently published
 * official fund NAV daily change.
 */
@Serializable
data class EstimateDeviationRecord(
    val date: String,
    val fundCode: String,
    val estimatedChangeBps: Int,
    val officialChangeBps: Int,
    val errorBps: Int = estimatedChangeBps - officialChangeBps,
) {
    companion object {
        fun of(
            date: String,
            fundCode: String,
            estimatedChangeBps: Int,
            officialChangeBps: Int,
        ): EstimateDeviationRecord = EstimateDeviationRecord(
            date = date,
            fundCode = fundCode,
            estimatedChangeBps = estimatedChangeBps,
            officialChangeBps = officialChangeBps,
            errorBps = estimatedChangeBps - officialChangeBps,
        )
    }
}

/**
 * Aggregated accuracy diagnostics for reference estimates vs official published NAV.
 */
@Serializable
data class EstimateDeviationStats(
    val sampleCount: Int,
    val meanAbsoluteErrorBps: Int,
    /** Signed mean error in bps (`> 0` means estimate tends higher than official; `< 0` means lower). */
    val biasBps: Int,
    /** Percentage (`0..100`) of samples where `|errorBps| <= 50` (within ±0.50%). */
    val within50BpsHitRatePercent: Int,
    /** Same hit rate in basis points (`0..10_000`) for fine-grained display. */
    val within50BpsHitRateBps: Int,
    val maxAbsoluteErrorBps: Int,
    val recentRecords: List<EstimateDeviationRecord>,
)

/**
 * Pure deterministic QDII & mutual fund reference NAV estimator (C01 + C07).
 *
 * Uses exact `BigInteger` + Half-Even fixed-scale arithmetic (`MoneyMath`) across:
 * 1. Disclosed Top-10 weighted intraday moves,
 * 2. Optional benchmark index / ETF proxy fill for uncovered weight (or 100% proxy fallback),
 * 3. Compounded live FX movement `(1 + r_equity) * (1 + r_fx) - 1`.
 */
object QdiiReferenceEstimator {

    const val QUOTE_KIND_REFERENCE_ESTIMATE = "reference_estimate"
    const val DEFAULT_DISCLAIMER_ZH =
        "仅供参考估算（非官方净值），依据公开披露重仓、参考指数与实时汇率推算，不计入正式账本、收益率或份额确认。"
    const val DEFAULT_DISCLAIMER_EN =
        "Reference estimate only (not official NAV). Derived from disclosed holdings, proxy index, and FX moves; strictly excluded from official ledger, TWR/XIRR, and share confirmation."

    private val BEIJING_ZONE: ZoneId = ZoneId.of("Asia/Shanghai")
    private val BEIJING_FMT: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")

    fun estimate(
        input: QdiiEstimateInput,
        nowUtc: Instant = Instant.now(),
    ): QdiiReferenceEstimate {
        require(input.prevOfficialNavScaled > 0L) {
            "prevOfficialNavScaled must be positive"
        }

        val clampedExposureBps = input.equityExposureBps.coerceIn(0, MoneyMath.BPS_SCALE.toInt())
        val quotedHoldings = input.disclosedHoldings.filter {
            it.weightBps > 0 && it.intradayChangeBps != null
        }

        val rawQuotedWeightBps = quotedHoldings.sumOf { it.weightBps.toLong() }
        val coverageBps = rawQuotedWeightBps.coerceIn(0L, MoneyMath.BPS_SCALE).toInt()
        val hasEquityInputs = rawQuotedWeightBps > 0L || input.proxyChangeBps != null

        val session = input.sessionOverride ?: detectSession(input.underlyingMarket, nowUtc)
        val (labelZh, labelEn) = sessionLabels(session)
        val asOfBeijingTime = nowUtc.atZone(BEIJING_ZONE).format(BEIJING_FMT)

        if (!hasEquityInputs) {
            val reasonZh = "缺少公开披露重仓实时行情与匹配基准指数，暂无法提供有效估值。"
            val reasonEn = "Missing live disclosed-holding quotes and matched benchmark proxy; estimate unavailable."
            return QdiiReferenceEstimate(
                fundCode = input.fundCode.trim(),
                fundName = input.fundName.trim(),
                quoteKind = QUOTE_KIND_REFERENCE_ESTIMATE,
                session = session,
                sessionLabelZh = labelZh,
                sessionLabelEn = labelEn,
                estimatedNavScaled = input.prevOfficialNavScaled,
                prevOfficialNavScaled = input.prevOfficialNavScaled,
                estimatedChangeBps = 0,
                estimatedHoldingPnlMinor = null,
                holdingReturnBps = null,
                ytdReturnBps = input.ytdReturnBpsOverride,
                coverageBps = 0,
                disclosureDate = input.disclosureDate,
                fxPair = input.fxPair,
                fxChangeBps = input.fxChangeBps,
                asOfBeijingTime = asOfBeijingTime,
                disclaimerZh = DEFAULT_DISCLAIMER_ZH,
                disclaimerEn = DEFAULT_DISCLAIMER_EN,
                isOfficialNav = false,
                dataQuality = DataQuality.UNAVAILABLE,
                unavailableReasonZh = reasonZh,
                unavailableReasonEn = reasonEn,
                credibility = DataCredibility(
                    source = "qdii_reference_estimator",
                    observedAt = nowUtc.toString(),
                    fetchedAt = nowUtc.toString(),
                    effectiveDate = input.disclosureDate,
                    dataQuality = DataQuality.UNAVAILABLE,
                    coverageBps = 0,
                    currency = input.currency,
                    methodology = "disclosed_holdings_and_proxy",
                    unavailableReasonZh = reasonZh,
                    unavailableReasonEn = reasonEn,
                ),
            )
        }

        val equityChangeBps: Int = computeEquityChangeBps(
            quotedHoldings = quotedHoldings,
            rawQuotedWeightBps = rawQuotedWeightBps,
            proxyChangeBps = input.proxyChangeBps,
            equityExposureBps = clampedExposureBps,
        )

        val fxMissingForPair = !input.fxPair.isNullOrBlank() && input.fxChangeBps == null
        val fxBps = input.fxChangeBps ?: 0
        // Compounded return in bps: r_eq + r_fx + (r_eq * r_fx) / 10_000
        val crossTermBps = if (equityChangeBps != 0 && fxBps != 0) {
            MoneyMath.mulDivHalfEven(
                equityChangeBps.toLong(),
                fxBps.toLong(),
                MoneyMath.BPS_SCALE,
            ).toInt()
        } else {
            0
        }
        val combinedChangeBps = (equityChangeBps + fxBps + crossTermBps)
            .coerceAtLeast(-(MoneyMath.BPS_SCALE.toInt() - 1))

        val estimatedNavScaled = MoneyMath.mulDivHalfEven(
            input.prevOfficialNavScaled,
            MoneyMath.BPS_SCALE + combinedChangeBps.toLong(),
            MoneyMath.BPS_SCALE,
        ).coerceAtLeast(1L)

        val estimatedHoldingPnlMinor: Long?
        val holdingReturnBps: Int?
        val qtyScaled = input.holdingQuantityScaled
        if (qtyScaled != null && qtyScaled > 0L) {
            val prevValueMinor = MoneyMath.calcGrossMinor(qtyScaled, input.prevOfficialNavScaled, input.currency)
            val estValueMinor = MoneyMath.calcGrossMinor(qtyScaled, estimatedNavScaled, input.currency)
            estimatedHoldingPnlMinor = estValueMinor - prevValueMinor
            val costBasis = input.holdingCostBasisMinor
            holdingReturnBps = if (costBasis != null && costBasis > 0L) {
                MoneyMath.calcReturnBps(estValueMinor - costBasis, costBasis)
            } else {
                null
            }
        } else {
            estimatedHoldingPnlMinor = null
            holdingReturnBps = null
        }

        val ytdReturnBps: Int? = when {
            input.ytdBaseNavScaled != null && input.ytdBaseNavScaled > 0L -> {
                MoneyMath.mulDivHalfEven(
                    estimatedNavScaled - input.ytdBaseNavScaled,
                    MoneyMath.BPS_SCALE,
                    input.ytdBaseNavScaled,
                ).toInt()
            }

            else -> input.ytdReturnBpsOverride
        }

        val quality = if (fxMissingForPair || coverageBps == 0) {
            DataQuality.PARTIAL
        } else {
            DataQuality.REALTIME_ESTIMATE
        }

        return QdiiReferenceEstimate(
            fundCode = input.fundCode.trim(),
            fundName = input.fundName.trim(),
            quoteKind = QUOTE_KIND_REFERENCE_ESTIMATE,
            session = session,
            sessionLabelZh = labelZh,
            sessionLabelEn = labelEn,
            estimatedNavScaled = estimatedNavScaled,
            prevOfficialNavScaled = input.prevOfficialNavScaled,
            estimatedChangeBps = combinedChangeBps,
            estimatedHoldingPnlMinor = estimatedHoldingPnlMinor,
            holdingReturnBps = holdingReturnBps,
            ytdReturnBps = ytdReturnBps,
            coverageBps = coverageBps,
            disclosureDate = input.disclosureDate,
            fxPair = input.fxPair,
            fxChangeBps = input.fxChangeBps,
            asOfBeijingTime = asOfBeijingTime,
            disclaimerZh = DEFAULT_DISCLAIMER_ZH,
            disclaimerEn = DEFAULT_DISCLAIMER_EN,
            isOfficialNav = false,
            dataQuality = quality,
            unavailableReasonZh = if (fxMissingForPair) "未获取到实时汇率涨跌，估值暂不含汇率波动" else null,
            unavailableReasonEn = if (fxMissingForPair) "Live FX intraday change unavailable; estimate excludes FX move" else null,
            credibility = DataCredibility(
                source = "qdii_reference_estimator",
                observedAt = nowUtc.toString(),
                fetchedAt = nowUtc.toString(),
                effectiveDate = input.disclosureDate,
                dataQuality = quality,
                coverageBps = coverageBps,
                currency = input.currency,
                methodology = if (coverageBps > 0) "top_holdings_weighted_plus_proxy" else "proxy_index_only",
            ),
        )
    }

    private fun computeEquityChangeBps(
        quotedHoldings: List<WeightedHoldingQuoteInput>,
        rawQuotedWeightBps: Long,
        proxyChangeBps: Int?,
        equityExposureBps: Int,
    ): Int {
        if (equityExposureBps <= 0) return 0

        if (rawQuotedWeightBps > 0L) {
            var weightedSum = BigInteger.ZERO
            for (h in quotedHoldings) {
                weightedSum = weightedSum.add(
                    BigInteger.valueOf(h.weightBps.toLong())
                        .multiply(BigInteger.valueOf(h.intradayChangeBps!!.toLong())),
                )
            }

            // Case 1: Disclosed holdings already cover >= target equity exposure
            if (rawQuotedWeightBps >= equityExposureBps.toLong()) {
                val holdingsAvgBps = MoneyMath.mulDivHalfEven(
                    weightedSum,
                    BigInteger.ONE,
                    BigInteger.valueOf(rawQuotedWeightBps),
                ).toLong()
                return MoneyMath.mulDivHalfEven(
                    holdingsAvgBps,
                    equityExposureBps.toLong(),
                    MoneyMath.BPS_SCALE,
                ).toInt()
            }

            // Case 2: Disclosed holdings cover part of equity exposure; fill uncovered equity slice with proxy if available
            if (proxyChangeBps != null) {
                val uncoveredEquityBps = (equityExposureBps.toLong() - rawQuotedWeightBps).coerceAtLeast(0L)
                val totalWeighted = weightedSum.add(
                    BigInteger.valueOf(uncoveredEquityBps)
                        .multiply(BigInteger.valueOf(proxyChangeBps.toLong())),
                )
                return MoneyMath.mulDivHalfEven(
                    totalWeighted,
                    BigInteger.ONE,
                    BigInteger.valueOf(MoneyMath.BPS_SCALE),
                ).toInt()
            }

            // Case 3: No proxy available -> extrapolate disclosed holdings weighted average across equity exposure
            val holdingsAvgBps = MoneyMath.mulDivHalfEven(
                weightedSum,
                BigInteger.ONE,
                BigInteger.valueOf(rawQuotedWeightBps),
            ).toLong()
            return MoneyMath.mulDivHalfEven(
                holdingsAvgBps,
                equityExposureBps.toLong(),
                MoneyMath.BPS_SCALE,
            ).toInt()
        }

        // Case 4: Zero quoted disclosed holdings -> pure index/ETF proxy fallback
        if (proxyChangeBps != null) {
            return MoneyMath.mulDivHalfEven(
                proxyChangeBps.toLong(),
                equityExposureBps.toLong(),
                MoneyMath.BPS_SCALE,
            ).toInt()
        }

        return 0
    }

    /**
     * Deterministically maps the underlying exchange clock to an [EstimateSession].
     */
    fun detectSession(market: String, nowUtc: Instant = Instant.now()): EstimateSession {
        val norm = market.trim().uppercase()
        return when (norm) {
            "US" -> {
                val zdt = nowUtc.atZone(ZoneId.of("America/New_York"))
                val dow = zdt.dayOfWeek
                val t = zdt.toLocalTime()
                when {
                    dow == DayOfWeek.SATURDAY -> EstimateSession.CLOSE_ESTIMATE
                    dow == DayOfWeek.SUNDAY && t < LocalTime.of(20, 0) -> EstimateSession.CLOSE_ESTIMATE
                    dow == DayOfWeek.SUNDAY -> EstimateSession.OVERNIGHT
                    t >= LocalTime.of(9, 30) && t < LocalTime.of(16, 0) -> EstimateSession.INTRADAY
                    t >= LocalTime.of(4, 0) && t < LocalTime.of(9, 30) -> EstimateSession.PRE_MARKET
                    t >= LocalTime.of(16, 0) && t < LocalTime.of(20, 0) -> EstimateSession.AFTER_HOURS
                    else -> EstimateSession.OVERNIGHT
                }
            }

            "HK" -> {
                val zdt = nowUtc.atZone(ZoneId.of("Asia/Hong_Kong"))
                if (zdt.dayOfWeek == DayOfWeek.SATURDAY || zdt.dayOfWeek == DayOfWeek.SUNDAY) {
                    EstimateSession.CLOSE_ESTIMATE
                } else {
                    val t = zdt.toLocalTime()
                    when {
                        t < LocalTime.of(9, 30) -> EstimateSession.PRE_MARKET
                        (t >= LocalTime.of(9, 30) && t < LocalTime.of(12, 0)) ||
                            (t >= LocalTime.of(13, 0) && t < LocalTime.of(16, 0)) -> EstimateSession.INTRADAY
                        t >= LocalTime.of(12, 0) && t < LocalTime.of(13, 0) -> EstimateSession.INTRADAY
                        else -> EstimateSession.CLOSE_ESTIMATE
                    }
                }
            }

            "JP" -> {
                val zdt = nowUtc.atZone(ZoneId.of("Asia/Tokyo"))
                if (zdt.dayOfWeek == DayOfWeek.SATURDAY || zdt.dayOfWeek == DayOfWeek.SUNDAY) {
                    EstimateSession.CLOSE_ESTIMATE
                } else {
                    val t = zdt.toLocalTime()
                    when {
                        t < LocalTime.of(9, 0) -> EstimateSession.PRE_MARKET
                        t < LocalTime.of(15, 30) -> EstimateSession.INTRADAY
                        else -> EstimateSession.CLOSE_ESTIMATE
                    }
                }
            }

            "KR" -> {
                val zdt = nowUtc.atZone(ZoneId.of("Asia/Seoul"))
                if (zdt.dayOfWeek == DayOfWeek.SATURDAY || zdt.dayOfWeek == DayOfWeek.SUNDAY) {
                    EstimateSession.CLOSE_ESTIMATE
                } else {
                    val t = zdt.toLocalTime()
                    when {
                        t < LocalTime.of(9, 0) -> EstimateSession.PRE_MARKET
                        t < LocalTime.of(15, 30) -> EstimateSession.INTRADAY
                        else -> EstimateSession.CLOSE_ESTIMATE
                    }
                }
            }

            else -> {
                val zdt = nowUtc.atZone(BEIJING_ZONE)
                if (zdt.dayOfWeek == DayOfWeek.SATURDAY || zdt.dayOfWeek == DayOfWeek.SUNDAY) {
                    EstimateSession.CLOSE_ESTIMATE
                } else {
                    val t = zdt.toLocalTime()
                    when {
                        t < LocalTime.of(9, 30) -> EstimateSession.PRE_MARKET
                        t < LocalTime.of(15, 0) -> EstimateSession.INTRADAY
                        else -> EstimateSession.CLOSE_ESTIMATE
                    }
                }
            }
        }
    }

    fun sessionLabels(session: EstimateSession): Pair<String, String> = when (session) {
        EstimateSession.PRE_MARKET -> "盘前估算" to "Pre-Market Est."
        EstimateSession.INTRADAY -> "盘中参考估算" to "Intraday Est."
        EstimateSession.AFTER_HOURS -> "盘后估算" to "After-Hours Est."
        EstimateSession.OVERNIGHT -> "夜盘参考估算" to "Overnight Est."
        EstimateSession.CLOSE_ESTIMATE -> "收盘参考估算" to "Close Reference Est."
    }
}

/**
 * Tracks historical accuracy of intraday reference estimates against subsequently confirmed official NAVs.
 */
object EstimateVsOfficialTracker {

    const val HIT_THRESHOLD_BPS = 50

    fun computeStats(
        records: List<EstimateDeviationRecord>,
        recentLimit: Int = 10,
    ): EstimateDeviationStats {
        if (records.isEmpty()) {
            return EstimateDeviationStats(
                sampleCount = 0,
                meanAbsoluteErrorBps = 0,
                biasBps = 0,
                within50BpsHitRatePercent = 0,
                within50BpsHitRateBps = 0,
                maxAbsoluteErrorBps = 0,
                recentRecords = emptyList(),
            )
        }

        val n = records.size.toLong()
        var sumAbsError = 0L
        var sumSignedError = 0L
        var hitsWithin50 = 0L
        var maxAbsError = 0

        for (r in records) {
            val err = r.errorBps
            val absErr = abs(err)
            sumAbsError += absErr.toLong()
            sumSignedError += err.toLong()
            if (absErr <= HIT_THRESHOLD_BPS) {
                hitsWithin50 += 1L
            }
            if (absErr > maxAbsError) {
                maxAbsError = absErr
            }
        }

        val maeBps = MoneyMath.mulDivHalfEven(sumAbsError, 1L, n).toInt()
        val biasBps = MoneyMath.mulDivHalfEven(sumSignedError, 1L, n).toInt()
        val hitRatePct = MoneyMath.mulDivHalfEven(hitsWithin50, 100L, n).toInt()
        val hitRateBps = MoneyMath.mulDivHalfEven(hitsWithin50, MoneyMath.BPS_SCALE, n).toInt()
        val recent = records
            .sortedByDescending { it.date }
            .take(recentLimit.coerceAtLeast(1))

        return EstimateDeviationStats(
            sampleCount = records.size,
            meanAbsoluteErrorBps = maeBps,
            biasBps = biasBps,
            within50BpsHitRatePercent = hitRatePct,
            within50BpsHitRateBps = hitRateBps,
            maxAbsoluteErrorBps = maxAbsError,
            recentRecords = recent,
        )
    }
}
