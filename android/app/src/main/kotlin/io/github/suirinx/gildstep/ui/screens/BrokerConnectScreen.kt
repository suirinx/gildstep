package io.github.suirinx.gildstep.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.core.net.toUri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.LockOpen
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Send
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerExtendedQuote
import io.github.suirinx.gildstep.broker.BrokerOrderSide
import io.github.suirinx.gildstep.broker.BrokerOrderTif
import io.github.suirinx.gildstep.broker.BrokerOrderType
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryResponse
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.broker.BrokerWorkingOrderItem
import io.github.suirinx.gildstep.broker.IbkrLiveConfig
import io.github.suirinx.gildstep.broker.IbkrLiveConnectionMode
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.market.PublicChartInterval
import io.github.suirinx.gildstep.market.PublicKlineBar
import io.github.suirinx.gildstep.market.PublicMarketChartSnapshot
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.ui.components.LocalAppLocked
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PendingOrderCheckCard
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.PublicQuoteKlineCard
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedUsMarketDataSource
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel
import java.util.Locale

/**
 * Native Android Broker Connect & Live Trading Workbench (Round 7.3 Wave 2):
 * - Charles Schwab 100% Standalone Mobile Direct OAuth 2.0 (live trading, orders, K-lines, option chains)
 * - Interactive Brokers Dual-Mode Official Web API (OAuth 2.0 Direct + Local/LAN/Tailscale Client Portal Gateway)
 *   + Official Flex Web Service read-only statements + IBKR Mobile handoff fallback
 * - Dedicated `实盘下单` (`LIVE_TRADE`) tab with mandatory Preview + 2-Step Confirmation + IBKR `replyId` handling
 * - Full-featured `PublicQuoteKlineCard` (`MA / BOLL / VOL / MACD / RSI / KDJ`) on broker price history!
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BrokerConnectScreen(
    viewModel: BrokerConnectViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
    onBeforeExternalActivity: () -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val revision by viewModel.ledgerRevision.collectAsStateWithLifecycle()
    val needsOrderCheck by viewModel.orderNeedsCheck.collectAsStateWithLifecycle()
    val pendingOrderCheck by viewModel.pendingOrderCheck.collectAsStateWithLifecycle()
    val provider = when (state.activeTab) {
        BrokerConnectTab.IBKR_FLEX -> BrokerProviderId.IBKR_FLEX
        BrokerConnectTab.SCHWAB -> BrokerProviderId.SCHWAB
        else -> null
    }
    val transactions = if (provider == BrokerProviderId.SCHWAB) state.schwabTransactions else state.ibkrTransactions
    val checking = provider != null && transactions.isNotEmpty()
    val importKeys = listOf(provider, revision, transactions, state.ibkrAccount, state.ibkrFlexAccounts, state.schwabAccounts)
    var checked by remember(importKeys) { mutableStateOf(!checking) }
    var block by remember(importKeys) { mutableStateOf<String?>(null) }
    LaunchedEffect(importKeys) {
        if (checking && provider != null) {
            block = viewModel.brokerImportBlock(provider)
            checked = true
        }
    }
    val canImport = !state.isBusy && checked && block == null
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val isZh = isChineseLocale()
    val isAppLocked = LocalAppLocked.current
    val sensitiveTransformation = sensitiveInputVisualTransformation(privacyMasked)

    var schwabClientId by rememberSaveable { mutableStateOf("") }
    // P1-7: Keep ALL secrets strictly in-memory (`remember`, never `rememberSaveable`) and wipe on dispose
    var schwabClientSecret by remember { mutableStateOf("") }
    var schwabCallbackText by remember { mutableStateOf("") }
    var ibkrFlexToken by remember { mutableStateOf("") }
    var ibkrQueryId by rememberSaveable { mutableStateOf("") }
    var symbolInput by rememberSaveable { mutableStateOf(state.quoteQuerySymbol) }

    // IBKR Live Dual-Mode Config inputs with `isConfigDirty` guard so async load never clobbers edits
    var isConfigDirty by remember { mutableStateOf(false) }
    var ibkrLiveMode by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.mode) }
    var ibkrGatewayUrl by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.gatewayBaseUrl) }
    var ibkrAllowSelfSigned by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.allowSelfSignedLanCert) }
    var ibkrPinnedCertSha256 by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.pinnedCertSha256) }
    var ibkrOAuthClientId by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.oauthClientId) }
    var ibkrOAuthKeyId by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.oauthKeyId) }
    var ibkrOAuthPrivateKeyPem by remember { mutableStateOf("") }
    var ibkrLiveAccountIdInput by rememberSaveable { mutableStateOf(state.ibkrLiveConfig.accountId) }

    LaunchedEffect(state.ibkrLiveConfigLoaded, state.ibkrLiveConfig) {
        if (state.ibkrLiveConfigLoaded && !isConfigDirty) {
            ibkrLiveMode = state.ibkrLiveConfig.mode
            ibkrGatewayUrl = state.ibkrLiveConfig.gatewayBaseUrl
            ibkrAllowSelfSigned = state.ibkrLiveConfig.allowSelfSignedLanCert
            ibkrPinnedCertSha256 = state.ibkrLiveConfig.pinnedCertSha256
            ibkrOAuthClientId = state.ibkrLiveConfig.oauthClientId
            ibkrOAuthKeyId = state.ibkrLiveConfig.oauthKeyId
            ibkrLiveAccountIdInput = state.ibkrLiveConfig.accountId
        }
    }
    LaunchedEffect(state.probedGatewayCertSha256, state.probedGatewayUrl) {
        val probedSha = state.probedGatewayCertSha256?.takeIf { it.isNotBlank() }
        val probedUrl = state.probedGatewayUrl?.trim()?.trimEnd('/')
        val currentUrl = ibkrGatewayUrl.trim().trimEnd('/')
        // P2 #3: Only populate probed fingerprint if it matches the CURRENT Gateway URL!
        if (probedSha != null && (probedUrl == null || probedUrl.equals(currentUrl, ignoreCase = true))) {
            ibkrPinnedCertSha256 = probedSha
            isConfigDirty = true
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            schwabClientSecret = ""
            schwabCallbackText = ""
            ibkrFlexToken = ""
            ibkrOAuthPrivateKeyPem = ""
            viewModel.clearSensitiveTransientState()
        }
    }

    // Confirmation Dialog States
    var showUnlockConfirmDialog by rememberSaveable { mutableStateOf(false) }
    var showSubmitConfirmDialog by remember(state.orderPreview, privacyMasked) { mutableStateOf(false) }
    var pendingCancelOrder by remember { mutableStateOf<PendingCancelDialogState?>(null) }

    // P0 #2: Immediately dismiss stale cancel confirmation dialog whenever sessionVersion advances!
    LaunchedEffect(state.connectionSessionVersion) {
        pendingCancelOrder = null
    }
    LaunchedEffect(privacyMasked) {
        viewModel.onPrivacyMaskChanged(privacyMasked)
    }

    val typingSecret = schwabClientSecret.isNotEmpty() || ibkrFlexToken.isNotEmpty() || ibkrOAuthPrivateKeyPem.isNotEmpty()
    DisposableEffect(typingSecret) {
        onSensitiveScreenChanged(typingSecret)
        onDispose { onSensitiveScreenChanged(false) }
    }

    Scaffold(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .testTag("screen_broker_connect"),
        containerColor = colors.canvas,
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = colors.canvas,
                    titleContentColor = colors.inkPrimary,
                ),
                navigationIcon = {
                    IconButton(onClick = onBack, modifier = Modifier.size(48.dp)) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = stringResource(R.string.action_back),
                            tint = colors.inkPrimary,
                        )
                    }
                },
                title = { Text(if (isZh) "券商连接与实盘交易" else "Brokers & Live Trading") },
                actions = {
                    IconButton(
                        onClick = { viewModel.refreshConnectionStatuses() },
                        modifier = Modifier.size(48.dp),
                    ) {
                        Icon(Icons.Rounded.Refresh, contentDescription = null, tint = colors.accent)
                    }
                },
            )
        },
    ) { innerPadding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (state.isBusy || state.isPreviewBusy || state.isMarketDataBusy) {
                item {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.accent,
                        trackColor = colors.elevated,
                    )
                }
            }

            // Read-Only / Beta Live Trading Safety Lock Banner
            item {
                val betaEnabled = state.brokerLiveTradingBetaEnabled
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = if (state.brokerReadOnlyLock) colors.statusOkSoft else colors.statusWarnSoft,
                    border = BorderStroke(
                        1.dp,
                        if (state.brokerReadOnlyLock) colors.statusOk.copy(alpha = 0.45f) else colors.statusWarn.copy(alpha = 0.55f),
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = if (state.brokerReadOnlyLock) Icons.Rounded.Lock else Icons.Rounded.LockOpen,
                                contentDescription = null,
                                tint = if (state.brokerReadOnlyLock) colors.statusOk else colors.statusWarn,
                                modifier = Modifier.size(20.dp),
                            )
                            Column(modifier = Modifier.weight(1f)) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Text(
                                        text = when {
                                            !betaEnabled -> if (isZh) "只读模式（安全默认）" else "Read-only mode (safe default)"
                                            state.brokerReadOnlyLock -> if (isZh) "当前为只读模式" else "Read-only mode"
                                            else -> if (isZh) "已开启实盘交易" else "Live trading is on"
                                        },
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                    if (betaEnabled) {
                                        StatusPill(
                                            text = "Beta",
                                            color = colors.statusWarn,
                                            backgroundColor = colors.statusWarnSoft,
                                        )
                                    }
                                }
                                Text(
                                    text = when {
                                        !betaEnabled -> if (isZh) {
                                            "支持查账、导入对账单、期权链、行情 K 线与 IBKR Mobile 跳转。实盘下单为测试功能，默认关闭（可在「设置」中手动开启）。"
                                        } else {
                                            "Accounts, statement imports, option chains, quotes, and IBKR Mobile handoff are active. Live order trading is a Beta feature turned off by default in Settings."
                                        }
                                        state.brokerReadOnlyLock -> if (isZh) {
                                            "实盘下单（Beta，仅建议测试）已解锁入口。可查账户、看行情和预览订单；下单、改单和撤单需解锁后发送。"
                                        } else {
                                            "Live Trading (Beta, testing only) is enabled. Check accounts, quotes, and previews; unlock to send orders or cancellations."
                                        }
                                        else -> if (isZh) {
                                            "Beta 测试模式：确认后会向真实账户发送委托，仅建议测试使用。若响应超时请务必先在券商核对。"
                                        } else {
                                            "Beta testing mode: confirmed orders go to your live account (recommended for testing only). Always verify at your broker if a response times out."
                                        }
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkSecondary,
                                )
                            }
                        }
                        if (betaEnabled) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End,
                            ) {
                                if (state.brokerReadOnlyLock) {
                                    OutlinedButton(
                                        onClick = { showUnlockConfirmDialog = true },
                                        modifier = Modifier
                                            .heightIn(min = 42.dp)
                                            .testTag("btn_broker_toggle_readonly_lock"),
                                        shape = RoundedCornerShape(10.dp),
                                        border = BorderStroke(1.dp, colors.statusWarn),
                                        colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusWarn),
                                    ) {
                                        Icon(Icons.Rounded.LockOpen, null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(if (isZh) "开启实盘交易 (Beta)" else "Unlock Live Trading (Beta)")
                                    }
                                } else {
                                    Button(
                                        onClick = { viewModel.toggleReadOnlyLock(true) },
                                        modifier = Modifier
                                            .heightIn(min = 42.dp)
                                            .testTag("btn_broker_toggle_readonly_lock"),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.statusOk, contentColor = colors.onAccent),
                                    ) {
                                        Icon(Icons.Rounded.Lock, null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(if (isZh) "切回只读" else "Re-Lock Read-Only")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (needsOrderCheck) {
                item {
                    val hasExplicitBroker = !pendingOrderCheck?.broker.isNullOrBlank()
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        PendingOrderCheckCard(
                            pendingCheck = pendingOrderCheck,
                            privacyMasked = privacyMasked,
                            isZh = isZh,
                            isBusy = state.isBusy,
                            onViewBrokerOrders = if (hasExplicitBroker) {
                                { broker -> viewModel.focusBrokerOrders(broker) }
                            } else {
                                null
                            },
                            onAcknowledge = viewModel::acknowledgeOrderCheck,
                        )
                        if (!hasExplicitBroker || state.legacyPendingBrokerChoiceRequired) {
                            SectionCard(
                                title = if (isZh) "请选择要核对的券商" else "Choose Broker to Verify",
                                subtitle = if (isZh) {
                                    "检测到旧版本留存的待核对标记，未记录具体券商名称。请手动选择对应券商查看委托。"
                                } else {
                                    "Legacy pending check has no recorded broker name. Select your broker below to inspect orders."
                                },
                                borderColor = colors.statusWarn,
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    OutlinedButton(
                                        onClick = { viewModel.focusBrokerOrders("Schwab") },
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 44.dp)
                                            .testTag("btn_legacy_check_schwab"),
                                        shape = RoundedCornerShape(10.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(if (isZh) "查看嘉信委托" else "Schwab Orders", color = colors.accent)
                                    }
                                    OutlinedButton(
                                        onClick = { viewModel.focusBrokerOrders("IBKR") },
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 44.dp)
                                            .testTag("btn_legacy_check_ibkr"),
                                        shape = RoundedCornerShape(10.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(if (isZh) "查看盈透委托" else "IBKR Orders", color = colors.accent)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            (block ?: state.statusCode)?.let { code ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.accentBorder),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        val warning = when (code) {
                            "BROKER_IMPORT_CHANNEL_LOCKED" -> R.string.broker_import_channel_locked
                            "BROKER_IMPORT_OWNER_LOCKED" -> R.string.broker_import_owner_locked
                            "BROKER_IMPORT_FORMAT_MISMATCH" -> R.string.broker_import_format_mismatch
                            "BROKER_ACCOUNT_CONFLICT_LOCKED" -> R.string.broker_account_conflict_locked
                            "BROKER_BATCH_CONFLICT" -> R.string.broker_batch_conflict
                            else -> null
                        }
                        Text(
                            text = warning?.let { stringResource(it) }
                                ?: localizedBrokerStatusMessage(code, state.importedCount, isZh),
                            style = MaterialTheme.typography.bodySmall,
                            color = if (warning != null) colors.statusWarn else colors.accent,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            state.partialSyncWarning?.let { warnCode ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.statusWarnSoft,
                        border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.55f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = warnCode.split("; ").joinToString("\n") { code ->
                                localizedBrokerStatusMessage(code.substringBefore(':'), state.importedCount, isZh)
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            // Tab Selector (LIVE_TRADE hidden completely when Beta opt-in is OFF)
            item {
                val visibleTabs = if (state.brokerLiveTradingBetaEnabled) {
                    BrokerConnectTab.entries
                } else {
                    listOf(BrokerConnectTab.SCHWAB, BrokerConnectTab.IBKR_FLEX, BrokerConnectTab.QUOTES_AND_OPTIONS)
                }
                val activeVisibleTab = if (state.activeTab in visibleTabs) state.activeTab else BrokerConnectTab.SCHWAB
                SegmentedPillBar(
                    items = visibleTabs,
                    selectedItem = activeVisibleTab,
                    onSelect = { viewModel.selectTab(it) },
                    labelProvider = { tab ->
                        when (tab) {
                            BrokerConnectTab.SCHWAB -> if (isZh) "嘉信理财" else "Schwab"
                            BrokerConnectTab.IBKR_FLEX -> if (isZh) "盈透证券" else "IBKR"
                            BrokerConnectTab.LIVE_TRADE -> if (isZh) "实盘 (Beta)" else "Trade (Beta)"
                            BrokerConnectTab.QUOTES_AND_OPTIONS -> if (isZh) "行情·K线" else "Charts"
                        }
                    },
                    equalWidth = true,
                    modifier = Modifier.testTag("pills_broker_tabs"),
                )
            }

            if (provider != null && state.snapshotImportPreview.firstOrNull()?.provider == provider) {
                item {
                    val activeSnapProvider = provider
                    val positiveDeltas = state.snapshotImportPreview.filter { it.deltaQtyScaled > 0L }
                    SectionCard(
                        title = if (isZh) "持仓差额校准预演（${positiveDeltas.size} 项需补录）" else "Position Calibration Preview (${positiveDeltas.size} to add)",
                        borderColor = colors.accentBorder,
                    ) {
                        if (positiveDeltas.isEmpty()) {
                            Text(
                                text = if (isZh) "本机账本持仓已覆盖全部券商持仓，无需补录差额。" else "Local ledger already covers all broker positions.",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        } else {
                            positiveDeltas.forEach { d ->
                                Text(
                                    text = "${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else d.symbol} · +${PrivacyFormatters.formatQuantityScaled(d.deltaQtyScaled, privacyMasked)}",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkPrimary,
                                )
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Button(
                                onClick = { viewModel.importBrokerSnapshotToLedger(activeSnapProvider, allowPositionSnapshot = true) },
                                enabled = !state.isBusy && !privacyMasked,
                                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Text(if (isZh) "确认导入持仓差额快照" else "Confirm Position Delta Import")
                            }
                        }
                    }
                }
            }

            when (state.activeTab) {
                // =============================================================
                // TAB 1: SCHWAB (100% Standalone Mobile Direct)
                // =============================================================
                BrokerConnectTab.SCHWAB -> {
                    item {
                        SectionCard(
                            title = if (isZh) "连接嘉信理财" else "Connect Charles Schwab",
                            subtitle = if (isZh) {
                                "在手机上完成授权，登录信息加密保存在本机。"
                            } else {
                                "Authorize on your phone. Your credentials stay encrypted on this device."
                            },
                            trailing = {
                                StatusPill(
                                    text = if (state.schwabStatus.connected) {
                                        if (isZh) "已连接" else "Connected"
                                    } else {
                                        if (isZh) "未连接" else "Disconnected"
                                    },
                                    color = if (state.schwabStatus.connected) colors.statusOk else colors.inkMuted,
                                    backgroundColor = if (state.schwabStatus.connected) colors.statusOkSoft else colors.elevated,
                                )
                            },
                        ) {
                            StatusPill(
                                text = if (isZh) "嘉信账户授权" else "Authorize your Schwab account",
                                color = colors.sageAccent,
                                backgroundColor = colors.statusOkSoft,
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            OutlinedTextField(
                                value = schwabClientId,
                                onValueChange = { schwabClientId = it },
                                label = { Text(if (isZh) "应用客户端编号" else "OAuth Client ID") },
                                visualTransformation = sensitiveTransformation,
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = schwabClientSecret,
                                onValueChange = { schwabClientSecret = it },
                                label = { Text(if (isZh) "应用客户端密钥" else "OAuth Client Secret") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Button(
                                onClick = {
                                    viewModel.saveSchwabCredentialsAndBuildAuthUrl(
                                        clientId = schwabClientId,
                                        clientSecret = schwabClientSecret,
                                    ) { url ->
                                        onBeforeExternalActivity()
                                        runCatching {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()))
                                        }
                                    }
                                },
                                enabled = !state.isBusy,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Icon(Icons.Rounded.OpenInBrowser, null, modifier = Modifier.size(18.dp))
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(if (isZh) "前往嘉信官方页面授权" else "Authorize in Browser")
                            }
                            Spacer(modifier = Modifier.height(10.dp))
                            OutlinedTextField(
                                value = schwabCallbackText,
                                onValueChange = { schwabCallbackText = it },
                                label = { Text(if (isZh) "粘贴回调链接或授权码（支持自动跳转）" else "Paste callback URL or auth code") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                OutlinedButton(
                                    onClick = {
                                        val raw = schwabCallbackText
                                        schwabCallbackText = ""
                                        viewModel.handleSchwabCallbackUri(raw)
                                    },
                                    enabled = schwabCallbackText.isNotBlank() && !state.isBusy,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Text(if (isZh) "完成授权" else "Complete Auth", color = colors.accent)
                                }
                                if (state.schwabStatus.connected) {
                                    OutlinedButton(
                                        onClick = { viewModel.disconnectSchwab() },
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(12.dp),
                                    ) {
                                        Text(if (isZh) "断开" else "Disconnect", color = colors.statusDanger)
                                    }
                                }
                            }
                            Spacer(modifier = Modifier.height(10.dp))
                            Text(
                                text = if (isZh) "美股行情来源" else "US quote source",
                                style = MaterialTheme.typography.labelSmall,
                                color = colors.inkMuted,
                            )
                            Spacer(modifier = Modifier.height(6.dp))
                            SegmentedPillBar(
                                items = UsMarketDataSource.entries,
                                selectedItem = state.usMarketDataSource,
                                onSelect = { viewModel.setUsMarketDataSource(it) },
                                labelProvider = { localizedUsMarketDataSource(it, isZh) },
                            )
                        }
                    }

                    if (state.schwabStatus.connected) {
                        item {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = { viewModel.refreshSchwabAccountsAndOrders() },
                                    enabled = !state.isBusy,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Icon(Icons.Rounded.Sync, null, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(if (isZh) "拉取账户与委托" else "Fetch Accounts")
                                }
                                if (state.schwabAccounts.isNotEmpty()) {
                                    OutlinedButton(
                                        onClick = { viewModel.importBrokerSnapshotToLedger(BrokerProviderId.SCHWAB) },
                                        enabled = canImport && state.schwabTransactions.isNotEmpty(),
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(
                                            if (isZh) "导入流水（${state.schwabTransactions.size} 笔）" else "Import Txs (${state.schwabTransactions.size})",
                                            color = colors.accent,
                                        )
                                    }
                                }
                            }
                            if (state.schwabAccounts.any { it.positions.isNotEmpty() }) {
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedButton(
                                    onClick = { viewModel.previewBrokerSnapshotCalibration(BrokerProviderId.SCHWAB) },
                                    enabled = !state.isBusy,
                                    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                                    shape = RoundedCornerShape(10.dp),
                                    border = BorderStroke(1.dp, colors.borderStrong),
                                ) {
                                    Text(if (isZh) "持仓差额校准预览 / 导入" else "Position Delta Calibration Preview", color = colors.inkPrimary)
                                }
                            }
                        }
                    }

                    // Part B: User-Controllable Schwab Readable API Data Scope Matrix + Live Feed Preview
                    item {
                        SchwabReadableScopesCard(
                            scopes = state.readableScopes.schwab,
                            feed = state.schwabReadableFeed,
                            isLoadingFeed = state.isLoadingReadableFeed,
                            connected = state.schwabStatus.connected,
                            privacyMasked = privacyMasked,
                            isZh = isZh,
                            onUpdate = { transform -> viewModel.updateBrokerReadableScopes { it.copy(schwab = transform(it.schwab)) } },
                            onPreset = { viewModel.applyBrokerReadableScopePreset(it) },
                            onFetchFeed = { viewModel.loadBrokerReadableFeed(BrokerProviderId.SCHWAB, state.quoteQuerySymbol) },
                        )
                    }

                    state.schwabAccounts.forEachIndexed { idx, acc ->
                        item {
                            BrokerAccountSummaryCard(account = acc, accountIndex = idx + 1, privacyMasked = privacyMasked, isZh = isZh)
                        }
                    }

                    if (state.schwabWorkingOrders.isNotEmpty()) {
                        item {
                            WorkingOrdersSectionCard(
                                title = if (isZh) "嘉信在途委托" else "Schwab Working Orders",
                                orders = state.schwabWorkingOrders,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                                canCancelOrder = { ord ->
                                    state.brokerLiveTradingBetaEnabled && !state.brokerReadOnlyLock && !needsOrderCheck && !state.isBusy &&
                                        ord.accountId.isNotBlank() &&
                                        ord.isSupportedSingleLegEquity
                                },
                                onRequestCancel = { ord ->
                                    if (ord.accountId.isNotBlank()) {
                                        pendingCancelOrder = PendingCancelDialogState(
                                            provider = BrokerProviderId.SCHWAB,
                                            accountId = ord.accountId,
                                            order = ord,
                                            sessionVersion = state.connectionSessionVersion,
                                        )
                                    }
                                },
                            )
                        }
                    }
                }

                // =============================================================
                // TAB 2: IBKR (Dual-Mode Live Trading + Official Flex Statements)
                // =============================================================
                BrokerConnectTab.IBKR_FLEX -> {
                    // Card 1: Dual-Mode Official IBKR Live Trading API
                    item {
                        SectionCard(
                            title = if (isZh) "连接盈透证券" else "Connect Interactive Brokers",
                            subtitle = if (isZh) {
                                "个人账户可通过 Client Portal Gateway 连接。只需导入对账单时，请使用 Flex。"
                            } else {
                                "Connect a personal account with Client Portal Gateway. For statements only, use Flex."
                            },
                            borderColor = colors.accentBorder,
                            trailing = {
                                StatusPill(
                                    text = if (state.ibkrLiveStatus.connected) {
                                        if (isZh) "已配置" else "Ready"
                                    } else {
                                        if (isZh) "未配置" else "Not Set"
                                    },
                                    color = if (state.ibkrLiveStatus.connected) colors.statusOk else colors.inkMuted,
                                    backgroundColor = if (state.ibkrLiveStatus.connected) colors.statusOkSoft else colors.elevated,
                                )
                            },
                        ) {
                            SegmentedPillBar(
                                items = IbkrLiveConnectionMode.entries,
                                selectedItem = ibkrLiveMode,
                                onSelect = { ibkrLiveMode = it; isConfigDirty = true },
                                labelProvider = { mode ->
                                    when (mode) {
                                        IbkrLiveConnectionMode.OAUTH2_DIRECT -> if (isZh) "OAuth 2.0 独立直连" else "OAuth 2.0 Direct"
                                        IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY -> if (isZh) "Gateway 局域网/Tailscale" else "Client Portal Gateway"
                                    }
                                },
                                equalWidth = true,
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            Text(
                                text = when (ibkrLiveMode) {
                                    IbkrLiveConnectionMode.OAUTH2_DIRECT -> if (isZh) {
                                        "适用于已开通 OAuth 2.0 的账户，授权信息加密保存在本机。"
                                    } else {
                                        "For accounts with OAuth 2.0 access. Your credentials stay encrypted on this device."
                                    }
                                    IbkrLiveConnectionMode.CLIENT_PORTAL_GATEWAY -> if (isZh) {
                                        "请在电脑或 NAS 上启动 Gateway 并登录，再通过本地网络或 Tailscale 连接。"
                                    } else {
                                        "Sign in to Gateway on your computer or NAS, then connect over your local network or Tailscale."
                                    }
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                            Spacer(modifier = Modifier.height(10.dp))

                            if (ibkrLiveMode == IbkrLiveConnectionMode.OAUTH2_DIRECT) {
                                Surface(
                                    shape = RoundedCornerShape(10.dp),
                                    color = colors.statusWarnSoft,
                                    border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.5f)),
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        text = if (isZh) {
                                            "此版本的 OAuth 直连仅供查询。交易请使用 Gateway 或 IBKR Mobile。"
                                        } else {
                                            "OAuth Direct is read-only in this version. Use Gateway or IBKR Mobile to trade."
                                        },
                                        style = MaterialTheme.typography.bodySmall,
                                        color = colors.statusWarn,
                                        modifier = Modifier.padding(10.dp),
                                    )
                                }
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedTextField(
                                    value = ibkrOAuthClientId,
                                    onValueChange = { ibkrOAuthClientId = it; isConfigDirty = true },
                                    label = { Text(if (isZh) "OAuth 2.0 Client ID" else "OAuth 2.0 Client ID") },
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedTextField(
                                    value = ibkrOAuthKeyId,
                                    onValueChange = { ibkrOAuthKeyId = it; isConfigDirty = true },
                                    label = { Text(if (isZh) "密钥编号 (Key ID / kid)" else "Key ID (kid)") },
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Spacer(modifier = Modifier.height(8.dp))
                                OutlinedTextField(
                                    value = ibkrOAuthPrivateKeyPem,
                                    onValueChange = { ibkrOAuthPrivateKeyPem = it; isConfigDirty = true },
                                    label = { Text(if (isZh) "RSA PKCS#8 私钥 PEM（硬件加密保存）" else "RSA PKCS#8 Private Key PEM (Encrypted)") },
                                    visualTransformation = PasswordVisualTransformation(),
                                    minLines = 2,
                                    maxLines = 4,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            } else {
                                OutlinedTextField(
                                    value = ibkrGatewayUrl,
                                    onValueChange = { nextUrl ->
                                        if (nextUrl != ibkrGatewayUrl) {
                                            ibkrGatewayUrl = nextUrl
                                            // P1 #13 & P2 #3: Clear pinned SHA-256 and cancel any in-flight probe immediately!
                                            ibkrPinnedCertSha256 = ""
                                            viewModel.onIbkrGatewayUrlEdited()
                                            isConfigDirty = true
                                        }
                                    },
                                    label = { Text(if (isZh) "Gateway HTTPS 地址（如 https://192.168.1.10:5000）" else "Gateway HTTPS URL") },
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                                Spacer(modifier = Modifier.height(6.dp))
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 48.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = if (isZh) "启用局域网/Tailscale 自签名 TLS 证书指纹锁定" else "Pin Self-Signed LAN/Tailscale TLS Fingerprint",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.inkPrimary,
                                        )
                                        Text(
                                            text = if (isZh) "严格校验 64 位 SHA-256 指纹 + 主机名，绝不信任任意证书" else "Verifies exact 64-hex SHA-256 leaf fingerprint + hostname",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = colors.inkMuted,
                                        )
                                    }
                                    Switch(
                                        checked = ibkrAllowSelfSigned,
                                        onCheckedChange = { ibkrAllowSelfSigned = it; isConfigDirty = true },
                                    )
                                }
                                if (ibkrAllowSelfSigned) {
                                    Spacer(modifier = Modifier.height(6.dp))
                                    OutlinedTextField(
                                        value = ibkrPinnedCertSha256,
                                        onValueChange = { ibkrPinnedCertSha256 = it.trim(); isConfigDirty = true },
                                        label = { Text(if (isZh) "网关 TLS 证书 SHA-256 指纹（64 位十六进制）" else "Pinned Gateway SHA-256 Fingerprint (64 hex)") },
                                        visualTransformation = sensitiveTransformation,
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier.fillMaxWidth(),
                                    )
                                    Spacer(modifier = Modifier.height(6.dp))
                                    OutlinedButton(
                                        onClick = { viewModel.probeIbkrGatewayCertSha256(ibkrGatewayUrl) },
                                        enabled = !state.isBusy && ibkrGatewayUrl.isNotBlank(),
                                        modifier = Modifier.fillMaxWidth().heightIn(min = 42.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(if (isZh) "探测并填充当前网关 SHA-256 指纹" else "Probe Gateway SHA-256 Fingerprint", color = colors.accent)
                                    }
                                    if (state.probedCertNeedsManualVerify && ibkrPinnedCertSha256.isNotBlank()) {
                                        Spacer(modifier = Modifier.height(6.dp))
                                        Surface(
                                            shape = RoundedCornerShape(10.dp),
                                            color = colors.statusWarnSoft,
                                            border = BorderStroke(1.dp, colors.statusWarn.copy(alpha = 0.55f)),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Text(
                                                text = if (isZh) {
                                                    "安全提示：该 SHA-256 指纹来自首次未验证网络探测。请在您的电脑/NAS 网关终端核对证书指纹完全一致后再点击「保存配置」。"
                                                } else {
                                                    "Security Warning: This SHA-256 fingerprint came from an unauthenticated network probe. Verify it against your local Gateway host before saving."
                                                },
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.statusWarn,
                                                modifier = Modifier.padding(10.dp),
                                            )
                                        }
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = ibkrLiveAccountIdInput,
                                onValueChange = { ibkrLiveAccountIdInput = it.uppercase(Locale.US); isConfigDirty = true },
                                label = { Text(if (isZh) "IBKR 账户编号（可选，如 U1234567）" else "IBKR Account ID (Optional)") },
                                visualTransformation = sensitiveTransformation,
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = {
                                        viewModel.saveIbkrLiveConfig(
                                            config = IbkrLiveConfig(
                                                mode = ibkrLiveMode,
                                                gatewayBaseUrl = ibkrGatewayUrl.trim(),
                                                allowSelfSignedLanCert = ibkrAllowSelfSigned,
                                                pinnedCertSha256 = ibkrPinnedCertSha256.trim(),
                                                oauthClientId = ibkrOAuthClientId.trim(),
                                                oauthKeyId = ibkrOAuthKeyId.trim(),
                                                accountId = ibkrLiveAccountIdInput.trim(),
                                            ),
                                            privateKeyPem = ibkrOAuthPrivateKeyPem.takeIf { it.isNotBlank() },
                                        )
                                        ibkrOAuthPrivateKeyPem = ""
                                        isConfigDirty = false
                                    },
                                    enabled = !state.isBusy,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 46.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Text(if (isZh) "保存配置" else "Save Config")
                                }
                                OutlinedButton(
                                    onClick = { viewModel.testIbkrLiveConnection() },
                                    enabled = !state.isBusy && state.ibkrLiveStatus.connected,
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 46.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Text(if (isZh) "测试连接" else "Test Auth", color = colors.accent)
                                }
                            }
                            if (state.ibkrLiveStatus.connected) {
                                Spacer(modifier = Modifier.height(8.dp))
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    OutlinedButton(
                                        onClick = { viewModel.refreshIbkrLiveAccountsAndOrders() },
                                        enabled = !state.isBusy,
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 44.dp),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(if (isZh) "拉取实盘账户与委托" else "Fetch Live Data", color = colors.accent)
                                    }
                                    OutlinedButton(
                                        onClick = { viewModel.disconnectIbkrLive() },
                                        modifier = Modifier.heightIn(min = 44.dp),
                                        shape = RoundedCornerShape(12.dp),
                                    ) {
                                        Text(if (isZh) "断开" else "Disconnect", color = colors.statusDanger)
                                    }
                                }
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            // IBKR Mobile Fallback Handoff Button (zero clipboard copy in Privacy Mode; never copies stale query)
                            val explicitDraftSym = state.orderDraft.symbol.trim()
                            val canCopyCurrentSessionSymbol = !privacyMasked && explicitDraftSym.isNotBlank()
                            OutlinedButton(
                                onClick = {
                                    if (canCopyCurrentSessionSymbol) {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                                        cm?.setPrimaryClip(ClipData.newPlainText("ticker", explicitDraftSym))
                                    }
                                    onBeforeExternalActivity()
                                    val launchIntent = context.packageManager.getLaunchIntentForPackage("at.interactivebrokers.ibmobile")
                                    if (launchIntent != null) {
                                        runCatching { context.startActivity(launchIntent) }
                                    } else {
                                        runCatching {
                                            context.startActivity(
                                                Intent(Intent.ACTION_VIEW, "https://www.interactivebrokers.com/portal".toUri()),
                                            )
                                        }
                                    }
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 44.dp)
                                    .testTag("btn_open_ibkr_mobile"),
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.borderStrong),
                            ) {
                                Icon(Icons.Rounded.PhoneAndroid, null, modifier = Modifier.size(16.dp), tint = colors.inkPrimary)
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = if (canCopyCurrentSessionSymbol) {
                                        if (isZh) "打开 IBKR Mobile（已复制代码）" else "Open IBKR Mobile (Copies Ticker)"
                                    } else {
                                        if (isZh) "打开 IBKR Mobile" else "Open IBKR Mobile"
                                    },
                                    color = colors.inkPrimary,
                                )
                            }
                        }
                    }

                    // Part B: User-Controllable IBKR Gateway + Flex Readable API Data Scope Matrix
                    item {
                        IbkrReadableScopesCard(
                            gatewayScopes = state.readableScopes.ibkrGateway,
                            flexScopes = state.readableScopes.ibkrFlex,
                            feed = state.ibkrReadableFeed,
                            isLoadingFeed = state.isLoadingReadableFeed,
                            gatewayConnected = state.ibkrLiveStatus.connected,
                            privacyMasked = privacyMasked,
                            isZh = isZh,
                            onUpdateGateway = { tr -> viewModel.updateBrokerReadableScopes { it.copy(ibkrGateway = tr(it.ibkrGateway)) } },
                            onUpdateFlex = { tr -> viewModel.updateBrokerReadableScopes { it.copy(ibkrFlex = tr(it.ibkrFlex)) } },
                            onPreset = { viewModel.applyBrokerReadableScopePreset(it) },
                            onFetchFeed = { viewModel.loadBrokerReadableFeed(BrokerProviderId.IBKR_LIVE) },
                        )
                    }

                    state.ibkrLiveAccounts.forEachIndexed { idx, acc ->
                        item {
                            BrokerAccountSummaryCard(account = acc, accountIndex = idx + 1, privacyMasked = privacyMasked, isZh = isZh)
                        }
                    }

                    if (state.ibkrLiveWorkingOrders.isNotEmpty()) {
                        item {
                            WorkingOrdersSectionCard(
                                title = if (isZh) "盈透在途委托" else "IBKR Working Orders",
                                orders = state.ibkrLiveWorkingOrders,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                                canCancelOrder = { ord ->
                                    state.brokerLiveTradingBetaEnabled && !state.brokerReadOnlyLock && !needsOrderCheck && !state.isBusy &&
                                        ord.accountId.isNotBlank() &&
                                        ord.isSupportedSingleLegEquity &&
                                        ord.secType == "STK" &&
                                        (ord.conid ?: 0L) > 0L
                                },
                                onRequestCancel = { ord ->
                                    if (ord.accountId.isNotBlank()) {
                                        pendingCancelOrder = PendingCancelDialogState(
                                            provider = BrokerProviderId.IBKR_LIVE,
                                            accountId = ord.accountId,
                                            order = ord,
                                            sessionVersion = state.connectionSessionVersion,
                                        )
                                    }
                                },
                            )
                        }
                    }

                    // Card 2: Official Flex Read-Only Statements (preserved 100% intact)
                    item {
                        SectionCard(
                            title = if (isZh) "官方 Flex 只读对账单导入" else "Interactive Brokers Flex Web Service (Read-Only)",
                            subtitle = if (isZh) {
                                "无需网关：使用官方只读对账令牌自动拉取股票、期权、分红、利息与税费并安全导入本机账本。"
                            } else {
                                "Zero-gateway official read-only statements (stocks, options, dividends, interest, fees) with 1019 retry."
                            },
                            trailing = {
                                StatusPill(
                                    text = if (state.ibkrStatus.connected) {
                                        if (isZh) "已配置" else "Configured"
                                    } else {
                                        if (isZh) "未配置" else "Not Set"
                                    },
                                    color = if (state.ibkrStatus.connected) colors.statusOk else colors.inkMuted,
                                    backgroundColor = if (state.ibkrStatus.connected) colors.statusOkSoft else colors.elevated,
                                )
                            },
                        ) {
                            OutlinedTextField(
                                value = ibkrFlexToken,
                                onValueChange = { ibkrFlexToken = it },
                                label = { Text(if (isZh) "只读对账令牌" else "Flex Token") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(8.dp))
                            OutlinedTextField(
                                value = ibkrQueryId,
                                onValueChange = { ibkrQueryId = it },
                                label = { Text(if (isZh) "查询模板编号" else "Flex Query ID") },
                                visualTransformation = sensitiveTransformation,
                                singleLine = true,
                                colors = gildstepFieldColors(),
                                modifier = Modifier.fillMaxWidth(),
                            )
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Button(
                                    onClick = {
                                        if (ibkrFlexToken.isNotBlank() && ibkrQueryId.isNotBlank()) {
                                            viewModel.saveAndFetchIbkrFlex(ibkrFlexToken, ibkrQueryId)
                                        } else {
                                            viewModel.refreshIbkrFlex()
                                        }
                                    },
                                    enabled = !state.isBusy && ((ibkrFlexToken.isNotBlank() && ibkrQueryId.isNotBlank()) || state.ibkrStatus.connected),
                                    modifier = Modifier
                                        .weight(1f)
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Text(if (isZh) "拉取对账单" else "Fetch Statement")
                                }
                                if (state.ibkrStatus.connected) {
                                    OutlinedButton(
                                        onClick = {
                                            ibkrFlexToken = ""
                                            ibkrQueryId = ""
                                            viewModel.disconnectIbkrFlex()
                                        },
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(12.dp),
                                    ) {
                                        Text(if (isZh) "清除" else "Clear", color = colors.statusDanger)
                                    }
                                }
                            }
                            if (state.ibkrAccount != null) {
                                val flexPositionsCount = state.ibkrFlexAccounts.ifEmpty { listOfNotNull(state.ibkrAccount) }
                                    .sumOf { it.positions.size }
                                Spacer(modifier = Modifier.height(10.dp))
                                // P2 #1: Transaction import button shows ONLY actual importable transaction count
                                OutlinedButton(
                                    onClick = { viewModel.importBrokerSnapshotToLedger(BrokerProviderId.IBKR_FLEX, allowPositionSnapshot = false) },
                                    enabled = canImport && state.ibkrTransactions.isNotEmpty(),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Text(
                                        text = if (isZh) {
                                            if (state.ibkrTransactions.isNotEmpty()) {
                                                "导入成交流水（${state.ibkrTransactions.size} 笔）"
                                            } else {
                                                "当前对账单无成交流水（0 笔）"
                                            }
                                        } else {
                                            if (state.ibkrTransactions.isNotEmpty()) {
                                                "Import Flex Transactions (${state.ibkrTransactions.size})"
                                            } else {
                                                "No Flex Transactions to Import (0)"
                                            }
                                        },
                                        color = colors.accent,
                                    )
                                }
                                if (flexPositionsCount > 0) {
                                    Spacer(modifier = Modifier.height(8.dp))
                                    // P2 #1: Explicit separate Position Delta Calibration Preview & Confirm Entry!
                                    OutlinedButton(
                                        onClick = { viewModel.previewBrokerSnapshotCalibration(BrokerProviderId.IBKR_FLEX) },
                                        enabled = !state.isBusy,
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .heightIn(min = 44.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        border = BorderStroke(1.dp, colors.borderStrong),
                                    ) {
                                        Text(
                                            text = if (isZh) {
                                                "持仓差额校准预览 / 导入（$flexPositionsCount 项持仓）"
                                            } else {
                                                "Position Delta Calibration Preview ($flexPositionsCount positions)"
                                            },
                                            color = colors.inkPrimary,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    state.ibkrFlexAccounts.ifEmpty { listOfNotNull(state.ibkrAccount) }.forEachIndexed { idx, acc ->
                        item {
                            BrokerAccountSummaryCard(account = acc, accountIndex = idx + 1, privacyMasked = privacyMasked, isZh = isZh)
                        }
                    }
                }

                // =============================================================
                // TAB 3: LIVE TRADE (`实盘下单`) — Preview + Mandatory 2-Step Confirm
                // =============================================================
                BrokerConnectTab.LIVE_TRADE -> {
                    item {
                        val draft = state.orderDraft
                        val activeProvider = if (draft.provider == BrokerProviderId.IBKR_LIVE) {
                            BrokerProviderId.IBKR_LIVE
                        } else {
                            BrokerProviderId.SCHWAB
                        }
                        val availableAccounts: List<Pair<String, String>> = when (activeProvider) {
                            BrokerProviderId.SCHWAB -> state.schwabAccounts
                                .filter { it.accountHash.isNotBlank() }
                                .mapIndexed { idx, acc ->
                                    // P1 #8: Under Privacy Mask, replace BOTH accountName AND accountId with safe indexed label!
                                    val label = if (privacyMasked) {
                                        if (isZh) "嘉信账户 #${idx + 1}" else "Schwab Account #${idx + 1}"
                                    } else {
                                        "${acc.accountName} (${acc.accountId})"
                                    }
                                    acc.accountHash to label
                                }
                            BrokerProviderId.IBKR_LIVE -> state.ibkrLiveAccounts.mapIndexed { idx, acc ->
                                val label = if (privacyMasked) {
                                    if (isZh) "盈透账户 #${idx + 1}" else "IBKR Account #${idx + 1}"
                                } else {
                                    "${acc.accountName} (${acc.accountId})"
                                }
                                acc.accountId to label
                            }
                            BrokerProviderId.IBKR_FLEX -> emptyList()
                        }

                        SectionCard(
                            title = if (isZh) "美股实盘委托单（Beta）" else "US Equity Live Order Ticket (Beta)",
                            subtitle = if (isZh) {
                                "Beta 实验功能，仅建议用于测试。须先预演核对金额与提示，并经二次确认弹窗后才会发送至所选券商。"
                            } else {
                                "Beta experimental feature for testing only. Preview order impact and confirm in the 2-step dialog before routing to your broker."
                            },
                            borderColor = colors.accentBorder,
                            trailing = {
                                StatusPill(
                                    text = "Beta",
                                    color = colors.statusWarn,
                                    backgroundColor = colors.statusWarnSoft,
                                )
                            },
                        ) {
                            // Provider Selector (`嘉信理财 Schwab` | `盈透证券 IBKR`)
                            SegmentedPillBar(
                                items = listOf(BrokerProviderId.SCHWAB, BrokerProviderId.IBKR_LIVE),
                                selectedItem = activeProvider,
                                onSelect = { prov ->
                                    val defaultAcct = when (prov) {
                                        BrokerProviderId.SCHWAB -> state.schwabAccounts.singleOrNull { it.accountHash.isNotBlank() }?.accountHash.orEmpty()
                                        BrokerProviderId.IBKR_LIVE -> state.ibkrOrderAccount().orEmpty()
                                        BrokerProviderId.IBKR_FLEX -> ""
                                    }
                                    viewModel.updateOrderDraft { it.copy(provider = prov, accountId = defaultAcct) }
                                },
                                labelProvider = { p ->
                                    if (p == BrokerProviderId.SCHWAB) {
                                        if (isZh) "嘉信理财 Schwab" else "Schwab"
                                    } else {
                                        if (isZh) "盈透证券 IBKR" else "IBKR"
                                    }
                                },
                                equalWidth = true,
                            )

                            Spacer(modifier = Modifier.height(10.dp))
                            if (availableAccounts.isNotEmpty()) {
                                val matchedSelected = availableAccounts.firstOrNull { it.first == draft.accountId }
                                // P1 #4: Auto-align stale/blank draft.accountId to an explicit user choice — NEVER visually fake selection!
                                LaunchedEffect(availableAccounts, draft.accountId) {
                                    if (matchedSelected == null && availableAccounts.size == 1) {
                                        viewModel.updateOrderDraft { it.copy(accountId = availableAccounts.first().first) }
                                    }
                                }
                                Text(
                                    text = if (isZh) "交易账户" else "Broker Account",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = colors.inkMuted,
                                )
                                Spacer(modifier = Modifier.height(4.dp))
                                if (matchedSelected != null) {
                                    SegmentedPillBar(
                                        items = availableAccounts,
                                        selectedItem = matchedSelected,
                                        onSelect = { pair -> viewModel.updateOrderDraft { it.copy(accountId = pair.first) } },
                                        labelProvider = { it.second },
                                    )
                                } else {
                                    Text(
                                        text = if (isZh) "请选择一个已验证交易账户：" else "Select a verified trading account:",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = colors.statusWarn,
                                    )
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        availableAccounts.forEach { pair ->
                                            OutlinedButton(
                                                onClick = { viewModel.updateOrderDraft { it.copy(accountId = pair.first) } },
                                                shape = RoundedCornerShape(10.dp),
                                                border = BorderStroke(1.dp, colors.accentBorder),
                                            ) {
                                                Text(pair.second, color = colors.accent)
                                            }
                                        }
                                    }
                                }
                            } else {
                                OutlinedTextField(
                                    value = draft.accountId,
                                    onValueChange = { v -> viewModel.updateOrderDraft { it.copy(accountId = v) } },
                                    label = {
                                        Text(
                                            if (activeProvider == BrokerProviderId.SCHWAB) {
                                                if (isZh) "嘉信账户标识（刷新后选择）" else "Schwab account ID"
                                            } else {
                                                if (isZh) "盈透账户编号（如 U1234567）" else "IBKR Account ID"
                                            },
                                        )
                                    },
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.fillMaxWidth(),
                                )
                            }

                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OutlinedTextField(
                                    value = if (privacyMasked) "" else draft.symbol,
                                    onValueChange = { s ->
                                        if (!privacyMasked) {
                                            viewModel.updateOrderDraft { it.copy(symbol = s.uppercase(Locale.US)) }
                                        }
                                    },
                                    enabled = !privacyMasked,
                                    label = { Text(if (isZh) "标的代码（如 NVDA / QQQ）" else "Symbol (e.g. NVDA, QQQ)") },
                                    placeholder = if (privacyMasked) ({ Text(PrivacyFormatters.PRIVACY_MASK) }) else null,
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("input_live_order_symbol"),
                                )
                                OutlinedButton(
                                    onClick = {
                                        if (!privacyMasked && draft.symbol.isNotBlank()) {
                                            viewModel.loadSchwabMarketData(
                                                symbol = draft.symbol,
                                                interval = state.selectedInterval,
                                                fromDraft = true,
                                                privacyMasked = privacyMasked,
                                            )
                                        }
                                    },
                                    enabled = !state.isBusy && !privacyMasked && draft.symbol.isNotBlank(),
                                    modifier = Modifier.heightIn(min = 52.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Icon(Icons.Rounded.Search, null, modifier = Modifier.size(18.dp), tint = colors.accent)
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(if (isZh) "查价" else "Quote", color = colors.accent)
                                }
                            }
                            if (!privacyMasked) {
                                state.extendedQuote?.takeIf { it.symbol.equals(draft.symbol.trim(), ignoreCase = true) }?.let { q ->
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = if (isZh) {
                                            "参考现价：$${formatIndexLevel2dp(q.lastPriceScaled)} · 买一 ${q.bidPriceScaled?.let { formatIndexLevel2dp(it) } ?: "--"} / 卖一 ${q.askPriceScaled?.let { formatIndexLevel2dp(it) } ?: "--"}"
                                        } else {
                                            "Last: $${formatIndexLevel2dp(q.lastPriceScaled)} · Bid ${q.bidPriceScaled?.let { formatIndexLevel2dp(it) } ?: "--"} / Ask ${q.askPriceScaled?.let { formatIndexLevel2dp(it) } ?: "--"}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.accent,
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(10.dp))
                            // Side (`买入 BUY` / `卖出 SELL`)
                            SegmentedPillBar(
                                items = BrokerOrderSide.entries,
                                selectedItem = draft.side,
                                onSelect = { s -> viewModel.updateOrderDraft { it.copy(side = s) } },
                                labelProvider = { s ->
                                    if (s == BrokerOrderSide.BUY) {
                                        if (isZh) "买入 BUY" else "BUY"
                                    } else {
                                        if (isZh) "卖出 SELL" else "SELL"
                                    }
                                },
                                equalWidth = true,
                            )

                            Spacer(modifier = Modifier.height(8.dp))
                            // Order Type (`市价 | 限价 | 止损 | 止损限价`)
                            SegmentedPillBar(
                                items = BrokerOrderType.entries,
                                selectedItem = draft.orderType,
                                onSelect = { ot -> viewModel.updateOrderDraft { it.copy(orderType = ot) } },
                                labelProvider = { ot ->
                                    when (ot) {
                                        BrokerOrderType.MARKET -> if (isZh) "市价" else "MKT"
                                        BrokerOrderType.LIMIT -> if (isZh) "限价" else "LMT"
                                        BrokerOrderType.STOP -> if (isZh) "止损" else "STP"
                                        BrokerOrderType.STOP_LIMIT -> if (isZh) "止损限价" else "STP-LMT"
                                    }
                                },
                                equalWidth = true,
                            )

                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                OutlinedTextField(
                                    value = draft.quantityDecimal,
                                    onValueChange = { q -> viewModel.updateOrderDraft { it.copy(quantityDecimal = q) } },
                                    label = { Text(if (isZh) "委托数量（股）" else "Quantity") },
                                    visualTransformation = sensitiveTransformation,
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("input_live_order_qty"),
                                )
                                if (draft.orderType == BrokerOrderType.LIMIT || draft.orderType == BrokerOrderType.STOP_LIMIT) {
                                    OutlinedTextField(
                                        value = draft.limitPriceDecimal.orEmpty(),
                                        onValueChange = { p -> viewModel.updateOrderDraft { it.copy(limitPriceDecimal = p) } },
                                        label = { Text(if (isZh) "限价 ($)" else "Limit ($)") },
                                        visualTransformation = sensitiveTransformation,
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier
                                            .weight(1f)
                                            .testTag("input_live_order_limit"),
                                    )
                                }
                                if (draft.orderType == BrokerOrderType.STOP || draft.orderType == BrokerOrderType.STOP_LIMIT) {
                                    OutlinedTextField(
                                        value = draft.stopPriceDecimal.orEmpty(),
                                        onValueChange = { p -> viewModel.updateOrderDraft { it.copy(stopPriceDecimal = p) } },
                                        label = { Text(if (isZh) "止损价 ($)" else "Stop ($)") },
                                        visualTransformation = sensitiveTransformation,
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                        singleLine = true,
                                        colors = gildstepFieldColors(),
                                        modifier = Modifier
                                            .weight(1f)
                                            .testTag("input_live_order_stop"),
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))
                            // TIF (`当日 DAY` | `撤销前有效 GTC`)
                            SegmentedPillBar(
                                items = BrokerOrderTif.entries,
                                selectedItem = draft.tif,
                                onSelect = { t -> viewModel.updateOrderDraft { it.copy(tif = t) } },
                                labelProvider = { t ->
                                    if (t == BrokerOrderTif.DAY) {
                                        if (isZh) "当日有效 (DAY)" else "DAY"
                                    } else {
                                        if (isZh) "撤销前有效 (GTC)" else "GTC"
                                    }
                                },
                                equalWidth = true,
                            )

                            Spacer(modifier = Modifier.height(12.dp))
                            Button(
                                onClick = { viewModel.previewLiveOrder(privacyMasked = privacyMasked) },
                                enabled = !privacyMasked && !state.isBusy && !state.isPreviewBusy && draft.symbol.isNotBlank() && draft.quantityDecimal.isNotBlank(),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 48.dp)
                                    .testTag("btn_broker_preview_order"),
                                shape = RoundedCornerShape(12.dp),
                                colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                            ) {
                                Text(if (isZh) "预演订单（检查金额与风控提示）" else "Preview Order")
                            }
                        }
                    }

                    // Preview Card + Mandatory 2-Step Submit Trigger
                    state.orderPreview?.let { preview ->
                        item {
                            SectionCard(
                                title = if (isZh) "委托预演结果" else "Order Preview Summary",
                                borderColor = if (preview.canSubmit) colors.statusOk else colors.statusWarn,
                            ) {
                                val orderAmountText = (preview.orderAmountUsd ?: preview.estimatedTotalUsd)?.let { v ->
                                    if (privacyMasked) PrivacyFormatters.PRIVACY_MASK
                                    else String.format(Locale.US, "$%,.2f", v)
                                } ?: "--"
                                val totalText = preview.estimatedTotalUsd?.let { v ->
                                    if (privacyMasked) PrivacyFormatters.PRIVACY_MASK
                                    else String.format(Locale.US, "$%,.2f", v)
                                } ?: "--"
                                val maskedPreviewSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else preview.symbol
                                val maskedPreviewSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else preview.side.name
                                Text(
                                    text = "$maskedPreviewSymbol · $maskedPreviewSide ${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else preview.quantityDecimal} (${preview.orderType.name})",
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = colors.inkPrimary,
                                )
                                preview.resolvedConid?.let { cid ->
                                    Text(
                                        text = if (privacyMasked) {
                                            if (isZh) "锁定合约：${PrivacyFormatters.PRIVACY_MASK}" else "Frozen Contract: ${PrivacyFormatters.PRIVACY_MASK}"
                                        } else if (isZh) {
                                            "锁定合约：conid $cid · ${preview.resolvedExchange.orEmpty()} (${preview.resolvedCurrency.orEmpty()})"
                                        } else {
                                            "Frozen Contract: conid $cid · ${preview.resolvedExchange.orEmpty()} (${preview.resolvedCurrency.orEmpty()})"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                Spacer(modifier = Modifier.height(4.dp))
                                Text(
                                    text = if (isZh) "预估成交额：$orderAmountText · 预估总计：$totalText" else "Order Amount: $orderAmountText · Est. Total: $totalText",
                                    style = GildstepType.tabularLabel,
                                    color = colors.inkSecondary,
                                )
                                (preview.commissionEstimate ?: preview.commissionUsd?.let { String.format(Locale.US, "$%,.2f", it) })?.let { comm ->
                                    Text(
                                        text = if (isZh) {
                                            "预估佣金：${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else comm}"
                                        } else {
                                            "Commission Estimate: ${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else comm}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                                if (preview.warnings.isNotEmpty()) {
                                    Spacer(modifier = Modifier.height(6.dp))
                                    if (privacyMasked) {
                                        Text(
                                            text = if (isZh) "• 存在 ${preview.warnings.size} 条风控提示（请关闭隐私脱敏后查看详情）" else "• ${preview.warnings.size} warning(s) hidden in Privacy Mask mode",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = colors.statusWarn,
                                        )
                                    } else {
                                        preview.warnings.forEach { warn ->
                                            Text(
                                                text = "• $warn",
                                                style = MaterialTheme.typography.bodySmall,
                                                color = colors.statusWarn,
                                            )
                                        }
                                    }
                                }
                                Spacer(modifier = Modifier.height(10.dp))
                                Button(
                                    onClick = { showSubmitConfirmDialog = true },
                                    enabled = !needsOrderCheck && viewModel.isCurrentAccount(state, state.orderDraft) && preview.canSubmit && !preview.hasBlockingError && !state.brokerReadOnlyLock && !state.isBusy && !privacyMasked,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 48.dp)
                                        .testTag("btn_broker_open_submit_confirm"),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                                ) {
                                    Icon(Icons.Rounded.Send, null, modifier = Modifier.size(18.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        text = when {
                                            state.brokerReadOnlyLock ->
                                                if (isZh) "只读模式，无法提交" else "Read-only mode"
                                            needsOrderCheck -> if (isZh) "请先核对上一笔交易" else "Check your last order first"
                                            !viewModel.isCurrentAccount(state, state.orderDraft) ->
                                                if (isZh) "请先刷新并选择券商账户" else "Refresh and select a broker account"
                                            privacyMasked ->
                                                if (isZh) "请先关闭隐私脱敏核对委托参数" else "Disable Privacy Mask to Confirm"
                                            else ->
                                                if (isZh) "确认并提交委托" else "Review & Submit Live Order"
                                        },
                                    )
                                }
                            }
                        }
                    }

                    // Only complete, verified executions can be booked from a receipt.
                    state.lastOrderReceipt?.let { receipt ->
                        item {
                            val maskedOrderRef = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "#${receipt.orderId}"
                            SectionCard(
                                title = if (isZh) "最新委托回执" else "Latest Order Receipt",
                                borderColor = if (receipt.isVerifiedFilledExecution) colors.statusOk else colors.accentBorder,
                                trailing = {
                                    StatusPill(
                                        receipt.status,
                                        if (receipt.isVerifiedFilledExecution) colors.statusOk else colors.accent,
                                        if (receipt.isVerifiedFilledExecution) colors.statusOkSoft else colors.accentSoft,
                                    )
                                },
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Icon(
                                        Icons.Rounded.CheckCircle,
                                        null,
                                        tint = if (receipt.isVerifiedFilledExecution) colors.statusOk else colors.accent,
                                        modifier = Modifier.size(18.dp),
                                    )
                                    val maskedReceiptSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else receipt.symbol
                                    val maskedReceiptSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else receipt.side.name
                                    Text(
                                        text = "$maskedReceiptSymbol · $maskedReceiptSide ${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else receipt.quantityDecimal} · $maskedOrderRef",
                                        style = GildstepType.tabularLabel.copy(fontWeight = FontWeight.SemiBold),
                                        color = colors.inkPrimary,
                                    )
                                }
                                Spacer(modifier = Modifier.height(6.dp))
                                if (receipt.isVerifiedFilledExecution) {
                                    Text(
                                        text = if (isZh) {
                                            "券商已确认成交：${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "${receipt.filledQuantityDecimal} 股 @ $${receipt.avgFillPriceDecimal}"}"
                                        } else {
                                            "Verified Fill: ${if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "${receipt.filledQuantityDecimal} @ $${receipt.avgFillPriceDecimal}"}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.statusOk,
                                    )
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Button(
                                        onClick = { viewModel.recordVerifiedFilledOrderToLedger(receipt) },
                                        enabled = !state.isBusy,
                                        modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                    ) {
                                        Text(if (isZh) "同步已成交记录至账本" else "Auto-Book Verified Fill")
                                    }
                                } else {
                                    Text(
                                        text = brokerBookingGuidance(isZh),
                                        style = MaterialTheme.typography.bodySmall,
                                        color = if (receipt.requiresReconciliation) colors.statusWarn else colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }

                    // Active Working Orders across Schwab & IBKR Live (P0 #4: strict per-order accountId)
                    if (state.schwabWorkingOrders.isNotEmpty()) {
                        item {
                            WorkingOrdersSectionCard(
                                title = if (isZh) "嘉信在途委托" else "Schwab Working Orders",
                                orders = state.schwabWorkingOrders,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                                canCancelOrder = { ord ->
                                    state.brokerLiveTradingBetaEnabled && !state.brokerReadOnlyLock && !needsOrderCheck && !state.isBusy &&
                                        ord.accountId.isNotBlank() &&
                                        ord.isSupportedSingleLegEquity
                                },
                                onRequestCancel = { ord ->
                                    if (ord.accountId.isNotBlank()) {
                                        pendingCancelOrder = PendingCancelDialogState(
                                            provider = BrokerProviderId.SCHWAB,
                                            accountId = ord.accountId,
                                            order = ord,
                                            sessionVersion = state.connectionSessionVersion,
                                        )
                                    }
                                },
                            )
                        }
                    }
                    if (state.ibkrLiveWorkingOrders.isNotEmpty()) {
                        item {
                            WorkingOrdersSectionCard(
                                title = if (isZh) "盈透在途委托" else "IBKR Working Orders",
                                orders = state.ibkrLiveWorkingOrders,
                                privacyMasked = privacyMasked,
                                isZh = isZh,
                                canCancelOrder = { ord ->
                                    state.brokerLiveTradingBetaEnabled && !state.brokerReadOnlyLock && !needsOrderCheck && !state.isBusy &&
                                        ord.accountId.isNotBlank() &&
                                        ord.isSupportedSingleLegEquity &&
                                        ord.secType == "STK" &&
                                        (ord.conid ?: 0L) > 0L
                                },
                                onRequestCancel = { ord ->
                                    if (ord.accountId.isNotBlank()) {
                                        pendingCancelOrder = PendingCancelDialogState(
                                            provider = BrokerProviderId.IBKR_LIVE,
                                            accountId = ord.accountId,
                                            order = ord,
                                            sessionVersion = state.connectionSessionVersion,
                                        )
                                    }
                                },
                            )
                        }
                    }
                }

                // =============================================================
                // TAB 4: QUOTES, FULL K-LINE (MA/BOLL/VOL/MACD/RSI/KDJ) & OPTIONS
                // =============================================================
                BrokerConnectTab.QUOTES_AND_OPTIONS -> {
                    item {
                        SectionCard(
                            title = if (isZh) "盘前盘后行情、K线与期权链" else "Extended Quotes, K-Lines & Option Chain",
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                OutlinedTextField(
                                    value = symbolInput,
                                    onValueChange = { symbolInput = it.uppercase(Locale.US) },
                                    label = { Text(if (isZh) "美股代码（如 NVDA / AAPL）" else "US Symbol (e.g. NVDA, AAPL)") },
                                    visualTransformation = sensitiveTransformation,
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.weight(1f),
                                )
                                Button(
                                    onClick = { viewModel.loadSchwabMarketData(symbolInput, state.selectedInterval, privacyMasked = privacyMasked) },
                                    enabled = !state.isBusy && symbolInput.isNotBlank(),
                                    modifier = Modifier.heightIn(min = 52.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                                ) {
                                    Text(if (isZh) "查询" else "Load")
                                }
                            }
                            Spacer(modifier = Modifier.height(10.dp))
                            SegmentedPillBar(
                                items = BrokerPriceHistoryInterval.entries.filter { it != BrokerPriceHistoryInterval.M1 },
                                selectedItem = state.selectedInterval.takeIf { it != BrokerPriceHistoryInterval.M1 }
                                    ?: BrokerPriceHistoryInterval.M5,
                                onSelect = { interval -> viewModel.loadSchwabMarketData(symbolInput, interval, privacyMasked = privacyMasked) },
                                labelProvider = { it.label },
                            )
                        }
                    }

                    val hideQuoteForPrivacy = isSensitiveDraftMarketData(
                        privacyMasked = privacyMasked,
                        artifactFromDraft = state.extendedQuoteFromDraft || state.marketDataFromDraft,
                        artifactSymbol = state.extendedQuote?.symbol,
                        marketDataRequestedSymbol = state.marketDataRequestedSymbol,
                        orderDraftSymbol = state.orderDraft.symbol,
                    )
                    val chartSymbol = state.priceHistory?.symbol ?: state.publicFallbackChartSnapshot?.symbol
                    val chartFromDraft = state.priceHistoryFromDraft || state.publicChartFromDraft || state.marketDataFromDraft
                    val hideChartForPrivacy = isSensitiveDraftMarketData(
                        privacyMasked = privacyMasked,
                        artifactFromDraft = chartFromDraft,
                        artifactSymbol = chartSymbol,
                        marketDataRequestedSymbol = state.marketDataRequestedSymbol,
                        orderDraftSymbol = state.orderDraft.symbol,
                    )
                    val hideOptionChainForPrivacy = isSensitiveDraftMarketData(
                        privacyMasked = privacyMasked,
                        artifactFromDraft = state.optionChainFromDraft || state.marketDataFromDraft,
                        artifactSymbol = state.optionChain?.underlyingSymbol,
                        marketDataRequestedSymbol = state.marketDataRequestedSymbol,
                        orderDraftSymbol = state.orderDraft.symbol,
                    )
                    if (!hideQuoteForPrivacy) {
                        state.extendedQuote?.let { q ->
                            item {
                                SectionCard(
                                    title = "${q.assetName} (${q.symbol})",
                                subtitle = if (isZh) "含盘前盘后与基本面指标" else "Includes extended hours & fundamentals",
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(
                                        text = formatIndexLevel2dp(q.lastPriceScaled),
                                        style = GildstepType.heroAmount,
                                        color = colors.inkPrimary,
                                    )
                                    q.peRatioMillis?.let { pe ->
                                        StatusPill(
                                            text = "PE ${pe / 1000.0}",
                                            color = colors.accent,
                                            backgroundColor = colors.accentSoft,
                                        )
                                    }
                                }
                                Spacer(modifier = Modifier.height(8.dp))
                                q.preMarketPriceScaled?.let { pre ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(if (isZh) "盘前价" else "Pre-Market", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(formatIndexLevel2dp(pre), style = GildstepType.tableNumber, color = colors.inkPrimary)
                                            q.preMarketChangeBps?.let { PnlBadge(bps = it) }
                                        }
                                    }
                                }
                                q.afterHoursPriceScaled?.let { ah ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                    ) {
                                        Text(if (isZh) "盘后价" else "After-Hours", style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
                                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                            Text(formatIndexLevel2dp(ah), style = GildstepType.tableNumber, color = colors.inkPrimary)
                                            q.afterHoursChangeBps?.let { PnlBadge(bps = it) }
                                        }
                                    }
                                }
                                if (q.week52LowScaled != null && q.week52HighScaled != null) {
                                    Spacer(modifier = Modifier.height(4.dp))
                                    Text(
                                        text = if (isZh) {
                                            "52周区间：${formatIndexLevel2dp(q.week52LowScaled)} – ${formatIndexLevel2dp(q.week52HighScaled)}"
                                        } else {
                                            "52W Range: ${formatIndexLevel2dp(q.week52LowScaled)} – ${formatIndexLevel2dp(q.week52HighScaled)}"
                                        },
                                        style = GildstepType.tabularLabel,
                                        color = colors.inkMuted,
                                    )
                                }
                            }
                        }
                    }
                    }

                    // Full Professional K-Line reusing `PublicQuoteKlineCard` (Schwab Official or Public Fallback)
                    val hasBrokerChart = state.priceHistory?.bars?.isNotEmpty() == true
                    if (!hideChartForPrivacy && (hasBrokerChart || state.publicFallbackChartSnapshot != null)) {
                        item {
                            val activeChartSnapshot = remember(state.priceHistory, state.extendedQuote, state.publicFallbackChartSnapshot) {
                                state.priceHistory?.takeIf { it.bars.isNotEmpty() }?.let { hist ->
                                    adaptBrokerHistoryToPublicSnapshot(hist, state.extendedQuote)
                                } ?: state.publicFallbackChartSnapshot
                            }
                            if (activeChartSnapshot != null) {
                                PublicQuoteKlineCard(
                                    symbol = activeChartSnapshot.symbol,
                                    displayName = activeChartSnapshot.displayName.ifBlank { activeChartSnapshot.symbol },
                                    market = activeChartSnapshot.market,
                                    currency = activeChartSnapshot.currency,
                                    interval = activeChartSnapshot.interval,
                                    snapshot = activeChartSnapshot,
                                    isLoading = state.isMarketDataBusy,
                                    onSelectInterval = { pubInt ->
                                        viewModel.loadSchwabMarketData(
                                            symbol = activeChartSnapshot.symbol,
                                            interval = mapPublicIntervalToBroker(pubInt),
                                            fromDraft = chartFromDraft,
                                            privacyMasked = privacyMasked,
                                        )
                                    },
                                    onRefresh = {
                                        viewModel.loadSchwabMarketData(
                                            symbol = activeChartSnapshot.symbol,
                                            interval = state.selectedInterval,
                                            fromDraft = chartFromDraft,
                                            privacyMasked = privacyMasked,
                                        )
                                    },
                                    privacyMasked = privacyMasked,
                                )
                            }
                        }
                    } else if (!hideChartForPrivacy && !state.klineSectionStatus.isNullOrBlank()) {
                        item {
                            SectionCard(
                                title = if (isZh) "K线状态" else "K-Line Status",
                            ) {
                                Text(
                                    text = localizedBrokerStatusMessage(state.klineSectionStatus!!, 0, isZh),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }

                    if (!hideOptionChainForPrivacy) {
                        state.optionChain?.let { chain ->
                            item {
                                SectionCard(
                                    title = if (isZh) "${chain.underlyingSymbol} 实时期权链与希腊值" else "${chain.underlyingSymbol} Option Chain & Greeks",
                                    subtitle = chain.expirationDates.firstOrNull()?.let { exp ->
                                        if (isZh) "最近到期日：$exp" else "Nearest expiry: $exp"
                                    },
                                ) {
                                    val combined = (chain.calls.take(4) + chain.puts.take(4))
                                    combined.forEachIndexed { idx, opt ->
                                        if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Row(
                                                modifier = Modifier.fillMaxWidth(),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                            ) {
                                                Text(
                                                    text = "${opt.putCall} ${formatIndexLevel2dp(opt.strikePriceScaled)} (${opt.expirationDate})",
                                                    style = MaterialTheme.typography.titleSmall,
                                                    color = colors.inkPrimary,
                                                )
                                                Text(
                                                    text = "IV ${(opt.impliedVolatilityBps ?: 0) / 100.0}%",
                                                    style = GildstepType.tabularLabel,
                                                    color = colors.accent,
                                                )
                                            }
                                            Text(
                                                text = "Δ ${formatGreekMillis(opt.deltaMillis)} · Γ ${formatGreekMillis(opt.gammaMillis)} · Θ ${formatGreekMillis(opt.thetaMillis)} · ν ${formatGreekMillis(opt.vegaMillis)} · OI ${opt.openInterest}",
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 1. Explicit Risk Warning Dialog before Unlocking Read-Only Safety Lock
    if (showUnlockConfirmDialog && !isAppLocked) {
        AlertDialog(
            onDismissRequest = { showUnlockConfirmDialog = false },
            containerColor = colors.card,
            icon = { Icon(Icons.Rounded.WarningAmber, null, tint = colors.statusWarn) },
            title = { Text(if (isZh) "开启实盘交易？" else "Unlock Live Order Placement?", color = colors.inkPrimary) },
            text = {
                Text(
                    text = if (isZh) {
                        "下单和撤单将影响真实账户。请在每次提交前核对委托，网络中断后先到券商查证。你可以随时切回只读。"
                    } else {
                        "Confirmed orders and cancellations affect your live account. If the connection drops, check with your broker first. You can switch back to read-only at any time."
                    },
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkSecondary,
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        showUnlockConfirmDialog = false
                        viewModel.toggleReadOnlyLock(false)
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusWarn, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("btn_confirm_unlock_broker"),
                ) {
                    Text(if (isZh) "确认开启" else "Enable live trading")
                }
            },
            dismissButton = {
                TextButton(onClick = { showUnlockConfirmDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // 2. Mandatory 2-Step Live Order Submission Confirmation Dialog
    if (showSubmitConfirmDialog && !isAppLocked) {
        val previewSnap = state.orderPreview
        val draft = previewSnap?.frozenDraft ?: state.orderDraft
        val providerLabel = if (draft.provider == BrokerProviderId.SCHWAB) {
            if (isZh) "嘉信理财 Schwab" else "Charles Schwab"
        } else {
            if (isZh) "盈透证券 IBKR" else "Interactive Brokers"
        }
        val rawPriceDetail = when (draft.orderType) {
            BrokerOrderType.MARKET -> if (isZh) "市价成交" else "Market"
            BrokerOrderType.LIMIT -> "$${draft.limitPriceDecimal.orEmpty()}"
            BrokerOrderType.STOP -> "Stop $${draft.stopPriceDecimal.orEmpty()}"
            BrokerOrderType.STOP_LIMIT -> "Stop $${draft.stopPriceDecimal.orEmpty()} / Lmt $${draft.limitPriceDecimal.orEmpty()}"
        }
        val safeAccount = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else {
            state.schwabAccounts.singleOrNull { draft.provider == BrokerProviderId.SCHWAB && it.accountHash == draft.accountId }
                ?.let { "${it.accountName} (${it.accountId})" } ?: draft.accountId
        }
        val safeQty = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else draft.quantityDecimal
        val safePrice = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else rawPriceDetail
        AlertDialog(
            onDismissRequest = { showSubmitConfirmDialog = false },
            containerColor = colors.card,
            icon = { Icon(Icons.Rounded.WarningAmber, null, tint = colors.statusDanger) },
            title = { Text(if (isZh) "二次确认：提交真实券商委托" else "Confirm Live Broker Order", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(if (isZh) "券商：$providerLabel" else "Broker: $providerLabel", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text(if (isZh) "账户：$safeAccount" else "Account: $safeAccount", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text(if (isZh) "标的：${draft.symbol}" else "Symbol: ${draft.symbol}", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    previewSnap?.resolvedConid?.let { cid ->
                        Text(
                            text = if (isZh) "合约：conid $cid · ${previewSnap.resolvedExchange.orEmpty()} (${previewSnap.resolvedCurrency.orEmpty()})" else "Contract: conid $cid · ${previewSnap.resolvedExchange.orEmpty()} (${previewSnap.resolvedCurrency.orEmpty()})",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                    Text(if (isZh) "方向：${draft.side.name}" else "Side: ${draft.side.name}", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text(if (isZh) "数量：$safeQty" else "Qty: $safeQty", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text(if (isZh) "类型：${draft.orderType.name} · 价格：$safePrice · 时效：${draft.tif.name}" else "Type: ${draft.orderType.name} · Price: $safePrice · TIF: ${draft.tif.name}", style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                    if (privacyMasked) {
                        Text(
                            text = if (isZh) "隐私脱敏模式已开启：请先关闭隐私脱敏核对真实数量与价格后再确认提交。" else "Privacy Mask is active: disable Privacy Mask to inspect exact quantity & price before submitting.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showSubmitConfirmDialog = false
                        viewModel.submitLiveOrder(privacyMasked = privacyMasked)
                    },
                    enabled = !privacyMasked && !needsOrderCheck && !state.brokerReadOnlyLock && previewSnap != null && previewSnap.canSubmit && !previewSnap.hasBlockingError,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                    modifier = Modifier.testTag("btn_confirm_submit_live_order"),
                ) {
                    Text(if (isZh) "确认发送委托" else "Submit Order")
                }
            },
            dismissButton = {
                TextButton(onClick = { showSubmitConfirmDialog = false }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // 3. Follow-Up IBKR `replyId` Risk Prompt Confirmation Dialog (P1 #3 & #15: immutable frozenDraft + Privacy Mask block)
    state.pendingIbkrReply?.takeIf { !isAppLocked }?.let { pendingReply ->
        val safeAcct = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else pendingReply.accountId
        val safeQty = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else pendingReply.frozenDraft.quantityDecimal
        AlertDialog(
            onDismissRequest = { viewModel.dismissPendingIbkrReply() },
            containerColor = colors.card,
            icon = { Icon(Icons.Rounded.WarningAmber, null, tint = colors.statusWarn) },
            title = { Text(if (isZh) "盈透风控确认提示" else "IBKR Order Confirmation Prompt", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        text = "${pendingReply.frozenDraft.symbol} · ${pendingReply.frozenDraft.side.name} $safeQty · $safeAcct",
                        style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.SemiBold),
                        color = colors.inkPrimary,
                    )
                    if (privacyMasked) {
                        Text(
                            text = if (isZh) {
                                "隐私脱敏模式已开启：盈透风控提示内容可能包含账户资金与委托金额，已自动隐藏。请关闭隐私脱敏核对后再确认继续提交。"
                            } else {
                                "Privacy Mask active: IBKR confirmation message is hidden to protect account/order figures. Disable Privacy Mask to review and confirm."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    } else {
                        Text(
                            text = pendingReply.replyMessages.joinToString("\n").ifBlank {
                                if (isZh) "盈透要求二次确认该笔委托，是否继续提交？" else "IBKR requires confirmation before routing this order."
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.inkSecondary,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = { viewModel.confirmIbkrOrderReply(pendingReply.replyId, privacyMasked = privacyMasked) },
                    enabled = !privacyMasked && !needsOrderCheck && !state.brokerReadOnlyLock && !state.isBusy,
                    colors = ButtonDefaults.buttonColors(containerColor = colors.accent, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "确认继续提交" else "Confirm & Route")
                }
            },
            dismissButton = {
                TextButton(onClick = { viewModel.dismissPendingIbkrReply() }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }

    // 4. Cancel Working Order Confirmation Dialog (P0 #2/#4 & P1 #15: sessionVersion + symbol/conid + Privacy Mask block)
    pendingCancelOrder?.takeIf { !isAppLocked }?.let { cancelCtx ->
        val provider = cancelCtx.provider
        val accountId = cancelCtx.accountId
        val ord = cancelCtx.order
        val providerLabel = if (provider == BrokerProviderId.SCHWAB) {
            if (isZh) "嘉信理财 Schwab" else "Charles Schwab"
        } else {
            if (isZh) "盈透证券 IBKR" else "Interactive Brokers"
        }
        val remainingScaled = (ord.quantityScaled - ord.filledQuantityScaled).coerceAtLeast(0L)
        val safeAcct = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else accountId
        val safeOrderId = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else "#${ord.orderId}"
        val safeCancelSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.symbol
        val safeCancelSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.side
        val safeRemaining = PrivacyFormatters.formatQuantityScaled(remainingScaled, privacyMasked)
        AlertDialog(
            onDismissRequest = { pendingCancelOrder = null },
            containerColor = colors.card,
            title = { Text(if (isZh) "确认撤销委托？" else "Cancel Working Order?", color = colors.inkPrimary) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(if (isZh) "券商：$providerLabel" else "Broker: $providerLabel", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text(if (isZh) "账户：$safeAcct" else "Account: $safeAcct", style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary)
                    Text("$safeCancelSymbol · ${ord.secType} · $safeCancelSide · ${ord.orderType} ($safeOrderId)", style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                    Text(if (isZh) "剩余未成交数量：$safeRemaining" else "Remaining Qty: $safeRemaining", style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                    if (privacyMasked) {
                        Text(
                            text = if (isZh) "隐私脱敏模式已开启：请关闭隐私脱敏核对委托编号与账户后再确认撤单。" else "Privacy Mask active: disable Privacy Mask to verify order ID and account before cancelling.",
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.statusWarn,
                        )
                    }
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        pendingCancelOrder = null
                        viewModel.cancelLiveOrder(
                            provider = provider,
                            accountId = accountId,
                            orderId = ord.orderId,
                            privacyMasked = privacyMasked,
                            expectedSymbol = ord.symbol,
                            expectedConid = ord.conid,
                            expectedSide = ord.side,
                            expectedSessionVersion = cancelCtx.sessionVersion,
                        )
                    },
                    enabled = !privacyMasked && !needsOrderCheck && !state.brokerReadOnlyLock && !state.isBusy && accountId.isNotBlank(),
                    colors = ButtonDefaults.buttonColors(containerColor = colors.statusDanger, contentColor = colors.onAccent),
                ) {
                    Text(if (isZh) "确认撤单" else "Cancel Order")
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingCancelOrder = null }) {
                    Text(stringResource(R.string.action_cancel), color = colors.inkSecondary)
                }
            },
        )
    }
}

@Composable
private fun WorkingOrdersSectionCard(
    title: String,
    orders: List<BrokerWorkingOrderItem>,
    privacyMasked: Boolean,
    isZh: Boolean,
    canCancelOrder: (BrokerWorkingOrderItem) -> Boolean,
    onRequestCancel: (BrokerWorkingOrderItem) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(title = title) {
        orders.forEachIndexed { idx, ord ->
            if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    val safeOrderSymbol = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.symbol
                    val safeOrderSide = if (privacyMasked) PrivacyFormatters.PRIVACY_MASK else ord.side
                    Text(
                        text = "$safeOrderSymbol · ${ord.secType} · $safeOrderSide · ${ord.orderType}",
                        style = MaterialTheme.typography.titleSmall,
                        color = colors.inkPrimary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (!ord.isSupportedSingleLegEquity) {
                        Text(
                            text = if (isZh) "非单腿美股委托（${ord.secType}），不支持应用内撤单" else "Unsupported non-single-leg equity (${ord.secType}); in-app cancel disabled",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.statusWarn,
                        )
                    }
                    Text(
                        text = PrivacyFormatters.formatQuantityScaled(ord.quantityScaled, privacyMasked),
                        style = GildstepType.tabularLabel,
                        color = colors.inkMuted,
                    )
                    if (ord.isCancellable && ord.accountId.isBlank()) {
                        Text(
                            text = if (isZh) "缺少归属账户编号，请刷新委托后再撤单" else "Missing order account ID; refresh orders to cancel",
                            style = MaterialTheme.typography.labelSmall,
                            color = colors.statusWarn,
                        )
                    }
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    StatusPill(ord.status, colors.accent, colors.accentSoft)
                    if (ord.isCancellable && canCancelOrder(ord)) {
                        OutlinedButton(
                            onClick = { onRequestCancel(ord) },
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(1.dp, colors.statusDanger.copy(alpha = 0.6f)),
                            colors = ButtonDefaults.outlinedButtonColors(contentColor = colors.statusDanger),
                        ) {
                            Icon(Icons.Rounded.Cancel, null, modifier = Modifier.size(14.dp))
                            Spacer(modifier = Modifier.width(3.dp))
                            Text(if (isZh) "撤单" else "Cancel", style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BrokerAccountSummaryCard(
    account: BrokerAccountSnapshot,
    accountIndex: Int = 1,
    privacyMasked: Boolean,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    // P1 #8: Under Privacy Mask, NEVER render raw `accountName` (which may embed `U8362517` or custom nickname!)
    val safeTitle = if (privacyMasked) {
        val provPrefix = when (account.provider) {
            BrokerProviderId.SCHWAB -> if (isZh) "嘉信账户" else "Schwab Account"
            BrokerProviderId.IBKR_LIVE -> if (isZh) "盈透实盘账户" else "IBKR Live Account"
            BrokerProviderId.IBKR_FLEX -> if (isZh) "盈透对账账户" else "IBKR Flex Account"
        }
        "$provPrefix #$accountIndex (${PrivacyFormatters.PRIVACY_MASK})"
    } else {
        "${account.accountName} (${account.accountId})"
    }
    SectionCard(
        title = safeTitle,
        subtitle = if (isZh) "可用现金、购买力与持仓概览" else "Cash, Buying Power & Positions",
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(if (isZh) "净清算价值" else "Net Liquidation", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                val nl = account.netLiquidationMinorOpt
                if (nl != null) {
                    MaskedAmountText(
                        amountMinor = nl,
                        currency = account.currency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                        animated = false,
                    )
                } else {
                    Text("--", style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold), color = colors.inkMuted)
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(if (isZh) "可用购买力" else "Buying Power", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                val bp = account.buyingPowerMinorOpt
                if (bp != null) {
                    MaskedAmountText(
                        amountMinor = bp,
                        currency = account.currency,
                        privacyMasked = privacyMasked,
                        style = GildstepType.tableNumber,
                        animated = false,
                    )
                } else {
                    Text("--", style = GildstepType.tableNumber, color = colors.inkMuted)
                }
            }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = if (isZh) "现金余额" else "Cash Balance",
                style = MaterialTheme.typography.bodySmall,
                color = colors.inkMuted,
            )
            val cb = account.cashBalanceMinorOpt
            if (cb != null) {
                MaskedAmountText(
                    amountMinor = cb,
                    currency = account.currency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.tabularLabel,
                    animated = false,
                )
            } else {
                Text("--", style = GildstepType.tabularLabel, color = colors.inkMuted)
            }
        }
        if (account.positionsTruncated) {
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                text = if (isZh) "提示：持仓页数过多已按安全上限截断，请以券商完整对账单为准。" else "Notice: Positions truncated at safe pagination cap; reconcile with full statement.",
                style = MaterialTheme.typography.labelSmall,
                color = colors.statusWarn,
            )
        }
        if (account.positions.isNotEmpty()) {
            Spacer(modifier = Modifier.height(8.dp))
            account.positions.take(8).forEachIndexed { idx, pos ->
                if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 5.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        val (displayName, displaySymbol) = formatBrokerPositionDisplay(
                            index = idx + 1,
                            assetName = pos.assetName,
                            symbol = pos.symbol,
                            privacyMasked = privacyMasked,
                            isZh = isZh,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(displayName, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                            if (pos.assetType.equals("OPTION", ignoreCase = true)) {
                                StatusPill(if (isZh) "期权" else "OPT", colors.accent, colors.accentSoft)
                            }
                        }
                        Text(
                            text = "$displaySymbol · ${PrivacyFormatters.formatQuantityScaled(pos.quantityScaled, privacyMasked)}",
                            style = GildstepType.tabularLabel,
                            color = colors.inkMuted,
                        )
                    }
                    pos.marketValueMinor?.let { mv ->
                        MaskedAmountText(
                            amountMinor = mv,
                            currency = pos.currency,
                            privacyMasked = privacyMasked,
                            style = GildstepType.tableNumber,
                            animated = false,
                        )
                    }
                }
            }
        }
    }
}

private fun adaptBrokerHistoryToPublicSnapshot(
    hist: BrokerPriceHistoryResponse,
    quote: BrokerExtendedQuote?,
): PublicMarketChartSnapshot {
    val publicBars = hist.bars.map { b ->
        PublicKlineBar(
            timestampMs = b.timestampEpochMs,
            dateLabel = b.dateIso,
            open = b.openScaled,
            high = b.highScaled,
            low = b.lowScaled,
            close = b.closeScaled,
            volume = b.volume,
        )
    }
    val isDaily = hist.interval == BrokerPriceHistoryInterval.D1
    val lastBar = publicBars.lastOrNull()
    // P1 #19-Android: ONLY derive daily prevClose/open/high/low/volume from bars when interval == D1!
    val prevBar = if (isDaily && publicBars.size >= 2) publicBars[publicBars.size - 2] else null
    val lastPrice = quote?.lastPriceScaled ?: lastBar?.close ?: 0L
    val prevClose = quote?.prevCloseScaled ?: prevBar?.close
    val changeBps = if (prevClose != null && prevClose > 0L) {
        (((lastPrice - prevClose).toDouble() / prevClose.toDouble()) * 10_000.0).toInt()
    } else {
        null
    }
    val pubInterval = mapBrokerIntervalToPublic(hist.interval)
    val trailing52w = io.github.suirinx.gildstep.market.PublicMarketChartService.sliceTrailing52WeekBars(publicBars, pubInterval)
    return PublicMarketChartSnapshot(
        symbol = hist.symbol,
        displayName = quote?.assetName ?: hist.symbol,
        market = "US",
        currency = quote?.currency ?: "USD",
        interval = pubInterval,
        sourceId = "schwab",
        isOfficialBroker = true,
        lastPriceScaled = lastPrice,
        prevCloseScaled = prevClose,
        changeBps = changeBps,
        openScaled = if (isDaily) lastBar?.open else null,
        highScaled = if (isDaily) lastBar?.high else null,
        lowScaled = if (isDaily) lastBar?.low else null,
        volume = quote?.volume ?: if (isDaily) lastBar?.volume else null,
        week52HighScaled = quote?.week52HighScaled ?: trailing52w.maxOfOrNull { it.high },
        week52LowScaled = quote?.week52LowScaled ?: trailing52w.minOfOrNull { it.low },
        bars = publicBars,
        fetchedAtUtc = hist.fetchedAtUtc,
    )
}

private data class PendingCancelDialogState(
    val provider: BrokerProviderId,
    val accountId: String,
    val order: BrokerWorkingOrderItem,
    val sessionVersion: Long,
)

@Composable
private fun ReadableScopeToggleRow(
    label: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 40.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text = label, style = MaterialTheme.typography.bodySmall, color = colors.inkPrimary, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}

@Composable
private fun SchwabReadableScopesCard(
    scopes: io.github.suirinx.gildstep.broker.SchwabReadableScopes,
    feed: io.github.suirinx.gildstep.broker.BrokerReadableFeedSnapshot?,
    isLoadingFeed: Boolean,
    connected: Boolean,
    privacyMasked: Boolean,
    isZh: Boolean,
    onUpdate: ((io.github.suirinx.gildstep.broker.SchwabReadableScopes) -> io.github.suirinx.gildstep.broker.SchwabReadableScopes) -> Unit,
    onPreset: (String) -> Unit,
    onFetchFeed: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        title = if (isZh) "嘉信数据权限" else "Schwab data access",
        subtitle = if (isZh) {
            "选择你想从嘉信读取的内容。"
        } else {
            "Choose what to read from Schwab."
        },
    ) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedButton(onClick = { onPreset("all") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "全部开启" else "All On", style = MaterialTheme.typography.labelSmall)
            }
            OutlinedButton(onClick = { onPreset("reconcile_only") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "仅核心对账" else "Reconcile", style = MaterialTheme.typography.labelSmall)
            }
            OutlinedButton(onClick = { onPreset("default") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "恢复默认" else "Defaults", style = MaterialTheme.typography.labelSmall)
            }
        }
        Spacer(modifier = Modifier.height(6.dp))
        ReadableScopeToggleRow(if (isZh) "账户余额与购买力" else "Accounts & Balances", scopes.accountsAndBalances) { v -> onUpdate { it.copy(accountsAndBalances = v) } }
        ReadableScopeToggleRow(if (isZh) "持仓明细" else "Positions", scopes.positions) { v -> onUpdate { it.copy(positions = v) } }
        ReadableScopeToggleRow(if (isZh) "在途委托与成交明细" else "Orders & Fills", scopes.orders) { v -> onUpdate { it.copy(orders = v) } }
        ReadableScopeToggleRow(if (isZh) "历史成交流水" else "Transactions", scopes.transactions) { v -> onUpdate { it.copy(transactions = v) } }
        ReadableScopeToggleRow(if (isZh) "官方盘前盘后实时报价" else "Official Quotes", scopes.quotes) { v -> onUpdate { it.copy(quotes = v) } }
        ReadableScopeToggleRow(if (isZh) "官方历史K线" else "Official Price History", scopes.priceHistory) { v -> onUpdate { it.copy(priceHistory = v) } }
        ReadableScopeToggleRow(if (isZh) "期权链与希腊值" else "Option Chains & Greeks", scopes.optionChains) { v -> onUpdate { it.copy(optionChains = v) } }
        ReadableScopeToggleRow(if (isZh) "市场异动榜 (Movers)" else "Market Movers (\$SPX)", scopes.movers) { v -> onUpdate { it.copy(movers = v) } }
        ReadableScopeToggleRow(if (isZh) "市场交易时段 (Market Hours)" else "Market Hours", scopes.marketHours) { v -> onUpdate { it.copy(marketHours = v) } }
        ReadableScopeToggleRow(if (isZh) "基本面与标的资料 (Fundamentals)" else "Instruments & Fundamentals", scopes.instrumentsAndFundamentals) { v -> onUpdate { it.copy(instrumentsAndFundamentals = v) } }
        if (connected) {
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = onFetchFeed,
                enabled = !isLoadingFeed,
                modifier = Modifier.fillMaxWidth().heightIn(min = 42.dp),
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, colors.accentBorder),
            ) {
                Text(if (isZh) "预览所选数据" else "Preview selected data", color = colors.accent)
            }
        }
        feed?.let { snap ->
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = if (isZh) {
                    "异动榜：${snap.moversStatus} (${snap.movers.size}) · 交易时段：${snap.marketHoursStatus} (${snap.marketHours.size}) · 基本面：${snap.fundamentalsStatus}"
                } else {
                    "Movers: ${snap.moversStatus} (${snap.movers.size}) · Hours: ${snap.marketHoursStatus} (${snap.marketHours.size}) · Fundamentals: ${snap.fundamentalsStatus}"
                },
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
            )
            if (!privacyMasked && snap.movers.isNotEmpty()) {
                snap.movers.take(3).forEach { m ->
                    Text(
                        text = "• ${m.symbol} ${m.description.take(24)} (${m.changeBps?.let { "${it / 100.0}%" } ?: "--"})",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                    )
                }
            } else if (privacyMasked && (snap.movers.isNotEmpty() || snap.fundamentals != null)) {
                Text(
                    text = if (isZh) "隐私脱敏模式已隐藏明细预览" else "Preview details hidden in Privacy Mask mode",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
        }
    }
}

@Composable
private fun IbkrReadableScopesCard(
    gatewayScopes: io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes,
    flexScopes: io.github.suirinx.gildstep.broker.IbkrFlexReadableScopes,
    feed: io.github.suirinx.gildstep.broker.BrokerReadableFeedSnapshot?,
    isLoadingFeed: Boolean,
    gatewayConnected: Boolean,
    privacyMasked: Boolean,
    isZh: Boolean,
    onUpdateGateway: ((io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes) -> io.github.suirinx.gildstep.broker.IbkrGatewayReadableScopes) -> Unit,
    onUpdateFlex: ((io.github.suirinx.gildstep.broker.IbkrFlexReadableScopes) -> io.github.suirinx.gildstep.broker.IbkrFlexReadableScopes) -> Unit,
    onPreset: (String) -> Unit,
    onFetchFeed: () -> Unit,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        title = if (isZh) "盈透数据权限" else "IBKR data access",
        subtitle = if (isZh) {
            "选择要查看的账户信息和对账单明细。"
        } else {
            "Choose which account and statement details to read."
        },
    ) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            OutlinedButton(onClick = { onPreset("all") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "全部开启" else "All On", style = MaterialTheme.typography.labelSmall)
            }
            OutlinedButton(onClick = { onPreset("reconcile_only") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "仅核心对账" else "Reconcile", style = MaterialTheme.typography.labelSmall)
            }
            OutlinedButton(onClick = { onPreset("default") }, modifier = Modifier.weight(1f), contentPadding = PaddingValues(horizontal = 6.dp, vertical = 4.dp)) {
                Text(if (isZh) "恢复默认" else "Defaults", style = MaterialTheme.typography.labelSmall)
            }
        }
        Spacer(modifier = Modifier.height(6.dp))
        Text(if (isZh) "Gateway 实盘通道（8 项）" else "Gateway Live Channel (8)", style = MaterialTheme.typography.labelSmall, color = colors.accent)
        ReadableScopeToggleRow(if (isZh) "账户净值与购买力" else "Accounts & Balances", gatewayScopes.accountsAndBalances) { v -> onUpdateGateway { it.copy(accountsAndBalances = v) } }
        ReadableScopeToggleRow(if (isZh) "持仓明细" else "Positions", gatewayScopes.positions) { v -> onUpdateGateway { it.copy(positions = v) } }
        ReadableScopeToggleRow(if (isZh) "在途委托" else "Live Orders", gatewayScopes.orders) { v -> onUpdateGateway { it.copy(orders = v) } }
        ReadableScopeToggleRow(if (isZh) "近 7 日成交" else "7D Executions", gatewayScopes.executionsAndTrades) { v -> onUpdateGateway { it.copy(executionsAndTrades = v) } }
        ReadableScopeToggleRow(if (isZh) "盘中报价" else "Live Quotes", gatewayScopes.quotes) { v -> onUpdateGateway { it.copy(quotes = v) } }
        ReadableScopeToggleRow(if (isZh) "历史 K 线" else "Price History", gatewayScopes.priceHistory) { v -> onUpdateGateway { it.copy(priceHistory = v) } }
        ReadableScopeToggleRow(if (isZh) "合约与交易所详情" else "Contract Info", gatewayScopes.contractInfo) { v -> onUpdateGateway { it.copy(contractInfo = v) } }
        ReadableScopeToggleRow(if (isZh) "FYI 账户通知" else "FYI Notifications", gatewayScopes.fyiNotifications) { v -> onUpdateGateway { it.copy(fyiNotifications = v) } }
        Spacer(modifier = Modifier.height(6.dp))
        Text(
            text = if (isZh) "Flex 对账单内容" else "Flex statement details",
            style = MaterialTheme.typography.labelSmall,
            color = colors.accent,
        )
        ReadableScopeToggleRow(if (isZh) "持仓快照 (OpenPositions)" else "Open Positions", flexScopes.openPositions) { v -> onUpdateFlex { it.copy(openPositions = v) } }
        ReadableScopeToggleRow(if (isZh) "交易记录 (Trades)" else "Trades", flexScopes.trades) { v -> onUpdateFlex { it.copy(trades = v) } }
        ReadableScopeToggleRow(if (isZh) "现金与股息税费 (CashTransactions)" else "Cash Transactions", flexScopes.cashTransactions) { v -> onUpdateFlex { it.copy(cashTransactions = v) } }
        ReadableScopeToggleRow(if (isZh) "公司行动 (CorporateActions)" else "Corporate Actions", flexScopes.corporateActions) { v -> onUpdateFlex { it.copy(corporateActions = v) } }
        ReadableScopeToggleRow(if (isZh) "账户余额汇总 (AccountSummary)" else "Account Summary", flexScopes.accountSummary) { v -> onUpdateFlex { it.copy(accountSummary = v) } }
        if (gatewayConnected) {
            Spacer(modifier = Modifier.height(8.dp))
            OutlinedButton(
                onClick = onFetchFeed,
                enabled = !isLoadingFeed,
                modifier = Modifier.fillMaxWidth().heightIn(min = 42.dp),
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, colors.accentBorder),
            ) {
                Text(if (isZh) "拉取 7 日成交与 FYI 通知" else "Fetch 7D Executions & FYI", color = colors.accent)
            }
        }
        feed?.let { snap ->
            Spacer(modifier = Modifier.height(8.dp))
            Text(
                text = if (isZh) {
                    "7日成交：${snap.executionsStatus} (${snap.executions.size}) · FYI 通知：${snap.fyiStatus}（未读 ${snap.fyiUnreadCount} / ${snap.fyiNotifications.size} 条）"
                } else {
                    "7D Executions: ${snap.executionsStatus} (${snap.executions.size}) · FYI: ${snap.fyiStatus} (${snap.fyiUnreadCount} unread / ${snap.fyiNotifications.size})"
                },
                style = GildstepType.tabularLabel,
                color = colors.inkSecondary,
            )
            if (!privacyMasked) {
                snap.executions.take(3).forEach { ex ->
                    Text(
                        text = "• ${ex.symbol} ${ex.side} ${ex.filledQuantityDecimal} @ ${ex.avgFillPriceDecimal}",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                snap.fyiNotifications.take(3).forEach { n ->
                    Text(
                        text = "• ${n.title}",
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.inkMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            } else if (snap.executions.isNotEmpty() || snap.fyiNotifications.isNotEmpty()) {
                Text(
                    text = if (isZh) "隐私脱敏模式已隐藏成交代码、方向与通知明细" else "Execution symbol, side, and FYI details hidden in Privacy Mask mode",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.inkMuted,
                )
            }
        }
    }
}

private fun mapBrokerIntervalToPublic(interval: BrokerPriceHistoryInterval): PublicChartInterval = when (interval) {
    BrokerPriceHistoryInterval.M1 -> PublicChartInterval.M5
    BrokerPriceHistoryInterval.M5 -> PublicChartInterval.M5
    BrokerPriceHistoryInterval.M15 -> PublicChartInterval.M15
    BrokerPriceHistoryInterval.M30 -> PublicChartInterval.M30
    BrokerPriceHistoryInterval.D1 -> PublicChartInterval.D1
    BrokerPriceHistoryInterval.W1 -> PublicChartInterval.W1
    BrokerPriceHistoryInterval.MO1 -> PublicChartInterval.MO1
}

private fun mapPublicIntervalToBroker(interval: PublicChartInterval): BrokerPriceHistoryInterval = when (interval) {
    PublicChartInterval.M5 -> BrokerPriceHistoryInterval.M5
    PublicChartInterval.M15 -> BrokerPriceHistoryInterval.M15
    PublicChartInterval.M30 -> BrokerPriceHistoryInterval.M30
    PublicChartInterval.D1 -> BrokerPriceHistoryInterval.D1
    PublicChartInterval.W1 -> BrokerPriceHistoryInterval.W1
    PublicChartInterval.MO1 -> BrokerPriceHistoryInterval.MO1
}

private fun formatGreekMillis(millis: Int?): String =
    if (millis == null) "--" else String.format(Locale.US, "%.3f", millis / 1000.0)

private fun brokerBookingGuidance(isZh: Boolean): String = if (isZh) {
    "请同步券商逐笔成交或交易流水，也可在「账本」中点「+」记录已核实的交易。"
} else {
    "Sync official executions or transactions, or use + in Ledger to record a confirmed trade."
}

internal fun localizedBrokerStatusMessage(
    code: String,
    importedCount: Int,
    isZh: Boolean,
): String = when (code) {
    "SCHWAB_AUTH_URL_READY" -> if (isZh) "已生成官方授权链接，请在浏览器完成登录后返回。" else "Authorization URL ready. Complete login in browser."
    "SCHWAB_CONNECTED" -> if (isZh) "嘉信理财授权连接成功。" else "Charles Schwab connected cleanly."
    "SCHWAB_DISCONNECTED" -> if (isZh) "已断开嘉信，恢复默认行情来源。" else "Charles Schwab disconnected; reverted to public quotes."
    "SCHWAB_SYNCED" -> if (isZh) "已拉取嘉信最新账户与委托信息。" else "Schwab accounts and orders refreshed."
    "SCHWAB_ACCOUNTS_SYNCED_ORDERS_DISABLED" -> if (isZh) "已刷新嘉信账户信息；「在途委托」读取权限已关闭，未拉取委托，请在下方开启或直接前往券商核对。" else "Schwab accounts refreshed, but Orders read access is off. Enable Orders access below or verify directly with Schwab."
    "IBKR_FLEX_LOADED" -> if (isZh) "已成功拉取盈透证券对账单。" else "IBKR Flex statement fetched successfully."
    "IBKR_DISCONNECTED" -> if (isZh) "已清除本机加密保存的盈透对账令牌。" else "IBKR Flex credentials cleared."
    "IBKR_LIVE_CONFIG_SAVED" -> if (isZh) "已加密保存盈透实盘接口配置。" else "IBKR live trading configuration saved."
    "IBKR_LIVE_AUTH_OK" -> if (isZh) "盈透实盘会话已就绪并完成保活。" else "IBKR live session authenticated."
    "IBKR_AUTH_REQUIRED" -> if (isZh) "盈透会话未登录或已过期，请先完成登录授权。" else "IBKR session requires authentication."
    "IBKR_LIVE_SYNCED" -> if (isZh) "已拉取盈透实盘账户与在途委托。" else "IBKR live accounts and orders refreshed."
    "IBKR_LIVE_ACCOUNTS_SYNCED_ORDERS_DISABLED" -> if (isZh) "已刷新盈透实盘账户信息；「在途委托」读取权限已关闭，未拉取委托，请在下方开启或直接前往券商核对。" else "IBKR live accounts refreshed, but Orders read access is off. Enable Orders access below or verify directly with IBKR."
    "BROKER_ORDERS_SCOPE_DISABLED" -> if (isZh) "未开启该券商的「在途委托」（或账户）读取权限，无法自动刷新待核对委托。请在下方开启权限，或直接登录券商核对后再确认。" else "Orders (or Accounts) read access is off for this broker, so pending orders were not refreshed. Enable it below or verify directly with your broker before confirming."
    "IBKR_LIVE_DISCONNECTED" -> if (isZh) "已断开并清除本机盈透实盘配置。" else "IBKR live config cleared."
    "READ_ONLY_LOCK_ON" -> if (isZh) "已切回只读模式。" else "Read-only safety lock re-enabled."
    "READ_ONLY_LOCK_OFF" -> if (isZh) "已开启实盘交易，请核对每一笔委托。" else "Read-only safety lock disabled. Live order entry enabled."
    "ORDER_PREVIEW_READY" -> if (isZh) "委托预演完成，请仔细核对后点击确认提交。" else "Order preview ready. Review carefully before submitting."
    "ORDER_PREVIEW_BLOCKED" -> if (isZh) "预演存在风控或参数拦截，请先检查提示。" else "Order preview blocked; check warnings."
    "ORDER_PREVIEW_REQUIRED" -> if (isZh) "请先点击「预演订单」再提交委托。" else "Preview the order before submitting."
    "ORDER_SUBMITTED" -> if (isZh) "实盘委托已发送至券商。" else "Live order submitted to broker."
    "ORDER_REPLACED" -> if (isZh) "实盘改单已发送至券商。" else "Order replacement submitted."
    "ORDER_CANCEL_REQUESTED" -> if (isZh) "撤单请求已发送，请在券商确认最终状态。" else "Cancellation requested. Check the final status with your broker."
    "ORDER_CANCELLED" -> if (isZh) "券商已确认撤单。" else "Your broker confirmed the cancellation."
    "ORDER_BOOKED_TO_LEDGER" -> if (isZh) "已将该笔委托记录同步至本机账本。" else "Order recorded to local ledger."
    "ORDER_ALREADY_BOOKED" -> if (isZh) "该笔委托编号已记入过账本，已自动跳过重复记账。" else "Order ID already booked in local ledger; duplicate skipped."
    "ORDER_PREVIEW_EXPIRED" -> if (isZh) "预演快照已过期，请重新点击「预演订单」。" else "Order preview expired; preview again before submitting."
    "ORDER_PREVIEW_STALE" -> if (isZh) "委托参数已变更，请重新预演后再提交。" else "Order draft changed since preview; preview again."
    "UNVERIFIED_RECONCILE_REQUIRED" -> if (isZh) "暂时无法确认结果。请先到券商核对委托和成交记录，避免重复下单。" else "Order status is unclear. Check orders and fills with your broker before placing another order."
    "UNAUTHORIZED", "FORBIDDEN" -> if (isZh) "授权已过期或权限不足，请重新连接并核对委托。" else "Reconnect your broker and check your orders."
    "RATE_LIMITED", "IBKR_HTTP_429" -> if (isZh) "券商暂时限制了请求，请稍后核对委托。" else "Your broker is limiting requests. Check the order status later."
    "IBKR_REPLY_REQUIRED" -> if (isZh) "盈透返回风控确认提示，请在弹窗中核对。" else "IBKR returned a confirmation prompt."
    "IBKR_ORDER_REJECTED" -> if (isZh) "盈透拒绝了该笔委托，请检查账户资金与风控限制。" else "IBKR rejected the order; check margin and risk rules."
    "IBKR_GATEWAY_CERT_UNTRUSTED" -> if (isZh) "网关 TLS 证书指纹缺失或不匹配，已拒绝连接。请先探测并确认 64 位 SHA-256 指纹。" else "Gateway TLS certificate fingerprint missing or mismatched; probe and pin SHA-256 first."
    "IBKR_GATEWAY_CERT_PROBED" -> if (isZh) "已读取网关 TLS 证书 SHA-256 指纹，请核对无误后点击「保存配置」。" else "Gateway TLS SHA-256 fingerprint probed; verify and save config."
    "OAUTH2_DIRECT_UNVERIFIED" -> if (isZh) "此版本的 OAuth 直连仅供查询。交易请使用 Gateway 或 IBKR Mobile。" else "OAuth Direct is read-only in this version. Use Gateway or IBKR Mobile to trade."
    "OAUTH_STATE_MISMATCH" -> if (isZh) "OAuth 授权状态校验失败或已过期，请重新发起授权。" else "OAuth state check failed or expired; restart authorization."
    "INVALID_ORDER_ID" -> if (isZh) "撤单编号无效（已拦截非法或全撤编号）。" else "Invalid order ID; cancel rejected."
    "CONID_NOT_FOUND", "CONID_AMBIGUOUS" -> if (isZh) "未能唯一匹配该标的的美股合约，已中止下单以防误操作。" else "Could not uniquely resolve US equity contract on IBKR."
    "MISSING_ACCOUNT_HASH" -> if (isZh) "暂时无法核对账户，请刷新账户列表。" else "Refresh the account list to verify this account."
    "SSRF_BLOCKED" -> if (isZh) "请使用本机、局域网或 Tailscale 的 Gateway 安全地址。" else "Use an HTTPS Gateway address on this device, your local network or Tailscale."
    "INVALID_ORDER" -> if (isZh) "委托参数无效，请检查代码、数量与价格。" else "Invalid order parameters."
    "MISSING_BROKER_ACCOUNT" -> if (isZh) "请先刷新账户列表，并选择要交易的账户。" else "Refresh the account list and choose your trading account."
    "MARKET_DATA_LOADED" -> if (isZh) "已更新实时行情、K线与期权链。" else "Quotes, K-lines, and option chain updated."
    "QUOTE_SOURCE_UPDATED" -> if (isZh) "已更新美股行情数据源设置。" else "US market data source updated."
    "IMPORT_OK" -> if (isZh) "已安全导入 $importedCount 条券商记录至本机账本。" else "Imported $importedCount broker record(s) into local ledger."
    "IMPORT_OK_WITH_OVERLAP_RECONCILE" -> if (isZh) "已导入 $importedCount 条记录；另有跨通道疑似重复记录已拦截待对账，未重复入账。" else "Imported $importedCount record(s); cross-channel overlapping fill(s) held for reconciliation."
    "IMPORT_OVERLAP_RECONCILE_REQUIRED" -> if (isZh) "检测到与实盘已记成交高度重叠的跨通道流水，已暂缓重复入账，请核对流水对账。" else "Cross-channel overlapping broker fill(s) detected and held for reconciliation (no duplicate posted)."
    "IMPORT_NO_NEW_ITEMS" -> if (isZh) "无新增可导入记录（已全部去重）。" else "No new items to import (already deduplicated)."
    "RECONCILE_REQUIRED_AGGREGATE_FILL" -> if (isZh) "该汇总回执缺少逐笔成交编号，请通过官方对账单导入对账。" else "Aggregate fill lacks individual execution IDs; reconcile via statement import."
    "LIVE_TRADING_BETA_DISABLED" -> if (isZh) "实盘下单（Beta）未开启，请在「设置」中按需开启测试开关。" else "Live Trading (Beta) is off. Enable it in Settings if you want to test live orders."
    "ORDER_LIMIT_ZERO_LOCKED", "READ_ONLY_LOCKED" -> if (isZh) "当前为只读模式，无法发送委托。" else "Trading is unavailable in read-only mode."
    "KEYSTORE_LOCKED" -> if (isZh) "硬件密钥库不可用，券商授权已锁定保护。" else "Hardware keystore unavailable; broker credentials locked."
    "MISSING_CREDENTIALS" -> if (isZh) "请先完整填写凭据信息。" else "Please enter required credentials first."
    "PRIVACY_MASK_BLOCKS_SUBMIT" -> if (isZh) "隐私脱敏模式已开启，请关闭隐私脱敏核对后再确认交易操作。" else "Privacy Mask active; disable Privacy Mask before confirming."
    "PRIVACY_MASK_BLOCKS_PREVIEW" -> if (isZh) "隐私脱敏模式已开启，请关闭隐私脱敏后再预演订单。" else "Privacy Mask active; disable Privacy Mask before previewing an order."
    "SESSION_ENDPOINT_CHANGED" -> if (isZh) "券商连接或网关配置已变更，原预演/确认提示已作废，请重新预演。" else "Broker session or endpoint changed; preview/reply invalidated."
    "IBKR_REPLY_EXPIRED_OR_INVALID" -> if (isZh) "盈透二次确认提示已过期或失效，请重新预演并提交。" else "IBKR reply challenge expired or invalid; preview again."
    "EXECUTION_NOT_FILLED", "MANUAL_BROKER_FILL_DISABLED" -> brokerBookingGuidance(isZh)
    "ORDER_ACCOUNT_MISMATCH" -> if (isZh) "委托归属账户校验不匹配，已拒绝撤单。" else "Order does not belong to target account; cancel rejected."
    "INVALID_ACCOUNT_ID" -> if (isZh) "缺少有效的券商账户编号，请刷新账户后再试。" else "Valid broker account ID is required."
    "SCHWAB_TX_FETCH_FAILED" -> if (isZh) "部分嘉信账户流水拉取失败，请重新刷新后再导入对账。" else "Schwab transaction history fetch failed; retry before importing."
    "SCHWAB_NO_TXS_USE_SNAPSHOT" -> if (isZh) "未查询到近期成交流水，如需按当前持仓校准请手动确认快照校准。" else "No recent broker fills found; confirm snapshot calibration explicitly if desired."
    "SNAPSHOT_STALE" -> if (isZh) "账户或持仓有变动，请重新预览后确认。" else "Your account or positions changed. Preview the adjustment again."
    "SNAPSHOT_REVIEW_REQUIRED" -> if (isZh) "部分持仓不完整，或含同名分批持仓、期权等，请改用成交流水核对。" else "Some positions are incomplete, split across lots or include options. Reconcile with transaction records."
    "ORDER_STORAGE_UNAVAILABLE" -> if (isZh) "无法保存委托状态，未发送订单。" else "Could not save the order status. No order was sent."
    "TX_FETCH_FAILED" -> if (isZh) "部分流水未能更新，请重新同步后再导入。" else "Some transactions are missing. Refresh before importing."
    "IBKR_FLEX_ACCOUNT_CONFLICT", "IBKR_FLEX_MISSING_ACCOUNT_ID" -> if (isZh) "对账单中的账户信息不一致或缺失，已暂停导入。请先核对账户。" else "Account details are missing or inconsistent. Check your statement before importing."
    "IBKR_LIVE_PARTIAL_SYNC", "SCHWAB_PARTIAL_SYNC" -> if (isZh) "部分数据未能更新，请核对后再操作。" else "Some data could not be refreshed. Check the details before continuing."
    "IBKR_EXECUTIONS_PARTIAL" -> if (isZh) "近期成交记录未能刷新，请到券商核对。" else "Recent fills could not be refreshed. Check with your broker."
    "IBKR_ORDERS_PARTIAL_SYNC_FAILED", "SCHWAB_ORDERS_PARTIAL_SYNC_FAILED", "PARTIAL_SYNC_ORDERS_FAILED" -> if (isZh) "部分在途委托拉取失败，当前列表可能不完整，请稍后刷新。" else "Working orders partially failed to load; refresh to reconcile."
    "IBKR_POSITIONS_TRUNCATED", "PARTIAL_SYNC_POSITIONS_TRUNCATED" -> if (isZh) "部分账户持仓超过单次拉取页数上限，已截断提示。" else "Account positions reached pagination cap and were truncated."
    "SCHWAB_UNMAPPED_ACCOUNT_HASH", "PARTIAL_SYNC_MISSING_ACCOUNT_HASH" -> if (isZh) "部分嘉信账户暂时无法核对，已跳过相应流水。" else "Some Schwab accounts could not be verified. Their transactions were skipped."
    "PUBLIC_FALLBACK_USED" -> if (isZh) "券商 K 线暂时不可用，已切换至备用来源。" else "Broker chart unavailable. Showing an alternate source."
    "QUOTE_UNAVAILABLE", "KLINE_UNAVAILABLE", "OPTION_CHAIN_UNAVAILABLE" -> if (isZh) "该板块数据暂不可用，其余板块不受影响。" else "Section temporarily unavailable; other sections unaffected."
    else -> if (isZh) "券商连接请求未完成，请检查网络与授权后重试。" else "Broker request did not complete. Check credentials and retry."
}

internal fun formatBrokerPositionDisplay(
    index: Int,
    assetName: String,
    symbol: String,
    privacyMasked: Boolean,
    isZh: Boolean,
): Pair<String, String> = if (privacyMasked) {
    (if (isZh) "持仓 #$index" else "Position #$index") to PrivacyFormatters.PRIVACY_MASK
} else {
    assetName.ifBlank { symbol } to symbol
}

internal fun isSensitiveDraftMarketData(
    privacyMasked: Boolean,
    artifactFromDraft: Boolean,
    artifactSymbol: String?,
    marketDataRequestedSymbol: String,
    orderDraftSymbol: String,
): Boolean {
    if (!privacyMasked) return false
    if (artifactFromDraft) return true
    val draft = orderDraftSymbol.trim()
    if (draft.isBlank()) return false
    val artSym = artifactSymbol?.trim().orEmpty()
    val reqSym = marketDataRequestedSymbol.trim()
    return (artSym.isNotBlank() && artSym.equals(draft, ignoreCase = true)) ||
        (reqSym.isNotBlank() && reqSym.equals(draft, ignoreCase = true))
}
