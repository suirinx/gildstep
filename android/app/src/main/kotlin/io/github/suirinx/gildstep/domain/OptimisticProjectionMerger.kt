package io.github.suirinx.gildstep.domain

import io.github.suirinx.gildstep.model.LocalPendingDraft
import io.github.suirinx.gildstep.model.MergedActivityItem
import io.github.suirinx.gildstep.model.MergedPortfolioState
import io.github.suirinx.gildstep.model.MobileProjectionAccountItem
import io.github.suirinx.gildstep.model.MobileProjectionActivityItem
import io.github.suirinx.gildstep.model.MobileProjectionHoldingItem
import io.github.suirinx.gildstep.model.MobileProjectionPayloadV1
import io.github.suirinx.gildstep.model.MobileSyncConstants
import kotlin.math.max
import kotlin.math.roundToLong

/**
 * Pure deterministic optimistic merger combining the latest decrypted Desktop projection
 * with locally queued unacknowledged mobile drafts (`transaction_draft`, `cash_flow_draft`,
 * `journal_note_draft`, `reconciliation_flag`, `edit_activity_draft`, `reverse_activity_draft`).
 *
 * All optimistic overlays are tagged with [MergedActivityItem.isPendingSync] = true and carry
 * [MergedPortfolioState.PENDING_DESKTOP_REVIEW_NOTICE] so users always see that Desktop PC
 * human review is required before main SQLite ledger commit.
 */
object OptimisticProjectionMerger {

    fun merge(
        baseProjection: MobileProjectionPayloadV1,
        pendingDrafts: List<LocalPendingDraft>,
    ): MergedPortfolioState {
        val ackSet = baseProjection.acknowledgedDraftIds.toSet()
        val newlyAcknowledged = mutableListOf<String>()
        val activePending = mutableListOf<LocalPendingDraft>()

        for (draft in pendingDrafts.sortedBy { it.seq }) {
            if (draft.draftId in ackSet) {
                newlyAcknowledged += draft.draftId
            } else {
                activePending += draft
            }
        }

        val accountMap = baseProjection.accounts.associateBy { it.id }.toMutableMap()
        val holdingsList = baseProjection.holdings.toMutableList()

        // Start from base recentActivities
        val activityItems = baseProjection.recentActivities.orEmpty().map {
            MergedActivityItem(activity = it, isPendingSync = false)
        }.toMutableList()

        var cashDeltaBaseMinor = 0L
        var portfolioDeltaBaseMinor = 0L

        for (draft in activePending) {
            val payload = draft.draftPayload
            val entry = payload.payload
            val isBaseCurrency = entry.currency.equals(baseProjection.baseCurrency, ignoreCase = true)
            val fee = entry.feeMinor ?: 0L
            val tax = entry.taxMinor ?: 0L
            val resolvedAccountId = entry.accountRefId
                ?: baseProjection.accounts.firstOrNull { it.defaultCurrency == entry.currency }?.id
                ?: baseProjection.accounts.firstOrNull()?.id
                ?: "acc-pending"
            val resolvedAccountName = accountMap[resolvedAccountId]?.name ?: resolvedAccountId

            when (payload.draftKind) {
                "edit_activity_draft" -> {
                    val targetId = entry.targetEventId.orEmpty()
                    val existingIdx = activityItems.indexOfFirst { it.activity.id == targetId }
                    if (existingIdx >= 0) {
                        val orig = activityItems[existingIdx].activity
                        val updatedPrice = entry.priceScaled ?: entry.unitPriceScaled
                        val edited = orig.copy(
                            eventDate = entry.eventDate.ifBlank { orig.eventDate },
                            quantityScaled = entry.quantityScaled?.toString() ?: orig.quantityScaled,
                            priceScaled = updatedPrice?.toString() ?: orig.priceScaled,
                            amountMinor = if (entry.amountMinor != 0L) entry.amountMinor else orig.amountMinor,
                            currency = entry.currency.ifBlank { orig.currency },
                            feeMinor = entry.feeMinor ?: orig.feeMinor,
                            taxMinor = entry.taxMinor ?: orig.taxMinor,
                            note = entry.note ?: entry.reason ?: orig.note,
                        )
                        // If base-currency cash flow edited unambiguously, apply diff
                        if (isBaseCurrency && orig.currency == baseProjection.baseCurrency) {
                            val oldSignedCash = signedCashImpact(orig.eventType, orig.amountMinor, orig.feeMinor, orig.taxMinor)
                            val newSignedCash = signedCashImpact(edited.eventType, edited.amountMinor, edited.feeMinor, edited.taxMinor)
                            if (oldSignedCash != null && newSignedCash != null) {
                                val delta = newSignedCash - oldSignedCash
                                cashDeltaBaseMinor += delta
                                applyAccountCashDelta(accountMap, orig.accountId, delta)
                            }
                        }
                        activityItems[existingIdx] = MergedActivityItem(
                            activity = edited,
                            isPendingSync = true,
                            pendingDraftId = draft.draftId,
                            pendingActionLabel = "PENDING_EDIT",
                            isSupersededByEdit = true,
                        )
                    } else {
                        val updatedPrice = entry.priceScaled ?: entry.unitPriceScaled
                        activityItems.add(
                            0,
                            MergedActivityItem(
                                activity = MobileProjectionActivityItem(
                                    id = "pending-edit-${draft.draftId}",
                                    eventDate = entry.eventDate,
                                    eventType = entry.eventType ?: "EDIT",
                                    accountId = resolvedAccountId,
                                    accountName = resolvedAccountName,
                                    symbol = entry.symbol,
                                    market = entry.market,
                                    quantityScaled = entry.quantityScaled?.toString(),
                                    priceScaled = updatedPrice?.toString(),
                                    amountMinor = entry.amountMinor,
                                    currency = entry.currency,
                                    feeMinor = fee,
                                    taxMinor = tax,
                                    note = entry.reason ?: entry.note ?: "Edit $targetId",
                                    reversible = false,
                                ),
                                isPendingSync = true,
                                pendingDraftId = draft.draftId,
                                pendingActionLabel = "PENDING_EDIT",
                                isSupersededByEdit = true,
                            ),
                        )
                    }
                }

                "reverse_activity_draft" -> {
                    val targetId = entry.targetEventId.orEmpty()
                    val existingIdx = activityItems.indexOfFirst { it.activity.id == targetId }
                    if (existingIdx >= 0) {
                        val orig = activityItems[existingIdx].activity
                        if (orig.currency.equals(baseProjection.baseCurrency, ignoreCase = true)) {
                            val origSignedCash = signedCashImpact(orig.eventType, orig.amountMinor, orig.feeMinor, orig.taxMinor)
                            if (origSignedCash != null) {
                                cashDeltaBaseMinor -= origSignedCash
                                applyAccountCashDelta(accountMap, orig.accountId, -origSignedCash)
                            }
                        }
                        activityItems[existingIdx] = activityItems[existingIdx].copy(
                            isPendingSync = true,
                            pendingDraftId = draft.draftId,
                            pendingActionLabel = "PENDING_REVERSAL",
                            isPendingReversal = true,
                        )
                    } else {
                        activityItems.add(
                            0,
                            MergedActivityItem(
                                activity = MobileProjectionActivityItem(
                                    id = "pending-rev-${draft.draftId}",
                                    eventDate = entry.eventDate,
                                    eventType = "REVERSAL",
                                    accountId = resolvedAccountId,
                                    accountName = resolvedAccountName,
                                    symbol = entry.symbol,
                                    market = entry.market,
                                    amountMinor = entry.amountMinor,
                                    currency = entry.currency,
                                    feeMinor = 0L,
                                    taxMinor = 0L,
                                    note = entry.reason ?: entry.note ?: "Reverse $targetId",
                                    reversible = false,
                                ),
                                isPendingSync = true,
                                pendingDraftId = draft.draftId,
                                pendingActionLabel = "PENDING_REVERSAL",
                                isPendingReversal = true,
                            ),
                        )
                    }
                }

                "transaction_draft" -> {
                    val eventType = (entry.eventType ?: "BUY").uppercase()
                    val priceScaled = entry.unitPriceScaled ?: entry.priceScaled
                    activityItems.add(
                        0,
                        MergedActivityItem(
                            activity = MobileProjectionActivityItem(
                                id = "pending-tx-${draft.draftId}",
                                eventDate = entry.eventDate,
                                eventType = eventType,
                                accountId = resolvedAccountId,
                                accountName = resolvedAccountName,
                                symbol = entry.symbol,
                                market = entry.market,
                                quantityScaled = entry.quantityScaled?.toString(),
                                priceScaled = priceScaled?.toString(),
                                amountMinor = entry.amountMinor,
                                currency = entry.currency,
                                feeMinor = fee,
                                taxMinor = tax,
                                note = entry.note,
                                reversible = false,
                            ),
                            isPendingSync = true,
                            pendingDraftId = draft.draftId,
                            pendingActionLabel = "PENDING_TRANSACTION",
                        ),
                    )

                    if (isBaseCurrency) {
                        val cashDelta = signedCashImpact(eventType, entry.amountMinor, fee, tax)
                        if (cashDelta != null) {
                            cashDeltaBaseMinor += cashDelta
                            applyAccountCashDelta(accountMap, resolvedAccountId, cashDelta)
                        }
                        if ((eventType == "BUY" || eventType == "SELL") && !entry.symbol.isNullOrBlank()) {
                            val qtyDelta = entry.quantityScaled ?: 0L
                            val hIdx = holdingsList.indexOfFirst {
                                it.symbol.equals(entry.symbol, ignoreCase = true) &&
                                    (entry.accountRefId == null || it.accountId == resolvedAccountId)
                            }
                            if (hIdx >= 0 && qtyDelta > 0L) {
                                val h = holdingsList[hIdx]
                                val newQty = if (eventType == "BUY") {
                                    h.quantityScaled + qtyDelta
                                } else {
                                    max(0L, h.quantityScaled - qtyDelta)
                                }
                                val refPrice = h.marketPriceScaled ?: priceScaled ?: h.avgCostUnitPriceScaled
                                val newMv = computeMinorFromScaled(newQty, refPrice)
                                val oldMv = h.marketValueBaseMinor ?: 0L
                                val mvDelta = newMv - oldMv
                                portfolioDeltaBaseMinor += mvDelta
                                val newCost = if (eventType == "BUY") {
                                    h.costBasisBaseMinor + entry.amountMinor + fee + tax
                                } else {
                                    if (h.quantityScaled > 0L) {
                                        ((h.costBasisBaseMinor.toDouble() * newQty.toDouble()) / h.quantityScaled.toDouble()).roundToLong()
                                    } else {
                                        0L
                                    }
                                }
                                holdingsList[hIdx] = h.copy(
                                    quantityScaled = newQty,
                                    costBasisMinor = newCost,
                                    costBasisBaseMinor = newCost,
                                    marketValueMinor = newMv,
                                    marketValueBaseMinor = newMv,
                                    unrealizedPnlBaseMinor = newMv - newCost,
                                )
                            } else if (eventType == "BUY" && qtyDelta > 0L) {
                                val unitPrice = priceScaled ?: 0L
                                val mv = if (unitPrice > 0L) computeMinorFromScaled(qtyDelta, unitPrice) else entry.amountMinor
                                portfolioDeltaBaseMinor += mv
                                holdingsList += MobileProjectionHoldingItem(
                                    assetId = entry.assetId ?: "pending-asset-${entry.symbol}",
                                    accountId = resolvedAccountId,
                                    symbol = entry.symbol,
                                    name = entry.symbol,
                                    market = entry.market ?: "CN_A",
                                    assetClass = "equity_cn",
                                    currency = entry.currency,
                                    quantityScaled = qtyDelta,
                                    avgCostUnitPriceScaled = unitPrice,
                                    marketPriceScaled = unitPrice.takeIf { it > 0L },
                                    costBasisMinor = entry.amountMinor + fee + tax,
                                    costBasisBaseMinor = entry.amountMinor + fee + tax,
                                    marketValueMinor = mv,
                                    marketValueBaseMinor = mv,
                                    unrealizedPnlBaseMinor = mv - (entry.amountMinor + fee + tax),
                                    returnRatioBps = 0,
                                )
                            }
                        }
                    }
                }

                "cash_flow_draft" -> {
                    val eventType = (entry.eventType ?: "DEPOSIT").uppercase()
                    activityItems.add(
                        0,
                        MergedActivityItem(
                            activity = MobileProjectionActivityItem(
                                id = "pending-cf-${draft.draftId}",
                                eventDate = entry.eventDate,
                                eventType = eventType,
                                accountId = resolvedAccountId,
                                accountName = resolvedAccountName,
                                amountMinor = entry.amountMinor,
                                currency = entry.currency,
                                feeMinor = fee,
                                taxMinor = tax,
                                note = entry.note,
                                reversible = false,
                            ),
                            isPendingSync = true,
                            pendingDraftId = draft.draftId,
                            pendingActionLabel = "PENDING_CASH_FLOW",
                        ),
                    )
                    if (isBaseCurrency) {
                        val cashDelta = signedCashImpact(eventType, entry.amountMinor, fee, tax)
                        if (cashDelta != null) {
                            cashDeltaBaseMinor += cashDelta
                            applyAccountCashDelta(accountMap, resolvedAccountId, cashDelta)
                        }
                    }
                }

                else -> {
                    val label = if (payload.draftKind == "reconciliation_flag") "PENDING_FLAG" else "PENDING_NOTE"
                    activityItems.add(
                        0,
                        MergedActivityItem(
                            activity = MobileProjectionActivityItem(
                                id = "pending-note-${draft.draftId}",
                                eventDate = entry.eventDate,
                                eventType = entry.eventType ?: "JOURNAL_NOTE",
                                accountId = resolvedAccountId,
                                accountName = resolvedAccountName,
                                symbol = entry.symbol,
                                market = entry.market,
                                amountMinor = entry.amountMinor,
                                currency = entry.currency,
                                feeMinor = 0L,
                                taxMinor = 0L,
                                note = entry.note ?: entry.reason,
                                reversible = false,
                            ),
                            isPendingSync = true,
                            pendingDraftId = draft.draftId,
                            pendingActionLabel = label,
                        ),
                    )
                }
            }
        }

        val sortedActivities = activityItems.sortedWith(
            compareByDescending<MergedActivityItem> { it.activity.eventDate }
                .thenByDescending { it.isPendingSync },
        )

        val updatedCashTotal = baseProjection.cashMetrics.cashTotalBaseMinor + cashDeltaBaseMinor
        val updatedTrueInvestable = baseProjection.cashMetrics.trueInvestableCashBaseMinor?.plus(cashDeltaBaseMinor)
        val updatedCashMetrics = baseProjection.cashMetrics.copy(
            cashTotalBaseMinor = updatedCashTotal,
            trueInvestableCashBaseMinor = updatedTrueInvestable,
        )

        val updatedPortfolioValue = baseProjection.overview.portfolioMarketValueBaseMinor + portfolioDeltaBaseMinor
        val updatedTotalAssets = baseProjection.overview.totalAssetsBaseMinor + cashDeltaBaseMinor + portfolioDeltaBaseMinor
        val updatedNetWorth = baseProjection.overview.netWorthBaseMinor + cashDeltaBaseMinor + portfolioDeltaBaseMinor
        val updatedOverview = baseProjection.overview.copy(
            netWorthBaseMinor = updatedNetWorth,
            totalAssetsBaseMinor = updatedTotalAssets,
            portfolioMarketValueBaseMinor = updatedPortfolioValue,
        )

        return MergedPortfolioState(
            baseProjection = baseProjection,
            overview = updatedOverview,
            cashMetrics = updatedCashMetrics,
            accounts = baseProjection.accounts.map { accountMap[it.id] ?: it },
            holdings = holdingsList.toList(),
            mergedActivities = sortedActivities,
            activePendingDrafts = activePending,
            newlyAcknowledgedDraftIds = newlyAcknowledged,
        )
    }

    private fun signedCashImpact(
        eventType: String,
        amountMinor: Long,
        feeMinor: Long,
        taxMinor: Long,
    ): Long? = when (eventType.uppercase()) {
        "BUY" -> -(amountMinor + feeMinor + taxMinor)
        "SELL" -> amountMinor - feeMinor - taxMinor
        "DIVIDEND", "INTEREST", "DEPOSIT", "CONTRIBUTION" -> amountMinor - feeMinor - taxMinor
        "WITHDRAW", "REDEMPTION", "FEE", "REPAYMENT" -> -(amountMinor + feeMinor + taxMinor)
        else -> null
    }

    private fun applyAccountCashDelta(
        accountMap: MutableMap<String, MobileProjectionAccountItem>,
        accountId: String,
        deltaMinor: Long,
    ) {
        val existing = accountMap[accountId] ?: return
        accountMap[accountId] = existing.copy(
            cashTotalMinor = existing.cashTotalMinor + deltaMinor,
            cashAvailableMinor = existing.cashAvailableMinor + deltaMinor,
        )
    }

    private fun computeMinorFromScaled(quantityScaled: Long, priceScaled: Long): Long {
        val qty = quantityScaled.toDouble() / MobileSyncConstants.SCALE_QTY_PRICE.toDouble()
        val price = priceScaled.toDouble() / MobileSyncConstants.SCALE_QTY_PRICE.toDouble()
        return (qty * price * 100.0).roundToLong()
    }
}
