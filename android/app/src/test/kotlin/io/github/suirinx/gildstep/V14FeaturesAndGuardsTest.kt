package io.github.suirinx.gildstep

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.github.suirinx.gildstep.ai.AiApiKeyStore
import io.github.suirinx.gildstep.ai.AiDataSharingMode
import io.github.suirinx.gildstep.ai.AiProviderProtocol
import io.github.suirinx.gildstep.ai.MobileAiClient
import io.github.suirinx.gildstep.ai.MobileAiConfig
import io.github.suirinx.gildstep.ai.NlQuickEntryDraftV1
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefActionItem
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefHighlight
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidationResult
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.analytics.DividendCalendarEngine
import io.github.suirinx.gildstep.domain.analytics.DividendHoldingInput
import io.github.suirinx.gildstep.domain.analytics.StressHoldingInput
import io.github.suirinx.gildstep.domain.analytics.StressScenarioInput
import io.github.suirinx.gildstep.domain.analytics.WhatIfStressEngine
import io.github.suirinx.gildstep.domain.ledger.BenchmarkSeriesPoint
import io.github.suirinx.gildstep.domain.ledger.DailyValuationPoint
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.domain.ledger.ReturnsCalculator
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.sync.CloudDriveSyncPreset
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.OverwriteSnapshotSyncEngine
import io.github.suirinx.gildstep.sync.SyncOverwriteConfirmationRequiredException
import io.github.suirinx.gildstep.sync.SyncOverwriteDirection
import io.github.suirinx.gildstep.sync.operations.OperationValidationContext
import io.github.suirinx.gildstep.sync.operations.OperationValidationResult
import io.github.suirinx.gildstep.sync.operations.OperationValidator
import io.github.suirinx.gildstep.sync.operations.TrustedDeviceAuthInfo
import io.github.suirinx.gildstep.sync.operations.WireLedgerOperation
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import io.github.suirinx.gildstep.sync.transports.DiscoveredChanges
import io.github.suirinx.gildstep.sync.transports.DownloadedSyncObject
import io.github.suirinx.gildstep.sync.transports.EncryptedSyncObject
import io.github.suirinx.gildstep.sync.transports.RemoteObjectRef
import io.github.suirinx.gildstep.sync.transports.SyncTransport
import io.github.suirinx.gildstep.sync.transports.SyncTransportCapabilities
import io.github.suirinx.gildstep.sync.transports.TransportCursor
import io.github.suirinx.gildstep.sync.transports.UploadReceipt
import io.github.suirinx.gildstep.ui.screens.maskAiTextForPrivacy
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class V14FeaturesAndGuardsTest {

    private class InMemoryTestCipher : SecretCipher {
        override fun encrypt(plaintext: ByteArray): ByteArray =
            Base64.getEncoder().encode(("ENC_V1:" + plaintext.toString(Charsets.UTF_8)).toByteArray(Charsets.UTF_8))

        override fun decrypt(ciphertext: ByteArray): ByteArray {
            val decoded = Base64.getDecoder().decode(ciphertext).toString(Charsets.UTF_8)
            require(decoded.startsWith("ENC_V1:"))
            return decoded.removePrefix("ENC_V1:").toByteArray(Charsets.UTF_8)
        }
    }

    private fun newIsolatedContainer(tag: String): GildstepAppContainer {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val suffix = "${tag}_${UUID.randomUUID().toString().take(8)}"
        return GildstepAppContainer(
            appContext = ctx,
            dbName = "test_ledger_$suffix.db",
            cacheDbName = "test_cache_$suffix.db",
            secretCipher = InMemoryTestCipher(),
        )
    }

    @Test
    fun demoSandboxPhysicalIsolationHardBlockersAndCleanExit() = runBlocking {
        val container = newIsolatedContainer("demo")
        try {
            // Seed a real account & canary transaction in REAL DB first
            val realAcc = container.accountRepo.createAccount("Real Broker Vault", AccountType.BROKER, "CNY")
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "DEPOSIT",
                    accountId = realAcc.id,
                    currency = "CNY",
                    grossAmountMinor = 8_362_517L,
                    businessDate = "2026-06-01",
                    note = "Real cash deposit",
                ),
            )
            assertEquals(1, container.accountRepo.listAccounts().size)

            // 1. Enter Demo Mode -> physical switch to gildstep_demo.db
            assertTrue(container.enterDemoMode())
            assertTrue(container.isDemoMode.value)
            assertTrue("Demo DB must exist on disk", container.demoSandboxManager.demoDbFile().exists())

            val demoAccounts = container.accountRepo.listAccounts()
            assertEquals("Demo seed must contain 5 accounts", 5, demoAccounts.size)
            assertFalse("Real account must NOT be visible in Demo DB", demoAccounts.any { it.name == "Real Broker Vault" })

            val demoSnapshots = container.ledgerRepo.listValuationSnapshots("investment", "CNY")
            assertTrue("Demo seed must have >= 180 valuation snapshots (got ${demoSnapshots.size})", demoSnapshots.size >= 180)
            assertTrue("Demo seed must have ^GSPC benchmark points", container.ledgerRepo.listBenchmarkSeries("^GSPC").size >= 180)
            assertTrue("Demo seed must have ^NDX benchmark points", container.ledgerRepo.listBenchmarkSeries("^NDX").size >= 180)
            assertTrue("Demo seed must have 000300.SH benchmark points", container.ledgerRepo.listBenchmarkSeries("000300.SH").size >= 180)
            assertTrue("Demo seed must have >= 2 announced dividend payouts", container.ledgerRepo.listIncomeAnnouncements().size >= 2)
            assertNotNull("Demo seed must have localized AI weekly brief", container.ledgerRepo.getLatestAiWeeklyBrief("zh-CN"))
            assertTrue("Demo seed must have Strategy Tags", container.ledgerRepo.listStrategyTags().size >= 3)

            // 2. Hard-block ALL Sync Transports while Demo Mode active (`DEMO_MODE_SYNC_BLOCKED`)
            val dummyTransport = object : SyncTransport {
                override val id = "s3_compatible"
                override val policy = io.github.suirinx.gildstep.sync.NetworkPolicyId.S3_COMPATIBLE_POLICY
                override val capabilities = SyncTransportCapabilities(false, false, false, false, 65536)
                override suspend fun connect() = error("Should never connect in Demo Mode!")
                override suspend fun disconnect() = Unit
                override suspend fun discoverChanges(cursor: TransportCursor) = DiscoveredChanges(emptyList(), cursor.remoteChangeToken, false)
                override suspend fun upload(objects: List<EncryptedSyncObject>) = emptyList<UploadReceipt>()
                override suspend fun download(refs: List<RemoteObjectRef>) = emptyList<DownloadedSyncObject>()
            }
            val lid = container.ledgerRepo.getLedgerId() ?: container.ledgerRepo.initializeFreshVaultIdentity()
            val coordinator = container.createSyncCoordinator(lid)
            val syncSummary = coordinator.syncWithTransport(
                transport = dummyTransport,
                localIdentity = container.getOrCreateLocalDeviceIdentity(),
                keyManager = container.getOrInitializeVaultKeyManager(lid),
            )
            assertFalse("Sync MUST fail-closed in Demo Mode", syncSummary.succeeded)
            assertEquals("DEMO_MODE_SYNC_BLOCKED", syncSummary.errorCode)

            // 3. Hard-block ALL Broker Live / Write operations while Demo Mode active (`DEMO_MODE_BROKER_BLOCKED`)
            val brokerVm = BrokerConnectViewModel(container)
            brokerVm.previewLiveOrder()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.submitLiveOrder()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.saveAndFetchIbkrFlex("tok", "qid")
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)

            // 4. Clean 1-click exit closes & deletes gildstep_demo.db (+ -wal/-shm) and restores REAL DB untouched!
            assertTrue(container.exitDemoMode())
            assertFalse(container.isDemoMode.value)
            val demoFile = container.demoSandboxManager.demoDbFile()
            assertFalse("gildstep_demo.db must be deleted", demoFile.exists())
            assertFalse("gildstep_demo.db-wal must be deleted", File(demoFile.path + "-wal").exists())
            assertFalse("gildstep_demo.db-shm must be deleted", File(demoFile.path + "-shm").exists())

            val restoredRealAccounts = container.accountRepo.listAccounts()
            assertEquals("Real DB must still have exactly 1 account", 1, restoredRealAccounts.size)
            assertEquals("Real Broker Vault", restoredRealAccounts.first().name)
        } finally {
            container.exitDemoMode()
            container.close()
        }
    }

    @Test
    fun mobileAiClientKeystoreEncryptionPoliciesRedactionAndWireAdapters() = runBlocking {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val prefsName = "test_ai_store_${UUID.randomUUID().toString().take(8)}"
        val prefs = ctx.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
        val store = AiApiKeyStore(prefs, InMemoryTestCipher())
        val client = MobileAiClient(store)

        val secretKey = "sk-gildstep-canary-secret-8362517-xyz"
        store.saveApiKey(secretKey)
        assertTrue(store.hasApiKey())
        assertEquals(secretKey, store.loadApiKey())

        // Zero plaintext API key anywhere in raw SharedPreferences!
        val rawPrefsDump = prefs.all.values.joinToString("|")
        assertFalse("Plaintext API key must NEVER appear in SharedPreferences", rawPrefsDump.contains(secretKey))

        // Default sharing mode is `full` once configured, toggleable to `redacted`
        val savedCfg = store.saveConfig(
            MobileAiConfig(
                enabled = true,
                providerProtocol = AiProviderProtocol.OPENAI_COMPATIBLE.wireValue,
                baseUrl = "https://api.openai.com/v1",
                model = "gpt-4.1-mini",
            ),
        )
        assertEquals(AiDataSharingMode.FULL, savedCfg.sharingModeEnum)
        assertFalse("Config JSON must NEVER contain secret key", prefs.all.values.joinToString("|").contains(secretKey))

        // Policy enforcement: reject plaintext HTTP for public hosts, SSRF metadata IP, and ?key= query string
        var blockedHttp = false
        try {
            client.validateEndpointUrl(savedCfg.copy(baseUrl = "http://api.openai.com/v1"))
        } catch (_: NetworkPolicyViolationException) {
            blockedHttp = true
        }
        assertTrue("Public HTTP AI endpoint must be blocked", blockedHttp)

        var blockedMetadata = false
        try {
            client.validateEndpointUrl(savedCfg.copy(baseUrl = "https://169.254.169.254/latest/meta-data"))
        } catch (_: NetworkPolicyViolationException) {
            blockedMetadata = true
        }
        assertTrue("Link-local metadata IP must be blocked", blockedMetadata)

        var blockedQueryKey = false
        try {
            client.validateEndpointUrl(savedCfg.copy(baseUrl = "https://generativelanguage.googleapis.com/v1beta?key=abc"))
        } catch (_: SecurityException) {
            blockedQueryKey = true
        }
        assertTrue("API key in URL query string must be blocked", blockedQueryKey)

        // Allow LAN/Tailscale Ollama when explicitly opted in
        val lanOllamaUri = client.validateEndpointUrl(
            savedCfg.copy(baseUrl = "http://192.168.1.50:11434/v1", allowLanOllamaHttp = true),
        )
        assertEquals("192.168.1.50", lanOllamaUri.host)

        // Test protocol wire adapters via MockWebServer (OpenAI, Anthropic, Gemini — zero ?key= in URL!)
        val server = MockWebServer()
        server.start()
        try {
            val base = server.url("/").toString().trimEnd('/')

            // 1. OpenAI-compatible
            server.enqueue(
                MockResponse().setBody("""{"choices":[{"message":{"content":"{\"eventType\":\"BUY\",\"eventDate\":\"2026-12-20\",\"symbol\":\"AAPL\",\"market\":\"US\",\"currency\":\"USD\",\"quantityStr\":\"10\",\"unitPriceStr\":\"225.50\",\"feeStr\":\"1.00\",\"taxStr\":\"0\",\"note\":\"AI parsed\",\"confidence\":\"high\"}"}}]}"""),
            )
            store.saveConfig(
                MobileAiConfig(
                    enabled = true,
                    providerProtocol = AiProviderProtocol.OPENAI_COMPATIBLE.wireValue,
                    baseUrl = "$base/v1",
                    model = "gpt-4.1-mini",
                ),
            )
            val aiDraft = client.parseNaturalLanguageQuickEntry(
                userText = "买了10股苹果225.5美元手续费1美元",
                useAiAssist = true,
                defaultCurrency = "USD",
                today = LocalDate.of(2026, 12, 20),
                allowLoopbackForTest = true,
            )
            assertEquals("ai_assisted", aiDraft.source)
            assertEquals("BUY", aiDraft.eventType)
            assertEquals("AAPL", aiDraft.symbol)
            assertEquals("2255.00", aiDraft.grossAmountStr)
            assertTrue(aiDraft.isValidForConfirm)
            val req1 = server.takeRequest()
            assertEquals("Bearer $secretKey", req1.getHeader("Authorization"))

            // 2. Anthropic
            server.enqueue(MockResponse().setBody("""{"content":[{"type":"text","text":"Portfolio risk is well balanced."}]}"""))
            val anthropicReply = client.executeChatCompletion(
                config = MobileAiConfig(
                    enabled = true,
                    providerProtocol = AiProviderProtocol.ANTHROPIC.wireValue,
                    baseUrl = base,
                    model = "sonnet-4-test",
                ),
                systemPrompt = "sys",
                userPrompt = "hello",
                allowLoopbackForTest = true,
            )
            assertEquals("Portfolio risk is well balanced.", anthropicReply)
            val req2 = server.takeRequest()
            assertEquals(secretKey, req2.getHeader("x-api-key"))
            assertEquals("2023-06-01", req2.getHeader("anthropic-version"))

            // 3. Gemini (MUST pass x-goog-api-key header and NEVER ?key= in URL!)
            server.enqueue(MockResponse().setBody("""{"candidates":[{"content":{"parts":[{"text":"Gemini OK"}]}}]}"""))
            val geminiReply = client.executeChatCompletion(
                config = MobileAiConfig(
                    enabled = true,
                    providerProtocol = AiProviderProtocol.GEMINI.wireValue,
                    baseUrl = base,
                    model = "gemini-2.5-flash",
                ),
                systemPrompt = "sys",
                userPrompt = "ping",
                allowLoopbackForTest = true,
            )
            assertEquals("Gemini OK", geminiReply)
            val req3 = server.takeRequest()
            assertEquals(secretKey, req3.getHeader("x-goog-api-key"))
            assertFalse("Gemini URL must NEVER contain ?key=", req3.path.orEmpty().contains("key="))
        } finally {
            server.shutdown()
        }

        // Strict MoneyMath draft validation rejects invalid precision/eventType/currency
        val badDraft = MobileAiClient.validateDraft(
            NlQuickEntryDraftV1(
                eventType = "SHORT_SELL",
                eventDate = "2026-02-30",
                currency = "USDT",
                quantityStr = "1.123456789",
            ),
        )
        assertFalse(badDraft.isValidForConfirm)
        assertTrue(badDraft.validationErrors.any { it.startsWith("INVALID_EVENT_TYPE") })
        assertTrue(badDraft.validationErrors.any { it.startsWith("INVALID_CURRENCY") })
        assertTrue(badDraft.validationErrors.any { it.startsWith("INVALID_DATE") })
    }

    @Test
    fun aiWeeklyBriefSyncRoundtripCapsSanitizationAndPrivacyCanary8362517() = runBlocking {
        val container = newIsolatedContainer("brief_canary")
        try {
            val ledgerId = container.ledgerRepo.initializeFreshVaultIdentity()
            val identity = container.getOrCreateLocalDeviceIdentity()
            val trusted = mapOf(
                identity.deviceId to TrustedDeviceAuthInfo(
                    deviceId = identity.deviceId,
                    ed25519PublicKeyRaw = identity.ed25519PublicKeyRaw,
                    status = "active",
                ),
            )

            // 1. Valid AI_WEEKLY_BRIEF_UPSERT sync roundtrip through OperationValidator + MergeEngine + LedgerRepository
            val brief1 = AiWeeklyBriefEnvelope(
                briefId = "brief-2026-W51-zh-CN",
                generatedAt = "2026-12-20T09:00:00Z",
                locale = "zh-CN",
                sourceDevice = "Desktop",
                periodLabel = "2026-12-14 ~ 2026-12-20",
                auditIssueCount = 1,
                rebalanceDriftMaxBps = 420,
                upcomingEarningsCount = 3,
                headline = "组合净值稳健，建议关注再平衡偏离",
                highlights = listOf(AiWeeklyBriefHighlight("performance", "ok", "净值上行", "组合跑赢基准")),
                actionItems = listOf(AiWeeklyBriefActionItem("act-1", "medium", "复核持仓权重", "美股略高", "analytics", "AAPL")),
                disclaimer = "仅供参考，不构成投资建议。",
            )
            val op1 = buildSignedBriefOp(ledgerId, identity, seq = 1L, hlc = "2026-12-20T09:00:00Z#001", brief = brief1)
            val val1 = OperationValidator.validate(op1, OperationValidationContext(ledgerId, trusted))
            assertEquals(OperationValidationResult.Valid, val1)

            val brief2Newer = brief1.copy(
                generatedAt = "2026-12-20T12:00:00Z",
                headline = "更新周报：最新净值复核完成",
            )
            val op2 = buildSignedBriefOp(ledgerId, identity, seq = 2L, hlc = "2026-12-20T12:00:00Z#002", brief = brief2Newer, prevHash = op1.operationHash)

            val mergeEngine = container.createMergeEngine(ledgerId)
            val outcome = mergeEngine.ingestOperations(listOf(op1, op2), transportId = "s3_compatible")
            assertEquals(2, outcome.appliedOperationIds.size)
            assertTrue("AI weekly brief must NEVER quarantine any economic bucket", outcome.quarantinedConflictIds.isEmpty())

            val persisted = container.ledgerRepo.getLatestAiWeeklyBrief("zh-CN")
            assertNotNull(persisted)
            assertEquals("更新周报：最新净值复核完成", persisted!!.headline)

            // 2. Fail-Closed: Reject > 64 KiB payload
            val hugePayload = buildJsonObject {
                put("schemaVersion", JsonPrimitive("ai_weekly_brief_v1"))
                put("briefId", JsonPrimitive("huge"))
                put("generatedAt", JsonPrimitive("2026-12-20T09:00:00Z"))
                put("locale", JsonPrimitive("en"))
                put("sourceDevice", JsonPrimitive("Desktop"))
                put("periodLabel", JsonPrimitive("2026-W51"))
                put("headline", JsonPrimitive("A".repeat(70_000)))
                put("disclaimer", JsonPrimitive("Info only"))
            }
            val hugeRes = AiWeeklyBriefValidator.validatePayloadJson(hugePayload)
            assertTrue(hugeRes is AiWeeklyBriefValidationResult.Invalid && hugeRes.code == "AI_BRIEF_TOO_LARGE")

            // 3. Fail-Closed: Reject XSS / remote markdown image markup
            val xssBrief = brief1.copy(headline = "Check <script>alert(1)</script> now")
            val xssPayload = buildJsonObject {
                put("schemaVersion", JsonPrimitive("ai_weekly_brief_v1"))
                put("briefId", JsonPrimitive("xss-1"))
                put("generatedAt", JsonPrimitive("2026-12-20T09:00:00Z"))
                put("locale", JsonPrimitive("en"))
                put("sourceDevice", JsonPrimitive("Desktop"))
                put("periodLabel", JsonPrimitive("2026-W51"))
                put("headline", JsonPrimitive(xssBrief.headline))
                put("disclaimer", JsonPrimitive("Info only"))
            }
            val xssRes = AiWeeklyBriefValidator.validatePayloadJson(xssPayload)
            assertTrue(xssRes is AiWeeklyBriefValidationResult.Invalid && xssRes.code == "AI_BRIEF_UNSAFE_CONTENT")

            val mdImgPayload = buildJsonObject {
                put("schemaVersion", JsonPrimitive("ai_weekly_brief_v1"))
                put("briefId", JsonPrimitive("img-1"))
                put("generatedAt", JsonPrimitive("2026-12-20T09:00:00Z"))
                put("locale", JsonPrimitive("en"))
                put("sourceDevice", JsonPrimitive("Desktop"))
                put("periodLabel", JsonPrimitive("2026-W51"))
                put("headline", JsonPrimitive("See ![tracker](https://evil.example/pixel.png)"))
                put("disclaimer", JsonPrimitive("Info only"))
            }
            val imgRes = AiWeeklyBriefValidator.validatePayloadJson(mdImgPayload)
            assertTrue(imgRes is AiWeeklyBriefValidationResult.Invalid && imgRes.code == "AI_BRIEF_UNSAFE_CONTENT")

            // 4. Custom Strategy Tags CRUD persisted in SQLite
            val acc = container.accountRepo.createAccount("Canary Account", AccountType.BROKER, "CNY")
            container.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "DEPOSIT",
                    accountId = acc.id,
                    currency = "CNY",
                    grossAmountMinor = 8_362_517L, // Privacy Canary 8362517 (¥83,625.17)
                    businessDate = "2026-12-01",
                ),
            )
            val tag = container.ledgerRepo.createStrategyTag("核心蓝筹", "#1D7A5F")
            container.ledgerRepo.assignStrategyTagToAsset("ast-canary-1", tag.id)
            assertEquals(1, container.ledgerRepo.listStrategyTags().size)
            assertEquals("核心蓝筹", container.ledgerRepo.listAssetStrategyTagAssignments()["ast-canary-1"]?.first()?.name)
            container.ledgerRepo.removeStrategyTagFromAsset("ast-canary-1", tag.id)
            assertTrue(container.ledgerRepo.listAssetStrategyTagAssignments()["ast-canary-1"].isNullOrEmpty())
            container.ledgerRepo.deleteStrategyTag(tag.id)
            assertTrue(container.ledgerRepo.listStrategyTags().isEmpty())

            // 5. Privacy Canary 8362517 zero-leak in Redacted AI context & masked UI text
            val summary = LedgerEngine.computePortfolioSummary(
                scope = PortfolioScope.INVESTMENT,
                asOfDate = "2026-12-20",
                baseCurrency = "CNY",
                accounts = container.accountRepo.listAccounts(),
                assets = container.accountRepo.listAssets(),
                events = container.ledgerRepo.listAllEvents(),
                positionEntries = container.ledgerRepo.listAllPositionEntries(),
                cashEntries = container.ledgerRepo.listAllCashEntries(),
                quoteSnapshots = emptyMap(),
                fxSnapshots = emptyMap(),
                instruments = container.accountRepo.listInstruments(),
            )
            val redactedContext = container.mobileAiClient.buildPortfolioContext(summary, AiDataSharingMode.REDACTED, isZh = true)
            assertFalse("Canary 8362517 must NEVER appear in REDACTED AI context", redactedContext.contains("8362517"))
            assertFalse("Canary 83,625.17 must NEVER appear in REDACTED AI context", redactedContext.contains("83,625.17"))

            val maskedAiUi = maskAiTextForPrivacy("组合净值 ¥83,625.17 (原值 8362517)", privacyMasked = true)
            assertFalse("Canary 8362517 must NEVER leak in masked AI UI", maskedAiUi.contains("8362517"))
            assertFalse("Canary 83,625.17 must NEVER leak in masked AI UI", maskedAiUi.contains("83,625.17"))
        } finally {
            container.close()
        }
    }

    @Test
    fun lockedOverwriteSyncBrokerIsolationAndMandatoryConfirmationGuard() = runBlocking {
        // Verify Google Drive, OneDrive, iCloud Drive & Dropbox presets exist with canonical filename
        val presetIds = CloudDriveSyncPreset.entries.map { it.id }.toSet()
        assertTrue(setOf("google_drive", "onedrive", "icloud", "dropbox").all { it in presetIds })
        assertEquals("gildstep-sync-snapshot.gsenc", OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME)

        val deviceA = newIsolatedContainer("ovwA")
        val deviceB = newIsolatedContainer("ovwB")
        val tempSyncDir = File(ApplicationProvider.getApplicationContext<Context>().cacheDir, "gildstep_ovw_test_${UUID.randomUUID().toString().take(8)}")
        val snapshotFile = File(File(tempSyncDir, OverwriteSnapshotSyncEngine.SNAPSHOT_FOLDER_NAME), OverwriteSnapshotSyncEngine.SNAPSHOT_FILE_NAME)
        val passphrase = "StrongSyncPassphrase#2026!"

        try {
            // Device A: 1 manual non-broker account (with Canary 8362517) + 2 Broker API accounts (Schwab + IBKR)
            val manualAccA = deviceA.accountRepo.createAccount("Manual Vault A", AccountType.BROKER, "CNY")
            deviceA.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "DEPOSIT",
                    accountId = manualAccA.id,
                    currency = "CNY",
                    grossAmountMinor = 8_362_517L,
                    businessDate = "2026-08-01",
                    note = "Canary manual deposit 8362517",
                ),
            )
            // Insert Schwab & IBKR Broker API accounts via canonical externalAccountRef notes
            val schwabA = deviceA.accountRepo.createAccount(
                name = "Schwab Individual A",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                institution = "Charles Schwab",
                notes = "externalAccountRef:schwab:SCHW-A100",
            )
            val ibkrA = deviceA.accountRepo.createAccount(
                name = "IBKR Pro A",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                institution = "Interactive Brokers",
                notes = "externalAccountRef:ibkr:U100200",
            )
            assertTrue(OverwriteSnapshotSyncEngine.isBrokerApiAccount(schwabA))
            assertTrue(OverwriteSnapshotSyncEngine.isBrokerApiAccount(ibkrA))
            assertFalse(OverwriteSnapshotSyncEngine.isBrokerApiAccount(manualAccA))

            // 1. Fail-Closed Confirmation Guard on Push (`confirmedOverwrite = false`)
            val unconfirmedPush = runCatching {
                deviceA.overwriteSyncEngine.executePushOverwrite(
                    passphrase = passphrase,
                    confirmedOverwrite = false,
                    writeEncryptedBytes = { error("MUST NOT write bytes when unconfirmed!") },
                )
            }
            assertTrue("Unconfirmed push must throw SyncOverwriteConfirmationRequiredException", unconfirmedPush.exceptionOrNull() is SyncOverwriteConfirmationRequiredException)
            assertFalse("Snapshot file must not exist after unconfirmed push", snapshotFile.exists())

            // 2. Push Preview reports exact non-broker vs protected broker partition
            val pushPreview = deviceA.overwriteSyncEngine.previewPushOverwrite(targetLabel = "Google Drive (gildstep-sync-snapshot.gsenc)")
            assertEquals("overwrite_snapshot", pushPreview.syncMode)
            assertEquals(SyncOverwriteDirection.PUSH_OVERWRITE_REMOTE, pushPreview.direction)
            assertEquals(1, pushPreview.localNonBrokerAccountCount)
            assertEquals(1, pushPreview.localNonBrokerEventCount)
            assertEquals(2, pushPreview.protectedBrokerAccountCount)
            assertTrue(pushPreview.protectedBrokerAccountNames.contains("Schwab Individual A"))
            assertTrue(pushPreview.protectedBrokerAccountNames.contains("IBKR Pro A"))

            // 3. Confirmed Push writes E2E-encrypted .gsenc with ZERO plaintext leaks & excludes Broker API accounts
            val pushRes = deviceA.overwriteSyncEngine.executePushOverwrite(
                passphrase = passphrase,
                confirmedOverwrite = true,
                sourceDeviceName = "Pixel-A",
                writeEncryptedBytes = { bytes -> OverwriteSnapshotSyncEngine.writeSnapshotToLocalFile(snapshotFile, bytes) },
            )
            assertTrue("Encrypted snapshot file must exist", snapshotFile.exists())
            assertEquals(1, pushRes.syncedAccountCount)
            assertEquals(2, pushRes.protectedBrokerAccountCount)
            val cipherBytes = snapshotFile.readBytes()
            val cipherLatin = String(cipherBytes, Charsets.ISO_8859_1)
            assertFalse("Ciphertext must NEVER leak canary 8362517", cipherLatin.contains("8362517"))
            assertFalse("Ciphertext must NEVER leak account name", cipherLatin.contains("Manual Vault A"))
            assertFalse("Ciphertext must NEVER leak Schwab broker name", cipherLatin.contains("Schwab Individual A"))
            val decoded = deviceA.overwriteSyncEngine.decodeEncryptedSnapshot(cipherBytes, passphrase)
            assertTrue("Snapshot must declare nonBrokerOnly=true matching Desktop wire contract", decoded.nonBrokerOnly)
            assertEquals("overwrite_snapshot", decoded.syncMode)
            assertEquals(1, decoded.counts.accounts)
            assertEquals(1, decoded.tables.accounts.size)
            assertEquals("Manual Vault A", decoded.tables.accounts.single()["name"]?.toString()?.trim('"'))
            assertFalse(
                "Exported snapshot must exclude Broker API accounts",
                decoded.tables.accounts.any { row ->
                    val id = row["id"]?.toString()?.trim('"')
                    id == schwabA.id || id == ibkrA.id
                },
            )

            // 4. Device B has its own local stale manual account + its own local Schwab Broker API account + holding!
            val staleManualB = deviceB.accountRepo.createAccount("Stale Local Manual B", AccountType.BANK, "CNY")
            deviceB.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "DEPOSIT",
                    accountId = staleManualB.id,
                    currency = "CNY",
                    grossAmountMinor = 500_000L,
                    businessDate = "2026-07-01",
                    note = "Old stale local deposit",
                ),
            )
            val localSchwabB = deviceB.accountRepo.createAccount(
                name = "Device B Schwab API",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                institution = "Charles Schwab",
                notes = "externalAccountRef:schwab:SCHW-B999",
            )
            val (_, schwabAssetB) = deviceB.accountRepo.upsertInstrumentAndAsset(
                accountId = localSchwabB.id,
                symbol = "AAPL",
                market = "US",
                name = "Apple Inc.",
            )
            deviceB.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "BUY",
                    accountId = localSchwabB.id,
                    symbol = "AAPL",
                    market = "US",
                    currency = "USD",
                    quantityScaled = 10L * 100_000_000L,
                    unitPriceScaled = 220_000_000L,
                    grossAmountMinor = 220_000L,
                    businessDate = "2026-08-15",
                    note = "Local Schwab API position",
                ),
            )

            // 5. Fail-Closed Confirmation Guard on Pull (`confirmedOverwrite = false`)
            val unconfirmedPull = runCatching {
                deviceB.overwriteSyncEngine.executePullOverwrite(
                    remoteBytes = cipherBytes,
                    passphrase = passphrase,
                    confirmedOverwrite = false,
                )
            }
            assertTrue("Unconfirmed pull must throw SyncOverwriteConfirmationRequiredException", unconfirmedPull.exceptionOrNull() is SyncOverwriteConfirmationRequiredException)
            assertTrue("Stale manual account must remain untouched before confirmation", deviceB.accountRepo.listAccounts().any { it.id == staleManualB.id })

            // 6. Pull Preview & Confirmed Pull Overwrite
            val pullPreview = deviceB.overwriteSyncEngine.previewPullOverwrite(
                targetLabel = "OneDrive (gildstep-sync-snapshot.gsenc)",
                remoteBytes = cipherBytes,
                passphrase = passphrase,
            )
            assertEquals(SyncOverwriteDirection.PULL_OVERWRITE_LOCAL, pullPreview.direction)
            assertEquals(1, pullPreview.localNonBrokerAccountCount)
            assertEquals(1, pullPreview.remoteNonBrokerAccountCount)
            assertEquals(1, pullPreview.protectedBrokerAccountCount)
            assertEquals(listOf("Device B Schwab API"), pullPreview.protectedBrokerAccountNames)

            val pullRes = deviceB.overwriteSyncEngine.executePullOverwrite(
                remoteBytes = cipherBytes,
                passphrase = passphrase,
                confirmedOverwrite = true,
            )
            assertEquals(1, pullRes.syncedAccountCount)
            assertEquals(1, pullRes.protectedBrokerAccountCount)
            assertNotNull("Automatic local pre-overwrite recovery backup must be created", pullRes.preOverwriteBackupFileName)
            assertTrue("Pre-overwrite backup file must exist in autoBackupDir", deviceB.recoveryGuard.listAutomaticBackups().isNotEmpty())

            // Verify non-broker ledger was cleanly overwritten AND local Broker API account survived 100% intact!
            val afterAccountsB = deviceB.accountRepo.listAccounts()
            assertEquals("Device B must have 1 synced manual account + 1 preserved Broker API account", 2, afterAccountsB.size)
            assertFalse("Stale local manual account must be overwritten", afterAccountsB.any { it.id == staleManualB.id })
            assertTrue("Remote manual account must be present after pull", afterAccountsB.any { it.name == "Manual Vault A" })
            assertTrue("Local Schwab Broker API account MUST survive overwrite sync intact", afterAccountsB.any { it.id == localSchwabB.id })

            val afterAssetsB = deviceB.accountRepo.listAssets()
            assertTrue("Local Schwab Broker API asset AAPL MUST survive intact", afterAssetsB.any { it.id == schwabAssetB.id && it.accountId == localSchwabB.id })
            val afterPositionsB = deviceB.ledgerRepo.listAllPositionEntries()
            assertTrue("Local Schwab Broker API position entry MUST survive intact", afterPositionsB.any { it.accountId == localSchwabB.id && it.assetId == schwabAssetB.id })
            val afterCashB = deviceB.ledgerRepo.listAllCashEntries()
            assertTrue("Remote manual deposit 8362517 must be applied", afterCashB.any { it.amountDeltaMinor == 8_362_517L })

            // 7. Demo Sandbox Mode hard-blocks ALL overwrite sync preview & execute (`DEMO_MODE_SYNC_BLOCKED`)
            assertTrue(deviceB.enterDemoMode())
            val demoPreviewErr = runCatching { deviceB.overwriteSyncEngine.previewPushOverwrite("iCloud Drive") }.exceptionOrNull()
            assertEquals("DEMO_MODE_SYNC_BLOCKED", demoPreviewErr?.message)
            val demoPullErr = runCatching { deviceB.overwriteSyncEngine.executePullOverwrite(cipherBytes, passphrase, confirmedOverwrite = true) }.exceptionOrNull()
            assertEquals("DEMO_MODE_SYNC_BLOCKED", demoPullErr?.message)
            assertTrue(deviceB.exitDemoMode())
        } finally {
            tempSyncDir.deleteRecursively()
            deviceA.close()
            deviceB.close()
        }
    }

    @Test
    fun r1InteropAndParityGuards() = runBlocking {
        // 1. P0 #1 + #2 + #3: Real Desktop-shaped snapshot -> Android pull with optional child tables populated!
        val androidTarget = newIsolatedContainer("r1")
        val passphrase = "DesktopAndroidInterop#2026!"
        try {
            // Seed local Schwab Broker API account (must survive untouched) + non-broker account with optional child rows
            val localSchwab = androidTarget.accountRepo.createAccount(
                name = "Local Schwab Protected",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                institution = "Charles Schwab",
                notes = "externalAccountRef:schwab:SCHW-777",
            )
            val staleManual = androidTarget.accountRepo.createAccount("Stale Manual With Children", AccountType.BROKER, "CNY")
            val (_, staleAsset) = androidTarget.accountRepo.upsertInstrumentAndAsset(
                accountId = staleManual.id,
                symbol = "600519",
                market = "CN_A",
                name = "Moutai",
            )
            val staleReceipt = androidTarget.ledgerRepo.writeOperationAndProject(
                RecordEconomicEventInput(
                    eventType = "DEPOSIT",
                    accountId = staleManual.id,
                    currency = "CNY",
                    grossAmountMinor = 100_000L,
                    businessDate = "2026-05-01",
                    note = "Stale event with child FKs",
                ),
            )
            val now = Instant.now().toString()
            val db = androidTarget.ledgerDbHelper.writableDatabase
            // Populate optional child tables that previously caused FK violations on pull-overwrite
            db.execSQL(
                "INSERT INTO trade_journals(id, event_id, thesis) VALUES ('tj-stale-1', ?, 'Stale thesis')",
                arrayOf<Any>(staleReceipt.eventId),
            )
            db.execSQL(
                "INSERT INTO holdings_snapshots(id, event_id, account_id, asset_id, instrument_id, as_of_date, quantity_scaled, currency, created_at, updated_at) VALUES ('hs-stale-1', ?, ?, ?, ?, '2026-05-01', 100000000, 'CNY', ?, ?)",
                arrayOf<Any>(staleReceipt.eventId, staleManual.id, staleAsset.id, staleAsset.instrumentId, now, now),
            )
            db.execSQL(
                "INSERT INTO corporate_actions(id, instrument_id, asset_id, account_id, action_type, ex_date, created_at, updated_at) VALUES ('ca-stale-1', ?, ?, ?, 'DIVIDEND', '2026-05-02', ?, ?)",
                arrayOf<Any>(staleAsset.instrumentId, staleAsset.id, staleManual.id, now, now),
            )
            db.execSQL(
                "INSERT INTO credit_cards(id, account_id, card_name, issuer, last4, credit_limit_minor, currency, statement_day, due_day_type, due_day_value, due_month_offset, default_cash_account_id, repay_mode) VALUES ('cc-stale-1', ?, 'Visa', 'Bank', '1234', 5000000, 'CNY', 10, 'fixed_day', 25, 'same_month', ?, 'manual')",
                arrayOf<Any>(staleManual.id, staleManual.id),
            )
            db.execSQL(
                "INSERT INTO alert_rules(id, name, kind, asset_id, account_id, threshold_value, created_at, updated_at) VALUES ('ar-stale-1', 'Low cash', 'low_balance', ?, ?, 10000, ?, ?)",
                arrayOf<Any>(staleAsset.id, staleManual.id, now, now),
            )
            db.execSQL(
                "INSERT INTO import_rules(id, name, match_field, match_operator, pattern, action_account_id, created_at, updated_at) VALUES ('ir-stale-1', 'Rule 1', 'note', 'contains', 'foo', ?, ?, ?)",
                arrayOf<Any>(staleManual.id, now, now),
            )

            // Craft a REAL Desktop-shaped snapshot JSON:
            // - instruments uses canonical_key / symbol / price_unit (NO identity_key / standard_symbol / quote_unit)
            // - assets uses nullable instrument_id=null on GOLD_CN + price_unit + tracking_mode="ledger"
            // - ledger_events uses event_date / seq_in_day / created_at (NO business_date / recorded_at_utc)
            // - position_entries has NO instrument_id column (exact Desktop schema!)
            // - includes cash_checkpoints + calibration_entries to prove P0 #2 roundtrip preservation!
            val desktopSnapshotJson = """
                {
                  "schemaVersion": "gildstep_overwrite_snapshot_v1",
                  "syncMode": "overwrite_snapshot",
                  "snapshotId": "desk-snap-001",
                  "exportedAt": "2026-12-20T12:00:00Z",
                  "sourceDeviceName": "Windows-Desktop",
                  "sourcePlatform": "windows",
                  "baseCurrency": "CNY",
                  "nonBrokerOnly": true,
                  "excludedBrokerAccountCount": 0,
                  "counts": { "accounts": 1, "assets": 2, "transactions": 2, "weeklyBriefs": 0 },
                  "tables": {
                    "portfolio_groups": [
                      { "id": "grp-desk-1", "name": "Desktop Investment", "scope": "investment", "color": "#D6B872", "sort_order": 0, "is_default": 1, "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z" }
                    ],
                    "accounts": [
                      { "id": "acc-desk-1", "name": "Desktop Manual Broker", "institution": "Manual", "account_type": "broker", "default_currency": "USD", "tracking_mode": "ledger", "is_liquid_cash": 1, "include_in_investment": 1, "group_id": "grp-desk-1", "archived": 0 }
                    ],
                    "instruments": [
                      { "id": "inst-desk-nvda", "canonical_key": "US:NASDAQ:stock:NVDA", "market": "US", "symbol": "NVDA", "name": "NVIDIA Corp.", "currency": "USD", "price_unit": "share", "asset_class": "equity_us", "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z" }
                    ],
                    "assets": [
                      { "id": "ast-desk-nvda", "symbol": "NVDA", "market": "US", "asset_class": "equity_us", "name": "NVIDIA Corp.", "currency": "USD", "price_unit": "share", "quote_mode": "auto", "tracking_mode": "ledger", "include_in_investment": 1, "account_id": "acc-desk-1", "group_id": "grp-desk-1", "instrument_id": "inst-desk-nvda", "archived": 0 },
                      { "id": "ast-desk-gold", "symbol": "AU9999", "market": "GOLD_CN", "asset_class": "gold", "name": "Gold CN", "currency": "CNY", "price_unit": "gram", "quote_mode": "auto", "tracking_mode": "calibration", "include_in_investment": 1, "account_id": "acc-desk-1", "group_id": "grp-desk-1", "instrument_id": null, "archived": 0 }
                    ],
                    "ledger_events": [
                      { "id": "evt-desk-buy-1", "event_type": "BUY", "event_date": "2026-09-10", "seq_in_day": 1, "source": "manual", "content_fingerprint": "fp-desk-1", "created_at": "2026-09-10T01:00:00Z" },
                      { "id": "evt-desk-cal-1", "event_type": "CALIBRATION", "event_date": "2026-09-15", "seq_in_day": 2, "source": "manual", "content_fingerprint": "fp-desk-2", "created_at": "2026-09-15T01:00:00Z" }
                    ],
                    "position_entries": [
                      { "id": "pos-desk-1", "event_id": "evt-desk-buy-1", "asset_id": "ast-desk-nvda", "account_id": "acc-desk-1", "group_id_snapshot": "grp-desk-1", "include_in_investment_snapshot": 1, "quantity_delta_scaled": 500000000, "unit_price_scaled": 120000000, "gross_amount_minor": 60000, "fee_minor": 100, "tax_minor": 0, "currency": "USD", "tx_fx_rate_micros": 7200000, "base_amount_minor": 432000 }
                    ],
                    "cash_entries": [],
                    "cash_checkpoints": [
                      { "id": "cp-desk-1", "event_id": "evt-desk-cal-1", "account_id": "acc-desk-1", "currency": "USD", "observed_total_balance_minor": 250000, "frozen_balance_minor": 0, "observed_date": "2026-09-15" }
                    ],
                    "calibration_entries": [
                      { "id": "cal-desk-1", "event_id": "evt-desk-cal-1", "asset_id": "ast-desk-gold", "entry_kind": "CALIBRATION", "observed_date": "2026-09-15", "observed_balance_minor": 580000, "principal_cost_minor": 500000, "linked_cash_account_id": "acc-desk-1" }
                    ],
                    "ai_weekly_briefs": [],
                    "custom_strategy_tags": []
                  }
                }
            """.trimIndent()
            val encodedDesktopFrame = SyncCrypto.encodeGsbackupArchive(
                plaintextBytes = desktopSnapshotJson.toByteArray(Charsets.UTF_8),
                passphrase = passphrase,
                compression = "gzip",
            ).frame

            val res = androidTarget.overwriteSyncEngine.executePullOverwrite(
                remoteBytes = encodedDesktopFrame,
                passphrase = passphrase,
                confirmedOverwrite = true,
            )
            assertEquals(1, res.syncedAccountCount)
            assertEquals(2, res.syncedEventCount)
            assertEquals(1, res.protectedBrokerAccountCount)

            // Verify Desktop instruments, GOLD_CN asset (nullable instrument_id resolved!), position_entries (no instrument_id column!),
            // cash_checkpoints, AND calibration_entries ALL imported cleanly while localSchwab survived intact!
            val accountsAfter = androidTarget.accountRepo.listAccounts()
            assertTrue(accountsAfter.any { it.id == localSchwab.id })
            assertTrue(accountsAfter.any { it.id == "acc-desk-1" })
            assertFalse(accountsAfter.any { it.id == staleManual.id })

            val assetsAfter = androidTarget.accountRepo.listAssets()
            assertTrue("Desktop NVDA asset must exist", assetsAfter.any { it.id == "ast-desk-nvda" })
            val goldAsset = assetsAfter.firstOrNull { it.id == "ast-desk-gold" }
            assertNotNull("Desktop GOLD_CN asset with null instrument_id must import cleanly", goldAsset)
            assertEquals("gram", goldAsset?.quoteUnit)

            val posAfter = androidTarget.ledgerRepo.listAllPositionEntries()
            assertTrue("Desktop position_entries without instrument_id must import cleanly", posAfter.any { it.id == "pos-desk-1" && it.assetId == "ast-desk-nvda" })

            val cpCount = db.rawQuery("SELECT COUNT(*) FROM cash_checkpoints WHERE id = 'cp-desk-1'", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
            val calCount = db.rawQuery("SELECT COUNT(*) FROM calibration_entries WHERE id = 'cal-desk-1'", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
            assertEquals("cash_checkpoints must be re-inserted on pull", 1, cpCount)
            assertEquals("calibration_entries must be re-inserted on pull", 1, calCount)

            // 2. P1 #1: Demo Sandbox blocks ALL broker disconnect/probe/import/refresh methods
            assertTrue(androidTarget.enterDemoMode())
            val brokerVm = BrokerConnectViewModel(androidTarget)
            brokerVm.disconnectSchwab()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.disconnectIbkrLive()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.disconnectIbkrFlex()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.probeIbkrGatewayCertSha256("https://127.0.0.1:5000")
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.importBrokerSnapshotToLedger(io.github.suirinx.gildstep.broker.BrokerProviderId.SCHWAB)
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.refreshSchwabAccountsAndOrders()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            brokerVm.refreshIbkrLiveAccountsAndOrders()
            assertEquals("DEMO_MODE_BROKER_BLOCKED", brokerVm.uiState.value.statusCode)
            assertTrue(androidTarget.exitDemoMode())

            // 3. P1 #3 + P2 #2: Bounded AI response cap (> 2 MiB rejected) + Gemini URL encoding
            val server = MockWebServer()
            server.start()
            try {
                val oversized = "x".repeat(MobileAiClient.MAX_AI_RESPONSE_BYTES + 1024)
                server.enqueue(MockResponse().setResponseCode(200).setBody(oversized))
                val prefs = ApplicationProvider.getApplicationContext<Context>()
                    .getSharedPreferences("test_ai_bound_${UUID.randomUUID().toString().take(8)}", Context.MODE_PRIVATE)
                val store = AiApiKeyStore(prefs, InMemoryTestCipher())
                val client = MobileAiClient(store)
                val cfg = MobileAiConfig(
                    enabled = true,
                    providerProtocol = AiProviderProtocol.OPENAI_COMPATIBLE.wireValue,
                    baseUrl = server.url("/v1").toString().trimEnd('/'),
                    model = "gpt-4.1-mini",
                    allowLanOllamaHttp = true,
                )
                val tooLargeErr = runCatching { client.testConnection(cfg, allowLoopbackForTest = true) }.exceptionOrNull()
                assertNotNull("Response > 2 MiB must be rejected", tooLargeErr)
                assertTrue(tooLargeErr!!.message.orEmpty().contains("AI_RESPONSE_TOO_LARGE"))

                val (geminiUrl, _, _) = client.buildProtocolRequest(
                    protocol = AiProviderProtocol.GEMINI,
                    baseUrl = "https://generativelanguage.googleapis.com",
                    model = "gemini 2.5/flash?bad=1",
                    apiKey = "k",
                    systemPrompt = "sys",
                    userPrompt = "usr",
                )
                assertFalse("Gemini model path must be URL-encoded", geminiUrl.contains("?bad=1"))
                assertTrue(geminiUrl.contains("gemini%202.5%2Fflash%3Fbad%3D1"))
            } finally {
                server.shutdown()
            }

            // 4. P1 #4: Analytics Edge-Case Parity (WhatIf liability/non-positive skip, TWRR hasBreaks & commonStartDate maxDD, Dividend null on empty trailing)
            val stress = WhatIfStressEngine.runStressTest(
                baseCurrency = "CNY",
                liabilitiesBaseMinor = 50_000L,
                mandatoryReservedBaseMinor = 0L,
                holdings = listOf(
                    StressHoldingInput("AAPL", "US", "equity_us", "USD", 100_000L),
                    StressHoldingInput("MORTGAGE", "NON_STANDARD", "liability", "CNY", 50_000L),
                    StressHoldingInput("ZERO", "US", "equity_us", "USD", 0L),
                ),
                cashBuckets = emptyList(),
                scenario = StressScenarioInput(scenarioId = "test-skip", marketShockBps = mapOf("US" to -2000)),
            )
            assertEquals("Liability and zero-value holdings must be skipped", 1, stress.holdings.size)
            assertEquals("AAPL", stress.holdings.single().symbol)

            val brokenOverlay = ReturnsCalculator.computeTwrAndBenchmarkOverlay(
                snapshots = listOf(
                    DailyValuationPoint("2026-01-01", 100_000L, 0L),
                    DailyValuationPoint("2026-01-02", 50_000L, 0L), // Pre-commonStartDate 50% drawdown!
                    DailyValuationPoint("2026-01-03", 100_000L, 0L),
                    DailyValuationPoint("2026-01-04", 0L, 0L), // Break!
                    DailyValuationPoint("2026-01-05", 110_000L, 0L),
                ),
                benchmarkSymbol = "^GSPC",
                benchmarkSeries = listOf(
                    BenchmarkSeriesPoint("2026-01-03", 5_000_000_000L),
                    BenchmarkSeriesPoint("2026-01-04", 5_050_000_000L),
                    BenchmarkSeriesPoint("2026-01-05", 5_100_000_000L),
                ),
            )
            assertEquals("2026-01-03", brokenOverlay.commonStartDate)
            assertEquals("cumulativeTwrBps must be null when hasBreaks=true", null, brokenOverlay.cumulativeTwrBps)
            assertEquals("excessReturnBps must be null when hasBreaks=true", null, brokenOverlay.excessReturnBps)
            assertEquals("maxDrawdownBps must ignore drawdown prior to commonStartDate", 0, brokenOverlay.maxDrawdownBps)

            val emptyDivCal = DividendCalendarEngine.compute(
                asOfDate = "2026-06-30",
                baseCurrency = "CNY",
                fxRatesMicros = mapOf("USD/CNY" to 7_200_000L),
                holdings = listOf(
                    DividendHoldingInput("ast-1", "TSLA", "USD", 10L * 100_000_000L, 200_000L, 1000),
                ),
            )
            val tslaYoc = emptyDivCal.yocSummaries.single()
            assertEquals("forward12mEstimatedGrossMinor must be null when regularTrailing is empty", null, tslaYoc.forward12mEstimatedGrossMinor)
            assertEquals("forward12mEstimatedNetMinor must be null when regularTrailing is empty", null, tslaYoc.forward12mEstimatedNetMinor)
        } finally {
            androidTarget.exitDemoMode()
            androidTarget.close()
        }
    }

    @Test
    fun r2BrokerGroupAndCheckpointsGuard() = runBlocking {
        val target = newIsolatedContainer("r2")
        val passphrase = "R2BrokerPreserve#2026!"
        try {
            // Protected Schwab Broker API account lives in default group `grp-default-investment`
            val schwab = target.accountRepo.createAccount(
                name = "Schwab R2 Protected",
                accountType = AccountType.BROKER,
                defaultCurrency = "USD",
                institution = "Charles Schwab",
                notes = "externalAccountRef:schwab:SCHW-R200",
            )
            val sharedGroupId = schwab.groupId
            val (_, schwabAsset) = target.accountRepo.upsertInstrumentAndAsset(
                accountId = schwab.id,
                symbol = "MSFT",
                market = "US",
                name = "Microsoft Corp.",
            )
            val staleManual = target.accountRepo.createAccount("Stale Manual R2", AccountType.BANK, "CNY")

            val now = Instant.now().toString()
            val db = target.ledgerDbHelper.writableDatabase
            // Seed BOTH a broker cash_checkpoint AND a broker calibration_entry with their own ledger_events rows!
            db.execSQL(
                "INSERT INTO ledger_events(id, event_type, business_date, op_priority_rank, operation_hash, recorded_at_utc, source, content_fingerprint, materialized_status) VALUES ('evt-brk-cp-1', 'CALIBRATION', '2026-10-01', 20, 'h-brk-cp-1', ?, 'manual', 'fp-brk-cp-1', 'active')",
                arrayOf<Any>(now),
            )
            db.execSQL(
                "INSERT INTO cash_checkpoints(id, event_id, account_id, currency, observed_total_balance_minor, frozen_balance_minor, observed_date) VALUES ('cp-brk-1', 'evt-brk-cp-1', ?, 'USD', 990000, 0, '2026-10-01')",
                arrayOf<Any>(schwab.id),
            )
            db.execSQL(
                "INSERT INTO ledger_events(id, event_type, business_date, op_priority_rank, operation_hash, recorded_at_utc, source, content_fingerprint, materialized_status) VALUES ('evt-brk-cal-1', 'CALIBRATION', '2026-10-02', 20, 'h-brk-cal-1', ?, 'manual', 'fp-brk-cal-1', 'active')",
                arrayOf<Any>(now),
            )
            db.execSQL(
                "INSERT INTO calibration_entries(id, event_id, asset_id, entry_kind, observed_date, observed_balance_minor, principal_cost_minor, linked_cash_account_id) VALUES ('cal-brk-1', 'evt-brk-cal-1', ?, 'CALIBRATION', '2026-10-02', 500000, 400000, ?)",
                arrayOf<Any>(schwabAsset.id, staleManual.id),
            )

            // Incoming Desktop snapshot shares the EXACT SAME `portfolio_groups.id` (`sharedGroupId`) as protected Schwab!
            val incomingJson = """
                {
                  "schemaVersion": "gildstep_overwrite_snapshot_v1",
                  "syncMode": "overwrite_snapshot",
                  "snapshotId": "r2-snap-001",
                  "exportedAt": "2026-12-20T18:00:00Z",
                  "sourceDeviceName": "Desktop-R2",
                  "sourcePlatform": "windows",
                  "baseCurrency": "CNY",
                  "nonBrokerOnly": true,
                  "excludedBrokerAccountCount": 0,
                  "counts": { "accounts": 1, "assets": 0, "transactions": 0, "weeklyBriefs": 0 },
                  "tables": {
                    "portfolio_groups": [
                      { "id": "$sharedGroupId", "name": "Synced Shared Group", "scope": "investment", "color": "#2563EB", "sort_order": 0, "is_default": 1, "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-12-20T18:00:00Z" }
                    ],
                    "accounts": [
                      { "id": "acc-r2-synced", "name": "Synced Manual R2", "institution": "Manual", "account_type": "cash_wallet", "default_currency": "CNY", "tracking_mode": "ledger", "is_liquid_cash": 1, "include_in_investment": 1, "group_id": "$sharedGroupId", "archived": 0 }
                    ],
                    "instruments": [],
                    "assets": [],
                    "ledger_events": [],
                    "position_entries": [],
                    "cash_entries": [],
                    "cash_checkpoints": [],
                    "calibration_entries": [],
                    "ai_weekly_briefs": [],
                    "custom_strategy_tags": []
                  }
                }
            """.trimIndent()
            val frame = SyncCrypto.encodeGsbackupArchive(
                plaintextBytes = incomingJson.toByteArray(Charsets.UTF_8),
                passphrase = passphrase,
                compression = "gzip",
            ).frame

            // Must succeed cleanly with PRAGMA foreign_keys = ON (zero FK error 787!)
            val res = target.overwriteSyncEngine.executePullOverwrite(
                remoteBytes = frame,
                passphrase = passphrase,
                confirmedOverwrite = true,
            )
            assertEquals(1, res.syncedAccountCount)
            assertEquals(1, res.protectedBrokerAccountCount)

            // Verify shared portfolio_group updated in-place without deleting protected broker rows
            val groupName = db.rawQuery("SELECT name FROM portfolio_groups WHERE id = ?", arrayOf(sharedGroupId)).use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
            assertEquals("Synced Shared Group", groupName)

            // Verify protected broker cash_checkpoint, calibration_entry, AND both backing ledger_events survived intact!
            val cpAlive = db.rawQuery("SELECT COUNT(*) FROM cash_checkpoints WHERE id = 'cp-brk-1'", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
            val calAlive = db.rawQuery("SELECT COUNT(*) FROM calibration_entries WHERE id = 'cal-brk-1'", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
            val evtAlive = db.rawQuery("SELECT COUNT(*) FROM ledger_events WHERE id IN ('evt-brk-cp-1', 'evt-brk-cal-1')", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
            assertEquals("Protected broker cash_checkpoint must survive pull-overwrite", 1, cpAlive)
            assertEquals("Protected broker calibration_entry must survive pull-overwrite", 1, calAlive)
            assertEquals("Both backing broker ledger_events must survive pull-overwrite", 2, evtAlive)

            // Verify PRAGMA foreign_key_check reports ZERO violations
            val fkViolations = db.rawQuery("PRAGMA foreign_key_check", null).use { c ->
                var count = 0
                while (c.moveToNext()) count += 1
                count
            }
            assertEquals("SQLite PRAGMA foreign_key_check must report 0 violations", 0, fkViolations)
        } finally {
            target.close()
        }
    }

    private fun buildSignedBriefOp(
        ledgerId: String,
        identity: io.github.suirinx.gildstep.sync.protocol.DeviceIdentityKeys,
        seq: Long,
        hlc: String,
        brief: AiWeeklyBriefEnvelope,
        prevHash: String = "0".repeat(64),
    ): WireLedgerOperation {
        val payload = AiWeeklyBriefValidator.toPayloadJsonObject(brief)
        val draft = WireLedgerOperation(
            operationId = "op-brief-$seq",
            protocolVersion = 1,
            ledgerId = ledgerId,
            keyEpoch = 1,
            actorId = identity.deviceId,
            actorEpoch = 1,
            actorSequence = seq,
            dependencies = emptyMap(),
            hlc = hlc,
            businessDate = "2026-12-20",
            opType = "AI_WEEKLY_BRIEF_UPSERT",
            entityType = "ai_weekly_brief",
            entityId = brief.briefId,
            payload = payload,
            recordedAtUtc = Instant.now().toString(),
            previousHash = prevHash,
            operationHash = "0".repeat(64),
            actorSignatureB64 = "",
        )
        val hash = SyncCrypto.computeOperationHash(draft.toBodyWithoutHashOrSig())
        val sig = SyncCrypto.signOperationHash(hash, identity.ed25519SeedRaw)
        return draft.copy(operationHash = hash, actorSignatureB64 = sig)
    }
}
