package io.github.suirinx.gildstep.domain.ledger

data class OpeningSnapshotAnchor(
    val accountId: String,
    val instrumentKey: String,
    val asOfDate: String,
    val quantityScaled: Long,
    val costBasisMinor: Long?,
    val currency: String,
)

data class CandidateBackfillTrade(
    val opType: String,
    val businessDate: String,
    val quantityScaled: Long,
    val grossAmountMinor: Long,
    val feeMinor: Long,
    val taxMinor: Long,
    val currency: String,
)

data class OverlapCalibrationPreview(
    val overlapDetected: Boolean,
    val exceedsSnapshotQty: Boolean = false,
    val snapshotQtyBeforeScaled: Long,
    val backfilledNetQtyDeltaScaled: Long,
    val naiveDoubleCountQtyScaled: Long? = null,
    val calibratedResidualOpeningQtyScaled: Long? = null,
    val calibratedResidualOpeningCostMinor: Long? = null,
    val excessQtyScaled: Long? = null,
    val resultingAsOfQtyIfIncludedInSnapshotScaled: Long? = null,
    val resultingAsOfCostIfIncludedInSnapshotMinor: Long? = null,
    val resultingQtyAfterTradeScaled: Long? = null,
    val resultingCostAfterTradeMinor: Long? = null,
    val recommendedAction: String,
    val mustNeverSilentlyDoubleCount: Boolean = true,
)

/**
 * Detects historical trade backfills on or before an opening [OpeningSnapshotAnchor.asOfDate]
 * and calculates exact delta calibration previews so shares are NEVER silently double-counted
 * (Spec §4.3, Review Focus #4, and `docs/financial-golden-vectors.json`).
 */
object OverlapDetector {

    const val ACTION_CALIBRATE_OPENING_SNAPSHOT = "CALIBRATE_OPENING_SNAPSHOT"
    const val ACTION_RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT = "RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT"
    const val ACTION_APPEND_POST_SNAPSHOT = "APPEND_POST_SNAPSHOT"

    fun previewBackfill(
        snapshot: OpeningSnapshotAnchor,
        trade: CandidateBackfillTrade,
    ): OverlapCalibrationPreview {
        val op = trade.opType.trim().uppercase()
        val isBuyLike = op in setOf("BUY", "DRIP", "FUND_SUBSCRIBE_CONFIRM", "OPENING_POSITION", "TRANSFER_EXTERNAL")
        val signedQtyDelta = if (op == "SELL") -trade.quantityScaled else trade.quantityScaled
        val tradeTotalCostMinor = trade.grossAmountMinor + trade.feeMinor + trade.taxMinor

        // Case 1: Strictly after snapshot as_of_date -> no overlap
        if (trade.businessDate > snapshot.asOfDate) {
            val resultingQty = (snapshot.quantityScaled + signedQtyDelta).coerceAtLeast(0L)
            val resultingCost = snapshot.costBasisMinor?.let { base ->
                if (isBuyLike) base + tradeTotalCostMinor else base
            }
            return OverlapCalibrationPreview(
                overlapDetected = false,
                exceedsSnapshotQty = false,
                snapshotQtyBeforeScaled = snapshot.quantityScaled,
                backfilledNetQtyDeltaScaled = signedQtyDelta,
                resultingQtyAfterTradeScaled = resultingQty,
                resultingCostAfterTradeMinor = resultingCost,
                recommendedAction = ACTION_APPEND_POST_SNAPSHOT,
            )
        }

        // Case 2: On or before snapshot as_of_date -> OVERLAP DETECTED
        if (isBuyLike) {
            val naiveDoubleCount = snapshot.quantityScaled + trade.quantityScaled
            if (trade.quantityScaled > snapshot.quantityScaled) {
                val excess = trade.quantityScaled - snapshot.quantityScaled
                return OverlapCalibrationPreview(
                    overlapDetected = true,
                    exceedsSnapshotQty = true,
                    snapshotQtyBeforeScaled = snapshot.quantityScaled,
                    backfilledNetQtyDeltaScaled = trade.quantityScaled,
                    naiveDoubleCountQtyScaled = naiveDoubleCount,
                    calibratedResidualOpeningQtyScaled = null,
                    calibratedResidualOpeningCostMinor = null,
                    excessQtyScaled = excess,
                    recommendedAction = ACTION_RECONCILE_MISSING_SELL_OR_UPDATE_SNAPSHOT,
                )
            }

            val residualQty = snapshot.quantityScaled - trade.quantityScaled
            val residualCost = snapshot.costBasisMinor?.let { it - tradeTotalCostMinor }
            return OverlapCalibrationPreview(
                overlapDetected = true,
                exceedsSnapshotQty = false,
                snapshotQtyBeforeScaled = snapshot.quantityScaled,
                backfilledNetQtyDeltaScaled = trade.quantityScaled,
                naiveDoubleCountQtyScaled = naiveDoubleCount,
                calibratedResidualOpeningQtyScaled = residualQty,
                calibratedResidualOpeningCostMinor = residualCost,
                resultingAsOfQtyIfIncludedInSnapshotScaled = snapshot.quantityScaled,
                resultingAsOfCostIfIncludedInSnapshotMinor = snapshot.costBasisMinor,
                recommendedAction = ACTION_CALIBRATE_OPENING_SNAPSHOT,
            )
        }

        // Historical SELL / DIVIDEND on/before as_of_date also flags overlap for review
        return OverlapCalibrationPreview(
            overlapDetected = true,
            exceedsSnapshotQty = false,
            snapshotQtyBeforeScaled = snapshot.quantityScaled,
            backfilledNetQtyDeltaScaled = signedQtyDelta,
            calibratedResidualOpeningQtyScaled = snapshot.quantityScaled - signedQtyDelta,
            calibratedResidualOpeningCostMinor = snapshot.costBasisMinor,
            resultingAsOfQtyIfIncludedInSnapshotScaled = snapshot.quantityScaled,
            resultingAsOfCostIfIncludedInSnapshotMinor = snapshot.costBasisMinor,
            recommendedAction = ACTION_CALIBRATE_OPENING_SNAPSHOT,
        )
    }
}
