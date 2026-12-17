package io.github.suirinx.gildstep

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.data.repositories.RecordEconomicEventInput
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.security.InMemoryPinEnvelopeStorage
import io.github.suirinx.gildstep.ui.GildstepApp
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.io.File
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GildstepComposeUiTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private val createdContainers = mutableListOf<GildstepAppContainer>()
    private val createdDbNames = mutableListOf<String>()

    @After
    fun tearDown() {
        val ctx = composeRule.activity.applicationContext
        for (c in createdContainers) {
            runCatching { c.close() }
        }
        createdContainers.clear()
        for (name in createdDbNames) {
            runCatching { ctx.deleteDatabase(name) }
        }
        createdDbNames.clear()
    }

    private fun createIsolatedContainer(
        corruptOrOrphanWal: Boolean = false,
        prepopulateCanary: Boolean = false,
    ): GildstepAppContainer {
        val dbName = "ui_test_${UUID.randomUUID().toString().take(8)}.db"
        val cacheName = "ui_cache_$dbName"
        createdDbNames += dbName
        createdDbNames += cacheName
        val dbDir = File(composeRule.activity.cacheDir, "ui-db-${UUID.randomUUID()}").apply { mkdirs() }
        if (corruptOrOrphanWal) {
            File(dbDir, "$dbName-wal").writeText("orphan-wal-data-preserve")
        }
        val container = GildstepAppContainer(
            appContext = composeRule.activity.applicationContext,
            dbName = dbName,
            cacheDbName = cacheName,
            databaseDirOverride = if (corruptOrOrphanWal) dbDir else null,
            secretCipher = InMemorySecretCipher(),
            pinStorageOverride = InMemoryPinEnvelopeStorage(),
        )
        createdContainers += container
        runBlocking {
            if (prepopulateCanary) {
                container.ledgerRepo.initializeFreshVaultIdentity()
                val acc = container.accountRepo.createAccount(
                    name = "Canary Broker",
                    accountType = AccountType.BROKER,
                    defaultCurrency = "CNY",
                )
                container.ledgerRepo.writeOperationAndProject(
                    RecordEconomicEventInput(
                        accountId = acc.id,
                        eventType = "DEPOSIT",
                        businessDate = "2026-06-10",
                        currency = "CNY",
                        grossAmountMinor = 836_251_700L, // ¥8,362,517.00 canary
                    ),
                )
                container.preferencesRepo.update {
                    it.copy(
                        onboardingCompleted = true,
                        baseCurrency = "CNY",
                        privacyDefaultMasked = true,
                    )
                }
            }
            container.boot()
        }
        return container
    }

    @Test
    fun cleanInstallShowsZeroDemoThreeStepOnboardingAndNavigatesAllFiveLabeledTabs() {
        val container = createIsolatedContainer()
        composeRule.setContent {
            GildstepApp(container = container)
        }

        // Step 1: Zero-demo onboarding
        composeRule.onNodeWithTag("screen_onboarding").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_onboard_create_new").performScrollTo().performClick()

        // Step 2: 5 smart-default preferences including live theme preview cards
        composeRule.waitUntil(5_000L) {
            runCatching { composeRule.onNodeWithTag("btn_onboard_step2_next").assertIsDisplayed(); true }.getOrDefault(false)
        }
        composeRule.onNodeWithTag("btn_onboard_step2_next").performClick()

        // Step 3: Skip directly into empty dashboard
        composeRule.waitUntil(5_000L) {
            runCatching { composeRule.onNodeWithTag("btn_onboard_skip").assertExists(); true }.getOrDefault(false)
        }
        composeRule.onNodeWithTag("btn_onboard_skip").performScrollTo().assertIsDisplayed().performClick()

        // Verify new 5-tab architecture (估值 · 行情 · ＋记一笔 · 账本 · 更多) & ZERO top-right overflow menu!
        composeRule.waitUntil(3_000L) {
            runCatching { composeRule.onNodeWithTag("screen_overview").assertIsDisplayed(); true }.getOrDefault(false)
        }
        composeRule.onNodeWithTag("btn_overflow_menu").assertDoesNotExist()
        composeRule.onNodeWithTag("row_valuation_quick_actions").assertIsDisplayed()

        // Tab 2: Market
        composeRule.onNodeWithTag("nav_tab_market").performClick()
        composeRule.onNodeWithTag("screen_market_hub").assertIsDisplayed()

        // Tab 4: Book Hub (3-segment switcher: 持仓 | 流水 | 收益)
        composeRule.onNodeWithTag("nav_tab_book").performClick()
        composeRule.onNodeWithTag("screen_book_hub").assertIsDisplayed()
        composeRule.onNodeWithTag("screen_holdings").assertIsDisplayed()

        composeRule.onNodeWithTag("book_seg_ledger").performClick()
        composeRule.onNodeWithTag("screen_ledger").assertIsDisplayed()

        composeRule.onNodeWithTag("book_seg_returns").performClick()
        composeRule.onNodeWithTag("screen_returns").assertIsDisplayed()

        // Center Tab 3: Quick Record opens over Book and dismissing returns cleanly to Book -> Returns
        composeRule.onNodeWithTag("nav_tab_record").performClick()
        composeRule.onNodeWithTag("screen_quick_record").assertIsDisplayed()

        // Tab 5: More Tools Hub
        composeRule.onNodeWithTag("nav_tab_more").performClick()
        composeRule.onNodeWithTag("screen_more").assertIsDisplayed()

        // Return to Tab 4: Book still preserves active segment (Returns)
        composeRule.onNodeWithTag("nav_tab_book").performClick()
        composeRule.onNodeWithTag("screen_returns").assertIsDisplayed()

        // Return to Tab 1: Valuation Home
        composeRule.onNodeWithTag("nav_tab_valuation").performClick()
        composeRule.onNodeWithTag("screen_overview").assertIsDisplayed()
    }

    @Test
    fun hidingAllOverviewModulesPreservesValuationQuickActions() {
        val container = createIsolatedContainer(prepopulateCanary = true)
        kotlinx.coroutines.runBlocking {
            container.preferencesRepo.update {
                it.copy(overviewVisibleSections = emptyList())
            }
        }
        composeRule.setContent {
            GildstepApp(container = container)
        }
        composeRule.waitUntil(5_000L) {
            runCatching { composeRule.onNodeWithTag("screen_overview").assertIsDisplayed(); true }.getOrDefault(false)
        }
        // Quick actions remain visible even when all optional overview cards are hidden (Addendum A1: no standalone fund quota!)
        composeRule.onNodeWithTag("row_valuation_quick_actions").assertIsDisplayed()
        composeRule.onNodeWithTag("pill_quick_composition").assertIsDisplayed()
        composeRule.onNodeWithTag("pill_quick_official_returns").assertIsDisplayed()
        composeRule.onNodeWithTag("pill_quick_find_fund").assertIsDisplayed()
    }

    @Test
    fun privacyCanary8362517NeverLeaksWhenMaskedAndRevealsCleanlyAtFontScale13() {
        val container = createIsolatedContainer(prepopulateCanary = true)
        composeRule.setContent {
            val baseDensity = LocalDensity.current
            CompositionLocalProvider(
                LocalDensity provides Density(baseDensity.density, fontScale = 1.3f),
            ) {
                GildstepApp(container = container)
            }
        }

        composeRule.waitUntil(5_000L) {
            runCatching { composeRule.onNodeWithTag("text_net_worth").assertIsDisplayed(); true }.getOrDefault(false)
        }

        // Masked by default -> canary 8362517 MUST NOT appear anywhere in semantics tree
        composeRule.onNodeWithTag("text_net_worth").assertTextContains(PrivacyFormatters.PRIVACY_MASK)
        composeRule.onAllNodesWithText("8362517", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("8,362,517", substring = true).assertCountEquals(0)

        // Toggle privacy OFF -> formatted net worth reveals cleanly
        composeRule.onNodeWithTag("btn_privacy_toggle").performClick()
        composeRule.onNodeWithTag("text_net_worth").assertTextContains("¥8,362,517.00")

        // Toggle privacy back ON -> hidden again
        composeRule.onNodeWithTag("btn_privacy_toggle").performClick()
        composeRule.onAllNodesWithText("8,362,517", substring = true).assertCountEquals(0)
    }

    @Test
    fun orphanWalForcesReadOnlyRecoveryAndBlocksOnboarding() {
        val container = createIsolatedContainer(corruptOrOrphanWal = true)
        composeRule.setContent {
            GildstepApp(container = container)
        }
        composeRule.onNodeWithTag("screen_recovery").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_recovery_export").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_recovery_restore").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_recovery_archive_reset").assertIsDisplayed()
    }
}
