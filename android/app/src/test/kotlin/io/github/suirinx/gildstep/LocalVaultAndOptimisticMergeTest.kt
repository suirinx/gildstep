package io.github.suirinx.gildstep

import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.DemoProjectionFactory
import io.github.suirinx.gildstep.domain.OptimisticProjectionMerger
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.LocalPendingDraft
import io.github.suirinx.gildstep.model.MergedPortfolioState
import io.github.suirinx.gildstep.model.MobileDraftEntryPayload
import io.github.suirinx.gildstep.model.MobileDraftPayloadV1
import io.github.suirinx.gildstep.model.PairingConfig
import io.github.suirinx.gildstep.model.StorageHealthState
import io.github.suirinx.gildstep.storage.CorruptedVaultReadOnlyException
import io.github.suirinx.gildstep.storage.LocalVaultStore
import io.github.suirinx.gildstep.storage.VaultSecrets
import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class LocalVaultAndOptimisticMergeTest {

    @Test
    fun localVaultEncryptsSecretsAndEntersCorruptedReadOnlyWithoutOverwritingRawBytes() {
        val tempDir = Files.createTempDirectory("gildstep-vault-test").toFile()
        try {
            val cipher = InMemorySecretCipher()
            val store = LocalVaultStore(tempDir, cipher)

            // 1. Fresh healthy load initializes state
            val initial = store.load()
            assertEquals(StorageHealthState.Healthy, initial.health)
            assertTrue(initial.state.deviceId.startsWith("dev-android-"))

            // 2. Save secrets & projection containing canary 8362517; verify ZERO plaintext leaks on disk
            val demo = DemoProjectionFactory.createDemoProjection()
            val canaryProjection = demo.copy(
                overview = demo.overview.copy(netWorthBaseMinor = 836_251_700L),
            )
            store.saveSecrets(
                VaultSecrets(
                    passphrase = "super-secret-passphrase-8362517",
                    webdavPassword = "dav-password-8362517",
                    lanToken = "lan-token-8362517-abcdef0123456789",
                ),
            )
            store.saveCachedProjection(canaryProjection)
            store.saveState(
                initial.state.copy(
                    pairingConfig = PairingConfig.Folder(
                        deviceName = "Desktop-7F3A",
                        folderHint = "Gildstep-Sync",
                    ),
                ),
            )

            val rawSecretsDisk = File(tempDir, LocalVaultStore.SECRETS_FILE_NAME).readBytes().toString(Charsets.ISO_8859_1)
            val rawCacheDisk = File(tempDir, LocalVaultStore.PROJECTION_CACHE_FILE_NAME).readBytes().toString(Charsets.ISO_8859_1)
            assertFalse("Secrets file must never contain plaintext passphrase", rawSecretsDisk.contains("8362517"))
            assertFalse("Projection cache must never contain plaintext canary", rawCacheDisk.contains("8362517"))

            // Reload cleanly
            val reloaded = LocalVaultStore(tempDir, cipher).load()
            assertEquals(StorageHealthState.Healthy, reloaded.health)
            assertEquals("super-secret-passphrase-8362517", reloaded.secrets.passphrase)
            assertEquals(836_251_700L, reloaded.cachedProjection?.overview?.netWorthBaseMinor)

            // 3. Corrupt vault-state.json with invalid JSON AND tamper vault-secrets.enc
            val stateFile = File(tempDir, LocalVaultStore.STATE_FILE_NAME)
            val secretsFile = File(tempDir, LocalVaultStore.SECRETS_FILE_NAME)
            val corruptedStateBytes = "{broken-json-payload-preserve-me".toByteArray(Charsets.UTF_8)
            stateFile.writeBytes(corruptedStateBytes)
            val originalSecretsBytes = secretsFile.readBytes()
            val tamperedSecretsBytes = originalSecretsBytes.copyOf().apply {
                this[size - 1] = (this[size - 1].toInt() xor 0xFF).toByte()
            }
            secretsFile.writeBytes(tamperedSecretsBytes)

            // 4. Reload MUST enter CorruptedReadOnly and preserve raw bytes byte-for-byte
            val corruptedStore = LocalVaultStore(tempDir, cipher)
            val corruptedLoad = corruptedStore.load()
            val health = corruptedLoad.health as StorageHealthState.CorruptedReadOnly
            assertTrue(health.corruptedFiles.contains(LocalVaultStore.STATE_FILE_NAME))
            assertTrue(health.corruptedFiles.contains(LocalVaultStore.SECRETS_FILE_NAME))
            assertArrayEquals(corruptedStateBytes, stateFile.readBytes())
            assertArrayEquals(tamperedSecretsBytes, secretsFile.readBytes())

            // 5. All mutating writes MUST be blocked while in CorruptedReadOnly
            try {
                corruptedStore.saveState(corruptedLoad.state)
                fail("saveState must throw CorruptedVaultReadOnlyException")
            } catch (_: CorruptedVaultReadOnlyException) {
                // expected
            }
            try {
                corruptedStore.saveSecrets(VaultSecrets(passphrase = "new-pass"))
                fail("saveSecrets must throw CorruptedVaultReadOnlyException")
            } catch (_: CorruptedVaultReadOnlyException) {
                // expected
            }
            // Verify raw corrupted bytes are STILL untouched after blocked writes
            assertArrayEquals(corruptedStateBytes, stateFile.readBytes())
            assertArrayEquals(tamperedSecretsBytes, secretsFile.readBytes())

            // 6. Explicit user-confirmed reset restores healthy vault
            val afterReset = corruptedStore.resetCorruptedVaultAfterUserConfirmation()
            assertEquals(StorageHealthState.Healthy, afterReset.health)
            assertEquals(StorageHealthState.Healthy, corruptedStore.currentHealth)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun optimisticMergerOverlaysCreateEditReverseAndCleansUpAcknowledgedDrafts() {
        val base = DemoProjectionFactory.createDemoProjection()
        val origCash = base.cashMetrics.cashTotalBaseMinor
        val origHoldingQty = base.holdings.first { it.symbol == "510300" }.quantityScaled

        val buyDraft = LocalPendingDraft(
            draftId = "draft-buy-11111111",
            seq = 1,
            fileName = "draft-dev-android-00000001-abcdef012345.gsdraft",
            frameSha256 = "a".repeat(64),
            draftPayload = MobileDraftPayloadV1(
                draftId = "draft-buy-11111111",
                idempotencyKey = "idem-1",
                deviceId = "dev-android-12345678",
                createdAt = "2026-12-15T10:00:00.000Z",
                baseLedgerRevision = 8L,
                draftKind = "transaction_draft",
                payload = MobileDraftEntryPayload(
                    eventDate = "2026-12-15",
                    currency = "CNY",
                    amountMinor = 408_000L, // 1000 shares * 4.08
                    eventType = "BUY",
                    symbol = "510300",
                    market = "CN_ETF",
                    quantityScaled = 1_000L * 100_000_000L,
                    unitPriceScaled = 408_000_000L,
                    feeMinor = 200L,
                    taxMinor = 0L,
                    accountRefId = "demo-acc-cn-broker",
                    note = "Optimistic DCA buy",
                ),
            ),
        )

        val editDraft = LocalPendingDraft(
            draftId = "draft-edit-22222222",
            seq = 2,
            fileName = "draft-dev-android-00000002-abcdef012345.gsdraft",
            frameSha256 = "b".repeat(64),
            draftPayload = MobileDraftPayloadV1(
                draftId = "draft-edit-22222222",
                idempotencyKey = "idem-2",
                deviceId = "dev-android-12345678",
                createdAt = "2026-12-15T10:05:00.000Z",
                baseLedgerRevision = 8L,
                draftKind = "edit_activity_draft",
                payload = MobileDraftEntryPayload(
                    eventDate = "2026-12-14",
                    currency = "CNY",
                    amountMinor = 2_050_000L,
                    targetEventId = "demo-evt-001",
                    reason = "Adjusted settlement amount",
                ),
            ),
        )

        val reverseDraft = LocalPendingDraft(
            draftId = "draft-rev-33333333",
            seq = 3,
            fileName = "draft-dev-android-00000003-abcdef012345.gsdraft",
            frameSha256 = "c".repeat(64),
            draftPayload = MobileDraftPayloadV1(
                draftId = "draft-rev-33333333",
                idempotencyKey = "idem-3",
                deviceId = "dev-android-12345678",
                createdAt = "2026-12-15T10:10:00.000Z",
                baseLedgerRevision = 8L,
                draftKind = "reverse_activity_draft",
                payload = MobileDraftEntryPayload(
                    eventDate = "2026-12-15",
                    currency = "CNY",
                    amountMinor = 0L,
                    targetEventId = "demo-evt-004", // DEPOSIT of 3,500,000 CNY
                    reason = "Entered wrong account",
                ),
            ),
        )

        val merged = OptimisticProjectionMerger.merge(base, listOf(buyDraft, editDraft, reverseDraft))
        assertTrue(merged.hasPendingDrafts)
        assertEquals(3, merged.activePendingDrafts.size)
        assertEquals(MergedPortfolioState.PENDING_DESKTOP_REVIEW_NOTICE, merged.pendingReviewNotice)

        // Verify BUY optimistic holding delta (+1000 shares)
        val updated510300 = merged.holdings.first { it.symbol == "510300" }
        assertEquals(origHoldingQty + 1_000L * 100_000_000L, updated510300.quantityScaled)

        // Verify optimistic cash delta:
        // BUY (-408,200) + EDIT demo-evt-001 BUY (2,025,000 -> 2,050,000 => -25,000) + REVERSE demo-evt-004 DEPOSIT (-3,500,000)
        assertEquals(origCash - 408_200L - 25_000L - 3_500_000L, merged.cashMetrics.cashTotalBaseMinor)

        // Verify pending badges in mergedActivities
        val pendingTx = merged.mergedActivities.firstOrNull { it.pendingDraftId == "draft-buy-11111111" }
        assertNotNull(pendingTx)
        assertTrue(pendingTx!!.isPendingSync)
        assertEquals("PENDING_TRANSACTION", pendingTx.pendingActionLabel)

        val editedEvt = merged.mergedActivities.first { it.activity.id == "demo-evt-001" }
        assertTrue(editedEvt.isPendingSync)
        assertTrue(editedEvt.isSupersededByEdit)
        assertEquals(2_050_000L, editedEvt.activity.amountMinor)

        val reversedEvt = merged.mergedActivities.first { it.activity.id == "demo-evt-004" }
        assertTrue(reversedEvt.isPendingSync)
        assertTrue(reversedEvt.isPendingReversal)
        assertEquals("PENDING_REVERSAL", reversedEvt.pendingActionLabel)

        // Simulate Desktop publishing next revision acknowledging buy & edit drafts
        val nextProjection = base.copy(
            acknowledgedDraftIds = listOf("draft-buy-11111111", "draft-edit-22222222"),
        )
        val afterAck = OptimisticProjectionMerger.merge(nextProjection, listOf(buyDraft, editDraft, reverseDraft))
        assertEquals(listOf("draft-buy-11111111", "draft-edit-22222222"), afterAck.newlyAcknowledgedDraftIds)
        assertEquals(1, afterAck.activePendingDrafts.size)
        assertEquals("draft-rev-33333333", afterAck.activePendingDrafts[0].draftId)
    }

    @Test
    fun privacyCanary8362517NeverLeaksWhenMasked() {
        val canaryMinor = 836_251_700L // ¥8,362,517.00
        val canarySubMinor = 8_362_517L // ¥83,625.17
        val canaryQtyScaled = 8_362_517L * 100_000_000L

        val maskedOutputs = listOf(
            PrivacyFormatters.formatMinorCurrency(canaryMinor, "CNY", privacyMasked = true),
            PrivacyFormatters.formatMinorCurrency(canarySubMinor, "USD", privacyMasked = true, signed = true),
            PrivacyFormatters.formatQuantityScaled(canaryQtyScaled, privacyMasked = true),
            PrivacyFormatters.formatPriceScaled(836_251_700L, "CNY", privacyMasked = true),
            PrivacyFormatters.formatReturnBps(8362, privacyMasked = true, maskPercentage = true),
            PrivacyFormatters.maskSensitiveText("Net Worth: 8362517 CNY", privacyMasked = true),
        )

        for (out in maskedOutputs) {
            assertFalse("Canary digits leaked in masked output: $out", out.contains("8362517"))
            assertFalse("Formatted canary leaked in masked output: $out", out.contains("8,362,517"))
            assertFalse("Sub-minor canary leaked in masked output: $out", out.contains("83,625"))
            assertFalse("Any numeric digit leaked in masked output: $out", out.any { it.isDigit() })
        }

        // Unmasked formatting accuracy
        assertEquals("¥8,362,517.00", PrivacyFormatters.formatMinorCurrency(canaryMinor, "CNY", privacyMasked = false))
        assertEquals("+$83,625.17", PrivacyFormatters.formatMinorCurrency(canarySubMinor, "USD", privacyMasked = false, signed = true))
        assertEquals("+5.26%", PrivacyFormatters.formatReturnBps(526, privacyMasked = false))
    }

    @Test
    fun demoProjectionIsMathematicallyReconciled() {
        val demo = DemoProjectionFactory.createDemoProjection()
        assertEquals(2, demo.payloadVersion)
        assertTrue(demo.privacyDefaultMasked)
        assertEquals(8, demo.holdings.size)
        assertEquals(12, demo.returnCalendar?.months?.size)
        assertEquals(365, demo.performanceSeries?.size)
        assertEquals(15, demo.recentActivities?.size)
        assertEquals(6, demo.watchlist?.size)
        assertEquals(3, demo.goalsSummary?.size)
        assertEquals(86, demo.xraySummary?.score)
        assertEquals(2, demo.xraySummary?.topWarnings?.size)
        assertEquals(3, demo.latestResearchBriefs?.size)

        val holdingsSum = demo.holdings.sumOf { it.marketValueBaseMinor ?: 0L }
        assertEquals(holdingsSum, demo.overview.portfolioMarketValueBaseMinor)
        assertEquals(
            demo.overview.portfolioMarketValueBaseMinor + demo.cashMetrics.cashTotalBaseMinor,
            demo.overview.totalAssetsBaseMinor,
        )
        assertEquals(
            demo.overview.totalAssetsBaseMinor - demo.overview.totalLiabilitiesBaseMinor,
            demo.overview.netWorthBaseMinor,
        )
        assertEquals(
            demo.cashMetrics.cashTotalBaseMinor -
                demo.cashMetrics.cashFrozenBaseMinor -
                demo.cashMetrics.creditCardUnpaidBaseMinor -
                demo.cashMetrics.mandatoryDue30dBaseMinor,
            demo.cashMetrics.trueInvestableCashBaseMinor,
        )

        val attr = demo.annualAttribution!!
        assertTrue(attr.reconciled)
        assertEquals(
            attr.marketPriceMinor + attr.dividendsInterestMinor + attr.fxImpactMinor + attr.feesTaxMinor,
            attr.netPnlMinor,
        )
    }
}
