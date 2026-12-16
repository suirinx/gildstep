import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Info, LineChart, TrendingUp } from 'lucide-react'
import { currencyMinorFactor } from '@shared/engine/money'
import type { CurrencyCode } from '@shared/types/domain'
import { formatMoney } from '../../i18n'
import { Badge } from '../common/Badge'
import {
  DEFAULT_MASKED_PLACEHOLDER,
  MaskedValue,
  maskAmountText
} from '../common/MaskedValue'

export type DcaPresetId = 'nasdaq100' | 'sp500' | 'csi300' | 'gold' | 'hstech'
export type DcaWindowYears = 1 | 2 | 3 | 5 | 10
export type DcaFrequency = 'weekly' | 'biweekly' | 'monthly'

export interface DcaBacktestPanelProps {
  privacyBlur: boolean
  baseCurrency: CurrencyCode
  initialLumpSumMinor?: number
  initialPeriodicMinor?: number
}

interface PresetCfg {
  annualDrift: number
  cycleAmp1: number
  cyclePeriod1: number
  cycleAmp2: number
  cyclePeriod2: number
  shockCenterPct: number
  shockDepth: number
}

const PRESET_IDS: readonly DcaPresetId[] = [
  'nasdaq100',
  'sp500',
  'csi300',
  'gold',
  'hstech'
]
const WINDOW_YEARS: readonly DcaWindowYears[] = [1, 2, 3, 5, 10]
const FREQUENCIES: readonly DcaFrequency[] = ['weekly', 'biweekly', 'monthly']

const PRESET_CONFIG: Record<DcaPresetId, PresetCfg> = {
  nasdaq100: {
    annualDrift: 0.165,
    cycleAmp1: 0.14,
    cyclePeriod1: 92,
    cycleAmp2: 0.06,
    cyclePeriod2: 29,
    shockCenterPct: 0.62,
    shockDepth: 0.24
  },
  sp500: {
    annualDrift: 0.118,
    cycleAmp1: 0.09,
    cyclePeriod1: 104,
    cycleAmp2: 0.04,
    cyclePeriod2: 33,
    shockCenterPct: 0.60,
    shockDepth: 0.18
  },
  csi300: {
    annualDrift: 0.048,
    cycleAmp1: 0.18,
    cyclePeriod1: 120,
    cycleAmp2: 0.07,
    cyclePeriod2: 37,
    shockCenterPct: 0.55,
    shockDepth: 0.22
  },
  gold: {
    annualDrift: 0.098,
    cycleAmp1: 0.07,
    cyclePeriod1: 110,
    cycleAmp2: 0.035,
    cyclePeriod2: 41,
    shockCenterPct: 0.45,
    shockDepth: 0.09
  },
  hstech: {
    annualDrift: 0.062,
    cycleAmp1: 0.24,
    cyclePeriod1: 88,
    cycleAmp2: 0.09,
    cyclePeriod2: 27,
    shockCenterPct: 0.52,
    shockDepth: 0.30
  }
}

interface CurvePt {
  date: string
  investedMinor: number
  valueMinor: number
}

function daysBetween(startIso: string, endIso: string): number {
  return (
    (Date.parse(`${endIso}T00:00:00Z`) - Date.parse(`${startIso}T00:00:00Z`)) /
    (24 * 60 * 60 * 1000)
  )
}

function solveClientXirrBps(
  flows: ReadonlyArray<{ date: string; amount: number }>
): number {
  if (flows.length < 2) return 0
  const baseDate = flows[0].date
  const pts = flows.map((f) => ({
    amount: f.amount,
    years: daysBetween(baseDate, f.date) / 365
  }))
  if (pts[pts.length - 1].years <= 0) return 0

  const npv = (r: number) =>
    pts.reduce((acc, p) => acc + p.amount / Math.pow(1 + r, p.years), 0)
  const dNpv = (r: number) =>
    pts.reduce(
      (acc, p) =>
        p.years === 0 ? acc : acc + (-p.years * p.amount) / Math.pow(1 + r, p.years + 1),
      0
    )

  let rate = 0.08
  for (let i = 0; i < 36; i += 1) {
    const v = npv(rate)
    if (Math.abs(v) < 1e-6) return Math.max(-9900, Math.min(100_000, Math.round(rate * 10_000)))
    const d = dNpv(rate)
    if (!Number.isFinite(d) || Math.abs(d) < 1e-10) break
    const next = rate - v / d
    if (!Number.isFinite(next) || next <= -0.99 || next > 20) break
    rate = next
  }

  let lo = -0.95
  let hi = 5.0
  let fLo = npv(lo)
  if (fLo * npv(hi) > 0) return 0
  for (let i = 0; i < 50; i += 1) {
    const mid = (lo + hi) / 2
    const fMid = npv(mid)
    if (Math.abs(fMid) < 1e-5) {
      return Math.max(-9900, Math.min(100_000, Math.round(mid * 10_000)))
    }
    if (fLo * fMid <= 0) hi = mid
    else {
      lo = mid
      fLo = fMid
    }
  }
  return Math.max(-9900, Math.min(100_000, Math.round(((lo + hi) / 2) * 10_000)))
}

function runClientDcaSimulation(
  presetId: DcaPresetId,
  years: DcaWindowYears,
  frequency: DcaFrequency,
  initialLumpSumMinor: number,
  periodicAmountMinor: number
) {
  const cfg = PRESET_CONFIG[presetId]
  const totalWeeks = years * 52
  const endMs = Date.parse('2026-12-16T00:00:00Z')
  const weekMs = 7 * 24 * 60 * 60 * 1000
  const startMs = endMs - totalWeeks * weekMs

  let shares = 0
  let invested = 0
  let installments = 0
  let lastContribDate: string | null = null
  let peakMultiple = 0
  let maxDrawdownBps = 0
  const cashFlows: Array<{ date: string; amount: number }> = []
  const curve: CurvePt[] = []

  for (let i = 0; i <= totalWeeks; i += 1) {
    const progress = totalWeeks > 0 ? i / totalWeeks : 1
    const elapsedYears = i / 52
    const trend = Math.pow(1 + cfg.annualDrift, elapsedYears)
    const wave =
      1 +
      cfg.cycleAmp1 * Math.sin((2 * Math.PI * i) / cfg.cyclePeriod1) +
      cfg.cycleAmp2 * Math.cos((2 * Math.PI * i) / cfg.cyclePeriod2)
    const shockDist = (progress - cfg.shockCenterPct) / 0.11
    const shock = 1 - cfg.shockDepth * Math.exp(-0.5 * shockDist * shockDist)
    const price = Math.max(5, Math.round(100 * trend * wave * shock * 100) / 100)
    const date = new Date(startMs + i * weekMs).toISOString().slice(0, 10)

    let contrib = 0
    if (i === 0 && initialLumpSumMinor > 0) contrib += initialLumpSumMinor
    const shouldAddPeriodic =
      periodicAmountMinor > 0 &&
      (i === 0 ||
        !lastContribDate ||
        (frequency === 'weekly' && daysBetween(lastContribDate, date) >= 6) ||
        (frequency === 'biweekly' && daysBetween(lastContribDate, date) >= 13) ||
        (frequency === 'monthly' &&
          (date.slice(0, 7) !== lastContribDate.slice(0, 7) ||
            daysBetween(lastContribDate, date) >= 28)))

    if (shouldAddPeriodic) {
      contrib += periodicAmountMinor
      installments += 1
      lastContribDate = date
    }

    if (contrib > 0) {
      shares += contrib / price
      invested += contrib
      cashFlows.push({ date, amount: -contrib })
    }

    const valueMinor = Math.round(shares * price)
    const multiple = invested > 0 ? valueMinor / invested : 1
    if (multiple > peakMultiple) peakMultiple = multiple
    const dd =
      peakMultiple > 0 && multiple < peakMultiple
        ? Math.round(((multiple - peakMultiple) / peakMultiple) * 10_000)
        : 0
    if (dd < maxDrawdownBps) maxDrawdownBps = dd

    curve.push({ date, investedMinor: invested, valueMinor })
  }

  const last = curve[curve.length - 1] ?? {
    date: '2026-12-16',
    investedMinor: 0,
    valueMinor: 0
  }
  const endingValueMinor = last.valueMinor
  const totalProfitMinor = endingValueMinor - invested
  const simpleReturnBps =
    invested > 0 ? Math.round((totalProfitMinor / invested) * 10_000) : 0
  if (endingValueMinor > 0) {
    cashFlows.push({ date: last.date, amount: endingValueMinor })
  }
  const xirrAnnualizedBps = solveClientXirrBps(cashFlows)

  return {
    totalInvestedMinor: invested,
    endingValueMinor,
    totalProfitMinor,
    simpleReturnBps,
    xirrAnnualizedBps,
    maxDrawdownBps,
    installmentCount: installments,
    curve
  }
}

function formatBps(bps: number, showSign = true): string {
  const pct = bps / 100
  return `${showSign && pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

function formatMinorForInput(minor: number, minorFactor: number): string {
  if (minorFactor <= 1) return String(Math.round(minor))
  return (minor / minorFactor).toFixed(2).replace(/\.00$/, '')
}

export function DcaBacktestPanel({
  privacyBlur,
  baseCurrency,
  initialLumpSumMinor = 1_000_000,
  initialPeriodicMinor = 200_000
}: DcaBacktestPanelProps) {
  const { t } = useTranslation('v1')
  const minorFactor = currencyMinorFactor(baseCurrency)

  const [presetId, setPresetId] = useState<DcaPresetId>('nasdaq100')
  const [years, setYears] = useState<DcaWindowYears>(5)
  const [frequency, setFrequency] = useState<DcaFrequency>('monthly')
  const [lumpSumInput, setLumpSumInput] = useState<string>(
    formatMinorForInput(initialLumpSumMinor, minorFactor)
  )
  const [periodicInput, setPeriodicInput] = useState<string>(
    formatMinorForInput(initialPeriodicMinor, minorFactor)
  )

  const lumpMinor = useMemo(() => {
    const parsed = Number(lumpSumInput)
    return Number.isFinite(parsed) && parsed >= 0
      ? Math.round(parsed * minorFactor)
      : initialLumpSumMinor
  }, [lumpSumInput, minorFactor, initialLumpSumMinor])

  const periodicMinor = useMemo(() => {
    const parsed = Number(periodicInput)
    return Number.isFinite(parsed) && parsed >= 0
      ? Math.round(parsed * minorFactor)
      : initialPeriodicMinor
  }, [periodicInput, minorFactor, initialPeriodicMinor])

  const result = useMemo(
    () => runClientDcaSimulation(presetId, years, frequency, lumpMinor, periodicMinor),
    [presetId, years, frequency, lumpMinor, periodicMinor]
  )

  const chartGeometry = useMemo(() => {
    const width = 640
    const height = 210
    const padL = 78
    const padR = 16
    const padT = 16
    const padB = 28
    const plotW = width - padL - padR
    const plotH = height - padT - padB
    const pts = result.curve
    if (pts.length === 0) {
      return {
        width,
        height,
        padL,
        padT,
        plotW,
        plotH,
        valuePath: '',
        areaPath: '',
        investedPath: '',
        maxVal: 1,
        startLabel: '',
        endLabel: ''
      }
    }

    const maxVal = Math.max(
      1,
      ...pts.map((p) => Math.max(p.valueMinor, p.investedMinor))
    )
    const xAt = (idx: number) =>
      padL + (pts.length > 1 ? (idx / (pts.length - 1)) * plotW : 0)
    const yAt = (val: number) => padT + plotH - (val / maxVal) * plotH

    const valueCoords = pts.map((p, idx) => `${xAt(idx).toFixed(1)},${yAt(p.valueMinor).toFixed(1)}`)
    const investedCoords = pts.map(
      (p, idx) => `${xAt(idx).toFixed(1)},${yAt(p.investedMinor).toFixed(1)}`
    )
    const valuePath = `M ${valueCoords.join(' L ')}`
    const investedPath = `M ${investedCoords.join(' L ')}`
    const baseY = (padT + plotH).toFixed(1)
    const areaPath = `${valuePath} L ${xAt(pts.length - 1).toFixed(1)},${baseY} L ${xAt(0).toFixed(1)},${baseY} Z`

    return {
      width,
      height,
      padL,
      padT,
      plotW,
      plotH,
      valuePath,
      areaPath,
      investedPath,
      maxVal,
      startLabel: pts[0].date,
      endLabel: pts[pts.length - 1].date
    }
  }, [result.curve])

  const presetLabel = (id: DcaPresetId): string => {
    switch (id) {
      case 'nasdaq100':
        return t('v1:wavec.dca.presetNasdaq100', { defaultValue: 'Nasdaq 100' })
      case 'sp500':
        return t('v1:wavec.dca.presetSp500', { defaultValue: 'S&P 500' })
      case 'csi300':
        return t('v1:wavec.dca.presetCsi300', { defaultValue: 'CSI 300' })
      case 'gold':
        return t('v1:wavec.dca.presetGold', { defaultValue: 'Gold' })
      case 'hstech':
        return t('v1:wavec.dca.presetHstech', { defaultValue: 'Hang Seng Tech' })
    }
  }

  const frequencyLabel = (f: DcaFrequency): string => {
    switch (f) {
      case 'weekly':
        return t('v1:wavec.dca.freqWeekly', { defaultValue: 'Weekly' })
      case 'biweekly':
        return t('v1:wavec.dca.freqBiweekly', { defaultValue: 'Biweekly' })
      case 'monthly':
        return t('v1:wavec.dca.freqMonthly', { defaultValue: 'Monthly' })
    }
  }

  const topTickLabel = maskAmountText(
    formatMoney(chartGeometry.maxVal, baseCurrency),
    privacyBlur
  )
  const midTickLabel = maskAmountText(
    formatMoney(Math.round(chartGeometry.maxVal / 2), baseCurrency),
    privacyBlur
  )
  const zeroTickLabel = maskAmountText(formatMoney(0, baseCurrency), privacyBlur)

  return (
    <section
      data-testid="dca-backtest-panel"
      className="fv-panel flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <TrendingUp size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.dca.title', { defaultValue: 'DCA Historical Backtest Simulator' })}
          </h3>
        </div>
        <Badge tone="warn">
          <Info size={11} strokeWidth={1.85} />
          <span>
            {t('v1:wavec.dca.sampleBadge', {
              defaultValue: 'Representative Historical Sample'
            })}
          </span>
        </Badge>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
        <div className="flex flex-col gap-1 lg:col-span-2">
          <label className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.benchmarkLabel', { defaultValue: 'Benchmark Preset' })}
          </label>
          <div className="fv-segmented flex-wrap">
            {PRESET_IDS.map((id) => (
              <button
                key={id}
                type="button"
                data-testid={`dca-preset-${id}`}
                aria-pressed={presetId === id}
                data-active={presetId === id}
                onClick={() => setPresetId(id)}
                className="fv-segmented-btn"
              >
                {presetLabel(id)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.windowLabel', { defaultValue: 'Horizon' })}
          </label>
          <div className="fv-segmented">
            {WINDOW_YEARS.map((y) => (
              <button
                key={y}
                type="button"
                data-testid={`dca-window-${y}y`}
                aria-pressed={years === y}
                data-active={years === y}
                onClick={() => setYears(y)}
                className="fv-segmented-btn font-mono-num"
              >
                {y}Y
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label className="text-[11px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.frequencyLabel', { defaultValue: 'Frequency' })}
          </label>
          <div className="fv-segmented">
            {FREQUENCIES.map((freq) => (
              <button
                key={freq}
                type="button"
                data-testid={`dca-freq-${freq}`}
                aria-pressed={frequency === freq}
                data-active={frequency === freq}
                onClick={() => setFrequency(freq)}
                className="fv-segmented-btn"
              >
                {frequencyLabel(freq)}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="dca-lump-sum-input"
            className="text-[11px] font-medium"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('v1:wavec.dca.lumpSumLabel', {
              defaultValue: 'Initial Lump Sum ({{currency}})',
              currency: baseCurrency
            })}
          </label>
          <input
            id="dca-lump-sum-input"
            data-testid="dca-lump-sum-input"
            type="text"
            inputMode="decimal"
            readOnly={privacyBlur}
            value={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : lumpSumInput}
            onChange={(e) => {
              if (!privacyBlur) setLumpSumInput(e.target.value)
            }}
            className="fv-input font-mono-num tabular-nums"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label
            htmlFor="dca-periodic-input"
            className="text-[11px] font-medium"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('v1:wavec.dca.periodicLabel', {
              defaultValue: 'Periodic Contribution ({{currency}})',
              currency: baseCurrency
            })}
          </label>
          <input
            id="dca-periodic-input"
            data-testid="dca-periodic-input"
            type="text"
            inputMode="decimal"
            readOnly={privacyBlur}
            value={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : periodicInput}
            onChange={(e) => {
              if (!privacyBlur) setPeriodicInput(e.target.value)
            }}
            className="fv-input font-mono-num tabular-nums"
          />
        </div>
      </div>

      <div
        data-testid="dca-kpi-strip"
        className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6"
      >
        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiInvested', { defaultValue: 'Total Invested' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            <MaskedValue
              value={formatMoney(result.totalInvestedMinor, baseCurrency)}
              forceMask={privacyBlur}
            />
          </div>
        </div>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiEndingValue', { defaultValue: 'Ending Value' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            <MaskedValue
              value={formatMoney(result.endingValueMinor, baseCurrency)}
              forceMask={privacyBlur}
            />
          </div>
        </div>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiProfit', { defaultValue: 'Total Profit' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{
              color: result.totalProfitMinor >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
            }}
          >
            <MaskedValue
              value={formatMoney(result.totalProfitMinor, baseCurrency, { showSign: true })}
              forceMask={privacyBlur}
            />
          </div>
        </div>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiSimpleReturn', { defaultValue: 'Simple Return' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{
              color: result.simpleReturnBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
            }}
          >
            {formatBps(result.simpleReturnBps)}
          </div>
        </div>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiXirr', { defaultValue: 'XIRR (Annualized)' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{
              color: result.xirrAnnualizedBps >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)'
            }}
          >
            {formatBps(result.xirrAnnualizedBps)}
          </div>
        </div>

        <div
          className="rounded-[var(--radius-sm)] border px-3 py-2"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('v1:wavec.dca.kpiMaxDrawdown', { defaultValue: 'Max Drawdown' })}
          </div>
          <div
            className="mt-0.5 font-mono-num tabular-nums text-[13.5px] font-semibold"
            style={{ color: 'var(--pnl-down)' }}
          >
            {formatBps(result.maxDrawdownBps, false)}
          </div>
        </div>
      </div>

      <div
        className="rounded-[var(--radius-sm)] border p-3"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span
            className="inline-flex items-center gap-1.5 font-medium"
            style={{ color: 'var(--ink-secondary)' }}
          >
            <LineChart size={13} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>
              {t('v1:wavec.dca.chartTitle', {
                defaultValue: 'Invested Cost vs. Portfolio Value ({{count}} installments)',
                count: String(result.installmentCount)
              })}
            </span>
          </span>
          <div className="flex items-center gap-3 text-[11px]">
            <span className="inline-flex items-center gap-1" style={{ color: 'var(--ink-secondary)' }}>
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--chart-primary)' }}
              />
              {t('v1:wavec.dca.legendValue', { defaultValue: 'Portfolio Value' })}
            </span>
            <span className="inline-flex items-center gap-1" style={{ color: 'var(--ink-muted)' }}>
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: 'var(--chart-benchmark)' }}
              />
              {t('v1:wavec.dca.legendInvested', { defaultValue: 'Total Invested' })}
            </span>
          </div>
        </div>

        <svg
          data-testid="dca-curve-svg"
          viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
          className="h-[190px] w-full"
          role="img"
          aria-label={t('v1:wavec.dca.chartAria', {
            defaultValue: 'DCA invested versus portfolio value curve'
          })}
        >
          <line
            x1={chartGeometry.padL}
            y1={chartGeometry.padT}
            x2={chartGeometry.padL + chartGeometry.plotW}
            y2={chartGeometry.padT}
            stroke="var(--border-hairline)"
            strokeDasharray="3 3"
          />
          <line
            x1={chartGeometry.padL}
            y1={chartGeometry.padT + chartGeometry.plotH / 2}
            x2={chartGeometry.padL + chartGeometry.plotW}
            y2={chartGeometry.padT + chartGeometry.plotH / 2}
            stroke="var(--border-hairline)"
            strokeDasharray="3 3"
          />
          <line
            x1={chartGeometry.padL}
            y1={chartGeometry.padT + chartGeometry.plotH}
            x2={chartGeometry.padL + chartGeometry.plotW}
            y2={chartGeometry.padT + chartGeometry.plotH}
            stroke="var(--border-strong)"
          />

          <text
            x={chartGeometry.padL - 6}
            y={chartGeometry.padT + 4}
            textAnchor="end"
            fontSize="10"
            fill="var(--ink-muted)"
          >
            {topTickLabel}
          </text>
          <text
            x={chartGeometry.padL - 6}
            y={chartGeometry.padT + chartGeometry.plotH / 2 + 4}
            textAnchor="end"
            fontSize="10"
            fill="var(--ink-muted)"
          >
            {midTickLabel}
          </text>
          <text
            x={chartGeometry.padL - 6}
            y={chartGeometry.padT + chartGeometry.plotH + 4}
            textAnchor="end"
            fontSize="10"
            fill="var(--ink-muted)"
          >
            {zeroTickLabel}
          </text>

          {chartGeometry.areaPath ? (
            <path d={chartGeometry.areaPath} fill="var(--chart-fill-top)" />
          ) : null}
          {chartGeometry.investedPath ? (
            <path
              d={chartGeometry.investedPath}
              fill="none"
              stroke="var(--chart-benchmark)"
              strokeWidth="1.75"
              strokeDasharray="4 3"
            />
          ) : null}
          {chartGeometry.valuePath ? (
            <path
              d={chartGeometry.valuePath}
              fill="none"
              stroke="var(--chart-primary)"
              strokeWidth="2.2"
            />
          ) : null}

          <text
            x={chartGeometry.padL}
            y={chartGeometry.height - 6}
            textAnchor="start"
            fontSize="10"
            fill="var(--ink-muted)"
          >
            {chartGeometry.startLabel}
          </text>
          <text
            x={chartGeometry.padL + chartGeometry.plotW}
            y={chartGeometry.height - 6}
            textAnchor="end"
            fontSize="10"
            fill="var(--ink-muted)"
          >
            {chartGeometry.endLabel}
          </text>
        </svg>
      </div>
    </section>
  )
}
