import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, BellRing, Filter, RefreshCw, ShieldCheck } from 'lucide-react'
import { formatMoney } from '../../i18n'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export type QdiiQuotaCategory = 'nasdaq100' | 'sp500' | 'tech' | 'global' | 'gold'
export type QdiiQuotaStatus = 'open' | 'limited' | 'suspended' | 'unknown'
export type QdiiQuotaCategoryTab = 'all' | 'my_holdings' | QdiiQuotaCategory
export type QdiiQuotaStatusFilter = 'all' | 'open' | 'limited' | 'suspended'
export type QdiiQuotaSourceQuality =
  | 'CONFIRMED'
  | 'REALTIME_ESTIMATE'
  | 'DELAYED'
  | 'CACHED'
  | 'PARTIAL'
  | 'UNAVAILABLE'

export interface QdiiQuotaItem {
  fundCode: string
  fundName: string
  fundNameZh?: string
  fundNameEn?: string
  fundCompanyZh?: string
  fundCompanyEn?: string
  category: QdiiQuotaCategory
  status: QdiiQuotaStatus
  dailyLimitMinor: number | null
  limitVerified?: boolean
  currency: 'CNY' | 'USD'
  ytdReturnBps: number | null
  oneYearReturnBps: number | null
  limitChangedNoticeKey: string | null
  limitChangeNoticeZh?: string | null
  limitChangeNoticeEn?: string | null
  updatedDate: string
  verifiedAt?: string | null
  sourceQuality?: QdiiQuotaSourceQuality
  probeErrorReason?: string | null
  isLive: boolean
}

export interface QdiiQuotaBoardPanelProps {
  items: readonly QdiiQuotaItem[]
  heldFundCodes: readonly string[]
  alertFundCodes: readonly string[]
  loading: boolean
  privacyBlur: boolean
  onRefresh: () => void
  onToggleQuotaAlert: (fundCode: string) => void
  onSelectFund?: (item: QdiiQuotaItem) => void
}

const CATEGORY_TABS: readonly QdiiQuotaCategoryTab[] = [
  'all',
  'my_holdings',
  'nasdaq100',
  'sp500',
  'tech',
  'global',
  'gold'
]

const STATUS_FILTERS: readonly QdiiQuotaStatusFilter[] = [
  'all',
  'open',
  'limited',
  'suspended'
]

function formatReturnBps(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps)) return '--'
  const pct = bps / 100
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

function statusTone(status: QdiiQuotaStatus): BadgeTone {
  switch (status) {
    case 'open':
      return 'ok'
    case 'limited':
      return 'warn'
    case 'suspended':
      return 'danger'
    case 'unknown':
      return 'neutral'
  }
}

export function QdiiQuotaBoardPanel({
  items,
  heldFundCodes,
  alertFundCodes,
  loading,
  privacyBlur,
  onRefresh,
  onToggleQuotaAlert,
  onSelectFund
}: QdiiQuotaBoardPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isEn = i18n.language === 'en'
  const resolveFundName = (item: QdiiQuotaItem): string =>
    isEn
      ? (item.fundNameEn ?? t(`v1:wavec.funds.${item.fundCode}`, { defaultValue: item.fundName }))
      : (item.fundNameZh ?? t(`v1:wavec.funds.${item.fundCode}`, { defaultValue: item.fundName }))
  const resolveCompanyName = (item: QdiiQuotaItem): string =>
    isEn ? (item.fundCompanyEn ?? '') : (item.fundCompanyZh ?? '')
  const [activeCategory, setActiveCategory] = useState<QdiiQuotaCategoryTab>('all')
  const [statusFilter, setStatusFilter] = useState<QdiiQuotaStatusFilter>('all')

  const heldSet = useMemo(() => new Set(heldFundCodes), [heldFundCodes])
  const alertSet = useMemo(() => new Set(alertFundCodes), [alertFundCodes])

  const liveVerifiedCount = useMemo(
    () => items.filter((i) => i.isLive).length,
    [items]
  )
  const boardFeedState =
    items.length > 0 && liveVerifiedCount === items.length
      ? 'all_live'
      : liveVerifiedCount > 0
        ? 'partial_live'
        : 'cached_offline'
  const recentAlertItems = useMemo(
    () =>
      items.filter(
        (i) =>
          Boolean(i.limitChangedNoticeKey) ||
          Boolean(i.limitChangeNoticeZh) ||
          Boolean(i.limitChangeNoticeEn)
      ),
    [items]
  )

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (activeCategory === 'my_holdings' && !heldSet.has(item.fundCode)) {
        return false
      }
      if (
        activeCategory !== 'all' &&
        activeCategory !== 'my_holdings' &&
        item.category !== activeCategory
      ) {
        return false
      }
      if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false
      }
      return true
    })
  }, [items, activeCategory, statusFilter, heldSet])

  const categoryLabel = (tab: QdiiQuotaCategoryTab): string => {
    switch (tab) {
      case 'all':
        return t('v1:wavec.quota.catAll', { defaultValue: 'All' })
      case 'my_holdings':
        return t('v1:wavec.quota.catMyHoldings', { defaultValue: 'My Holdings' })
      case 'nasdaq100':
        return t('v1:wavec.quota.catNasdaq100', { defaultValue: 'Nasdaq 100' })
      case 'sp500':
        return t('v1:wavec.quota.catSp500', { defaultValue: 'S&P 500' })
      case 'tech':
        return t('v1:wavec.quota.catTech', { defaultValue: 'Tech' })
      case 'global':
        return t('v1:wavec.quota.catGlobal', { defaultValue: 'Global' })
      case 'gold':
        return t('v1:wavec.quota.catGold', { defaultValue: 'Gold' })
    }
  }

  const statusLabel = (st: QdiiQuotaStatusFilter | 'unknown'): string => {
    switch (st) {
      case 'all':
        return t('v1:wavec.quota.statusAll', { defaultValue: 'All Status' })
      case 'open':
        return t('v1:wavec.quota.statusOpen', { defaultValue: 'Open' })
      case 'limited':
        return t('v1:wavec.quota.statusLimited', { defaultValue: 'Limited' })
      case 'suspended':
        return t('v1:wavec.quota.statusSuspended', { defaultValue: 'Suspended' })
      case 'unknown':
        return t('v1:truthP0.quotaStatusUnknown')
    }
  }

  const noticeLabel = (key: string | null): string | null => {
    if (!key) return null
    switch (key) {
      case 'quotaTightened':
        return t('v1:wavec.quota.noticeTightened', { defaultValue: 'Limit Tightened' })
      case 'quotaRelaxed':
        return t('v1:wavec.quota.noticeRelaxed', { defaultValue: 'Limit Raised' })
      case 'quotaSuspended':
        return t('v1:wavec.quota.noticeSuspended', { defaultValue: 'Paused Recently' })
      case 'quotaRestored':
        return t('v1:wavec.quota.noticeRestored', { defaultValue: 'Reopened' })
      default:
        return t('v1:wavec.quota.noticeChanged', { defaultValue: 'Quota Updated' })
    }
  }

  return (
    <section
      data-testid="qdii-quota-board-panel"
      className="fv-panel flex flex-col gap-3.5 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h3
            className="m-0 text-[14px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('v1:wavec.quota.title', {
              defaultValue: 'QDII Subscription Quota & Purchase Limit Board'
            })}
          </h3>
          <Badge
            tone={
              boardFeedState === 'all_live'
                ? 'ok'
                : boardFeedState === 'partial_live'
                  ? 'warn'
                  : 'neutral'
            }
          >
            <span data-testid="qdii-quota-feed-state" data-state={boardFeedState}>
              {boardFeedState === 'all_live'
                ? t('v1:truthP0.quotaAllLive', {
                    live: String(liveVerifiedCount),
                    total: String(items.length)
                  })
                : boardFeedState === 'partial_live'
                  ? t('v1:truthP0.quotaPartialLive', {
                      live: String(liveVerifiedCount),
                      total: String(items.length)
                    })
                  : t('v1:truthP0.quotaCachedOffline', {
                      total: String(items.length)
                    })}
            </span>
          </Badge>
          {items.length > 0 ? (
            <Badge tone="neutral">
              <span data-testid="qdii-quota-count-badge">
                {t('v1:qdiiR4.fundCountMeta', { count: String(items.length) })}
              </span>
            </Badge>
          ) : null}
        </div>

        <button
          type="button"
          data-testid="qdii-quota-refresh-btn"
          onClick={onRefresh}
          disabled={loading}
          className="fv-btn !h-7 px-2.5 text-[12px]"
        >
          <RefreshCw
            size={13}
            strokeWidth={1.85}
            className={loading ? 'fv-spin' : ''}
          />
          <span>
            {loading
              ? t('v1:wavec.quota.refreshing', { defaultValue: 'Refreshing…' })
              : t('v1:wavec.quota.refresh', { defaultValue: 'Refresh' })}
          </span>
        </button>
      </div>

      {recentAlertItems.length > 0 ? (
        <div
          data-testid="qdii-quota-alerts-banner"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-secondary)'
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--status-warn)' }}>
            {t('v1:qdiiR4.noticeBannerTitle', { count: String(recentAlertItems.length) })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {recentAlertItems.slice(0, 6).map((alertItem) => {
              const customNote = isEn ? alertItem.limitChangeNoticeEn : alertItem.limitChangeNoticeZh
              const tag = customNote || noticeLabel(alertItem.limitChangedNoticeKey)
              return (
                <Badge key={`notice-${alertItem.fundCode}`} tone="neutral">
                  <span className="font-mono-num">{alertItem.fundCode}</span>
                  <span>{tag}</span>
                </Badge>
              )
            })}
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label={t('v1:wavec.quota.categoryTabsAria', {
            defaultValue: 'QDII category tabs'
          })}
          className="fv-segmented flex-wrap"
        >
          {CATEGORY_TABS.map((tab) => {
            const active = activeCategory === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                data-testid={`qdii-quota-cat-${tab}`}
                aria-selected={active}
                data-active={active}
                onClick={() => setActiveCategory(tab)}
                className="fv-segmented-btn"
              >
                <span>{categoryLabel(tab)}</span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Filter size={13} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
          {STATUS_FILTERS.map((st) => {
            const active = statusFilter === st
            return (
              <button
                key={st}
                type="button"
                data-testid={`qdii-quota-status-${st}`}
                aria-pressed={active}
                onClick={() => setStatusFilter(st)}
                className={`fv-btn !h-6 !rounded-full px-2.5 text-[11px] ${
                  active ? 'fv-btn-primary' : ''
                }`}
              >
                {statusLabel(st)}
              </button>
            )
          })}
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div
          className="rounded-[var(--radius-sm)] border px-4 py-6 text-center text-[12.5px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-muted)'
          }}
        >
          {t('v1:wavec.quota.empty', {
            defaultValue: 'No QDII funds match the selected category and status filter.'
          })}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12.5px]">
            <thead>
              <tr
                className="border-b text-left text-[11px]"
                style={{
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--ink-muted)'
                }}
              >
                <th className="py-2 pr-3 font-medium">
                  {t('v1:wavec.quota.colFund', { defaultValue: 'Fund' })}
                </th>
                <th className="py-2 pr-3 font-medium">
                  {t('v1:wavec.quota.colStatus', { defaultValue: 'Subscription' })}
                </th>
                <th className="py-2 pr-3 text-right font-medium">
                  {t('v1:wavec.quota.colDailyLimit', { defaultValue: 'Daily Limit' })}
                </th>
                <th className="py-2 pr-3 text-right font-medium">
                  {t('v1:wavec.quota.colOneYear', { defaultValue: '1Y Return' })}
                </th>
                <th className="py-2 pr-3 text-right font-medium">
                  {t('v1:wavec.quota.colYtd', { defaultValue: 'YTD Return' })}
                </th>
                <th className="py-2 text-right font-medium">
                  {t('v1:wavec.quota.colAlert', { defaultValue: 'Alert' })}
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((item) => {
                const isHeld = heldSet.has(item.fundCode)
                const alertActive = alertSet.has(item.fundCode)
                const notice = noticeLabel(item.limitChangedNoticeKey)
                const limitDisplay =
                  item.status === 'suspended'
                    ? t('v1:wavec.quota.limitZero', { defaultValue: 'Suspended' })
                    : item.status === 'unknown'
                      ? t('v1:truthP0.quotaNoLatestData')
                      : item.dailyLimitMinor !== null
                        ? formatMoney(item.dailyLimitMinor, item.currency)
                        : item.limitVerified
                          ? t('v1:wavec.quota.limitUnlimited', { defaultValue: 'Unlimited' })
                          : item.status === 'limited'
                            ? t('v1:truthP0.quotaNoLatestData')
                            : t('v1:truthP0.quotaLimitUnverified')

                return (
                  <tr
                    key={item.fundCode}
                    data-testid={`qdii-quota-row-${item.fundCode}`}
                    className={`fv-table-row ${onSelectFund ? 'cursor-pointer' : ''}`}
                    onClick={() => onSelectFund?.(item)}
                  >
                    <td className="py-2.5 pr-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="font-mono-num text-[12px] font-semibold"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.fundCode}
                        </span>
                        <span
                          className="font-medium"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {resolveFundName(item)}
                        </span>
                        {isHeld ? (
                          <Badge tone="accent">
                            {t('v1:wavec.quota.heldBadge', { defaultValue: 'Held' })}
                          </Badge>
                        ) : null}
                        {notice ? <Badge tone="neutral">{notice}</Badge> : null}
                      </div>
                      <div
                        className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono-num text-[10.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {resolveCompanyName(item) ? <span>{resolveCompanyName(item)}</span> : null}
                        <span>
                          {item.verifiedAt
                            ? t('v1:truthP0.quotaVerifiedAt', {
                                time: item.verifiedAt.slice(0, 16).replace('T', ' ')
                              })
                            : t('v1:wavec.quota.updatedMeta', {
                                defaultValue: 'Updated {{date}}',
                                date: item.updatedDate
                              })}
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 pr-3">
                      <Badge tone={statusTone(item.status)}>
                        {statusLabel(item.status)}
                      </Badge>
                    </td>
                    <td
                      className="py-2.5 pr-3 text-right font-mono-num tabular-nums font-medium"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {item.dailyLimitMinor !== null && item.status !== 'suspended' ? (
                        <MaskedValue value={limitDisplay} forceMask={privacyBlur} />
                      ) : (
                        <span>{limitDisplay}</span>
                      )}
                    </td>
                    <td
                      className="py-2.5 pr-3 text-right font-mono-num tabular-nums font-medium"
                      style={{
                        color:
                          item.oneYearReturnBps === null
                            ? 'var(--ink-muted)'
                            : item.oneYearReturnBps >= 0
                              ? 'var(--pnl-up)'
                              : 'var(--pnl-down)'
                      }}
                    >
                      {formatReturnBps(item.oneYearReturnBps)}
                    </td>
                    <td
                      className="py-2.5 pr-3 text-right font-mono-num tabular-nums"
                      style={{
                        color:
                          item.ytdReturnBps === null
                            ? 'var(--ink-muted)'
                            : item.ytdReturnBps >= 0
                              ? 'var(--pnl-up)'
                              : 'var(--pnl-down)'
                      }}
                    >
                      {formatReturnBps(item.ytdReturnBps)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        data-testid={`qdii-quota-alert-btn-${item.fundCode}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onToggleQuotaAlert(item.fundCode)
                        }}
                        aria-pressed={alertActive}
                        aria-label={t('v1:wavec.quota.toggleAlertAria', {
                          defaultValue: 'Toggle quota change alert for {{code}}',
                          code: item.fundCode
                        })}
                        className="fv-icon-btn"
                        data-active={alertActive}
                      >
                        {alertActive ? (
                          <BellRing size={14} strokeWidth={1.9} />
                        ) : (
                          <Bell size={14} strokeWidth={1.85} />
                        )}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
