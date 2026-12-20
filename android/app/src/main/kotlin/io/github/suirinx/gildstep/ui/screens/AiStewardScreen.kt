package io.github.suirinx.gildstep.ui.screens

import io.github.suirinx.gildstep.ui.icons.GildstepIcons

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import io.github.suirinx.gildstep.ai.AiDataSharingMode
import io.github.suirinx.gildstep.ai.AiProviderProtocol
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.ui.sensitiveInputVisualTransformation
import io.github.suirinx.gildstep.ui.theme.GildstepThemeTokens
import io.github.suirinx.gildstep.viewmodel.AiStewardViewModel

private val PRIVACY_AMOUNT_RE = Regex("(?:US\\$|HK\\$|CNY|USD|HKD|EUR|GBP|JPY|KRW|SGD|[¥￥$€£₩])?\\s*\\d{1,3}(?:,\\d{3})*(?:\\.\\d+)?|\\b\\d{5,}\\b")

fun maskAiTextForPrivacy(text: String, privacyMasked: Boolean): String =
    if (!privacyMasked) text else text.replace(PRIVACY_AMOUNT_RE, "****")

@Composable
fun AiStewardScreen(
    viewModel: AiStewardViewModel,
    privacyMasked: Boolean,
    isZh: Boolean,
    onBack: () -> Unit,
    onNavigateTarget: (String) -> Unit = {},
) {
    val state by viewModel.uiState.collectAsState()
    val colors = GildstepThemeTokens.colors

    var protocol by remember(state.config.providerProtocol) { mutableStateOf(state.config.protocolEnum) }
    var baseUrl by remember(state.config.baseUrl) { mutableStateOf(state.config.baseUrl) }
    var model by remember(state.config.model) { mutableStateOf(state.config.model) }
    var apiKeyInput by remember { mutableStateOf("") }
    var allowLanOllama by remember(state.config.allowLanOllamaHttp) { mutableStateOf(state.config.allowLanOllamaHttp) }
    var sharingMode by remember(state.config.dataSharingMode) { mutableStateOf(state.config.sharingModeEnum) }
    var questionInput by rememberSaveable { mutableStateOf("") }

    LaunchedEffect(state.statusNotice) {
        if (state.statusNotice == "AI_CONFIG_SAVED") {
            apiKeyInput = ""
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(GildstepIcons.ArrowBack, contentDescription = if (isZh) "返回" else "Back", tint = colors.inkPrimary)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = if (isZh) "智能管家与周报" else "Smart Steward & Brief",
                    style = MaterialTheme.typography.headlineSmall,
                    color = colors.inkPrimary,
                )
                Text(
                    text = if (isZh) "端到端同步周报 · 直连 API Key / Ollama 问答" else "Synced Weekly Brief · Direct API Key / Ollama Q&A",
                    style = MaterialTheme.typography.bodySmall,
                    color = colors.inkMuted,
                )
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // 1. Synced Desktop Weekly Brief Card
            item {
                SyncedWeeklyBriefCard(
                    brief = state.latestBrief,
                    privacyMasked = privacyMasked,
                    isZh = isZh,
                    onActionClick = onNavigateTarget,
                )
            }

            // 2. Portfolio Q&A & Risk Diagnosis
            item {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.border),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(GildstepIcons.AutoAwesome, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                                Text(
                                    text = if (isZh) "组合问答与风险诊断" else "Portfolio Q&A & Risk Diagnosis",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = colors.inkPrimary,
                                )
                            }
                            Surface(
                                shape = RoundedCornerShape(8.dp),
                                color = if (sharingMode == AiDataSharingMode.REDACTED) colors.statusOkSoft else colors.accentSoft,
                            ) {
                                Text(
                                    text = if (sharingMode == AiDataSharingMode.REDACTED) {
                                        if (isZh) "脱敏比例" else "Redacted"
                                    } else {
                                        if (isZh) "完整上下文" else "Full Context"
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (sharingMode == AiDataSharingMode.REDACTED) colors.statusOk else colors.accent,
                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                )
                            }
                        }

                        val quickPrompts = if (isZh) {
                            listOf("诊断当前组合集中度与汇率风险", "评估未来12个月分红与现金安全垫", "给出再平衡调仓思路")
                        } else {
                            listOf("Diagnose concentration & FX risk", "Review 12M dividend & cash reserve", "Suggest rebalance priorities")
                        }
                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            quickPrompts.forEach { prompt ->
                                FilterChip(
                                    selected = false,
                                    onClick = {
                                        questionInput = prompt
                                        if (state.config.isReadyForRequests) viewModel.askSteward(prompt)
                                    },
                                    label = { Text(prompt) },
                                )
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            OutlinedTextField(
                                value = questionInput,
                                onValueChange = { questionInput = it },
                                modifier = Modifier.weight(1f),
                                visualTransformation = sensitiveInputVisualTransformation(privacyMasked),
                                placeholder = {
                                    Text(if (isZh) "询问组合敞口、风险或再平衡建议…" else "Ask about exposure, risk, or rebalancing...")
                                },
                                singleLine = true,
                            )
                            Button(
                                onClick = {
                                    viewModel.askSteward(questionInput)
                                    questionInput = ""
                                },
                                enabled = state.config.isReadyForRequests && !state.isAskingQa && questionInput.isNotBlank(),
                            ) {
                                if (state.isAskingQa) {
                                    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                                } else {
                                    Icon(GildstepIcons.Send, contentDescription = if (isZh) "发送" else "Send", modifier = Modifier.size(18.dp))
                                }
                            }
                        }

                        if (!state.config.isReadyForRequests) {
                            Text(
                                text = if (isZh) "请在下方配置 HTTPS API Key 或局域网/Tailscale Ollama 后即可发起直连问答（未配置前零出站请求）。" else "Configure an HTTPS API Key or LAN/Tailscale Ollama below to enable direct Q&A (zero outbound traffic until configured).",
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.inkMuted,
                            )
                        }

                        state.qaReplies.forEach { (q, reply) ->
                            HorizontalDivider(color = colors.border)
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(
                                    text = maskAiTextForPrivacy(q, privacyMasked),
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = maskAiTextForPrivacy(reply.answerText, privacyMasked),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.inkSecondary,
                                )
                                Text(
                                    text = "${reply.model} · ${reply.sharingModeUsed.wireValue} · ${reply.disclaimer}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                        }
                    }
                }
            }

            // 3. Direct Mobile AI Provider Settings (Keystore AES-GCM)
            item {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    color = colors.card,
                    border = BorderStroke(1.dp, colors.border),
                ) {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(GildstepIcons.Key, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                            Text(
                                text = if (isZh) "移动端直连 AI 提供商设置" else "Mobile Direct AI Provider Settings",
                                style = MaterialTheme.typography.titleMedium,
                                color = colors.inkPrimary,
                            )
                        }

                        Row(
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AiProviderProtocol.entries.forEach { p ->
                                FilterChip(
                                    selected = protocol == p,
                                    onClick = {
                                        protocol = p
                                        baseUrl = p.defaultBaseUrl
                                        model = p.defaultModel
                                    },
                                    label = { Text(if (isZh) p.labelZh else p.labelEn) },
                                )
                            }
                        }

                        OutlinedTextField(
                            value = baseUrl,
                            onValueChange = { baseUrl = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text(if (isZh) "HTTPS 接口地址 (或 Ollama 地址)" else "HTTPS Base URL (or Ollama URL)") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = model,
                            onValueChange = { model = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text(if (isZh) "模型名称" else "Model ID") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = apiKeyInput,
                            onValueChange = { apiKeyInput = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = {
                                Text(
                                    if (state.config.hasStoredApiKey) {
                                        if (isZh) "API Key（已由 Android Keystore 加密保存，留空保持不变）" else "API Key (Encrypted in Keystore; leave blank to keep)"
                                    } else {
                                        if (isZh) "API Key（仅本机 Keystore AES-GCM 加密，绝不同步）" else "API Key (Local Keystore AES-GCM only; never synced)"
                                    },
                                )
                            },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = if (isZh) "允许局域网 / Tailscale Ollama (HTTP)" else "Allow LAN / Tailscale Ollama (HTTP)",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.inkPrimary,
                                )
                                Text(
                                    text = if (isZh) "仅用于连接内网自托管 Ollama 网关，仍阻断元数据 IP 与重定向" else "For private self-hosted Ollama only; metadata IPs & redirects stay blocked",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = colors.inkMuted,
                                )
                            }
                            Switch(checked = allowLanOllama, onCheckedChange = { allowLanOllama = it })
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            AiDataSharingMode.entries.forEach { m ->
                                FilterChip(
                                    selected = sharingMode == m,
                                    onClick = {
                                        sharingMode = m
                                        viewModel.toggleDataSharingMode(m)
                                    },
                                    label = { Text(if (isZh) m.labelZh else m.labelEn) },
                                    leadingIcon = {
                                        Icon(
                                            if (m == AiDataSharingMode.REDACTED) GildstepIcons.Shield else GildstepIcons.Lock,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    },
                                )
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = {
                                    viewModel.saveProviderConfig(
                                        protocol = protocol,
                                        baseUrl = baseUrl,
                                        model = model,
                                        apiKeyInput = apiKeyInput.takeIf { it.isNotBlank() },
                                        dataSharingMode = sharingMode,
                                        allowLanOllamaHttp = allowLanOllama,
                                        enabled = true,
                                    )
                                },
                                modifier = Modifier.weight(1f),
                            ) {
                                Text(if (isZh) "保存并加密 Key" else "Save & Encrypt Key")
                            }
                            OutlinedButton(
                                onClick = { viewModel.testProviderConnection() },
                                enabled = state.config.isReadyForRequests && !state.isTestingConnection,
                            ) {
                                Text(if (state.isTestingConnection) "..." else if (isZh) "测试连接" else "Test")
                            }
                            if (state.config.hasStoredApiKey) {
                                IconButton(onClick = { viewModel.clearStoredApiKey() }) {
                                    Icon(GildstepIcons.DeleteOutline, contentDescription = if (isZh) "清除密钥" else "Clear Key", tint = colors.statusDanger)
                                }
                            }
                        }

                        state.statusNotice?.let { notice ->
                            Text(
                                text = localizedAiStewardNotice(notice, isZh),
                                style = MaterialTheme.typography.bodySmall,
                                color = colors.accent,
                            )
                        }
                    }
                }
            }

            item { Spacer(Modifier.height(24.dp)) }
        }
    }
}

private fun localizedAiStewardNotice(raw: String, isZh: Boolean): String = when {
    raw == "AI_CONFIG_SAVED" -> if (isZh) "AI 配置与加密密钥已保存。" else "AI provider config and encrypted key saved."
    raw == "AI_KEY_CLEARED" -> if (isZh) "已清除本机加密存储的 API Key。" else "Stored encrypted API key cleared."
    raw == "AI_SHARING_FULL" -> if (isZh) "已切换为完整组合数据共享模式。" else "Switched to Full Portfolio Context mode."
    raw == "AI_SHARING_REDACTED" -> if (isZh) "已切换为脱敏比例摘要模式。" else "Switched to Redacted Ratios Only mode."
    raw == "AI_CONN_OK" -> if (isZh) "连接测试通过，服务响应正常。" else "Connection test succeeded."
    raw == "AI_QA_DONE" -> if (isZh) "已生成最新组合问答分析。" else "Portfolio Q&A reply ready."
    raw == "KEYSTORE_LOCKED" -> if (isZh) "硬件密钥库当前锁定，暂不可保存密钥。" else "Hardware Keystore locked; cannot save API key."
    raw.startsWith("AI_CONFIG_INVALID:") -> if (isZh) "配置校验未通过，请检查 HTTPS 地址与模型名称。" else "Invalid AI config; check HTTPS endpoint and model."
    raw.startsWith("AI_CONN_FAILED:") -> if (isZh) "连接测试失败，请核对接口地址、网络与密钥。" else "Connection test failed; check URL, network, and key."
    raw.startsWith("AI_QA_FAILED:") -> if (isZh) "问答请求未完成，请稍后重试。" else "Q&A request failed; please retry."
    else -> if (isZh) "AI 状态已更新。" else "AI status updated."
}

@Composable
fun SyncedWeeklyBriefCard(
    brief: AiWeeklyBriefEnvelope?,
    privacyMasked: Boolean,
    isZh: Boolean,
    modifier: Modifier = Modifier,
    onActionClick: (String) -> Unit = {},
) {
    val colors = GildstepThemeTokens.colors
    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        color = colors.card,
        border = BorderStroke(1.dp, colors.accentBorder),
    ) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Icon(GildstepIcons.AutoAwesome, contentDescription = null, tint = colors.accent, modifier = Modifier.size(18.dp))
                    Text(
                        text = if (isZh) "智能管家周报" else "Smart Steward Brief",
                        style = MaterialTheme.typography.titleMedium,
                        color = colors.inkPrimary,
                    )
                }
                if (brief != null) {
                    Text(
                        text = "${brief.sourceDevice} · ${brief.periodLabel}",
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.inkMuted,
                    )
                }
            }

            if (brief == null) {
                Text(
                    text = if (isZh) {
                        "尚未收到桌面端加密同步周报。在桌面端生成周报并完成同步后，将自动加密推送至此。"
                    } else {
                        "No synced Desktop weekly brief yet. Generate a brief on Desktop and sync to read it here."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = colors.inkMuted,
                )
            } else {
                Text(
                    text = maskAiTextForPrivacy(brief.headline, privacyMasked),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.inkPrimary,
                )

                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    BriefCounterChip(
                        label = if (isZh) "审计待查" else "Audit",
                        value = brief.auditIssueCount.toString(),
                        accent = if (brief.auditIssueCount > 0) colors.statusWarn else colors.statusOk,
                        modifier = Modifier.weight(1f),
                    )
                    BriefCounterChip(
                        label = if (isZh) "最大偏离" else "Max Drift",
                        value = String.format(java.util.Locale.US, "%.1f%%", brief.rebalanceDriftMaxBps / 100.0),
                        accent = if (brief.rebalanceDriftMaxBps >= 500) colors.statusWarn else colors.accent,
                        modifier = Modifier.weight(1f),
                    )
                    BriefCounterChip(
                        label = if (isZh) "临近财报" else "Earnings",
                        value = brief.upcomingEarningsCount.toString(),
                        accent = colors.series2,
                        modifier = Modifier.weight(1f),
                    )
                }

                brief.highlights.take(4).forEach { hl ->
                    val icon = when (hl.severity) {
                        "ok" -> GildstepIcons.CheckCircle
                        "warn", "danger" -> GildstepIcons.WarningAmber
                        else -> GildstepIcons.AutoAwesome
                    }
                    val tint = when (hl.severity) {
                        "ok" -> colors.statusOk
                        "warn" -> colors.statusWarn
                        "danger" -> colors.statusDanger
                        else -> colors.accent
                    }
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(16.dp).padding(top = 2.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(maskAiTextForPrivacy(hl.title, privacyMasked), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = colors.inkPrimary)
                            Text(maskAiTextForPrivacy(hl.detail, privacyMasked), style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                        }
                    }
                }

                if (brief.actionItems.isNotEmpty()) {
                    HorizontalDivider(color = colors.border)
                    brief.actionItems.take(3).forEach { act ->
                        Surface(
                            onClick = { onActionClick(act.targetView) },
                            shape = RoundedCornerShape(10.dp),
                            color = colors.elevated,
                        ) {
                            Column(modifier = Modifier.fillMaxWidth().padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(maskAiTextForPrivacy(act.title, privacyMasked), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = colors.accent)
                                Text(maskAiTextForPrivacy(act.rationale, privacyMasked), style = MaterialTheme.typography.bodySmall, color = colors.inkSecondary)
                            }
                        }
                    }
                }

                Text(text = brief.disclaimer, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
            }
        }
    }
}

@Composable
private fun BriefCounterChip(
    label: String,
    value: String,
    accent: androidx.compose.ui.graphics.Color,
    modifier: Modifier = Modifier,
) {
    val colors = GildstepThemeTokens.colors
    Surface(modifier = modifier, shape = RoundedCornerShape(10.dp), color = colors.elevated) {
        Column(modifier = Modifier.padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(label, style = MaterialTheme.typography.bodySmall, color = colors.inkMuted)
            Text(value, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, color = accent)
        }
    }
}
