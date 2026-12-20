// Modular IPC registration for v1.9.0 Local AI Agent Evolution:
// - Natural Language Bookkeeping Parser & Atomic Pre-Write-Backed Draft Executor
// - Local 127.0.0.1 Ollama Model Discovery
// - Chronological Symbol Thesis Drift Analytics
// - Zero-Amount Redacted Webhook Push & Post-Market Auto-Review Config

import type {
  AccountRecord,
  AgentAnalyzeDisclosureResult,
  AgentCoachRebalancePlanResult,
  AgentDiagnoseDataHealthResult,
  AgentFeatureEnhancementConfig,
  AgentGenerateCustomStrategyDslResult,
  AgentGenerateTop50EarningsBriefResult,
  AgentParseBookkeepingFallbackResult,
  AgentSummarizeFlashNews48hResult,
  AssetClass,
  AssetRecord,
  CurrencyCode,
  ExecuteNlDraftActionsResult,
  ExecutedNlDraftActionItem,
  Market,
  OllamaModelsListResult,
  ParseNlActionsResult,
  ParsedNlActionDraft,
  PriceUnit,
  ProfileId,
  RedactedWebhookConfigRecord,
  RedactedWebhookSendResult,
  SymbolThesisDriftResult
} from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import {
  agentAnalyzeDisclosureSchema,
  agentCoachRebalancePlanSchema,
  agentDiagnoseDataHealthSchema,
  agentGenerateCustomStrategyDslSchema,
  agentGenerateTop50EarningsBriefSchema,
  agentParseComplexBookkeepingSchema,
  agentSummarizeFlashNews48hSchema,
  executeNlDraftActionsSchema,
  getSymbolThesisDriftSchema,
  listLocalOllamaModelsSchema,
  parseNlActionsSchema,
  sendRedactedBriefWebhookSchema,
  setAgentFeatureConfigSchema,
  updateRedactedWebhookConfigSchema
} from '../../shared/schemas/ipc'
import { parseNaturalLanguageActions } from '../../shared/engine/nlActionParser'
import { toMinorUnits, toScaledPrice, toScaledQty } from '../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../shared/engine/obligations'
import { getAppLocale } from '../../shared/i18n/core'
import { createVerifiedBackup } from '../db/backup'
import { getProfileAutoBackupDir, type FolioStoragePaths, type SqliteEngine } from '../db/engine'
import type { DomainRepositories } from '../db/repositories'
import { GuardIpcError, type GuardedIpcContext } from '../security/guard'
import type { AgentFeatureEnhancementService } from '../services/agent/agentFeatureEnhancementService'
import type { LocalAgentService } from '../services/agent/localAgentService'
import type { RedactedWebhookService } from '../services/agent/redactedWebhookService'
import type { RealtimeTranslationService } from '../services/intel/realtimeTranslationService'

export interface AgentEvolutionIpcRegisterFn {
  <T>(
    channel: string,
    opts: {
      allowWhileLocked?: boolean
      mutatesDb?: boolean
      allowWhenDbUnhealthy?: boolean
      sensitive?: boolean
      allowLedgerGenerationChange?: boolean
      isLifecycleOp?: boolean
      allowStaleContext?: boolean
    },
    handler: (payload: unknown, ctx: GuardedIpcContext) => Promise<T> | T
  ): void
}

export interface RegisterAgentAndMcpIpcDeps {
  register: AgentEvolutionIpcRegisterFn
  storagePaths: FolioStoragePaths
  getRepositories: () => DomainRepositories | null
  requireRepos: () => DomainRepositories
  requireHealthyEngine: () => SqliteEngine
  getProfile: () => ProfileId
  markLedgerMutated: () => void
  assertNotFutureActualDate: (isoDate: string, label: string) => void
  localAgentService: LocalAgentService
  redactedWebhookService?: RedactedWebhookService
  getRedactedWebhookService?: () => Promise<RedactedWebhookService>
  realtimeTranslationService?: RealtimeTranslationService | null
  nowProvider?: () => Date
  onSafeLog?: (event: string, code?: string) => void
}

function inferMarketDefaults(market: Market): {
  currency: CurrencyCode
  assetClass: AssetClass
  priceUnit: PriceUnit
} {
  switch (market) {
    case 'CN_A':
      return { currency: 'CNY', assetClass: 'equity_cn', priceUnit: 'share' }
    case 'CN_ETF':
      return { currency: 'CNY', assetClass: 'etf', priceUnit: 'share' }
    case 'CN_OTC_FUND':
      return { currency: 'CNY', assetClass: 'mutual_fund', priceUnit: 'unit_nav' }
    case 'HK':
      return { currency: 'HKD', assetClass: 'equity_hk', priceUnit: 'share' }
    case 'US':
      return { currency: 'USD', assetClass: 'equity_us', priceUnit: 'share' }
    case 'JP':
      return { currency: 'JPY', assetClass: 'equity_global', priceUnit: 'share' }
    case 'KR':
      return { currency: 'KRW', assetClass: 'equity_global', priceUnit: 'share' }
    case 'GOLD_CN':
      return { currency: 'CNY', assetClass: 'gold', priceUnit: 'gram' }
    case 'GOLD_INTL':
      return { currency: 'USD', assetClass: 'gold', priceUnit: 'oz' }
    case 'CRYPTO':
      return { currency: 'USD', assetClass: 'crypto', priceUnit: 'coin' }
    case 'CASH_FI':
      return { currency: 'CNY', assetClass: 'cash', priceUnit: 'fiat' }
    case 'NON_STANDARD':
    default:
      return { currency: 'CNY', assetClass: 'other', priceUnit: 'share' }
  }
}

function formatNumberForMoney(val: number): string {
  // Avoid scientific notation (e.g. 1e-7) when converting into BigInt decimal parsers
  return Number.isFinite(val) ? val.toFixed(8).replace(/\.?0+$/, '') || '0' : '0'
}

export function registerAgentAndMcpIpcHandlers(deps: RegisterAgentAndMcpIpcDeps): void {
  const {
    register,
    storagePaths,
    getRepositories,
    requireRepos,
    requireHealthyEngine,
    getProfile,
    markLedgerMutated,
    assertNotFutureActualDate,
    localAgentService,
    onSafeLog
  } = deps
  const nowProvider = deps.nowProvider ?? (() => new Date())

  // -------------------------------------------------------------------------
  // 1. Natural Language Bookkeeping Parser & Atomic Pre-Write-Backed Executor
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.AGENT_PARSE_NL_ACTIONS,
    {},
    (payload): ParseNlActionsResult => {
      const parsed = parseNlActionsSchema.parse(payload)
      const repos = requireRepos()
      const settings = repos.portfolio.getSettings()
      const accounts = repos.portfolio.listAccounts({ includeArchived: false })
      const assets = repos.portfolio.listAssets({ includeArchived: false })
      const referenceDate =
        parsed.referenceDate ?? getTodayIsoInTimezone(nowProvider())
      return parseNaturalLanguageActions(parsed.rawText, {
        referenceDate,
        defaultCurrency: settings.baseCurrency,
        accounts,
        assets
      })
    }
  )

  register(
    IPC_CHANNELS.AGENT_EXECUTE_NL_DRAFTS,
    { mutatesDb: true },
    async (payload, ctx): Promise<ExecuteNlDraftActionsResult> => {
      const parsed = executeNlDraftActionsSchema.parse(payload)
      if (parsed.drafts.length === 0) {
        throw new GuardIpcError('VALIDATION_ERROR', 'At least one approved draft action is required')
      }

      // Validate dates BEFORE backup or mutation
      for (const draft of parsed.drafts) {
        if (
          draft.kind === 'record_trade' ||
          draft.kind === 'cash_deposit' ||
          draft.kind === 'cash_withdrawal' ||
          draft.kind === 'holding_opening'
        ) {
          assertNotFutureActualDate(draft.eventDate, 'NL draft eventDate')
        }
      }

      const engine = requireHealthyEngine()
      const repos = requireRepos()
      const profile = getProfile()

      // Take a verified pre-write SQLite safety backup BEFORE committing any NL draft mutations!
      const backupDir = getProfileAutoBackupDir(storagePaths, profile)
      const backupEntry = await createVerifiedBackup(engine, backupDir, 'auto', {
        now: nowProvider()
      })
      ctx.assertStillAuthorized()

      const createdAccounts: Array<{ id: string; name: string }> = []
      const createdAssets: Array<{ id: string; symbol: string; name: string; market: Market }> = []
      const results: ExecutedNlDraftActionItem[] = []

      // Execute all drafts inside one atomic SQLite transaction (all-or-nothing with SAVEPOINT support)
      engine.transaction(() => {
        const existingAccounts = repos.portfolio.listAccounts({ includeArchived: false })
        const existingAssets = repos.portfolio.listAssets({ includeArchived: false })
        const groups = repos.portfolio.listGroups()
        const defaultGroupId =
          groups.find((g) => g.scope === 'investment')?.id ?? groups[0]?.id ?? null

        const accountById = new Map<string, AccountRecord>(existingAccounts.map((a) => [a.id, a]))
        const accountByLowerName = new Map<string, AccountRecord>(
          existingAccounts.map((a) => [a.name.trim().toLowerCase(), a])
        )
        const assetById = new Map<string, AssetRecord>(existingAssets.map((a) => [a.id, a]))
        const assetByAccMarketSym = new Map<string, AssetRecord>(
          existingAssets.map((a) => [`${a.accountId}:${a.market}:${a.symbol.toUpperCase()}`, a])
        )
        const assetByMarketSym = new Map<string, AssetRecord>(
          existingAssets.map((a) => [`${a.market}:${a.symbol.toUpperCase()}`, a])
        )

        const ensureAccountForDraft = (
          draft: ParsedNlActionDraft,
          fallbackType: AccountRecord['accountType']
        ): { account: AccountRecord; createdId?: string } => {
          if (draft.accountId && accountById.has(draft.accountId)) {
            return { account: accountById.get(draft.accountId)! }
          }
          const desiredName =
            (draft.accountName ?? '').trim() ||
            (getAppLocale() === 'en' ? 'Primary Account' : '默认综合账户')
          const cached = accountByLowerName.get(desiredName.toLowerCase())
          if (cached) {
            return { account: cached }
          }
          const created = repos.portfolio.upsertAccount({
            name: desiredName,
            institution: desiredName,
            accountType: fallbackType,
            defaultCurrency: draft.currency,
            isLiquidCash: fallbackType === 'bank' || fallbackType === 'cash_wallet',
            includeInInvestment: true,
            groupId: defaultGroupId,
            notes: 'Auto-created from NL Bookkeeping'
          })
          accountById.set(created.id, created)
          accountByLowerName.set(created.name.trim().toLowerCase(), created)
          createdAccounts.push({ id: created.id, name: created.name })
          return { account: created, createdId: created.id }
        }

        const ensureAssetForDraft = (
          draft: ParsedNlActionDraft,
          account: AccountRecord
        ): { asset: AssetRecord; createdId?: string } => {
          if (draft.assetId && assetById.has(draft.assetId)) {
            return { asset: assetById.get(draft.assetId)! }
          }
          const symbol = (draft.symbol ?? '').trim().toUpperCase()
          if (!symbol) {
            throw new GuardIpcError(
              'VALIDATION_ERROR',
              `Draft "${draft.id}" is missing a valid security symbol`
            )
          }
          const market: Market = draft.market ?? (draft.currency === 'HKD' ? 'HK' : draft.currency === 'USD' ? 'US' : 'CN_A')
          const exactKey = `${account.id}:${market}:${symbol}`
          const existingExact = assetByAccMarketSym.get(exactKey)
          if (existingExact) {
            return { asset: existingExact }
          }
          // For alerts, reuse any existing asset matching market+symbol across accounts
          if (draft.kind === 'create_alert') {
            const existingGlobal = assetByMarketSym.get(`${market}:${symbol}`)
            if (existingGlobal) {
              return { asset: existingGlobal }
            }
          }
          const defaults = inferMarketDefaults(market)
          const created = repos.portfolio.upsertAsset({
            accountId: account.id,
            symbol,
            name: (draft.assetName ?? '').trim() || symbol,
            market,
            assetClass: draft.assetClass ?? defaults.assetClass,
            currency: draft.currency ?? defaults.currency,
            priceUnit: draft.priceUnit ?? defaults.priceUnit,
            quoteMode: 'auto',
            trackingMode: 'ledger',
            includeInInvestment: account.includeInInvestment,
            groupId: account.groupId
          })
          assetById.set(created.id, created)
          assetByAccMarketSym.set(exactKey, created)
          assetByMarketSym.set(`${market}:${symbol}`, created)
          createdAssets.push({
            id: created.id,
            symbol: created.symbol,
            name: created.name,
            market: created.market
          })
          return { asset: created, createdId: created.id }
        }

        for (const draft of parsed.drafts) {
          if (draft.kind === 'record_trade') {
            const side = draft.side === 'SELL' ? 'SELL' : 'BUY'
            if (!draft.quantity || draft.quantity <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Trade draft "${draft.id}" requires quantity > 0`)
            }
            const unitPrice =
              draft.unitPrice && draft.unitPrice > 0
                ? draft.unitPrice
                : draft.amount && draft.amount > 0
                  ? draft.amount / draft.quantity
                  : null
            if (!unitPrice || unitPrice <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Trade draft "${draft.id}" requires unitPrice > 0`)
            }
            const grossAmt =
              draft.amount && draft.amount > 0 ? draft.amount : draft.quantity * unitPrice
            const { account, createdId: createdAccountId } = ensureAccountForDraft(draft, 'broker')
            const { asset, createdId: createdAssetId } = ensureAssetForDraft(draft, account)

            const createdEvent = repos.portfolio.recordTrade({
              eventType: side,
              eventDate: draft.eventDate,
              accountId: account.id,
              assetId: asset.id,
              cashAccountId: account.id,
              linkCashAccount: true,
              quantityScaled: toScaledQty(formatNumberForMoney(draft.quantity)),
              unitPriceScaled: toScaledPrice(formatNumberForMoney(unitPrice)),
              grossAmountMinor: toMinorUnits(formatNumberForMoney(grossAmt), draft.currency),
              feeMinor:
                draft.fee && draft.fee > 0
                  ? toMinorUnits(formatNumberForMoney(draft.fee), draft.currency)
                  : 0,
              taxMinor: 0,
              currency: draft.currency,
              note: draft.note ?? draft.sourceText
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: createdEvent.event.id,
              ...(createdAccountId ? { createdAccountId } : {}),
              ...(createdAssetId ? { createdAssetId } : {}),
              summary: `Recorded ${side} ${draft.quantity} ${asset.symbol} (${draft.eventDate})`
            })
            continue
          }

          if (draft.kind === 'cash_deposit' || draft.kind === 'cash_withdrawal') {
            if (!draft.amount || draft.amount <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Cash draft "${draft.id}" requires amount > 0`)
            }
            const { account, createdId: createdAccountId } = ensureAccountForDraft(draft, 'bank')
            const eventType = draft.kind === 'cash_deposit' ? 'DEPOSIT' : 'WITHDRAW'
            const createdEvent = repos.portfolio.recordTrade({
              eventType,
              eventDate: draft.eventDate,
              accountId: account.id,
              assetId: null,
              cashAccountId: account.id,
              linkCashAccount: true,
              grossAmountMinor: toMinorUnits(formatNumberForMoney(draft.amount), draft.currency),
              feeMinor: 0,
              taxMinor: 0,
              currency: draft.currency,
              note: draft.note ?? draft.sourceText
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: createdEvent.event.id,
              ...(createdAccountId ? { createdAccountId } : {}),
              summary: `Recorded ${eventType} on ${account.name} (${draft.eventDate})`
            })
            continue
          }

          if (draft.kind === 'holding_opening') {
            if (!draft.quantity || draft.quantity <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Opening draft "${draft.id}" requires quantity > 0`)
            }
            const unitPrice =
              draft.unitPrice && draft.unitPrice > 0
                ? draft.unitPrice
                : draft.amount && draft.amount > 0
                  ? draft.amount / draft.quantity
                  : null
            if (!unitPrice || unitPrice <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Opening draft "${draft.id}" requires unit cost > 0`)
            }
            const grossAmt =
              draft.amount && draft.amount > 0 ? draft.amount : draft.quantity * unitPrice
            const { account, createdId: createdAccountId } = ensureAccountForDraft(draft, 'broker')
            const { asset, createdId: createdAssetId } = ensureAssetForDraft(draft, account)

            const createdEvent = repos.portfolio.recordTrade({
              eventType: 'OPENING_POSITION',
              eventDate: draft.eventDate,
              accountId: account.id,
              assetId: asset.id,
              linkCashAccount: false,
              quantityScaled: toScaledQty(formatNumberForMoney(draft.quantity)),
              unitPriceScaled: toScaledPrice(formatNumberForMoney(unitPrice)),
              grossAmountMinor: toMinorUnits(formatNumberForMoney(grossAmt), draft.currency),
              feeMinor: 0,
              taxMinor: 0,
              currency: draft.currency,
              note: draft.note ?? draft.sourceText
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: createdEvent.event.id,
              ...(createdAccountId ? { createdAccountId } : {}),
              ...(createdAssetId ? { createdAssetId } : {}),
              summary: `Recorded opening balance ${draft.quantity} ${asset.symbol}`
            })
            continue
          }

          if (draft.kind === 'create_alert') {
            if (!draft.alertThresholdPrice || draft.alertThresholdPrice <= 0) {
              throw new GuardIpcError(
                'VALIDATION_ERROR',
                `Alert draft "${draft.id}" requires alertThresholdPrice > 0`
              )
            }
            const { account, createdId: createdAccountId } = ensureAccountForDraft(draft, 'broker')
            const { asset, createdId: createdAssetId } = ensureAssetForDraft(draft, account)
            const direction = draft.alertDirection === 'above' ? 'price_above' : 'price_below'
            const rule = repos.settingsAlerts.upsertAlertRule({
              name: `${asset.symbol} ${direction === 'price_above' ? '>' : '<'} ${draft.alertThresholdPrice}`,
              kind: direction,
              assetId: asset.id,
              accountId: null,
              groupScopeKey: null,
              thresholdValue: toScaledPrice(formatNumberForMoney(draft.alertThresholdPrice)),
              thresholdCurrency: draft.currency,
              cooldownMinutes: 60,
              enabled: true
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: rule.id,
              ...(createdAccountId ? { createdAccountId } : {}),
              ...(createdAssetId ? { createdAssetId } : {}),
              summary: `Created ${direction} alert for ${asset.symbol}`
            })
            continue
          }

          if (draft.kind === 'create_goal') {
            if (!draft.amount || draft.amount <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `Goal draft "${draft.id}" requires target amount > 0`)
            }
            const defaultTargetYear = Number(draft.eventDate.slice(0, 4)) + 3
            const defaultTargetDate = `${defaultTargetYear}-${draft.eventDate.slice(5)}`
            const goal = repos.wealthPlanner.upsertGoal({
              name: (draft.goalName ?? '').trim() || 'Wealth Goal',
              category: draft.goalCategory ?? 'custom',
              targetAmountMinor: toMinorUnits(formatNumberForMoney(draft.amount), draft.currency),
              currency: draft.currency,
              targetDate: draft.goalTargetDate ?? defaultTargetDate,
              notes: draft.note ?? draft.sourceText
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: goal.id,
              summary: `Created wealth goal "${goal.name}"`
            })
            continue
          }

          if (draft.kind === 'create_sip') {
            if (!draft.amount || draft.amount <= 0) {
              throw new GuardIpcError('VALIDATION_ERROR', `SIP draft "${draft.id}" requires amount > 0`)
            }
            const { account, createdId: createdAccountId } = ensureAccountForDraft(draft, 'broker')
            const { asset, createdId: createdAssetId } = ensureAssetForDraft(draft, account)
            const sip = repos.wealthPlanner.upsertSipPlan({
              assetId: asset.id,
              accountId: account.id,
              amountMinor: toMinorUnits(formatNumberForMoney(draft.amount), draft.currency),
              currency: draft.currency,
              frequency: draft.sipFrequency ?? 'monthly',
              dayOfPeriod: Math.max(1, Math.min(28, Math.trunc(draft.sipDayOfPeriod ?? 1))),
              active: true,
              note: draft.note ?? draft.sourceText
            })
            results.push({
              draftId: draft.id,
              kind: draft.kind,
              status: 'committed',
              entityId: sip.id,
              ...(createdAccountId ? { createdAccountId } : {}),
              ...(createdAssetId ? { createdAssetId } : {}),
              summary: `Created ${sip.frequency} SIP plan for ${asset.symbol}`
            })
          }
        }
      })

      markLedgerMutated()
      onSafeLog?.('nl_actions_committed', `${results.length}`)

      return {
        committedCount: results.filter((r) => r.status === 'committed').length,
        failedCount: results.filter((r) => r.status === 'failed').length,
        backupPath: backupEntry.fullPath,
        createdAccounts,
        createdAssets,
        results
      }
    }
  )

  // -------------------------------------------------------------------------
  // 2. Local 127.0.0.1 Ollama Model Discovery
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.AGENT_LIST_OLLAMA_MODELS,
    { sensitive: false },
    async (payload): Promise<OllamaModelsListResult> => {
      const parsed = listLocalOllamaModelsSchema.parse(payload)
      return localAgentService.listLocalOllamaModels(parsed?.baseUrl)
    }
  )

  // -------------------------------------------------------------------------
  // 3. Symbol Thesis Drift (Chronological Stance & 3d/7d/30d Accuracy)
  // -------------------------------------------------------------------------

  register(
    IPC_CHANNELS.AGENT_GET_SYMBOL_THESIS_DRIFT,
    {},
    (payload): SymbolThesisDriftResult => {
      const parsed = getSymbolThesisDriftSchema.parse(payload)
      return requireRepos().portfolio.agentResearch.getSymbolThesisDrift(parsed.symbol, {
        market: parsed.market ?? null,
        limit: parsed.limit
      })
    }
  )

  // -------------------------------------------------------------------------
  // 4. Zero-Amount Redacted Webhook Push & Post-Market Auto-Review Config
  // -------------------------------------------------------------------------

  const getRedactedWebhookService = async (): Promise<RedactedWebhookService> => {
    if (deps.redactedWebhookService) return deps.redactedWebhookService
    if (deps.getRedactedWebhookService) return deps.getRedactedWebhookService()
    throw new GuardIpcError('INTERNAL_ERROR', 'Redacted webhook service is not configured')
  }

  register(
    IPC_CHANNELS.WEBHOOK_GET_CONFIG,
    {},
    async (): Promise<RedactedWebhookConfigRecord> => (await getRedactedWebhookService()).getConfig()
  )

  register(
    IPC_CHANNELS.WEBHOOK_UPDATE_CONFIG,
    {},
    async (payload): Promise<RedactedWebhookConfigRecord> => {
      const parsed = updateRedactedWebhookConfigSchema.parse(payload)
      const updated = (await getRedactedWebhookService()).updateConfig(parsed)
      if (parsed.autoPostMarketReview !== undefined) {
        try {
          localAgentService.updateConfig({ autoPostMarketReview: parsed.autoPostMarketReview })
        } catch {
          // Keep webhook config authoritative even if agent config sync is skipped
        }
      }
      onSafeLog?.('redacted_webhook_config_updated', updated.enabled ? updated.provider : 'disabled')
      return updated
    }
  )

  register(
    IPC_CHANNELS.WEBHOOK_TEST,
    {},
    async (): Promise<RedactedWebhookSendResult> => {
      const res = await (await getRedactedWebhookService()).testRedactedWebhook()
      onSafeLog?.('redacted_webhook_test', res.sent ? 'ok' : (res.errorCode ?? 'failed'))
      return res
    }
  )

  register(
    IPC_CHANNELS.WEBHOOK_SEND_BRIEF,
    {},
    async (payload): Promise<RedactedWebhookSendResult> => {
      const parsed = sendRedactedBriefWebhookSchema.parse(payload)
      const repos = getRepositories()
      const forbiddenAccountNames = repos
        ? repos.portfolio
            .listAccounts({ includeArchived: true })
            .flatMap((a) => [a.name, a.institution].filter((s): s is string => Boolean(s && s.trim())))
        : []
      const res = await (await getRedactedWebhookService()).sendRedactedBriefWebhook(
        parsed as typeof parsed & Record<string, unknown>,
        forbiddenAccountNames
      )
      onSafeLog?.('redacted_webhook_sent', res.sent ? 'ok' : (res.errorCode ?? 'failed'))
      return res
    }
  )

  // -------------------------------------------------------------------------
  // 5. Round 7: EXE Agent 1-Time Onboarding + 9 Granular Per-Feature Toggles
  //    + Opt-In Agent Handlers + RealtimeTranslation `setAiTranslate` Wiring
  // -------------------------------------------------------------------------

  const getFeatureService = async (): Promise<AgentFeatureEnhancementService> => {
    const engine = requireHealthyEngine()
    const { AgentFeatureEnhancementService } = await import(
      '../services/agent/agentFeatureEnhancementService'
    )
    return new AgentFeatureEnhancementService({
      engine,
      translationService: deps.realtimeTranslationService ?? null,
      nowProvider,
      ollamaConfigProvider: {
        getOllamaSettings: () => {
          const cfg = localAgentService.getConfig()
          return {
            baseUrl: cfg.ollamaBaseUrl,
            model: cfg.ollamaModel ?? cfg.defaultModelOverride ?? null,
            timeoutSeconds: cfg.timeoutSeconds
          }
        }
      }
    })
  }

  const runGatedFeature = async <T>(fn: (svc: AgentFeatureEnhancementService) => Promise<T>): Promise<T> => {
    try {
      return await fn(await getFeatureService())
    } catch (err) {
      if (err instanceof Error && err.name === 'AgentFeatureDisabledError') {
        const key = (err as Error & { featureKey?: string }).featureKey ?? 'unknown'
        throw new GuardIpcError('VALIDATION_ERROR', `AGENT_FEATURE_DISABLED:${key}`)
      }
      throw err
    }
  }

  register(
    IPC_CHANNELS.AGENT_GET_FEATURE_CONFIG,
    {},
    async (): Promise<AgentFeatureEnhancementConfig> => (await getFeatureService()).getFeatureConfig()
  )

  register(
    IPC_CHANNELS.AGENT_SET_FEATURE_CONFIG,
    { mutatesDb: true },
    async (payload): Promise<AgentFeatureEnhancementConfig> => {
      const parsed = setAgentFeatureConfigSchema.parse(payload)
      const updated = (await getFeatureService()).setFeatureConfig(parsed)
      onSafeLog?.('agent_feature_config_updated', updated.enhancementsEnabled ? 'enabled' : 'disabled')
      return updated
    }
  )

  register(
    IPC_CHANNELS.AGENT_MARK_ONBOARDING_PROMPTED,
    { mutatesDb: true },
    async (): Promise<AgentFeatureEnhancementConfig> =>
      (await getFeatureService()).markOnboardingPrompted()
  )

  register(
    IPC_CHANNELS.AGENT_SUMMARIZE_FLASH_NEWS_48H,
    {},
    async (payload): Promise<AgentSummarizeFlashNews48hResult> => {
      const parsed = agentSummarizeFlashNews48hSchema.parse(payload)
      return runGatedFeature((svc) => svc.summarizeFlashNews48h(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_ANALYZE_DISCLOSURE,
    {},
    async (payload): Promise<AgentAnalyzeDisclosureResult> => {
      const parsed = agentAnalyzeDisclosureSchema.parse(payload)
      return runGatedFeature((svc) => svc.analyzeDisclosureWithAgent(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_GENERATE_TOP50_EARNINGS_BRIEF,
    {},
    async (payload): Promise<AgentGenerateTop50EarningsBriefResult> => {
      const parsed = agentGenerateTop50EarningsBriefSchema.parse(payload)
      return runGatedFeature((svc) => svc.generateTop50EarningsBrief(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_PARSE_COMPLEX_BOOKKEEPING,
    {},
    async (payload): Promise<AgentParseBookkeepingFallbackResult> => {
      const parsed = agentParseComplexBookkeepingSchema.parse(payload)
      return runGatedFeature((svc) => svc.parseComplexBookkeepingFallback(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_COACH_REBALANCE_PLAN,
    {},
    async (payload): Promise<AgentCoachRebalancePlanResult> => {
      const parsed = agentCoachRebalancePlanSchema.parse(payload)
      return runGatedFeature((svc) => svc.coachRebalancePlan(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_GENERATE_CUSTOM_STRATEGY_DSL,
    {},
    async (payload): Promise<AgentGenerateCustomStrategyDslResult> => {
      const parsed = agentGenerateCustomStrategyDslSchema.parse(payload)
      return runGatedFeature((svc) => svc.generateCustomStrategyDsl(parsed))
    }
  )

  register(
    IPC_CHANNELS.AGENT_DIAGNOSE_DATA_HEALTH,
    {},
    async (payload): Promise<AgentDiagnoseDataHealthResult> => {
      const parsed = agentDiagnoseDataHealthSchema.parse(payload)
      return runGatedFeature((svc) => svc.diagnoseDataHealth(parsed))
    }
  )
}
