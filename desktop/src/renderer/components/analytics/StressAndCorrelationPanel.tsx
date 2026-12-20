import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { normalizeLocale } from '@shared/i18n/runtime'
import { formatMoney, useLedgerText, useSystemText } from '@renderer/i18n'
import { getAssetClassLabels } from '@shared/engine/riskExposure'
import { Activity, AlertTriangle, Info, RefreshCw, ShieldAlert, SlidersHorizontal } from 'lucide-react'
import type {
  CurrencyCode,
  DisplayCurrencyCode,
  StressScenarioId,
  StressShockConfig
} from '@shared/types/domain'
import { getBuiltinStressScenarios } from '@shared/engine/stressTest'
import { convertMinorCurrency } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface StressAndCorrelationPanelProps {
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
  displayFxMissing: boolean,
  showSign = false
): string {
  if (displayFxMissing || baseCurrency === requestedDisplayCurrency) {
    return formatMoney(baseMinor, baseCurrency, { showSymbol: true, showSign })
  }
  const converted = convertMinorCurrency(
    baseMinor,
    baseCurrency,
    requestedDisplayCurrency,
    displayFxMicros
  )
  return formatMoney(converted, requestedDisplayCurrency, { showSymbol: true, showSign })
}

function correlationCellColors(r: number | null): { bg: string; fg: string } {
  if (r === null) {
    return { bg: 'var(--bg-subtle)', fg: 'var(--ink-muted)' }
  }
  if (r >= 0.75) {
    return { bg: 'var(--status-danger-soft)', fg: 'var(--status-danger)' }
  }
  if (r >= 0.45) {
    return { bg: 'var(--status-warn-soft)', fg: 'var(--status-warn)' }
  }
  if (r <= -0.2) {
    return { bg: 'var(--status-ok-soft)', fg: 'var(--status-ok)' }
  }
  return { bg: 'var(--bg-surface)', fg: 'var(--ink-primary)' }
}

export function StressAndCorrelationPanel({
  baseCurrency,
  requestedDisplayCurrency,
  displayFxMicros,
  displayFxMissing
}: StressAndCorrelationPanelProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const assetLabels = getAssetClassLabels(locale)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const stressAndCorrelation = useAppStore((s) => s.stressAndCorrelation)
  const loadingStressAndCorrelation = useAppStore((s) => s.loadingStressAndCorrelation)
  const loadStressAndCorrelation = useAppStore((s) => s.loadStressAndCorrelation)

  const [scenarioId, setScenarioId] = useState<StressScenarioId>('cn_hk_selloff')
  const [customOpen, setCustomOpen] = useState(false)
  const [customCnPct, setCustomCnPct] = useState('-20')
  const [customHkPct, setCustomHkPct] = useState('-20')
  const [customUsPct, setCustomUsPct] = useState('-25')
  const [customEtfPct, setCustomEtfPct] = useState('-18')
  const [customBondPct, setCustomBondPct] = useState('-5')
  const [customGoldPct, setCustomGoldPct] = useState('8')
  const [customCryptoPct, setCustomCryptoPct] = useState('-35')
  const [customUsdFxPct, setCustomUsdFxPct] = useState('5')

  const buildCustomScenario = (): StressShockConfig => {
    const toBps = (raw: string) => {
      const n = Number.parseFloat(raw)
      return Number.isFinite(n) ? Math.max(-9500, Math.min(20000, Math.round(n * 100))) : 0
    }
    const usdFx = toBps(customUsdFxPct)
    return {
      scenarioId: 'custom',
      name: t('stress.customName'),
      description: t('stress.customDescription'),
      assetClassShockBps: {
        equity_cn: toBps(customCnPct),
        equity_hk: toBps(customHkPct),
        equity_us: toBps(customUsPct),
        etf: toBps(customEtfPct),
        mutual_fund: toBps(customEtfPct),
        fixed_income: toBps(customBondPct),
        gold: toBps(customGoldPct),
        crypto: toBps(customCryptoPct)
      },
      fxShockBpsByCurrency: {
        USD: usdFx,
        HKD: usdFx
      }
    }
  }

  useEffect(() => {
    if (scenarioId === 'custom') {
      void loadStressAndCorrelation({
        scope: viewScope,
        groupScopeKey,
        scenarioId: 'custom',
        customScenario: buildCustomScenario()
      })
    } else {
      void loadStressAndCorrelation({ scope: viewScope, groupScopeKey, scenarioId })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewScope, groupScopeKey, scenarioId, locale])

  const handleApplyCustom = () => {
    setScenarioId('custom')
    void loadStressAndCorrelation({
      scope: viewScope,
      groupScopeKey,
      scenarioId: 'custom',
      customScenario: buildCustomScenario()
    })
  }

  const fmt = (baseMinor: number, showSign = false) =>
    formatConverted(
      baseMinor,
      baseCurrency,
      requestedDisplayCurrency,
      displayFxMicros,
      displayFxMissing,
      showSign
    )

  const stress = stressAndCorrelation?.stressResult ?? null
  const corr = stressAndCorrelation?.correlation ?? null

  const cellLookup = new Map<string, { r: number | null; n: number }>()
  if (corr) {
    for (const c of corr.matrix) {
      cellLookup.set(`${c.assetAId}::${c.assetBId}`, { r: c.correlation, n: c.overlapReturns })
    }
  }

  return (
    <div className="flex flex-col gap-5">
      {/* SECTION 1: Multi-Scenario Stress Test */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldAlert size={15} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
            <span className="text-[12.5px] font-semibold">{t('stress.title')}</span>
            {loadingStressAndCorrelation ? <Badge tone="neutral">{t('stress.loading')}</Badge> : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {getBuiltinStressScenarios(locale).map((sc) => (
              <button
                key={sc.scenarioId}
                type="button"
                onClick={() => {
                  setCustomOpen(false)
                  setScenarioId(sc.scenarioId)
                }}
                className={`fv-btn !h-7 !px-2.5 !text-[11.5px] ${
                  scenarioId === sc.scenarioId ? 'fv-btn-primary' : ''
                }`}
              >
                {sc.name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setCustomOpen((v) => !v)
                setScenarioId('custom')
              }}
              className={`fv-btn !h-7 !px-2.5 !text-[11.5px] ${
                scenarioId === 'custom' ? 'fv-btn-primary' : ''
              }`}
            >
              <SlidersHorizontal size={12} strokeWidth={1.75} />
              <span>{t('stress.custom')}</span>
            </button>
          </div>
        </div>

        {customOpen || scenarioId === 'custom' ? (
          <div
            className="grid grid-cols-2 gap-2.5 rounded-[var(--radius-md)] border p-3 sm:grid-cols-4"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            {[
              [t('stress.cn'), customCnPct, setCustomCnPct],
              [t('stress.hk'), customHkPct, setCustomHkPct],
              [t('stress.us'), customUsPct, setCustomUsPct],
              [t('stress.etf'), customEtfPct, setCustomEtfPct],
              [t('stress.bonds'), customBondPct, setCustomBondPct],
              [t('stress.gold'), customGoldPct, setCustomGoldPct],
              [t('stress.crypto'), customCryptoPct, setCustomCryptoPct],
              [t('stress.exchange'), customUsdFxPct, setCustomUsdFxPct]
            ].map(([label, val, setter]) => (
              <label key={label as string} className="flex flex-col gap-1 text-[11px]">
                <span style={{ color: 'var(--ink-secondary)' }}>{label as string}</span>
                <input
                  type="number"
                  step="1"
                  value={val as string}
                  onChange={(e) => (setter as (v: string) => void)(e.target.value)}
                  className="fv-input !h-7 tabular-nums"
                />
              </label>
            ))}
            <div className="col-span-2 flex items-end justify-end sm:col-span-4">
              <button type="button" onClick={handleApplyCustom} className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]">
                <RefreshCw size={12} strokeWidth={1.75} />
                <span>{t('stress.run')}</span>
              </button>
            </div>
          </div>
        ) : null}

        {stress ? (
          <>
            <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {t('stress.assumptions', { description: systemText(stress.scenarioDescription) })}
            </p>

            {/* 4 Stress KPI Cards */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div
                className="rounded-[var(--radius-md)] border p-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('stress.worth')}
                </div>
                <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
                  <MaskedValue value={fmt(stress.shockedNetWorthBaseMinor)} />
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('stress.current')} <MaskedValue value={fmt(stress.currentNetWorthBaseMinor)} />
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
                  {t('stress.impact')}
                </div>
                <div
                  className="mt-1.5 text-[18px] font-semibold tabular-nums"
                  style={{
                    color:
                      stress.netWorthDeltaBaseMinor < 0
                        ? 'var(--pnl-down)'
                        : stress.netWorthDeltaBaseMinor > 0
                          ? 'var(--pnl-up)'
                          : 'var(--ink-primary)'
                  }}
                >
                  <MaskedValue value={fmt(stress.netWorthDeltaBaseMinor, true)} />
                </div>
                <div className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {t('stress.change', { percent: (stress.netWorthDeltaRatio * 100).toFixed(2) })}
                </div>
              </div>

              <div
                className="rounded-[var(--radius-md)] border p-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: stress.triggersCashShortfall
                    ? 'var(--status-danger-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <div className="flex items-center justify-between text-[11.5px]">
                  <span style={{ color: 'var(--ink-muted)' }}>{t('stress.buffer')}</span>
                  <Badge tone={stress.triggersCashShortfall ? 'danger' : 'ok'}>
                    {stress.triggersCashShortfall ? t('stress.shortfall') : t('stress.covered')}
                  </Badge>
                </div>
                <div className="mt-1.5 text-[18px] font-semibold tabular-nums">
                  <MaskedValue value={fmt(stress.cashBufferAfterShockBaseMinor)} />
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('stress.cash')} <MaskedValue value={fmt(stress.shockedAvailableCashBaseMinor)} /> − {t('stress.reserve')}{' '}
                  <MaskedValue value={fmt(stress.mandatoryReservedBaseMinor)} />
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
                  {t('stress.largest')}
                </div>
                <div className="mt-1.5 text-[15px] font-semibold">
                  {stress.byAssetClass[0]
                    ? assetLabels[stress.byAssetClass[0].assetClass]
                    : '--'}
                </div>
                <div className="mt-1 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                  {stress.byAssetClass[0] ? (
                    <MaskedValue value={fmt(stress.byAssetClass[0].deltaBaseMinor, true)} />
                  ) : (
                    t('stress.empty')
                  )}
                </div>
              </div>
            </div>

            {/* Top Impacted Holdings Table */}
            {stress.topImpactedHoldings.length > 0 ? (
              <div
                className="overflow-x-auto rounded-[var(--radius-md)] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <table className="fv-table w-full text-left text-[12px]">
                  <thead>
                    <tr>
                      <th>{t('stress.top')}</th>
                      <th>{t('stress.class')}</th>
                      <th className="text-right">{t('stress.price')}</th>
                      <th className="text-right">{t('stress.fx')}</th>
                      <th className="text-right">{t('stress.value')}</th>
                      <th className="text-right">{t('stress.shocked')}</th>
                      <th className="text-right">{t('stress.delta')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stress.topImpactedHoldings.map((row) => (
                      <tr key={row.assetId}>
                        <td className="font-medium">
                          {ledgerText(row.name)}{' '}
                          <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {row.symbol}
                          </span>
                        </td>
                        <td style={{ color: 'var(--ink-secondary)' }}>
                          {assetLabels[row.assetClass]}
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          {(row.appliedPriceShockBps / 100).toFixed(1)}%
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          {(row.appliedFxShockBps / 100).toFixed(1)}%
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          <MaskedValue value={fmt(row.currentValueBaseMinor)} />
                        </td>
                        <td className="text-right font-mono tabular-nums">
                          <MaskedValue value={fmt(row.shockedValueBaseMinor)} />
                        </td>
                        <td
                          className="text-right font-mono font-medium tabular-nums"
                          style={{
                            color:
                              row.deltaBaseMinor < 0
                                ? 'var(--pnl-down)'
                                : row.deltaBaseMinor > 0
                                  ? 'var(--pnl-up)'
                                  : 'var(--ink-muted)'
                          }}
                        >
                          <MaskedValue value={fmt(row.deltaBaseMinor, true)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {/* SECTION 2: Forward-Only Asset Correlation Matrix */}
      <div
        className="flex flex-col gap-3 border-t pt-4"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold">{t('stress.matrix')}</span>
            {corr?.avgPairwiseCorrelation !== null && corr?.avgPairwiseCorrelation !== undefined ? (
              <Badge
                tone={
                  corr.avgPairwiseCorrelation >= 0.65
                    ? 'danger'
                    : corr.avgPairwiseCorrelation >= 0.35
                      ? 'warn'
                      : 'ok'
                }
              >
                {t('stress.pairwise', { value: corr.avgPairwiseCorrelation.toFixed(2) })}
              </Badge>
            ) : (
              <Badge tone="neutral">{t('stress.collecting')}</Badge>
            )}
          </div>
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('stress.minimum', { total: corr?.minOverlapRequired ?? 5 })}
          </span>
        </div>

        {corr ? (
          <>
            <div
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              <Info size={13.5} strokeWidth={1.75} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
              <span>{systemText(corr.diversificationNote)}</span>
            </div>

            {corr.highCorrelationPairs.length > 0 ? (
              <div
                className="flex flex-col gap-1.5 rounded-[var(--radius-md)] border px-3 py-2.5 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle size={13.5} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
                  <span>{t('stress.high', { total: corr.highCorrelationPairs.length })}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {corr.highCorrelationPairs.slice(0, 6).map((pair) => (
                    <span
                      key={`${pair.assetAId}-${pair.assetBId}`}
                      className="rounded-[4px] border px-2 py-0.5 font-mono text-[11px]"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)'
                      }}
                    >
                      {ledgerText(pair.nameA)} × {ledgerText(pair.nameB)} · r = {pair.correlation.toFixed(2)} (n={pair.overlapReturns})
                    </span>
                  ))}
                </div>
              </div>
            ) : null}

            {corr.assets.length >= 2 ? (
              <div
                className="overflow-x-auto rounded-[var(--radius-md)] border"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <table className="w-full border-collapse text-[11px]">
                  <thead>
                    <tr style={{ backgroundColor: 'var(--bg-subtle)' }}>
                      <th
                        className="border-b px-2.5 py-2 text-left font-medium"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        {t('stress.pair')}
                      </th>
                      {corr.assets.map((a) => (
                        <th
                          key={a.assetId}
                          className="border-b border-l px-2 py-2 text-center font-mono font-medium whitespace-nowrap"
                          style={{ borderColor: 'var(--border-hairline)' }}
                          title={t('stress.observations', { name: ledgerText(a.name), total: a.observationCount })}
                        >
                          {a.symbol}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {corr.assets.map((rowAsset) => (
                      <tr key={rowAsset.assetId}>
                        <td
                          className="border-b px-2.5 py-1.5 font-medium whitespace-nowrap"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-surface)'
                          }}
                        >
                          {ledgerText(rowAsset.name)}{' '}
                          <span className="font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('stress.observed', { total: rowAsset.observationCount })}
                          </span>
                        </td>
                        {corr.assets.map((colAsset) => {
                          const cell = cellLookup.get(`${rowAsset.assetId}::${colAsset.assetId}`)
                          const isDiag = rowAsset.assetId === colAsset.assetId
                          const colors = isDiag
                            ? { bg: 'var(--bg-subtle)', fg: 'var(--ink-muted)' }
                            : correlationCellColors(cell?.r ?? null)
                          return (
                            <td
                              key={colAsset.assetId}
                              className="border-b border-l px-2 py-1.5 text-center font-mono tabular-nums"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: colors.bg,
                                color: colors.fg
                              }}
                              title={
                                cell?.r !== null && cell?.r !== undefined
                                  ? t('stress.comparison', { a: ledgerText(rowAsset.name), b: ledgerText(colAsset.name), value: cell.r.toFixed(3), total: cell.n })
                                  : t('stress.overlap', { total: cell?.n ?? 0, minimum: corr.minOverlapRequired })
                              }
                            >
                              {isDiag
                                ? '1.00'
                                : cell?.r !== null && cell?.r !== undefined
                                  ? cell.r.toFixed(2)
                                  : '--'}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('stress.required')}
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}
