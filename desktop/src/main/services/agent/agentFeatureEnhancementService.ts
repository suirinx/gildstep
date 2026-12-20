// Round 7 Item 8: EXE Agent 1-Time Onboarding + 9 Granular Per-Feature Toggles + Opt-In Handlers.
//
// HARD SECURITY & PRIVACY INVARIANTS:
// 1. Every opt-in Agent action strictly enforces `config.enhancementsEnabled && config.toggles[key]`.
// 2. Zero personal monetary amounts/balances leave `coachRebalancePlan` (`privacy_ratio_only`),
//    `generateCustomStrategyDsl` (zero portfolio data), `diagnoseDataHealth` (error codes & symbols only),
//    `summarizeFlashNews48h` / `analyzeDisclosureWithAgent` / `generateTop50EarningsBrief` (public inputs only).
// 3. `parseComplexBookkeepingFallback` ALWAYS returns `requiresConfirmation: true, autoCommitted: false` —
//    NEVER mutates the ledger directly.
// 4. `generateCustomStrategyDsl` strictly validates every generated DSL with `customStrategyDefinitionSchema.parse(...)`.
// 5. Wires `RealtimeTranslationService.setAiTranslate(...)` dynamically when `newsDigestAndTranslate` is enabled.

import type {
  AgentAnalyzeDisclosureInput,
  AgentAnalyzeDisclosureResult,
  AgentCoachRebalancePlanInput,
  AgentCoachRebalancePlanResult,
  AgentDiagnoseDataHealthInput,
  AgentDiagnoseDataHealthResult,
  AgentFeatureEnhancementConfig,
  AgentFeatureToggleKey,
  AgentGenerateCustomStrategyDslInput,
  AgentGenerateCustomStrategyDslResult,
  AgentGenerateTop50EarningsBriefInput,
  AgentGenerateTop50EarningsBriefResult,
  AgentParseBookkeepingFallbackInput,
  AgentParseBookkeepingFallbackResult,
  AgentParsedBookkeepingDraftRow,
  AgentSummarizeFlashNews48hInput,
  AgentSummarizeFlashNews48hResult,
  CurrencyCode,
  UpdateAgentFeatureConfigInput
} from '../../../shared/types/domain'
import {
  AGENT_FEATURE_TOGGLE_KEYS,
  createDefaultAgentFeatureConfig
} from '../../../shared/types/domain'
import type { CustomStrategyDefinition } from '../../../shared/engine/strategyRegistryCustom'
import type { SqliteEngine } from '../../db/engine'
import type { AiTranslateFn, RealtimeTranslationService } from '../intel/realtimeTranslationService'
import {
  runOllamaCompletion,
  type LoopbackHttpRequestFn
} from './ollamaLocalClient'

export const AGENT_FEATURE_CONFIG_META_KEY = 'round7_agent_feature_config' as const

export class AgentFeatureDisabledError extends Error {
  public readonly featureKey: AgentFeatureToggleKey

  constructor(featureKey: AgentFeatureToggleKey) {
    super(`Agent enhancement feature "${featureKey}" is disabled in settings`)
    this.name = 'AgentFeatureDisabledError'
    this.featureKey = featureKey
  }
}

export interface AgentFeatureOllamaConfigProvider {
  getOllamaSettings: () => {
    baseUrl?: string | null
    model?: string | null
    timeoutSeconds?: number
  }
}

export interface AgentFeatureEnhancementServiceOptions {
  engine: SqliteEngine
  ollamaConfigProvider?: AgentFeatureOllamaConfigProvider
  translationService?: RealtimeTranslationService | null
  ollamaRequestImpl?: LoopbackHttpRequestFn
  nowProvider?: () => Date
}

function sanitizePublicTickerList(tickers: readonly string[] | undefined): string[] {
  if (!tickers || tickers.length === 0) return []
  const out = new Set<string>()
  for (const raw of tickers) {
    const clean = raw.trim().toUpperCase()
    if (/^[A-Z0-9^.=_-]{1,14}$/.test(clean)) {
      out.add(clean)
    }
  }
  return Array.from(out).slice(0, 30)
}

/**
 * Strips any accidental currency figures or long digit strings from free text before sending
 * to optional local reasoning endpoints.
 */
function stripSensitiveNumbersForRatioMode(raw: string): string {
  return raw
    .replace(/(?:[$€£¥]|CNY|USD|HKD|EUR|JPY|GBP)\s*\d[\d,]*(?:\.\d+)?/gi, '[REDACTED_AMOUNT]')
    .replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, '[REDACTED_NUM]')
    .trim()
}

function extractFirstJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const firstBrace = candidate.indexOf('{')
  const lastBrace = candidate.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1))
  }
  return JSON.parse(candidate)
}

export class AgentFeatureEnhancementService {
  private readonly engine: SqliteEngine
  private readonly ollamaConfigProvider?: AgentFeatureOllamaConfigProvider
  private translationService: RealtimeTranslationService | null
  private readonly ollamaRequestImpl?: LoopbackHttpRequestFn
  private readonly nowProvider: () => Date

  constructor(options: AgentFeatureEnhancementServiceOptions) {
    this.engine = options.engine
    this.ollamaConfigProvider = options.ollamaConfigProvider
    this.translationService = options.translationService ?? null
    this.ollamaRequestImpl = options.ollamaRequestImpl
    this.nowProvider = options.nowProvider ?? (() => new Date())
    this.syncTranslationBridge()
  }

  public attachTranslationService(svc: RealtimeTranslationService | null): void {
    this.translationService = svc
    this.syncTranslationBridge()
  }

  public getFeatureConfig(): AgentFeatureEnhancementConfig {
    const nowIso = this.nowProvider().toISOString()
    const defaults = createDefaultAgentFeatureConfig(nowIso)
    const row = this.engine.get<{ value_json: string }>(
      'SELECT value_json FROM app_meta WHERE key = ?',
      AGENT_FEATURE_CONFIG_META_KEY
    )
    if (!row?.value_json) {
      return defaults
    }
    try {
      const parsed = JSON.parse(row.value_json) as Partial<AgentFeatureEnhancementConfig>
      const toggles = { ...defaults.toggles }
      if (parsed.toggles && typeof parsed.toggles === 'object') {
        for (const key of AGENT_FEATURE_TOGGLE_KEYS) {
          if (typeof parsed.toggles[key] === 'boolean') {
            toggles[key] = parsed.toggles[key]
          }
        }
      }
      return {
        enhancementsEnabled: Boolean(parsed.enhancementsEnabled),
        onboardingPrompted: Boolean(parsed.onboardingPrompted),
        toggles,
        updatedAt: typeof parsed.updatedAt === 'string' && parsed.updatedAt ? parsed.updatedAt : nowIso
      }
    } catch {
      return defaults
    }
  }

  public setFeatureConfig(patch: UpdateAgentFeatureConfigInput): AgentFeatureEnhancementConfig {
    const current = this.getFeatureConfig()
    const nowIso = this.nowProvider().toISOString()
    const nextToggles = { ...current.toggles }
    if (patch.toggles) {
      for (const key of AGENT_FEATURE_TOGGLE_KEYS) {
        if (typeof patch.toggles[key] === 'boolean') {
          nextToggles[key] = patch.toggles[key]!
        }
      }
    }
    const next: AgentFeatureEnhancementConfig = {
      enhancementsEnabled:
        typeof patch.enhancementsEnabled === 'boolean'
          ? patch.enhancementsEnabled
          : current.enhancementsEnabled,
      onboardingPrompted:
        typeof patch.onboardingPrompted === 'boolean'
          ? patch.onboardingPrompted
          : current.onboardingPrompted,
      toggles: nextToggles,
      updatedAt: nowIso
    }

    this.engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      AGENT_FEATURE_CONFIG_META_KEY,
      JSON.stringify(next),
      nowIso
    )
    this.syncTranslationBridge(next)
    return next
  }

  public markOnboardingPrompted(): AgentFeatureEnhancementConfig {
    return this.setFeatureConfig({ onboardingPrompted: true })
  }

  public isFeatureEnabled(key: AgentFeatureToggleKey): boolean {
    const cfg = this.getFeatureConfig()
    return cfg.enhancementsEnabled && cfg.toggles[key]
  }

  private assertFeatureEnabled(key: AgentFeatureToggleKey): void {
    if (!this.isFeatureEnabled(key)) {
      throw new AgentFeatureDisabledError(key)
    }
  }

  private async tryLocalOllama(
    systemPrompt: string,
    userPrompt: string,
    options?: { jsonFormat?: boolean; timeoutMs?: number; signal?: AbortSignal }
  ): Promise<{ text: string; model: string } | null> {
    const settings = this.ollamaConfigProvider?.getOllamaSettings()
    const model = settings?.model?.trim()
    if (!model) return null
    try {
      const res = await runOllamaCompletion({
        baseUrl: settings?.baseUrl,
        model,
        systemPrompt,
        userPrompt,
        jsonFormat: options?.jsonFormat,
        timeoutMs: options?.timeoutMs ?? Math.min(45_000, (settings?.timeoutSeconds ?? 30) * 1000),
        signal: options?.signal,
        requestImpl: this.ollamaRequestImpl
      })
      return { text: res.text, model: res.model }
    } catch {
      return null
    }
  }

  /**
   * Builds and wires an `AiTranslateFn` into `RealtimeTranslationService` strictly when
   * `enhancementsEnabled && toggles.newsDigestAndTranslate` is true; clears it otherwise.
   */
  public syncTranslationBridge(overrideConfig?: AgentFeatureEnhancementConfig): void {
    if (!this.translationService) return
    const cfg = overrideConfig ?? this.getFeatureConfig()
    if (!cfg.enhancementsEnabled || !cfg.toggles.newsDigestAndTranslate) {
      this.translationService.setAiTranslate(null)
      return
    }

    const aiTranslateFn: AiTranslateFn = async ({ protectedText, targetLocale, signal }) => {
      if (!this.isFeatureEnabled('newsDigestAndTranslate')) return null
      const targetLangLabel = targetLocale === 'zh-CN' ? 'Simplified Chinese' : 'English'
      const llm = await this.tryLocalOllama(
        `Translate the public financial headline cleanly into ${targetLangLabel}. Keep all [[TK_N]] placeholders verbatim. Output ONLY the translated text.`,
        protectedText,
        { timeoutMs: 8_000, signal }
      )
      return llm?.text?.trim() || null
    }

    this.translationService.setAiTranslate(aiTranslateFn)
  }

  /**
   * 1. Summarize 48h Public Flash News (`newsDigestAndTranslate`).
   * Strictly receives public news text + anonymized tickers only.
   */
  public async summarizeFlashNews48h(
    input: AgentSummarizeFlashNews48hInput,
    signal?: AbortSignal
  ): Promise<AgentSummarizeFlashNews48hResult> {
    this.assertFeatureEnabled('newsDigestAndTranslate')
    const generatedAt = this.nowProvider().toISOString()
    const cleanItems = (input.items ?? [])
      .slice(0, 60)
      .map((it) => ({
        title: it.title.trim().slice(0, 200),
        summary: it.summary?.trim().slice(0, 240) ?? '',
        publishedAt: it.publishedAt?.trim() ?? '',
        source: it.source?.trim() ?? 'public_feed',
        tickers: sanitizePublicTickerList(it.tickers)
      }))
      .filter((it) => it.title.length > 0)

    const focusTickers = sanitizePublicTickerList(input.focusTickers)
    const tickerSet = new Set<string>(focusTickers)
    for (const it of cleanItems) {
      for (const t of it.tickers) tickerSet.add(t)
    }
    const impactedTickers = Array.from(tickerSet).slice(0, 15)

    const llm = await this.tryLocalOllama(
      'You are a concise public market news editor. Summarize public 48h headlines into JSON: {"summaryZh":"...","summaryEn":"...","keyThemes":["..."]}. Never fabricate prices or numbers.',
      JSON.stringify({
        focusTickers,
        headlines: cleanItems.slice(0, 25).map((i) => i.title)
      }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as {
          summaryZh?: string
          summaryEn?: string
          keyThemes?: string[]
        }
        if (parsed.summaryZh || parsed.summaryEn) {
          return {
            summaryZh: String(parsed.summaryZh ?? parsed.summaryEn ?? '').trim(),
            summaryEn: String(parsed.summaryEn ?? parsed.summaryZh ?? '').trim(),
            keyThemes: Array.isArray(parsed.keyThemes)
              ? parsed.keyThemes.map((t) => String(t).trim()).filter(Boolean).slice(0, 6)
              : [],
            impactedTickers,
            itemCountAnalyzed: cleanItems.length,
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fall through to deterministic synthesis
      }
    }

    const topHeadlines = cleanItems.slice(0, 5).map((i) => i.title)
    const keyThemes = topHeadlines.map((h) => h.slice(0, 64))
    const summaryZh =
      cleanItems.length === 0
        ? '最近 48 小时内暂无可供归纳的公开市场快讯。'
        : `已归纳最近 48 小时共 ${cleanItems.length} 条公开快讯，重点事件包括：${topHeadlines.slice(0, 3).join('；')}。`
    const summaryEn =
      cleanItems.length === 0
        ? 'No public market flash news items available in the last 48 hours.'
        : `Synthesized ${cleanItems.length} public 48h newsflash items. Top highlights: ${topHeadlines.slice(0, 3).join('; ')}.`

    return {
      summaryZh,
      summaryEn,
      keyThemes,
      impactedTickers,
      itemCountAnalyzed: cleanItems.length,
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 2. Analyze Public Disclosure Filing (`disclosuresSynthesis`).
   * Strictly receives public filing text + tickers only.
   */
  public async analyzeDisclosureWithAgent(
    input: AgentAnalyzeDisclosureInput,
    signal?: AbortSignal
  ): Promise<AgentAnalyzeDisclosureResult> {
    this.assertFeatureEnabled('disclosuresSynthesis')
    const generatedAt = this.nowProvider().toISOString()
    const entityName = input.entityName.trim().slice(0, 120)
    const excerpt = input.publicExcerptText.trim().slice(0, 6000)
    const referencedTickers = sanitizePublicTickerList(input.tickers)

    const llm = await this.tryLocalOllama(
      'Analyze this public regulatory disclosure excerpt objectively. Output JSON: {"summaryZh":"...","summaryEn":"...","keySignals":["..."],"cautionNotes":["..."]}. Never fabricate figures not present in the excerpt.',
      JSON.stringify({
        filingKind: input.filingKind,
        entityName,
        filingDate: input.filingDate ?? null,
        tickers: referencedTickers,
        excerpt
      }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as {
          summaryZh?: string
          summaryEn?: string
          keySignals?: string[]
          cautionNotes?: string[]
        }
        if (parsed.summaryZh || parsed.summaryEn) {
          return {
            summaryZh: String(parsed.summaryZh ?? parsed.summaryEn ?? '').trim(),
            summaryEn: String(parsed.summaryEn ?? parsed.summaryZh ?? '').trim(),
            keySignals: Array.isArray(parsed.keySignals)
              ? parsed.keySignals.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
              : [],
            referencedTickers,
            cautionNotes: Array.isArray(parsed.cautionNotes)
              ? parsed.cautionNotes.map((s) => String(s).trim()).filter(Boolean).slice(0, 4)
              : ['公开申报存在法定披露延迟，请以官方原文为准。'],
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fallback below
      }
    }

    const snippet = excerpt.slice(0, 180)
    const tickerLabel = referencedTickers.length > 0 ? referencedTickers.join(', ') : 'N/A'
    return {
      summaryZh: `已读取 ${entityName} 的公开 ${input.filingKind.toUpperCase()} 披露摘要（涉及标的：${tickerLabel}）。摘录要点：${snippet}`,
      summaryEn: `Reviewed public ${input.filingKind.toUpperCase()} disclosure for ${entityName} (tickers: ${tickerLabel}). Key excerpt: ${snippet}`,
      keySignals: referencedTickers.map((t) => `${entityName} disclosed activity referencing ${t}`),
      referencedTickers,
      cautionNotes: [
        '公开监管文件通常存在申报时滞，且可能包含期权行权、自动减持计划或宽区间金额。',
        'Regulatory filings carry statutory reporting lags and may reflect scheduled plans or wide range bands.'
      ],
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 3. Generate US Top 50 Earnings Brief (`top50EarningsBrief`).
   * Strictly receives public symbol & earnings schedule data only.
   */
  public async generateTop50EarningsBrief(
    input: AgentGenerateTop50EarningsBriefInput,
    signal?: AbortSignal
  ): Promise<AgentGenerateTop50EarningsBriefResult> {
    this.assertFeatureEnabled('top50EarningsBrief')
    const generatedAt = this.nowProvider().toISOString()
    const focusSet = new Set(sanitizePublicTickerList(input.focusTickers))

    const upcoming = (input.entries ?? [])
      .filter((e) => e.nextEarningsDate && e.dateStatus !== 'pending_announcement')
      .sort((a, b) => (a.nextEarningsDate ?? '9999').localeCompare(b.nextEarningsDate ?? '9999'))
    const pendingWatchlist = (input.entries ?? [])
      .filter((e) => !e.nextEarningsDate || e.dateStatus === 'pending_announcement')
      .map((e) => e.symbol.trim().toUpperCase())
      .slice(0, 20)

    const upcomingHighlights = upcoming.slice(0, 10).map((e) => ({
      symbol: e.symbol.trim().toUpperCase(),
      nextEarningsDate: e.nextEarningsDate!,
      dateStatus: e.dateStatus === 'confirmed' ? ('confirmed' as const) : ('estimated' as const),
      note: `${e.name}${e.epsForecast ? ` · EPS Est ${e.epsForecast}` : ''}${focusSet.has(e.symbol.trim().toUpperCase()) ? ' ★' : ''}`
    }))

    const llm = await this.tryLocalOllama(
      'Summarize the upcoming US Top 50 earnings schedule strictly from the provided JSON dates. Output JSON: {"headlineZh":"...","headlineEn":"..."}. Never invent dates.',
      JSON.stringify({ upcoming: upcomingHighlights.slice(0, 8), pendingCount: pendingWatchlist.length }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as { headlineZh?: string; headlineEn?: string }
        if (parsed.headlineZh || parsed.headlineEn) {
          return {
            headlineZh: String(parsed.headlineZh ?? parsed.headlineEn ?? '').trim(),
            headlineEn: String(parsed.headlineEn ?? parsed.headlineZh ?? '').trim(),
            upcomingHighlights,
            pendingWatchlist,
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fallback below
      }
    }

    const firstThree = upcomingHighlights
      .slice(0, 3)
      .map((h) => `${h.symbol} (${h.nextEarningsDate})`)
      .join(', ')

    return {
      headlineZh:
        upcomingHighlights.length > 0
          ? `近期美股龙头财报聚焦：${firstThree}；另有 ${pendingWatchlist.length} 家待公司公布下季日期。`
          : `当前 Top 50 标的中共有 ${pendingWatchlist.length} 家待公布下一财季日期，未生成任何估算日期。`,
      headlineEn:
        upcomingHighlights.length > 0
          ? `Upcoming US mega-cap earnings watch: ${firstThree}; ${pendingWatchlist.length} additional leaders pending next-quarter announcement.`
          : `${pendingWatchlist.length} US Top 50 leaders currently pending next-quarter earnings announcement; zero dates fabricated.`,
      upcomingHighlights,
      pendingWatchlist,
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 4. Natural-Language & Complex Statement Bookkeeping Fallback (`nlBookkeepingAndStatementFallback`).
   * Local Ollama preferred; ALWAYS returns `requiresConfirmation: true, autoCommitted: false` —
   * NEVER auto-commits any ledger write!
   */
  public async parseComplexBookkeepingFallback(
    input: AgentParseBookkeepingFallbackInput,
    signal?: AbortSignal
  ): Promise<AgentParseBookkeepingFallbackResult> {
    this.assertFeatureEnabled('nlBookkeepingAndStatementFallback')
    const generatedAt = this.nowProvider().toISOString()
    const defaultCurrency: CurrencyCode = input.defaultCurrency ?? 'CNY'
    const defaultDate =
      input.defaultDate && /^\d{4}-\d{2}-\d{2}$/.test(input.defaultDate)
        ? input.defaultDate
        : generatedAt.slice(0, 10)
    const rawText = input.rawText.trim().slice(0, 4000)

    const llm = await this.tryLocalOllama(
      'Parse the user bookkeeping note into structured draft rows. Output JSON: {"drafts":[{"eventType":"BUY|SELL|DIVIDEND|DEPOSIT|WITHDRAW|FEE|REPAYMENT","symbol":"AAPL or null","quantity":10,"unitPrice":120.5,"amount":1205,"currency":"USD","eventDate":"YYYY-MM-DD","note":"...","confidence":"high|medium|low"}],"warnings":["..."]}.',
      JSON.stringify({ rawText, defaultCurrency, defaultDate }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as {
          drafts?: Array<Partial<AgentParsedBookkeepingDraftRow>>
          warnings?: string[]
        }
        if (Array.isArray(parsed.drafts) && parsed.drafts.length > 0) {
          const validEventTypes = new Set(['BUY', 'SELL', 'DIVIDEND', 'DEPOSIT', 'WITHDRAW', 'FEE', 'REPAYMENT'])
          const validCurrencies = new Set(['CNY', 'USD', 'HKD', 'EUR', 'JPY', 'GBP', 'SGD', 'KRW'])
          const drafts: AgentParsedBookkeepingDraftRow[] = parsed.drafts.slice(0, 20).map((d) => ({
            eventType: validEventTypes.has(String(d.eventType ?? '').toUpperCase())
              ? (String(d.eventType).toUpperCase() as AgentParsedBookkeepingDraftRow['eventType'])
              : 'BUY',
            symbol: typeof d.symbol === 'string' && d.symbol.trim() ? d.symbol.trim().toUpperCase() : null,
            quantity: typeof d.quantity === 'number' && Number.isFinite(d.quantity) && d.quantity > 0 ? d.quantity : null,
            unitPrice: typeof d.unitPrice === 'number' && Number.isFinite(d.unitPrice) && d.unitPrice >= 0 ? d.unitPrice : null,
            amount: typeof d.amount === 'number' && Number.isFinite(d.amount) && d.amount >= 0 ? d.amount : null,
            currency: validCurrencies.has(String(d.currency ?? '').toUpperCase())
              ? (String(d.currency).toUpperCase() as CurrencyCode)
              : defaultCurrency,
            eventDate:
              typeof d.eventDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d.eventDate)
                ? d.eventDate
                : defaultDate,
            note: String(d.note ?? rawText.slice(0, 100)).trim(),
            confidence: d.confidence === 'high' || d.confidence === 'low' ? d.confidence : 'medium'
          }))
          return {
            requiresConfirmation: true,
            autoCommitted: false,
            drafts,
            warnings: Array.isArray(parsed.warnings)
              ? parsed.warnings.map((w) => String(w).trim()).filter(Boolean)
              : ['解析草稿需经用户确认后方可写入账本。'],
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fall through to deterministic parser
      }
    }

    // Deterministic offline draft extraction (NEVER auto-commits!)
    const drafts: AgentParsedBookkeepingDraftRow[] = []
    const lines = rawText.split(/\r?\n|；|;/).map((l) => l.trim()).filter(Boolean)
    for (const line of lines.slice(0, 15)) {
      let eventType: AgentParsedBookkeepingDraftRow['eventType'] = 'BUY'
      if (/卖出|减仓|sell|sold/i.test(line)) eventType = 'SELL'
      else if (/分红|派息|dividend/i.test(line)) eventType = 'DIVIDEND'
      else if (/还款|repay/i.test(line)) eventType = 'REPAYMENT'
      else if (/入金|转入|deposit/i.test(line)) eventType = 'DEPOSIT'
      else if (/出金|转出|消费|withdraw/i.test(line)) eventType = 'WITHDRAW'
      else if (/手续费|扣费|fee/i.test(line)) eventType = 'FEE'

      const curMatch = line.match(/\b(USD|CNY|HKD|EUR|JPY|GBP|SGD|KRW)\b/i)
      const currency: CurrencyCode = curMatch
        ? (curMatch[1].toUpperCase() as CurrencyCode)
        : /\$|美元/.test(line)
          ? 'USD'
          : /港币|港元/.test(line)
            ? 'HKD'
            : defaultCurrency

      const dateMatch = line.match(/\b(20\d{2}-\d{2}-\d{2})\b/)
      const eventDate = dateMatch ? dateMatch[1] : defaultDate
      const symMatch = line.match(/\b(\d{6}|[A-Z]{1,5}(?:\.[A-Z])?)\b/)
      const symbol =
        symMatch && !['USD', 'CNY', 'HKD', 'EUR', 'JPY', 'GBP', 'BUY', 'SELL'].includes(symMatch[1])
          ? symMatch[1]
          : null

      const qtyMatch = line.match(/(\d+(?:\.\d+)?)\s*(?:股|份|shares?|units?)/i)
      const priceMatch = line.match(/(?:@|单价|均价|价格|at)\s*[$¥]?\s*(\d+(?:\.\d+)?)/i)
      const amtMatch = line.match(/(?:金额|共|花费|合计|¥|\$|amount)\s*(\d+(?:,\d{3})*(?:\.\d+)?)/i)

      const quantity = qtyMatch ? Number.parseFloat(qtyMatch[1]) : null
      const unitPrice = priceMatch ? Number.parseFloat(priceMatch[1]) : null
      const amount = amtMatch
        ? Number.parseFloat(amtMatch[1].replace(/,/g, ''))
        : quantity !== null && unitPrice !== null
          ? Math.round(quantity * unitPrice * 100) / 100
          : null

      drafts.push({
        eventType,
        symbol,
        quantity,
        unitPrice,
        amount,
        currency,
        eventDate,
        note: line.slice(0, 120),
        confidence: symbol && (amount !== null || quantity !== null) ? 'medium' : 'low'
      })
    }

    return {
      requiresConfirmation: true,
      autoCommitted: false,
      drafts,
      warnings: [
        '所有自然语言记账结果仅作为待确认草稿，绝不会自动写入账本。',
        'All parsed rows are unconfirmed drafts only and are never auto-committed to the ledger.'
      ],
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 5. Rebalance & X-Ray Coach (`rebalanceAndXrayCoach`).
   * Strictly enforces `privacy_ratio_only`: strips ALL absolute monetary amounts & sensitive numbers!
   */
  public async coachRebalancePlan(
    input: AgentCoachRebalancePlanInput,
    signal?: AbortSignal
  ): Promise<AgentCoachRebalancePlanResult> {
    this.assertFeatureEnabled('rebalanceAndXrayCoach')
    const generatedAt = this.nowProvider().toISOString()
    const thresholdBps = Math.max(50, Math.min(5000, Math.trunc(input.driftThresholdBps ?? 300)))

    // Strictly retain ratio/bps weights ONLY — sanitize labels against accidental balance strings!
    const sanitizedAllocations = (input.allocations ?? []).slice(0, 30).map((a) => ({
      bucketKey: stripSensitiveNumbersForRatioMode(a.bucketKey).slice(0, 48),
      label: stripSensitiveNumbersForRatioMode(a.label).slice(0, 64),
      currentWeightBps: Math.round(a.currentWeightBps),
      targetWeightBps: Math.round(a.targetWeightBps),
      driftBps: Math.round(a.driftBps)
    }))
    const sanitizedRisks = (input.riskHighlights ?? [])
      .map((r) => stripSensitiveNumbersForRatioMode(r).slice(0, 140))
      .filter(Boolean)
      .slice(0, 8)

    const suggestedSteps = sanitizedAllocations.map((a) => {
      if (a.driftBps >= thresholdBps) {
        return {
          bucketKey: a.bucketKey,
          action: 'overweight_trim' as const,
          driftBps: a.driftBps,
          rationale: `${a.label} 超配 +${(a.driftBps / 100).toFixed(2)}%（超过阈值 ${(thresholdBps / 100).toFixed(2)}%），建议分批止盈再平衡或将新增定投分流至低配桶。`
        }
      }
      if (a.driftBps <= -thresholdBps) {
        return {
          bucketKey: a.bucketKey,
          action: 'underweight_add' as const,
          driftBps: a.driftBps,
          rationale: `${a.label} 低配 ${(a.driftBps / 100).toFixed(2)}%（超过阈值 ${(thresholdBps / 100).toFixed(2)}%），优先通过新增现金流分批补仓以降低交易摩擦。`
        }
      }
      return {
        bucketKey: a.bucketKey,
        action: 'hold_within_band' as const,
        driftBps: a.driftBps,
        rationale: `${a.label} 偏离 ${(a.driftBps / 100).toFixed(2)}% 位于容忍区间内，无需频繁调仓。`
      }
    })

    const llm = await this.tryLocalOllama(
      'You are a ratio-only portfolio rebalance coach. You receive ONLY basis-point weights and drift (zero monetary amounts). Output JSON: {"summaryZh":"...","summaryEn":"..."}. Never output currency amounts.',
      JSON.stringify({
        privacyMode: 'privacy_ratio_only',
        driftThresholdBps: thresholdBps,
        allocations: sanitizedAllocations,
        riskHighlights: sanitizedRisks
      }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as { summaryZh?: string; summaryEn?: string }
        if (parsed.summaryZh || parsed.summaryEn) {
          return {
            privacyModeApplied: 'privacy_ratio_only',
            summaryZh: stripSensitiveNumbersForRatioMode(String(parsed.summaryZh ?? parsed.summaryEn ?? '')),
            summaryEn: stripSensitiveNumbersForRatioMode(String(parsed.summaryEn ?? parsed.summaryZh ?? '')),
            suggestedSteps,
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fallback below
      }
    }

    const trimCount = suggestedSteps.filter((s) => s.action === 'overweight_trim').length
    const addCount = suggestedSteps.filter((s) => s.action === 'underweight_add').length

    return {
      privacyModeApplied: 'privacy_ratio_only',
      summaryZh: `已按纯比例隐私模式评估 ${sanitizedAllocations.length} 个配置桶（阈值 ±${(thresholdBps / 100).toFixed(2)}%）：${trimCount} 项超配需分批减仓/分流，${addCount} 项低配建议优先用新增资金补齐。`,
      summaryEn: `Evaluated ${sanitizedAllocations.length} allocation buckets under strict ratio-only privacy (±${(thresholdBps / 100).toFixed(2)}% band): ${trimCount} overweight to trim/redirect, ${addCount} underweight to replenish via new inflows.`,
      suggestedSteps,
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 6. Generate Custom Declarative Strategy DSL (`customStrategyDslGenerator`).
   * Strictly receives ZERO portfolio data; validates output through `customStrategyDefinitionSchema.parse(...)`!
   */
  public async generateCustomStrategyDsl(
    input: AgentGenerateCustomStrategyDslInput,
    signal?: AbortSignal
  ): Promise<AgentGenerateCustomStrategyDslResult> {
    this.assertFeatureEnabled('customStrategyDslGenerator')
    const { customStrategyDefinitionSchema } = await import(
      '../../../shared/engine/strategyRegistryCustom'
    )
    const generatedAt = this.nowProvider().toISOString()
    const prompt = input.prompt.trim().slice(0, 1200)

    const llm = await this.tryLocalOllama(
      'Convert the user strategy idea into a strict declarative JSON object matching CustomStrategyDefinition (strategyId lowercase a-z0-9_-, nameEn, nameZh, category in [trend,mean_reversion,breakout,fundamental,portfolio], minBars, requiresFundamentals, enabled:true, descriptionEn, descriptionZh, invalidationEn, invalidationZh, ruleCombinator in [all,any], rules:[{metric,operator,value,compareMetric,weight}]). Valid metrics: close, ma5, ma10, ma20, ma60, bias_ma20_pct, rsi14, macd_hist, boll_position_pct, volume_ratio_20d, drawdown_60d_pct, pe_ttm, roe_pct, dividend_yield_pct. Valid operators: gt, gte, lt, lte, between, cross_above, cross_below. Zero executable code.',
      JSON.stringify({ prompt, preferredCategory: input.preferredCategory ?? null }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const rawObj = extractFirstJsonObject(llm.text)
        const validated = customStrategyDefinitionSchema.parse(rawObj)
        return {
          strategy: validated,
          explanationZh: `已根据你的策略想法生成并通过严格 DSL Schema 校验的自定义策略「${validated.nameZh}」。`,
          explanationEn: `Generated and strictly schema-validated declarative strategy "${validated.nameEn}".`,
          usedLocalLlm: true,
          providerUsed: `ollama:${llm.model}`,
          generatedAt
        }
      } catch {
        // Fall through to deterministic validated DSL builder
      }
    }

    const lower = prompt.toLowerCase()
    let strategy: CustomStrategyDefinition
    if (/rsi|超卖|oversold|均值回归|mean.?reversion|回撤|drawdown/.test(lower)) {
      strategy = customStrategyDefinitionSchema.parse({
        strategyId: 'custom_rsi_dip_reversion',
        nameEn: 'RSI Oversold Pullback Reversion',
        nameZh: 'RSI 超卖回撤均值回归策略',
        category: input.preferredCategory ?? 'mean_reversion',
        minBars: 60,
        requiresFundamentals: false,
        enabled: true,
        descriptionEn: 'Identifies liquid pullbacks where RSI14 is oversold while price remains near or above long-term support.',
        descriptionZh: '筛选 RSI14 处于超卖区间且仍具中期支撑的回撤买点。',
        invalidationEn: 'Invalidated when 60-day drawdown exceeds 25% with persistent negative momentum.',
        invalidationZh: '若 60 日回撤超过 25% 且动能持续走弱则策略失效。',
        ruleCombinator: 'all',
        rules: [
          { metric: 'rsi14', operator: 'lte', value: 35, weight: 50 },
          { metric: 'boll_position_pct', operator: 'lte', value: 25, weight: 50 }
        ],
        exitRuleCombinator: 'any',
        exitRules: [{ metric: 'rsi14', operator: 'gte', value: 68, weight: 100 }],
        tags: ['mean-reversion', 'rsi']
      })
    } else if (/突破|breakout|新高|放量|volume/.test(lower)) {
      strategy = customStrategyDefinitionSchema.parse({
        strategyId: 'custom_volume_breakout_20d',
        nameEn: '20D High Volume Breakout',
        nameZh: '20日放量趋势突破策略',
        category: input.preferredCategory ?? 'breakout',
        minBars: 60,
        requiresFundamentals: false,
        enabled: true,
        descriptionEn: 'Captures 20-day price breakouts confirmed by expanding 20-day relative volume and positive MACD histogram.',
        descriptionZh: '捕捉放量突破 20 日高点且 MACD 柱体翻红的动量趋势标的。',
        invalidationEn: 'Invalidated if close drops back below MA20 within 5 trading sessions.',
        invalidationZh: '若收盘价回落跌破 20 日均线则突破失效。',
        ruleCombinator: 'all',
        rules: [
          { metric: 'breakout_20d_pct', operator: 'gte', value: 0, weight: 40 },
          { metric: 'volume_ratio_20d', operator: 'gte', value: 1.3, weight: 30 },
          { metric: 'macd_hist', operator: 'gt', value: 0, weight: 30 }
        ],
        exitRuleCombinator: 'any',
        exitRules: [{ metric: 'close', operator: 'lt', compareMetric: 'ma20', weight: 100 }],
        tags: ['breakout', 'momentum']
      })
    } else if (/分红|股息|dividend|价值|roe|pe|基本面|fundamental/.test(lower)) {
      strategy = customStrategyDefinitionSchema.parse({
        strategyId: 'custom_quality_dividend_value',
        nameEn: 'Quality Cashflow & Dividend Value',
        nameZh: '高质量红利价值策略',
        category: input.preferredCategory ?? 'fundamental',
        minBars: 20,
        requiresFundamentals: true,
        enabled: true,
        descriptionEn: 'Selects profitable companies with high ROE, reasonable PE valuation, and attractive dividend yield.',
        descriptionZh: '筛选高 ROE、合理市盈率且具备稳定股息率的优质价值标的。',
        invalidationEn: 'Invalidated when ROE drops below 10% or dividend policy is suspended.',
        invalidationZh: '若 ROE 跌破 10% 或分红政策中止则逻辑失效。',
        ruleCombinator: 'all',
        rules: [
          { metric: 'roe_pct', operator: 'gte', value: 15, weight: 40 },
          { metric: 'pe_ttm', operator: 'between', valueMin: 5, valueMax: 25, weight: 30 },
          { metric: 'dividend_yield_pct', operator: 'gte', value: 2.5, weight: 30 }
        ],
        tags: ['value', 'dividend']
      })
    } else {
      strategy = customStrategyDefinitionSchema.parse({
        strategyId: 'custom_ma20_ma60_trend',
        nameEn: 'MA20 / MA60 Trend Following',
        nameZh: 'MA20 / MA60 均线趋势跟随策略',
        category: input.preferredCategory ?? 'trend',
        minBars: 60,
        requiresFundamentals: false,
        enabled: true,
        descriptionEn: 'Follows medium-term uptrends where price holds above MA20 and MA20 trades above MA60 with healthy RSI.',
        descriptionZh: '顺应中期多头趋势，要求收盘价位于 20 日均线上方且 MA20 高于 MA60，同时避免极端超买。',
        invalidationEn: 'Invalidated when MA20 crosses below MA60 or close breaks below MA60.',
        invalidationZh: '若 MA20 下穿 MA60 或收盘跌破 60 日均线则趋势失效。',
        ruleCombinator: 'all',
        rules: [
          { metric: 'close', operator: 'gt', compareMetric: 'ma20', weight: 35 },
          { metric: 'ma20', operator: 'gt', compareMetric: 'ma60', weight: 35 },
          { metric: 'rsi14', operator: 'between', valueMin: 45, valueMax: 72, weight: 30 }
        ],
        exitRuleCombinator: 'any',
        exitRules: [{ metric: 'close', operator: 'lt', compareMetric: 'ma60', weight: 100 }],
        tags: ['trend', 'moving-average']
      })
    }

    return {
      strategy,
      explanationZh: `已将自然语言描述转换为通过 Zod 严格校验的声明式策略「${strategy.nameZh}」（零可执行代码）。`,
      explanationEn: `Converted prompt into strictly Zod-validated declarative strategy "${strategy.nameEn}" (zero executable code).`,
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }

  /**
   * 7. Diagnose Data Health Root Causes (`dataHealthRootCauseDiagnosis`).
   * Accepts ONLY anonymized error codes & ticker symbols (ZERO balances/amounts/accounts!).
   */
  public async diagnoseDataHealth(
    input: AgentDiagnoseDataHealthInput,
    signal?: AbortSignal
  ): Promise<AgentDiagnoseDataHealthResult> {
    this.assertFeatureEnabled('dataHealthRootCauseDiagnosis')
    const generatedAt = this.nowProvider().toISOString()

    // Strictly sanitize inputs to error code + ticker symbol + market + severity ONLY
    const cleanIssues = (input.issues ?? []).slice(0, 40).map((it) => ({
      code: it.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_').slice(0, 48),
      symbol: it.symbol ? sanitizePublicTickerList([it.symbol])[0] ?? null : null,
      market: it.market ? it.market.trim().toUpperCase().slice(0, 20) : null,
      severity: it.severity
    }))

    const byCode = new Map<string, Set<string>>()
    for (const iss of cleanIssues) {
      if (!byCode.has(iss.code)) byCode.set(iss.code, new Set<string>())
      if (iss.symbol) byCode.get(iss.code)!.add(iss.symbol)
    }

    const describeCode = (code: string): { zh: string; en: string; fix: string } => {
      if (code.includes('PRICE') || code.includes('QUOTE')) {
        return {
          zh: '行情源暂未返回有效最新报价或代码格式未命中上游，可切换数据源或在数据健康中心手动录入校准价格。',
          en: 'Upstream quote source returned no valid price or symbol mismatch; switch data source or enter a manual price override in Data Health Center.',
          fix: 'Switch Market Data Source (Tencent/Yahoo/EastMoney) or apply Manual Quote Override.'
        }
      }
      if (code.includes('FX')) {
        return {
          zh: '跨币种交易或持仓缺少当日/最新汇率观测值，请刷新汇率或录入手动汇率覆盖。',
          en: 'Cross-currency position or trade is missing an FX rate observation; refresh FX rates or enter a manual FX rate.',
          fix: 'Refresh public FX feed or configure manual FX override.'
        }
      }
      if (code.includes('STALE')) {
        return {
          zh: '缓存行情已超过新鲜度阈值，建议运行网络连通性检测并触发全量行情刷新。',
          en: 'Cached quote exceeded staleness threshold; run connectivity probe and trigger full quote refresh.',
          fix: 'Run Market Source Probe and trigger Refresh Quotes.'
        }
      }
      return {
        zh: `检测到数据健康异常代码 ${code}，建议核对标的代码归属市场并重新同步公开行情。`,
        en: `Detected data health issue code ${code}; verify symbol market mapping and re-run public sync.`,
        fix: `Verify ticker/market metadata for ${code} and re-run diagnostics.`
      }
    }

    const rootCauses = Array.from(byCode.entries()).map(([code, syms]) => {
      const desc = describeCode(code)
      return {
        code,
        affectedSymbols: Array.from(syms).sort(),
        causeZh: desc.zh,
        causeEn: desc.en
      }
    })
    const remediationSteps = Array.from(
      new Set(Array.from(byCode.keys()).map((code) => describeCode(code).fix))
    )

    const llm = await this.tryLocalOllama(
      'You diagnose anonymized portfolio data-health error codes and ticker symbols ONLY. Output JSON: {"summaryZh":"...","summaryEn":"..."}. Never ask for or output monetary balances.',
      JSON.stringify({ issues: cleanIssues }),
      { jsonFormat: true, signal }
    )

    if (llm) {
      try {
        const parsed = extractFirstJsonObject(llm.text) as { summaryZh?: string; summaryEn?: string }
        if (parsed.summaryZh || parsed.summaryEn) {
          return {
            summaryZh: stripSensitiveNumbersForRatioMode(String(parsed.summaryZh ?? parsed.summaryEn ?? '')),
            summaryEn: stripSensitiveNumbersForRatioMode(String(parsed.summaryEn ?? parsed.summaryZh ?? '')),
            rootCauses,
            remediationSteps,
            usedLocalLlm: true,
            providerUsed: `ollama:${llm.model}`,
            generatedAt
          }
        }
      } catch {
        // Fallback below
      }
    }

    return {
      summaryZh:
        cleanIssues.length === 0
          ? '当前未发现待排查的数据健康告警。'
          : `已完成 ${cleanIssues.length} 条匿名数据健康告警的根因归类（共 ${rootCauses.length} 类原因），请按建议步骤修复。`,
      summaryEn:
        cleanIssues.length === 0
          ? 'No data-health anomalies detected.'
          : `Classified ${cleanIssues.length} anonymized data-health alerts across ${rootCauses.length} root-cause categories.`,
      rootCauses,
      remediationSteps,
      usedLocalLlm: false,
      providerUsed: 'deterministic_local_fallback',
      generatedAt
    }
  }
}
