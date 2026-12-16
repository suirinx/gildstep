import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound, MessageSquare, RefreshCw } from 'lucide-react'
import type { SocialProviderKeyStatus } from '@shared/schemas/round5PreloadTypes'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export interface SocialChannelView {
  channel: 'reddit' | 'x' | 'stocktwits'
  labelZh: string
  labelEn: string
  status: 'AVAILABLE' | 'KEY_REQUIRED' | 'RATE_LIMITED' | 'UNAVAILABLE'
  sampleSize: number
  coveredStockCount: number
}

export interface SocialTickerRowView {
  symbol: string
  companyName: string
  mentionCount: number
  sampleSize: number
  bullishRatioBps: number
  bearishRatioBps: number
  netSentimentBps: number
}

export interface SocialSentimentViewSnapshot {
  fetchedAt: string
  dedupeMethod: string
  channels: readonly SocialChannelView[]
  bullishTop15: readonly SocialTickerRowView[]
  bearishTop15: readonly SocialTickerRowView[]
  totalSampleSize: number
  totalCoveredStocks: number
}

export interface SocialSentimentPanelProps {
  initialSnapshot?: SocialSentimentViewSnapshot | null
  initialKeyStatus?: SocialProviderKeyStatus | null
  initialKeyModalOpen?: boolean
  initialLeaderboardExpanded?: boolean
}

function statusBadgeTone(status: SocialChannelView['status']): BadgeTone {
  switch (status) {
    case 'AVAILABLE':
      return 'ok'
    case 'KEY_REQUIRED':
      return 'warn'
    case 'RATE_LIMITED':
      return 'warn'
    default:
      return 'neutral'
  }
}

export function SocialSentimentPanel({
  initialSnapshot = null,
  initialKeyStatus = null,
  initialKeyModalOpen = false,
  initialLeaderboardExpanded = false
}: SocialSentimentPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const [snapshot, setSnapshot] = useState<SocialSentimentViewSnapshot | null>(initialSnapshot)
  const [keyStatus, setKeyStatus] = useState<SocialProviderKeyStatus | null>(initialKeyStatus)
  const [loading, setLoading] = useState(false)
  const [leaderboardOpen, setLeaderboardOpen] = useState(initialLeaderboardExpanded)
  const [keyModalOpen, setKeyModalOpen] = useState(initialKeyModalOpen)
  const [xInput, setXInput] = useState('')
  const [redditInput, setRedditInput] = useState('')
  const [savingKeys, setSavingKeys] = useState(false)

  const loadSnapshot = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge) return
    setLoading(true)
    try {
      const [snapRes, keyRes] = await Promise.all([
        bridge.fetchSocialSentimentSnapshot?.(),
        bridge.getSocialProviderKeyStatus?.()
      ])
      if (snapRes && snapRes.ok && snapRes.data) {
        setSnapshot(snapRes.data as SocialSentimentViewSnapshot)
      }
      if (keyRes && keyRes.ok && keyRes.data) {
        setKeyStatus(keyRes.data)
      }
    } catch {
      // Honest degraded UI
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialSnapshot) {
      void loadSnapshot()
    }
  }, [initialSnapshot, loadSnapshot])

  const handleSaveKeys = async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge?.saveSocialProviderKeys) return
    setSavingKeys(true)
    try {
      const res = await bridge.saveSocialProviderKeys({
        xBearerToken: xInput.trim() || undefined,
        redditAccessToken: redditInput.trim() || undefined
      })
      if (res && res.ok && res.data) {
        setKeyStatus(res.data)
      }
      setXInput('')
      setRedditInput('')
      setKeyModalOpen(false)
    } finally {
      setSavingKeys(false)
    }
  }

  const channelStatusText = (status: SocialChannelView['status']): string => {
    switch (status) {
      case 'AVAILABLE':
        return t('r5b45.social.statusAvailable')
      case 'KEY_REQUIRED':
        return t('r5b45.social.statusKeyRequired')
      case 'RATE_LIMITED':
        return t('r5b45.social.statusRateLimited')
      default:
        return t('r5b45.social.statusUnavailable')
    }
  }

  const channels = snapshot?.channels ?? []
  const totalVol = channels.reduce((acc, c) => acc + c.sampleSize, 0)
  const totalStocks = channels.reduce((acc, c) => acc + c.coveredStockCount, 0)

  return (
    <section data-testid="social-sentiment-panel" className="fv-panel flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <MessageSquare size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b45.social.title')}</span>
          </h2>
          <p className="mt-0.5 mb-0 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.social.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="social-open-leaderboard-btn"
            onClick={() => setLeaderboardOpen((v) => !v)}
            className="fv-btn !h-7 !px-2.5 !text-[11px]"
          >
            {t('r5b45.social.openLeaderboard')}
          </button>
          <button
            type="button"
            data-testid="social-config-keys-btn"
            onClick={() => setKeyModalOpen(true)}
            className="fv-btn !h-7 !px-2.5 !text-[11px]"
          >
            <KeyRound size={11.5} />
            <span>{t('r5b45.social.configKeysBtn')}</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSnapshot()}
            className="fv-icon-btn !h-7 !w-7"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Per-Channel Honest Status Cards */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {channels.length === 0 ? (
          <div className="col-span-3 rounded-[7px] border border-dashed px-3 py-3 text-[11.5px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
            {t('r5b23.marketHome.socialUnavailable')}
          </div>
        ) : (
          channels.map((ch) => (
            <div
              key={ch.channel}
              data-testid={`social-channel-${ch.channel}`}
              className="flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {isZh ? ch.labelZh : ch.labelEn}
                </div>
                <div className="font-mono text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {ch.sampleSize} · {ch.coveredStockCount}
                </div>
              </div>
              <Badge tone={statusBadgeTone(ch.status)}>{channelStatusText(ch.status)}</Badge>
            </div>
          ))
        )}
      </div>

      {/* Dual Stacked Distribution Bars + Bullish / Bearish Top 15 Drilldown */}
      {leaderboardOpen && snapshot ? (
        <div data-testid="social-leaderboard-drawer" className="flex flex-col gap-3 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.social.sampleMeta', {
              samples: snapshot.totalSampleSize,
              method: snapshot.dedupeMethod
            })}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('r5b45.social.distByStocks')}
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                {channels.map((c, idx) => (
                  <div
                    key={c.channel}
                    style={{
                      width: `${totalStocks > 0 ? (c.coveredStockCount / totalStocks) * 100 : 0}%`,
                      backgroundColor: idx === 0 ? '#D6B872' : idx === 1 ? '#75B89A' : '#6E9BC4'
                    }}
                  />
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('r5b45.social.distByVolume')}
              </div>
              <div className="flex h-2.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--bg-subtle)' }}>
                {channels.map((c, idx) => (
                  <div
                    key={c.channel}
                    style={{
                      width: `${totalVol > 0 ? (c.sampleSize / totalVol) * 100 : 0}%`,
                      backgroundColor: idx === 0 ? '#D6B872' : idx === 1 ? '#75B89A' : '#6E9BC4'
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <div data-testid="social-bullish-top15" className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              <div className="text-[12px] font-semibold" style={{ color: 'var(--pnl-up)' }}>
                {t('r5b45.social.bullishTop15')}
              </div>
              <div className="mt-2 divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {snapshot.bullishTop15.slice(0, 15).map((row) => (
                  <div key={row.symbol} className="flex items-center justify-between gap-2 py-1 text-[11.5px] tabular-nums">
                    <span className="truncate">
                      <strong className="font-mono">{row.symbol}</strong>{' '}
                      <span style={{ color: 'var(--ink-muted)' }}>{row.companyName}</span>
                    </span>
                    <span className="shrink-0 font-mono font-semibold" style={{ color: 'var(--pnl-up)' }}>
                      +{(row.netSentimentBps / 100).toFixed(0)}% ({row.mentionCount})
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div data-testid="social-bearish-top15" className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              <div className="text-[12px] font-semibold" style={{ color: 'var(--pnl-down)' }}>
                {t('r5b45.social.bearishTop15')}
              </div>
              <div className="mt-2 divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {snapshot.bearishTop15.slice(0, 15).map((row) => (
                  <div key={row.symbol} className="flex items-center justify-between gap-2 py-1 text-[11.5px] tabular-nums">
                    <span className="truncate">
                      <strong className="font-mono">{row.symbol}</strong>{' '}
                      <span style={{ color: 'var(--ink-muted)' }}>{row.companyName}</span>
                    </span>
                    <span className="shrink-0 font-mono font-semibold" style={{ color: 'var(--pnl-down)' }}>
                      {(row.netSentimentBps / 100).toFixed(0)}% ({row.mentionCount})
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Optional API Key Modal (Masked Status Only — NEVER Echoes Raw Tokens) */}
      <Dialog
        open={keyModalOpen}
        onClose={() => setKeyModalOpen(false)}
        title={t('r5b45.social.keyModalTitle')}
        description={t('r5b45.social.keyModalDesc')}
        widthClass="max-w-[480px]"
      >
        <div data-testid="social-key-config-modal" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('r5b45.social.xTokenLabel')}
              </label>
              <Badge tone={keyStatus?.xConfigured ? 'ok' : 'neutral'}>
                {keyStatus?.xConfigured
                  ? t('r5b45.social.configuredBadge')
                  : t('r5b45.social.notConfiguredBadge')}
              </Badge>
            </div>
            <input
              type="password"
              data-testid="social-x-token-input"
              value={xInput}
              onChange={(e) => setXInput(e.target.value)}
              autoComplete="off"
              className="fv-input !h-8 !text-[12px]"
            />
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <label className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('r5b45.social.redditTokenLabel')}
              </label>
              <Badge tone={keyStatus?.redditConfigured ? 'ok' : 'neutral'}>
                {keyStatus?.redditConfigured
                  ? t('r5b45.social.configuredBadge')
                  : t('r5b45.social.notConfiguredBadge')}
              </Badge>
            </div>
            <input
              type="password"
              data-testid="social-reddit-token-input"
              value={redditInput}
              onChange={(e) => setRedditInput(e.target.value)}
              autoComplete="off"
              className="fv-input !h-8 !text-[12px]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={savingKeys}
              onClick={() => void handleSaveKeys()}
              className="fv-btn fv-btn-primary !h-8"
            >
              {t('r5b45.social.saveKeysBtn')}
            </button>
          </div>
        </div>
      </Dialog>
    </section>
  )
}
