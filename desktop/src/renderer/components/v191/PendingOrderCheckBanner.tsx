import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, ExternalLink } from 'lucide-react'
import { formatDate } from '@shared/i18n/runtime'
import type { BrokerPendingOrderCheck } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface PendingOrderCheckBannerProps {
  /** Whether this banner is already mounted inside BrokerLiveHubPanel (controls view-orders navigation). */
  inBrokerHub?: boolean
  onRefreshOrders?: () => void
}

export function PendingOrderCheckBanner({
  inBrokerHub = false,
  onRefreshOrders
}: PendingOrderCheckBannerProps) {
  const { t } = useTranslation('v1')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const brokerLiveConfig = useAppStore((s) => s.brokerLiveConfig)
  const getBrokerLiveConfig = useAppStore((s) => s.getBrokerLiveConfig)
  const getBrokerLiveSnapshot = useAppStore((s) => s.getBrokerLiveSnapshot)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const pushToast = useAppStore((s) => s.pushToast)

  const [acknowledgingId, setAcknowledgingId] = useState<string | null>(null)

  const pendingChecks = brokerLiveConfig?.pendingOrderChecks ?? []
  if (pendingChecks.length === 0) return null

  const handleViewOrders = () => {
    if (inBrokerHub) {
      if (onRefreshOrders) {
        onRefreshOrders()
      } else {
        void getBrokerLiveSnapshot({ forceRefresh: true, includeLocalLedgerDiff: true })
      }
      return
    }
    navigateToViewTab('holdings', 'broker_live')
    void getBrokerLiveSnapshot({ forceRefresh: true, includeLocalLedgerDiff: true })
  }

  const handleConfirmVerifiedItem = async (checkId: string, isInFlight?: boolean) => {
    if (privacyBlur || isInFlight || acknowledgingId) return
    const marketBridge = window.gildstepMarket
    if (typeof marketBridge?.setBrokerReadOnlyLock !== 'function') return
    setAcknowledgingId(checkId)
    try {
      const res = (await marketBridge.setBrokerReadOnlyLock({
        readOnlyLock: true,
        acknowledgePendingCheckId: checkId
      })) as { ok?: boolean } | null | undefined
      if (res && res.ok) {
        await getBrokerLiveConfig()
        const latestChecks = useAppStore.getState().brokerLiveConfig?.pendingOrderChecks ?? []
        if (latestChecks.length === 0) {
          useAppStore.setState({ lastTradeExecutionReceipt: null })
        }
        pushToast({
          tone: 'ok',
          title: t('lab11.pendingCheck.clearedToast')
        })
      }
    } finally {
      setAcknowledgingId(null)
    }
  }

  const providerName = (provider: 'ibkr' | 'schwab') =>
    provider === 'ibkr' ? 'IBKR' : 'Schwab'

  const formatActionLabel = (item: BrokerPendingOrderCheck): string => {
    const sideLabel =
      item.side === 'BUY'
        ? t('lab11.pendingCheck.actions.BUY')
        : item.side === 'SELL'
          ? t('lab11.pendingCheck.actions.SELL')
          : null

    if (item.action === 'CANCEL') {
      return sideLabel
        ? t('lab11.pendingCheck.actions.CANCEL_WITH_SIDE', { side: sideLabel })
        : t('lab11.pendingCheck.actions.CANCEL')
    }
    if (item.action === 'REPLACE') {
      return sideLabel
        ? t('lab11.pendingCheck.actions.REPLACE_WITH_SIDE', { side: sideLabel })
        : t('lab11.pendingCheck.actions.REPLACE')
    }
    if (item.action === 'SELL') {
      return t('lab11.pendingCheck.actions.SELL')
    }
    return t('lab11.pendingCheck.actions.BUY')
  }

  return (
    <section
      role="alert"
      data-testid="pending-order-check-banner"
      className="flex flex-col gap-2.5 rounded-[10px] border px-4 py-3 text-[12px]"
      style={{
        backgroundColor: 'var(--status-warn-soft, var(--bg-subtle))',
        borderColor: 'var(--status-warn-border, var(--border-strong))',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2">
          <AlertTriangle
            size={16}
            strokeWidth={1.9}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--status-warn)' }}
          />
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('lab11.pendingCheck.title')}
              </span>
              <span data-testid="pending-order-check-count">
                <Badge tone="warn">
                  {t('lab11.pendingCheck.countBadge', { count: pendingChecks.length })}
                </Badge>
              </span>
            </div>
            <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {t('lab11.pendingCheck.subtitle')}
            </p>
            {privacyBlur ? (
              <p
                data-testid="pending-order-check-privacy-hint"
                className="m-0 pt-0.5 text-[11px] font-medium"
                style={{ color: 'var(--status-warn)' }}
              >
                {t('lab11.pendingCheck.privacyDisabledHint')}
              </p>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="pending-order-check-view-btn"
            onClick={handleViewOrders}
            className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
          >
            <ExternalLink size={12} strokeWidth={1.85} />
            <span>{t('lab11.pendingCheck.viewOrdersBtn')}</span>
          </button>
        </div>
      </div>

      <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto">
        {pendingChecks.map((item, idx) => (
          <div
            key={privacyBlur ? `masked-check-${idx}` : item.id}
            data-testid={
              privacyBlur
                ? `pending-order-check-row-masked-${idx}`
                : `pending-order-check-row-${item.id}`
            }
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-1.5 font-mono-num text-[11.5px]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="neutral">{providerName(item.provider)}</Badge>
              {item.inFlight ? (
                <span
                  data-testid={
                    privacyBlur
                      ? `pending-order-check-inflight-masked-${idx}`
                      : `pending-order-check-inflight-${item.id}`
                  }
                >
                  <Badge tone="accent">{t('lab11.pendingCheck.inProgressBadge')}</Badge>
                </span>
              ) : null}
              <MaskedValue value={item.maskedAccountSuffix} />
              <span>·</span>
              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue value={`${formatActionLabel(item)} ${item.symbol}`} />
              </span>
              {item.brokerOrderId ? (
                <>
                  <span>·</span>
                  <span>
                    #<MaskedValue value={item.brokerOrderId} />
                  </span>
                </>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                <MaskedValue
                  value={formatDate(locale, item.timestamp, {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit'
                  })}
                />
              </span>
              <button
                type="button"
                data-testid={
                  privacyBlur
                    ? `pending-order-check-confirm-masked-${idx}`
                    : `pending-order-check-confirm-${item.id}`
                }
                disabled={privacyBlur || item.inFlight === true || acknowledgingId !== null}
                onClick={() => void handleConfirmVerifiedItem(item.id, item.inFlight)}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                <CheckCircle2 size={11.5} strokeWidth={1.85} />
                <span>{t('lab11.pendingCheck.verifiedAtBrokerBtn')}</span>
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
