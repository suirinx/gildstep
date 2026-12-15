import crypto from 'node:crypto'
import type { AppLocale } from '../../../shared/i18n/types'
import {
  DEFAULT_PAPER_INITIAL_CASH_MINOR,
  LIVE_BROKER_DISPATCH_DISABLED_REASON,
  LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH,
  calcAvgCostScaledFromBasis,
  calcSharesGrossMinor,
  checkExecutionRiskGuardrailsPure,
  checkQuoteFreshnessPure,
  computeEffectiveSellableShares,
  evaluateRuleTriggerPure,
  getLiveBrokerDispatchDisabledReason,
  inferPaperCurrencyForMarket,
  resolveRuleOrderLimitPriceScaled,
  simulatePaperFillPure,
  stripUrlQueryForAudit,
  validateLoopbackBridgeUrl,
  type AutoOrderRuleWithStopLoss,
  type RuleQuoteInput,
  type SimulatePaperFillResult
} from '../../../shared/engine/autoExecution'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from '../../../shared/engine/money'
import type {
  AutoExecutionStateSnapshot,
  CurrencyCode,
  EvaluateAutoRulesInput,
  EvaluateAutoRulesResult,
  ExecutionBridgeConfig,
  ExecutionOrderRecord,
  ExecutionRiskStatus,
  PaperAccountRecord,
  PaperPositionRecord,
  PlaceExecutionOrderInput,
  ProfileId,
  UpdateExecutionConfigInput,
  UpsertAutoOrderRuleInput
} from '../../../shared/types/domain'
import {
  PaperTradingDb,
  formatTradeDateShanghai,
  type PaperAccountInternalRecord,
  type PaperPositionInternalRecord
} from '../../db/paperTradingDb'
import { GuardIpcError } from '../../security/guard'

export {
  LIVE_BROKER_DISPATCH_DISABLED_REASON,
  LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH,
  getLiveBrokerDispatchDisabledReason
}

const MIN_PAPER_RESET_CASH_MINOR = 1_000_000 // 10,000.00 CNY
const MAX_PAPER_RESET_CASH_MINOR = 100_000_000_000 // 1,000,000,000.00 CNY
const CROSS_DAY_EXPIRED_REASON = 'Expired across trading days — re-submit order' as const
const SCHEME_A_PREVIEW_PENDING_SUMMARY =
  'Read-only preview (v1.0.1 Scheme A): live broker dispatch disabled' as const
const SCHEME_A_PREVIEW_BLOCKED_SUMMARY =
  'Scheme A read-only preview — live broker dispatch disabled' as const

export type UpsertAutoOrderRuleWithStopLossInput = UpsertAutoOrderRuleInput & {
  stopLossPriceScaled?: number | null
}

export type ExecutionRiskStatusWithPreview = ExecutionRiskStatus & {
  liveDispatchDisabledReason?: string | null
}

export type AutoExecutionStateSnapshotWithV101 = Omit<
  AutoExecutionStateSnapshot,
  'riskStatus' | 'rules'
> & {
  riskStatus: ExecutionRiskStatusWithPreview
  rules: AutoOrderRuleWithStopLoss[]
  pendingConfirmOrders: ExecutionOrderRecord[]
}

export type EvaluateAutoRulesInputWithFreshness = Omit<
  EvaluateAutoRulesInput,
  'quotesBySymbol'
> & {
  quotesBySymbol?: Record<string, RuleQuoteInput>
}

export type EvaluateAutoRulesResultWithV101 = Omit<EvaluateAutoRulesResult, 'state'> & {
  state: AutoExecutionStateSnapshotWithV101
}

export interface AutoExecutionServiceOptions {
  db: PaperTradingDb
  profile?: ProfileId
  nowProvider?: () => Date
  /** Retained for constructor API compatibility; Scheme A never dispatches live HTTP POSTs. */
  loopbackFetcher?: typeof fetch
  loopbackTimeoutMs?: number
}

interface InternalPlaceOrderOptions {
  ruleMaxAmountMinor?: number | null
  forceConfirmIfRuleRequires?: boolean
  marketPriceScaled?: number
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase()
}

function stripInternalAccountFields(account: PaperAccountInternalRecord): PaperAccountRecord {
  const { dailyStartDate: _dailyStartDate, ...pub } = account
  return pub
}

function stripInternalPositionFields(
  pos: PaperPositionInternalRecord,
  sellableSharesOverride?: number
): PaperPositionRecord {
  const {
    lockedT0Shares: _locked,
    costBasisMinor: _basis,
    ...pub
  } = pos
  return sellableSharesOverride === undefined
    ? pub
    : { ...pub, sellableShares: sellableSharesOverride }
}

function sanitizeSummary(raw: string, maxLen = 240): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 3))}...`
}

function getIsolationNotice(locale?: AppLocale, profile: ProfileId = 'real'): string {
  const dbName = profile === 'demo' ? 'trading/paper-execution-demo.db' : 'trading/paper-execution.db'
  if (locale === 'en') {
    if (profile === 'demo') {
      return `Strictly isolated in ${dbName} — zero writes to your personal ledger (data/gildstep.db), demo.db, or .gsbackup archives. Demo profile enforces paper-only mode; live broker bridge is permanently blocked.`
    }
    return `Strictly isolated in ${dbName} — zero writes to your personal ledger (data/gildstep.db) or .gsbackup archives. Paper trading is enabled by default; live broker real-order dispatch is gated to Scheme A read-only preview in v1.0.1.`
  }
  if (profile === 'demo') {
    return `数据独立存放于 ${dbName}，绝不混入个人真实账本（data/gildstep.db）、demo.db 与 .gsbackup 备份。演示账本强制纯模拟盘模式，永久禁用实盘桥接。`
  }
  return `数据独立存放于 ${dbName}，绝不混入个人真实账本（data/gildstep.db）与 .gsbackup 备份。默认仅开启模拟盘；v1.0.1 实盘券商派单已门控为 Scheme A 只读预览模式并受硬风控熔断保护。`
}

/**
 * Orchestrates Gildstep v1.0.1 Isolated Paper Auto-Trading, Conditional Auto-Order Rules,
 * Hard Risk Circuit-Breakers, Append-Only Audit Logging, Profile Isolation (`real` vs `demo`),
 * and Scheme A Read-Only Preview Gated Loopback Live Bridge.
 *
 * Security & Isolation Invariants:
 * - Persists exclusively to profile-scoped `PaperTradingDb` (`<userData>/trading/paper-execution*.db`).
 * - Stores ZERO broker passwords, cookies, or login secrets.
 * - NEVER sends real HTTP POST orders to live broker endpoints in v1.0.1 (Scheme A read-only preview).
 * - Hard-blocks all `live_bridge` config, rules, orders, and confirmations in `demo` profile.
 * - Uses authoritative Asia/Shanghai `currentTradeDate()` and rejects stale/offline quotes.
 */
export class AutoExecutionService {
  private readonly db: PaperTradingDb
  private readonly profile: ProfileId
  private readonly nowProvider: () => Date

  constructor(options: AutoExecutionServiceOptions) {
    this.db = options.db
    this.profile = options.profile ?? options.db.getProfile()
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public getProfile(): ProfileId {
    return this.profile
  }

  private nowIso(): string {
    return this.nowProvider().toISOString()
  }

  private currentTradeDate(): string {
    return formatTradeDateShanghai(this.nowProvider())
  }

  private assertNotDemoLiveAction(
    actionLabel: string,
    context?: { symbol?: string | null; orderId?: string | null; ruleId?: string | null }
  ): void {
    if (this.profile !== 'demo') return
    const nowIso = this.nowIso()
    const message = `Live broker bridge ${actionLabel} is strictly disabled in demo profile (paper-only mode enforced).`
    this.db.appendAuditLog({
      eventType: 'risk_blocked',
      severity: 'danger',
      symbol: context?.symbol ?? null,
      orderId: context?.orderId ?? null,
      ruleId: context?.ruleId ?? null,
      summary: `[DEMO_PROFILE_LIVE_BLOCKED] ${message}`,
      createdAt: nowIso
    })
    throw new GuardIpcError('VALIDATION_ERROR', message)
  }

  private reconcileDailyRolloverTx(
    tradeDate: string,
    nowIso: string
  ): {
    config: ExecutionBridgeConfig
    account: PaperAccountInternalRecord
    positions: PaperPositionInternalRecord[]
  } {
    const config = this.db.getConfig()
    let account = this.db.getPaperAccount()
    const positions = this.db.listPaperPositions()

    const refreshedPositions: PaperPositionInternalRecord[] = []
    for (const pos of positions) {
      const rolledLocked =
        pos.lastBuyDate && pos.lastBuyDate < tradeDate ? 0 : pos.lockedT0Shares
      const effectiveSellable = computeEffectiveSellableShares({
        quantityShares: pos.quantityShares,
        lastBuyDate: pos.lastBuyDate,
        lockedSharesOnLastBuyDate: rolledLocked,
        currentTradeDate: tradeDate,
        market: pos.market,
        enforceCnTPlus1: config.enforceCnTPlus1
      })
      if (effectiveSellable !== pos.sellableShares || rolledLocked !== pos.lockedT0Shares) {
        const updated = this.db.upsertPaperPosition({
          ...pos,
          lockedT0Shares: rolledLocked,
          sellableShares: effectiveSellable,
          updatedAt: nowIso
        })
        refreshedPositions.push(updated)
      } else {
        refreshedPositions.push(pos)
      }
    }

    if (tradeDate > account.dailyStartDate) {
      const nextStartEquity =
        account.totalEquityMinor > 0 ? account.totalEquityMinor : account.initialCashMinor
      account = this.db.savePaperAccount({
        ...account,
        dailyStartDate: tradeDate,
        dailyStartEquityMinor: nextStartEquity,
        dailyPnlBps: 0,
        updatedAt: nowIso
      })
    }

    return { config, account, positions: refreshedPositions }
  }

  private recomputeAndSaveAccountTotalsTx(
    account: PaperAccountInternalRecord,
    cashMinor: number,
    realizedPnlMinor: number,
    nowIso: string
  ): PaperAccountInternalRecord {
    const positions = this.db.listPaperPositions()
    let holdingsMarketValueMinor = 0
    let unrealizedPnlMinor = 0
    for (const pos of positions) {
      holdingsMarketValueMinor += pos.marketValueMinor
      unrealizedPnlMinor += pos.unrealizedPnlMinor
    }

    const totalEquityMinor = cashMinor + holdingsMarketValueMinor
    const totalReturnBps =
      account.initialCashMinor > 0
        ? toSafeNumber(
            mulDivHalfEven(
              BigInt(totalEquityMinor - account.initialCashMinor),
              BPS_SCALE_BIGINT,
              BigInt(account.initialCashMinor)
            ),
            'totalReturnBps'
          )
        : 0

    const dailyPnlBps =
      account.dailyStartEquityMinor > 0
        ? toSafeNumber(
            mulDivHalfEven(
              BigInt(totalEquityMinor - account.dailyStartEquityMinor),
              BPS_SCALE_BIGINT,
              BigInt(account.dailyStartEquityMinor)
            ),
            'dailyPnlBps'
          )
        : 0

    return this.db.savePaperAccount({
      ...account,
      cashMinor,
      holdingsMarketValueMinor,
      totalEquityMinor,
      realizedPnlMinor,
      unrealizedPnlMinor,
      totalReturnBps,
      dailyPnlBps,
      updatedAt: nowIso
    })
  }

  private markPositionsToMarketTx(
    quotesMap: Map<string, RuleQuoteInput>,
    tradeDate: string,
    nowIso: string
  ): void {
    if (quotesMap.size === 0) return
    const { config, account, positions } = this.reconcileDailyRolloverTx(tradeDate, nowIso)
    let touched = false

    for (const pos of positions) {
      const quote = quotesMap.get(pos.symbol)
      if (!quote || !Number.isSafeInteger(quote.priceScaled) || quote.priceScaled <= 0) {
        continue
      }
      const marketValueMinor = calcSharesGrossMinor(
        pos.quantityShares,
        quote.priceScaled,
        pos.currency
      )
      const unrealizedPnlMinor = marketValueMinor - pos.costBasisMinor
      const unrealizedPnlBps =
        pos.costBasisMinor > 0
          ? toSafeNumber(
              mulDivHalfEven(
                BigInt(unrealizedPnlMinor),
                BPS_SCALE_BIGINT,
                BigInt(pos.costBasisMinor)
              ),
              'unrealizedPnlBps'
            )
          : 0
      const sellableShares = computeEffectiveSellableShares({
        quantityShares: pos.quantityShares,
        lastBuyDate: pos.lastBuyDate,
        lockedSharesOnLastBuyDate: pos.lockedT0Shares,
        currentTradeDate: tradeDate,
        market: pos.market,
        enforceCnTPlus1: config.enforceCnTPlus1
      })

      this.db.upsertPaperPosition({
        ...pos,
        lastPriceScaled: quote.priceScaled,
        marketValueMinor,
        unrealizedPnlMinor,
        unrealizedPnlBps,
        sellableShares,
        updatedAt: nowIso
      })
      touched = true
    }

    if (touched) {
      this.recomputeAndSaveAccountTotalsTx(
        account,
        account.cashMinor,
        account.realizedPnlMinor,
        nowIso
      )
    }
  }

  public getState(locale?: AppLocale): AutoExecutionStateSnapshotWithV101 {
    const tradeDate = this.currentTradeDate()
    const nowIso = this.nowIso()

    const { config: rawConfig, account, positions } = this.db.withTransaction(() =>
      this.reconcileDailyRolloverTx(tradeDate, nowIso)
    )

    const config: ExecutionBridgeConfig =
      this.profile === 'demo' ? { ...rawConfig, liveBridgeEnabled: false } : rawConfig

    // Separate paper daily order count cleanly from live preview rows (P0-02)
    const dailyOrderCount = this.db.getDailyOrderCount(tradeDate, 'paper')
    // Unlimited pending_confirm query independent of the 200-row listOrders cap (P1-06)
    const pendingConfirmOrders = this.db.listPendingConfirmOrders()
    const pendingConfirmCount = pendingConfirmOrders.length

    const liveDispatchDisabledReason =
      this.profile === 'demo'
        ? locale === 'zh-CN'
          ? '演示账本严禁实盘券商派单（仅允许隔离模拟盘）。'
          : 'Live broker dispatch is strictly disabled in demo profile (paper-only mode enforced).'
        : getLiveBrokerDispatchDisabledReason(locale)

    const riskStatus: ExecutionRiskStatusWithPreview = {
      killSwitchActive: config.emergencyKillSwitch,
      liveBridgeEnabled: config.liveBridgeEnabled,
      dailyOrderCount,
      maxDailyOrderCount: config.maxDailyOrderCount,
      dailyLossBps: account.dailyPnlBps,
      dailyLossBreakerTripped: account.dailyPnlBps <= config.maxDailyLossBps,
      pendingConfirmCount,
      liveDispatchDisabledReason
    }

    return {
      config,
      riskStatus,
      paperAccount: stripInternalAccountFields(account),
      paperPositions: positions.map((p) => stripInternalPositionFields(p)),
      rules: this.db.listRules(),
      orders: this.db.listOrders(),
      pendingConfirmOrders,
      auditLogs: this.db.listAuditLogs(),
      isolationNotice: getIsolationNotice(locale, this.profile)
    }
  }

  public updateConfig(
    input: UpdateExecutionConfigInput,
    locale?: AppLocale
  ): AutoExecutionStateSnapshotWithV101 {
    if (this.profile === 'demo' && input.liveBridgeEnabled === true) {
      this.assertNotDemoLiveAction('configuration (liveBridgeEnabled=true)')
    }

    const prev = this.db.getConfig()
    const nowIso = this.nowIso()

    const candidateUrl = input.loopbackEndpointUrl ?? prev.loopbackEndpointUrl
    const urlCheck = validateLoopbackBridgeUrl(candidateUrl)
    if (!urlCheck.ok) {
      throw new GuardIpcError('VALIDATION_ERROR', urlCheck.reason)
    }

    const maxSingleOrderMinor = input.maxSingleOrderMinor ?? prev.maxSingleOrderMinor
    const maxDailyOrderCount = input.maxDailyOrderCount ?? prev.maxDailyOrderCount
    const maxDailyLossBps = input.maxDailyLossBps ?? prev.maxDailyLossBps
    const paperCommissionBps = input.paperCommissionBps ?? prev.paperCommissionBps
    const paperStampDutySellBps = input.paperStampDutySellBps ?? prev.paperStampDutySellBps
    const paperSlippageBps = input.paperSlippageBps ?? prev.paperSlippageBps

    if (
      !Number.isSafeInteger(maxSingleOrderMinor) ||
      maxSingleOrderMinor < 10_000 ||
      maxSingleOrderMinor > 10_000_000_000
    ) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        'maxSingleOrderMinor must be between 10,000 and 10,000,000,000 minor units'
      )
    }
    if (
      !Number.isSafeInteger(maxDailyOrderCount) ||
      maxDailyOrderCount < 1 ||
      maxDailyOrderCount > 200
    ) {
      throw new GuardIpcError('VALIDATION_ERROR', 'maxDailyOrderCount must be between 1 and 200')
    }
    if (!Number.isSafeInteger(maxDailyLossBps) || maxDailyLossBps < -5000 || maxDailyLossBps > -10) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        'maxDailyLossBps must be an integer between -5000 and -10'
      )
    }
    if (
      !Number.isSafeInteger(paperCommissionBps) ||
      paperCommissionBps < 0 ||
      paperCommissionBps > 100
    ) {
      throw new GuardIpcError('VALIDATION_ERROR', 'paperCommissionBps must be between 0 and 100')
    }
    if (
      !Number.isSafeInteger(paperStampDutySellBps) ||
      paperStampDutySellBps < 0 ||
      paperStampDutySellBps > 100
    ) {
      throw new GuardIpcError('VALIDATION_ERROR', 'paperStampDutySellBps must be between 0 and 100')
    }
    if (!Number.isSafeInteger(paperSlippageBps) || paperSlippageBps < 0 || paperSlippageBps > 200) {
      throw new GuardIpcError('VALIDATION_ERROR', 'paperSlippageBps must be between 0 and 200')
    }

    const next: ExecutionBridgeConfig = {
      liveBridgeEnabled:
        this.profile === 'demo' ? false : (input.liveBridgeEnabled ?? prev.liveBridgeEnabled),
      adapter: input.adapter ?? prev.adapter,
      loopbackEndpointUrl: urlCheck.normalizedUrl,
      requireHumanConfirmForLive:
        input.requireHumanConfirmForLive ?? prev.requireHumanConfirmForLive,
      emergencyKillSwitch: input.emergencyKillSwitch ?? prev.emergencyKillSwitch,
      maxSingleOrderMinor,
      maxDailyOrderCount,
      maxDailyLossBps,
      enforceCnTPlus1: input.enforceCnTPlus1 ?? prev.enforceCnTPlus1,
      paperCommissionBps,
      paperStampDutySellBps,
      paperSlippageBps,
      updatedAt: nowIso
    }

    const safeAuditUrl = stripUrlQueryForAudit(next.loopbackEndpointUrl)

    this.db.withTransaction(() => {
      this.db.saveConfig(next)

      if (next.emergencyKillSwitch && !prev.emergencyKillSwitch) {
        const cancelled = this.db.cancelOpenOrders(
          'Emergency kill-switch activated via config update',
          nowIso
        )
        for (const order of cancelled) {
          this.db.appendAuditLog({
            eventType: 'order_cancelled',
            severity: 'warn',
            symbol: order.symbol,
            orderId: order.id,
            ruleId: order.ruleId,
            summary: `Cancelled open order ${order.id} due to emergency kill-switch`,
            createdAt: nowIso
          })
        }
      }

      const severity: 'info' | 'warn' =
        next.liveBridgeEnabled && !prev.liveBridgeEnabled ? 'warn' : 'info'
      this.db.appendAuditLog({
        eventType: 'config_updated',
        severity,
        symbol: null,
        orderId: null,
        ruleId: null,
        summary: `Updated execution config (profile=${this.profile}, liveBridge=${next.liveBridgeEnabled}, adapter=${next.adapter}, endpoint=${safeAuditUrl}, confirmLive=${next.requireHumanConfirmForLive}, maxSingle=${next.maxSingleOrderMinor}, maxDaily=${next.maxDailyOrderCount}, lossBreaker=${next.maxDailyLossBps}bps, T+1=${next.enforceCnTPlus1})`,
        createdAt: nowIso
      })
    })

    return this.getState(locale)
  }

  public toggleKillSwitch(
    input: { active: boolean; reason?: string },
    locale?: AppLocale
  ): AutoExecutionStateSnapshotWithV101 {
    const nowIso = this.nowIso()
    const active = Boolean(input.active)
    const reason = input.reason?.trim()
      ? sanitizeSummary(input.reason, 200)
      : active
        ? 'Manual emergency kill-switch activation'
        : 'Manual emergency kill-switch release'

    this.db.withTransaction(() => {
      const prev = this.db.getConfig()
      this.db.saveConfig({
        ...prev,
        emergencyKillSwitch: active,
        updatedAt: nowIso
      })

      let cancelledCount = 0
      if (active) {
        const cancelled = this.db.cancelOpenOrders(`Kill-switch active: ${reason}`, nowIso)
        cancelledCount = cancelled.length
        for (const order of cancelled) {
          this.db.appendAuditLog({
            eventType: 'order_cancelled',
            severity: 'warn',
            symbol: order.symbol,
            orderId: order.id,
            ruleId: order.ruleId,
            summary: `Cancelled order ${order.id} (${order.symbol}) immediately on emergency kill-switch`,
            createdAt: nowIso
          })
        }
      }

      this.db.appendAuditLog({
        eventType: 'kill_switch_toggled',
        severity: active ? 'danger' : 'warn',
        symbol: null,
        orderId: null,
        ruleId: null,
        summary: active
          ? `Emergency kill-switch ACTIVATED (${reason}); cancelled ${cancelledCount} open order(s)`
          : `Emergency kill-switch RELEASED (${reason})`,
        createdAt: nowIso
      })
    })

    return this.getState(locale)
  }

  public upsertRule(input: UpsertAutoOrderRuleWithStopLossInput): AutoOrderRuleWithStopLoss {
    const symbol = normalizeSymbol(input.symbol)
    const name = input.name.trim()
    if (symbol.length === 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Rule symbol cannot be empty')
    }
    if (name.length === 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Rule name cannot be empty')
    }
    if (input.executionMode === 'live_bridge' && this.profile === 'demo') {
      this.assertNotDemoLiveAction('rule creation', { symbol, ruleId: input.id ?? null })
    }
    if (!Number.isSafeInteger(input.quantityShares) || input.quantityShares <= 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Rule quantityShares must be a positive integer')
    }
    if (!Number.isSafeInteger(input.maxAmountMinor) || input.maxAmountMinor <= 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Rule maxAmountMinor must be a positive integer')
    }
    if (
      input.stopLossPriceScaled != null &&
      (!Number.isSafeInteger(input.stopLossPriceScaled) || input.stopLossPriceScaled <= 0)
    ) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        'Rule stopLossPriceScaled must be a positive integer when provided'
      )
    }
    if (
      input.ruleKind === 'stop_profit_loss' &&
      input.side === 'sell' &&
      input.triggerPriceScaled != null &&
      input.stopLossPriceScaled != null &&
      input.stopLossPriceScaled >= input.triggerPriceScaled
    ) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        'stopLossPriceScaled must be strictly lower than take-profit triggerPriceScaled'
      )
    }

    const nowIso = this.nowIso()
    return this.db.withTransaction(() => {
      const existing = input.id ? this.db.getRuleById(input.id) : null
      const id = existing ? existing.id : input.id?.trim() || `rule-${crypto.randomUUID()}`

      const rule: AutoOrderRuleWithStopLoss = {
        id,
        symbol,
        market: input.market,
        name,
        side: input.side,
        ruleKind: input.ruleKind,
        triggerPriceScaled: input.triggerPriceScaled ?? null,
        triggerPctBps: input.triggerPctBps ?? null,
        stopLossPriceScaled:
          input.stopLossPriceScaled !== undefined
            ? input.stopLossPriceScaled
            : (existing?.stopLossPriceScaled ?? null),
        limitPriceScaled: input.limitPriceScaled ?? null,
        quantityShares: input.quantityShares,
        maxAmountMinor: input.maxAmountMinor,
        executionMode: input.executionMode,
        requireHumanConfirm:
          input.requireHumanConfirm !== undefined
            ? input.requireHumanConfirm
            : input.executionMode === 'live_bridge',
        status: input.status ?? existing?.status ?? 'active',
        note: input.note !== undefined ? input.note : (existing?.note ?? null),
        lastEvaluatedAt: existing?.lastEvaluatedAt ?? null,
        triggeredAt: existing?.triggeredAt ?? null,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso
      }

      const saved = this.db.upsertRule(rule)
      this.db.appendAuditLog({
        eventType: 'rule_created',
        severity: 'info',
        symbol: saved.symbol,
        orderId: null,
        ruleId: saved.id,
        summary: `${existing ? 'Updated' : 'Created'} ${saved.ruleKind} ${saved.side.toUpperCase()} rule for ${saved.symbol} (${saved.quantityShares} shares, mode=${saved.executionMode})`,
        createdAt: nowIso
      })
      return saved
    })
  }

  public deleteRule(id: string): { deleted: boolean } {
    const nowIso = this.nowIso()
    return this.db.withTransaction(() => {
      const existing = this.db.getRuleById(id)
      const deleted = this.db.deleteRule(id)
      if (deleted) {
        this.db.appendAuditLog({
          eventType: 'rule_deleted',
          severity: 'info',
          symbol: existing?.symbol ?? null,
          orderId: null,
          ruleId: id,
          summary: `Deleted auto-order rule ${id}${existing ? ` (${existing.symbol})` : ''}`,
          createdAt: nowIso
        })
      }
      return { deleted }
    })
  }

  public async evaluateRules(
    input?: EvaluateAutoRulesInputWithFreshness,
    locale?: AppLocale
  ): Promise<EvaluateAutoRulesResultWithV101> {
    // P1-01: ALWAYS use authoritative Asia/Shanghai tradeDate from nowProvider;
    // never trust a caller-supplied historical or forged tradeDate!
    const tradeDate = this.currentTradeDate()
    const nowIso = this.nowIso()

    const quotesMap = new Map<string, RuleQuoteInput>()
    const freshQuotesMap = new Map<string, RuleQuoteInput>()
    if (input?.quotesBySymbol) {
      for (const [rawSym, quote] of Object.entries(input.quotesBySymbol)) {
        const sym = normalizeSymbol(rawSym)
        if (sym.length > 0 && quote && Number.isSafeInteger(quote.priceScaled) && quote.priceScaled > 0) {
          quotesMap.set(sym, quote)
          if (checkQuoteFreshnessPure(quote, tradeDate).fresh) {
            freshQuotesMap.set(sym, quote)
          }
        }
      }
    }

    // Mark paper holdings to market using ONLY fresh/online quotes BEFORE evaluating rules
    this.db.withTransaction(() => {
      this.reconcileDailyRolloverTx(tradeDate, nowIso)
      this.markPositionsToMarketTx(freshQuotesMap, tradeDate, nowIso)
    })

    const config = this.db.getConfig()
    const activeRules = this.db.listRules().filter((r) => r.status === 'active')

    // Emergency Kill-Switch halts ALL rule evaluation & automated order placement immediately
    if (config.emergencyKillSwitch) {
      if (activeRules.length > 0) {
        this.db.appendAuditLog({
          eventType: 'risk_blocked',
          severity: 'danger',
          symbol: null,
          orderId: null,
          ruleId: null,
          summary: `Auto-rule evaluation halted for ${activeRules.length} active rule(s): emergency kill-switch is active`,
          createdAt: nowIso
        })
      }
      return {
        evaluatedCount: 0,
        triggeredCount: 0,
        blockedCount: activeRules.length,
        ordersCreated: [],
        state: this.getState(locale)
      }
    }

    let evaluatedCount = 0
    let triggeredCount = 0
    let blockedCount = 0
    const ordersCreated: ExecutionOrderRecord[] = []

    for (const rule of activeRules) {
      const quote = quotesMap.get(rule.symbol)
      if (!quote) {
        continue
      }

      evaluatedCount += 1
      this.db.upsertRule({
        ...rule,
        lastEvaluatedAt: nowIso,
        updatedAt: nowIso
      })

      // P0-03 defense-in-depth: demo profile never fires live_bridge rules
      if (this.profile === 'demo' && rule.executionMode === 'live_bridge') {
        blockedCount += 1
        this.db.appendAuditLog({
          eventType: 'risk_blocked',
          severity: 'danger',
          symbol: rule.symbol,
          orderId: null,
          ruleId: rule.id,
          summary: `[DEMO_PROFILE_LIVE_BLOCKED] Rule ${rule.id} (${rule.symbol}) skipped: live_bridge execution is forbidden in demo profile`,
          createdAt: nowIso
        })
        continue
      }

      // P1-01: Reject stale or offline quotes before triggering any conditional rule
      const freshness = checkQuoteFreshnessPure(quote, tradeDate)
      if (!freshness.fresh) {
        blockedCount += 1
        this.db.appendAuditLog({
          eventType: 'risk_blocked',
          severity: 'warn',
          symbol: rule.symbol,
          orderId: null,
          ruleId: rule.id,
          summary: `[STALE_OR_OFFLINE_QUOTE] Rule ${rule.id} (${rule.symbol}) skipped: ${freshness.reason}`,
          createdAt: nowIso
        })
        continue
      }

      const trigger = evaluateRuleTriggerPure(rule, quote, tradeDate)
      if (!trigger.triggered) {
        continue
      }

      // Deterministic daily idempotency key guarantees a rule NEVER double-fires on the same day
      const idempotencyKey = `rule:${rule.id}:${tradeDate}`
      const existingOrder = this.db.getOrderByIdempotencyKey(idempotencyKey)
      if (existingOrder) {
        continue
      }

      triggeredCount += 1
      this.db.appendAuditLog({
        eventType: 'rule_triggered',
        severity: 'info',
        symbol: rule.symbol,
        orderId: null,
        ruleId: rule.id,
        summary: `Rule ${rule.id} (${rule.ruleKind}) triggered for ${rule.symbol}: ${trigger.reason}`,
        createdAt: nowIso
      })

      // P1-04: Decouple stop-loss threshold vs take-profit threshold vs order limit price
      const effectiveLimitPriceScaled = resolveRuleOrderLimitPriceScaled(rule, quote, trigger)
      const order = await this.placeOrderInternal(
        {
          symbol: rule.symbol,
          market: rule.market,
          name: rule.name,
          side: rule.side,
          quantityShares: rule.quantityShares,
          limitPriceScaled: effectiveLimitPriceScaled,
          executionMode: rule.executionMode,
          idempotencyKey,
          ruleId: rule.id,
          bypassConfirmIfAllowed: !rule.requireHumanConfirm
        },
        {
          ruleMaxAmountMinor: rule.maxAmountMinor,
          forceConfirmIfRuleRequires: rule.requireHumanConfirm,
          marketPriceScaled: quote.priceScaled
        }
      )

      ordersCreated.push(order)

      if (order.status === 'rejected') {
        blockedCount += 1
      } else {
        const latestRule = this.db.getRuleById(rule.id)
        if (latestRule) {
          this.db.upsertRule({
            ...latestRule,
            status: 'triggered',
            triggeredAt: nowIso,
            lastEvaluatedAt: nowIso,
            updatedAt: nowIso
          })
        }
      }
    }

    return {
      evaluatedCount,
      triggeredCount,
      blockedCount,
      ordersCreated,
      state: this.getState(locale)
    }
  }

  public async placeOrder(input: PlaceExecutionOrderInput): Promise<ExecutionOrderRecord> {
    return this.placeOrderInternal(input)
  }

  private async placeOrderInternal(
    input: PlaceExecutionOrderInput,
    options?: InternalPlaceOrderOptions
  ): Promise<ExecutionOrderRecord> {
    const symbol = normalizeSymbol(input.symbol)
    if (symbol.length === 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Order symbol cannot be empty')
    }
    const name = input.name.trim() || symbol
    if (!Number.isSafeInteger(input.quantityShares) || input.quantityShares <= 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Order quantityShares must be a positive integer')
    }
    if (!Number.isSafeInteger(input.limitPriceScaled) || input.limitPriceScaled <= 0) {
      throw new GuardIpcError('VALIDATION_ERROR', 'Order limitPriceScaled must be a positive integer')
    }

    // P0-03: Demo profile hard-blocks live_bridge order placement
    if (input.executionMode === 'live_bridge' && this.profile === 'demo') {
      this.assertNotDemoLiveAction('order placement', { symbol, ruleId: input.ruleId ?? null })
    }

    const idempotencyKey = input.idempotencyKey?.trim() || `ord-${crypto.randomUUID()}`

    // Fast-path idempotency protection
    const existingPre = this.db.getOrderByIdempotencyKey(idempotencyKey)
    if (existingPre) {
      return existingPre
    }

    // P1-01: Authoritative Asia/Shanghai trade date
    const tradeDate = this.currentTradeDate()
    const nowIso = this.nowIso()
    const currency = inferPaperCurrencyForMarket(input.market)

    return this.db.withTransaction(() => {
      const existingTx = this.db.getOrderByIdempotencyKey(idempotencyKey)
      if (existingTx) {
        return existingTx
      }

      const { config, account } = this.reconcileDailyRolloverTx(tradeDate, nowIso)
      // P0-02: Separate paper vs live_bridge daily order counts & paper daily PnL
      const dailyOrderCount = this.db.getDailyOrderCount(tradeDate, input.executionMode)
      const effectiveDailyPnlBps = input.executionMode === 'paper' ? account.dailyPnlBps : 0
      const adapter = input.executionMode === 'paper' ? 'paper_sim' : config.adapter

      let sim: SimulatePaperFillResult | null = null
      const limitGrossMinor = calcSharesGrossMinor(
        input.quantityShares,
        input.limitPriceScaled,
        currency
      )

      if (input.executionMode === 'paper') {
        sim = simulatePaperFillPure({
          side: input.side,
          quantityShares: input.quantityShares,
          limitPriceScaled: input.limitPriceScaled,
          marketPriceScaled: options?.marketPriceScaled,
          commissionBps: config.paperCommissionBps,
          stampDutySellBps: config.paperStampDutySellBps,
          slippageBps: config.paperSlippageBps,
          market: input.market,
          currency
        })
      }

      const orderAmountMinor = sim ? sim.grossAmountMinor : limitGrossMinor
      const existingPos =
        input.executionMode === 'paper' ? this.db.getPaperPosition(input.market, symbol) : null
      const totalPositionShares = existingPos?.quantityShares ?? 0
      const sellableShares = existingPos
        ? computeEffectiveSellableShares({
            quantityShares: existingPos.quantityShares,
            lastBuyDate: existingPos.lastBuyDate,
            lockedSharesOnLastBuyDate: existingPos.lockedT0Shares,
            currentTradeDate: tradeDate,
            market: input.market,
            enforceCnTPlus1: config.enforceCnTPlus1
          })
        : 0

      const risk = checkExecutionRiskGuardrailsPure({
        config,
        executionMode: input.executionMode,
        side: input.side,
        market: input.market,
        requestedQtyShares: input.quantityShares,
        orderAmountMinor,
        orderAmountWithFeeMinor:
          sim && input.side === 'buy' ? sim.grossAmountMinor + sim.feeAndTaxMinor : undefined,
        dailyOrderCount,
        dailyPnlBps: effectiveDailyPnlBps,
        availableCashMinor: account.cashMinor,
        totalPositionShares,
        sellableShares,
        ruleMaxAmountMinor: options?.ruleMaxAmountMinor
      })

      const orderId = `ord-${crypto.randomUUID()}`

      if (!risk.allowed) {
        const rejectedOrder = this.db.insertOrder(
          {
            id: orderId,
            ruleId: input.ruleId ?? null,
            idempotencyKey,
            symbol,
            market: input.market,
            name,
            side: input.side,
            executionMode: input.executionMode,
            adapter,
            requestedQtyShares: input.quantityShares,
            filledQtyShares: 0,
            limitPriceScaled: input.limitPriceScaled,
            fillPriceScaled: null,
            grossAmountMinor: orderAmountMinor,
            feeAndTaxMinor: 0,
            status: 'rejected',
            riskDecisionReason: risk.reason,
            bridgeResponseSummary: null,
            createdAt: nowIso,
            updatedAt: nowIso
          },
          tradeDate
        )
        this.db.appendAuditLog({
          eventType: 'risk_blocked',
          severity:
            risk.code === 'KILL_SWITCH_ACTIVE' || risk.code === 'DAILY_LOSS_BREAKER_TRIPPED'
              ? 'danger'
              : 'warn',
          symbol,
          orderId: rejectedOrder.id,
          ruleId: rejectedOrder.ruleId,
          summary: `[${risk.code}] ${risk.reason}`,
          createdAt: nowIso
        })
        return rejectedOrder
      }

      // Live loopback URL firewall & Scheme A Read-Only Preview Gate (P0-01 / P0-02)
      if (input.executionMode === 'live_bridge') {
        const urlCheck = validateLoopbackBridgeUrl(config.loopbackEndpointUrl)
        if (!urlCheck.ok) {
          const rejectedOrder = this.db.insertOrder(
            {
              id: orderId,
              ruleId: input.ruleId ?? null,
              idempotencyKey,
              symbol,
              market: input.market,
              name,
              side: input.side,
              executionMode: 'live_bridge',
              adapter,
              requestedQtyShares: input.quantityShares,
              filledQtyShares: 0,
              limitPriceScaled: input.limitPriceScaled,
              fillPriceScaled: null,
              grossAmountMinor: limitGrossMinor,
              feeAndTaxMinor: 0,
              status: 'rejected',
              riskDecisionReason: urlCheck.reason,
              bridgeResponseSummary: null,
              createdAt: nowIso,
              updatedAt: nowIso
            },
            tradeDate
          )
          this.db.appendAuditLog({
            eventType: 'risk_blocked',
            severity: 'danger',
            symbol,
            orderId: rejectedOrder.id,
            ruleId: rejectedOrder.ruleId,
            summary: `[LOOPBACK_URL_BLOCKED] ${urlCheck.reason}`,
            createdAt: nowIso
          })
          return rejectedOrder
        }

        const needsConfirm =
          config.requireHumanConfirmForLive || options?.forceConfirmIfRuleRequires === true
        if (needsConfirm) {
          const pendingOrder = this.db.insertOrder(
            {
              id: orderId,
              ruleId: input.ruleId ?? null,
              idempotencyKey,
              symbol,
              market: input.market,
              name,
              side: input.side,
              executionMode: 'live_bridge',
              adapter,
              requestedQtyShares: input.quantityShares,
              filledQtyShares: 0,
              limitPriceScaled: input.limitPriceScaled,
              fillPriceScaled: null,
              grossAmountMinor: limitGrossMinor,
              feeAndTaxMinor: 0,
              status: 'pending_confirm',
              riskDecisionReason: null,
              bridgeResponseSummary: SCHEME_A_PREVIEW_PENDING_SUMMARY,
              createdAt: nowIso,
              updatedAt: nowIso
            },
            tradeDate
          )
          this.db.appendAuditLog({
            eventType: 'order_pending_confirm',
            severity: 'warn',
            symbol,
            orderId: pendingOrder.id,
            ruleId: pendingOrder.ruleId,
            summary: `Live loopback ${input.side.toUpperCase()} order for ${symbol} (${input.quantityShares} shares) queued in Scheme A read-only preview (real dispatch disabled)`,
            createdAt: nowIso
          })
          return pendingOrder
        }

        // Scheme A: NEVER transition to queued/filled and NEVER send real HTTP POST!
        const blockedPreviewOrder = this.db.insertOrder(
          {
            id: orderId,
            ruleId: input.ruleId ?? null,
            idempotencyKey,
            symbol,
            market: input.market,
            name,
            side: input.side,
            executionMode: 'live_bridge',
            adapter,
            requestedQtyShares: input.quantityShares,
            filledQtyShares: 0,
            limitPriceScaled: input.limitPriceScaled,
            fillPriceScaled: null,
            grossAmountMinor: limitGrossMinor,
            feeAndTaxMinor: 0,
            status: 'rejected',
            riskDecisionReason: LIVE_BROKER_DISPATCH_DISABLED_REASON,
            bridgeResponseSummary: SCHEME_A_PREVIEW_BLOCKED_SUMMARY,
            createdAt: nowIso,
            updatedAt: nowIso
          },
          tradeDate
        )
        this.db.appendAuditLog({
          eventType: 'live_preview_blocked',
          severity: 'warn',
          symbol,
          orderId: blockedPreviewOrder.id,
          ruleId: blockedPreviewOrder.ruleId,
          summary: `[live_preview_blocked] ${LIVE_BROKER_DISPATCH_DISABLED_REASON}`,
          createdAt: nowIso
        })
        return blockedPreviewOrder
      }

      // Paper mode
      if (options?.forceConfirmIfRuleRequires === true && input.bypassConfirmIfAllowed !== true) {
        const pendingPaper = this.db.insertOrder(
          {
            id: orderId,
            ruleId: input.ruleId ?? null,
            idempotencyKey,
            symbol,
            market: input.market,
            name,
            side: input.side,
            executionMode: 'paper',
            adapter: 'paper_sim',
            requestedQtyShares: input.quantityShares,
            filledQtyShares: 0,
            limitPriceScaled: input.limitPriceScaled,
            fillPriceScaled: null,
            grossAmountMinor: sim!.grossAmountMinor,
            feeAndTaxMinor: sim!.feeAndTaxMinor,
            status: 'pending_confirm',
            riskDecisionReason: null,
            bridgeResponseSummary: null,
            createdAt: nowIso,
            updatedAt: nowIso
          },
          tradeDate
        )
        this.db.appendAuditLog({
          eventType: 'order_pending_confirm',
          severity: 'info',
          symbol,
          orderId: pendingPaper.id,
          ruleId: pendingPaper.ruleId,
          summary: `Paper ${input.side.toUpperCase()} order for ${symbol} (${input.quantityShares} shares) waiting for manual confirmation`,
          createdAt: nowIso
        })
        return pendingPaper
      }

      const filledPaper = this.applyPaperFillTx({
        orderDraft: {
          id: orderId,
          ruleId: input.ruleId ?? null,
          idempotencyKey,
          symbol,
          market: input.market,
          name,
          side: input.side,
          executionMode: 'paper',
          adapter: 'paper_sim',
          requestedQtyShares: input.quantityShares,
          filledQtyShares: input.quantityShares,
          limitPriceScaled: input.limitPriceScaled,
          fillPriceScaled: sim!.fillPriceScaled,
          grossAmountMinor: sim!.grossAmountMinor,
          feeAndTaxMinor: sim!.feeAndTaxMinor,
          status: 'filled',
          riskDecisionReason: null,
          bridgeResponseSummary: null,
          createdAt: nowIso,
          updatedAt: nowIso
        },
        isUpdate: false,
        sim: sim!,
        account,
        existingPos,
        config,
        currency,
        tradeDate,
        nowIso
      })
      return filledPaper
    })
  }

  private applyPaperFillTx(params: {
    orderDraft: ExecutionOrderRecord
    isUpdate: boolean
    sim: SimulatePaperFillResult
    account: PaperAccountInternalRecord
    existingPos: PaperPositionInternalRecord | null
    config: ExecutionBridgeConfig
    currency: CurrencyCode
    tradeDate: string
    nowIso: string
  }): ExecutionOrderRecord {
    const { orderDraft, isUpdate, sim, account, existingPos, config, currency, tradeDate, nowIso } =
      params

    let nextCashMinor = account.cashMinor
    let nextRealizedPnlMinor = account.realizedPnlMinor

    if (orderDraft.side === 'buy') {
      const totalOutlayMinor = sim.grossAmountMinor + sim.feeAndTaxMinor
      nextCashMinor = account.cashMinor - totalOutlayMinor

      const prevQty = existingPos?.quantityShares ?? 0
      const prevCostBasis = existingPos?.costBasisMinor ?? 0
      const nextQty = prevQty + orderDraft.requestedQtyShares
      const nextCostBasis = prevCostBasis + totalOutlayMinor
      const nextAvgCostScaled = calcAvgCostScaledFromBasis(nextCostBasis, nextQty, currency)
      const nextLockedT0 =
        existingPos && existingPos.lastBuyDate === tradeDate
          ? existingPos.lockedT0Shares + orderDraft.requestedQtyShares
          : orderDraft.requestedQtyShares
      const nextSellable = computeEffectiveSellableShares({
        quantityShares: nextQty,
        lastBuyDate: tradeDate,
        lockedSharesOnLastBuyDate: nextLockedT0,
        currentTradeDate: tradeDate,
        market: orderDraft.market,
        enforceCnTPlus1: config.enforceCnTPlus1
      })
      const nextMarketValue = calcSharesGrossMinor(nextQty, sim.fillPriceScaled, currency)
      const nextUnrealized = nextMarketValue - nextCostBasis
      const nextUnrealizedBps =
        nextCostBasis > 0
          ? toSafeNumber(
              mulDivHalfEven(BigInt(nextUnrealized), BPS_SCALE_BIGINT, BigInt(nextCostBasis)),
              'unrealizedPnlBps'
            )
          : 0

      this.db.upsertPaperPosition({
        symbol: orderDraft.symbol,
        market: orderDraft.market,
        name: orderDraft.name,
        currency,
        quantityShares: nextQty,
        sellableShares: nextSellable,
        lockedT0Shares: nextLockedT0,
        costBasisMinor: nextCostBasis,
        avgCostScaled: nextAvgCostScaled,
        lastPriceScaled: sim.fillPriceScaled,
        marketValueMinor: nextMarketValue,
        unrealizedPnlMinor: nextUnrealized,
        unrealizedPnlBps: nextUnrealizedBps,
        lastBuyDate: tradeDate,
        updatedAt: nowIso
      })
    } else {
      if (!existingPos || existingPos.quantityShares < orderDraft.requestedQtyShares) {
        throw new GuardIpcError('OVERSELL_ERROR', 'Paper position shares insufficient for sell fill')
      }
      const netProceedsMinor = sim.grossAmountMinor - sim.feeAndTaxMinor
      nextCashMinor = account.cashMinor + netProceedsMinor

      const soldCostBasisMinor =
        orderDraft.requestedQtyShares === existingPos.quantityShares
          ? existingPos.costBasisMinor
          : toSafeNumber(
              mulDivHalfEven(
                BigInt(existingPos.costBasisMinor),
                BigInt(orderDraft.requestedQtyShares),
                BigInt(existingPos.quantityShares)
              ),
              'soldCostBasisMinor'
            )

      const realizedDeltaMinor = netProceedsMinor - soldCostBasisMinor
      nextRealizedPnlMinor = account.realizedPnlMinor + realizedDeltaMinor

      const nextQty = existingPos.quantityShares - orderDraft.requestedQtyShares
      if (nextQty === 0) {
        this.db.deletePaperPosition(orderDraft.market, orderDraft.symbol)
      } else {
        const nextCostBasis = existingPos.costBasisMinor - soldCostBasisMinor
        const nextAvgCostScaled = calcAvgCostScaledFromBasis(nextCostBasis, nextQty, currency)
        const nextLockedT0 =
          existingPos.lastBuyDate === tradeDate
            ? Math.min(nextQty, existingPos.lockedT0Shares)
            : 0
        const nextSellable = computeEffectiveSellableShares({
          quantityShares: nextQty,
          lastBuyDate: existingPos.lastBuyDate,
          lockedSharesOnLastBuyDate: nextLockedT0,
          currentTradeDate: tradeDate,
          market: orderDraft.market,
          enforceCnTPlus1: config.enforceCnTPlus1
        })
        const nextMarketValue = calcSharesGrossMinor(nextQty, sim.fillPriceScaled, currency)
        const nextUnrealized = nextMarketValue - nextCostBasis
        const nextUnrealizedBps =
          nextCostBasis > 0
            ? toSafeNumber(
                mulDivHalfEven(BigInt(nextUnrealized), BPS_SCALE_BIGINT, BigInt(nextCostBasis)),
                'unrealizedPnlBps'
              )
            : 0

        this.db.upsertPaperPosition({
          ...existingPos,
          quantityShares: nextQty,
          sellableShares: nextSellable,
          lockedT0Shares: nextLockedT0,
          costBasisMinor: nextCostBasis,
          avgCostScaled: nextAvgCostScaled,
          lastPriceScaled: sim.fillPriceScaled,
          marketValueMinor: nextMarketValue,
          unrealizedPnlMinor: nextUnrealized,
          unrealizedPnlBps: nextUnrealizedBps,
          updatedAt: nowIso
        })
      }
    }

    this.recomputeAndSaveAccountTotalsTx(account, nextCashMinor, nextRealizedPnlMinor, nowIso)

    const persisted = isUpdate
      ? this.db.updateOrder(orderDraft)
      : this.db.insertOrder(orderDraft, tradeDate)

    this.db.appendAuditLog({
      eventType: 'paper_filled',
      severity: 'info',
      symbol: persisted.symbol,
      orderId: persisted.id,
      ruleId: persisted.ruleId,
      summary: `Paper ${persisted.side.toUpperCase()} filled ${persisted.filledQtyShares} shares of ${persisted.symbol} @ fillPriceScaled=${sim.fillPriceScaled}, gross=${sim.grossAmountMinor}, feeAndTax=${sim.feeAndTaxMinor}`,
      createdAt: nowIso
    })

    return persisted
  }

  public async confirmOrder(input: {
    orderId: string
    approve: boolean
    note?: string
  }): Promise<ExecutionOrderRecord> {
    const tradeDate = this.currentTradeDate()
    const nowIso = this.nowIso()
    const cleanNote = input.note?.trim() ? sanitizeSummary(input.note, 200) : null

    const preCheckOrder = this.db.getOrderWithTradeDateById(input.orderId)
    if (!preCheckOrder) {
      throw new GuardIpcError('NOT_FOUND', `Execution order not found: ${input.orderId}`)
    }
    // P0-03: Demo profile hard-blocks live_bridge order confirmation
    if (this.profile === 'demo' && preCheckOrder.executionMode === 'live_bridge') {
      this.assertNotDemoLiveAction('order confirmation', {
        symbol: preCheckOrder.symbol,
        orderId: preCheckOrder.id,
        ruleId: preCheckOrder.ruleId
      })
    }

    return this.db.withTransaction(() => {
      const existing = this.db.getOrderWithTradeDateById(input.orderId)
      if (!existing) {
        throw new GuardIpcError('NOT_FOUND', `Execution order not found: ${input.orderId}`)
      }
      if (existing.status !== 'pending_confirm') {
        throw new GuardIpcError(
          'CONFLICT',
          `Order ${existing.id} cannot be confirmed in status "${existing.status}"`
        )
      }

      if (!input.approve) {
        const reason = cleanNote ?? 'Rejected by user during manual confirmation'
        const rejected = this.db.updateOrder({
          ...existing,
          status: 'rejected',
          riskDecisionReason: reason,
          updatedAt: nowIso
        })
        this.db.appendAuditLog({
          eventType: 'order_rejected',
          severity: 'warn',
          symbol: rejected.symbol,
          orderId: rejected.id,
          ruleId: rejected.ruleId,
          summary: `Order ${rejected.id} rejected manually: ${reason}`,
          createdAt: nowIso
        })
        return rejected
      }

      // P1-03: Expire cross-day pending_confirm orders instead of bypassing today's daily cap
      if (existing.tradeDate < tradeDate) {
        const expired = this.db.updateOrder({
          ...existing,
          status: 'cancelled',
          riskDecisionReason: CROSS_DAY_EXPIRED_REASON,
          updatedAt: nowIso
        })
        this.db.appendAuditLog({
          eventType: 'order_cancelled',
          severity: 'warn',
          symbol: expired.symbol,
          orderId: expired.id,
          ruleId: expired.ruleId,
          summary: `Expired cross-day pending order ${expired.id} (orderDate=${existing.tradeDate} < currentTradeDate=${tradeDate}): ${CROSS_DAY_EXPIRED_REASON}`,
          createdAt: nowIso
        })
        return expired
      }

      const { config, account } = this.reconcileDailyRolloverTx(tradeDate, nowIso)
      const currency = inferPaperCurrencyForMarket(existing.market)
      // P0-02 & P1-03: Separate mode count, and ONLY subtract 1 if this order belongs to
      // today's tradeDate AND was counted among today's pending_confirm rows
      const currentModeDailyCount = this.db.getDailyOrderCount(tradeDate, existing.executionMode)
      const wasCountedToday =
        existing.tradeDate === tradeDate && existing.status === 'pending_confirm'
      const effectiveDailyCount = wasCountedToday
        ? Math.max(0, currentModeDailyCount - 1)
        : currentModeDailyCount
      const effectiveDailyPnlBps = existing.executionMode === 'paper' ? account.dailyPnlBps : 0

      let sim: SimulatePaperFillResult | null = null
      const limitGrossMinor = calcSharesGrossMinor(
        existing.requestedQtyShares,
        existing.limitPriceScaled,
        currency
      )
      if (existing.executionMode === 'paper') {
        sim = simulatePaperFillPure({
          side: existing.side,
          quantityShares: existing.requestedQtyShares,
          limitPriceScaled: existing.limitPriceScaled,
          commissionBps: config.paperCommissionBps,
          stampDutySellBps: config.paperStampDutySellBps,
          slippageBps: config.paperSlippageBps,
          market: existing.market,
          currency
        })
      }

      const existingPos =
        existing.executionMode === 'paper'
          ? this.db.getPaperPosition(existing.market, existing.symbol)
          : null
      const totalPositionShares = existingPos?.quantityShares ?? 0
      const sellableShares = existingPos
        ? computeEffectiveSellableShares({
            quantityShares: existingPos.quantityShares,
            lastBuyDate: existingPos.lastBuyDate,
            lockedSharesOnLastBuyDate: existingPos.lockedT0Shares,
            currentTradeDate: tradeDate,
            market: existing.market,
            enforceCnTPlus1: config.enforceCnTPlus1
          })
        : 0

      const risk = checkExecutionRiskGuardrailsPure({
        config,
        executionMode: existing.executionMode,
        side: existing.side,
        market: existing.market,
        requestedQtyShares: existing.requestedQtyShares,
        orderAmountMinor: sim ? sim.grossAmountMinor : limitGrossMinor,
        orderAmountWithFeeMinor:
          sim && existing.side === 'buy' ? sim.grossAmountMinor + sim.feeAndTaxMinor : undefined,
        dailyOrderCount: effectiveDailyCount,
        dailyPnlBps: effectiveDailyPnlBps,
        availableCashMinor: account.cashMinor,
        totalPositionShares,
        sellableShares
      })

      if (!risk.allowed) {
        const blocked = this.db.updateOrder({
          ...existing,
          status: 'rejected',
          riskDecisionReason: risk.reason,
          updatedAt: nowIso
        })
        this.db.appendAuditLog({
          eventType: 'risk_blocked',
          severity:
            risk.code === 'KILL_SWITCH_ACTIVE' || risk.code === 'DAILY_LOSS_BREAKER_TRIPPED'
              ? 'danger'
              : 'warn',
          symbol: blocked.symbol,
          orderId: blocked.id,
          ruleId: blocked.ruleId,
          summary: `[${risk.code}] Confirmation blocked: ${risk.reason}`,
          createdAt: nowIso
        })
        return blocked
      }

      if (existing.executionMode === 'live_bridge') {
        const urlCheck = validateLoopbackBridgeUrl(config.loopbackEndpointUrl)
        if (!urlCheck.ok) {
          const blocked = this.db.updateOrder({
            ...existing,
            status: 'rejected',
            riskDecisionReason: urlCheck.reason,
            updatedAt: nowIso
          })
          this.db.appendAuditLog({
            eventType: 'risk_blocked',
            severity: 'danger',
            symbol: blocked.symbol,
            orderId: blocked.id,
            ruleId: blocked.ruleId,
            summary: `[LOOPBACK_URL_BLOCKED] ${urlCheck.reason}`,
            createdAt: nowIso
          })
          return blocked
        }

        // Scheme A Read-Only Preview Gate (P0-01 / P0-02):
        // NEVER dispatch real HTTP POST orders and NEVER transition to fake filled/queued!
        const safeEndpoint = stripUrlQueryForAudit(urlCheck.normalizedUrl)
        const previewBlocked = this.db.updateOrder({
          ...existing,
          filledQtyShares: 0,
          fillPriceScaled: null,
          status: 'rejected',
          riskDecisionReason: LIVE_BROKER_DISPATCH_DISABLED_REASON,
          bridgeResponseSummary: SCHEME_A_PREVIEW_BLOCKED_SUMMARY,
          updatedAt: nowIso
        })
        this.db.appendAuditLog({
          eventType: 'live_preview_blocked',
          severity: 'warn',
          symbol: previewBlocked.symbol,
          orderId: previewBlocked.id,
          ruleId: previewBlocked.ruleId,
          summary: `[live_preview_blocked] ${LIVE_BROKER_DISPATCH_DISABLED_REASON} (endpoint=${safeEndpoint}${cleanNote ? `, note=${cleanNote}` : ''})`,
          createdAt: nowIso
        })
        return previewBlocked
      }

      this.db.appendAuditLog({
        eventType: 'order_confirmed',
        severity: 'info',
        symbol: existing.symbol,
        orderId: existing.id,
        ruleId: existing.ruleId,
        summary: `Order ${existing.id} approved manually${cleanNote ? ` (${cleanNote})` : ''}`,
        createdAt: nowIso
      })

      const filled = this.applyPaperFillTx({
        orderDraft: {
          ...existing,
          filledQtyShares: existing.requestedQtyShares,
          fillPriceScaled: sim!.fillPriceScaled,
          grossAmountMinor: sim!.grossAmountMinor,
          feeAndTaxMinor: sim!.feeAndTaxMinor,
          status: 'filled',
          riskDecisionReason: null,
          updatedAt: nowIso
        },
        isUpdate: true,
        sim: sim!,
        account,
        existingPos,
        config,
        currency,
        tradeDate,
        nowIso
      })
      return filled
    })
  }

  public cancelOrder(orderId: string): ExecutionOrderRecord {
    const nowIso = this.nowIso()
    return this.db.withTransaction(() => {
      const existing = this.db.getOrderById(orderId)
      if (!existing) {
        throw new GuardIpcError('NOT_FOUND', `Execution order not found: ${orderId}`)
      }
      if (existing.status !== 'pending_confirm' && existing.status !== 'queued') {
        throw new GuardIpcError(
          'CONFLICT',
          `Cannot cancel order ${existing.id} in status "${existing.status}"`
        )
      }

      const cancelled = this.db.updateOrder({
        ...existing,
        status: 'cancelled',
        riskDecisionReason: 'Cancelled by user',
        updatedAt: nowIso
      })
      this.db.appendAuditLog({
        eventType: 'order_cancelled',
        severity: 'info',
        symbol: cancelled.symbol,
        orderId: cancelled.id,
        ruleId: cancelled.ruleId,
        summary: `Cancelled order ${cancelled.id} (${cancelled.symbol})`,
        createdAt: nowIso
      })
      return cancelled
    })
  }

  public resetPaperAccount(
    input?: { initialCashMinor?: number },
    locale?: AppLocale
  ): AutoExecutionStateSnapshotWithV101 {
    const initialCashMinor = input?.initialCashMinor ?? DEFAULT_PAPER_INITIAL_CASH_MINOR
    if (
      !Number.isSafeInteger(initialCashMinor) ||
      initialCashMinor < MIN_PAPER_RESET_CASH_MINOR ||
      initialCashMinor > MAX_PAPER_RESET_CASH_MINOR
    ) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        `initialCashMinor must be between ${MIN_PAPER_RESET_CASH_MINOR} and ${MAX_PAPER_RESET_CASH_MINOR}`
      )
    }

    const nowIso = this.nowIso()
    const tradeDate = this.currentTradeDate()

    this.db.withTransaction(() => {
      this.db.resetPaperAccount(initialCashMinor, tradeDate)
      this.db.appendAuditLog({
        eventType: 'paper_reset',
        severity: 'info',
        symbol: null,
        orderId: null,
        ruleId: null,
        summary: `Reset isolated paper account to ${initialCashMinor} minor CNY and cleared paper positions`,
        createdAt: nowIso
      })
    })

    return this.getState(locale)
  }

  public close(): void {
    this.db.close()
  }
}
