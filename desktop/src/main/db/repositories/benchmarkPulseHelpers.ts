// Pure SQLite benchmark pulse & regime-points query helpers extracted from `portfolioRepo.ts`
// (lines 7121-7229) to keep repository responsibilities cleanly decomposed with 100% behavioral parity.

import type { AppLocale } from '../../../shared/i18n/core'
import { getAppLocale } from '../../../shared/i18n/locale'
import { BPS_SCALE, mulDivHalfEven, toSafeNumber } from '../../../shared/engine/money'
import { getTodayIsoInTimezone } from '../../../shared/engine/obligations'
import type {
  BenchmarkDefinitionRecord,
  BenchmarkPointRecord,
  BenchmarkPulseItem,
  CurrencyCode
} from '../../../shared/types/domain'
import type { SqliteEngine } from '../engine'

export const MAJOR_PULSE_ORDER: readonly string[] = [
  'bm-csi300',
  'bm-hsi',
  'bm-sp500',
  'bm-ndx100',
  'bm-n225',
  'bm-kospi'
]

interface BenchmarkPointRow {
  benchmark_id: string
  point_date: string
  value_scaled: number
  currency: CurrencyCode
  source: string
  is_manual: number
  first_available_at: string
}

export interface QueryBenchmarkPulseDeps {
  engine: SqliteEngine
  listBenchmarks: (opts?: { includeInactive?: boolean }) => BenchmarkDefinitionRecord[]
  nowProvider: () => Date
  localizeBenchmark: (bm: BenchmarkDefinitionRecord, locale: AppLocale) => BenchmarkDefinitionRecord
}

export interface QueryBenchmarkPointsMapForRegimeDeps {
  listBenchmarks: (opts?: { includeInactive?: boolean }) => BenchmarkDefinitionRecord[]
  loadBenchmarkPoints: (
    benchmarkId: string,
    fromDate?: string,
    toDate?: string
  ) => BenchmarkPointRecord[]
}

function parseDateUtcDay(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!m) return null
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000)
}

export function queryBenchmarkPulse(
  deps: QueryBenchmarkPulseDeps,
  locale: AppLocale = getAppLocale()
): BenchmarkPulseItem[] {
  const priorityMap = new Map<string, number>(MAJOR_PULSE_ORDER.map((id, idx) => [id, idx]))

  const activeBenchmarks = deps.listBenchmarks({ includeInactive: false })
  const orderedBenchmarks = activeBenchmarks
    .map((bm, originalIndex) => ({
      bm,
      priority: priorityMap.get(bm.id) ?? MAJOR_PULSE_ORDER.length + originalIndex
    }))
    .sort((a, b) => a.priority - b.priority)
    .map((entry) => entry.bm)

  const countRows = deps.engine.all<{ benchmark_id: string; cnt: number }>(
    'SELECT benchmark_id, COUNT(*) AS cnt FROM benchmark_points GROUP BY benchmark_id'
  )
  const countByBenchmarkId = new Map<string, number>(
    countRows.map((row) => [row.benchmark_id, Number(row.cnt ?? 0)])
  )

  const latestTwoStmt = deps.engine.prepare(
    'SELECT * FROM benchmark_points WHERE benchmark_id = ? ORDER BY point_date DESC LIMIT 2'
  )

  const todayIso = getTodayIsoInTimezone(deps.nowProvider(), 'Asia/Shanghai')
  const todayUtcDay = parseDateUtcDay(todayIso)

  return orderedBenchmarks.map((bm) => {
    const localized = deps.localizeBenchmark(bm, locale)
    const recentRows = latestTwoStmt.all(bm.id) as unknown as BenchmarkPointRow[]
    const latest = recentRows[0] ?? null
    const prev = recentRows[1] ?? null
    const pointCount = countByBenchmarkId.get(bm.id) ?? recentRows.length

    let changeBps: number | null = null
    if (latest && prev && prev.value_scaled > 0) {
      changeBps = toSafeNumber(
        mulDivHalfEven(
          BigInt(latest.value_scaled) - BigInt(prev.value_scaled),
          BigInt(BPS_SCALE),
          BigInt(prev.value_scaled)
        ),
        'benchmarkPulse.changeBps'
      )
    }

    let isStale = false
    if (latest && todayUtcDay !== null) {
      const latestDay = parseDateUtcDay(latest.point_date)
      if (latestDay !== null && todayUtcDay - latestDay > 7) {
        isStale = true
      }
    }

    return {
      id: localized.id,
      code: localized.code,
      name: localized.name,
      symbol: localized.symbol,
      market: localized.market,
      currency: localized.currency,
      priceUnit: localized.priceUnit,
      latestDate: latest?.point_date ?? null,
      latestValueScaled: latest?.value_scaled ?? null,
      prevDate: prev?.point_date ?? null,
      prevValueScaled: prev?.value_scaled ?? null,
      changeBps,
      source: latest?.source ?? null,
      isStale,
      pointCount
    }
  })
}

export function queryBenchmarkPointsMapForRegime(
  deps: QueryBenchmarkPointsMapForRegimeDeps,
  options?: { toDate?: string; limitPerBenchmark?: number }
): Map<string, Array<{ date: string; valueScaled: number }>> {
  const map = new Map<string, Array<{ date: string; valueScaled: number }>>()
  const limit = Math.max(2, Math.min(1825, Math.trunc(options?.limitPerBenchmark ?? 200)))
  const toDate = options?.toDate
  const benchmarks = deps.listBenchmarks({ includeInactive: false })
  for (const bm of benchmarks) {
    const pts = deps.loadBenchmarkPoints(bm.id, undefined, toDate)
    if (pts.length < 2) continue
    const sliced = pts.slice(-limit).map((p) => ({
      date: p.pointDate,
      valueScaled: p.valueScaled
    }))
    map.set(bm.code, sliced)
    map.set(bm.id, sliced)
  }
  return map
}
