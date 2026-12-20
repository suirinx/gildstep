import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  ShieldAlert,
  ShieldCheck,
  X
} from 'lucide-react'
import type {
  BrokerLiveOrderType,
  BrokerLiveProviderId,
  BrokerTradeAction,
  BrokerTradeSource,
  PendingIbkrReplyChallenge
} from '@shared/types/domain'
import { formatNumber } from '@shared/i18n/runtime'
import { formatMoney, useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

export interface BrokerTradeApprovalModalProps {
  /** Optional deterministic timestamp override for unit/SSR tests */
  nowMs?: number
}

function actionTone(action: BrokerTradeAction): BadgeTone {
  switch (action) {
    case 'BUY':
      return 'ok'
    case 'SELL':
      return 'danger'
    case 'REPLACE':
      return 'warn'
    case 'CANCEL':
      return 'accent'
  }
}

function sourceTone(source: BrokerTradeSource): BadgeTone {
  switch (source) {
    case 'mcp':
      return 'danger'
    case 'local_ai':
      return 'warn'
    case 'ui':
      return 'accent'
  }
}

export function BrokerTradeApprovalModal({ nowMs }: BrokerTradeApprovalModalProps) {
  const { t } = useTranslation('shell')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const isLocked = useAppStore((s) => s.security.isLocked)
  const pendingTradeApprovals = useAppStore((s) => s.pendingTradeApprovals)
  const pendingIbkrReplies = useAppStore((s) => s.pendingIbkrReplies)
  const resolvingBrokerTradeApproval = useAppStore((s) => s.resolvingBrokerTradeApproval)
  const pushPendingTradeApproval = useAppStore((s) => s.pushPendingTradeApproval)
  const resolveLiveTradeApproval = useAppStore((s) => s.resolveLiveTradeApproval)
  const listPendingIbkrReplies = useAppStore((s) => s.listPendingIbkrReplies)
  const resolveIbkrOrderReply = useAppStore((s) => s.resolveIbkrOrderReply)
  const setPendingIbkrReplies = useAppStore((s) => s.setPendingIbkrReplies)
  const pushToast = useAppStore((s) => s.pushToast)
  const systemText = useSystemText()

  const [tickNowMs, setTickNowMs] = useState(() => nowMs ?? Date.now())
  const [confirmedApprovalId, setConfirmedApprovalId] = useState<string | null>(null)
  const [confirmedReplyKey, setConfirmedReplyKey] = useState<string | null>(null)
  const [resolvingId, setResolvingId] = useState<string | null>(null)

  // Subscribe cleanly to main-process Plan A approval & IBKR reply push events while mounted
  useEffect(() => {
    const api = window.folioApi
    if (!api) return
    const unsubs: Array<() => void> = []
    if (typeof api.onBrokerTradeApprovalRequested === 'function') {
      unsubs.push(
        api.onBrokerTradeApprovalRequested((approval) => {
          pushPendingTradeApproval(approval)
        })
      )
    }
    if (typeof api.onBrokerIbkrRepliesUpdated === 'function') {
      unsubs.push(
        api.onBrokerIbkrRepliesUpdated((replies) => {
          setPendingIbkrReplies(replies)
        })
      )
    }
    if (!isLocked && typeof api.listPendingIbkrReplies === 'function') {
      void listPendingIbkrReplies()
    }
    return () => {
      for (const fn of unsubs) fn()
    }
  }, [isLocked, listPendingIbkrReplies, pushPendingTradeApproval, setPendingIbkrReplies])

  // Clear pending IBKR reply state immediately when vault locks
  useEffect(() => {
    if (isLocked) {
      setPendingIbkrReplies([])
      setConfirmedReplyKey(null)
    }
  }, [isLocked, setPendingIbkrReplies])

  const pending = pendingTradeApprovals.find((item) => item.status === 'pending') ?? null
  const activeIbkrReply: PendingIbkrReplyChallenge | null =
    !pending && pendingIbkrReplies.length > 0 ? pendingIbkrReplies[0] : null

  useEffect(() => {
    if (nowMs !== undefined || (!pending && !activeIbkrReply)) return
    setTickNowMs(Date.now())
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        setTickNowMs(Date.now())
      }
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setTickNowMs(Date.now())
    }, 1000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      window.clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [activeIbkrReply, nowMs, pending])

  if (!pending && !activeIbkrReply) return null

  const effectiveNow = nowMs ?? tickNowMs

  const originLabel = (source: BrokerTradeSource): string => {
    switch (source) {
      case 'mcp':
        return t('brokerTradeApproval.originMcp', { defaultValue: 'MCP Agent' })
      case 'local_ai':
        return t('brokerTradeApproval.originLocalAi', { defaultValue: 'Local AI' })
      case 'ui':
        return t('brokerTradeApproval.originUi', { defaultValue: 'Manual UI' })
    }
  }

  const brokerLabel = (provider: BrokerLiveProviderId): string => {
    switch (provider) {
      case 'ibkr':
        return t('brokerTradeApproval.brokerIbkr', { defaultValue: 'Interactive Brokers' })
      case 'schwab':
        return t('brokerTradeApproval.brokerSchwab', { defaultValue: 'Charles Schwab' })
    }
  }

  const actionLabel = (action: BrokerTradeAction): string => {
    switch (action) {
      case 'BUY':
        return t('brokerTradeApproval.actionBuy', { defaultValue: 'BUY' })
      case 'SELL':
        return t('brokerTradeApproval.actionSell', { defaultValue: 'SELL' })
      case 'REPLACE':
        return t('brokerTradeApproval.actionReplace', { defaultValue: 'REPLACE' })
      case 'CANCEL':
        return t('brokerTradeApproval.actionCancel', { defaultValue: 'CANCEL' })
    }
  }

  const orderTypeLabel = (orderType: BrokerLiveOrderType): string => {
    switch (orderType) {
      case 'MKT':
        return t('brokerTradeApproval.orderTypeMkt', { defaultValue: 'Market' })
      case 'LMT':
        return t('brokerTradeApproval.orderTypeLmt', { defaultValue: 'Limit' })
      case 'STP':
        return t('brokerTradeApproval.orderTypeStp', { defaultValue: 'Stop' })
      case 'STP_LMT':
        return t('brokerTradeApproval.orderTypeStpLmt', { defaultValue: 'Stop Limit' })
    }
  }

  const formatUnitPrice = (price: number | null | undefined, currency: string): string => {
    if (price === null || price === undefined || !Number.isFinite(price)) return '--'
    return `${currency} ${formatNumber(locale, price, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 4
    })}`
  }

  // Interactive IBKR CONFIRMATION_REQUIRED Reply Challenge Modal
  if (!pending && activeIbkrReply) {
    const replyKey = `${activeIbkrReply.approvalId}:${activeIbkrReply.replyId}`
    const replyExpiresMs = Date.parse(activeIbkrReply.expiresAt)
    const replyRemainingSec = Number.isFinite(replyExpiresMs)
      ? Math.max(0, Math.ceil((replyExpiresMs - effectiveNow) / 1000))
      : 0
    const replyExpired = replyRemainingSec <= 0
    const replyResolving = resolvingBrokerTradeApproval || resolvingId === replyKey
    const replyConfirmed = confirmedReplyKey === replyKey
    const replyBlockedByPrivacy = privacyBlur
    const replyCurrency = activeIbkrReply.intent.resolvedCurrency ?? activeIbkrReply.intent.currency
    const replyPriceText =
      activeIbkrReply.intent.orderType === 'STP_LMT' ||
      (activeIbkrReply.intent.limitPrice !== null && activeIbkrReply.intent.stopPrice !== null)
        ? `${t('v1:r73.broker.approvalLimitLabel')}: ${formatUnitPrice(activeIbkrReply.intent.limitPrice, replyCurrency)} · ${t('v1:r73.broker.approvalStopLabel')}: ${formatUnitPrice(activeIbkrReply.intent.stopPrice, replyCurrency)}`
        : activeIbkrReply.intent.limitPrice !== null
          ? formatUnitPrice(activeIbkrReply.intent.limitPrice, replyCurrency)
          : activeIbkrReply.intent.stopPrice !== null
            ? formatUnitPrice(activeIbkrReply.intent.stopPrice, replyCurrency)
            : formatUnitPrice(activeIbkrReply.preview.estimatedPrice, replyCurrency)

    const handleResolveIbkrReply = async (decision: 'confirm' | 'decline') => {
      if (replyResolving) return
      if (decision === 'confirm' && (!replyConfirmed || replyExpired || replyBlockedByPrivacy)) return
      setResolvingId(replyKey)
      try {
        const res = await resolveIbkrOrderReply({
          approvalId: activeIbkrReply.approvalId,
          replyId: activeIbkrReply.replyId,
          nonce: activeIbkrReply.nonce,
          decision,
          humanConfirmedCheckbox: decision === 'confirm' ? replyConfirmed : false
        })
        if (!res) return
        if (!res.ok) {
          if (res.error !== 'LOCKED') {
            pushToast({
              tone: 'danger',
              title: t('brokerTradeApproval.resolveFailedTitle', {
                defaultValue: 'Trade approval failed'
              }),
              description: privacyBlur
                ? ipcErrorText(res.error, locale)
                : res.message
                  ? systemText(res.message)
                  : ipcErrorText(res.error, locale)
            })
          }
          return
        }
        setConfirmedReplyKey(null)
        const receipt = res.data
        if (receipt.status === 'declined' || receipt.status === 'rejected') {
          pushToast({
            tone: 'info',
            title: t('v1:r73.broker.declinedToast', { symbol: receipt.symbol })
          })
        } else if (receipt.status === 'confirmation_required' || receipt.replyId) {
          pushToast({
            tone: 'warn',
            title: t('v1:r73.broker.ibkrConfirmRequiredTitle'),
            description: privacyBlur
              ? undefined
              : t('v1:r73.broker.ibkrConfirmRequiredDesc', {
                  replyId: receipt.replyId ?? '--',
                  message: systemText(receipt.replyMessage ?? receipt.message ?? '')
                })
          })
        } else if (receipt.status === 'approved_cancel_requested') {
          pushToast({
            tone: 'ok',
            title: t('v1:r73.broker.cancelRequestedToast', { symbol: receipt.symbol })
          })
        } else if (receipt.status === 'unverified_reconcile_required') {
          pushToast({
            tone: 'warn',
            title: t('v1:lab11.pendingCheck.reconcileToastGeneric')
          })
        } else if (receipt.status === 'approved_executed') {
          pushToast({
            tone: 'ok',
            title: t('brokerTradeApproval.executedToast', {
              symbol: receipt.symbol,
              defaultValue: 'Submitted live order for {{symbol}}'
            }),
            description:
              !privacyBlur && receipt.brokerOrderId
                ? t('brokerTradeApproval.brokerOrderIdMeta', {
                    orderId: receipt.brokerOrderId,
                    defaultValue: 'Broker Order ID: {{orderId}}'
                  })
                : undefined
          })
        }
      } finally {
        setResolvingId(null)
      }
    }

    return (
      <Dialog
        open
        onClose={() => {
          if (!replyResolving) {
            void handleResolveIbkrReply('decline')
          }
        }}
        closeOnBackdrop={false}
        widthClass="max-w-[580px]"
        title={t('v1:r73.broker.ibkrReplyModalTitle')}
        description={t('v1:r73.broker.ibkrReplyModalDesc')}
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              <MaskedValue value={`Reply #${activeIbkrReply.replyId}`} />
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="ibkr-reply-decline-btn"
                disabled={replyResolving}
                onClick={() => void handleResolveIbkrReply('decline')}
                className="fv-btn"
              >
                <X size={13.5} strokeWidth={1.85} />
                <span>{t('v1:r73.broker.ibkrReplyDeclineBtn')}</span>
              </button>
              <button
                type="button"
                data-testid="ibkr-reply-confirm-btn"
                disabled={!replyConfirmed || replyResolving || replyExpired || replyBlockedByPrivacy}
                onClick={() => void handleResolveIbkrReply('confirm')}
                className="fv-btn fv-btn-danger"
              >
                <ShieldCheck size={13.5} strokeWidth={1.9} />
                <span>{t('v1:r73.broker.ibkrReplyConfirmBtn')}</span>
              </button>
            </div>
          </div>
        }
      >
        <div
          data-testid="ibkr-reply-challenge-modal"
          data-approval-id={activeIbkrReply.approvalId}
          data-step={activeIbkrReply.stepNumber}
          className="flex flex-col gap-3.5"
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3.5 py-2.5"
            style={{
              backgroundColor: replyExpired ? 'var(--status-danger-soft)' : 'var(--status-warn-soft)',
              borderColor: replyExpired ? 'var(--status-danger-border)' : 'var(--status-warn-border)'
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <ShieldAlert
                size={15}
                strokeWidth={1.9}
                style={{ color: replyExpired ? 'var(--status-danger)' : 'var(--status-warn)' }}
              />
              <Badge tone="neutral">{brokerLabel('ibkr')}</Badge>
              <Badge tone="warn">
                {t('v1:r73.broker.ibkrReplyStepBadge', { step: activeIbkrReply.stepNumber })}
              </Badge>
              <Badge tone={actionTone(activeIbkrReply.intent.action)}>
                {actionLabel(activeIbkrReply.intent.action)}
              </Badge>
            </div>
            <span
              data-testid="ibkr-reply-countdown"
              className="inline-flex items-center gap-1 font-mono-num text-[11.5px] font-semibold"
              style={{
                color:
                  replyExpired || replyRemainingSec <= 15
                    ? 'var(--status-danger)'
                    : 'var(--status-warn)'
              }}
            >
              <Clock size={12} strokeWidth={1.9} />
              <span>
                {replyExpired
                  ? t('brokerTradeApproval.expiredLabel', { defaultValue: 'Expired' })
                  : t('brokerTradeApproval.countdownLabel', {
                      seconds: replyRemainingSec,
                      defaultValue: 'Expires in {{seconds}}s'
                    })}
              </span>
            </span>
          </div>

          {/* Frozen Order Summary */}
          <div
            className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] border sm:grid-cols-3"
            style={{
              borderColor: 'var(--border-hairline)',
              backgroundColor: 'var(--border-hairline)'
            }}
          >
            <div className="px-3 py-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.fieldSymbol', { defaultValue: 'Symbol' })}
              </div>
              <div className="mt-0.5 font-mono-num text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {activeIbkrReply.intent.symbol}
              </div>
              {activeIbkrReply.intent.conid ? (
                <div className="mt-0.5 font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  conid {activeIbkrReply.intent.conid}
                  {activeIbkrReply.intent.resolvedExchange ? ` · ${activeIbkrReply.intent.resolvedExchange}` : ''}
                  {` · ${replyCurrency}`}
                </div>
              ) : null}
            </div>
            <div className="px-3 py-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.fieldAccount', { defaultValue: 'Account' })}
              </div>
              <div className="mt-0.5 font-mono-num text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue value={activeIbkrReply.accountId} />
              </div>
            </div>
            <div className="px-3 py-2" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.fieldQuantity', { defaultValue: 'Quantity' })}
              </div>
              <div className="mt-0.5 font-mono-num text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue
                  value={formatNumber(locale, activeIbkrReply.intent.quantity ?? activeIbkrReply.preview.quantity, {
                    maximumFractionDigits: 8
                  })}
                />
              </div>
            </div>
            <div className="px-3 py-2 sm:col-span-3" style={{ backgroundColor: 'var(--bg-surface)' }}>
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.fieldPriceType', { defaultValue: 'Price / Order Type' })}
              </div>
              <div className="mt-0.5 font-mono-num text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue value={replyPriceText} />
                {activeIbkrReply.intent.orderType ? (
                  <span className="ml-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {orderTypeLabel(activeIbkrReply.intent.orderType)} · {activeIbkrReply.intent.tif ?? 'DAY'}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          {/* Broker Risk Prompt Messages (masked when privacyBlur is active) */}
          <div
            data-testid="ibkr-reply-messages-box"
            className="space-y-1.5 rounded-[8px] border px-3.5 py-3 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--status-warn)' }}>
              <AlertTriangle size={13.5} strokeWidth={1.9} />
              <span>{t('v1:r73.broker.ibkrReplyMessagesHeading')}</span>
            </div>
            <ul className="m-0 list-disc space-y-1 pl-4 text-[12px]">
              {activeIbkrReply.replyMessages.map((msg, idx) => (
                <li key={idx}>
                  <MaskedValue value={systemText(msg)} />
                </li>
              ))}
            </ul>
          </div>

          {replyBlockedByPrivacy ? (
            <div
              role="alert"
              data-testid="ibkr-reply-privacy-block-banner"
              className="flex items-start gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
              <span>{t('v1:r73.broker.ibkrReplyPrivacyBlock')}</span>
            </div>
          ) : null}

          <label
            className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border px-3.5 py-3 text-[12px]"
            style={{
              backgroundColor: replyConfirmed ? 'var(--status-danger-soft)' : 'var(--bg-surface)',
              borderColor: replyConfirmed ? 'var(--status-danger-border)' : 'var(--border-strong)'
            }}
          >
            <input
              type="checkbox"
              data-testid="ibkr-reply-checkbox"
              checked={replyConfirmed}
              disabled={replyResolving || replyExpired || replyBlockedByPrivacy}
              onChange={(e) => setConfirmedReplyKey(e.target.checked ? replyKey : null)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--status-danger)]"
            />
            <span className="leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
              {t('v1:r73.broker.ibkrReplyCheckboxLabel')}
            </span>
          </label>
        </div>
      </Dialog>
    )
  }

  if (!pending) return null

  const expiresAtMs = Date.parse(pending.expiresAt)
  const remainingSeconds = Number.isFinite(expiresAtMs)
    ? Math.max(0, Math.ceil((expiresAtMs - effectiveNow) / 1000))
    : 0
  const isExpired = remainingSeconds <= 0
  const isResolving = resolvingBrokerTradeApproval || resolvingId === pending.approvalId
  const humanConfirmed = confirmedApprovalId === pending.approvalId
  const isDemo = pending.mode === 'demo'
  const blockedByPrivacyMask = !isDemo && privacyBlur

  const preview = pending.preview
  const isDualStopLimit =
    preview.orderType === 'STP_LMT' ||
    (preview.limitPrice !== null && preview.stopPrice !== null)
  const priceDisplay = isDualStopLimit
    ? `${t('v1:r73.broker.approvalLimitLabel')}: ${formatUnitPrice(preview.limitPrice, preview.currency)} · ${t('v1:r73.broker.approvalStopLabel')}: ${formatUnitPrice(preview.stopPrice, preview.currency)}`
    : preview.limitPrice !== null
      ? formatUnitPrice(preview.limitPrice, preview.currency)
      : preview.stopPrice !== null
        ? formatUnitPrice(preview.stopPrice, preview.currency)
        : formatUnitPrice(preview.estimatedPrice, preview.currency)

  const weightAssessed =
    preview.weightImpactStatus !== 'unassessed' &&
    preview.currentPositionWeightPct !== null &&
    preview.postTradePositionWeightPct !== null &&
    preview.weightDeltaPct !== null
  const weightDeltaSign =
    weightAssessed && preview.weightDeltaPct !== null && preview.weightDeltaPct > 0 ? '+' : ''
  const weightDeltaFormatted =
    weightAssessed && preview.weightDeltaPct !== null
      ? `${weightDeltaSign}${formatNumber(locale, preview.weightDeltaPct, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2
        })}%`
      : '--'
  const weightUnassessedReasonText =
    preview.weightImpactReasonCode === 'MISSING_FX_RATE'
      ? t('v1:r73.broker.weightReasonMissingFx')
      : t('v1:r73.broker.weightReasonMissingVal')
  const resolvedConid = pending.intent.conid ?? preview.resolvedConid ?? null
  const resolvedExchange = pending.intent.resolvedExchange ?? preview.resolvedExchange ?? null
  const resolvedCurrency = pending.intent.resolvedCurrency ?? preview.resolvedCurrency ?? preview.currency

  const localizePreviewWarning = (warning: string): string => {
    const trimmed = warning.trim()
    if (
      (isDemo || preview.source === 'demo_simulated') &&
      /^demo\s+(preview\s+mode|simulation\s+preview)/i.test(trimmed)
    ) {
      return t('brokerTradeApproval.demoSimulatedWarning', {
        defaultValue:
          'Demo Preview Mode: What-If calculation is simulated locally with zero broker API traffic.'
      })
    }
    const concMatch = trimmed.match(
      /^Post-trade concentration in ([A-Z0-9._-]+) reaches ([\d.]+)%/i
    )
    if (concMatch) {
      return t('brokerTradeApproval.concentrationWarning', {
        symbol: concMatch[1],
        pct: concMatch[2],
        defaultValue:
          'Post-trade concentration in {{symbol}} reaches {{pct}}% (>= 20% single-name guardrail).'
      })
    }
    return systemText(warning)
  }

  const handleResolve = async (decision: 'approve' | 'reject') => {
    if (isResolving) return
    if (decision === 'approve' && (!humanConfirmed || isExpired || blockedByPrivacyMask)) return
    setResolvingId(pending.approvalId)
    try {
      const res = await resolveLiveTradeApproval({
        approvalId: pending.approvalId,
        nonce: pending.nonce,
        decision,
        humanConfirmedCheckbox: decision === 'approve' ? humanConfirmed : false,
        expectedDigest: pending.digest
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('brokerTradeApproval.resolveFailedTitle', {
              defaultValue: 'Trade approval failed'
            }),
            description: privacyBlur
              ? ipcErrorText(res.error, locale)
              : res.message
                ? systemText(res.message)
                : ipcErrorText(res.error, locale)
          })
        }
        return
      }

      setConfirmedApprovalId(null)
      const receipt = res.data as typeof res.data & {
        replyId?: string | null
        replyMessage?: string | null
      }
      const normalizedStatus = String(receipt.status ?? '').toLowerCase()
      if (normalizedStatus === 'rejected') {
        pushToast({
          tone: 'info',
          title: t('brokerTradeApproval.rejectedToast', {
            symbol: receipt.symbol,
            defaultValue: 'Rejected order request for {{symbol}}'
          })
        })
      } else if (normalizedStatus === 'approved_demo_simulated') {
        pushToast({
          tone: 'ok',
          title: t('brokerTradeApproval.demoExecutedToast', {
            symbol: receipt.symbol,
            defaultValue: 'Demo trade simulated for {{symbol}} (no live broker call)'
          })
        })
      } else if (
        normalizedStatus === 'confirmation_required' ||
        Boolean(receipt.replyId)
      ) {
        pushToast({
          tone: 'warn',
          title: t('v1:r73.broker.ibkrConfirmRequiredTitle'),
          description: privacyBlur
            ? undefined
            : t('v1:r73.broker.ibkrConfirmRequiredDesc', {
                replyId: receipt.replyId ?? '--',
                message: systemText(receipt.replyMessage ?? receipt.message ?? '')
              })
        })
      } else if (normalizedStatus === 'declined') {
        pushToast({
          tone: 'info',
          title: t('v1:r73.broker.declinedToast', { symbol: receipt.symbol })
        })
      } else if (normalizedStatus === 'approved_cancel_requested') {
        pushToast({
          tone: 'ok',
          title: t('v1:r73.broker.cancelRequestedToast', { symbol: receipt.symbol })
        })
      } else if (normalizedStatus === 'unverified_reconcile_required') {
        pushToast({
          tone: 'warn',
          title: t('v1:lab11.pendingCheck.reconcileToastGeneric')
        })
      } else if (normalizedStatus === 'approved_executed') {
        pushToast({
          tone: 'ok',
          title: t('brokerTradeApproval.executedToast', {
            symbol: receipt.symbol,
            defaultValue: 'Submitted live order for {{symbol}}'
          }),
          description:
            !privacyBlur && receipt.brokerOrderId
              ? t('brokerTradeApproval.brokerOrderIdMeta', {
                  orderId: receipt.brokerOrderId,
                  defaultValue: 'Broker Order ID: {{orderId}}'
                })
              : undefined
        })
      } else {
        pushToast({
          tone: 'danger',
          title: t('brokerTradeApproval.resolveFailedTitle', {
            defaultValue: 'Trade approval failed'
          }),
          description: privacyBlur ? undefined : systemText(receipt.message)
        })
      }
    } finally {
      setResolvingId(null)
    }
  }

  return (
    <Dialog
      open={Boolean(pending)}
      onClose={() => {
        if (!isResolving) {
          void handleResolve('reject')
        }
      }}
      closeOnBackdrop={false}
      widthClass="max-w-[580px]"
      title={t('brokerTradeApproval.modalTitle', {
        defaultValue: 'Review order'
      })}
      description={t('brokerTradeApproval.modalDesc', {
        defaultValue:
          'Live broker orders and cancellations never execute automatically. Review What-If impact before confirming.'
      })}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span
            className="font-mono-num text-[11px]"
            style={{ color: 'var(--ink-muted)' }}
          >
            {t('brokerTradeApproval.digestLabel', {
              digest: pending.digest.slice(0, 12),
              defaultValue: 'Digest {{digest}}'
            })}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="broker-approval-reject-btn"
              disabled={isResolving}
              onClick={() => void handleResolve('reject')}
              className="fv-btn"
            >
              <X size={13.5} strokeWidth={1.85} />
              <span>
                {t('brokerTradeApproval.rejectBtn', { defaultValue: 'Reject / Cancel' })}
              </span>
            </button>
            <button
              type="button"
              data-testid="broker-approval-confirm-btn"
              disabled={!humanConfirmed || isResolving || isExpired || blockedByPrivacyMask}
              onClick={() => void handleResolve('approve')}
              className="fv-btn fv-btn-danger"
            >
              <ShieldCheck size={13.5} strokeWidth={1.9} />
              <span>
                {isResolving
                  ? t('brokerTradeApproval.submittingBtn', { defaultValue: 'Submitting…' })
                  : t('brokerTradeApproval.confirmBtn', {
                      defaultValue: 'Confirm & Submit to Live Broker API'
                    })}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div
        data-testid="broker-trade-approval-modal"
        data-approval-id={pending.approvalId}
        data-source={pending.source}
        data-provider={pending.intent.provider}
        data-action={pending.intent.action}
        data-mode={pending.mode}
        className="flex flex-col gap-3.5"
      >
        {/* Origin, Broker, Action & Live 90s Countdown Header Strip */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3.5 py-2.5"
          style={{
            backgroundColor: isExpired
              ? 'var(--status-danger-soft)'
              : 'var(--status-warn-soft)',
            borderColor: isExpired
              ? 'var(--status-danger-border)'
              : 'var(--status-warn-border)'
          }}
        >
          <div className="flex flex-wrap items-center gap-1.5">
            <ShieldAlert
              size={15}
              strokeWidth={1.9}
              style={{
                color: isExpired ? 'var(--status-danger)' : 'var(--status-warn)'
              }}
            />
            <span data-testid="broker-approval-origin-badge">
              <Badge tone={sourceTone(pending.source)}>{originLabel(pending.source)}</Badge>
            </span>
            <Badge tone="neutral">{brokerLabel(pending.intent.provider)}</Badge>
            <Badge tone={actionTone(pending.intent.action)}>
              {actionLabel(pending.intent.action)}
            </Badge>
            {isDemo ? (
              <Badge tone="accent">
                {t('brokerTradeApproval.demoBadge', { defaultValue: 'Demo Simulation' })}
              </Badge>
            ) : null}
            {pendingTradeApprovals.length > 1 ? (
              <Badge tone="neutral">
                {t('brokerTradeApproval.queueCounter', {
                  count: pendingTradeApprovals.length,
                  defaultValue: '{{count}} pending'
                })}
              </Badge>
            ) : null}
          </div>

          <span
            data-testid="broker-approval-countdown"
            className="inline-flex items-center gap-1 font-mono-num text-[11.5px] font-semibold"
            style={{
              color:
                isExpired || remainingSeconds <= 15
                  ? 'var(--status-danger)'
                  : 'var(--status-warn)'
            }}
          >
            <Clock size={12} strokeWidth={1.9} />
            <span>
              {isExpired
                ? t('brokerTradeApproval.expiredLabel', { defaultValue: 'Expired' })
                : t('brokerTradeApproval.countdownLabel', {
                    seconds: remainingSeconds,
                    defaultValue: 'Expires in {{seconds}}s'
                  })}
            </span>
          </span>
        </div>

        {/* Core Order Ticket Summary Grid */}
        <div
          className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] border sm:grid-cols-3"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--border-hairline)'
          }}
        >
          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldSymbol', { defaultValue: 'Symbol' })}
            </div>
            <div
              className="mt-0.5 font-mono-num text-[14px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {pending.intent.symbol}
            </div>
            {resolvedConid || resolvedExchange ? (
              <div
                data-testid="broker-approval-contract-identity"
                className="mt-0.5 font-mono-num text-[10.5px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                {resolvedConid ? `conid ${resolvedConid}` : t('v1:r73.broker.contractIdentityLabel')}
                {resolvedExchange ? ` · ${resolvedExchange}` : ''}
                {resolvedCurrency ? ` · ${resolvedCurrency}` : ''}
              </div>
            ) : null}
            {pending.intent.orderId ? (
              <div className="mt-0.5 font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                <MaskedValue value={`#${pending.intent.orderId}`} />
              </div>
            ) : null}
          </div>

          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldAccount', { defaultValue: 'Account' })}
            </div>
            <div
              className="mt-0.5 font-mono-num text-[13px] font-medium"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue value={pending.intent.accountId} />
            </div>
          </div>

          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldQuantity', { defaultValue: 'Quantity' })}
            </div>
            <div
              className="mt-0.5 font-mono-num text-[13.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue
                value={formatNumber(locale, preview.quantity, { maximumFractionDigits: 8 })}
              />
            </div>
          </div>

          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldPriceType', { defaultValue: 'Price / Order Type' })}
            </div>
            <div
              data-testid={isDualStopLimit ? 'broker-approval-stp-lmt-prices' : undefined}
              className="mt-0.5 font-mono-num text-[12.5px] font-medium"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue value={priceDisplay} />
            </div>
            <div className="mt-0.5 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
              {orderTypeLabel(preview.orderType)} · {preview.tif}
            </div>
          </div>

          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldEstimatedAmount', { defaultValue: 'Estimated Amount' })}
            </div>
            <div
              className="mt-0.5 font-mono-num text-[13px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue value={formatMoney(preview.estimatedAmountMinor, preview.currency)} />
            </div>
          </div>

          <div className="px-3 py-2.5" style={{ backgroundColor: 'var(--bg-surface)' }}>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('brokerTradeApproval.fieldCommission', { defaultValue: 'What-If Commission' })}
            </div>
            <div
              className="mt-0.5 font-mono-num text-[13px] font-medium"
              style={{ color: 'var(--ink-primary)' }}
            >
              <MaskedValue
                value={
                  preview.estimatedCommissionMinor !== null
                    ? formatMoney(preview.estimatedCommissionMinor, preview.currency)
                    : '--'
                }
              />
            </div>
          </div>
        </div>

        {/* Replace Order Diff: Original Working Order vs Replacement Intent */}
        {pending.intent.action === 'REPLACE' && pending.originalOrder ? (
          <div
            data-testid="broker-approval-replace-diff"
            className="space-y-2 rounded-[8px] border px-3.5 py-3 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--status-warn)' }}>
              {t('v1:r73.broker.replaceDiffHeading')}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div
                className="rounded-[6px] border px-2.5 py-2 font-mono-num"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="mb-1 text-[10.5px] font-semibold" style={{ color: 'var(--ink-muted)' }}>
                  {t('v1:r73.broker.replaceDiffOrig')}
                </div>
                <div>
                  {pending.originalOrder.side} ·{' '}
                  <MaskedValue
                    value={formatNumber(locale, pending.originalOrder.quantity, {
                      maximumFractionDigits: 8
                    })}
                  />{' '}
                  · {orderTypeLabel(pending.originalOrder.orderType)} ({pending.originalOrder.tif})
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  {pending.originalOrder.limitPrice !== null ? (
                    <span>
                      {t('v1:r73.broker.approvalLimitLabel')}:{' '}
                      <MaskedValue
                        value={formatUnitPrice(
                          pending.originalOrder.limitPrice,
                          pending.originalOrder.currency
                        )}
                      />
                    </span>
                  ) : null}
                  {pending.originalOrder.stopPrice !== null ? (
                    <span className="ml-2">
                      {t('v1:r73.broker.approvalStopLabel')}:{' '}
                      <MaskedValue
                        value={formatUnitPrice(
                          pending.originalOrder.stopPrice,
                          pending.originalOrder.currency
                        )}
                      />
                    </span>
                  ) : null}
                </div>
              </div>
              <div
                className="rounded-[6px] border px-2.5 py-2 font-mono-num"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--accent-border)' }}
              >
                <div className="mb-1 text-[10.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                  {t('v1:r73.broker.replaceDiffNew')}
                </div>
                <div>
                  {pending.intent.side ?? pending.originalOrder.side} ·{' '}
                  <MaskedValue
                    value={formatNumber(locale, preview.quantity, { maximumFractionDigits: 8 })}
                  />{' '}
                  · {orderTypeLabel(preview.orderType)} ({preview.tif})
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  <MaskedValue value={priceDisplay} />
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {/* What-If Margin & Portfolio Weight Impact Panel */}
        <div
          className="space-y-2 rounded-[8px] border px-3.5 py-3 text-[12px]"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div
            className="text-[11.5px] font-semibold"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('brokerTradeApproval.impactHeading', {
              defaultValue: 'What-If Margin & Portfolio Weight Impact'
            })}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.marginImpactLabel', { defaultValue: 'Margin Impact' })}
              </span>
              <span className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue
                  value={
                    preview.marginImpactMinor !== null
                      ? formatMoney(preview.marginImpactMinor, preview.currency, {
                          showSign: true
                        })
                      : '--'
                  }
                />
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.buyingPowerAfterLabel', {
                  defaultValue: 'Buying Power After'
                })}
              </span>
              <span className="font-mono-num font-medium" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue
                  value={
                    preview.buyingPowerAfterMinor !== null
                      ? formatMoney(preview.buyingPowerAfterMinor, preview.currency)
                      : '--'
                  }
                />
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
              <span style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.weightChangeLabel', {
                  defaultValue: 'Post-Trade Portfolio Weight'
                })}
              </span>
              {weightAssessed &&
              preview.currentPositionWeightPct !== null &&
              preview.postTradePositionWeightPct !== null &&
              preview.weightDeltaPct !== null ? (
                <span
                  className="inline-flex items-center gap-1.5 font-mono-num font-medium"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>
                    {formatNumber(locale, preview.currentPositionWeightPct, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2
                    })}
                    %
                  </span>
                  <ArrowRight size={11.5} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
                  <span>
                    {formatNumber(locale, preview.postTradePositionWeightPct, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2
                    })}
                    %
                  </span>
                  <Badge tone={Math.abs(preview.weightDeltaPct) >= 5 ? 'warn' : 'neutral'}>
                    {weightDeltaFormatted}
                  </Badge>
                </span>
              ) : (
                <span
                  data-testid="broker-approval-weight-unassessed"
                  className="inline-flex flex-wrap items-center gap-1.5"
                >
                  <span className="font-mono-num font-medium" style={{ color: 'var(--ink-muted)' }}>
                    --
                  </span>
                  <Badge tone="warn">{t('v1:r73.broker.weightUnassessedBadge')}</Badge>
                  <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {weightUnassessedReasonText}
                  </span>
                </span>
              )}
            </div>
          </div>

          {pending.intent.reason ? (
            <div
              className="border-t pt-2 text-[11.5px]"
              style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-secondary)' }}
            >
              <span style={{ color: 'var(--ink-muted)' }}>
                {t('brokerTradeApproval.reasonLabel', { defaultValue: 'Request Note: ' })}
              </span>
              <MaskedValue value={pending.intent.reason} />
            </div>
          ) : null}
        </div>

        {/* Preview Warnings (if any) */}
        {preview.warnings.length > 0 ? (
          <div
            className="space-y-1 rounded-[8px] border px-3 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-secondary)'
            }}
          >
            <div
              className="flex items-center gap-1.5 font-semibold"
              style={{ color: 'var(--status-warn)' }}
            >
              <AlertTriangle size={13} strokeWidth={1.85} />
              <span>
                {t('brokerTradeApproval.warningsHeading', {
                  defaultValue: 'Risk & Execution Notes'
                })}
              </span>
            </div>
            <ul className="m-0 list-disc space-y-0.5 pl-4">
              {preview.warnings.map((warning, idx) => (
                <li key={idx}>
                  <MaskedValue value={localizePreviewWarning(warning)} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* Privacy Mask Hard-Block Notice for Live Orders */}
        {blockedByPrivacyMask ? (
          <div
            role="alert"
            data-testid="broker-approval-privacy-block-banner"
            className="flex items-start gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
            <span>{t('v1:r73.broker.privacyBlockApprove')}</span>
          </div>
        ) : null}

        {/* Mandatory Unchecked Human Safety Checkbox */}
        <label
          className="flex cursor-pointer items-start gap-2.5 rounded-[8px] border px-3.5 py-3 text-[12px]"
          style={{
            backgroundColor: humanConfirmed ? 'var(--status-danger-soft)' : 'var(--bg-surface)',
            borderColor: humanConfirmed
              ? 'var(--status-danger-border)'
              : 'var(--border-strong)'
          }}
        >
          <input
            type="checkbox"
            data-testid="broker-approval-checkbox"
            checked={humanConfirmed}
            disabled={isResolving || isExpired || blockedByPrivacyMask}
            onChange={(e) =>
              setConfirmedApprovalId(e.target.checked ? pending.approvalId : null)
            }
            className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--status-danger)]"
          />
          <span className="leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
            {isDemo
              ? t('brokerTradeApproval.checkboxDemoLabel', {
                  defaultValue:
                    'I reviewed this order and want to simulate it.'
                })
              : t('brokerTradeApproval.checkboxLiveLabel', {
                  defaultValue:
                    'I have verified the broker, account, symbol, quantity, price, and What-If margin impact above and explicitly authorize submitting this order to the live broker API.'
                })}
          </span>
        </label>
      </div>
    </Dialog>
  )
}
