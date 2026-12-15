// Pure deterministic engine for Gildstep v0.13.0 Isolated Paper Auto-Trading
// & Guarded Loopback Live Broker Bridge.
// Zero Electron / Node / DOM dependencies.

import {
  BPS_SCALE_BIGINT,
  PRICE_SCALE_BIGINT,
  currencyMinorFactor,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import type {
  AutoOrderRuleRecord,
  AutoOrderSide,
  CurrencyCode,
  ExecutionBridgeConfig,
  ExecutionTargetMode,
  Market
} from '../types/domain'

export const DEFAULT_PAPER_INITIAL_CASH_MINOR = 100_000_000 as const // 1,000,000.00 CNY
export const CN_A_MIN_COMMISSION_MINOR = 500 as const // 5.00 CNY minimum commission on CN_A

export const LIVE_BROKER_DISPATCH_DISABLED_REASON =
  'Live broker real-order dispatch is disabled in v1.0.1 (read-only preview mode until broker reconciliation & live risk snapshot land).' as const

export const LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH =
  'v1.0.1 已将实盘券商下单门控为只读预览模式（待券商对账与实盘风控快照落地后开放真实派单）。' as const

export function getLiveBrokerDispatchDisabledReason(locale?: 'zh-CN' | 'en'): string {
  return locale === 'zh-CN'
    ? LIVE_BROKER_DISPATCH_DISABLED_REASON_ZH
    : LIVE_BROKER_DISPATCH_DISABLED_REASON
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const FORBIDDEN_URL_CREDENTIAL_PARAM_RE =
  /(?:token|secret|password|passwd|apikey|credential|authorization)|(?:^|[_.-])(?:key|pwd|auth|cookie)(?:[_.-]|$)|^(?:api|auth|access|session|broker|bridge|client|user)(?:key|pwd|auth)$/i

export const DEFAULT_EXECUTION_CONFIG: Readonly<ExecutionBridgeConfig> = Object.freeze({
  liveBridgeEnabled: false,
  adapter: 'paper_sim',
  loopbackEndpointUrl: 'http://127.0.0.1:19850/v1/orders',
  requireHumanConfirmForLive: true,
  emergencyKillSwitch: false,
  maxSingleOrderMinor: 5_000_000, // 50,000.00 CNY
  maxDailyOrderCount: 10,
  maxDailyLossBps: -300, // -3.00%
  enforceCnTPlus1: true,
  paperCommissionBps: 3, // 0.03%
  paperStampDutySellBps: 5, // 0.05%
  paperSlippageBps: 10, // 0.10%
  updatedAt: '1970-01-01T00:00:00.000Z'
})

export type LoopbackUrlValidationResult =
  | { ok: true; normalizedUrl: string }
  | { ok: false; reason: string }

export type AutoOrderRuleWithStopLoss = AutoOrderRuleRecord & {
  stopLossPriceScaled?: number | null
}

export interface RuleQuoteInput {
  priceScaled: number
  changePctBps?: number
  isLimitUp?: boolean
  isOffline?: boolean
  quoteDate?: string
}

export interface RuleTriggerEvaluation {
  triggered: boolean
  reason: string
  triggerKind?: 'take_profit' | 'stop_loss'
}

export type QuoteFreshnessResult =
  | { fresh: true; reason: null }
  | { fresh: false; reason: string }

export type ExecutionRiskBlockCode =
  | 'KILL_SWITCH_ACTIVE'
  | 'LIVE_BRIDGE_DISABLED'
  | 'DAILY_LOSS_BREAKER_TRIPPED'
  | 'DAILY_ORDER_CAP_EXCEEDED'
  | 'SINGLE_ORDER_CAP_EXCEEDED'
  | 'INSUFFICIENT_PAPER_CASH'
  | 'INSUFFICIENT_SELLABLE_SHARES'
  | 'T_PLUS_1_LOCKED'
  | 'INVALID_ORDER_PARAMS'

export interface CheckExecutionRiskGuardrailsInput {
  config: Omit<ExecutionBridgeConfig, 'updatedAt'>
  executionMode: ExecutionTargetMode
  side: AutoOrderSide
  market: Market
  requestedQtyShares: number
  orderAmountMinor: number
  orderAmountWithFeeMinor?: number
  dailyOrderCount: number
  dailyPnlBps: number
  availableCashMinor?: number
  totalPositionShares?: number
  sellableShares?: number
  ruleMaxAmountMinor?: number | null
}

export type ExecutionRiskCheckResult =
  | { allowed: true; code: null; reason: null }
  | { allowed: false; code: ExecutionRiskBlockCode; reason: string }

export interface SimulatePaperFillInput {
  side: AutoOrderSide
  quantityShares: number
  limitPriceScaled: number
  marketPriceScaled?: number
  commissionBps: number
  stampDutySellBps: number
  slippageBps: number
  market?: Market
  currency?: CurrencyCode
}

export interface SimulatePaperFillResult {
  fillPriceScaled: number
  grossAmountMinor: number
  commissionMinor: number
  stampDutyMinor: number
  feeAndTaxMinor: number
  netCashDeltaMinor: number
}

export function isCnTPlus1Market(market: Market): boolean {
  return market === 'CN_A' || market === 'CN_ETF'
}

export function inferPaperCurrencyForMarket(market: Market): CurrencyCode {
  switch (market) {
    case 'HK':
      return 'HKD'
    case 'US':
    case 'GOLD_INTL':
    case 'CRYPTO':
      return 'USD'
    case 'JP':
      return 'JPY'
    case 'KR':
      return 'KRW'
    default:
      return 'CNY'
  }
}

export function calcSharesGrossMinor(
  quantityShares: number,
  priceScaled: number,
  currency: CurrencyCode = 'CNY'
): number {
  if (!Number.isSafeInteger(quantityShares) || quantityShares < 0) {
    throw new Error('quantityShares must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(priceScaled) || priceScaled < 0) {
    throw new Error('priceScaled must be a non-negative safe integer')
  }
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const gross = mulDivHalfEven(
    BigInt(quantityShares) * minorFactor,
    BigInt(priceScaled),
    PRICE_SCALE_BIGINT
  )
  return toSafeNumber(gross, 'calcSharesGrossMinor')
}

export function calcAvgCostScaledFromBasis(
  costBasisMinor: number,
  quantityShares: number,
  currency: CurrencyCode = 'CNY'
): number {
  if (!Number.isSafeInteger(quantityShares) || quantityShares <= 0) {
    return 0
  }
  if (!Number.isSafeInteger(costBasisMinor) || costBasisMinor <= 0) {
    return 0
  }
  const minorFactor = BigInt(currencyMinorFactor(currency))
  const avg = mulDivHalfEven(
    BigInt(costBasisMinor),
    PRICE_SCALE_BIGINT,
    BigInt(quantityShares) * minorFactor
  )
  return toSafeNumber(avg, 'calcAvgCostScaledFromBasis')
}

export function computeEffectiveSellableShares(params: {
  quantityShares: number
  lastBuyDate: string | null
  lockedSharesOnLastBuyDate: number
  currentTradeDate: string
  market: Market
  enforceCnTPlus1: boolean
}): number {
  const qty = Math.max(0, Math.trunc(params.quantityShares))
  if (qty === 0) return 0
  if (!params.enforceCnTPlus1 || !isCnTPlus1Market(params.market)) {
    return qty
  }
  if (!params.lastBuyDate || params.lastBuyDate < params.currentTradeDate) {
    return qty
  }
  const locked = Math.max(0, Math.min(qty, Math.trunc(params.lockedSharesOnLastBuyDate)))
  return Math.max(0, qty - locked)
}

/**
 * Strict loopback-ONLY URL firewall for local broker bridge adapters.
 * ONLY permits:
 * - http://127.0.0.1:<port>/...
 * - http://localhost:<port>/...
 * - http://[::1]:<port>/...
 * with explicit port 1..65535 and EMPTY username/password.
 * Rejects external domains/IPs, HTTPS remote hosts, private LAN IPs,
 * cloud metadata IPs, obfuscated numeric/hex IPs, backslashes, and malformed URLs.
 */
export function validateLoopbackBridgeUrl(rawUrl: string): LoopbackUrlValidationResult {
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: 'Loopback bridge URL must be a string' }
  }
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: 'Loopback bridge URL cannot be empty' }
  }
  if (trimmed.length > 256) {
    return { ok: false, reason: 'Loopback bridge URL exceeds maximum length (256 chars)' }
  }
  if (/[\u0000-\u001F\u007F\s\\]/.test(trimmed)) {
    return {
      ok: false,
      reason: 'Loopback bridge URL must not contain whitespace, control characters, or backslashes'
    }
  }

  // Extract scheme & raw authority before WHATWG normalization (blocks decimal/hex/octal IP tricks & '@')
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)(.*)$/.exec(trimmed)
  if (!schemeMatch) {
    return { ok: false, reason: 'Malformed loopback bridge URL; expected http://<loopback>:<port>/...' }
  }

  const rawScheme = schemeMatch[1].toLowerCase()
  const rawAuthority = schemeMatch[2]
  if (rawScheme !== 'http') {
    return {
      ok: false,
      reason: `Only plain local HTTP loopback endpoints are permitted (received "${rawScheme}:")`
    }
  }
  if (rawAuthority.includes('@')) {
    return {
      ok: false,
      reason: 'Loopback bridge URL must not contain embedded username or password credentials'
    }
  }

  const hostPortMatch = /^(\[::1\]|127\.0\.0\.1|localhost):([1-9]\d{0,4})$/i.exec(rawAuthority)
  if (!hostPortMatch) {
    return {
      ok: false,
      reason:
        'Loopback bridge URL host must strictly be 127.0.0.1, localhost, or [::1] with an explicit port (1..65535)'
    }
  }

  const normalizedHost = hostPortMatch[1].toLowerCase()
  const portNum = Number.parseInt(hostPortMatch[2], 10)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, reason: `Loopback bridge port must be between 1 and 65535 (got ${portNum})` }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Malformed loopback bridge URL' }
  }

  if (parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http:// loopback URLs are permitted' }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'Loopback bridge URL must not contain username or password' }
  }

  const parsedHost = parsed.hostname.toLowerCase()
  if (parsedHost !== '127.0.0.1' && parsedHost !== 'localhost' && parsedHost !== '[::1]') {
    return { ok: false, reason: `Non-loopback host rejected: ${parsedHost}` }
  }
  if (parsed.hash && parsed.hash.length > 0) {
    return { ok: false, reason: 'Loopback bridge URL must not include a URL fragment (#...)' }
  }

  for (const paramKey of parsed.searchParams.keys()) {
    if (FORBIDDEN_URL_CREDENTIAL_PARAM_RE.test(paramKey.trim())) {
      return {
        ok: false,
        reason: `Loopback bridge URL must not contain credential query parameter ("${paramKey}")`
      }
    }
  }

  const pathname = parsed.pathname && parsed.pathname.startsWith('/') ? parsed.pathname : '/'
  const normalizedUrl = `http://${normalizedHost}:${portNum}${pathname}${parsed.search}`
  return { ok: true, normalizedUrl }
}

/**
 * Strips query string and fragment from a URL before recording into audit logs so
 * transient query parameters are never persisted in execution_audit_log.
 */
export function stripUrlQueryForAudit(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`
  } catch {
    return rawUrl.split(/[?#]/, 1)[0] ?? rawUrl
  }
}

/**
 * Validates that a quote is online and fresh for the authoritative tradeDate.
 * Quotes without freshness metadata remain backward-compatible and are treated as fresh.
 */
export function checkQuoteFreshnessPure(
  quote: RuleQuoteInput,
  currentTradeDate?: string
): QuoteFreshnessResult {
  if (quote.isOffline === true) {
    return {
      fresh: false,
      reason: 'Quote is marked offline (isOffline=true); rule evaluation skipped'
    }
  }
  if (quote.quoteDate !== undefined) {
    const trimmed = quote.quoteDate.trim()
    if (!ISO_DATE_RE.test(trimmed)) {
      return {
        fresh: false,
        reason: `Quote date "${quote.quoteDate}" is malformed; rule evaluation skipped`
      }
    }
    if (currentTradeDate && trimmed < currentTradeDate) {
      return {
        fresh: false,
        reason: `Quote date ${trimmed} is older than authoritative trade date ${currentTradeDate}; rule evaluation skipped`
      }
    }
  }
  return { fresh: true, reason: null }
}

function isLegacyStopLossOverloadedLimit(rule: AutoOrderRuleWithStopLoss): boolean {
  return (
    rule.ruleKind === 'stop_profit_loss' &&
    rule.side === 'sell' &&
    rule.stopLossPriceScaled == null &&
    rule.limitPriceScaled != null &&
    (rule.triggerPriceScaled == null || rule.limitPriceScaled < rule.triggerPriceScaled)
  )
}

/**
 * Resolves the effective order limit price when a conditional rule triggers.
 * For `stop_profit_loss` SELL rules:
 * - Decouples take-profit (`triggerPriceScaled`), stop-loss (`stopLossPriceScaled`),
 *   and execution limit price (`limitPriceScaled`).
 * - NEVER reuses a stop-loss threshold (or legacy overloaded `limitPriceScaled`) as the
 *   limit sell price on a take-profit trigger.
 */
export function resolveRuleOrderLimitPriceScaled(
  rule: AutoOrderRuleWithStopLoss,
  quote: RuleQuoteInput,
  trigger?: RuleTriggerEvaluation
): number {
  if (rule.ruleKind === 'stop_profit_loss' && rule.side === 'sell') {
    if (isLegacyStopLossOverloadedLimit(rule)) {
      return quote.priceScaled
    }
    if (trigger?.triggerKind === 'stop_loss') {
      if (
        rule.limitPriceScaled != null &&
        rule.limitPriceScaled > 0 &&
        rule.limitPriceScaled <= quote.priceScaled
      ) {
        return rule.limitPriceScaled
      }
      return quote.priceScaled
    }
    // Take-profit (or unspecified triggerKind): only honor explicit order limit when distinct
    // from stopLossPriceScaled and above any stop-loss threshold
    if (
      rule.limitPriceScaled != null &&
      rule.limitPriceScaled > 0 &&
      (rule.stopLossPriceScaled == null || rule.limitPriceScaled > rule.stopLossPriceScaled)
    ) {
      return rule.limitPriceScaled
    }
    return quote.priceScaled
  }

  return rule.limitPriceScaled ?? quote.priceScaled
}

/**
 * Pure deterministic rule-trigger evaluator for conditional auto-order rules.
 */
export function evaluateRuleTriggerPure(
  rule: AutoOrderRuleWithStopLoss,
  quote: RuleQuoteInput,
  currentTradeDate?: string
): RuleTriggerEvaluation {
  if (rule.status !== 'active') {
    return { triggered: false, reason: `Rule is not active (status: ${rule.status})` }
  }
  if (!Number.isSafeInteger(quote.priceScaled) || quote.priceScaled <= 0) {
    return { triggered: false, reason: 'Quote priceScaled is invalid or non-positive' }
  }

  const freshness = checkQuoteFreshnessPure(quote, currentTradeDate)
  if (!freshness.fresh) {
    return { triggered: false, reason: freshness.reason }
  }

  switch (rule.ruleKind) {
    case 'limit_up_breakout': {
      if (quote.isLimitUp === true) {
        return { triggered: true, reason: 'Limit-up breakout triggered: stock hit limit-up board' }
      }
      if (rule.triggerPctBps != null && (quote.changePctBps ?? 0) >= rule.triggerPctBps) {
        return {
          triggered: true,
          reason: `Limit-up breakout triggered: change ${quote.changePctBps ?? 0} bps >= ${rule.triggerPctBps} bps`
        }
      }
      if (rule.triggerPriceScaled != null && quote.priceScaled >= rule.triggerPriceScaled) {
        return {
          triggered: true,
          reason: `Limit-up breakout triggered: price ${quote.priceScaled} >= ${rule.triggerPriceScaled}`
        }
      }
      return { triggered: false, reason: 'Limit-up breakout conditions not met' }
    }

    case 'pullback_buy': {
      if (rule.triggerPriceScaled != null && quote.priceScaled <= rule.triggerPriceScaled) {
        return {
          triggered: true,
          reason: `Pullback buy triggered: price ${quote.priceScaled} <= ${rule.triggerPriceScaled}`
        }
      }
      if (
        rule.triggerPctBps != null &&
        quote.changePctBps != null &&
        quote.changePctBps <= rule.triggerPctBps
      ) {
        return {
          triggered: true,
          reason: `Pullback buy triggered: change ${quote.changePctBps} bps <= ${rule.triggerPctBps} bps`
        }
      }
      return { triggered: false, reason: 'Pullback buy conditions not met' }
    }

    case 'stop_profit_loss': {
      if (rule.side === 'sell') {
        if (rule.triggerPriceScaled != null && quote.priceScaled >= rule.triggerPriceScaled) {
          return {
            triggered: true,
            triggerKind: 'take_profit',
            reason: `Take-profit triggered: price ${quote.priceScaled} >= ${rule.triggerPriceScaled}`
          }
        }
        const effectiveStopLossScaled =
          rule.stopLossPriceScaled != null
            ? rule.stopLossPriceScaled
            : isLegacyStopLossOverloadedLimit(rule)
              ? rule.limitPriceScaled
              : null
        if (effectiveStopLossScaled != null && quote.priceScaled <= effectiveStopLossScaled) {
          return {
            triggered: true,
            triggerKind: 'stop_loss',
            reason: `Stop-loss triggered: price ${quote.priceScaled} <= ${effectiveStopLossScaled}`
          }
        }
        return { triggered: false, reason: 'Take-profit / stop-loss thresholds not met' }
      }
      if (rule.triggerPriceScaled != null && quote.priceScaled <= rule.triggerPriceScaled) {
        return {
          triggered: true,
          reason: `Stop-order buy triggered: price ${quote.priceScaled} <= ${rule.triggerPriceScaled}`
        }
      }
      return { triggered: false, reason: 'Stop-order buy threshold not met' }
    }

    case 'manual_conditional': {
      if (rule.side === 'buy') {
        if (rule.triggerPriceScaled != null && quote.priceScaled <= rule.triggerPriceScaled) {
          return {
            triggered: true,
            reason: `Conditional buy triggered: price ${quote.priceScaled} <= ${rule.triggerPriceScaled}`
          }
        }
        return { triggered: false, reason: 'Conditional buy price threshold not met' }
      }
      if (rule.triggerPriceScaled != null && quote.priceScaled >= rule.triggerPriceScaled) {
        return {
          triggered: true,
          reason: `Conditional sell triggered: price ${quote.priceScaled} >= ${rule.triggerPriceScaled}`
        }
      }
      return { triggered: false, reason: 'Conditional sell price threshold not met' }
    }
  }
}

/**
 * Evaluates hard execution risk guardrails in strict priority order:
 * (1) emergencyKillSwitch
 * (2) executionMode === 'live_bridge' && !liveBridgeEnabled
 * (3) dailyLossBreakerTripped (dailyPnlBps <= maxDailyLossBps)
 * (4) dailyOrderCount >= maxDailyOrderCount
 * (5) orderAmountMinor > maxSingleOrderMinor (and optional ruleMaxAmountMinor)
 * (6) paper BUY: orderAmountWithFeeMinor > availableCashMinor
 * (7) paper SELL: requestedQtyShares > sellableShares (A-share T+1 when enforceCnTPlus1 on CN_A/CN_ETF)
 */
export function checkExecutionRiskGuardrailsPure(
  input: CheckExecutionRiskGuardrailsInput
): ExecutionRiskCheckResult {
  const { config } = input

  // (1) Emergency kill-switch ALWAYS takes highest precedence
  if (config.emergencyKillSwitch) {
    return {
      allowed: false,
      code: 'KILL_SWITCH_ACTIVE',
      reason: 'Emergency kill-switch is active; all order executions are halted'
    }
  }

  // (2) Live loopback bridge opt-in gate
  if (input.executionMode === 'live_bridge' && !config.liveBridgeEnabled) {
    return {
      allowed: false,
      code: 'LIVE_BRIDGE_DISABLED',
      reason: 'Live loopback bridge is disabled (paper-only mode enforced by default)'
    }
  }

  // (3) Daily loss circuit-breaker
  if (input.dailyPnlBps <= config.maxDailyLossBps) {
    return {
      allowed: false,
      code: 'DAILY_LOSS_BREAKER_TRIPPED',
      reason: `Daily loss circuit-breaker tripped (${input.dailyPnlBps} bps <= ${config.maxDailyLossBps} bps)`
    }
  }

  // (4) Daily order count cap
  if (input.dailyOrderCount >= config.maxDailyOrderCount) {
    return {
      allowed: false,
      code: 'DAILY_ORDER_CAP_EXCEEDED',
      reason: `Daily order cap reached (${input.dailyOrderCount}/${config.maxDailyOrderCount})`
    }
  }

  if (
    !Number.isSafeInteger(input.requestedQtyShares) ||
    input.requestedQtyShares <= 0 ||
    !Number.isSafeInteger(input.orderAmountMinor) ||
    input.orderAmountMinor <= 0
  ) {
    return {
      allowed: false,
      code: 'INVALID_ORDER_PARAMS',
      reason: 'Order quantity and notional amount must be positive safe integers'
    }
  }

  // (5) Single-order amount cap (strictest of global cap and optional per-rule cap)
  const effectiveCapMinor =
    input.ruleMaxAmountMinor != null &&
    Number.isSafeInteger(input.ruleMaxAmountMinor) &&
    input.ruleMaxAmountMinor > 0
      ? Math.min(config.maxSingleOrderMinor, input.ruleMaxAmountMinor)
      : config.maxSingleOrderMinor

  if (input.orderAmountMinor > effectiveCapMinor) {
    return {
      allowed: false,
      code: 'SINGLE_ORDER_CAP_EXCEEDED',
      reason: `Order amount (${input.orderAmountMinor} minor) exceeds single-order cap (${effectiveCapMinor} minor)`
    }
  }

  // (6) Paper BUY cash sufficiency
  if (input.executionMode === 'paper' && input.side === 'buy') {
    const requiredCashMinor = input.orderAmountWithFeeMinor ?? input.orderAmountMinor
    const availableCashMinor = input.availableCashMinor ?? 0
    if (requiredCashMinor > availableCashMinor) {
      return {
        allowed: false,
        code: 'INSUFFICIENT_PAPER_CASH',
        reason: `Insufficient paper cash: required ${requiredCashMinor} minor, available ${availableCashMinor} minor`
      }
    }
  }

  // (7) Paper SELL sellable share check (enforcing A-share T+1 when enabled on CN_A/CN_ETF)
  if (input.executionMode === 'paper' && input.side === 'sell') {
    const enforceT1 = config.enforceCnTPlus1 && isCnTPlus1Market(input.market)
    const effectiveSellable = enforceT1
      ? (input.sellableShares ?? 0)
      : (input.totalPositionShares ?? input.sellableShares ?? 0)

    if (input.requestedQtyShares > effectiveSellable) {
      if (
        enforceT1 &&
        input.totalPositionShares != null &&
        input.requestedQtyShares <= input.totalPositionShares
      ) {
        return {
          allowed: false,
          code: 'T_PLUS_1_LOCKED',
          reason: `A-share T+1 restriction: requested ${input.requestedQtyShares} shares exceeds sellable ${effectiveSellable} shares (${input.totalPositionShares} held)`
        }
      }
      return {
        allowed: false,
        code: 'INSUFFICIENT_SELLABLE_SHARES',
        reason: `Insufficient sellable shares: requested ${input.requestedQtyShares}, sellable ${effectiveSellable}`
      }
    }
  }

  return { allowed: true, code: null, reason: null }
}

/**
 * Exact BigInt/integer paper fill simulator:
 * - Applies adverse slippage (higher fill price on buy, lower on sell)
 * - Computes gross notional in currency minor units
 * - Computes commission both ways (minimum 5.00 CNY = 500 minor on CN_A if commissionBps > 0)
 * - Computes stamp duty on sell orders only
 */
export function simulatePaperFillPure(input: SimulatePaperFillInput): SimulatePaperFillResult {
  if (!Number.isSafeInteger(input.quantityShares) || input.quantityShares <= 0) {
    throw new Error('quantityShares must be a positive safe integer')
  }
  if (!Number.isSafeInteger(input.limitPriceScaled) || input.limitPriceScaled <= 0) {
    throw new Error('limitPriceScaled must be a positive safe integer')
  }
  if (
    input.marketPriceScaled !== undefined &&
    (!Number.isSafeInteger(input.marketPriceScaled) || input.marketPriceScaled <= 0)
  ) {
    throw new Error('marketPriceScaled must be a positive safe integer')
  }
  if (!Number.isSafeInteger(input.commissionBps) || input.commissionBps < 0) {
    throw new Error('commissionBps must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(input.stampDutySellBps) || input.stampDutySellBps < 0) {
    throw new Error('stampDutySellBps must be a non-negative safe integer')
  }
  if (!Number.isSafeInteger(input.slippageBps) || input.slippageBps < 0 || input.slippageBps >= 10_000) {
    throw new Error('slippageBps must be a safe integer in [0, 9999]')
  }

  const market: Market = input.market ?? 'CN_A'
  const currency: CurrencyCode = input.currency ?? inferPaperCurrencyForMarket(market)
  const minorFactor = BigInt(currencyMinorFactor(currency))

  const slipMultiplier =
    input.side === 'buy'
      ? BPS_SCALE_BIGINT + BigInt(input.slippageBps)
      : BPS_SCALE_BIGINT - BigInt(input.slippageBps)

  const referencePriceBig = BigInt(input.marketPriceScaled ?? input.limitPriceScaled)
  const limitPriceBig = BigInt(input.limitPriceScaled)
  const slippedBig = mulDivHalfEven(referencePriceBig, slipMultiplier, BPS_SCALE_BIGINT)

  // Strictly enforce limit-order price boundary:
  // BUY fills NEVER exceed limitPriceScaled; SELL fills NEVER drop below limitPriceScaled.
  let fillPriceBig =
    input.side === 'buy'
      ? slippedBig > limitPriceBig
        ? limitPriceBig
        : slippedBig
      : slippedBig < limitPriceBig
        ? limitPriceBig
        : slippedBig
  if (fillPriceBig < 1n) {
    fillPriceBig = 1n
  }

  const grossBig = mulDivHalfEven(
    BigInt(input.quantityShares) * minorFactor,
    fillPriceBig,
    PRICE_SCALE_BIGINT
  )

  let commissionBig =
    input.commissionBps > 0
      ? mulDivHalfEven(grossBig, BigInt(input.commissionBps), BPS_SCALE_BIGINT)
      : 0n

  if (
    input.commissionBps > 0 &&
    grossBig > 0n &&
    market === 'CN_A' &&
    currency === 'CNY' &&
    commissionBig < BigInt(CN_A_MIN_COMMISSION_MINOR)
  ) {
    commissionBig = BigInt(CN_A_MIN_COMMISSION_MINOR)
  }

  const stampDutyBig =
    input.side === 'sell' && input.stampDutySellBps > 0
      ? mulDivHalfEven(grossBig, BigInt(input.stampDutySellBps), BPS_SCALE_BIGINT)
      : 0n

  const feeAndTaxBig = commissionBig + stampDutyBig
  const netCashDeltaBig =
    input.side === 'buy' ? -(grossBig + feeAndTaxBig) : grossBig - feeAndTaxBig

  return {
    fillPriceScaled: toSafeNumber(fillPriceBig, 'fillPriceScaled'),
    grossAmountMinor: toSafeNumber(grossBig, 'grossAmountMinor'),
    commissionMinor: toSafeNumber(commissionBig, 'commissionMinor'),
    stampDutyMinor: toSafeNumber(stampDutyBig, 'stampDutyMinor'),
    feeAndTaxMinor: toSafeNumber(feeAndTaxBig, 'feeAndTaxMinor'),
    netCashDeltaMinor: toSafeNumber(netCashDeltaBig, 'netCashDeltaMinor')
  }
}
