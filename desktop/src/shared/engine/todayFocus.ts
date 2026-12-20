// Pure deterministic Today's Focus aggregation engine (v0.10.0).
// Aggregates cash shortfalls, portfolio risk flags, triggered watchlist targets,
// active AI buy/sell signals, and quote/FX data quality issues into a prioritized list.
// Zero Electron, DOM, SQLite, or external npm dependencies.

import { getAppLocale, tShared, type AppLocale } from '../i18n/core'
import type {
  AccountShortfallItem,
  DecisionSignalRecord,
  PortfolioRiskExposureResult,
  TodayFocusCategory,
  TodayFocusItem,
  TodayFocusSeverity,
  TodayFocusSummary,
  WatchlistItemRecord,
  WatchlistNextActionItem
} from '../types/domain'
import { getDecisionSignalLabels, isBearishAction } from './decisionSignals'

export const MAX_TODAY_FOCUS_ITEMS = 8

export type TodayFocusTranslator = (
  key: string,
  params?: Record<string, unknown>
) => string

export interface BuildTodayFocusInput {
  shortfalls?: readonly AccountShortfallItem[] | null
  riskExposure?: PortfolioRiskExposureResult | null
  watchlistItems?: readonly WatchlistItemRecord[] | null
  watchlistNextActions?: readonly WatchlistNextActionItem[] | null
  decisionSignals?: readonly DecisionSignalRecord[] | null
  missingPriceCount?: number
  missingFxCount?: number
  staleQuoteCount?: number
  nowIso?: string
  locale?: AppLocale
  t?: TodayFocusTranslator
}

const SEVERITY_RANK: Record<TodayFocusSeverity, number> = {
  danger: 0,
  warn: 1,
  accent: 2,
  ok: 3
}

const CATEGORY_RANK: Record<TodayFocusCategory, number> = {
  shortfall: 0,
  risk: 1,
  data_quality: 2,
  watchlist: 3,
  signal: 4,
  bill: 5
}

export function buildTodayFocusSummary(input: BuildTodayFocusInput): TodayFocusSummary {
  const locale = input.locale ?? getAppLocale()
  const translate: TodayFocusTranslator = (key, params) => {
    if (input.t) return input.t(key, params)
    return tShared(locale, key, params)
  }

  const items: TodayFocusItem[] = []

  // 1. Urgent payment account shortfalls (danger)
  const activeShortfalls = (input.shortfalls ?? []).filter((s) => s.shortfallMinor > 0)
  if (activeShortfalls.length > 0) {
    items.push({
      id: 'focus-shortfalls',
      category: 'shortfall',
      severity: 'danger',
      title: translate('overview:focus.shortfallTitle', { count: activeShortfalls.length }),
      detail: translate('overview:focus.shortfallDetail'),
      actionLabel: translate('overview:focus.openView'),
      targetView: 'obligations',
      containsSensitiveAmount: false
    })
  }

  // 2. Missing / stale data quality alerts (warn)
  const missingPrices = Math.max(0, Math.trunc(input.missingPriceCount ?? 0))
  const missingFx = Math.max(0, Math.trunc(input.missingFxCount ?? 0))
  const staleQuotes = Math.max(0, Math.trunc(input.staleQuoteCount ?? 0))
  const hasExplicitDataIssue = missingPrices > 0 || missingFx > 0 || staleQuotes > 0
  if (hasExplicitDataIssue) {
    const displayedMissingPrices =
      missingPrices > 0 || missingFx > 0 ? missingPrices : staleQuotes
    items.push({
      id: 'focus-data-quality',
      category: 'data_quality',
      severity: 'warn',
      title: translate('overview:focus.dataQualityTitle', {
        missingPrices: displayedMissingPrices,
        missingFx
      }),
      detail: translate('overview:focus.dataQualityDetail'),
      actionLabel: translate('overview:focus.openDoctor'),
      targetView: 'settings',
      containsSensitiveAmount: false
    })
  }

  // 3. Triggered portfolio risk flags (danger / warn)
  for (const flag of input.riskExposure?.flags ?? []) {
    if (flag.status !== 'alert' && flag.status !== 'warning') continue
    if (flag.id === 'price_fx_quality' && hasExplicitDataIssue) continue
    items.push({
      id: `focus-risk-${flag.id}`,
      category: 'risk',
      severity: flag.status === 'alert' ? 'danger' : 'warn',
      title: translate('overview:focus.riskTitle', { title: flag.title }),
      detail: flag.detail || flag.metricText,
      actionLabel: translate('overview:focus.openView'),
      targetView: 'holdings',
      targetSymbol: flag.affectedSymbols[0] ?? null,
      containsSensitiveAmount: false
    })
  }

  // 4. Triggered watchlist targets / buy zones (accent)
  const nextActionByWatchlistId = new Map<string, WatchlistNextActionItem>()
  for (const action of input.watchlistNextActions ?? []) {
    nextActionByWatchlistId.set(action.watchlistId, action)
  }

  const seenWatchlistKeys = new Set<string>()
  for (const wl of input.watchlistItems ?? []) {
    const nextAction = nextActionByWatchlistId.get(wl.id)
    const isTriggered =
      wl.triggerStatus === 'target_hit' ||
      wl.triggerStatus === 'drawdown_hit' ||
      nextAction?.severity === 'opportunity' ||
      nextAction?.severity === 'caution'
    if (!isTriggered) continue

    const key = `${wl.market}:${wl.symbol.trim().toUpperCase()}`
    if (seenWatchlistKeys.has(key)) continue
    seenWatchlistKeys.add(key)

    const fallbackStatus =
      wl.triggerStatus === 'drawdown_hit'
        ? tShared(locale, 'backend:watchDrawdownMet')
        : tShared(locale, 'backend:watchTargetMet')
    const statusText = nextAction?.statusLabel || fallbackStatus

    items.push({
      id: `focus-watchlist-${wl.id}`,
      category: 'watchlist',
      severity: 'accent',
      title: translate('overview:focus.watchlistTitle', {
        symbol: wl.symbol,
        name: wl.name
      }),
      detail: translate('overview:focus.watchlistDetail', { status: statusText }),
      actionLabel: translate('overview:focus.openDossier'),
      targetView: 'holdings',
      targetSymbol: wl.symbol,
      targetMarket: wl.market,
      containsSensitiveAmount: false
    })
  }

  // Also include watchlistNextActions items if watchlistItems didn't carry them
  for (const nextAction of input.watchlistNextActions ?? []) {
    if (nextAction.severity !== 'opportunity' && nextAction.severity !== 'caution') continue
    const key = `${nextAction.market}:${nextAction.symbol.trim().toUpperCase()}`
    if (seenWatchlistKeys.has(key)) continue
    seenWatchlistKeys.add(key)

    items.push({
      id: `focus-watchlist-${nextAction.watchlistId}`,
      category: 'watchlist',
      severity: 'accent',
      title: translate('overview:focus.watchlistTitle', {
        symbol: nextAction.symbol,
        name: nextAction.name
      }),
      detail: translate('overview:focus.watchlistDetail', {
        status: nextAction.statusLabel
      }),
      actionLabel: translate('overview:focus.openDossier'),
      targetView: 'holdings',
      targetSymbol: nextAction.symbol,
      targetMarket: nextAction.market,
      containsSensitiveAmount: false
    })
  }

  // 5. Active directional AI decision signals (sell/reduce -> warn, buy/strong_buy -> accent)
  const actionLabels = getDecisionSignalLabels(locale)
  const activeSignals = (input.decisionSignals ?? [])
    .filter((s) => s.status === 'active' && s.finalAction !== 'watch')
    .sort((a, b) => {
      const aBear = isBearishAction(a.finalAction) ? 0 : 1
      const bBear = isBearishAction(b.finalAction) ? 0 : 1
      if (aBear !== bBear) return aBear - bBear
      const createdCmp = b.createdAt.localeCompare(a.createdAt)
      if (createdCmp !== 0) return createdCmp
      return b.adjustedScore - a.adjustedScore
    })

  const seenSignalKeys = new Set<string>()
  for (const sig of activeSignals) {
    const key = `${sig.market ?? ''}:${sig.symbol.trim().toUpperCase()}`
    if (seenSignalKeys.has(key)) continue
    seenSignalKeys.add(key)

    const bearish = isBearishAction(sig.finalAction)
    items.push({
      id: `focus-signal-${sig.id}`,
      category: 'signal',
      severity: bearish ? 'warn' : 'accent',
      title: translate('overview:focus.signalTitle', {
        symbol: sig.symbol,
        action: actionLabels[sig.finalAction],
        score: sig.adjustedScore
      }),
      detail: sig.thesis,
      actionLabel: translate('overview:focus.openDossier'),
      targetView: 'intel',
      targetAssetId: sig.assetId ?? null,
      targetSymbol: sig.symbol,
      targetMarket: sig.market ?? null,
      containsSensitiveAmount: true
    })
  }

  // Sort by severity then category, and cap cleanly at MAX_TODAY_FOCUS_ITEMS (8).
  const ranked = items
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const sevCmp = SEVERITY_RANK[a.item.severity] - SEVERITY_RANK[b.item.severity]
      if (sevCmp !== 0) return sevCmp
      const catCmp = CATEGORY_RANK[a.item.category] - CATEGORY_RANK[b.item.category]
      if (catCmp !== 0) return catCmp
      return a.idx - b.idx
    })
    .slice(0, MAX_TODAY_FOCUS_ITEMS)
    .map((entry) => entry.item)

  const dangerCount = ranked.filter((i) => i.severity === 'danger').length
  const warnCount = ranked.filter((i) => i.severity === 'warn').length

  return {
    generatedAt: input.nowIso ?? new Date().toISOString(),
    dangerCount,
    warnCount,
    actionableCount: ranked.length,
    items: ranked
  }
}
