package io.github.suirinx.gildstep.ui.screens

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.OpenInBrowser
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Sync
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
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.suirinx.gildstep.R
import io.github.suirinx.gildstep.broker.BrokerAccountSnapshot
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryBar
import io.github.suirinx.gildstep.broker.BrokerPriceHistoryInterval
import io.github.suirinx.gildstep.broker.BrokerProviderId
import io.github.suirinx.gildstep.domain.PrivacyFormatters
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.ui.components.MaskedAmountText
import io.github.suirinx.gildstep.ui.components.PnlBadge
import io.github.suirinx.gildstep.ui.components.SectionCard
import io.github.suirinx.gildstep.ui.components.SegmentedPillBar
import io.github.suirinx.gildstep.ui.components.StatusPill
import io.github.suirinx.gildstep.ui.components.gildstepFieldColors
import io.github.suirinx.gildstep.ui.isChineseLocale
import io.github.suirinx.gildstep.ui.localizedUsMarketDataSource
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.ui.theme.GildstepType
import io.github.suirinx.gildstep.viewmodel.BrokerConnectTab
import io.github.suirinx.gildstep.viewmodel.BrokerConnectViewModel

/**
 * Native Android Broker Connect screen (T25 `1 + 2` Architecture):
 * - Charles Schwab Official OAuth 2.0 (Keystore-encrypted tokens, `Order Limit = 0` default read-only lock,
 *   live accounts/margin/working orders, extended+fundamental quotes, 1/5/15/30m & D/W/M K-lines, option chain Greeks)
 * - Interactive Brokers Official Flex Web Service (2-step SendRequest -> GetStatement with 1019 retry)
 * - Opt-in US Market Data Source selector (`Public Free Feeds` default vs `Schwab Official API`).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BrokerConnectScreen(
    viewModel: BrokerConnectViewModel,
    privacyMasked: Boolean,
    onBack: () -> Unit,
    onSensitiveScreenChanged: (Boolean) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val colors = GildstepThemeTokens.colors
    val context = LocalContext.current
    val isZh = isChineseLocale()

    var schwabClientId by rememberSaveable { mutableStateOf("") }
    var schwabClientSecret by rememberSaveable { mutableStateOf("") }
    var schwabCallbackText by rememberSaveable { mutableStateOf("") }
    var ibkrFlexToken by rememberSaveable { mutableStateOf("") }
    var ibkrQueryId by rememberSaveable { mutableStateOf("") }
    var symbolInput by rememberSaveable { mutableStateOf(state.quoteQuerySymbol) }

    val typingSecret = schwabClientSecret.isNotEmpty() || ibkrFlexToken.isNotEmpty()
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
                title = { Text(if (isZh) "券商官方连接" else "Broker Connections") },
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
            if (state.isBusy) {
                item {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = colors.accent,
                        trackColor = colors.elevated,
                    )
                }
            }

            // Read-only Order Limit = 0 Safety Lock Banner
            item {
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = if (state.brokerReadOnlyLock) colors.statusOkSoft else colors.statusWarnSoft,
                    border = BorderStroke(
                        1.dp,
                        if (state.brokerReadOnlyLock) colors.statusOk.copy(alpha = 0.4f) else colors.statusWarn.copy(alpha = 0.4f),
                    ),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Lock,
                            contentDescription = null,
                            tint = if (state.brokerReadOnlyLock) colors.statusOk else colors.statusWarn,
                            modifier = Modifier.size(20.dp),
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (state.brokerReadOnlyLock) {
                                    if (isZh) "只读安全锁已开启（下单限额 = 0）" else "Read-Only Safety Lock Active (Order Limit = 0)"
                                } else {
                                    if (isZh) "下单安全锁已解除（请在设置中随时重新锁定）" else "Order Lock Disabled (Re-lock anytime in Settings)"
                                },
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = colors.inkPrimary,
                            )
                            Text(
                                text = if (isZh) {
                                    "默认仅启用账户余额、持仓、期权链、K线与对账导入，绝不擅自提交真实交易指令。"
                                } else {
                                    "Read-only accounts, positions, option chains, K-lines, and statement imports remain enabled while order placement is blocked."
                                },
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkSecondary,
                            )
                        }
                    }
                }
            }

            state.statusCode?.let { code ->
                item {
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = colors.elevated,
                        border = BorderStroke(1.dp, colors.accentBorder),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = localizedBrokerStatusMessage(code, state.importedCount, isZh),
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.accent,
                            modifier = Modifier.padding(12.dp),
                        )
                    }
                }
            }

            // Provider Tab Selector
            item {
                SegmentedPillBar(
                    items = BrokerConnectTab.entries,
                    selectedItem = state.activeTab,
                    onSelect = { viewModel.selectTab(it) },
                    labelProvider = { tab ->
                        when (tab) {
                            BrokerConnectTab.SCHWAB -> if (isZh) "嘉信理财" else "Schwab"
                            BrokerConnectTab.IBKR_FLEX -> if (isZh) "盈透证券" else "IBKR Flex"
                            BrokerConnectTab.QUOTES_AND_OPTIONS -> if (isZh) "行情·K线·期权链" else "Quotes & Options"
                        }
                    },
                )
            }

            when (state.activeTab) {
                BrokerConnectTab.SCHWAB -> {
                    item {
                        SectionCard(
                            title = if (isZh) "嘉信理财官方授权连接" else "Charles Schwab Official OAuth 2.0",
                            subtitle = if (isZh) {
                                "凭据与令牌均经硬件密钥库加密保存在本机，支持自动续期与实时行情切换。"
                            } else {
                                "Credentials & OAuth tokens are encrypted via Android Keystore with automatic refresh."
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
                            OutlinedTextField(
                                value = schwabClientId,
                                onValueChange = { schwabClientId = it },
                                label = { Text(if (isZh) "应用客户端编号" else "OAuth Client ID") },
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
                                        runCatching {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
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
                                    onClick = { viewModel.handleSchwabCallbackUri(schwabCallbackText) },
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
                                text = if (isZh) "美股行情来源（默认公网免费源，按需切换官方源）" else "US Quote Source (Public Default, Opt-In Official)",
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
                                    Text(if (isZh) "拉取账户与持仓" else "Fetch Accounts")
                                }
                                if (state.schwabAccounts.isNotEmpty()) {
                                    OutlinedButton(
                                        onClick = { viewModel.importBrokerSnapshotToLedger(BrokerProviderId.SCHWAB) },
                                        enabled = !state.isBusy,
                                        modifier = Modifier
                                            .weight(1f)
                                            .heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(12.dp),
                                        border = BorderStroke(1.dp, colors.accentBorder),
                                    ) {
                                        Text(if (isZh) "一键对账入账" else "Import to Ledger", color = colors.accent)
                                    }
                                }
                            }
                        }
                    }

                    state.schwabAccounts.forEach { acc ->
                        item {
                            BrokerAccountSummaryCard(account = acc, privacyMasked = privacyMasked, isZh = isZh)
                        }
                    }

                    if (state.schwabWorkingOrders.isNotEmpty()) {
                        item {
                            SectionCard(title = if (isZh) "在途委托（只读）" else "Working Orders (Read-Only)") {
                                state.schwabWorkingOrders.forEachIndexed { idx, ord ->
                                    if (idx > 0) HorizontalDivider(color = colors.border, modifier = Modifier.padding(vertical = 6.dp))
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text("${ord.symbol} · ${ord.side} · ${ord.orderType}", style = MaterialTheme.typography.titleSmall, color = colors.inkPrimary)
                                            Text(
                                                text = PrivacyFormatters.formatQuantityScaled(ord.quantityScaled, privacyMasked),
                                                style = GildstepType.tabularLabel,
                                                color = colors.inkMuted,
                                            )
                                        }
                                        StatusPill(ord.status, colors.accent, colors.accentSoft)
                                    }
                                }
                            }
                        }
                    }
                }

                BrokerConnectTab.IBKR_FLEX -> {
                    item {
                        SectionCard(
                            title = if (isZh) "盈透证券官方对账单接口" else "Interactive Brokers Flex Web Service",
                            subtitle = if (isZh) {
                                "使用官方只读对账令牌自动拉取股票、期权、分红、利息与税费并安全导入本机账本。"
                            } else {
                                "Fetches official read-only statements (stocks, options, dividends, interest, fees) with automatic 1019 retry."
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
                                        onClick = { viewModel.disconnectIbkrFlex() },
                                        modifier = Modifier.heightIn(min = 48.dp),
                                        shape = RoundedCornerShape(12.dp),
                                    ) {
                                        Text(if (isZh) "清除" else "Clear", color = colors.statusDanger)
                                    }
                                }
                            }
                            if (state.ibkrAccount != null) {
                                Spacer(modifier = Modifier.height(10.dp))
                                OutlinedButton(
                                    onClick = { viewModel.importBrokerSnapshotToLedger(BrokerProviderId.IBKR_FLEX) },
                                    enabled = !state.isBusy,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .heightIn(min = 48.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.dp, colors.accentBorder),
                                ) {
                                    Text(
                                        text = if (isZh) {
                                            "一键导入账本（${state.ibkrTransactions.size} 笔流水 / ${state.ibkrAccount!!.positions.size} 项持仓）"
                                        } else {
                                            "Import to Ledger (${state.ibkrTransactions.size} txs / ${state.ibkrAccount!!.positions.size} positions)"
                                        },
                                        color = colors.accent,
                                    )
                                }
                            }
                        }
                    }

                    state.ibkrAccount?.let { acc ->
                        item {
                            BrokerAccountSummaryCard(account = acc, privacyMasked = privacyMasked, isZh = isZh)
                        }
                    }
                }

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
                                    onValueChange = { symbolInput = it.uppercase() },
                                    label = { Text(if (isZh) "美股代码（如 NVDA / AAPL）" else "US Symbol (e.g. NVDA, AAPL)") },
                                    singleLine = true,
                                    colors = gildstepFieldColors(),
                                    modifier = Modifier.weight(1f),
                                )
                                Button(
                                    onClick = { viewModel.loadSchwabMarketData(symbolInput, state.selectedInterval) },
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
                                items = BrokerPriceHistoryInterval.entries,
                                selectedItem = state.selectedInterval,
                                onSelect = { interval -> viewModel.loadSchwabMarketData(symbolInput, interval) },
                                labelProvider = { it.label },
                            )
                        }
                    }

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

                    state.priceHistory?.takeIf { it.bars.isNotEmpty() }?.let { hist ->
                        item {
                            SectionCard(
                                title = if (isZh) "历史走势 (${hist.interval.label} · ${hist.bars.size} 根)" else "Price History (${hist.interval.label} · ${hist.bars.size} bars)",
                            ) {
                                BrokerMiniKlineChart(bars = hist.bars, modifier = Modifier.fillMaxWidth().height(140.dp))
                            }
                        }
                    }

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

@Composable
private fun BrokerAccountSummaryCard(
    account: BrokerAccountSnapshot,
    privacyMasked: Boolean,
    isZh: Boolean,
) {
    val colors = GildstepThemeTokens.colors
    SectionCard(
        title = "${account.accountName} (${account.accountId})",
        subtitle = if (isZh) "可用现金、购买力与持仓概览" else "Cash, Buying Power & Positions",
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column {
                Text(if (isZh) "净清算价值" else "Net Liquidation", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                MaskedAmountText(
                    amountMinor = account.netLiquidationMinor,
                    currency = account.currency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.tableNumber.copy(fontWeight = FontWeight.Bold),
                    animated = false,
                )
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(if (isZh) "可用购买力" else "Buying Power", style = MaterialTheme.typography.labelSmall, color = colors.inkMuted)
                MaskedAmountText(
                    amountMinor = account.buyingPowerMinor,
                    currency = account.currency,
                    privacyMasked = privacyMasked,
                    style = GildstepType.tableNumber,
                    animated = false,
                )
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
            MaskedAmountText(
                amountMinor = account.cashBalanceMinor,
                currency = account.currency,
                privacyMasked = privacyMasked,
                style = GildstepType.tabularLabel,
                animated = false,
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
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text(pos.assetName.ifBlank { pos.symbol }, style = MaterialTheme.typography.bodyMedium, color = colors.inkPrimary)
                            if (pos.assetType.equals("OPTION", ignoreCase = true)) {
                                StatusPill(if (isZh) "期权" else "OPT", colors.accent, colors.accentSoft)
                            }
                        }
                        Text(
                            text = "${pos.symbol} · ${PrivacyFormatters.formatQuantityScaled(pos.quantityScaled, privacyMasked)}",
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

@Composable
private fun BrokerMiniKlineChart(
    bars: List<BrokerPriceHistoryBar>,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Canvas(modifier = modifier) {
        if (bars.size < 2) return@Canvas
        val minP = bars.minOf { it.lowScaled.coerceAtMost(it.closeScaled) }
        val maxP = bars.maxOf { it.highScaled.coerceAtLeast(it.closeScaled) }
        val span = (maxP - minP).coerceAtLeast(1L).toFloat()
        val path = Path()
        bars.forEachIndexed { i, bar ->
            val x = size.width * i.toFloat() / (bars.size - 1).toFloat()
            val y = size.height * (1f - (bar.closeScaled - minP).toFloat() / span)
            if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        drawPath(
            path = path,
            color = colors.accent,
            style = Stroke(width = 3.5f, cap = StrokeCap.Round),
        )
        val last = bars.last()
        val lastY = size.height * (1f - (last.closeScaled - minP).toFloat() / span)
        drawCircle(color = colors.accent, radius = 6f, center = Offset(size.width, lastY))
    }
}

private fun formatGreekMillis(millis: Int?): String =
    if (millis == null) "--" else String.format(java.util.Locale.US, "%.3f", millis / 1000.0)

private fun localizedBrokerStatusMessage(code: String, importedCount: Int, isZh: Boolean): String = when (code) {
    "SCHWAB_AUTH_URL_READY" -> if (isZh) "已生成官方授权链接，请在浏览器完成登录后返回。" else "Authorization URL ready. Complete login in browser."
    "SCHWAB_CONNECTED" -> if (isZh) "嘉信理财授权连接成功。" else "Charles Schwab connected cleanly."
    "SCHWAB_DISCONNECTED" -> if (isZh) "已断开嘉信理财连接并恢复公网行情源。" else "Charles Schwab disconnected; reverted to public quotes."
    "SCHWAB_SYNCED" -> if (isZh) "已拉取嘉信最新账户与委托信息。" else "Schwab accounts and orders refreshed."
    "IBKR_FLEX_LOADED" -> if (isZh) "已成功拉取盈透证券对账单。" else "IBKR Flex statement fetched successfully."
    "IBKR_DISCONNECTED" -> if (isZh) "已清除本机加密保存的盈透对账令牌。" else "IBKR Flex credentials cleared."
    "MARKET_DATA_LOADED" -> if (isZh) "已更新实时行情、K线与期权链。" else "Quotes, K-lines, and option chain updated."
    "QUOTE_SOURCE_UPDATED" -> if (isZh) "已更新美股行情数据源设置。" else "US market data source updated."
    "IMPORT_OK" -> if (isZh) "已安全导入 $importedCount 条券商记录至本机账本。" else "Imported $importedCount broker record(s) into local ledger."
    "ORDER_LIMIT_ZERO_LOCKED" -> if (isZh) "已由只读安全锁拦截（下单限额 = 0）。" else "Blocked by Read-Only Lock (Order Limit = 0)."
    "KEYSTORE_LOCKED" -> if (isZh) "硬件密钥库不可用，券商授权已锁定保护。" else "Hardware keystore unavailable; broker credentials locked."
    "MISSING_CREDENTIALS" -> if (isZh) "请先完整填写凭据信息。" else "Please enter required credentials first."
    else -> if (isZh) "券商连接请求未完成，请检查网络与授权后重试。" else "Broker request did not complete. Check credentials and retry."
}
