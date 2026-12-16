import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  Compass,
  Layers,
  Plus,
  ScanText,
  Search,
  Target
} from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import {
  MAX_DISCOVERY_COMPANY_SELECTION,
  buildDiscoveryCatalogFromQdii,
  computeDirectionFacetCounts,
  extractDiscoverableCompanies,
  findFundsByCompanies,
  findFundsByDirection,
  type CompanyMatchMode,
  type FundDiscoveryCatalogEntry,
  type FundDiscoveryDirection,
  type FundDiscoveryQuotaFilter,
  type FundDiscoverySortBy,
  type FundDiscoveryType
} from '@shared/engine/fundDiscoveryEngine'
import type { CurrencyCode } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export type FindFundWizardTab = 'direction' | 'company' | 'search' | 'ocr'

export interface FindFundWizardModalProps {
  forceOpen?: boolean
  initialTab?: FindFundWizardTab
  initialDirectionStep?: 1 | 2 | 3
  initialCompanyStep?: 1 | 2 | 3 | 4
  initialSelectedCompanies?: readonly string[]
  onCloseOverride?: () => void
  onLaunchOcr?: () => void
}

function quotaTone(status: FundDiscoveryCatalogEntry['quotaStatus']): BadgeTone {
  switch (status) {
    case 'open':
      return 'ok'
    case 'limited':
      return 'warn'
    case 'suspended':
      return 'danger'
    default:
      return 'neutral'
  }
}

function formatBpsPct(bps: number | null | undefined): string {
  if (bps === null || bps === undefined || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

export function FindFundWizardModal({
  forceOpen = false,
  initialTab,
  initialDirectionStep = 1,
  initialCompanyStep = 1,
  initialSelectedCompanies = [],
  onCloseOverride,
  onLaunchOcr
}: FindFundWizardModalProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const activeModal = useAppStore((s) => s.activeModal)
  const modalPayload = useAppStore((s) => s.modalPayload)
  const closeModal = useAppStore((s) => s.closeModal)
  const openModal = useAppStore((s) => s.openModal)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)

  const payloadInitialTab =
    typeof modalPayload?.initialTab === 'string' &&
    (['direction', 'company', 'search', 'ocr'] as const).includes(
      modalPayload.initialTab as FindFundWizardTab
    )
      ? (modalPayload.initialTab as FindFundWizardTab)
      : undefined

  const isOpen = forceOpen || activeModal === 'find_fund'

  const [activeTab, setActiveTab] = useState<FindFundWizardTab>(
    initialTab ?? payloadInitialTab ?? 'direction'
  )

  // Direction 3-step wizard state
  const [dirStep, setDirStep] = useState<1 | 2 | 3>(initialDirectionStep)
  const [selectedDirection, setSelectedDirection] = useState<FundDiscoveryDirection>('nasdaq100')
  const [dirCurrency, setDirCurrency] = useState<'all' | CurrencyCode>('all')
  const [dirType, setDirType] = useState<'all' | FundDiscoveryType>('all')
  const [dirQuota, setDirQuota] = useState<FundDiscoveryQuotaFilter>('all')
  const [dirSort, setDirSort] = useState<FundDiscoverySortBy>('quota_friendly')

  // Company 4-step wizard state (strictly capped at MAX_DISCOVERY_COMPANY_SELECTION = 8)
  const [compStep, setCompStep] = useState<1 | 2 | 3 | 4>(initialCompanyStep)
  const [companyQuery, setCompanyQuery] = useState('')
  const [selectedCompanies, setSelectedCompanies] = useState<string[]>(() =>
    initialSelectedCompanies.slice(0, MAX_DISCOVERY_COMPANY_SELECTION)
  )
  const [matchMode, setMatchMode] = useState<CompanyMatchMode>('ANY')
  const [compCurrency, setCompCurrency] = useState<'all' | CurrencyCode>('all')
  const [compQuota, setCompQuota] = useState<FundDiscoveryQuotaFilter>('all')

  // Search tab state
  const [searchQuery, setSearchQuery] = useState('')

  const catalog = useMemo(() => buildDiscoveryCatalogFromQdii(EXPANDED_QDII_FUND_CATALOG), [])
  const directionCounts = useMemo(() => computeDirectionFacetCounts(catalog), [catalog])
  const allCompanies = useMemo(() => extractDiscoverableCompanies(catalog), [catalog])

  const filteredCompanies = useMemo(() => {
    const q = companyQuery.trim().toLowerCase()
    if (!q) return allCompanies.slice(0, 32)
    return allCompanies
      .filter(
        (c) =>
          c.symbol.toLowerCase().includes(q) ||
          c.displayName.toLowerCase().includes(q) ||
          c.canonicalKey.toLowerCase().includes(q)
      )
      .slice(0, 32)
  }, [allCompanies, companyQuery])

  const directionResults = useMemo(
    () =>
      findFundsByDirection(catalog, {
        direction: selectedDirection,
        currencies: dirCurrency === 'all' ? undefined : [dirCurrency],
        fundTypes: dirType === 'all' ? undefined : [dirType],
        quotaFilter: dirQuota,
        sortBy: dirSort
      }),
    [catalog, dirCurrency, dirQuota, dirSort, dirType, selectedDirection]
  )

  const companyResults = useMemo(
    () =>
      findFundsByCompanies(catalog, {
        companySymbols: selectedCompanies,
        matchMode,
        currencies: compCurrency === 'all' ? undefined : [compCurrency],
        quotaFilter: compQuota
      }),
    [catalog, compCurrency, compQuota, matchMode, selectedCompanies]
  )

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return catalog.slice(0, 12)
    return catalog
      .filter((entry) => {
        const hay = `${entry.fundCode} ${entry.fundNameZh} ${entry.fundNameEn} ${entry.fundCompanyZh ?? ''} ${entry.fundCompanyEn ?? ''}`.toLowerCase()
        return hay.includes(q)
      })
      .slice(0, 20)
  }, [catalog, searchQuery])

  if (!isOpen) return null

  const handleClose = () => {
    if (onCloseOverride) {
      onCloseOverride()
    } else {
      closeModal()
    }
  }

  const toggleCompany = (symbol: string) => {
    const norm = symbol.trim().toUpperCase()
    setSelectedCompanies((prev) => {
      if (prev.includes(norm)) return prev.filter((s) => s !== norm)
      if (prev.length >= MAX_DISCOVERY_COMPANY_SELECTION) return prev
      return [...prev, norm]
    })
  }

  const handleAddHolding = (entry: FundDiscoveryCatalogEntry) => {
    handleClose()
    openModal('quick_transaction', {
      eventType: 'BUY',
      symbol: entry.fundCode,
      name: isZh ? entry.fundNameZh : entry.fundNameEn,
      market: entry.market,
      currency: entry.currency,
      assetClass: 'mutual_fund'
    })
  }

  const handleOpenCompare = () => {
    handleClose()
    navigateToViewTab('holdings', 'lookthrough')
  }

  const handleCreateSip = () => {
    handleClose()
    navigateToViewTab('plan', 'goals')
  }

  const handleOpenDetail = (entry: FundDiscoveryCatalogEntry) => {
    handleClose()
    openInstrumentDossier({
      symbol: entry.fundCode,
      market: entry.market,
      currency: entry.currency
    })
  }

  const handleLaunchOcr = () => {
    handleClose()
    if (onLaunchOcr) {
      onLaunchOcr()
    } else {
      navigateToViewTab('holdings', 'positions')
    }
  }

  const quotaLabel = (status: FundDiscoveryCatalogEntry['quotaStatus']) => {
    if (status === 'open') return t('r5b23.findFund.quotaOpen')
    if (status === 'limited') return t('r5b23.findFund.quotaLimited')
    if (status === 'suspended') return t('r5b23.findFund.quotaSuspended')
    return t('truthP0.quotaStatusUnknown')
  }

  const renderFundActionRow = (
    entry: FundDiscoveryCatalogEntry,
    extraBadge?: string
  ) => (
    <div
      key={entry.fundCode}
      data-testid={`find-fund-result-${entry.fundCode}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2.5"
      style={{
        backgroundColor: 'var(--bg-subtle)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="font-mono text-[12px] font-semibold tabular-nums"
            style={{ color: 'var(--accent)' }}
          >
            {entry.fundCode}
          </span>
          <span className="truncate text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
            {isZh ? entry.fundNameZh : entry.fundNameEn}
          </span>
          <Badge tone={quotaTone(entry.quotaStatus)}>{quotaLabel(entry.quotaStatus)}</Badge>
          <Badge tone="neutral">{entry.currency}</Badge>
          {extraBadge ? <Badge tone="accent">{extraBadge}</Badge> : null}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          <span>{isZh ? entry.fundCompanyZh : entry.fundCompanyEn}</span>
          <span>1Y: {formatBpsPct(entry.oneYearReturnBps)}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          data-testid={`find-fund-compare-${entry.fundCode}`}
          onClick={handleOpenCompare}
          className="fv-btn !h-6 !px-2 !text-[11px]"
        >
          <Layers size={11} />
          <span>{t('r5b23.findFund.actionCompare')}</span>
        </button>
        <button
          type="button"
          data-testid={`find-fund-sip-${entry.fundCode}`}
          onClick={handleCreateSip}
          className="fv-btn !h-6 !px-2 !text-[11px]"
        >
          <Target size={11} />
          <span>{t('r5b23.findFund.actionAddSip')}</span>
        </button>
        <button
          type="button"
          data-testid={`find-fund-detail-${entry.fundCode}`}
          onClick={() => handleOpenDetail(entry)}
          className="fv-btn !h-6 !px-2 !text-[11px]"
        >
          <span>{t('r5b23.findFund.actionDetail')}</span>
        </button>
        <button
          type="button"
          data-testid={`find-fund-add-${entry.fundCode}`}
          onClick={() => handleAddHolding(entry)}
          className="fv-btn fv-btn-primary !h-6 !px-2.5 !text-[11px]"
        >
          <Plus size={11} strokeWidth={2.2} />
          <span>{t('r5b23.findFund.actionAddHolding')}</span>
        </button>
      </div>
    </div>
  )

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('r5b23.findFund.title')}
      description={t('r5b23.findFund.subtitle')}
      widthClass="max-w-[760px]"
    >
      <div data-testid="find-fund-wizard-modal" className="flex flex-col gap-3.5">
        {/* 4-in-1 Mode Tabs */}
        <div className="fv-segmented flex-wrap self-start">
          {(
            [
              { id: 'direction', icon: Compass, labelKey: 'r5b23.findFund.tabDirection' },
              { id: 'company', icon: Building2, labelKey: 'r5b23.findFund.tabCompany' },
              { id: 'search', icon: Search, labelKey: 'r5b23.findFund.tabSearch' },
              { id: 'ocr', icon: ScanText, labelKey: 'r5b23.findFund.tabOcr' }
            ] as const
          ).map((tab) => {
            const Icon = tab.icon
            const active = activeTab === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`find-fund-tab-${tab.id}`}
                data-active={active ? 'true' : 'false'}
                onClick={() => setActiveTab(tab.id)}
                className="fv-segmented-btn !h-7 !px-3 !text-[12px]"
              >
                <Icon size={13} strokeWidth={1.85} />
                <span>{t(tab.labelKey)}</span>
              </button>
            )
          })}
        </div>

        {/* MODE 1: 3-Step Find by Direction */}
        {activeTab === 'direction' ? (
          <div data-testid="find-fund-direction-pane" data-step={dirStep} className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <Badge tone="accent">
                {t('r5b23.findFund.stepBadge', { step: dirStep, total: 3 })}
              </Badge>
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {dirStep === 1
                  ? t('r5b23.findFund.dirStep1Title')
                  : dirStep === 2
                    ? t('r5b23.findFund.dirStep2Title')
                    : t('r5b23.findFund.dirStep3Title', {
                        count: directionResults.filteredCount
                      })}
              </span>
            </div>

            {dirStep === 1 ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {directionCounts.map((facet) => {
                  const selected = selectedDirection === facet.direction
                  return (
                    <button
                      key={facet.direction}
                      type="button"
                      data-testid={`find-fund-direction-card-${facet.direction}`}
                      aria-pressed={selected}
                      onClick={() => setSelectedDirection(facet.direction)}
                      className="flex flex-col items-start gap-1 rounded-[8px] border p-3 text-left transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor: selected ? 'var(--accent-border)' : 'var(--border-hairline)'
                      }}
                    >
                      <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {isZh ? facet.labelZh : facet.labelEn}
                      </span>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--accent)' }}>
                        {t('r5b23.findFund.dirCountBadge', { count: facet.count })}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : null}

            {dirStep === 2 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('r5b23.findFund.filterCurrency')}
                  </label>
                  <select
                    data-testid="find-fund-dir-currency"
                    value={dirCurrency}
                    onChange={(e) => setDirCurrency(e.target.value as 'all' | CurrencyCode)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    <option value="all">{t('r5b23.findFund.filterAll')}</option>
                    <option value="CNY">CNY</option>
                    <option value="USD">USD</option>
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('r5b23.findFund.filterType')}
                  </label>
                  <select
                    data-testid="find-fund-dir-type"
                    value={dirType}
                    onChange={(e) => setDirType(e.target.value as 'all' | FundDiscoveryType)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    <option value="all">{t('r5b23.findFund.filterAll')}</option>
                    <option value="qdii_index">{t('r5b23.findFund.typeQdiiIndex')}</option>
                    <option value="etf_feeder">{t('r5b23.findFund.typeEtfFeeder')}</option>
                    <option value="lof">{t('r5b23.findFund.typeLof')}</option>
                    <option value="qdii_active">{t('r5b23.findFund.typeQdiiActive')}</option>
                  </select>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('r5b23.findFund.filterQuota')}
                  </label>
                  <select
                    data-testid="find-fund-dir-quota"
                    value={dirQuota}
                    onChange={(e) => setDirQuota(e.target.value as FundDiscoveryQuotaFilter)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    <option value="all">{t('r5b23.findFund.filterAll')}</option>
                    <option value="open_or_limited">{t('r5b23.findFund.quotaOpenOrLimited')}</option>
                    <option value="open">{t('r5b23.findFund.quotaOpen')}</option>
                    <option value="limited">{t('r5b23.findFund.quotaLimited')}</option>
                    <option value="suspended">{t('r5b23.findFund.quotaSuspended')}</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 sm:col-span-3">
                  {(
                    [
                      { id: 'quota_friendly', key: 'r5b23.findFund.sortQuota' },
                      { id: 'one_year_return', key: 'r5b23.findFund.sort1y' },
                      { id: 'coverage', key: 'r5b23.findFund.sortCoverage' }
                    ] as const
                  ).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setDirSort(s.id)}
                      className={`fv-btn !h-7 !text-[11.5px] ${dirSort === s.id ? 'fv-btn-primary' : ''}`}
                    >
                      {t(s.key)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {dirStep === 3 ? (
              <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto pr-1">
                {directionResults.results.length === 0 ? (
                  <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('r5b23.findFund.searchEmpty')}
                  </div>
                ) : (
                  directionResults.results.map((row) => renderFundActionRow(row.entry))
                )}
              </div>
            ) : null}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={dirStep === 1}
                onClick={() => setDirStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3) : 1))}
                className="fv-btn !h-8"
              >
                <ArrowLeft size={13} />
                <span>{t('r5b23.findFund.prevStep')}</span>
              </button>
              {dirStep < 3 ? (
                <button
                  type="button"
                  data-testid="find-fund-dir-next-btn"
                  onClick={() => setDirStep((s) => (s < 3 ? ((s + 1) as 1 | 2 | 3) : 3))}
                  className="fv-btn fv-btn-primary !h-8"
                >
                  <span>{t('r5b23.findFund.nextStep')}</span>
                  <ArrowRight size={13} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* MODE 2: 4-Step Find by Company (up to 8 companies) */}
        {activeTab === 'company' ? (
          <div data-testid="find-fund-company-pane" data-step={compStep} className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone="accent">
                {t('r5b23.findFund.stepBadge', { step: compStep, total: 4 })}
              </Badge>
              <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {compStep === 1
                  ? t('r5b23.findFund.compStep1Title', {
                      max: MAX_DISCOVERY_COMPANY_SELECTION,
                      selected: selectedCompanies.length
                    })
                  : compStep === 2
                    ? t('r5b23.findFund.compStep2Title')
                    : compStep === 3
                      ? t('r5b23.findFund.compStep3Title')
                      : t('r5b23.findFund.compStep4Title', {
                          count: companyResults.totalMatchedCount
                        })}
              </span>
            </div>

            {compStep === 1 ? (
              <div className="flex flex-col gap-2.5">
                <input
                  type="text"
                  data-testid="find-fund-company-search"
                  value={companyQuery}
                  onChange={(e) => setCompanyQuery(e.target.value)}
                  placeholder={t('r5b23.findFund.compSearchPlaceholder')}
                  className="fv-input !h-8 !text-[12.5px]"
                />
                {selectedCompanies.length >= MAX_DISCOVERY_COMPANY_SELECTION ? (
                  <div
                    data-testid="find-fund-company-max-notice"
                    className="rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    {t('r5b23.findFund.compMaxReached')}
                  </div>
                ) : null}
                <div className="flex max-h-[240px] flex-wrap gap-1.5 overflow-y-auto pr-1">
                  {filteredCompanies.map((comp) => {
                    const selected = selectedCompanies.includes(comp.symbol)
                    const disabled =
                      !selected && selectedCompanies.length >= MAX_DISCOVERY_COMPANY_SELECTION
                    return (
                      <button
                        key={comp.canonicalKey}
                        type="button"
                        data-testid={`find-fund-company-chip-${comp.symbol}`}
                        disabled={disabled}
                        aria-pressed={selected}
                        onClick={() => toggleCompany(comp.symbol)}
                        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors disabled:opacity-45"
                        style={{
                          backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                          borderColor: selected ? 'var(--accent-border)' : 'var(--border-hairline)',
                          color: selected ? 'var(--accent)' : 'var(--ink-primary)'
                        }}
                      >
                        {selected ? <Check size={11} strokeWidth={2.2} /> : null}
                        <span className="font-mono font-semibold">{comp.symbol}</span>
                        <span className="max-w-[120px] truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {comp.displayName}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ) : null}

            {compStep === 2 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(
                  [
                    { id: 'ALL', labelKey: 'r5b23.findFund.matchAll' },
                    { id: 'ANY', labelKey: 'r5b23.findFund.matchAny' }
                  ] as const
                ).map((modeOpt) => {
                  const active = matchMode === modeOpt.id
                  return (
                    <button
                      key={modeOpt.id}
                      type="button"
                      data-testid={`find-fund-match-${modeOpt.id}`}
                      aria-pressed={active}
                      onClick={() => setMatchMode(modeOpt.id)}
                      className="rounded-[8px] border p-3.5 text-left text-[12.5px] font-semibold"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                        color: active ? 'var(--accent)' : 'var(--ink-primary)'
                      }}
                    >
                      {t(modeOpt.labelKey)}
                    </button>
                  )
                })}
              </div>
            ) : null}

            {compStep === 3 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('r5b23.findFund.filterCurrency')}
                  </label>
                  <select
                    value={compCurrency}
                    onChange={(e) => setCompCurrency(e.target.value as 'all' | CurrencyCode)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    <option value="all">{t('r5b23.findFund.filterAll')}</option>
                    <option value="CNY">CNY</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
                <div className="flex flex-col gap-1">
                  <label className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('r5b23.findFund.filterQuota')}
                  </label>
                  <select
                    value={compQuota}
                    onChange={(e) => setCompQuota(e.target.value as FundDiscoveryQuotaFilter)}
                    className="fv-select !h-8 !text-[12px]"
                  >
                    <option value="all">{t('r5b23.findFund.filterAll')}</option>
                    <option value="open_or_limited">{t('r5b23.findFund.quotaOpenOrLimited')}</option>
                    <option value="open">{t('r5b23.findFund.quotaOpen')}</option>
                    <option value="limited">{t('r5b23.findFund.quotaLimited')}</option>
                  </select>
                </div>
              </div>
            ) : null}

            {compStep === 4 ? (
              <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto pr-1">
                {companyResults.results.length === 0 ? (
                  <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('r5b23.findFund.searchEmpty')}
                  </div>
                ) : (
                  companyResults.results.map((row) =>
                    renderFundActionRow(
                      row.entry,
                      t('r5b23.findFund.matchedCompaniesBadge', {
                        matched: row.matchedCompanyCount,
                        total: row.selectedCompanyCount,
                        pct: `${(row.matchedTotalWeightBps / 100).toFixed(1)}%`
                      })
                    )
                  )
                )}
              </div>
            ) : null}

            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={compStep === 1}
                onClick={() => setCompStep((s) => (s > 1 ? ((s - 1) as 1 | 2 | 3 | 4) : 1))}
                className="fv-btn !h-8"
              >
                <ArrowLeft size={13} />
                <span>{t('r5b23.findFund.prevStep')}</span>
              </button>
              {compStep < 4 ? (
                <button
                  type="button"
                  data-testid="find-fund-comp-next-btn"
                  disabled={compStep === 1 && selectedCompanies.length === 0}
                  onClick={() => setCompStep((s) => (s < 4 ? ((s + 1) as 1 | 2 | 3 | 4) : 4))}
                  className="fv-btn fv-btn-primary !h-8"
                >
                  <span>{t('r5b23.findFund.nextStep')}</span>
                  <ArrowRight size={13} />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* MODE 3: Live Search & Add */}
        {activeTab === 'search' ? (
          <div data-testid="find-fund-search-pane" className="flex flex-col gap-2.5">
            <input
              type="text"
              data-testid="find-fund-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('r5b23.findFund.searchPlaceholder')}
              className="fv-input !h-9 !text-[12.5px]"
            />
            <div className="flex max-h-[340px] flex-col gap-2 overflow-y-auto pr-1">
              {searchMatches.length === 0 ? (
                <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('r5b23.findFund.searchEmpty')}
                </div>
              ) : (
                searchMatches.map((entry) => renderFundActionRow(entry))
              )}
            </div>
          </div>
        ) : null}

        {/* MODE 4: Screenshot OCR Import */}
        {activeTab === 'ocr' ? (
          <div
            data-testid="find-fund-ocr-pane"
            className="flex flex-col items-start gap-3 rounded-[10px] border p-5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <ScanText size={22} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r5b23.findFund.ocrTitle')}
            </div>
            <p className="m-0 text-[12px] leading-[1.55]" style={{ color: 'var(--ink-secondary)' }}>
              {t('r5b23.findFund.ocrDesc')}
            </p>
            <button
              type="button"
              data-testid="find-fund-launch-ocr-btn"
              onClick={handleLaunchOcr}
              className="fv-btn fv-btn-primary !h-8"
            >
              <ScanText size={13.5} />
              <span>{t('r5b23.findFund.ocrLaunchBtn')}</span>
            </button>
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
