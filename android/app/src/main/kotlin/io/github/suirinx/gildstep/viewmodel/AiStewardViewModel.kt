package io.github.suirinx.gildstep.viewmodel

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import io.github.suirinx.gildstep.ai.AiDataSharingMode
import io.github.suirinx.gildstep.ai.AiProviderProtocol
import io.github.suirinx.gildstep.ai.AiStewardQaReply
import io.github.suirinx.gildstep.ai.MobileAiConfig
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.PortfolioScope
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Immutable
data class AiStewardUiState(
    val isLoading: Boolean = true,
    val latestBrief: AiWeeklyBriefEnvelope? = null,
    val briefHistory: List<AiWeeklyBriefEnvelope> = emptyList(),
    val config: MobileAiConfig = MobileAiConfig(),
    val isTestingConnection: Boolean = false,
    val isAskingQa: Boolean = false,
    val qaReplies: List<Pair<String, AiStewardQaReply>> = emptyList(),
    val statusNotice: String? = null,
)

/**
 * ViewModel for Android Lightweight AI Synergy (`docs/V1_4_CONTRACT.md` Section B):
 * - Synced Desktop Weekly Brief Reader (`ai_weekly_brief_v1`)
 * - Direct Mobile AI Provider Settings (Keystore-encrypted API Key or LAN/Tailscale Ollama)
 * - Portfolio Q&A & Risk Diagnosis honoring `dataSharingMode` (`full` default once configured, toggleable to `redacted`)
 */
class AiStewardViewModel(
    private val container: GildstepAppContainer,
) : ViewModel() {

    private val _uiState = MutableStateFlow(AiStewardUiState())
    val uiState: StateFlow<AiStewardUiState> = _uiState.asStateFlow()

    private var qaJob: Job? = null

    init {
        viewModelScope.launch {
            container.ledgerRevision.collectLatest {
                reloadState()
            }
        }
        viewModelScope.launch {
            container.lockManager.state.collectLatest { lock ->
                if (lock.isLocked) {
                    qaJob?.cancel()
                    qaJob = null
                    _uiState.update { it.copy(isAskingQa = false, qaReplies = emptyList()) }
                }
            }
        }
    }

    fun reloadState() {
        viewModelScope.launch {
            val loaded = withContext(Dispatchers.IO) {
                val localeTag = container.preferencesRepo.preferences.value.locale.languageTag
                val briefs = container.ledgerRepo.listAiWeeklyBriefs(limit = 12)
                val latest = briefs.firstOrNull { it.locale.equals(localeTag, ignoreCase = true) }
                    ?: briefs.firstOrNull()
                val cfg = container.aiApiKeyStore.loadConfig()
                Triple(latest, briefs, cfg)
            }
            _uiState.update {
                it.copy(
                    isLoading = false,
                    latestBrief = loaded.first,
                    briefHistory = loaded.second,
                    config = loaded.third,
                )
            }
        }
    }

    fun saveProviderConfig(
        protocol: AiProviderProtocol,
        baseUrl: String,
        model: String,
        apiKeyInput: String?,
        dataSharingMode: AiDataSharingMode,
        allowLanOllamaHttp: Boolean,
        enabled: Boolean = true,
    ) {
        viewModelScope.launch {
            if (container.lockManager.state.value.syncAndOAuthLocked) {
                _uiState.update { it.copy(statusNotice = "KEYSTORE_LOCKED") }
                return@launch
            }
            runCatching {
                withContext(Dispatchers.IO) {
                    val draftCfg = MobileAiConfig(
                        enabled = enabled,
                        providerProtocol = protocol.wireValue,
                        baseUrl = baseUrl.trim().trimEnd('/'),
                        model = model.trim().ifEmpty { protocol.defaultModel },
                        dataSharingMode = dataSharingMode.wireValue,
                        allowLanOllamaHttp = allowLanOllamaHttp,
                    )
                    container.mobileAiClient.validateEndpointUrl(draftCfg)
                    if (!apiKeyInput.isNullOrBlank()) {
                        container.aiApiKeyStore.saveApiKey(apiKeyInput.trim())
                    }
                    container.aiApiKeyStore.saveConfig(draftCfg)
                }
            }.onSuccess { saved ->
                _uiState.update { it.copy(config = saved, statusNotice = "AI_CONFIG_SAVED") }
            }.onFailure { err ->
                _uiState.update { it.copy(statusNotice = "AI_CONFIG_INVALID:${err.message?.take(48).orEmpty()}") }
            }
        }
    }

    fun clearStoredApiKey() {
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) {
                container.aiApiKeyStore.clearApiKey()
                val cur = container.aiApiKeyStore.loadConfig()
                container.aiApiKeyStore.saveConfig(cur.copy(hasStoredApiKey = false))
            }
            _uiState.update { it.copy(config = saved, statusNotice = "AI_KEY_CLEARED") }
        }
    }

    fun toggleDataSharingMode(mode: AiDataSharingMode) {
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) {
                val cur = container.aiApiKeyStore.loadConfig()
                container.aiApiKeyStore.saveConfig(cur.copy(dataSharingMode = mode.wireValue))
            }
            _uiState.update { it.copy(config = saved, statusNotice = "AI_SHARING_${mode.wireValue.uppercase()}") }
        }
    }

    fun testProviderConnection() {
        viewModelScope.launch {
            if (_uiState.value.isTestingConnection) return@launch
            _uiState.update { it.copy(isTestingConnection = true, statusNotice = null) }
            runCatching {
                container.mobileAiClient.testConnection()
            }.onSuccess {
                _uiState.update { it.copy(isTestingConnection = false, statusNotice = "AI_CONN_OK") }
            }.onFailure { err ->
                _uiState.update { it.copy(isTestingConnection = false, statusNotice = "AI_CONN_FAILED:${err.message?.take(48).orEmpty()}") }
            }
        }
    }

    fun askSteward(question: String) {
        val clean = question.trim()
        if (clean.isEmpty() || container.lockManager.isLocked) return
        qaJob?.cancel()
        qaJob = viewModelScope.launch {
            _uiState.update { it.copy(isAskingQa = true, statusNotice = null) }
            try {
                val reply = withContext(Dispatchers.IO) {
                    val prefs = container.preferencesRepo.preferences.value
                    val summary = LedgerEngine.computePortfolioSummary(
                        scope = PortfolioScope.INVESTMENT,
                        asOfDate = LocalDate.now().toString(),
                        baseCurrency = prefs.baseCurrency,
                        accounts = container.accountRepo.listAccounts(includeArchived = false),
                        assets = container.accountRepo.listAssets(),
                        events = container.ledgerRepo.listAllEvents(),
                        positionEntries = container.ledgerRepo.listAllPositionEntries(),
                        cashEntries = container.ledgerRepo.listAllCashEntries(),
                        quoteSnapshots = container.ledgerRepo.listQuoteSnapshots(),
                        fxSnapshots = container.ledgerRepo.listFxSnapshots(),
                        instruments = container.accountRepo.listInstruments(),
                    )
                    container.mobileAiClient.askPortfolioSteward(
                        question = clean,
                        summary = summary,
                        isZh = prefs.locale == AppLocale.ZH_CN,
                    )
                }
                _uiState.update {
                    it.copy(
                        isAskingQa = false,
                        qaReplies = (listOf(clean to reply) + it.qaReplies).take(12),
                        statusNotice = "AI_QA_DONE",
                    )
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Exception) {
                _uiState.update {
                    it.copy(
                        isAskingQa = false,
                        statusNotice = "AI_QA_FAILED:${err.message?.take(48).orEmpty()}",
                    )
                }
            }
        }
    }
}
