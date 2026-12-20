import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, Database, Info, RefreshCw, ShieldCheck } from 'lucide-react'
import {
  SCHWAB_MOVER_INDICES,
  type BrokerLiveProviderId,
  type BrokerReadableCapabilityStatus,
  type BrokerReadableScopesPreset,
  type IbkrFlexReadableScopes,
  type IbkrGatewayReadableScopes,
  type SchwabMoverIndex,
  type SchwabReadableScopes
} from '@shared/types/domain'
import { formatNumber } from '@shared/i18n/runtime'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { DEFAULT_MASKED_PLACEHOLDER, MaskedValue } from '../common/MaskedValue'

const SCHWAB_SCOPE_KEYS: readonly (keyof SchwabReadableScopes)[] = [
  'accountsAndBalances',
  'positions',
  'orders',
  'transactions',
  'quotes',
  'priceHistory',
  'optionChains',
  'movers',
  'marketHours',
  'instrumentsAndFundamentals'
]

const IBKR_GATEWAY_SCOPE_KEYS: readonly (keyof IbkrGatewayReadableScopes)[] = [
  'accountsAndBalances',
  'positions',
  'orders',
  'executionsAndTrades',
  'quotes',
  'priceHistory',
  'contractInfo',
  'fyiNotifications'
]

const IBKR_FLEX_SCOPE_KEYS: readonly (keyof IbkrFlexReadableScopes)[] = [
  'openPositions',
  'trades',
  'cashTransactions',
  'corporateActions',
  'accountSummary'
]

function capabilityTone(status: BrokerReadableCapabilityStatus): BadgeTone {
  switch (status) {
    case 'ok':
      return 'ok'
    case 'disabled_by_user':
      return 'neutral'
    case 'not_configured':
    case 'unsupported':
      return 'warn'
    case 'error':
      return 'danger'
  }
}

export interface BrokerReadableScopesPanelProps {
  /** Optional initial fundamentals symbol (useful in SSR/privacy regression tests) */
  initialFundamentalSymbol?: string
}

export function BrokerReadableScopesPanel({
  initialFundamentalSymbol = ''
}: BrokerReadableScopesPanelProps) {
  const { t } = useTranslation('v1')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const scopes = useAppStore((s) => s.brokerReadableScopes)
  const feedByProvider = useAppStore((s) => s.brokerReadableFeedByProvider)
  const getBrokerReadableScopes = useAppStore((s) => s.getBrokerReadableScopes)
  const updateBrokerReadableScopes = useAppStore((s) => s.updateBrokerReadableScopes)
  const fetchBrokerReadableFeed = useAppStore((s) => s.fetchBrokerReadableFeed)

  const [savingScope, setSavingScope] = useState(false)
  const [fetchingProvider, setFetchingProvider] = useState<BrokerLiveProviderId | null>(null)
  const [moverIndex, setMoverIndex] = useState<SchwabMoverIndex>('$SPX')
  const [fundamentalSymbol, setFundamentalSymbol] = useState(initialFundamentalSymbol)

  useEffect(() => {
    void getBrokerReadableScopes()
  }, [getBrokerReadableScopes])

  const statusText = (status: BrokerReadableCapabilityStatus): string => {
    switch (status) {
      case 'ok':
        return 'OK'
      case 'disabled_by_user':
        return t('r73.broker.scopesStatusDisabled')
      case 'not_configured':
        return t('r73.broker.scopesStatusNotConfigured')
      case 'unsupported':
        return t('r73.broker.scopesStatusUnsupported')
      case 'error':
        return t('r73.broker.scopesStatusError')
    }
  }

  const handlePreset = async (preset: BrokerReadableScopesPreset) => {
    if (savingScope) return
    setSavingScope(true)
    try {
      await updateBrokerReadableScopes({ preset })
    } finally {
      setSavingScope(false)
    }
  }

  const handleToggleSchwab = async (key: keyof SchwabReadableScopes) => {
    if (savingScope) return
    setSavingScope(true)
    try {
      await updateBrokerReadableScopes({
        schwab: { [key]: !scopes.schwab[key] }
      })
    } finally {
      setSavingScope(false)
    }
  }

  const handleToggleIbkrGateway = async (key: keyof IbkrGatewayReadableScopes) => {
    if (savingScope) return
    setSavingScope(true)
    try {
      await updateBrokerReadableScopes({
        ibkrGateway: { [key]: !scopes.ibkrGateway[key] }
      })
    } finally {
      setSavingScope(false)
    }
  }

  const handleToggleIbkrFlex = async (key: keyof IbkrFlexReadableScopes) => {
    if (savingScope) return
    setSavingScope(true)
    try {
      await updateBrokerReadableScopes({
        ibkrFlex: { [key]: !scopes.ibkrFlex[key] }
      })
    } finally {
      setSavingScope(false)
    }
  }

  const handleFetchFeed = async (provider: BrokerLiveProviderId) => {
    if (fetchingProvider) return
    setFetchingProvider(provider)
    try {
      await fetchBrokerReadableFeed({
        provider,
        symbol: fundamentalSymbol.trim().toUpperCase() || undefined,
        moverIndex
      })
    } finally {
      setFetchingProvider(null)
    }
  }

  const schwabFeed = feedByProvider.schwab ?? null
  const ibkrFeed = feedByProvider.ibkr ?? null

  return (
    <section
      data-testid="broker-readable-scopes-panel"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Database size={14.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r73.broker.scopesCardTitle')}
            </h3>
          </div>
          <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r73.broker.scopesCardSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="broker-scopes-preset-all"
            disabled={savingScope}
            onClick={() => void handlePreset('all')}
            className="fv-btn !h-7 !px-2.5 !text-[11px]"
          >
            {t('r73.broker.scopesPresetAll')}
          </button>
          <button
            type="button"
            data-testid="broker-scopes-preset-reconcile"
            disabled={savingScope}
            onClick={() => void handlePreset('reconcile_only')}
            className="fv-btn !h-7 !px-2.5 !text-[11px]"
          >
            {t('r73.broker.scopesPresetReconcile')}
          </button>
          <button
            type="button"
            data-testid="broker-scopes-preset-default"
            disabled={savingScope}
            onClick={() => void handlePreset('default')}
            className="fv-btn !h-7 !px-2.5 !text-[11px]"
          >
            {t('r73.broker.scopesPresetDefault')}
          </button>
        </div>
      </div>

      {/* 3-Column Scope Matrix: Schwab | IBKR Gateway | IBKR Flex */}
      <div className="grid grid-cols-1 gap-3.5 p-4 lg:grid-cols-3">
        {/* Charles Schwab (10 toggles + honest News unsupported row) */}
        <div
          data-testid="broker-scopes-group-schwab"
          className="flex flex-col gap-2 rounded-[8px] border p-3"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r73.broker.scopesGroupSchwab')}
            </span>
            <Badge tone="accent">10</Badge>
          </div>

          <div className="flex flex-col gap-1.5">
            {SCHWAB_SCOPE_KEYS.map((key) => {
              const checked = Boolean(scopes.schwab[key])
              return (
                <label
                  key={key}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2 py-1 text-[11.5px] hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>{t(`r73.broker.scopesKey.${key}`)}</span>
                  <input
                    type="checkbox"
                    data-testid={`broker-scope-schwab-${key}`}
                    checked={checked}
                    disabled={savingScope}
                    onChange={() => void handleToggleSchwab(key)}
                    className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  />
                </label>
              )
            })}
          </div>

          <div
            data-testid="broker-scope-schwab-no-news-note"
            className="mt-1 flex items-start gap-1.5 rounded-[6px] border px-2.5 py-2 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)'
            }}
          >
            <Info size={12.5} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <div>
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('r73.broker.scopesSchwabNoNewsLabel')}:{' '}
              </span>
              <span>{t('r73.broker.scopesSchwabNoNewsNote')}</span>
            </div>
          </div>
        </div>

        {/* IBKR Client Portal Gateway (8 toggles) */}
        <div
          data-testid="broker-scopes-group-ibkr-gateway"
          className="flex flex-col gap-2 rounded-[8px] border p-3"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r73.broker.scopesGroupIbkrGateway')}
            </span>
            <Badge tone="accent">8</Badge>
          </div>

          <div className="flex flex-col gap-1.5">
            {IBKR_GATEWAY_SCOPE_KEYS.map((key) => {
              const checked = Boolean(scopes.ibkrGateway[key])
              return (
                <label
                  key={key}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2 py-1 text-[11.5px] hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>{t(`r73.broker.scopesKey.${key}`)}</span>
                  <input
                    type="checkbox"
                    data-testid={`broker-scope-ibkrGateway-${key}`}
                    checked={checked}
                    disabled={savingScope}
                    onChange={() => void handleToggleIbkrGateway(key)}
                    className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  />
                </label>
              )
            })}
          </div>
        </div>

        {/* IBKR Flex Web Service (5 toggles) */}
        <div
          data-testid="broker-scopes-group-ibkr-flex"
          className="flex flex-col gap-2 rounded-[8px] border p-3"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r73.broker.scopesGroupIbkrFlex')}
            </span>
            <Badge tone="accent">5</Badge>
          </div>

          <div className="flex flex-col gap-1.5">
            {IBKR_FLEX_SCOPE_KEYS.map((key) => {
              const checked = Boolean(scopes.ibkrFlex[key])
              return (
                <label
                  key={key}
                  className="flex cursor-pointer items-center justify-between gap-2 rounded-[5px] px-2 py-1 text-[11.5px] hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>{t(`r73.broker.scopesKey.${key}`)}</span>
                  <input
                    type="checkbox"
                    data-testid={`broker-scope-ibkrFlex-${key}`}
                    checked={checked}
                    disabled={savingScope}
                    onChange={() => void handleToggleIbkrFlex(key)}
                    className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                  />
                </label>
              )
            })}
          </div>
        </div>
      </div>

      {/* On-Demand Readable Feed Fetch Bar & Privacy-Safe Preview Cards */}
      <div
        className="flex flex-col gap-3 border-t px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Mover Index"
              value={moverIndex}
              onChange={(e) => setMoverIndex(e.target.value as SchwabMoverIndex)}
              className="fv-select !h-7 !w-auto !text-[11.5px]"
            >
              {SCHWAB_MOVER_INDICES.map((idx) => (
                <option key={idx} value={idx}>
                  {idx}
                </option>
              ))}
            </select>
            <input
              type={privacyBlur ? 'password' : 'text'}
              data-testid="broker-scopes-fundamental-symbol-input"
              disabled={privacyBlur}
              value={privacyBlur ? '' : fundamentalSymbol}
              onChange={(e) => setFundamentalSymbol(e.target.value.toUpperCase())}
              placeholder={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : 'AAPL'}
              className="fv-input !h-7 !w-24 font-mono-num !text-[11.5px]"
            />
            <button
              type="button"
              data-testid="broker-scopes-fetch-schwab-btn"
              disabled={fetchingProvider !== null}
              onClick={() => void handleFetchFeed('schwab')}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw
                size={12}
                strokeWidth={1.85}
                className={fetchingProvider === 'schwab' ? 'fv-spin' : ''}
              />
              <span>
                {fetchingProvider === 'schwab'
                  ? t('r73.broker.scopesFetching')
                  : t('r73.broker.scopesFetchSchwabBtn')}
              </span>
            </button>
            <button
              type="button"
              data-testid="broker-scopes-fetch-ibkr-btn"
              disabled={fetchingProvider !== null}
              onClick={() => void handleFetchFeed('ibkr')}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw
                size={12}
                strokeWidth={1.85}
                className={fetchingProvider === 'ibkr' ? 'fv-spin' : ''}
              />
              <span>
                {fetchingProvider === 'ibkr'
                  ? t('r73.broker.scopesFetching')
                  : t('r73.broker.scopesFetchIbkrBtn')}
              </span>
            </button>
          </div>
        </div>

        {/* Schwab Readable Preview Cards (Movers, Market Hours, Fundamentals) */}
        {schwabFeed ? (
          <div
            data-testid="broker-readable-preview-schwab"
            className="grid grid-cols-1 gap-2.5 md:grid-cols-3"
          >
            {schwabFeed.movers ? (
              <div
                className="rounded-[7px] border p-2.5 text-[11.5px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r73.broker.scopesPreviewMovers')}
                  </span>
                  <Badge tone={capabilityTone(schwabFeed.movers.status)}>
                    {statusText(schwabFeed.movers.status)}
                  </Badge>
                </div>
                {schwabFeed.movers.data.length > 0 ? (
                  <div className="space-y-1 font-mono-num">
                    {schwabFeed.movers.data.slice(0, 4).map((m) => (
                      <div key={m.symbol} className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{m.symbol}</span>
                        <span>
                          {m.changePct !== null
                            ? `${m.changePct > 0 ? '+' : ''}${m.changePct.toFixed(2)}%`
                            : '--'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--ink-muted)' }}>{t('r73.broker.scopesEmptyList')}</div>
                )}
              </div>
            ) : null}

            {schwabFeed.marketHours ? (
              <div
                className="rounded-[7px] border p-2.5 text-[11.5px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r73.broker.scopesPreviewMarketHours')}
                  </span>
                  <Badge tone={capabilityTone(schwabFeed.marketHours.status)}>
                    {statusText(schwabFeed.marketHours.status)}
                  </Badge>
                </div>
                {schwabFeed.marketHours.data.length > 0 ? (
                  <div className="space-y-1">
                    {schwabFeed.marketHours.data.slice(0, 4).map((mh, i) => (
                      <div key={`${mh.marketType}-${i}`} className="flex items-center justify-between gap-2">
                        <span>{mh.product || mh.marketType}</span>
                        <Badge tone={mh.isOpen ? 'ok' : 'neutral'}>
                          {mh.isOpen ? 'OPEN' : 'CLOSED'}
                        </Badge>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--ink-muted)' }}>{t('r73.broker.scopesEmptyList')}</div>
                )}
              </div>
            ) : null}

            {schwabFeed.fundamentals ? (
              <div
                className="rounded-[7px] border p-2.5 text-[11.5px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {t('r73.broker.scopesPreviewFundamentals')}
                  </span>
                  <Badge tone={capabilityTone(schwabFeed.fundamentals.status)}>
                    {statusText(schwabFeed.fundamentals.status)}
                  </Badge>
                </div>
                {schwabFeed.fundamentals.data ? (
                  <div className="space-y-1 font-mono-num">
                    <div className="font-semibold">
                      <MaskedValue value={schwabFeed.fundamentals.data.symbol} />
                    </div>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      P/E:{' '}
                      {schwabFeed.fundamentals.data.peRatio !== null
                        ? formatNumber(locale, schwabFeed.fundamentals.data.peRatio, {
                            maximumFractionDigits: 2
                          })
                        : '--'}{' '}
                      · EPS:{' '}
                      {schwabFeed.fundamentals.data.eps !== null
                        ? formatNumber(locale, schwabFeed.fundamentals.data.eps, {
                            maximumFractionDigits: 2
                          })
                        : '--'}
                    </div>
                  </div>
                ) : (
                  <div style={{ color: 'var(--ink-muted)' }}>{t('r73.broker.scopesEmptyList')}</div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* IBKR Readable Preview Cards (7D Verified Executions & IBKR FYI Notifications — strictly privacy-masked!) */}
        {ibkrFeed ? (
          <div
            data-testid="broker-readable-preview-ibkr"
            className="grid grid-cols-1 gap-2.5 md:grid-cols-2"
          >
            {ibkrFeed.executions ? (
              <div
                data-testid="broker-readable-preview-executions"
                className="rounded-[7px] border p-2.5 text-[11.5px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <ShieldCheck size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span>{t('r73.broker.scopesPreviewExecutions')}</span>
                  </div>
                  <Badge tone={capabilityTone(ibkrFeed.executions.status)}>
                    {statusText(ibkrFeed.executions.status)}
                  </Badge>
                </div>
                {ibkrFeed.executions.data.length > 0 ? (
                  <div className="space-y-1 font-mono-num">
                    {ibkrFeed.executions.data.slice(0, 5).map((ex, idx) => (
                      <div
                        key={privacyBlur ? `masked-ex-${idx}` : ex.executionId}
                        className="flex flex-wrap items-center justify-between gap-1.5"
                      >
                        <span>
                          <MaskedValue value={ex.symbol} /> · <MaskedValue value={ex.side} /> ·{' '}
                          <MaskedValue value={ex.accountId} />
                        </span>
                        <span>
                          <MaskedValue
                            value={`${formatNumber(locale, ex.quantity, { maximumFractionDigits: 4 })} @ ${ex.currency} ${formatNumber(locale, ex.price, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}
                          />
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--ink-muted)' }}>{t('r73.broker.scopesEmptyList')}</div>
                )}
              </div>
            ) : null}

            {ibkrFeed.fyiNotifications ? (
              <div
                data-testid="broker-readable-preview-fyi"
                className="rounded-[7px] border p-2.5 text-[11.5px]"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1.5 flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <Bell size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <span>{t('r73.broker.scopesPreviewFyi')}</span>
                    <Badge tone="neutral">
                      {t('r73.broker.scopesUnreadCount', {
                        count: ibkrFeed.fyiNotifications.data.unreadCount
                      })}
                    </Badge>
                  </div>
                  <Badge tone={capabilityTone(ibkrFeed.fyiNotifications.status)}>
                    {statusText(ibkrFeed.fyiNotifications.status)}
                  </Badge>
                </div>
                {ibkrFeed.fyiNotifications.data.items.length > 0 ? (
                  <div className="space-y-1.5">
                    {ibkrFeed.fyiNotifications.data.items.slice(0, 4).map((item, idx) => (
                      <div
                        key={privacyBlur ? `masked-fyi-${idx}` : item.id}
                        className="rounded-[5px] border px-2 py-1"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={item.title} />
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                          <MaskedValue value={item.body} />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ color: 'var(--ink-muted)' }}>{t('r73.broker.scopesEmptyList')}</div>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}
