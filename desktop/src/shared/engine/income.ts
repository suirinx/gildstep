// Pure Income Calendar, Dividend/Interest YoC & Forecast Engine (Gildstep v0.4, Schema v5).
// Strictly separates received ledger income, announced payouts, and read-only estimates.
// Forecast outputs NEVER write cash entries or inflate investable cash.
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n/core'
import type {
  AssetRecord,
  CashEntryRecord,
  ComputedPosition,
  CurrencyCode,
  DividendTaxPreset,
  HoldingYocSummary,
  IncomeAnnouncementRecord,
  IncomeCalendarEntry,
  IncomeCalendarResult,
  LedgerEventRecord,
  PositionEntryRecord
} from '../types/domain'
import {
  BPS_SCALE_BIGINT,
  FX_SCALE_BIGINT,
  calcFeeMinor,
  calcGrossMinor,
  convertMinorCurrency,
  mulDivHalfEven,
  toSafeNumber
} from './money'
import { resolveFxRateMicros, type FxRateMapInput } from './accounting'
import { collectCancelledEventIds, compareChronological } from './ledger'

export function getIncomeForecastDisclaimer(locale = getAppLocale()): string {
  return tShared(locale, 'ledger:incomeDisclaimer')
}

// Kept for callers that rely on the original Chinese constant.
export const INCOME_FORECAST_DISCLAIMER = getIncomeForecastDisclaimer('zh-CN')

export interface DividendTaxPresetInfo {
  id: DividendTaxPreset
  label: string
  taxRateBps: number | null
  marketHint: string
  disclaimer: string
}

/**
 * Forecast-only dividend withholding tax reference presets.
 * Real broker/bank statement withholding always rules the ledger.
 */
export const DIVIDEND_TAX_PRESETS: readonly DividendTaxPresetInfo[] = [
  {
    id: 'none',
    get label() { return tShared(getAppLocale(), 'ledger:incomeNoTax') },
    taxRateBps: 0,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeNoTaxHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'us_w8ben_10',
    get label() { return tShared(getAppLocale(), 'ledger:incomeTreaty') },
    taxRateBps: 1000,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeTreatyHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'us_default_30',
    get label() { return tShared(getAppLocale(), 'ledger:incomeUsDefault') },
    taxRateBps: 3000,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeUsDefaultHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'hk_connect_20',
    get label() { return tShared(getAppLocale(), 'ledger:incomeConnect') },
    taxRateBps: 2000,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeConnectHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'cn_hold_10',
    get label() { return tShared(getAppLocale(), 'ledger:incomeMedium') },
    taxRateBps: 1000,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeMediumHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'cn_hold_20',
    get label() { return tShared(getAppLocale(), 'ledger:incomeShort') },
    taxRateBps: 2000,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeShortHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  },
  {
    id: 'custom',
    get label() { return tShared(getAppLocale(), 'ledger:incomeCustom') },
    taxRateBps: null,
    get marketHint() { return tShared(getAppLocale(), 'ledger:incomeCustomHint') },
    get disclaimer() { return getIncomeForecastDisclaimer() }
  }
] as const

export function getDividendTaxPresetRateBps(
  preset: DividendTaxPreset | undefined,
  customTaxRateBps?: number
): number {
  if (!preset || preset === 'none') return 0
  if (preset === 'custom') {
    const raw = customTaxRateBps ?? 0
    return Math.max(0, Math.min(10_000, Math.trunc(raw)))
  }
  const found = DIVIDEND_TAX_PRESETS.find((p) => p.id === preset)
  return found?.taxRateBps ?? 0
}

export interface ComputeIncomeCalendarInput {
  asOfDate: string // YYYY-MM-DD
  baseCurrency: CurrencyCode
  assets: readonly AssetRecord[]
  positions: readonly ComputedPosition[]
  events: readonly LedgerEventRecord[]
  positionEntries: readonly PositionEntryRecord[]
  cashEntries: readonly CashEntryRecord[]
  announcements: readonly IncomeAnnouncementRecord[]
  fxMap: FxRateMapInput
  forecastTaxBpsByAssetId?: Readonly<Record<string, number>>
  defaultTaxPreset?: DividendTaxPreset
  customTaxRateBps?: number
}

// ---------------------------------------------------------------------------
// Date Helpers (Pure Calendar Arithmetic, Zero Timezone Drift)
// ---------------------------------------------------------------------------

function parseIsoDateParts(isoDate: string): { year: number; month: number; day: number } {
  const [yStr, mStr, dStr] = isoDate.slice(0, 10).split('-')
  return {
    year: Number.parseInt(yStr, 10),
    month: Number.parseInt(mStr, 10),
    day: Number.parseInt(dStr, 10)
  }
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function addMonthsToYearMonth(year: number, month: number, deltaMonths: number): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + deltaMonths
  const nextYear = Math.floor(zeroBased / 12)
  const nextMonth = (zeroBased % 12 + 12) % 12 + 1
  return { year: nextYear, month: nextMonth }
}

function formatMonthKey(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

function addMonthsToIsoDate(isoDate: string, deltaMonths: number): string {
  const { year, month, day } = parseIsoDateParts(isoDate)
  const target = addMonthsToYearMonth(year, month, deltaMonths)
  const clampedDay = Math.min(day, daysInMonth(target.year, target.month))
  return `${formatMonthKey(target.year, target.month)}-${String(clampedDay).padStart(2, '0')}`
}

function monthsBetween(earlierIso: string, laterIso: string): number {
  const a = parseIsoDateParts(earlierIso)
  const b = parseIsoDateParts(laterIso)
  const diff = (b.year - a.year) * 12 + (b.month - a.month) + (b.day >= a.day ? 0 : -1)
  return Math.max(0, diff)
}

function convertToBaseOrFallback(
  amountMinor: number,
  currency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxMap: FxRateMapInput
): number {
  if (amountMinor === 0) return 0
  if (currency === baseCurrency) return amountMinor
  const rate = resolveFxRateMicros(currency, baseCurrency, fxMap)
  if (rate === null) return 0
  return convertMinorCurrency(amountMinor, currency, baseCurrency, rate)
}

// ---------------------------------------------------------------------------
// Historical Quantity & Split-Adjustment Replay Helper
// ---------------------------------------------------------------------------

interface HistoricalPayoutSample {
  eventId: string
  eventDate: string
  monthKey: string
  kind: 'dividend' | 'interest'
  grossMinor: number
  taxMinor: number
  netMinor: number
  qtyAtEventScaled: bigint
  /** Cumulative split factor (scaled 1e6) applied AFTER this payout up to asOfDate */
  subsequentSplitFactorMicros: bigint
  isSpecial: boolean
}

function buildAssetHistorySnapshots(
  assetId: string,
  activeEvents: readonly LedgerEventRecord[],
  entriesByEvent: ReadonlyMap<string, PositionEntryRecord[]>,
  asOfDate: string
): {
  firstAcquiredDate: string | null
  payouts: HistoricalPayoutSample[]
} {
  let qtyScaled = 0n
  let firstAcquiredDate: string | null = null
  const payouts: HistoricalPayoutSample[] = []
  const splitsAfterStart: Array<{ index: number; ratioMicros: bigint }> = []

  for (let i = 0; i < activeEvents.length; i += 1) {
    const ev = activeEvents[i]
    if (ev.eventDate > asOfDate) break
    const entries = entriesByEvent.get(ev.id)
    if (!entries) continue

    for (const entry of entries) {
      if (entry.assetId !== assetId) continue

      switch (ev.eventType) {
        case 'BUY':
        case 'OPENING_POSITION':
        case 'LEGACY_MATCHED':
        case 'TRANSFER_EXTERNAL':
        case 'DRIP':
        case 'FUND_SUBSCRIBE_CONFIRM': {
          if (entry.quantityDeltaScaled > 0) {
            if (firstAcquiredDate === null) firstAcquiredDate = ev.eventDate
            qtyScaled += BigInt(entry.quantityDeltaScaled)
          }
          break
        }
        case 'SELL':
        case 'TRANSFER_INTERNAL': {
          const next = qtyScaled + BigInt(entry.quantityDeltaScaled)
          qtyScaled = next > 0n ? next : 0n
          if (entry.quantityDeltaScaled > 0 && firstAcquiredDate === null) {
            firstAcquiredDate = ev.eventDate
          }
          break
        }
        case 'SPLIT': {
          let ratioMicros = FX_SCALE_BIGINT
          if (entry.splitRatioMicros != null && entry.splitRatioMicros > 0) {
            ratioMicros = BigInt(entry.splitRatioMicros)
            qtyScaled = mulDivHalfEven(qtyScaled, ratioMicros, FX_SCALE_BIGINT)
          } else if (qtyScaled > 0n) {
            const nextQty = qtyScaled + BigInt(entry.quantityDeltaScaled)
            if (nextQty > 0n) {
              ratioMicros = mulDivHalfEven(nextQty, FX_SCALE_BIGINT, qtyScaled)
              qtyScaled = nextQty
            }
          }
          splitsAfterStart.push({ index: payouts.length, ratioMicros })
          break
        }
        case 'DIVIDEND':
        case 'INTEREST': {
          const grossMinor = entry.grossAmountMinor
          const taxMinor = entry.taxMinor + entry.feeMinor
          const netMinor = grossMinor - taxMinor
          const isSpecial = Boolean(ev.isSpecialDistribution || entry.isSpecialDistribution)
          payouts.push({
            eventId: ev.id,
            eventDate: ev.eventDate,
            monthKey: ev.eventDate.slice(0, 7),
            kind: ev.eventType === 'INTEREST' ? 'interest' : 'dividend',
            grossMinor,
            taxMinor,
            netMinor,
            qtyAtEventScaled: qtyScaled,
            subsequentSplitFactorMicros: FX_SCALE_BIGINT,
            isSpecial
          })
          break
        }
        default:
          break
      }
    }
  }

  // Apply subsequent splits to earlier payout samples so per-unit rates align with post-split units
  for (const sp of splitsAfterStart) {
    for (let j = 0; j < sp.index; j += 1) {
      payouts[j].subsequentSplitFactorMicros = mulDivHalfEven(
        payouts[j].subsequentSplitFactorMicros,
        sp.ratioMicros,
        FX_SCALE_BIGINT
      )
    }
  }

  return { firstAcquiredDate, payouts }
}

// ---------------------------------------------------------------------------
// Main Engine: computeIncomeCalendar
// ---------------------------------------------------------------------------

/**
 * Builds the 24-month income calendar (12 historical + 12 forward months),
 * cleanly separating `'received'`, `'announced'`, and `'estimated'` entries,
 * plus per-holding Yield on Cost (YoC) and conservative forward 12m estimates.
 *
 * Hard invariants:
 * - Special distributions (`isSpecialDistribution` / `isSpecial`) are excluded from YoC & forward estimates.
 * - Closed holdings (`quantityScaled <= 0` / zero balance) produce `forward12m* = null` and ZERO estimated entries.
 * - Forward estimates strictly scale per-unit regular payouts by current remaining quantity.
 * - Forecast entries NEVER alter cash balances or investable cash.
 */
export function computeIncomeCalendar(input: ComputeIncomeCalendarInput): IncomeCalendarResult {
  const {
    asOfDate,
    baseCurrency,
    assets,
    positions,
    events,
    positionEntries,
    cashEntries,
    announcements,
    fxMap,
    forecastTaxBpsByAssetId = {},
    defaultTaxPreset = 'none',
    customTaxRateBps
  } = input

  const asOfParts = parseIsoDateParts(asOfDate)
  const trailingStartDate = addMonthsToIsoDate(asOfDate, -12)
  const forwardEndDate = addMonthsToIsoDate(asOfDate, 12)

  // Build 24 ordered month buckets: 12 historical (ending at asOfMonth) + 12 forward
  const monthBuckets = new Map<
    string,
    {
      monthKey: string
      receivedNetBaseMinor: number
      announcedNetBaseMinor: number
      estimatedNetBaseMinor: number
    }
  >()
  const orderedMonthKeys: string[] = []
  for (let offset = -11; offset <= 12; offset += 1) {
    const ym = addMonthsToYearMonth(asOfParts.year, asOfParts.month, offset)
    const key = formatMonthKey(ym.year, ym.month)
    orderedMonthKeys.push(key)
    monthBuckets.set(key, {
      monthKey: key,
      receivedNetBaseMinor: 0,
      announcedNetBaseMinor: 0,
      estimatedNetBaseMinor: 0
    })
  }
  const firstWindowMonth = orderedMonthKeys[0]
  const lastWindowMonth = orderedMonthKeys[orderedMonthKeys.length - 1]

  const assetById = new Map<string, AssetRecord>()
  for (const a of assets) assetById.set(a.id, a)

  const posByAssetId = new Map<string, ComputedPosition>()
  for (const p of positions) posByAssetId.set(p.assetId, p)

  const { reversedEventIds, reversalEventIds } = collectCancelledEventIds(events, asOfDate)
  const activeEvents = events
    .filter((ev) => !reversedEventIds.has(ev.id) && !reversalEventIds.has(ev.id))
    .sort((a, b) => compareChronological(a.eventDate, a.seqInDay, a.id, b.eventDate, b.seqInDay, b.id))

  const entriesByEvent = new Map<string, PositionEntryRecord[]>()
  for (const pe of positionEntries) {
    const list = entriesByEvent.get(pe.eventId)
    if (list) list.push(pe)
    else entriesByEvent.set(pe.eventId, [pe])
  }

  const cashByEvent = new Map<string, CashEntryRecord[]>()
  for (const ce of cashEntries) {
    const list = cashByEvent.get(ce.eventId)
    if (list) list.push(ce)
    else cashByEvent.set(ce.eventId, [ce])
  }

  const eventById = new Map<string, LedgerEventRecord>()
  for (const ev of activeEvents) eventById.set(ev.id, ev)

  const entries: IncomeCalendarEntry[] = []
  let totalReceived12mBase = 0n
  let totalTax12mBase = 0n
  let totalForecast12mNetBase = 0n

  // Map tax adjustments by originalDividendEventId (native & base deltas) so YoC reflects actual post-adjustment tax
  const taxAdjNativeByOrigEvent = new Map<string, number>()

  // Track received (assetId:eventDate) to avoid duplicating an already-received announcement
  const receivedAssetDateSet = new Set<string>()

  // -------------------------------------------------------------------------
  // 1. Received Ledger Income (DIVIDEND, INTEREST, DIVIDEND_TAX_ADJUSTMENT)
  // -------------------------------------------------------------------------
  for (const ev of activeEvents) {
    if (ev.eventDate > asOfDate) continue
    if (
      ev.eventType !== 'DIVIDEND' &&
      ev.eventType !== 'INTEREST' &&
      ev.eventType !== 'DIVIDEND_TAX_ADJUSTMENT'
    ) {
      continue
    }

    const posList = entriesByEvent.get(ev.id) ?? []
    const cashList = cashByEvent.get(ev.id) ?? []
    const monthKey = ev.eventDate.slice(0, 7)
    const inTrailing12m = ev.eventDate > trailingStartDate && ev.eventDate <= asOfDate

    if (ev.eventType === 'DIVIDEND' || ev.eventType === 'INTEREST') {
      const kind: 'dividend' | 'interest' = ev.eventType === 'INTEREST' ? 'interest' : 'dividend'
      if (posList.length > 0) {
        for (const pe of posList) {
          const asset = assetById.get(pe.assetId)
          const grossMinor = pe.grossAmountMinor
          const taxMinor = pe.taxMinor + pe.feeMinor
          const netMinor = grossMinor - taxMinor
          const baseNetMinor = pe.baseAmountMinor
          const taxBaseMinor =
            taxMinor > 0
              ? convertMinorCurrency(taxMinor, pe.currency, baseCurrency, pe.txFxRateMicros)
              : 0
          const isSpecial = Boolean(ev.isSpecialDistribution || pe.isSpecialDistribution)
          const taxUnknown = Boolean(ev.taxUnknown || pe.taxUnknown)

          receivedAssetDateSet.add(`${pe.assetId}:${ev.eventDate}`)

          if (inTrailing12m) {
            totalReceived12mBase += BigInt(baseNetMinor)
            totalTax12mBase += BigInt(taxBaseMinor)
          }
          if (monthKey >= firstWindowMonth && monthKey <= lastWindowMonth) {
            const bucket = monthBuckets.get(monthKey)
            if (bucket) bucket.receivedNetBaseMinor += baseNetMinor
            entries.push({
              id: `${ev.id}:${pe.id}`,
              monthKey,
              eventDate: ev.eventDate,
              status: 'received',
              kind,
              assetId: pe.assetId,
              symbol: asset?.symbol ?? null,
              assetName: asset?.name ?? pe.assetId,
              currency: pe.currency,
              grossMinor,
              taxMinor,
              netMinor,
              baseNetMinor,
              isSpecial,
              taxUnknown,
              note: ev.note
            })
          }
        }
      } else if (cashList.length > 0) {
        // Standalone cash-account interest
        for (const ce of cashList) {
          const netMinor = ce.amountDeltaMinor
          const baseNetMinor = ce.baseAmountMinor
          if (inTrailing12m) {
            totalReceived12mBase += BigInt(baseNetMinor)
          }
          if (monthKey >= firstWindowMonth && monthKey <= lastWindowMonth) {
            const bucket = monthBuckets.get(monthKey)
            if (bucket) bucket.receivedNetBaseMinor += baseNetMinor
            entries.push({
              id: `${ev.id}:${ce.id}`,
              monthKey,
              eventDate: ev.eventDate,
              status: 'received',
              kind,
              assetId: null,
              symbol: null,
              assetName: tShared(getAppLocale(), 'ledger:incomeInterest'),
              currency: ce.currency,
              grossMinor: netMinor,
              taxMinor: 0,
              netMinor,
              baseNetMinor,
              isSpecial: Boolean(ev.isSpecialDistribution),
              taxUnknown: Boolean(ev.taxUnknown),
              note: ev.note
            })
          }
        }
      }
      continue
    }

    // DIVIDEND_TAX_ADJUSTMENT
    if (ev.eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
      const pe = posList[0] ?? null
      const ce = cashList[0] ?? null
      const taxDeltaMinor = pe
        ? pe.taxMinor + pe.feeMinor
        : ce
          ? -ce.amountDeltaMinor
          : 0
      const netDeltaMinor = -taxDeltaMinor
      const baseNetMinor = pe ? pe.baseAmountMinor : (ce?.baseAmountMinor ?? 0)
      const taxBaseDeltaMinor = -baseNetMinor
      const currency = pe?.currency ?? ce?.currency ?? baseCurrency
      const asset = pe ? assetById.get(pe.assetId) : undefined

      if (ev.relatedEventId) {
        taxAdjNativeByOrigEvent.set(
          ev.relatedEventId,
          (taxAdjNativeByOrigEvent.get(ev.relatedEventId) ?? 0) + taxDeltaMinor
        )
      }

      if (inTrailing12m) {
        totalReceived12mBase += BigInt(baseNetMinor)
        totalTax12mBase += BigInt(taxBaseDeltaMinor)
      }
      if (monthKey >= firstWindowMonth && monthKey <= lastWindowMonth) {
        const bucket = monthBuckets.get(monthKey)
        if (bucket) bucket.receivedNetBaseMinor += baseNetMinor
        entries.push({
          id: ev.id,
          monthKey,
          eventDate: ev.eventDate,
          status: 'received',
          kind: 'tax_adjustment',
          assetId: pe?.assetId ?? null,
          symbol: asset?.symbol ?? null,
          assetName: asset?.name ?? tShared(getAppLocale(), 'ledger:incomeTaxAdjustment'),
          currency,
          grossMinor: 0,
          taxMinor: taxDeltaMinor,
          netMinor: netDeltaMinor,
          baseNetMinor,
          isSpecial: false,
          taxUnknown: false,
          note: ev.note
        })
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Per-Holding YoC & Forward 12m Regular Estimate + Announced Deduplication
  // -------------------------------------------------------------------------
  const defaultTaxRateBps = getDividendTaxPresetRateBps(defaultTaxPreset, customTaxRateBps)

  // First determine effective forecast tax rate per asset (override > TTM historical effective rate > default preset)
  const assetTaxRateBps = new Map<string, number>()
  const assetHistoryMap = new Map<
    string,
    { firstAcquiredDate: string | null; payouts: HistoricalPayoutSample[] }
  >()

  for (const asset of assets) {
    const hist = buildAssetHistorySnapshots(asset.id, activeEvents, entriesByEvent, asOfDate)
    assetHistoryMap.set(asset.id, hist)

    if (forecastTaxBpsByAssetId[asset.id] !== undefined) {
      assetTaxRateBps.set(
        asset.id,
        Math.max(0, Math.min(10_000, Math.trunc(forecastTaxBpsByAssetId[asset.id])))
      )
      continue
    }

    let histGross = 0n
    let histTax = 0n
    for (const sample of hist.payouts) {
      if (sample.eventDate <= trailingStartDate || sample.eventDate > asOfDate) continue
      if (sample.isSpecial) continue
      const adjTax = taxAdjNativeByOrigEvent.get(sample.eventId) ?? 0
      histGross += BigInt(sample.grossMinor)
      histTax += BigInt(Math.max(0, sample.taxMinor + adjTax))
    }
    if (histGross > 0n && histTax > 0n) {
      const rate = toSafeNumber(mulDivHalfEven(histTax, BPS_SCALE_BIGINT, histGross), 'histTaxRateBps')
      assetTaxRateBps.set(asset.id, Math.max(0, Math.min(10_000, rate)))
    } else {
      assetTaxRateBps.set(asset.id, defaultTaxRateBps)
    }
  }

  // Process Announced Payouts (`status: 'announced'`)
  const announcedRegularAssetMonths = new Set<string>()
  for (const ann of announcements) {
    if (ann.payDate < asOfDate || ann.payDate > forwardEndDate) continue
    if (receivedAssetDateSet.has(`${ann.assetId}:${ann.payDate}`)) continue

    const asset = assetById.get(ann.assetId)
    const pos = posByAssetId.get(ann.assetId)
    const currentQty = pos?.quantityScaled ?? 0

    // Skip announcements for closed positions unless already held past ex-date
    const entitledBeforeClose = ann.exDate !== null && ann.exDate <= asOfDate
    if (pos && asset?.trackingMode === 'ledger' && currentQty <= 0 && !entitledBeforeClose) {
      continue
    }

    const grossMinor =
      ann.perUnitGrossScaled != null && ann.perUnitGrossScaled > 0 && currentQty > 0
        ? calcGrossMinor(currentQty, ann.perUnitGrossScaled, ann.currency)
        : ann.estimatedTotalGrossMinor
    if (grossMinor <= 0) continue

    const taxRateBps = assetTaxRateBps.get(ann.assetId) ?? defaultTaxRateBps
    const taxMinor = calcFeeMinor(grossMinor, taxRateBps)
    const netMinor = grossMinor - taxMinor
    const baseNetMinor = convertToBaseOrFallback(netMinor, ann.currency, baseCurrency, fxMap)
    const monthKey = ann.payDate.slice(0, 7)

    if (!ann.isSpecial) {
      announcedRegularAssetMonths.add(`${ann.assetId}:${monthKey}`)
    }

    const bucket = monthBuckets.get(monthKey)
    if (bucket) {
      bucket.announcedNetBaseMinor += baseNetMinor
    }
    totalForecast12mNetBase += BigInt(baseNetMinor)

    entries.push({
      id: `ann:${ann.id}`,
      monthKey,
      eventDate: ann.payDate,
      status: 'announced',
      kind: ann.kind,
      assetId: ann.assetId,
      symbol: asset?.symbol ?? null,
      assetName: asset?.name ?? ann.assetId,
      currency: ann.currency,
      grossMinor,
      taxMinor,
      netMinor,
      baseNetMinor,
      isSpecial: ann.isSpecial,
      taxUnknown: false,
      note: ann.note
    })
  }

  // Compute YoC Summaries & Forward `'estimated'` Calendar Entries
  const yocSummaries: HoldingYocSummary[] = []
  const processedAssetIds = new Set<string>()

  for (const asset of assets) {
    processedAssetIds.add(asset.id)
    const pos = posByAssetId.get(asset.id)
    const hist = assetHistoryMap.get(asset.id) ?? { firstAcquiredDate: null, payouts: [] }

    const ttmRegularSamples = hist.payouts.filter(
      (s) => !s.isSpecial && s.eventDate > trailingStartDate && s.eventDate <= asOfDate
    )

    const isClosed =
      !pos ||
      (asset.trackingMode === 'ledger'
        ? pos.quantityScaled <= 0
        : (pos.marketValueMinor ?? 0) <= 0)

    // Skip assets with neither open position nor TTM regular payouts
    if (isClosed && ttmRegularSamples.length === 0) continue

    let ttmRegularGross = 0n
    let ttmRegularNet = 0n
    for (const s of ttmRegularSamples) {
      const adjTax = taxAdjNativeByOrigEvent.get(s.eventId) ?? 0
      const effectiveTax = s.taxMinor + adjTax
      ttmRegularGross += BigInt(s.grossMinor)
      ttmRegularNet += BigInt(s.grossMinor - effectiveTax)
    }

    const earliestDate = hist.firstAcquiredDate ?? (hist.payouts[0]?.eventDate ?? null)
    const coverageMonths = earliestDate ? monthsBetween(earliestDate, asOfDate) : 0

    if (isClosed) {
      yocSummaries.push({
        assetId: asset.id,
        symbol: asset.symbol,
        assetName: asset.name,
        currency: asset.currency,
        currentCostBasisMinor: 0,
        ttmRegularGrossMinor: toSafeNumber(ttmRegularGross, 'ttmRegularGross'),
        ttmRegularNetMinor: toSafeNumber(ttmRegularNet, 'ttmRegularNet'),
        yocGrossBps: null,
        yocNetBps: null,
        forward12mGrossMinor: null,
        forward12mNetMinor: null,
        confidence: 'none',
        confidenceReason: tShared(getAppLocale(), 'ledger:incomeClosed'),
        coverageMonths
      })
      continue
    }

    const currentCostBasisMinor = pos.costBasisMinor
    const yocGrossBps =
      currentCostBasisMinor > 0 && ttmRegularGross > 0n
        ? toSafeNumber(
            mulDivHalfEven(ttmRegularGross, BPS_SCALE_BIGINT, BigInt(currentCostBasisMinor)),
            'yocGrossBps'
          )
        : currentCostBasisMinor > 0
          ? 0
          : null
    const yocNetBps =
      currentCostBasisMinor > 0 && ttmRegularNet > 0n
        ? toSafeNumber(
            mulDivHalfEven(ttmRegularNet, BPS_SCALE_BIGINT, BigInt(currentCostBasisMinor)),
            'yocNetBps'
          )
        : currentCostBasisMinor > 0
          ? 0
          : null

    if (ttmRegularSamples.length === 0) {
      yocSummaries.push({
        assetId: asset.id,
        symbol: asset.symbol,
        assetName: asset.name,
        currency: asset.currency,
        currentCostBasisMinor,
        ttmRegularGrossMinor: 0,
        ttmRegularNetMinor: 0,
        yocGrossBps,
        yocNetBps,
        forward12mGrossMinor: null,
        forward12mNetMinor: null,
        confidence: 'none',
        confidenceReason: tShared(getAppLocale(), 'ledger:incomeNoDividends'),
        coverageMonths
      })
      continue
    }

    // Forward 12m estimate strictly as sum(regularPerUnitPayout_i * currentRemainingQty)
    const taxRateBps = assetTaxRateBps.get(asset.id) ?? defaultTaxRateBps
    const currentQtyBig = BigInt(pos.quantityScaled)
    let forwardGrossTotal = 0n
    let forwardNetTotal = 0n
    let validProjectedCount = 0

    for (const s of ttmRegularSamples) {
      let projectedGrossMinor: number
      if (asset.trackingMode === 'ledger') {
        if (s.qtyAtEventScaled <= 0n || currentQtyBig <= 0n) continue
        // Split-adjusted effective historical qty = qtyAtEvent * subsequentSplitFactor / 1e6
        const splitAdjustedHistQty = mulDivHalfEven(
          s.qtyAtEventScaled,
          s.subsequentSplitFactorMicros,
          FX_SCALE_BIGINT
        )
        if (splitAdjustedHistQty <= 0n) continue
        projectedGrossMinor = toSafeNumber(
          mulDivHalfEven(BigInt(s.grossMinor), currentQtyBig, splitAdjustedHistQty),
          'projectedGrossMinor'
        )
      } else {
        projectedGrossMinor = s.grossMinor
      }

      if (projectedGrossMinor <= 0) continue
      validProjectedCount += 1

      const projectedTaxMinor = calcFeeMinor(projectedGrossMinor, taxRateBps)
      const projectedNetMinor = projectedGrossMinor - projectedTaxMinor
      forwardGrossTotal += BigInt(projectedGrossMinor)
      forwardNetTotal += BigInt(projectedNetMinor)

      // Project into forward calendar (+12 months), skipping months already covered by an announcement
      const projectedDate = addMonthsToIsoDate(s.eventDate, 12)
      if (projectedDate > asOfDate && projectedDate <= forwardEndDate) {
        const projectedMonthKey = projectedDate.slice(0, 7)
        if (!announcedRegularAssetMonths.has(`${asset.id}:${projectedMonthKey}`)) {
          const baseNetMinor = convertToBaseOrFallback(
            projectedNetMinor,
            asset.currency,
            baseCurrency,
            fxMap
          )
          const bucket = monthBuckets.get(projectedMonthKey)
          if (bucket) {
            bucket.estimatedNetBaseMinor += baseNetMinor
          }
          totalForecast12mNetBase += BigInt(baseNetMinor)
          entries.push({
            id: `est:${asset.id}:${s.eventId}`,
            monthKey: projectedMonthKey,
            eventDate: projectedDate,
            status: 'estimated',
            kind: s.kind,
            assetId: asset.id,
            symbol: asset.symbol,
            assetName: asset.name,
            currency: asset.currency,
            grossMinor: projectedGrossMinor,
            taxMinor: projectedTaxMinor,
            netMinor: projectedNetMinor,
            baseNetMinor,
            isSpecial: false,
            taxUnknown: false,
            note: tShared(getAppLocale(), 'ledger:incomeProjected')
          })
        }
      }
    }

    let confidence: HoldingYocSummary['confidence']
    let confidenceReason: string
    if (validProjectedCount === 0) {
      confidence = 'none'
      confidenceReason = tShared(getAppLocale(), 'ledger:incomeMissingQuantity')
    } else if (coverageMonths >= 11 && validProjectedCount >= 2) {
      confidence = 'high'
      confidenceReason = tShared(getAppLocale(), 'ledger:incomeRegular', {
        payments: validProjectedCount,
        months: coverageMonths
      })
    } else if (coverageMonths >= 11) {
      confidence = 'medium'
      confidenceReason = tShared(getAppLocale(), 'ledger:incomeAnnual', {
        payments: validProjectedCount,
        months: coverageMonths
      })
    } else {
      confidence = 'low'
      confidenceReason = tShared(getAppLocale(), 'ledger:incomeLowConfidence', { months: coverageMonths })
    }

    yocSummaries.push({
      assetId: asset.id,
      symbol: asset.symbol,
      assetName: asset.name,
      currency: asset.currency,
      currentCostBasisMinor,
      ttmRegularGrossMinor: toSafeNumber(ttmRegularGross, 'ttmRegularGross'),
      ttmRegularNetMinor: toSafeNumber(ttmRegularNet, 'ttmRegularNet'),
      yocGrossBps,
      yocNetBps,
      forward12mGrossMinor:
        validProjectedCount > 0 ? toSafeNumber(forwardGrossTotal, 'forward12mGross') : null,
      forward12mNetMinor:
        validProjectedCount > 0 ? toSafeNumber(forwardNetTotal, 'forward12mNet') : null,
      confidence,
      confidenceReason,
      coverageMonths
    })
  }

  entries.sort((a, b) => {
    if (a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? -1 : 1
    return a.id.localeCompare(b.id)
  })

  yocSummaries.sort((a, b) => (b.forward12mNetMinor ?? -1) - (a.forward12mNetMinor ?? -1))

  return {
    asOfDate,
    months: orderedMonthKeys.map((k) => monthBuckets.get(k)!),
    entries,
    yocSummaries,
    totalReceived12mBaseMinor: toSafeNumber(totalReceived12mBase, 'totalReceived12mBaseMinor'),
    totalTax12mBaseMinor: toSafeNumber(totalTax12mBase, 'totalTax12mBaseMinor'),
    totalForecast12mNetBaseMinor: toSafeNumber(totalForecast12mNetBase, 'totalForecast12mNetBaseMinor'),
    forecastDisclaimer: getIncomeForecastDisclaimer()
  }
}
