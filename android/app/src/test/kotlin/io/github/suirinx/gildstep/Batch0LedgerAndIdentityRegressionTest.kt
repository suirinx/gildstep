package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.analytics.DirectHoldingInput
import io.github.suirinx.gildstep.domain.analytics.DisclosedStockPosition
import io.github.suirinx.gildstep.domain.analytics.FundDisclosureProfile
import io.github.suirinx.gildstep.domain.analytics.FundLookthroughAndOverlapEngine
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.WacSimulationResult
import io.github.suirinx.gildstep.domain.ledger.WacStepInput
import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.CircuitBreaker
import io.github.suirinx.gildstep.market.CircuitState
import io.github.suirinx.gildstep.market.MarketQuoteService
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.AssetRecord
import io.github.suirinx.gildstep.model.CashEntryRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.HoldingsSnapshotRecord
import io.github.suirinx.gildstep.model.InstrumentRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.model.PositionEntryRecord
import io.github.suirinx.gildstep.model.QuoteSnapshotRecord
import io.github.suirinx.gildstep.model.TrustedDeviceRecord
import io.github.suirinx.gildstep.sync.merge.MergeEngine
import io.github.suirinx.gildstep.sync.operations.OperationStore
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Batch 0 Regression Tests covering:
 * - [P1-2] `editHoldingPosition`, `deleteHoldingPosition(purgeAll=true)`, `clearAllLedgerHistory` sync/op-log integrity
 * - [P1-3 + P1-6] `LedgerEngine` (`TRANSFER_INTERNAL`, `CALIBRATION`/`CALIBRATE_SHARES`, `DRIP`, negative `DIVIDEND_TAX_ADJUSTMENT`,
 *   `resolveEffectiveStepFx` baseCurrency switching & 1.0 parity, USD/CNY pivot triangulation, frozen cash non-double-deduction,
 *   and `writeBackfillWithOverlapCalibration` active `baseCurrency`)
 * - [P1-4 + P1-5] Chronological oversell guard (splits, backdated SELLs, downstream SELLs, BUY reversal/edit) & zero-price `CALIBRATE_SHARES`
 * - [P1-7 + P1-8 + P2-4] `InstrumentIdentityResolver`, `MarketQuoteService` unmapped circuit-breaker guard, and
 *   `FundLookthroughAndOverlapEngine` market+kind key namespacing (`CN_A` `000001` vs `CN_OTC_FUND` `000001`)
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class Batch0LedgerAndIdentityRegressionTest {

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val cipher = InMemorySecretCipher()

    private fun newContainer(prefix: String): GildstepAppContainer {
        val suffix = UUID.randomUUID().toString().take(8)
        return GildstepAppContainer(
            appContext = context,
            dbName = "${prefix}_$suffix.db",
            cacheDbName = "${prefix}_c_$suffix.db",
            secretCipher = cipher,
        )
    }

    private fun makeAccount(id: String = "acc1", currency: String = "USD"): AccountRecord = AccountRecord(
        id = id,
        name = "Broker",
        accountType = AccountType.BROKER,
        defaultCurrency = currency,
        groupId = "grp_default",
        createdAt = "2026-01-01T00:00:00Z",
        updatedAt = "2026-01-01T00:00:00Z",
    )

    private fun makeInstrument(id: String, market: String, symbol: String, currency: String, assetClass: String): InstrumentRecord =
        InstrumentRecord(
            id = id,
            identityKey = "$market:$symbol",
            market = market,
            exchange = market,
            standardSymbol = symbol,
            displaySymbol = symbol,
            assetType = "equity",
            name = symbol,
            currency = currency,
            quoteUnit = "share",
            assetClass = assetClass,
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )

    private fun makeAsset(id: String, instrumentId: String, accountId: String, market: String, symbol: String, currency: String, assetClass: String): AssetRecord =
        AssetRecord(
            id = id,
            instrumentId = instrumentId,
            accountId = accountId,
            symbol = symbol,
            market = market,
            assetClass = assetClass,
            name = symbol,
            currency = currency,
            quoteUnit = "share",
            createdAt = "2026-01-01T00:00:00Z",
            updatedAt = "2026-01-01T00:00:00Z",
        )

    private fun makeEvent(id: String, eventType: String, date: String = "2026-01-10"): LedgerEventRecord = LedgerEventRecord(
        id = id,
        eventType = eventType,
        businessDate = date,
        operationHash = "h_$id",
        recordedAtUtc = "${date}T00:00:00Z",
        contentFingerprint = "fp_$id",
    )

    private fun makeQuote(instrumentId: String, symbol: String, market: String, currency: String, priceScaled: Long): QuoteSnapshotRecord =
        QuoteSnapshotRecord(
            instrumentId = instrumentId,
            source = "test",
            originalSymbol = symbol,
            market = market,
            currency = currency,
            priceUnit = "share",
            priceScaled = priceScaled,
            marketTradeDate = "2026-01-10",
            observedAt = "2026-01-10T00:00:00Z",
            firstAvailableAt = "2026-01-10T00:00:00Z",
            fetchedAt = "2026-01-10T00:00:00Z",
        )

    private fun makeFx(from: String, to: String, rateMicros: Long): FxSnapshotRecord = FxSnapshotRecord(
        pair = "$from/$to",
        fromCurrency = from,
        toCurrency = to,
        rateMicros = rateMicros,
        source = "test",
        observedAt = "2026-01-10T00:00:00Z",
        firstAvailableAt = "2026-01-10T00:00:00Z",
        fetchedAt = "2026-01-10T00:00:00Z",
    )

    // ── [P1-2] Sync / Op-Log Integrity for Edit, Purge, Clear ───────────────────────────────

    @Test
    fun p1_2_editHoldingReplayNoDoubleCount(): Unit = runBlocking {
        val source = newContainer("p1_2_edit_src")
        source.ledgerDbHelper.writableDatabase
        val ledgerId = source.ledgerRepo.initializeFreshVaultIdentity()
        val acc = source.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD")

        // Deposit $2,000 then BUY 100 AAPL @ $10.00 -> cash left = $1,000.00
        source.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-01-05",
                currency = "USD",
                grossAmountMinor = 200_000L,
            ),
        )
        source.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "AAPL",
                market = "US",
                assetName = "Apple",
                quantityScaled = 100L * MoneyMath.QTY_SCALE,
                unitPriceScaled = 10_000_000L,
                grossAmountMinor = 100_000L,
                settleCashAutomatically = true,
            ),
        )
        val asset = source.accountRepo.listAssets().single()

        // Direct edit: 150 shares @ $12.00 + rename
        source.ledgerRepo.editHoldingPosition(
            assetId = asset.id,
            targetSharesScaled = 150L * MoneyMath.QTY_SCALE,
            avgCostScaled = 12_000_000L,
            customName = "Apple Core",
            businessDate = "2026-01-12",
        )

        val srcOps = OperationStore(source.ledgerDbHelper, source.recoveryGuard).listAllOperations()
        val opTypes = srcOps.map { it.opType }
        assertTrue("editHoldingPosition must emit REVERSAL for prior active BUY", "REVERSAL" in opTypes)
        assertTrue("editHoldingPosition must emit replacement OPENING_POSITION", "OPENING_POSITION" in opTypes)
        assertTrue("editHoldingPosition must enqueue sync_outbox entries", source.syncStateRepo.countPendingOutbox() >= 4)

        // Replay ALL signed ops from source into a fresh peer container via full MergeEngine.ingestOperations -> materializeEvaluatedOperationsSync!
        val srcIdentity = source.getOrCreateLocalDeviceIdentity()
        val peer = newContainer("p1_2_edit_peer")
        peer.ledgerDbHelper.writableDatabase
        val peerOpStore = OperationStore(peer.ledgerDbHelper, peer.recoveryGuard)
        peerOpStore.registerTrustedDevice(
            TrustedDeviceRecord(
                deviceId = srcIdentity.deviceId,
                ledgerId = ledgerId,
                displayName = "Source Android",
                platform = "android",
                ed25519PublicKeyB64 = SyncCrypto.b64Encode(srcIdentity.ed25519PublicKeyRaw),
                x25519PublicKeyB64 = SyncCrypto.b64Encode(srcIdentity.x25519PublicKeyRaw),
                pairedAt = Instant.now().toString(),
            ),
        )
        val peerMerge = MergeEngine(
            operationStore = peerOpStore,
            ledgerId = ledgerId,
            onOperationsEvaluated = { allOps, eval ->
                peer.ledgerRepo.materializeEvaluatedOperationsSync(allOps, eval)
            },
        )
        val outcome = peerMerge.ingestOperations(srcOps, transportId = "lan")
        assertTrue("Replay must have zero rejected ops", outcome.rejectedOperationIds.isEmpty())
        assertTrue("Replay must have zero conflicts", outcome.evaluation.conflicts.isEmpty())

        val peerSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = peer.accountRepo.listAccounts(),
            assets = peer.accountRepo.listAssets(),
            events = peer.ledgerRepo.listAllEvents(),
            positionEntries = peer.ledgerRepo.listAllPositionEntries(),
            cashEntries = peer.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = peer.accountRepo.listInstruments(),
        )
        val peerHolding = peerSummary.holdings.single()
        assertEquals("Peer must converge to exact 150 shares (zero 2x double-count!)", 150L * MoneyMath.QTY_SCALE, peerHolding.quantityScaled)
        assertEquals("Peer cost basis must equal 150 * $12 = $1,800.00", 180_000L, peerHolding.costBasisNativeMinor)
        assertEquals("Peer asset rename must propagate via ASSET_UPSERT", "Apple Core", peerHolding.name)
        val peerCash = peerSummary.cashBuckets.single { it.accountId == acc.id && it.currency == "USD" }
        assertEquals("Peer broker cash must stay preserved at $1,000.00", 100_000L, peerCash.balanceNativeMinor)
    }

    @Test
    fun p1_2_purgeAllNoSyncResurrection(): Unit = runBlocking {
        val source = newContainer("p1_2_purge_src")
        source.ledgerDbHelper.writableDatabase
        val ledgerId = source.ledgerRepo.initializeFreshVaultIdentity()
        val acc = source.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD")

        source.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "MSFT",
                market = "US",
                assetName = "Microsoft",
                quantityScaled = 50_000_000L,
                unitPriceScaled = 400_000_000L,
                grossAmountMinor = 2_000_000L,
                settleCashAutomatically = false,
            ),
        )
        val asset = source.accountRepo.listAssets().single()
        source.ledgerRepo.deleteHoldingPosition(asset.id, purgeAll = true)

        val srcOps = OperationStore(source.ledgerDbHelper, source.recoveryGuard).listAllOperations()
        assertTrue("purgeAll must emit canonical REVERSAL op", srcOps.any { it.opType == "REVERSAL" })
        assertTrue(
            "purgeAll must emit archived ASSET_UPSERT op",
            srcOps.any { it.opType == "ASSET_UPSERT" && it.payload.toString().contains("\"archived\":true") },
        )
        assertTrue("purgeAll must enqueue sync_outbox entries", source.syncStateRepo.countPendingOutbox() >= 2)

        // Replay onto a fresh peer container via full MergeEngine.ingestOperations -> materializeEvaluatedOperationsSync
        val srcIdentity = source.getOrCreateLocalDeviceIdentity()
        val peer = newContainer("p1_2_purge_peer")
        peer.ledgerDbHelper.writableDatabase
        val peerOpStore = OperationStore(peer.ledgerDbHelper, peer.recoveryGuard)
        peerOpStore.registerTrustedDevice(
            TrustedDeviceRecord(
                deviceId = srcIdentity.deviceId,
                ledgerId = ledgerId,
                displayName = "Source Android",
                platform = "android",
                ed25519PublicKeyB64 = SyncCrypto.b64Encode(srcIdentity.ed25519PublicKeyRaw),
                x25519PublicKeyB64 = SyncCrypto.b64Encode(srcIdentity.x25519PublicKeyRaw),
                pairedAt = Instant.now().toString(),
            ),
        )
        val peerMerge = MergeEngine(
            operationStore = peerOpStore,
            ledgerId = ledgerId,
            onOperationsEvaluated = { allOps, eval ->
                peer.ledgerRepo.materializeEvaluatedOperationsSync(allOps, eval)
            },
        )
        val outcome = peerMerge.ingestOperations(srcOps, transportId = "lan")
        assertTrue("Replay must have zero rejected ops", outcome.rejectedOperationIds.isEmpty())

        val peerSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = peer.accountRepo.listAccounts(),
            assets = peer.accountRepo.listAssets(),
            events = peer.ledgerRepo.listAllEvents(),
            positionEntries = peer.ledgerRepo.listAllPositionEntries(),
            cashEntries = peer.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = peer.accountRepo.listInstruments(),
        )
        assertTrue("Purged holding must NEVER be resurrected on peer sync", peerSummary.holdings.isEmpty())
        val unarchivedAssets = peer.ledgerDbHelper.readableDatabase.rawQuery(
            "SELECT COUNT(*) FROM assets WHERE archived = 0",
            null,
        ).use { c -> if (c.moveToFirst()) c.getInt(0) else -1 }
        assertEquals("Purged asset must be archived in peer DB", 0, unarchivedAssets)
    }

    @Test
    fun p1_2_clearHistoryRotatesLedgerAndEpoch(): Unit = runBlocking {
        val container = newContainer("p1_2_clear")
        container.ledgerDbHelper.writableDatabase
        val initialLedgerId = container.ledgerRepo.initializeFreshVaultIdentity()
        val acc = container.accountRepo.createAccount("Main", AccountType.BROKER, "USD")

        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-01-10",
                currency = "USD",
                grossAmountMinor = 100_000L,
            ),
        )
        val opBefore = OperationStore(container.ledgerDbHelper, container.recoveryGuard)
            .listAllOperations()
            .single { it.opType == "DEPOSIT" }
        assertEquals(initialLedgerId, opBefore.ledgerId)
        assertEquals(1, opBefore.actorEpoch)
        assertTrue(opBefore.actorSequence >= 1L)

        container.ledgerRepo.clearAllLedgerHistory(keepAccounts = true)

        val rotatedLedgerId = container.ledgerRepo.getLedgerId()
        assertNotNull(rotatedLedgerId)
        assertNotEquals("ledger_id MUST rotate on clearAllLedgerHistory", initialLedgerId, rotatedLedgerId)
        assertTrue("Rotated ledger_id must be valid 64-hex", Regex("^[0-9a-f]{64}$").matches(rotatedLedgerId!!))

        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "DEPOSIT",
                businessDate = "2026-02-01",
                currency = "USD",
                grossAmountMinor = 50_000L,
            ),
        )
        val opAfter = OperationStore(container.ledgerDbHelper, container.recoveryGuard).listAllOperations().single()
        assertEquals("New op must belong to rotated ledgerId", rotatedLedgerId, opAfter.ledgerId)
        assertEquals("Actor epoch MUST advance to 2 to prevent hash-chain collision", 2, opAfter.actorEpoch)
        assertEquals(1L, opAfter.actorSequence)
        assertEquals("0".repeat(64), opAfter.previousHash)
    }

    // ── [P1-3 + P1-6] LedgerEngine Accounting, FX & Frozen Cash ─────────────────────────────

    @Test
    fun ledgerEngineHandlesTransferInternalCalibrationDripAndNegativeTaxRefund() {
        // 1. BUY 100 @ $10 -> TRANSFER_INTERNAL out -40 -> TRANSFER_INTERNAL in +20
        val transferRes = LedgerEngine.simulatePositionBucket(
            currency = "USD",
            baseCurrency = "USD",
            steps = listOf(
                WacStepInput("s1", "2026-01-01", "BUY", quantityScaled = 100_000_000L, unitPriceScaled = 10_000_000L, grossAmountMinor = 100_000L),
                WacStepInput("s2", "2026-01-05", "TRANSFER_INTERNAL", quantityScaled = -40_000_000L, unitPriceScaled = 0L, grossAmountMinor = 0L),
                WacStepInput("s3", "2026-01-06", "TRANSFER_INTERNAL", quantityScaled = 20_000_000L, unitPriceScaled = 11_000_000L, grossAmountMinor = 22_000L),
            ),
        ) as WacSimulationResult.Ok
        val tfState = transferRes.finalState!!
        assertEquals(80_000_000L, tfState.qtyScaled)
        assertEquals("60% of 100,000 + 22,000 = 82,000", 82_000L, tfState.costBasisNativeMinor)
        assertEquals("TRANSFER_INTERNAL must NOT book realized price PnL", 0L, tfState.realizedPricePnlBaseMinor)

        // 2. CALIBRATE_SHARES downward -25 of 100 -> proportional cost basis reduction, zero fake loss
        val calRes = LedgerEngine.simulatePositionBucket(
            currency = "USD",
            baseCurrency = "USD",
            steps = listOf(
                WacStepInput("c1", "2026-01-01", "BUY", quantityScaled = 100_000_000L, unitPriceScaled = 10_000_000L, grossAmountMinor = 100_000L),
                WacStepInput("c2", "2026-01-10", "CALIBRATE_SHARES", quantityScaled = -25_000_000L, unitPriceScaled = 0L, grossAmountMinor = 0L),
            ),
        ) as WacSimulationResult.Ok
        val calFinal = calRes.finalState!!
        assertEquals(75_000_000L, calFinal.qtyScaled)
        assertEquals(75_000L, calFinal.costBasisNativeMinor)
        assertEquals(0L, calFinal.realizedPricePnlBaseMinor)

        // 3. DRIP cost basis = gross - tax (matching Desktop), credits dividendGrossBase & uncapFeeBase (fee + tax),
        //    plus negative DIVIDEND_TAX_ADJUSTMENT tax refund (-500) reduces uncapFeeBase cleanly!
        val dripRes = LedgerEngine.simulatePositionBucket(
            currency = "USD",
            baseCurrency = "USD",
            steps = listOf(
                WacStepInput("d1", "2026-01-01", "BUY", quantityScaled = 100_000_000L, unitPriceScaled = 10_000_000L, grossAmountMinor = 100_000L),
                WacStepInput(
                    id = "d2",
                    businessDate = "2026-01-15",
                    opType = "DRIP",
                    quantityScaled = 10_000_000L,
                    unitPriceScaled = 10_000_000L,
                    grossAmountMinor = 10_000L,
                    feeMinor = 200L,
                    taxMinor = 1_500L,
                ),
                WacStepInput(
                    id = "d3",
                    businessDate = "2026-01-20",
                    opType = "DIVIDEND_TAX_ADJUSTMENT",
                    grossAmountMinor = -500L,
                    taxMinor = -500L,
                ),
            ),
        ) as WacSimulationResult.Ok
        val dripState = dripRes.finalState!!
        assertEquals(110_000_000L, dripState.qtyScaled)
        assertEquals("DRIP cost basis must add gross - tax (10_000 - 1_500 = 8_500)", 108_500L, dripState.costBasisNativeMinor)
        assertEquals("DRIP must credit dividendGrossBaseMinor", 10_000L, dripState.dividendGrossBaseMinor)
        assertEquals(
            "uncapFeeBase = DRIP withholding tax (1500; fee is capitalized in gross - tax) + tax refund (-500) = 1000",
            1_000L,
            dripState.uncapitalizedFeeBaseMinor,
        )
        assertEquals(9_000L, dripState.netRealizedPnlBaseMinor)
    }

    @Test
    fun ledgerEngineFxSwitchingBaseCurrencyParityAndSingleHopPivotTriangulation() {
        val account = makeAccount("acc1", "USD")

        // Case A: Bought USD stock while baseCurrency was CNY (txFxRateMicros = 7.20, txBaseCurrency = "CNY"),
        //         then user switches baseCurrency to EUR (USD/EUR = 0.90). Must use 0.90, NEVER 7.20!
        val instUsd = makeInstrument("inst_usd", "US", "AAPL", "USD", "equity_us")
        val assetUsd = makeAsset("a_usd", "inst_usd", "acc1", "US", "AAPL", "USD", "equity_us")
        val posUsd = PositionEntryRecord(
            id = "p1", eventId = "e1", assetId = "a_usd", instrumentId = "inst_usd", accountId = "acc1",
            groupIdSnapshot = "grp_default", includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 10_000_000L, unitPriceScaled = 100_000_000L,
            grossAmountMinor = 100_000L, currency = "USD",
            txFxRateMicros = 7_200_000L, baseAmountMinor = 720_000L, txBaseCurrency = "CNY",
        )
        val eurSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "EUR",
            accounts = listOf(account),
            assets = listOf(assetUsd),
            events = listOf(makeEvent("e1", "BUY")),
            positionEntries = listOf(posUsd),
            cashEntries = emptyList(),
            quoteSnapshots = mapOf("inst_usd" to makeQuote("inst_usd", "AAPL", "US", "USD", 100_000_000L)),
            fxSnapshots = mapOf("USD/EUR" to makeFx("USD", "EUR", 900_000L)),
            instruments = listOf(instUsd),
        )
        assertEquals(
            "Switching baseCurrency to EUR must convert at 0.90 (90_000), NEVER stale 7.20 CNY rate",
            90_000L,
            eurSummary.holdings.single().costBasisBaseMinor,
        )

        // Case B: Legitimate 1.0 parity rate (EUR/USD = 1_000_000L with txBaseCurrency = "USD") under baseCurrency = "USD"
        val instEur = makeInstrument("inst_eur", "EU", "SAP", "EUR", "equity_global")
        val assetEur = makeAsset("a_eur", "inst_eur", "acc1", "EU", "SAP", "EUR", "equity_global")
        val posParity = PositionEntryRecord(
            id = "p2", eventId = "e2", assetId = "a_eur", instrumentId = "inst_eur", accountId = "acc1",
            groupIdSnapshot = "grp_default", includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 10_000_000L, unitPriceScaled = 50_000_000L,
            grossAmountMinor = 50_000L, currency = "EUR",
            txFxRateMicros = 1_000_000L, baseAmountMinor = 50_000L, txBaseCurrency = "USD",
        )
        val paritySummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = listOf(account),
            assets = listOf(assetEur),
            events = listOf(makeEvent("e2", "BUY")),
            positionEntries = listOf(posParity),
            cashEntries = emptyList(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = listOf(instEur),
        )
        assertEquals(
            "Legitimate 1.0 parity rate with matching txBaseCurrency MUST be preserved",
            50_000L,
            paritySummary.holdings.single().costBasisBaseMinor,
        )

        // Case C: Single-hop USD pivot triangulation (JPY -> USD -> EUR) AND CNY pivot (HKD -> CNY -> SGD)
        val instJpy = makeInstrument("inst_jpy", "JP", "7203", "JPY", "equity_global")
        val assetJpy = makeAsset("a_jpy", "inst_jpy", "acc1", "JP", "7203", "JPY", "equity_global")
        val posJpy = PositionEntryRecord(
            id = "p3", eventId = "e3", assetId = "a_jpy", instrumentId = "inst_jpy", accountId = "acc1",
            groupIdSnapshot = "grp_default", includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 10L * MoneyMath.QTY_SCALE, unitPriceScaled = 1_000_000_000L,
            grossAmountMinor = 10_000L, currency = "JPY",
            txFxRateMicros = 1_000_000L, baseAmountMinor = 10_000L, txBaseCurrency = null,
        )
        val jpyPivotSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "EUR",
            accounts = listOf(account),
            assets = listOf(assetJpy),
            events = listOf(makeEvent("e3", "BUY")),
            positionEntries = listOf(posJpy),
            cashEntries = emptyList(),
            quoteSnapshots = mapOf("inst_jpy" to makeQuote("inst_jpy", "7203.T", "JP", "JPY", 1_000_000_000L)),
            fxSnapshots = mapOf(
                "USD/JPY" to makeFx("USD", "JPY", 100_000_000L), // 1 USD = 100 JPY
                "USD/EUR" to makeFx("USD", "EUR", 900_000L), // 1 USD = 0.90 EUR
            ),
            instruments = listOf(instJpy),
        )
        val jpyHolding = jpyPivotSummary.holdings.single()
        assertFalse("USD pivot triangulation must resolve JPY -> EUR", jpyHolding.missingFx)
        assertEquals("¥10,000 = $100 = €90.00 = 9_000 cents", 9_000L, jpyHolding.marketValueBaseMinor)

        val instHkd = makeInstrument("inst_hkd", "HK", "00700", "HKD", "equity_hk")
        val assetHkd = makeAsset("a_hkd", "inst_hkd", "acc1", "HK", "00700", "HKD", "equity_hk")
        val posHkd = PositionEntryRecord(
            id = "p4", eventId = "e4", assetId = "a_hkd", instrumentId = "inst_hkd", accountId = "acc1",
            groupIdSnapshot = "grp_default", includeInInvestmentSnapshot = true,
            quantityDeltaScaled = 10L * MoneyMath.QTY_SCALE, unitPriceScaled = 100_000_000L,
            grossAmountMinor = 100_000L, currency = "HKD",
            txFxRateMicros = 1_000_000L, baseAmountMinor = 100_000L, txBaseCurrency = null,
        )
        val cnyPivotSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "SGD",
            accounts = listOf(account),
            assets = listOf(assetHkd),
            events = listOf(makeEvent("e4", "BUY")),
            positionEntries = listOf(posHkd),
            cashEntries = emptyList(),
            quoteSnapshots = mapOf("inst_hkd" to makeQuote("inst_hkd", "00700.HK", "HK", "HKD", 100_000_000L)),
            fxSnapshots = mapOf(
                "HKD/CNY" to makeFx("HKD", "CNY", 900_000L),
                "SGD/CNY" to makeFx("SGD", "CNY", 5_400_000L),
            ),
            instruments = listOf(instHkd),
        )
        val hkdHolding = cnyPivotSummary.holdings.single()
        assertFalse("CNY pivot triangulation must resolve HKD -> SGD", hkdHolding.missingFx)
        assertEquals(16_667L, hkdHolding.marketValueBaseMinor)
    }

    @Test
    fun ledgerEngineFrozenCashDoesNotDoubleDeductAvailableBalance() {
        val acc = makeAccount("acc1", "USD")
        val negFrozenSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = listOf(acc),
            assets = emptyList(),
            events = listOf(makeEvent("e1", "DEPOSIT", "2026-01-01"), makeEvent("e2", "FEE", "2026-01-02")),
            positionEntries = emptyList(),
            cashEntries = listOf(
                CashEntryRecord("c1", "e1", "acc1", "grp_default", true, "USD", 10_000L, 1_000_000L, 10_000L, "settled", "deposit"),
                CashEntryRecord("c2", "e2", "acc1", "grp_default", true, "USD", -2_000L, 1_000_000L, -2_000L, "frozen", "fee"),
            ),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
        )
        val negCash = negFrozenSummary.cashBuckets.single()
        assertEquals(8_000L, negCash.balanceNativeMinor)
        assertEquals(2_000L, negCash.frozenNativeMinor)
        assertEquals("Negative frozen entry must NOT be deducted twice!", 8_000L, negCash.availableNativeMinor)

        val posFrozenSummary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = listOf(acc),
            assets = emptyList(),
            events = listOf(makeEvent("e3", "DEPOSIT", "2026-01-01"), makeEvent("e4", "DEPOSIT", "2026-01-02")),
            positionEntries = emptyList(),
            cashEntries = listOf(
                CashEntryRecord("c3", "e3", "acc1", "grp_default", true, "USD", 10_000L, 1_000_000L, 10_000L, "settled", "deposit"),
                CashEntryRecord("c4", "e4", "acc1", "grp_default", true, "USD", 2_000L, 1_000_000L, 2_000L, "frozen", "deposit"),
            ),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
        )
        val posCash = posFrozenSummary.cashBuckets.single()
        assertEquals(12_000L, posCash.balanceNativeMinor)
        assertEquals(2_000L, posCash.frozenNativeMinor)
        assertEquals(10_000L, posCash.availableNativeMinor)
    }

    @Test
    fun writeBackfillWithOverlapCalibrationUsesActiveBaseCurrencyNotHardcodedCny(): Unit = runBlocking {
        val container = newContainer("p1_6_backfill")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        container.preferencesRepo.update { it.copy(baseCurrency = "USD") }
        val acc = container.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD")

        val snapReceipt = container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "OPENING_POSITION",
                businessDate = "2026-01-20",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                assetName = "NVIDIA",
                quantityScaled = 100_000_000L,
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 1_000_000L,
                settleCashAutomatically = false,
            ),
        )
        val asset = container.accountRepo.listAssets().single()
        val now = Instant.now().toString()
        val snapId = "snap-${UUID.randomUUID()}"
        container.ledgerDbHelper.writableDatabase.execSQL(
            """INSERT INTO holdings_snapshots (
                id, event_id, account_id, asset_id, instrument_id, as_of_date,
                quantity_scaled, cost_basis_minor, market_value_minor, currency,
                tx_fx_rate_micros, overlap_calibrated, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, '2026-01-20', 100000000, 1000000, 1000000, 'USD', 7200000, 0, ?, ?)""",
            arrayOf(snapId, snapReceipt.eventId, acc.id, asset.id, asset.instrumentId, now, now),
        )
        val snapshot = HoldingsSnapshotRecord(
            id = snapId,
            eventId = snapReceipt.eventId,
            accountId = acc.id,
            assetId = asset.id,
            instrumentId = asset.instrumentId,
            asOfDate = "2026-01-20",
            quantityScaled = 100_000_000L,
            costBasisMinor = 1_000_000L,
            marketValueMinor = 1_000_000L,
            currency = "USD",
            txFxRateMicros = 7_200_000L,
            overlapCalibrated = false,
            createdAt = now,
            updatedAt = now,
        )

        container.ledgerRepo.writeBackfillWithOverlapCalibration(
            input = RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                assetName = "NVIDIA",
                quantityScaled = 40_000_000L,
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 400_000L,
                settleCashAutomatically = false,
            ),
            overlappingSnapshot = snapshot,
            calibratedResidualQtyScaled = 60_000_000L,
            calibratedResidualCostMinor = 600_000L,
        )

        val residualBase = container.ledgerDbHelper.readableDatabase.rawQuery(
            "SELECT base_amount_minor, tx_fx_rate_micros FROM position_entries WHERE event_id = ?",
            arrayOf(snapReceipt.eventId),
        ).use { c ->
            assertTrue(c.moveToFirst())
            c.getLong(0) to c.getLong(1)
        }
        assertEquals("Residual cost in active USD baseCurrency must equal 600_000 (NOT 7.2x CNY)", 600_000L, residualBase.first)
        assertEquals(MoneyMath.FX_SCALE, residualBase.second)
    }

    // ── [P1-4 + P1-5] Chronological Oversell & Downward Calibrate Shares ────────────────────

    @Test
    fun chronologicalOversellValidationHandlesSplitsBackdatedSellsAndBuyReversal(): Unit = runBlocking {
        val container = newContainer("p1_4_chrono")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        val acc = container.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD")

        // 1. BUY 100 on Jan 10
        val buyReceipt = container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                assetName = "NVIDIA",
                quantityScaled = 100_000_000L,
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 1_000_000L,
                settleCashAutomatically = false,
            ),
        )

        // 2. Backdated SELL on Jan 05 (before BUY) MUST fail!
        try {
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "SELL",
                    businessDate = "2026-01-05",
                    currency = "USD",
                    symbol = "NVDA",
                    market = "US",
                    quantityScaled = 10_000_000L,
                    unitPriceScaled = 100_000_000L,
                    grossAmountMinor = 100_000L,
                    settleCashAutomatically = false,
                ),
            )
            fail("Expected backdated SELL before BUY to fail chronological oversell validation")
        } catch (_: IllegalArgumentException) {
            // Expected
        }

        // 3. 2:1 SPLIT on Jan 15 -> allows selling 180 on Jan 20!
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "SPLIT",
                businessDate = "2026-01-15",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                splitRatioMicros = 2_000_000L,
            ),
        )
        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "SELL",
                businessDate = "2026-01-20",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                quantityScaled = 180_000_000L,
                unitPriceScaled = 50_000_000L,
                grossAmountMinor = 900_000L,
                settleCashAutomatically = false,
            ),
        )

        // 4. Backdated SELL 30 on Jan 12 (leaves 70 pre-split -> 140 post-split < 180 downstream SELL) MUST fail!
        try {
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "SELL",
                    businessDate = "2026-01-12",
                    currency = "USD",
                    symbol = "NVDA",
                    market = "US",
                    quantityScaled = 30_000_000L,
                    unitPriceScaled = 100_000_000L,
                    grossAmountMinor = 300_000L,
                    settleCashAutomatically = false,
                ),
            )
            fail("Expected backdated SELL causing downstream oversell to fail")
        } catch (_: IllegalArgumentException) {
            // Expected
        }

        // 5. Reversing the Jan 10 BUY while downstream SELL 180 exists MUST fail!
        try {
            container.ledgerRepo.reverseEvent(buyReceipt.eventId, "Should fail due to downstream SELL")
            fail("Expected reversing earlier BUY with downstream SELL to fail")
        } catch (_: IllegalArgumentException) {
            // Expected
        }

        // 6. Editing the Jan 10 BUY down to 80 (160 post-split < 180 SELL) MUST fail; editing to 95 (190 >= 180) SUCCEEDS!
        try {
            container.ledgerRepo.editEventAtomically(
                targetEventId = buyReceipt.eventId,
                replacementInput = RecordEconomicEventInput(
                    accountId = acc.id,
                    eventType = "BUY",
                    businessDate = "2026-01-10",
                    currency = "USD",
                    symbol = "NVDA",
                    market = "US",
                    assetName = "NVIDIA",
                    quantityScaled = 80_000_000L,
                    unitPriceScaled = 100_000_000L,
                    grossAmountMinor = 800_000L,
                    settleCashAutomatically = false,
                ),
            )
            fail("Expected editing earlier BUY below downstream SELL to fail")
        } catch (_: IllegalArgumentException) {
            // Expected
        }

        container.ledgerRepo.editEventAtomically(
            targetEventId = buyReceipt.eventId,
            replacementInput = RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "NVDA",
                market = "US",
                assetName = "NVIDIA",
                quantityScaled = 95_000_000L,
                unitPriceScaled = 100_000_000L,
                grossAmountMinor = 950_000L,
                settleCashAutomatically = false,
            ),
        )
    }

    @Test
    fun p1_5_downwardCalibrateZeroPriceNoFakeLoss(): Unit = runBlocking {
        val container = newContainer("p1_5_cal")
        container.ledgerDbHelper.writableDatabase
        container.ledgerRepo.initializeFreshVaultIdentity()
        val acc = container.accountRepo.createAccount("US Broker", AccountType.BROKER, "USD")

        container.ledgerRepo.writeOperationAndProject(
            RecordEconomicEventInput(
                accountId = acc.id,
                eventType = "BUY",
                businessDate = "2026-01-10",
                currency = "USD",
                symbol = "AAPL",
                market = "US",
                assetName = "Apple",
                quantityScaled = 100_000_000L,
                unitPriceScaled = 10_000_000L,
                grossAmountMinor = 100_000L,
                settleCashAutomatically = false,
            ),
        )

        container.ledgerRepo.calibrateSharesAtomically(
            accountId = acc.id,
            symbol = "AAPL",
            market = "US",
            assetName = "Apple",
            targetQuantityScaled = 80_000_000L,
            unitPriceScaled = 0L,
            currency = "USD",
            businessDate = "2026-01-15",
            note = "Broker share count calibration",
        )

        val ops = OperationStore(container.ledgerDbHelper, container.recoveryGuard).listAllOperations()
        assertTrue("Downward zero-price calibration must emit CALIBRATE_SHARES", ops.any { it.opType == "CALIBRATE_SHARES" })
        val summary = LedgerEngine.computePortfolioSummary(
            scope = PortfolioScope.INVESTMENT,
            asOfDate = "2026-01-31",
            baseCurrency = "USD",
            accounts = container.accountRepo.listAccounts(),
            assets = container.accountRepo.listAssets(),
            events = container.ledgerRepo.listAllEvents(),
            positionEntries = container.ledgerRepo.listAllPositionEntries(),
            cashEntries = container.ledgerRepo.listAllCashEntries(),
            quoteSnapshots = emptyMap(),
            fxSnapshots = emptyMap(),
            instruments = container.accountRepo.listInstruments(),
        )
        val holding = summary.holdings.single()
        assertEquals(80_000_000L, holding.quantityScaled)
        assertEquals("Proportional cost basis 80% of 100,000 = 80,000", 80_000L, holding.costBasisNativeMinor)
        assertEquals("Zero-price downward calibration must NEVER book fake 100% realized loss", 0L, holding.realizedPricePnlBaseMinor)
    }

    // ── [P1-7 + P1-8 + P2-4] Instrument Identity, MarketQuoteService, Fund Lookthrough ──────

    @Test
    fun instrumentIdentityResolverFixesClassSharesPreferredsRicSuffixesBseStablecoinsAndIndices() {
        assertEquals("BRK.B", InstrumentIdentityResolver.resolve("BRK B", "US").standardSymbol)
        assertEquals("BRK.B", InstrumentIdentityResolver.resolve("BRK-B", "US").standardSymbol)
        assertEquals("BAC-PL", InstrumentIdentityResolver.resolve("BAC-PL", "US").standardSymbol)

        assertEquals("AAPL", InstrumentIdentityResolver.resolve("AAPL.OQ", "US").standardSymbol)
        assertEquals("IBM", InstrumentIdentityResolver.resolve("IBM.N", "US").standardSymbol)
        assertEquals("SPY", InstrumentIdentityResolver.resolve("SPY.AM", "US").standardSymbol)
        assertEquals("VTI", InstrumentIdentityResolver.resolve("VTI.P", "US").standardSymbol)
        assertEquals("KO", InstrumentIdentityResolver.resolve("KO.K", "US").standardSymbol)

        val shColon = InstrumentIdentityResolver.resolve("SH:600519", "CN_A")
        assertEquals("600519", shColon.standardSymbol)
        assertEquals("SH", shColon.exchange)
        assertEquals("SZ", InstrumentIdentityResolver.resolve("SZ:000001", "CN_A").exchange)
        assertEquals("BJ", InstrumentIdentityResolver.resolve("BJ:430047", "CN_A").exchange)

        assertEquals("BJ", InstrumentIdentityResolver.resolve("400001", "CN_A").exchange)
        assertEquals("BJ", InstrumentIdentityResolver.resolve("420001", "CN_A").exchange)
        assertEquals("BJ", InstrumentIdentityResolver.resolve("921001", "CN_A").exchange)

        for (stable in listOf("BUSD", "TUSD", "FDUSD", "PYUSD", "USDD", "USDP", "GUSD", "EURC")) {
            val resolved = InstrumentIdentityResolver.resolve(stable, "CRYPTO")
            assertEquals("Stablecoin $stable must remain intact", stable, resolved.standardSymbol)
        }
        assertEquals("BTC", InstrumentIdentityResolver.resolve("BTCUSDT", "CRYPTO").standardSymbol)

        assertEquals("index", InstrumentIdentityResolver.resolve("^HSI", "HK").assetType)
        assertEquals("index", InstrumentIdentityResolver.resolve("^GSPC", "US").assetType)
        assertEquals("index", InstrumentIdentityResolver.resolve("^N225", "JP").assetType)
        assertEquals("index", InstrumentIdentityResolver.resolve("^KS11", "KR").assetType)
    }

    @Test
    fun marketQuoteServiceSkipsUnmappedEastmoneyWithoutTrippingCircuitBreaker(): Unit = runBlocking {
        val cb = CircuitBreaker(failureThreshold = 1)
        val offlineClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(503)
                    .message("Offline test")
                    .body("".toResponseBody(null))
                    .build()
            }
            .build()
        val service = MarketQuoteService(
            marketCacheDbHelper = null,
            sharedMarketDataClient = offlineClient,
            circuitBreaker = cb,
            getMarketDataSourcePreference = { MarketDataSourcePreference.EASTMONEY },
        )

        val usWithoutEm = InstrumentIdentity(
            identityKey = "US:AAPL",
            market = "US",
            exchange = "US",
            standardSymbol = "AAPL",
            displaySymbol = "AAPL",
            assetType = "equity",
            defaultAssetClass = "equity_us",
            currency = "USD",
            quoteUnit = "share",
            tradingTimezone = "America/New_York",
            providerSymbolMap = mapOf("yahoo" to "AAPL", "tencent" to "usAAPL"),
        )
        service.fetchQuote(usWithoutEm)
        assertEquals(
            "Unmapped provider 'eastmoney' must NEVER record a circuit-breaker failure!",
            CircuitState.CLOSED,
            cb.state("eastmoney"),
        )

        val goldIntlWithoutEm = InstrumentIdentity(
            identityKey = "GOLD_INTL:XAU",
            market = "GOLD_INTL",
            exchange = "SPOT",
            standardSymbol = "XAU",
            displaySymbol = "XAU",
            assetType = "commodity",
            defaultAssetClass = "gold",
            currency = "USD",
            quoteUnit = "oz",
            tradingTimezone = "UTC",
            providerSymbolMap = mapOf("yahoo" to "XAUUSD=X"),
        )
        service.fetchQuote(goldIntlWithoutEm)
        assertEquals(CircuitState.CLOSED, cb.state("eastmoney"))
    }

    @Test
    fun fundLookthroughEngineNamespacesMarketAndKindPreventingCnAStockCollisionWithOtcFund() {
        val pingAnBank = DirectHoldingInput(
            symbol = "000001",
            name = "平安银行",
            market = "CN_A",
            assetClass = "equity_cn",
            marketValueBaseMinor = 100_000L,
        )
        val huaxiaGrowth = DirectHoldingInput(
            symbol = "000001",
            name = "华夏成长混合",
            market = "CN_OTC_FUND",
            assetClass = "mutual_fund",
            marketValueBaseMinor = 100_000L,
        )
        val disclosure = FundDisclosureProfile(
            fundSymbol = "000001",
            fundName = "华夏成长混合",
            reportPeriod = "2026Q1",
            coverageBps = 6_000,
            fundMarket = "CN_OTC_FUND",
            holdings = listOf(
                DisclosedStockPosition("600519", "贵州茅台", "CN_A", weightBps = 5_000),
                DisclosedStockPosition("000001", "平安银行", "CN_A", weightBps = 1_000),
            ),
        )

        val result = FundLookthroughAndOverlapEngine.computeRecursiveLookthrough(
            directHoldings = listOf(pingAnBank, huaxiaGrowth),
            fundDisclosuresBySymbol = mapOf("000001" to disclosure),
        )

        val pingAnExp = result.exposures.single { it.symbol == "000001" && it.market == "CN_A" }
        assertEquals(100_000L, pingAnExp.directValueBaseMinor)
        assertEquals(10_000L, pingAnExp.indirectValueBaseMinor)
        assertEquals(110_000L, pingAnExp.totalValueBaseMinor)

        val moutaiExp = result.exposures.single { it.symbol == "600519" }
        assertEquals(0L, moutaiExp.directValueBaseMinor)
        assertEquals(50_000L, moutaiExp.indirectValueBaseMinor)
        assertEquals(50_000L, moutaiExp.totalValueBaseMinor)

        assertEquals(40_000L, result.undisclosedFundResidualBaseMinor)
    }
}
