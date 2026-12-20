import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Layers,
  Play,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal
} from 'lucide-react'
import {
  type CurrencyCode,
  type Market,
  type PreTradeActionKind,
  type PreTradeImpactResult,
  type RiskFlagStatus,
  type ViewScope
} from '@shared/types/domain'
import { toMinorUnits } from '@shared/engine/money'
import { getAssetClassLabels, getMarketLabels } from '@shared/engine/riskExposure'
import {
  formatMoney,
  formatPercent,
  formatPrice,
  formatQuantity,
  type AppLocale
} from '@shared/i18n/runtime'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

export interface PreTradeSimulatorPanelProps {
  symbol: string
  market: Market
  assetId?: string | null
  currency: CurrencyCode
  defaultPriceScaled?: number | null
  defaultQuantityScaled?: number | null
  /** Optional initial overrides (primarily for tests) */
  initialAction?: PreTradeActionKind
  initialAmountDraft?: string
  initialTranches?: number
  /** Optional pre-bound result fingerprint override (primarily for tests) */
  initialResultFingerprint?: string | null
}

export interface PreTradeFingerprintInput {
  symbol: string
  market: Market
  action: PreTradeActionKind
  amountMinor: number | null
  quantityScaled?: number | null
  unitPriceScaled?: number | null
  currency: CurrencyCode
  tranches: number
  scope: ViewScope
  groupScopeKey: string
}

export function computePreTradeInputFingerprint(input: PreTradeFingerprintInput): string {
  return JSON.stringify([
    input.symbol.trim().toUpperCase(),
    input.market,
    input.action,
    input.amountMinor ?? null,
    input.quantityScaled ?? null,
    input.unitPriceScaled ?? null,
    input.currency,
    input.tranches,
    input.scope,
    input.groupScopeKey
  ])
}

function parsePlannedAmountMinor(raw: string, currency: CurrencyCode): number | null {
  const cleaned = raw.replace(/,/g, '').trim()
  if (!cleaned) return null
  try {
    const minor = toMinorUnits(cleaned, currency)
    return Number.isSafeInteger(minor) && minor > 0 ? minor : null
  } catch {
    return null
  }
}

const TRANCHE_OPTIONS = [1, 2, 3, 4, 5] as const

function formatBpsPct(locale: AppLocale, bps: number, showSign = false): string {
  const absFormatted = formatPercent(locale, Math.abs(bps) / 10_000, 2)
  if (bps < 0) return `-${absFormatted}`
  if (showSign && bps > 0) return `+${absFormatted}`
  return absFormatted
}

function formatSignedMoney(locale: AppLocale, minor: number, currency: CurrencyCode): string {
  const formatted = formatMoney(locale, Math.abs(minor), currency)
  if (minor > 0) return `+${formatted}`
  if (minor < 0) return `-${formatted}`
  return formatted
}

function verdictMeta(verdict: PreTradeImpactResult['overallVerdict']): {
  tone: BadgeTone
  bg: string
  border: string
  color: string
  icon: typeof CheckCircle2
} {
  if (verdict === 'blocked_recommended') {
    return {
      tone: 'danger',
      bg: 'var(--status-danger-soft)',
      border: 'var(--status-danger-border)',
      color: 'var(--status-danger)',
      icon: ShieldAlert
    }
  }
  if (verdict === 'caution') {
    return {
      tone: 'warn',
      bg: 'var(--status-warn-soft)',
      border: 'var(--status-warn-border)',
      color: 'var(--status-warn)',
      icon: AlertTriangle
    }
  }
  return {
    tone: 'ok',
    bg: 'var(--status-ok-soft)',
    border: 'var(--status-ok-border)',
    color: 'var(--status-ok)',
    icon: CheckCircle2
  }
}

function riskStatusTone(status: RiskFlagStatus): BadgeTone {
  if (status === 'alert') return 'danger'
  if (status === 'warning') return 'warn'
  if (status === 'normal') return 'ok'
  return 'neutral'
}

export function PreTradeSimulatorPanel({
  symbol,
  market,
  assetId,
  currency,
  defaultPriceScaled,
  defaultQuantityScaled,
  initialAction,
  initialAmountDraft,
  initialTranches,
  initialResultFingerprint
}: PreTradeSimulatorPanelProps) {
  const { t } = useTranslation('entryDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const preTradeImpact = useAppStore((s) => s.preTradeImpact)
  const simulatingPreTrade = useAppStore((s) => s.simulatingPreTrade)
  const simulatePreTradeImpact = useAppStore((s) => s.simulatePreTradeImpact)
  const openTransactionWithPrefill = useAppStore((s) => s.openTransactionWithPrefill)
  const closeInstrumentDossier = useAppStore((s) => s.closeInstrumentDossier)
  const clearPreTradeImpact = useAppStore((s) => s.clearPreTradeImpact)
  const ledgerText = useLedgerText()

  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])
  const assetClassLabels = useMemo(() => getAssetClassLabels(locale), [locale])

  const [action, setAction] = useState<PreTradeActionKind>(initialAction ?? 'buy')
  const [amountDraft, setAmountDraft] = useState(initialAmountDraft ?? '10000')
  const [tranches, setTranches] = useState<number>(initialTranches ?? 3)
  const [formError, setFormError] = useState<string | null>(null)

  const parsedAmountMinor = useMemo(
    () => parsePlannedAmountMinor(amountDraft, currency),
    [amountDraft, currency]
  )

  const inputFingerprint = useMemo(
    () =>
      computePreTradeInputFingerprint({
        symbol,
        market,
        action,
        amountMinor: parsedAmountMinor,
        quantityScaled: defaultQuantityScaled ?? null,
        unitPriceScaled: defaultPriceScaled ?? null,
        currency,
        tranches,
        scope: viewScope,
        groupScopeKey
      }),
    [
      action,
      currency,
      defaultPriceScaled,
      defaultQuantityScaled,
      groupScopeKey,
      market,
      parsedAmountMinor,
      symbol,
      tranches,
      viewScope
    ]
  )

  const [resultFingerprint, setResultFingerprint] = useState<string | null>(() => {
    if (initialResultFingerprint !== undefined) return initialResultFingerprint
    if (!preTradeImpact || !symbol) return null
    if (preTradeImpact.symbol.toUpperCase() !== symbol.toUpperCase()) return null
    if (preTradeImpact.market !== market) return null
    if (preTradeImpact.currency !== currency) return null
    if (preTradeImpact.action !== (initialAction ?? 'buy')) return null
    if (initialAmountDraft !== undefined) {
      const initMinor = parsePlannedAmountMinor(initialAmountDraft, currency)
      if (initMinor !== preTradeImpact.plannedAmountMinor) return null
    }
    if (
      initialTranches !== undefined &&
      preTradeImpact.technicalGuardrail.recommendedTranches.length > 0 &&
      initialTranches !== preTradeImpact.technicalGuardrail.recommendedTranches.length
    ) {
      return null
    }
    return inputFingerprint
  })

  const impact = useMemo(() => {
    if (!preTradeImpact || !symbol) return null
    if (preTradeImpact.symbol.toUpperCase() !== symbol.toUpperCase()) return null
    if (preTradeImpact.market !== market) return null
    if (preTradeImpact.currency !== currency) return null
    if (preTradeImpact.action !== action) return null
    if (!resultFingerprint || resultFingerprint !== inputFingerprint) return null
    return preTradeImpact
  }, [action, currency, inputFingerprint, market, preTradeImpact, resultFingerprint, symbol])

  const riskFlagTitle = (flagId: string): string => {
    switch (flagId) {
      case 'single_concentration':
        return t('backend:riskSingle')
      case 'category_concentration':
        return t('backend:riskClass')
      case 'drawdown':
        return t('backend:riskDrawdown')
      case 'stop_loss_or_target':
        return t('backend:riskStopTarget')
      case 'defensive_ai_signal':
        return t('backend:riskDefensive')
      case 'price_fx_quality':
        return t('backend:riskData')
      default:
        return flagId
    }
  }

  const riskStatusLabel = (status: RiskFlagStatus): string => {
    switch (status) {
      case 'alert':
        return t('overview:risk.alert')
      case 'warning':
        return t('overview:risk.warning')
      case 'normal':
        return t('overview:risk.normal')
      default:
        return t('overview:risk.unavailable')
    }
  }

  const handleRunSimulation = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    let plannedAmountMinor = 0
    try {
      plannedAmountMinor = toMinorUnits(amountDraft.replace(/,/g, '').trim(), currency)
    } catch {
      setFormError(t('trade.invalidField', { field: t('trade.field.amount') }))
      return
    }
    if (!Number.isSafeInteger(plannedAmountMinor) || plannedAmountMinor <= 0) {
      setFormError(t('trade.invalidField', { field: t('trade.field.amount') }))
      return
    }

    const runFingerprint = computePreTradeInputFingerprint({
      symbol,
      market,
      action,
      amountMinor: plannedAmountMinor,
      quantityScaled: defaultQuantityScaled ?? null,
      unitPriceScaled: defaultPriceScaled ?? null,
      currency,
      tranches,
      scope: viewScope,
      groupScopeKey
    })

    const res = await simulatePreTradeImpact({
      symbol,
      market,
      assetId: assetId ?? undefined,
      action,
      plannedAmountMinor,
      unitPriceScaled: defaultPriceScaled ?? undefined,
      currency,
      tranches,
      scope: viewScope,
      groupScopeKey
    })
    if (res?.ok) {
      setResultFingerprint(runFingerprint)
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      setFormError(ipcErrorText(res.error, locale))
    }
  }

  const handleCarryToTrade = () => {
    if (!impact || resultFingerprint !== inputFingerprint) return
    const targetEventType = impact.action === 'buy' ? 'BUY' : 'SELL'
    const prefillPrice = impact.estimatedUnitPriceScaled ?? undefined
    closeInstrumentDossier()
    clearPreTradeImpact()
    openTransactionWithPrefill({
      symbol: impact.symbol,
      market: impact.market,
      assetId: assetId ?? undefined,
      currency: impact.currency,
      eventType: targetEventType,
      unitPriceScaled: prefillPrice
    })
  }

  const verdictStyle = impact ? verdictMeta(impact.overallVerdict) : null
  const VerdictIcon = verdictStyle?.icon ?? CheckCircle2

  return (
    <div className="flex flex-col gap-4" data-testid="pretrade-simulator-panel">
      {/* Controls & Input Bar */}
      <section className="fv-panel overflow-hidden !p-0">
        <div
          className="border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-1.5">
            <SlidersHorizontal size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('dossier.tabPreTrade')}
            </span>
          </div>
          <p className="mt-1 mb-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {t('dossier.preTradeDesc')}
          </p>
        </div>

        <form onSubmit={(e) => void handleRunSimulation(e)} className="space-y-3 p-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
            {/* BUY / SELL Segmented Toggle */}
            <div className="md:col-span-4">
              <div
                role="group"
                aria-label={t('dossier.tabPreTrade')}
                className="grid grid-cols-2 rounded-[6px] border p-0.5"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <button
                  type="button"
                  data-pretrade-action="buy"
                  aria-pressed={action === 'buy'}
                  onClick={() => setAction('buy')}
                  className="h-7 rounded-[4px] px-2 text-[12px] font-medium transition-colors"
                  style={{
                    backgroundColor: action === 'buy' ? 'var(--bg-surface)' : 'transparent',
                    color: action === 'buy' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    boxShadow: action === 'buy' ? 'var(--shadow-sm)' : 'none'
                  }}
                >
                  {t('dossier.preTradeActionBuy')}
                </button>
                <button
                  type="button"
                  data-pretrade-action="sell"
                  aria-pressed={action === 'sell'}
                  onClick={() => setAction('sell')}
                  className="h-7 rounded-[4px] px-2 text-[12px] font-medium transition-colors"
                  style={{
                    backgroundColor: action === 'sell' ? 'var(--bg-surface)' : 'transparent',
                    color: action === 'sell' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    boxShadow: action === 'sell' ? 'var(--shadow-sm)' : 'none'
                  }}
                >
                  {t('dossier.preTradeActionSell')}
                </button>
              </div>
            </div>

            {/* Planned Amount Input (Privacy-Blur Masked) */}
            <div className="md:col-span-4">
              <MaskedNumberInput
                label={t('dossier.preTradeAmountLabel', { currency })}
                prefix={currency}
                value={amountDraft}
                onChange={setAmountDraft}
                placeholder="10000"
                required
              />
            </div>

            {/* Tranches Selector (1..5) */}
            <div className="flex flex-col gap-1 md:col-span-2">
              <label
                htmlFor="pretrade-tranches"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('dossier.preTradeTranches')}
              </label>
              <select
                id="pretrade-tranches"
                data-testid="pretrade-tranches-select"
                value={tranches}
                onChange={(e) => setTranches(Number(e.target.value))}
                className="fv-select font-mono tabular-nums"
              >
                {TRANCHE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>

            {/* Run CTA */}
            <div className="md:col-span-2">
              <button
                type="submit"
                data-testid="pretrade-run-btn"
                disabled={simulatingPreTrade || !symbol}
                className="fv-btn fv-btn-primary w-full justify-center"
              >
                <Play size={13} strokeWidth={1.9} />
                <span>{simulatingPreTrade ? t('dossier.preTradeRunning') : t('dossier.preTradeRun')}</span>
              </button>
            </div>
          </div>

          {formError ? (
            <div
              role="alert"
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {formError}
            </div>
          ) : null}
        </form>
      </section>

      {!impact ? (
        <div
          data-testid="pretrade-empty-state"
          className="flex flex-col items-center justify-center gap-2 rounded-[8px] border border-dashed px-6 py-10 text-center"
          style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-canvas)' }}
        >
          <ShieldCheck size={20} strokeWidth={1.65} style={{ color: 'var(--ink-muted)' }} />
          <p className="m-0 max-w-[460px] text-[12.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {t('dossier.preTradeEmpty')}
          </p>
        </div>
      ) : (
        <>
          {/* 1. Top Verdict Banner + 1-Click Carry into New Trade */}
          <section
            data-testid="pretrade-verdict-banner"
            data-verdict={impact.overallVerdict}
            className="rounded-[8px] border p-3.5"
            style={{
              backgroundColor: verdictStyle!.bg,
              borderColor: verdictStyle!.border
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <VerdictIcon
                  size={17}
                  strokeWidth={1.9}
                  className="mt-0.5 shrink-0"
                  style={{ color: verdictStyle!.color }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="text-[13.5px] font-semibold"
                      style={{ color: verdictStyle!.color }}
                    >
                      {impact.overallVerdict === 'blocked_recommended'
                        ? t('dossier.preTradeVerdictBlocked')
                        : impact.overallVerdict === 'caution'
                          ? t('dossier.preTradeVerdictCaution')
                          : t('dossier.preTradeVerdictClear')}
                    </span>
                    <Badge tone="neutral">
                      <span className="font-mono tabular-nums">
                        <MaskedValue
                          value={formatMoney(locale, impact.plannedAmountMinor, impact.currency)}
                        />
                      </span>
                    </Badge>
                    <Badge tone="neutral">
                      <span>{t('intel:estFee')}</span>
                      <span className="font-mono tabular-nums">
                        <MaskedValue
                          value={formatMoney(locale, impact.estimatedFeeBaseMinor, impact.baseCurrency)}
                        />
                      </span>
                    </Badge>
                  </div>

                  {impact.warnings.length > 0 ? (
                    <ul
                      className="mt-2 mb-0 list-disc space-y-1 pl-4 text-[12px] leading-relaxed"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {impact.warnings.map((w, idx) => (
                        <li key={idx}>
                          <MaskedValue value={w} />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              </div>

              <button
                type="button"
                data-testid="pretrade-carry-trade-btn"
                onClick={handleCarryToTrade}
                className="fv-btn fv-btn-primary shrink-0"
              >
                <span>{t('dossier.preTradeCarryToTrade')}</span>
                <ArrowRight size={13.5} strokeWidth={1.9} />
              </button>
            </div>
          </section>

          {/* 2. Cash & Obligation Reserve Card (dynamic window days + FX/oversell cautions) */}
          <section data-testid="pretrade-cash-card" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('dossier.preTradeCashCardWindow', {
                  days: impact.cashImpact.reserveWindowDays ?? 30
                })}
              </span>
              <Badge
                tone={
                  impact.cashImpact.breachesReserveRedline
                    ? 'danger'
                    : impact.cashImpact.fxComplete === false
                      ? 'warn'
                      : 'ok'
                }
              >
                {impact.cashImpact.breachesReserveRedline
                  ? t('dossier.preTradeReserveBreach')
                  : impact.cashImpact.fxComplete === false
                    ? t('overview:risk.unavailable')
                    : t('dossier.preTradeReserveSafe')}
              </Badge>
            </div>

            {impact.cashImpact.fxComplete === false ? (
              <div
                role="status"
                data-testid="pretrade-missing-fx-banner"
                className="flex items-start gap-2 border-b px-4 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
                <span>{t('dossier.preTradeMissingFxNotice')}</span>
              </div>
            ) : null}

            {impact.cashImpact.sellCappedToHolding === true ? (
              <div
                role="status"
                data-testid="pretrade-sell-capped-banner"
                className="flex items-start gap-2 border-b px-4 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
                <span>{t('dossier.preTradeSellCappedNotice')}</span>
              </div>
            ) : null}

            <div
              className="grid grid-cols-1 divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="px-4 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.preTradeAvailCash')}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap">
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      impact.cashImpact.availableCashBeforeBaseMinor,
                      impact.baseCurrency
                    )}
                  />
                  <ArrowRight size={12} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      impact.cashImpact.availableCashAfterBaseMinor,
                      impact.baseCurrency
                    )}
                  />
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('dossier.preTradeInvestable')}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap">
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      impact.cashImpact.realInvestableBeforeBaseMinor,
                      impact.baseCurrency
                    )}
                  />
                  <ArrowRight size={12} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
                  <span
                    style={{
                      color: impact.cashImpact.breachesReserveRedline
                        ? 'var(--status-danger)'
                        : 'var(--ink-primary)'
                    }}
                  >
                    <MaskedValue
                      value={formatMoney(
                        locale,
                        impact.cashImpact.realInvestableAfterBaseMinor,
                        impact.baseCurrency
                      )}
                    />
                  </span>
                </div>
              </div>

              <div className="px-4 py-3">
                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('overview:stress.reserve')}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[12.5px] font-semibold tabular-nums whitespace-nowrap">
                  <MaskedValue
                    value={formatMoney(
                      locale,
                      impact.cashImpact.reserve30dBaseMinor,
                      impact.baseCurrency
                    )}
                  />
                  {impact.cashImpact.shortfallDeltaBaseMinor !== 0 ? (
                    <Badge tone={impact.cashImpact.shortfallDeltaBaseMinor > 0 ? 'danger' : 'ok'}>
                      <span>{t('overview:ov.shortfall')}</span>
                      <MaskedValue
                        value={formatSignedMoney(
                          locale,
                          impact.cashImpact.shortfallDeltaBaseMinor,
                          impact.baseCurrency
                        )}
                      />
                    </Badge>
                  ) : null}
                </div>
              </div>
            </div>
          </section>

          {/* 3. Concentration & Exposure Shift Grid */}
          <section data-testid="pretrade-concentration-grid" className="fv-panel overflow-hidden !p-0">
            <div
              className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              {t('dossier.preTradeConcCard')}
            </div>

            <div
              className="grid grid-cols-2 divide-y sm:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-y-0"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              {(
                [
                  {
                    key: 'single',
                    label: t('dossier.preTradeSingleWeight'),
                    sub: impact.symbol,
                    before: impact.concentrationImpact.symbolWeightBeforeBps,
                    after: impact.concentrationImpact.symbolWeightAfterBps
                  },
                  {
                    key: 'class',
                    label: t('dossier.preTradeClassWeight'),
                    sub: assetClassLabels[impact.concentrationImpact.assetClass],
                    before: impact.concentrationImpact.assetClassWeightBeforeBps,
                    after: impact.concentrationImpact.assetClassWeightAfterBps
                  },
                  {
                    key: 'market',
                    label: t('dossier.preTradeMarketWeight'),
                    sub: marketLabels[impact.market],
                    before: impact.concentrationImpact.marketWeightBeforeBps,
                    after: impact.concentrationImpact.marketWeightAfterBps
                  },
                  {
                    key: 'currency',
                    label: t('dossier.preTradeCurrencyWeight'),
                    sub: impact.currency,
                    before: impact.concentrationImpact.currencyWeightBeforeBps,
                    after: impact.concentrationImpact.currencyWeightAfterBps
                  },
                  {
                    key: 'drift',
                    label: t('dossier.preTradeDriftShift'),
                    sub: null,
                    before: impact.concentrationImpact.maxDriftBeforeBps,
                    after: impact.concentrationImpact.maxDriftAfterBps
                  }
                ] as const
              ).map((cell) => {
                const delta =
                  cell.before !== null && cell.after !== null ? cell.after - cell.before : null
                return (
                  <div key={cell.key} className="px-3.5 py-3">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {cell.label}
                    </div>
                    {cell.sub ? (
                      <div className="truncate text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                        {cell.sub}
                      </div>
                    ) : null}
                    <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap">
                      {cell.before !== null && cell.after !== null ? (
                        <>
                          <span>{formatBpsPct(locale, cell.before)}</span>
                          <ArrowRight size={11} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
                          <span style={{ color: 'var(--ink-primary)' }}>
                            {formatBpsPct(locale, cell.after)}
                          </span>
                        </>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>--</span>
                      )}
                    </div>
                    {delta !== null && delta !== 0 ? (
                      <div
                        className="mt-0.5 font-mono text-[11px] tabular-nums"
                        style={{
                          color: delta > 0 ? 'var(--status-warn)' : 'var(--status-ok)'
                        }}
                      >
                        {formatBpsPct(locale, delta, true)}
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </div>
          </section>

          {/* 4. Look-Through Underlying Overlap List */}
          <section data-testid="pretrade-overlap-card" className="fv-panel overflow-hidden !p-0">
            <div
              className="flex items-center justify-between border-b px-4 py-2.5"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="flex items-center gap-1.5">
                <Layers size={13.5} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('dossier.preTradeOverlapTitle')}
                </span>
              </div>
              <Badge tone={impact.overlapHits.length > 0 ? 'warn' : 'neutral'}>
                {impact.overlapHits.length}
              </Badge>
            </div>

            {impact.overlapHits.length === 0 ? (
              <div className="px-4 py-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('dossier.preTradeOverlapNone')}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {impact.overlapHits.map((hit) => (
                  <div
                    key={hit.underlyingSymbol}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {hit.underlyingSymbol}
                        </span>
                        <span style={{ color: 'var(--ink-secondary)' }}>
                          {ledgerText(hit.underlyingName)}
                        </span>
                      </div>
                      {hit.sharedByFunds.length > 0 ? (
                        <div className="mt-1 flex flex-wrap items-center gap-1 text-[11px]">
                          <span style={{ color: 'var(--ink-muted)' }}>
                            {t('holdings:lookthrough.sources')}:
                          </span>
                          {hit.sharedByFunds.map((fund) => (
                            <Badge key={fund} tone="neutral">
                              {ledgerText(fund)}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5 font-mono text-[12px] tabular-nums whitespace-nowrap">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {formatBpsPct(locale, hit.existingWeightBps)}
                      </span>
                      <ArrowRight size={11} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
                      <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {formatBpsPct(locale, hit.projectedWeightBps)}
                      </span>
                      <Badge tone={hit.deltaBps >= 200 ? 'warn' : 'neutral'}>
                        {formatBpsPct(locale, hit.deltaBps, true)}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 5. Stress-Test Shock Delta Table */}
          {impact.stressDeltas.length > 0 ? (
            <section data-testid="pretrade-stress-table" className="fv-panel overflow-hidden !p-0">
              <div
                className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)',
                  color: 'var(--ink-primary)'
                }}
              >
                {t('dossier.preTradeStressTitle')}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr
                      className="border-b text-left text-[11px]"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-muted)'
                      }}
                    >
                      <th className="px-4 py-2 font-medium">{t('overview:stress.title')}</th>
                      <th className="px-3 py-2 text-right font-medium">{t('overview:stress.delta')}</th>
                      <th className="px-4 py-2 text-right font-medium">{t('overview:ov.drawdown')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {impact.stressDeltas.map((row) => (
                      <tr key={row.scenarioId}>
                        <td className="px-4 py-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {row.scenarioName}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                          <span style={{ color: 'var(--ink-secondary)' }}>
                            <MaskedValue
                              value={formatSignedMoney(locale, row.lossBeforeMinor, impact.baseCurrency)}
                            />
                          </span>
                          <span className="mx-1" style={{ color: 'var(--ink-muted)' }}>
                            →
                          </span>
                          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue
                              value={formatSignedMoney(locale, row.lossAfterMinor, impact.baseCurrency)}
                            />
                          </span>
                          <span
                            className="ml-2 text-[11px]"
                            style={{
                              color:
                                row.lossDeltaMinor < 0
                                  ? 'var(--status-danger)'
                                  : row.lossDeltaMinor > 0
                                    ? 'var(--status-ok)'
                                    : 'var(--ink-muted)'
                            }}
                          >
                            (
                            <MaskedValue
                              value={formatSignedMoney(locale, row.lossDeltaMinor, impact.baseCurrency)}
                            />
                            )
                          </span>
                        </td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                          <span style={{ color: 'var(--ink-secondary)' }}>
                            {formatBpsPct(locale, row.drawdownBeforeBps)}
                          </span>
                          <span className="mx-1" style={{ color: 'var(--ink-muted)' }}>
                            →
                          </span>
                          <span
                            className="font-semibold"
                            style={{
                              color:
                                Math.abs(row.drawdownAfterBps) > Math.abs(row.drawdownBeforeBps)
                                  ? 'var(--status-danger)'
                                  : 'var(--ink-primary)'
                            }}
                          >
                            {formatBpsPct(locale, row.drawdownAfterBps)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {/* 6. Risk Flag Escalation Badges */}
          {impact.riskFlagChanges.length > 0 ? (
            <section data-testid="pretrade-risk-changes" className="fv-panel overflow-hidden !p-0">
              <div
                className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-chrome)',
                  color: 'var(--ink-primary)'
                }}
              >
                {t('dossier.preTradeRiskChanges')}
              </div>

              <div className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
                {impact.riskFlagChanges.map((item) => (
                  <div
                    key={item.id}
                    data-risk-escalated={item.escalated ? 'true' : 'false'}
                    className="flex flex-col gap-1.5 rounded-[6px] border p-2.5"
                    style={{
                      borderColor: item.escalated
                        ? 'var(--status-warn-border)'
                        : 'var(--border-hairline)',
                      backgroundColor: item.escalated ? 'var(--status-warn-soft)' : 'var(--bg-surface)'
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="truncate text-[11.5px] font-semibold"
                        style={{ color: 'var(--ink-primary)' }}
                      >
                        {riskFlagTitle(item.id)}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <Badge tone={riskStatusTone(item.statusBefore)}>
                          {riskStatusLabel(item.statusBefore)}
                        </Badge>
                        <ArrowRight size={10} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
                        <Badge tone={riskStatusTone(item.statusAfter)}>
                          {riskStatusLabel(item.statusAfter)}
                        </Badge>
                      </div>
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-1 font-mono text-[11px] tabular-nums"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <MaskedValue value={item.metricBefore} />
                      <span>→</span>
                      <MaskedValue value={item.metricAfter} />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* 7. MA5 Anti-Chase Warning & Suggested Entry Tranches */}
          <section data-testid="pretrade-tranches-card" className="fv-panel overflow-hidden !p-0">
            <div
              className="border-b px-4 py-2.5 text-[12.5px] font-semibold"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-chrome)',
                color: 'var(--ink-primary)'
              }}
            >
              {t('dossier.preTradeTranchePlan')}
            </div>

            <div className="space-y-3 p-4">
              {impact.technicalGuardrail.overextendedAboveMa5 &&
              impact.technicalGuardrail.biasMa5Pct !== null ? (
                <div
                  data-testid="pretrade-antichase-banner"
                  className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: 'var(--status-warn-soft)',
                    borderColor: 'var(--status-warn-border)',
                    color: 'var(--status-warn)'
                  }}
                >
                  <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
                  <span>
                    {t('dossier.preTradeAntiChaseWarn', {
                      bias: impact.technicalGuardrail.biasMa5Pct.toFixed(1)
                    })}
                  </span>
                </div>
              ) : null}

              {impact.technicalGuardrail.recommendedTranches.length > 0 ? (
                <div
                  className="divide-y rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {impact.technicalGuardrail.recommendedTranches.map((tranche) => (
                    <div
                      key={tranche.index}
                      className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge tone="accent">#{tranche.index}</Badge>
                          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            <MaskedValue value={tranche.label} />
                          </span>
                        </div>
                        <div className="mt-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue value={tranche.rationale} />
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-[12px] tabular-nums whitespace-nowrap">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue
                            value={formatMoney(locale, tranche.amountMinor, impact.currency)}
                          />
                        </span>
                        {tranche.suggestedPriceScaled !== null ? (
                          <span style={{ color: 'var(--ink-secondary)' }}>
                            {t('review.unitPrice')}{' '}
                            <MaskedValue
                              value={formatPrice(
                                locale,
                                tranche.suggestedPriceScaled,
                                impact.currency,
                                2
                              )}
                            />
                          </span>
                        ) : null}
                        {tranche.quantityScaled !== null ? (
                          <span style={{ color: 'var(--ink-muted)' }}>
                            {t('holdings:positions.quantity')}{' '}
                            <MaskedValue value={formatQuantity(locale, tranche.quantityScaled)} />
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
