import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Radar,
  RefreshCw,
  Upload
} from 'lucide-react'
import type { FundWeightDenominator } from '@shared/types/domain'
import { formatPercent, formatDate } from '@shared/i18n/runtime'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function LookthroughPanel() {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const lookthroughResult = useAppStore((s) => s.lookthroughResult)
  const fundDisclosures = useAppStore((s) => s.fundDisclosures)
  const loadingLookthrough = useAppStore((s) => s.loadingLookthrough)
  const refreshingFundDisclosure = useAppStore((s) => s.refreshingFundDisclosure)
  const positions = useAppStore((s) => s.positions)
  const settings = useAppStore((s) => s.settings)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const computeLookthrough = useAppStore((s) => s.computeLookthrough)
  const loadFundDisclosures = useAppStore((s) => s.loadFundDisclosures)
  const importFundDisclosure = useAppStore((s) => s.importFundDisclosure)
  const refreshFundDisclosure = useAppStore((s) => s.refreshFundDisclosure)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const [refreshingSymbol, setRefreshingSymbol] = useState<string | null>(null)

  // Import Disclosure CSV Dialog
  const [showImportDialog, setShowImportDialog] = useState(false)
  const [fundSymbol, setFundSymbol] = useState('')
  const [fundName, setFundName] = useState('')
  const [reportPeriod, setReportPeriod] = useState('2026Q3')
  const [disclosedAt, setDisclosedAt] = useState(todayIso())
  const [weightDenominator, setWeightDenominator] = useState<FundWeightDenominator>('nav')
  const [sourceUrl, setSourceUrl] = useState('')
  const [rawCsvText, setRawCsvText] = useState('')
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    void loadFundDisclosures()
    void computeLookthrough({ scope: viewScope, groupScopeKey })
  }, [computeLookthrough, groupScopeKey, loadFundDisclosures, locale, viewScope])

  const heldFunds = useMemo(
    () =>
      positions.filter(
        (p) =>
          p.asset.assetClass === 'etf' ||
          p.asset.assetClass === 'mutual_fund' ||
          p.asset.market === 'CN_ETF' ||
          p.asset.market === 'CN_OTC_FUND'
      ),
    [positions]
  )

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const openImportForFund = (sym?: string, name?: string) => {
    setFundSymbol(sym ?? heldFunds[0]?.asset.symbol ?? '')
    setFundName(name ?? heldFunds[0]?.asset.name ?? '')
    setReportPeriod('2026Q3')
    setDisclosedAt(todayIso())
    setWeightDenominator('nav')
    setSourceUrl('')
    setRawCsvText('')
    setShowImportDialog(true)
  }

  const handleRefreshSingleFund = async (symbol: string, assetId?: string) => {
    setRefreshingSymbol(symbol)
    const res = await refreshFundDisclosure({ fundSymbol: symbol, assetId })
    setRefreshingSymbol(null)
    if (res && res.ok) {
      pushToast({
        tone: res.data.updated ? 'ok' : 'warn',
        title: res.data.updated
          ? t('lookthrough.refreshed', { symbol })
          : res.data.message || t('lookthrough.unavailable', { symbol })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'warn', title: t('lookthrough.refreshError', { symbol }), description: res.message })
    }
  }

  const handleRefreshAllHeldFunds = async () => {
    if (heldFunds.length === 0) {
      pushToast({ tone: 'info', title: t('lookthrough.noFunds') })
      return
    }
    let updated = 0
    for (const f of heldFunds) {
      setRefreshingSymbol(f.asset.symbol)
      const res = await refreshFundDisclosure({
        fundSymbol: f.asset.symbol,
        assetId: f.assetId
      })
      if (res && res.ok && res.data.updated) updated += 1
    }
    setRefreshingSymbol(null)
    await computeLookthrough({ scope: viewScope, groupScopeKey })
    pushToast({
      tone: updated > 0 ? 'ok' : 'warn',
      title:
        updated > 0
          ? t('lookthrough.updated', { updated, total: heldFunds.length })
          : t('lookthrough.offline')
    })
  }

  const handleImportSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (importing) return
    if (!fundSymbol.trim() || !fundName.trim() || !rawCsvText.trim()) {
      pushToast({ tone: 'warn', title: t('lookthrough.required') })
      return
    }
    setImporting(true)
    const res = await importFundDisclosure({
      fundSymbol: fundSymbol.trim().toUpperCase(),
      fundName: fundName.trim(),
      reportPeriod: reportPeriod.trim(),
      disclosedAt,
      weightDenominator,
      sourceUrl: sourceUrl.trim() || null,
      sourceName: t('lookthrough.source'),
      rawCsvText: rawCsvText.trim()
    })
    setImporting(false)
    if (res && res.ok) {
      setShowImportDialog(false)
      pushToast({
        tone: 'ok',
        title: t('lookthrough.imported', {
          name: ledgerText(res.data.fundName),
          period: res.data.reportPeriod,
          percent: formatPercent(locale, res.data.coverageBps / 10000)
        })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('lookthrough.importError'), description: res.message })
    }
  }

  const knownPct = formatPercent(locale, (lookthroughResult?.knownDisclosedBps ?? 0) / 10000)
  const unknownPct = formatPercent(locale, (lookthroughResult?.unknownUndisclosedBps ?? 0) / 10000)

  return (
    <div className="flex flex-col gap-4">
      {/* Toolbar & Methodology Guard */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{t('lookthrough.title')}</Badge>
          <span className="text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            {t('lookthrough.methodology')}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loadingLookthrough}
            onClick={() => void computeLookthrough({ scope: viewScope, groupScopeKey })}
            className="fv-btn !h-7 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.75}
              className={loadingLookthrough ? 'fv-spin' : ''}
            />
            <span>{t('lookthrough.recalculate')}</span>
          </button>

          <button
            type="button"
            disabled={refreshingFundDisclosure || refreshingSymbol !== null}
            onClick={() => void handleRefreshAllHeldFunds()}
            className="fv-btn !h-7 !text-[12px]"
          >
            <Radar
              size={12.5}
              strokeWidth={1.75}
              className={refreshingSymbol ? 'fv-spin' : ''}
            />
            <span>{refreshingSymbol ? t('lookthrough.refreshing', { symbol: refreshingSymbol }) : t('lookthrough.refresh')}</span>
          </button>

          <button
            type="button"
            onClick={() => openImportForFund()}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            <Upload size={12.5} strokeWidth={1.85} />
            <span>{t('lookthrough.import')}</span>
          </button>
        </div>
      </section>

      {/* KPI Strip: Known Disclosed vs Unknown Undisclosed (NEVER renormalized!) */}
      <section
        aria-label={t('lookthrough.metrics')}
        className="fv-panel grid grid-cols-1 divide-y lg:grid-cols-3 lg:divide-x lg:divide-y-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="px-4 py-3.5">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.disclosed')}
          </div>
          <div
            className="mt-1.5 text-[20px] font-semibold font-mono-num"
            style={{ color: 'var(--accent)' }}
          >
            {knownPct}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.total')}{' '}
            <MaskedValue
              value={formatMoney(lookthroughResult?.totalPortfolioBaseMinor ?? 0, baseCurrency)}
            />
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              {t('lookthrough.unknown')}
            </span>
            <Badge tone="neutral">{t('lookthrough.unscaled')}</Badge>
          </div>
          <div
            className="mt-1.5 text-[20px] font-semibold font-mono-num"
            style={{ color: 'var(--status-warn)' }}
          >
            {unknownPct}
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.unknownHint')}
          </div>
        </div>

        <div className="px-4 py-3.5">
          <div className="text-[11.5px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.status')}
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 font-mono-num">
            <span className="text-[20px] font-semibold" style={{ color: 'var(--status-ok)' }}>
              {t('lookthrough.inUse', { total: lookthroughResult?.disclosuresUsed.length ?? 0 })}
            </span>
            <span className="text-[13px]" style={{ color: 'var(--ink-muted)' }}>
              {t('lookthrough.pending', { missing: lookthroughResult?.staleOrMissingFunds.length ?? 0, total: fundDisclosures.length })}
            </span>
          </div>
          <div className="mt-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.riskHint')}
          </div>
        </div>
      </section>

      {/* Coverage Spectrum Bar */}
      {lookthroughResult && lookthroughResult.totalPortfolioBaseMinor > 0 ? (
        <div
          className="fv-panel flex flex-col gap-1.5 px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between text-[11.5px]">
            <span style={{ color: 'var(--ink-secondary)' }}>
              {t('lookthrough.known')} <strong className="font-mono-num">{knownPct}</strong>
            </span>
            <span style={{ color: 'var(--ink-muted)' }}>
              {t('lookthrough.unknown')} <strong className="font-mono-num">{unknownPct}</strong>
            </span>
          </div>
          <div
            className="flex h-2.5 w-full overflow-hidden rounded-[4px]"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              style={{
                width: `${Math.min(100, (lookthroughResult.knownDisclosedBps / 100))}%`,
                backgroundColor: 'var(--accent)'
              }}
            />
            <div
              style={{
                width: `${Math.min(100, (lookthroughResult.unknownUndisclosedBps / 100))}%`,
                backgroundColor: 'var(--status-warn)',
                opacity: 0.45
              }}
            />
          </div>
        </div>
      ) : null}

      {/* Stale or Missing Fund Warnings */}
      {(lookthroughResult?.staleOrMissingFunds.length ?? 0) > 0 ? (
        <section
          aria-label={t('lookthrough.warnings')}
          className="rounded-[8px] border p-3.5"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)'
          }}
        >
          <div className="mb-2 flex items-center gap-2">
            <AlertTriangle size={14.5} strokeWidth={1.85} style={{ color: 'var(--status-warn)' }} />
            <h3 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--status-warn)' }}>
              {t('lookthrough.warningsTitle')}
            </h3>
          </div>
          <div className="flex flex-col gap-1.5">
            {lookthroughResult!.staleOrMissingFunds.map((f) => (
              <div
                key={f.assetId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--status-warn-border)'
                }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{ledgerText(f.name)}</span>
                  <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {f.symbol}
                  </span>
                  <span style={{ color: 'var(--ink-secondary)' }}>{f.reason}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={refreshingSymbol === f.symbol}
                    onClick={() => void handleRefreshSingleFund(f.symbol, f.assetId)}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    {t('lookthrough.fetch')}
                  </button>
                  <button
                    type="button"
                    onClick={() => openImportForFund(f.symbol, f.name)}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    {t('lookthrough.csv')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* Merged Direct + Indirect Exposure Ranking Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('lookthrough.ranking', { total: lookthroughResult?.items.length ?? 0 })}
          </h2>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.rankingHint')}
          </span>
        </div>

        {(lookthroughResult?.items.length ?? 0) === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={<FileSpreadsheet size={18} strokeWidth={1.75} />}
              title={t('lookthrough.empty')}
              description={t('lookthrough.emptyHint')}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                  <th className="w-8 px-3 py-2" aria-label={t('lookthrough.expand')} />
                  <th className="px-3 py-2 text-left font-medium">{t('lookthrough.security')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('lookthrough.directWeight')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('lookthrough.fundWeight')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('lookthrough.combinedWeight')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('lookthrough.value', { currency: baseCurrency })}</th>
                  <th className="px-4 py-2 text-left font-medium">{t('lookthrough.sources')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {lookthroughResult!.items.map((item) => {
                  const isExpanded = expandedKeys.has(item.underlyingKey)
                  const formulaParts = item.contributors.map((c) => {
                    const source = c.kind === 'direct'
                      ? t('lookthrough.directShort')
                      : t('lookthrough.via', { sourceName: ledgerText(c.sourceLabel) })
                    return `${source} ${formatPercent(locale, c.contributionBps / 10000)}`
                  })
                  return (
                    <Fragment key={item.underlyingKey}>
                      <tr
                        onClick={() => toggleExpand(item.underlyingKey)}
                        className="cursor-pointer transition-colors hover:bg-[var(--bg-subtle)]"
                      >
                        <td className="px-3 py-2.5 text-center" style={{ color: 'var(--ink-muted)' }}>
                          {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {ledgerText(item.underlyingName)}
                          </div>
                          <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {item.underlyingSymbol}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          {item.directWeightBps > 0 ? formatPercent(locale, item.directWeightBps / 10000) : '--'}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          {item.indirectWeightBps > 0 ? formatPercent(locale, item.indirectWeightBps / 10000) : '--'}
                        </td>
                        <td
                          className="px-3 py-2.5 text-right font-mono-num font-semibold whitespace-nowrap"
                          style={{
                            color:
                              item.totalKnownWeightBps >= 1500
                                ? 'var(--status-warn)'
                                : 'var(--ink-primary)'
                          }}
                        >
                          {formatPercent(locale, item.totalKnownWeightBps / 10000)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                          <MaskedValue
                            value={formatMoney(item.totalKnownValueBaseMinor, baseCurrency)}
                          />
                        </td>
                        <td
                          className="max-w-[300px] px-4 py-2.5 text-[11.5px]"
                          style={{ color: 'var(--ink-secondary)' }}
                          title={formulaParts.join(' + ')}
                        >
                          {formulaParts.join(' + ')} = {formatPercent(locale, item.totalKnownWeightBps / 10000)}
                        </td>
                      </tr>

                      {isExpanded ? (
                        <tr style={{ backgroundColor: 'var(--bg-subtle)' }}>
                          <td colSpan={7} className="px-8 py-2.5">
                            <div className="flex flex-col gap-1.5 text-[12px]">
                              {item.contributors.map((c, idx) => (
                                <div
                                  key={`${item.underlyingKey}-c-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-[5px] border px-3 py-1.5"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-hairline)'
                                  }}
                                >
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Badge tone={c.kind === 'direct' ? 'accent' : 'neutral'}>
                                      {c.kind === 'direct' ? t('lookthrough.direct') : t('lookthrough.indirect')}
                                    </Badge>
                                    <span className="font-medium">{ledgerText(c.sourceLabel)}</span>
                                    {c.kind === 'fund_indirect' &&
                                    c.fundWeightInPortfolioBps !== undefined &&
                                    c.underlyingWeightInFundBps !== undefined ? (
                                      <span
                                        className="font-mono-num text-[11px]"
                                        style={{ color: 'var(--ink-muted)' }}
                                      >
                                        {t('lookthrough.formula', {
                                          fundShare: formatPercent(locale, c.fundWeightInPortfolioBps / 10000),
                                          holdingShare: formatPercent(locale, c.underlyingWeightInFundBps / 10000)
                                        })}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono-num">
                                    <span className="font-semibold">
                                      {t('lookthrough.contribution', { percent: formatPercent(locale, c.contributionBps / 10000) })}
                                    </span>
                                    <span style={{ color: 'var(--ink-secondary)' }}>
                                      <MaskedValue
                                        value={formatMoney(c.valueBaseMinor, baseCurrency)}
                                      />
                                    </span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Disclosures Used Audit List */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('lookthrough.reports', { total: lookthroughResult?.disclosuresUsed.length ?? 0 })}
          </h2>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.audit')}
          </span>
        </div>

        {(lookthroughResult?.disclosuresUsed.length ?? 0) === 0 ? (
          <div className="px-4 py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('lookthrough.noReports')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}>
                  <th className="px-4 py-2 text-left font-medium">{t('lookthrough.name')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('lookthrough.period')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('lookthrough.disclosedAt')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('lookthrough.coverage')}</th>
                  <th className="px-3 py-2 text-left font-medium">{t('lookthrough.version')}</th>
                  <th className="px-4 py-2 text-left font-medium">{t('lookthrough.link')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {lookthroughResult!.disclosuresUsed.map((d) => (
                  <tr key={`${d.fundSymbol}-${d.reportPeriod}`}>
                    <td className="px-4 py-2 font-medium">
                      {ledgerText(d.fundName)}{' '}
                      <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        ({d.fundSymbol})
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono-num">{d.reportPeriod}</td>
                    <td className="px-3 py-2 font-mono-num">{formatDate(locale, d.disclosedAt)}</td>
                    <td className="px-3 py-2 text-right font-mono-num font-medium">
                      {formatPercent(locale, d.coverageBps / 10000)}
                    </td>
                    <td className="px-3 py-2 font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                      v{d.templateVersion}
                    </td>
                    <td
                      className="max-w-[240px] truncate px-4 py-2 text-[11.5px]"
                      style={{ color: 'var(--ink-secondary)' }}
                      title={d.sourceUrl ?? undefined}
                    >
                      {d.sourceUrl || t('lookthrough.local')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Dialog: Import Fund Disclosure CSV */}
      <Dialog
        open={showImportDialog}
        onClose={() => setShowImportDialog(false)}
        title={t('lookthrough.formTitle')}
        description={t('lookthrough.formHint')}
        widthClass="max-w-[580px]"
        footer={
          <>
            <button type="button" onClick={() => setShowImportDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="import-disclosure-csv-form"
              disabled={importing}
              className="fv-btn fv-btn-primary"
            >
              {importing ? t('lookthrough.importing') : t('lookthrough.submit')}
            </button>
          </>
        }
      >
        <form
          id="import-disclosure-csv-form"
          onSubmit={(e) => void handleImportSubmit(e)}
          className="flex flex-col gap-3"
        >
          {heldFunds.length > 0 ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-fund-pick" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.pick')}
              </label>
              <select
                id="lt-fund-pick"
                value={heldFunds.find((f) => f.asset.symbol === fundSymbol)?.assetId ?? ''}
                onChange={(e) => {
                  const found = heldFunds.find((f) => f.assetId === e.target.value)
                  if (found) {
                    setFundSymbol(found.asset.symbol)
                    setFundName(found.asset.name)
                  }
                }}
                className="fv-select"
              >
                <option value="">{t('lookthrough.manual')}</option>
                {heldFunds.map((f) => (
                  <option key={f.assetId} value={f.assetId}>
                    {ledgerText(f.asset.name)} ({f.asset.symbol})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-symbol" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.symbol')}
              </label>
              <input
                id="lt-symbol"
                type="text"
                value={fundSymbol}
                onChange={(e) => setFundSymbol(e.target.value)}
                placeholder={t('lookthrough.symbolExample')}
                className="fv-input font-mono-num"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.fundName')}
              </label>
              <input
                id="lt-name"
                type="text"
                value={fundName}
                onChange={(e) => setFundName(e.target.value)}
                placeholder={t('asset.nameExample')}
                className="fv-input"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-period" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.reportPeriod')}
              </label>
              <input
                id="lt-period"
                type="text"
                value={reportPeriod}
                onChange={(e) => setReportPeriod(e.target.value)}
                placeholder={t('lookthrough.periodExample')}
                className="fv-input font-mono-num"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-disclosed-at" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.date')}
              </label>
              <input
                id="lt-disclosed-at"
                type="date"
                value={disclosedAt}
                onChange={(e) => setDisclosedAt(e.target.value)}
                className="fv-input tabular-nums"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="lt-denom" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('lookthrough.weightBasis')}
              </label>
              <select
                id="lt-denom"
                value={weightDenominator}
                onChange={(e) => setWeightDenominator(e.target.value as FundWeightDenominator)}
                className="fv-select"
              >
                <option value="nav">{t('lookthrough.nav')}</option>
                <option value="equity">{t('lookthrough.equity')}</option>
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="lt-url" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('lookthrough.url')}
            </label>
            <input
              id="lt-url"
              type="url"
              value={sourceUrl}
              onChange={(e) => setSourceUrl(e.target.value)}
              placeholder="https://..."
              className="fv-input"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="lt-csv" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('lookthrough.data')}
            </label>
            <textarea
              id="lt-csv"
              rows={6}
              value={rawCsvText}
              onChange={(e) => setRawCsvText(e.target.value)}
              placeholder={t('lookthrough.sample')}
              className="fv-input !h-auto py-2 font-mono-num text-[12px]"
              required
            />
          </div>
        </form>
      </Dialog>
    </div>
  )
}
