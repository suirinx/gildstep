import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatNumber, normalizeLocale } from '@shared/i18n/runtime'
import { formatMoney } from '@renderer/i18n'
import { Flame, Info, RefreshCw, RotateCcw } from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import type { CurrencyCode, DisplayCurrencyCode, FirePresetId } from '@shared/types/domain'
import { DEFAULT_FIRE_SEED, FIRE_PRESETS, runFireSimulation } from '@shared/engine/fire'
import { convertMinorCurrency } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue, maskAmountText } from '../common/MaskedValue'

export interface FireSimulatorPanelProps {
  baseCurrency: CurrencyCode
  requestedDisplayCurrency: DisplayCurrencyCode
  displayFxMicros: number
  displayFxMissing: boolean
}

function formatConverted(
  baseMinor: number,
  baseCurrency: CurrencyCode,
  requestedDisplayCurrency: DisplayCurrencyCode,
  displayFxMicros: number,
  displayFxMissing: boolean
): string {
  if (displayFxMissing || baseCurrency === requestedDisplayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    requestedDisplayCurrency,
    displayFxMicros
  )
  return formatMoney(converted, requestedDisplayCurrency, { showSymbol: true })
}

function parseMajorToMinor(raw: string): number {
  const num = Number.parseFloat(raw.replace(/,/g, '').trim())
  if (!Number.isFinite(num) || num < 0) return 0
  return Math.round(num * 100)
}

function parsePctToBps(raw: string, minBps: number, maxBps: number): number {
  const num = Number.parseFloat(raw.trim())
  if (!Number.isFinite(num)) return minBps
  return Math.min(maxBps, Math.max(minBps, Math.round(num * 100)))
}

export function FireSimulatorPanel({
  baseCurrency,
  requestedDisplayCurrency,
  displayFxMicros,
  displayFxMissing
}: FireSimulatorPanelProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const overview = useAppStore((s) => s.overview)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)

  const defaultInitialMajor = Math.max(0, Math.round((overview?.netWorthBaseMinor ?? 50_000_000) / 100))

  const [presetId, setPresetId] = useState<FirePresetId>('balanced')
  const [initialWealthMajor, setInitialWealthMajor] = useState<string>(() =>
    String(defaultInitialMajor)
  )
  const [monthlyContribMajor, setMonthlyContribMajor] = useState<string>('15000')
  const [annualExpenseMajor, setAnnualExpenseMajor] = useState<string>('180000')
  const [swrPct, setSwrPct] = useState<string>('3.5')
  const [returnPct, setReturnPct] = useState<string>('7.0')
  const [volatilityPct, setVolatilityPct] = useState<string>('12.0')
  const [inflationPct, setInflationPct] = useState<string>('2.5')
  const [horizonYears, setHorizonYears] = useState<string>('20')
  const [seed, setSeed] = useState<number>(DEFAULT_FIRE_SEED)

  const applyPreset = (id: Exclude<FirePresetId, 'custom'>) => {
    const preset = FIRE_PRESETS.find((p) => p.id === id)
    if (!preset) return
    setPresetId(id)
    setReturnPct((preset.expectedAnnualReturnBps / 100).toFixed(1))
    setVolatilityPct((preset.annualVolatilityBps / 100).toFixed(1))
    setInflationPct((preset.annualInflationBps / 100).toFixed(1))
    setSwrPct((preset.safeWithdrawalRateBps / 100).toFixed(1))
  }

  const syncLiveNetWorth = () => {
    const live = Math.max(0, Math.round((overview?.netWorthBaseMinor ?? 0) / 100))
    setInitialWealthMajor(String(live))
  }

  const sim = useMemo(() => {
    const years = Math.min(50, Math.max(5, Number.parseInt(horizonYears, 10) || 20))
    return runFireSimulation({
      initialWealthMinor: parseMajorToMinor(initialWealthMajor),
      monthlyContributionMinor: parseMajorToMinor(monthlyContribMajor),
      targetAnnualExpenseMinor: parseMajorToMinor(annualExpenseMajor),
      safeWithdrawalRateBps: parsePctToBps(swrPct, 100, 1000),
      expectedAnnualReturnBps: parsePctToBps(returnPct, -500, 2500),
      annualVolatilityBps: parsePctToBps(volatilityPct, 0, 6000),
      annualInflationBps: parsePctToBps(inflationPct, 0, 1500),
      horizonYears: years,
      simulationPaths: 1000,
      seed
    })
  }, [
    annualExpenseMajor,
    horizonYears,
    inflationPct,
    initialWealthMajor,
    monthlyContribMajor,
    returnPct,
    seed,
    swrPct,
    volatilityPct
  ])

  const chartData = useMemo(
    () =>
      sim.series.map((pt) => ({
        yearLabel: t('fire.year', { year: pt.year }),
        year: pt.year,
        principal: Math.round(pt.principalMinor / 100),
        p10: Math.round(pt.p10RealMinor / 100),
        p50: Math.round(pt.p50RealMinor / 100),
        p90: Math.round(pt.p90RealMinor / 100),
        deterministicReal: Math.round(pt.deterministicRealMinor / 100)
      })),
    [sim.series, t]
  )

  const successPct = sim.successRateRatio * 100
  const successTone: BadgeTone =
    successPct >= 80 ? 'ok' : successPct >= 50 ? 'warn' : 'danger'
  const progressPct = Math.min(100, Math.max(0, sim.currentProgressRatio * 100))

  const fmt = (baseMinor: number) =>
    formatConverted(
      baseMinor,
      baseCurrency,
      requestedDisplayCurrency,
      displayFxMicros,
      displayFxMissing
    )

  return (
    <div className="flex flex-col gap-4">
      {/* Header & Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <span className="text-[12.5px] font-semibold">
            {t('fire.title')}
          </span>
          <Badge tone="neutral">{t('fire.local')}</Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {FIRE_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`fv-btn !h-7 !px-2.5 !text-[11.5px] ${
                presetId === p.id ? 'fv-btn-primary' : ''
              }`}
              title={p.description}
            >
              {p.label}
            </button>
          ))}
          <button
            type="button"
            onClick={syncLiveNetWorth}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            title={t('fire.useCurrentHint')}
          >
            <RotateCcw size={12} strokeWidth={1.75} />
            <span>{t('fire.useCurrent')}</span>
          </button>
          <button
            type="button"
            onClick={() => setSeed((s) => (s + 7919) >>> 0)}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            title={t('fire.resampleHint')}
          >
            <RefreshCw size={12} strokeWidth={1.75} />
            <span>{t('fire.resample')}</span>
          </button>
        </div>
      </div>

      {/* Parameter Grid */}
      <div
        className="grid grid-cols-2 gap-3 rounded-[var(--radius-md)] border p-3.5 md:grid-cols-4"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.initial', { currency: baseCurrency })}</span>
          <input
            type="number"
            min="0"
            step="10000"
            value={initialWealthMajor}
            onChange={(e) => setInitialWealthMajor(e.target.value)}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.monthly', { currency: baseCurrency })}</span>
          <input
            type="number"
            min="0"
            step="1000"
            value={monthlyContribMajor}
            onChange={(e) => setMonthlyContribMajor(e.target.value)}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.annual', { currency: baseCurrency })}</span>
          <input
            type="number"
            min="0"
            step="10000"
            value={annualExpenseMajor}
            onChange={(e) => setAnnualExpenseMajor(e.target.value)}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.swr')}</span>
          <input
            type="number"
            min="1"
            max="10"
            step="0.1"
            value={swrPct}
            onChange={(e) => {
              setPresetId('custom')
              setSwrPct(e.target.value)
            }}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.return')}</span>
          <input
            type="number"
            min="-5"
            max="25"
            step="0.5"
            value={returnPct}
            onChange={(e) => {
              setPresetId('custom')
              setReturnPct(e.target.value)
            }}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.volatility')}</span>
          <input
            type="number"
            min="0"
            max="60"
            step="1"
            value={volatilityPct}
            onChange={(e) => {
              setPresetId('custom')
              setVolatilityPct(e.target.value)
            }}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.inflation')}</span>
          <input
            type="number"
            min="0"
            max="15"
            step="0.2"
            value={inflationPct}
            onChange={(e) => {
              setPresetId('custom')
              setInflationPct(e.target.value)
            }}
            className="fv-input tabular-nums"
          />
        </label>
        <label className="flex flex-col gap-1 text-[11.5px]">
          <span style={{ color: 'var(--ink-secondary)' }}>{t('fire.horizon')}</span>
          <input
            type="number"
            min="5"
            max="50"
            step="1"
            value={horizonYears}
            onChange={(e) => setHorizonYears(e.target.value)}
            className="fv-input tabular-nums"
          />
        </label>
      </div>

      {/* 4 Summary KPI Cards */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div
          className="rounded-[var(--radius-md)] border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex items-center justify-between text-[11.5px]">
            <span style={{ color: 'var(--ink-muted)' }}>{t('fire.target')}</span>
            <Badge tone="neutral">{progressPct.toFixed(1)}%</Badge>
          </div>
          <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
            <MaskedValue value={fmt(sim.fireTargetRealMinor)} />
          </div>
          <div
            className="mt-2 h-1.5 w-full overflow-hidden rounded-full"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="h-full rounded-full"
              style={{ width: `${progressPct}%`, backgroundColor: 'var(--accent)' }}
            />
          </div>
        </div>

        <div
          className="rounded-[var(--radius-md)] border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('fire.medianYears')}
          </div>
          <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
            {sim.medianYearsToFire === 0
              ? t('fire.met')
              : sim.medianYearsToFire !== null
                ? t('fire.years', { years: sim.medianYearsToFire.toFixed(1) })
                : t('fire.beyondYears', { years: horizonYears })}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('fire.baseline')}
            {sim.deterministicYearsToFire === 0
              ? t('fire.met')
              : sim.deterministicYearsToFire !== null
                ? t('fire.yearsExact', { years: sim.deterministicYearsToFire.toFixed(1) })
                : t('fire.beyond')}
          </div>
        </div>

        <div
          className="rounded-[var(--radius-md)] border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="flex items-center justify-between text-[11.5px]">
            <span style={{ color: 'var(--ink-muted)' }}>{t('fire.success')}</span>
            <Badge tone={successTone}>
              {successPct >= 80 ? t('fire.high') : successPct >= 50 ? t('fire.medium') : t('fire.low')}
            </Badge>
          </div>
          <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
            {successPct.toFixed(1)}%
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('fire.p10')}
            <MaskedValue value={fmt(sim.finalP10RealMinor)} />
          </div>
        </div>

        <div
          className="rounded-[var(--radius-md)] border p-3"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('fire.p50')}
          </div>
          <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
            <MaskedValue value={fmt(sim.finalP50RealMinor)} />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('fire.principal')} <MaskedValue value={fmt(sim.totalPrincipalMinor)} /> · {t('fire.p90')}{' '}
            <MaskedValue value={fmt(sim.finalP90RealMinor)} />
          </div>
        </div>
      </div>

      {/* Monte Carlo Fan Chart */}
      <div
        className="rounded-[var(--radius-md)] border p-3.5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)'
        }}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
          <span className="font-medium">{t('fire.chart')}</span>
          <div className="flex flex-wrap items-center gap-3" style={{ color: 'var(--ink-muted)' }}>
            <span>{t('fire.median')}</span>
            <span>{t('fire.range')}</span>
            <span>{t('fire.contributions')}</span>
            <span>{t('fire.goal')}</span>
          </div>
        </div>

        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 10, right: 16, left: 8, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-hairline)" />
              <XAxis
                dataKey="yearLabel"
                tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                interval="preserveStartEnd"
              />
              <YAxis
                tick={{ fontSize: 11, fill: 'var(--ink-muted)' }}
                width={76}
                tickFormatter={(v: number) =>
                  privacyBlur
                    ? '••••'
                    : formatNumber(locale, v, { notation: 'compact', maximumFractionDigits: 1 })
                }
              />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: '6px',
                  fontSize: '12px'
                }}
                formatter={(value, name) => {
                  const rawNum = typeof value === 'number' ? value : Number(value) || 0
                  const formatted = fmt(Math.round(rawNum * 100))
                  const display = privacyBlur ? maskAmountText(formatted, true) : formatted
                  const labels: Record<string, string> = {
                    p90: t('fire.upper'),
                    p50: t('fire.middle'),
                    p10: t('fire.lower'),
                    principal: t('fire.totalInvested')
                  }
                  const key = String(name ?? '')
                  return [display, labels[key] ?? key]
                }}
              />
              <Area
                type="monotone"
                dataKey="p90"
                stroke="var(--accent)"
                strokeOpacity={0.35}
                fill="var(--accent-soft)"
                fillOpacity={0.9}
              />
              <Area
                type="monotone"
                dataKey="p10"
                stroke="var(--ink-muted)"
                strokeDasharray="3 3"
                fill="var(--bg-surface)"
                fillOpacity={0.85}
              />
              <Line
                type="monotone"
                dataKey="p50"
                stroke="var(--accent)"
                strokeWidth={2.2}
                dot={false}
              />
              <Line
                type="monotone"
                dataKey="principal"
                stroke="var(--ink-muted)"
                strokeWidth={1.5}
                strokeDasharray="4 4"
                dot={false}
              />
              {sim.fireTargetRealMinor > 0 ? (
                <ReferenceLine
                  y={Math.round(sim.fireTargetRealMinor / 100)}
                  stroke="var(--status-warn)"
                  strokeDasharray="5 4"
                  strokeWidth={1.5}
                />
              ) : null}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div
        className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-secondary)'
        }}
      >
        <Info size={13.5} strokeWidth={1.75} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
        <span>
          {t('fire.note')}
        </span>
      </div>
    </div>
  )
}
