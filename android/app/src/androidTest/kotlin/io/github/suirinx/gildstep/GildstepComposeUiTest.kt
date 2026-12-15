package io.github.suirinx.gildstep

import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.github.suirinx.gildstep.crypto.InMemorySecretCipher
import io.github.suirinx.gildstep.domain.DemoProjectionFactory
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.storage.LocalVaultStore
import io.github.suirinx.gildstep.ui.GildstepApp
import io.github.suirinx.gildstep.viewmodel.GildstepViewModel
import io.github.suirinx.gildstep.viewmodel.SyncTransportFactory
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GildstepComposeUiTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    private fun createIsolatedViewModel(
        netWorthCanaryMinor: Long? = null,
        corruptStateFile: Boolean = false,
    ): GildstepViewModel {
        val tempDir = File(
            composeRule.activity.cacheDir,
            "ui-test-vault-${System.nanoTime()}",
        ).apply { mkdirs() }
        if (corruptStateFile) {
            File(tempDir, LocalVaultStore.STATE_FILE_NAME)
                .writeText("{corrupted-vault-json-preserve", Charsets.UTF_8)
        }
        val store = LocalVaultStore(tempDir, InMemorySecretCipher())
        val baseDemo = DemoProjectionFactory.createDemoProjection()
        val projection = if (netWorthCanaryMinor != null) {
            baseDemo.copy(
                overview = baseDemo.overview.copy(netWorthBaseMinor = netWorthCanaryMinor),
                cashMetrics = baseDemo.cashMetrics.copy(trueInvestableCashBaseMinor = 8_362_517L),
            )
        } else {
            baseDemo
        }
        return GildstepViewModel(
            vaultStore = store,
            transportFactory = SyncTransportFactory { _, _ -> null },
            demoProjectionProvider = { projection },
        )
    }

    @Test
    fun navigatesAllFiveTabsCleanly() {
        val vm = createIsolatedViewModel()
        composeRule.setContent {
            GildstepApp(viewModel = vm)
        }

        composeRule.onNodeWithTag("screen_overview").assertIsDisplayed()

        composeRule.onNodeWithTag("nav_tab_holdings").performClick()
        composeRule.onNodeWithTag("screen_holdings").assertIsDisplayed()

        composeRule.onNodeWithTag("nav_tab_plan").performClick()
        composeRule.onNodeWithTag("screen_plan").assertIsDisplayed()

        composeRule.onNodeWithTag("nav_tab_record").performClick()
        composeRule.onNodeWithTag("screen_record").assertIsDisplayed()

        composeRule.onNodeWithTag("nav_tab_sync").performClick()
        composeRule.onNodeWithTag("screen_sync").assertIsDisplayed()

        composeRule.onNodeWithTag("nav_tab_overview").performClick()
        composeRule.onNodeWithTag("screen_overview").assertIsDisplayed()
    }

    @Test
    fun privacyCanary8362517NeverLeaksWhenMaskedAndRevealsOnToggle() {
        val vm = createIsolatedViewModel(netWorthCanaryMinor = 836_251_700L)
        composeRule.setContent {
            GildstepApp(viewModel = vm)
        }

        // Masked by default: canary digits MUST NOT appear anywhere in semantics tree
        composeRule.onNodeWithTag("text_net_worth")
            .assertIsDisplayed()
            .assertTextContains(PrivacyFormatters.PRIVACY_MASK)
        composeRule.onAllNodesWithText("8362517", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("8,362,517", substring = true).assertCountEquals(0)
        composeRule.onAllNodesWithText("83,625", substring = true).assertCountEquals(0)

        // Toggle privacy mask OFF -> formatted net worth reveals cleanly
        composeRule.onNodeWithTag("btn_privacy_toggle").performClick()
        composeRule.onNodeWithTag("text_net_worth")
            .assertIsDisplayed()
            .assertTextContains("¥8,362,517.00")

        // Toggle back ON -> canary hidden again
        composeRule.onNodeWithTag("btn_privacy_toggle").performClick()
        composeRule.onAllNodesWithText("8,362,517", substring = true).assertCountEquals(0)
    }

    @Test
    fun holdingsGroupingToggleAndQuickRecordNlEntryCreatesOptimisticPendingDraft() {
        val vm = createIsolatedViewModel()
        composeRule.setContent {
            GildstepApp(viewModel = vm)
        }

        // 1. Toggle Holdings Grouped <-> Flat
        composeRule.onNodeWithTag("nav_tab_holdings").performClick()
        composeRule.onNodeWithTag("toggle_holdings_grouping").assertIsDisplayed().performClick()
        composeRule.onNodeWithTag("toggle_holdings_grouping").performClick()

        // 2. Navigate to Quick Record, parse NL sentence, and submit encrypted draft
        composeRule.onNodeWithTag("nav_tab_record").performClick()
        composeRule.onNodeWithTag("input_nl_entry")
            .performTextInput("今天买入 510300 1000股 4.02元")
        composeRule.onNodeWithTag("btn_parse_nl").performClick()
        composeRule.onNodeWithTag("badge_nl_parsed").assertIsDisplayed()

        composeRule.onNodeWithTag("btn_submit_draft").performScrollTo().performClick()
        composeRule.onNodeWithTag("text_record_success").performScrollTo().assertIsDisplayed()

        // 3. Verify optimistic pending draft badge appears in Holdings -> Activities
        composeRule.onNodeWithTag("nav_tab_holdings").performClick()
        composeRule.onNodeWithTag("holdings_subtab_activities").performClick()
        composeRule.waitUntil(timeoutMillis = 3_000L) {
            composeRule.onAllNodesWithTag("badge_pending_activity").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onAllNodesWithTag("badge_pending_activity")[0].assertIsDisplayed()
    }

    @Test
    fun corruptedVaultDisplaysReadOnlyRecoveryBanner() {
        val vm = createIsolatedViewModel(corruptStateFile = true)
        composeRule.setContent {
            GildstepApp(viewModel = vm)
        }
        composeRule.onNodeWithTag("banner_corrupted_storage").assertIsDisplayed()
        composeRule.onNodeWithTag("btn_open_reset_vault").assertIsDisplayed()
    }
}
