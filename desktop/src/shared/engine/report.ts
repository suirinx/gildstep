// Pure privacy-aware Markdown monthly wealth report generator (Spec V2.2 §5.3 & Task 5).
// When `privacyBlur: true`, ZERO monetary amounts or currency-prefixed figures appear (`••••••`),
// while percentages, weights, ratios, and schedule dates remain fully readable.
// Zero Electron / DOM / Node-FS dependencies.

import { tShared, formatMoney as formatLocalizedMoney } from '../i18n/core'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import type {
  AccountShortfallItem,
  AccountShortfallLineItem,
  AssetClass,
  ComputedPosition,
  CurrencyCode,
  PortfolioSummary,
  StatementRemainingInfo,
  XirrResult
} from '../types/domain'
import { BPS_SCALE_BIGINT, convertMinorCurrency, formatMoney, mulDivHalfEven, toSafeNumber } from './money'

export const PRIVACY_MASK = '••••••' as const

export type ReportUpcomingObligation =
  | StatementRemainingInfo
  | AccountShortfallLineItem
  | {
      label: string
      dueDate: string
      remainingMinor: number
      currency?: CurrencyCode
      isOverdue?: boolean
    }

export interface MonthlyReportInput {
  summary: PortfolioSummary
  positions: ReadonlyArray<ComputedPosition>
  upcomingObligations: ReadonlyArray<ReportUpcomingObligation>
  accountShortfalls?: ReadonlyArray<AccountShortfallItem>
  periodLabel: string
  privacyBlur: boolean
}

function getAssetClassNames(locale: AppLocale): Record<AssetClass, string> {
  return {
    equity_cn: tShared(locale, 'backend:classMainland'),
    equity_hk: tShared(locale, 'backend:classHk'),
    equity_us: tShared(locale, 'backend:classUs'),
    equity_global: tShared(locale, 'backend:reportGlobal'),
    etf: tShared(locale, 'backend:classListedEtf'),
    mutual_fund: tShared(locale, 'backend:reportFund'),
    cash: tShared(locale, 'backend:reportCash'),
    fixed_income: tShared(locale, 'backend:reportFixed'),
    gold: tShared(locale, 'backend:reportGold'),
    crypto: tShared(locale, 'backend:reportCrypto'),
    bank_wealth: tShared(locale, 'backend:classBank'),
    real_estate: tShared(locale, 'backend:reportProperty'),
    liability: tShared(locale, 'backend:classDebt'),
    other: tShared(locale, 'backend:classOther')
  }
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function formatRatioPct(locale: AppLocale, ratio: number | null, showSign = false): string {
  if (ratio === null || !Number.isFinite(ratio)) return tShared(locale, 'backend:reportUnavailable')
  const pct = ratio * 100
  const sign = showSign && pct > 0 ? '+' : ''
  return `${sign}${pct.toFixed(2)}%`
}

function formatWeightBpsPct(weightBps: number): string {
  return `${(weightBps / 100).toFixed(2)}%`
}

function formatXirrText(locale: AppLocale, xirr: XirrResult): string {
  if (xirr.status === 'ok' && xirr.rate !== null) {
    return formatRatioPct(locale, xirr.rate, false)
  }
  switch (xirr.status) {
    case 'too_short':
      return tShared(locale, 'backend:reportTooShort')
    case 'insufficient_cashflows':
      return tShared(locale, 'backend:reportFewFlows')
    case 'missing_valuation':
      return tShared(locale, 'backend:reportMissingValuation')
    default:
      return tShared(locale, 'backend:reportXirrRoots')
  }
}

function formatReportMoney(locale: AppLocale, minor: number, currency: CurrencyCode, showSign = false): string {
  // Preserve the original Chinese Markdown format for existing reports.
  if (locale === 'zh-CN') return formatMoney(minor, currency, { showSymbol: true, showSign })
  return (showSign && minor > 0 ? '+' : '') + formatLocalizedMoney(locale, minor, currency)
}

function formatDisplayMoney(
  locale: AppLocale,
  baseMinor: number | null,
  summary: PortfolioSummary,
  privacyBlur: boolean,
  showSign = false
): string {
  if (privacyBlur) return PRIVACY_MASK
  if (baseMinor === null) return tShared(locale, 'backend:reportMissing')
  if (summary.displayCurrency !== summary.baseCurrency && summary.displayFxMissing) {
    // Invariant: NEVER fake 1:1 parity when spot display FX is missing — preserve base currency explicitly
    return tShared(locale, 'backend:reportMissingFx', { amount: formatReportMoney(locale, baseMinor, summary.baseCurrency, showSign), base: summary.baseCurrency, display: summary.displayCurrency })
  }
  const displayMinor =
    summary.displayCurrency === summary.baseCurrency
      ? baseMinor
      : convertMinorCurrency(
          baseMinor,
          summary.baseCurrency,
          summary.displayCurrency,
          summary.displayFxRateMicros
        )
  return formatReportMoney(locale, displayMinor, summary.displayCurrency, showSign)
}

function formatNativeMoney(
  locale: AppLocale,
  minor: number,
  currency: CurrencyCode,
  privacyBlur: boolean
): string {
  if (privacyBlur) return PRIVACY_MASK
  return formatReportMoney(locale, minor, currency)
}

function normalizeObligationRow(
  locale: AppLocale,
  item: ReportUpcomingObligation,
  fallbackCurrency: CurrencyCode
): { label: string; dueDate: string; remainingMinor: number; currency: CurrencyCode; isOverdue: boolean } {
  if ('statementId' in item) {
    return {
      label: tShared(locale, 'backend:reportCardStatement', { cycle: item.cycleKey }),
      dueDate: item.dueDate,
      remainingMinor: item.remainingMinor,
      currency: item.currency,
      isOverdue: item.isOverdue
    }
  }
  if ('targetId' in item) {
    return {
      label: item.label,
      dueDate: item.dueDate,
      remainingMinor: item.remainingMinor,
      currency: fallbackCurrency,
      isOverdue: item.isOverdue
    }
  }
  return {
    label: item.label,
    dueDate: item.dueDate,
    remainingMinor: item.remainingMinor,
    currency: item.currency ?? fallbackCurrency,
    isOverdue: item.isOverdue ?? false
  }
}

export function generateMonthlyMarkdownReport(input: MonthlyReportInput, locale: AppLocale = getAppLocale()): string {
  const assetClassNames = getAssetClassNames(locale)
  const { summary, positions, upcomingObligations, accountShortfalls = [], periodLabel, privacyBlur } = input
  const scopeLabel = summary.scope === 'investment' ? tShared(locale, 'backend:reportInvestments') : tShared(locale, 'backend:reportNetWorth')
  const lines: string[] = []

  lines.push(tShared(locale, 'backend:reportTitle', { period: escapeMdCell(periodLabel) }))
  lines.push('')
  lines.push(tShared(locale, 'backend:reportPeriod', { period: escapeMdCell(periodLabel) }))
  lines.push(tShared(locale, 'backend:reportDate', { date: summary.asOf }))
  lines.push(tShared(locale, 'backend:reportScope', { scopeLabel, group: escapeMdCell(summary.groupScopeKey) }))
  lines.push(tShared(locale, 'backend:reportDisplayCurrency', {
    display: summary.displayCurrency,
    base: summary.baseCurrency,
    missing: summary.displayFxMissing ? tShared(locale, 'backend:reportBaseOnly') : ''
  }))
  if (summary.missingFxCurrencies && summary.missingFxCurrencies.length > 0) {
    lines.push(
      tShared(locale, 'backend:reportMissingRates', { base: summary.baseCurrency, missing: summary.missingFxCurrencies.join(', ') })
    )
  }
  lines.push(privacyBlur ? tShared(locale, 'backend:reportPrivate') : tShared(locale, 'backend:reportPublic'))
  lines.push('')

  // Section 1: Core KPIs
  lines.push(tShared(locale, 'backend:reportMetrics'))
  lines.push('')
  lines.push(tShared(locale, 'backend:reportHeaderMetrics'))
  lines.push('| :--- | ---: |')
  lines.push(
    `| ${summary.scope === 'investment' ? tShared(locale, 'backend:reportPortfolioNav') : tShared(locale, 'backend:reportPersonalNetWorth')} | ${formatDisplayMoney(locale, summary.netWorthBaseMinor, summary, privacyBlur)} |`
  )
  lines.push(`| ${tShared(locale, 'backend:reportAssets')} | ${formatDisplayMoney(locale, summary.totalAssetsBaseMinor, summary, privacyBlur)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportLiabilities')} | ${formatDisplayMoney(locale, summary.totalLiabilitiesBaseMinor, summary, privacyBlur)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportCashAvailable')} | ${formatDisplayMoney(locale, summary.cashAvailableBaseMinor, summary, privacyBlur)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportFrozen')} | ${formatDisplayMoney(locale, summary.cashFrozenBaseMinor, summary, privacyBlur)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportCards')} | ${formatDisplayMoney(locale, summary.creditCardDebtBaseMinor, summary, privacyBlur)} |`)
  const dailyChangeCell = `${formatDisplayMoney(locale, summary.dailyChangeBaseMinor, summary, privacyBlur, true)} (${formatRatioPct(locale, summary.dailyChangeRatio, true)})`
  lines.push(`| ${tShared(locale, 'backend:reportDaily')} | ${dailyChangeCell} |`)
  lines.push(`| ${tShared(locale, 'backend:reportXirr')} | ${formatXirrText(locale, summary.xirr)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportTwr')} | ${formatRatioPct(locale, summary.twr.cumulativeTwr, true)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportDrawdown')} | ${formatRatioPct(locale, summary.twr.maxDrawdown, false)} |`)
  lines.push('')

  // Section 2: Return Attribution Identity
  lines.push(tShared(locale, 'backend:reportAttribution'))
  lines.push('')
  lines.push(tShared(locale, 'backend:reportHeaderAttribution'))
  lines.push('| :--- | ---: |')
  lines.push(`| ${tShared(locale, 'backend:reportPrice')} | ${formatDisplayMoney(locale, summary.attribution.pricePnlBaseMinor, summary, privacyBlur, true)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportFx')} | ${formatDisplayMoney(locale, summary.attribution.fxPnlBaseMinor, summary, privacyBlur, true)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportDividends')} | ${formatDisplayMoney(locale, summary.attribution.dividendBaseMinor, summary, privacyBlur, true)} |`)
  lines.push(`| ${tShared(locale, 'backend:reportFees')} | ${formatDisplayMoney(locale, -summary.attribution.uncapitalizedFeeBaseMinor, summary, privacyBlur, true)} |`)
  lines.push(`| **${tShared(locale, 'backend:reportNetPnl')}** | **${formatDisplayMoney(locale, summary.attribution.totalNetPnlBaseMinor, summary, privacyBlur, true)}** |`)
  lines.push('')

  // Section 3: Asset Class Breakdown
  lines.push(tShared(locale, 'backend:reportAllocation'))
  lines.push('')
  if (summary.assetClassBreakdown.length === 0) {
    lines.push(tShared(locale, 'backend:reportEmptyAllocation'))
  } else {
    lines.push(tShared(locale, 'backend:reportHeaderAllocation'))
    lines.push('| :--- | ---: | ---: |')
    for (const item of summary.assetClassBreakdown) {
      const label = assetClassNames[item.assetClass] ?? item.assetClass
      lines.push(
        `| ${escapeMdCell(label)} | ${formatDisplayMoney(locale, item.valueBaseMinor, summary, privacyBlur)} | ${formatWeightBpsPct(item.weightBps)} |`
      )
    }
  }
  lines.push('')

  // Section 4: Currency Exposure
  lines.push(tShared(locale, 'backend:reportExposure'))
  lines.push('')
  if (summary.currencyExposure.length === 0) {
    lines.push(tShared(locale, 'backend:reportEmptyFx'))
  } else {
    lines.push(tShared(locale, 'backend:reportHeaderExposure'))
    lines.push('| :--- | ---: | ---: |')
    for (const item of summary.currencyExposure) {
      lines.push(
        `| ${item.currency} | ${formatDisplayMoney(locale, item.valueBaseMinor, summary, privacyBlur)} | ${formatWeightBpsPct(item.weightBps)} |`
      )
    }
  }
  lines.push('')

  // Section 5: Holdings Summary
  lines.push(tShared(locale, 'backend:reportPositions'))
  lines.push('')
  if (positions.length === 0) {
    lines.push(tShared(locale, 'backend:reportEmptyPositions'))
  } else {
    const totalAssetsBigInt = BigInt(Math.max(0, summary.totalAssetsBaseMinor))
    const sortedPositions = [...positions].sort(
      (a, b) => (b.marketValueBaseMinor ?? 0) - (a.marketValueBaseMinor ?? 0)
    )
    lines.push(tShared(locale, 'backend:reportHeaderPositions'))
    lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | ---: |')
    for (const pos of sortedPositions) {
      const val = pos.marketValueBaseMinor ?? 0
      const weightBps =
        totalAssetsBigInt > 0n
          ? toSafeNumber(mulDivHalfEven(BigInt(val), BPS_SCALE_BIGINT, totalAssetsBigInt), 'posWeightBps')
          : 0
      const clsName = assetClassNames[pos.asset.assetClass] ?? pos.asset.assetClass
      lines.push(
        `| ${escapeMdCell(pos.asset.symbol)} | ${escapeMdCell(pos.asset.name)} | ${escapeMdCell(clsName)} | ${formatWeightBpsPct(weightBps)} | ${formatDisplayMoney(locale, pos.marketValueBaseMinor, summary, privacyBlur)} | ${formatDisplayMoney(locale, pos.totalNetPnlBaseMinor, summary, privacyBlur, true)} | ${formatRatioPct(locale, pos.returnRatio, true)} |`
      )
    }
  }
  lines.push('')

  // Section 6: Upcoming Obligations & Account Shortfalls
  lines.push(tShared(locale, 'backend:reportUpcoming'))
  lines.push('')
  if (accountShortfalls.length > 0) {
    lines.push(tShared(locale, 'backend:reportShortfall'))
    lines.push('')
    lines.push(tShared(locale, 'backend:reportHeaderShortfall'))
    lines.push('| :--- | :---: | ---: | ---: | ---: |')
    for (const sf of accountShortfalls) {
      lines.push(
        `| ${escapeMdCell(sf.accountId)} | ${sf.currency} | ${formatNativeMoney(locale, sf.availableCashMinor, sf.currency, privacyBlur)} | ${formatNativeMoney(locale, sf.totalDueMinor, sf.currency, privacyBlur)} | ${formatNativeMoney(locale, sf.shortfallMinor, sf.currency, privacyBlur)} |`
      )
    }
    lines.push('')
  }

  if (upcomingObligations.length === 0) {
    lines.push(tShared(locale, 'backend:reportEmptyDue'))
  } else {
    const normalized = upcomingObligations
      .map((item) => normalizeObligationRow(locale, item, summary.baseCurrency))
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))

    lines.push(tShared(locale, 'backend:reportHeaderDue'))
    lines.push('| :--- | :---: | :---: | ---: |')
    for (const ob of normalized) {
      lines.push(
        `| ${escapeMdCell(ob.label)} | ${ob.dueDate} | ${ob.isOverdue ? tShared(locale, 'backend:reportOverdue') : tShared(locale, 'backend:reportPending')} | ${formatNativeMoney(locale, ob.remainingMinor, ob.currency, privacyBlur)} |`
      )
    }
  }

  return lines.join('\n')
}
