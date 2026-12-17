import { useTranslation } from 'react-i18next'
import { Database, EyeOff, ShieldCheck, Stethoscope, Wifi, WifiOff } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'

export function StatusBar() {
  const { t, i18n } = useTranslation('shell')
  const dbHealth = useAppStore((s) => s.dbHealth)
  const settings = useAppStore((s) => s.settings)
  const security = useAppStore((s) => s.security)
  const lastQuoteRefresh = useAppStore((s) => s.lastQuoteRefresh)
  const doctorReport = useAppStore((s) => s.doctorReport)
  const healthCenter = useAppStore((s) => s.healthCenter)
  const openModal = useAppStore((s) => s.openModal)

  const proxyMode = lastQuoteRefresh?.proxyMode ?? settings?.proxy.mode ?? 'system'
  const proxyLabel =
    proxyMode === 'system' ? t('status.system') : proxyMode === 'direct' ? t('status.direct') : t('status.custom')

  const quoteTimeLabel = lastQuoteRefresh?.refreshedAt
    ? new Date(lastQuoteRefresh.refreshedAt).toLocaleTimeString(i18n.language, {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    : t('status.pending')

  const dbHealthy = !dbHealth || dbHealth.state === 'healthy'

  return (
    <footer
      className="flex w-full max-w-full shrink-0 items-center justify-between gap-2 overflow-hidden border-t px-3 text-[11px] leading-none tabular-nums select-none"
      style={{
        height: 'var(--statusbar-height)',
        backgroundColor: 'var(--bg-chrome)',
        borderColor: 'var(--border-hairline)',
        color: 'var(--ink-muted)'
      }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex items-center gap-1.5">
          <Database
            size={11.5}
            strokeWidth={1.7}
            style={{ color: dbHealthy ? 'var(--status-ok)' : 'var(--status-danger)' }}
          />
          <span style={{ color: 'var(--ink-secondary)' }}>{t('status.real')}</span>
        </span>

        <span className="hidden items-center gap-1 md:flex">
          <span>{t('status.base')}</span>
          <strong className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {settings?.baseCurrency ?? 'CNY'}
          </strong>
        </span>

        {security.isLockEnabled ? (
          <span className="flex items-center gap-1">
            <ShieldCheck size={11.5} strokeWidth={1.7} style={{ color: 'var(--status-ok)' }} />
            <span>{t('status.lock')}</span>
          </span>
        ) : null}

        {security.privacyBlur ? (
          <span
            className="flex items-center gap-1 font-medium"
            style={{ color: 'var(--accent)' }}
          >
            <EyeOff size={11.5} strokeWidth={1.8} />
            <span>{t('status.private')}</span>
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <button
          type="button"
          data-testid="statusbar-health-center-btn"
          onClick={() => openModal('health_center')}
          title={t('status.doctorHint')}
          aria-label={t('status.doctor')}
          className="inline-flex h-[18px] items-center gap-1 rounded-full border border-transparent px-2 text-[11px] font-medium transition-colors hover:border-[var(--border-hairline)] hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--ink-secondary)' }}
        >
          <Stethoscope
            size={11.5}
            strokeWidth={1.75}
            style={{
              color:
                (healthCenter?.criticalCount ?? 0) > 0 || doctorReport?.overallStatus === 'error'
                  ? 'var(--status-danger)'
                  : (healthCenter?.warnCount ?? 0) > 0 || doctorReport?.overallStatus === 'warn'
                    ? 'var(--status-warn)'
                    : 'var(--accent)'
            }}
          />
          <span>{t('status.doctor')}</span>
          {healthCenter && healthCenter.totalActiveCount > 0 ? (
            <span
              data-testid="statusbar-health-count"
              className="rounded-full px-1 font-mono-num text-[10px] font-semibold"
              style={{
                backgroundColor:
                  healthCenter.criticalCount > 0
                    ? 'var(--status-danger-soft)'
                    : 'var(--status-warn-soft)',
                color:
                  healthCenter.criticalCount > 0
                    ? 'var(--status-danger)'
                    : 'var(--status-warn)'
              }}
            >
              {healthCenter.totalActiveCount}
            </span>
          ) : null}
        </button>

        <span className="hidden items-center gap-1.5 sm:flex">
          {lastQuoteRefresh?.offlineMode ? (
            <WifiOff size={11.5} strokeWidth={1.7} style={{ color: 'var(--status-warn)' }} />
          ) : (
            <Wifi size={11.5} strokeWidth={1.7} style={{ color: 'var(--status-ok)' }} />
          )}
          <span className="truncate">
            {lastQuoteRefresh?.offlineMode ? t('status.cached') : t('status.quotes', { time: quoteTimeLabel })}
            <span className="hidden lg:inline"> · {proxyLabel}</span>
          </span>
        </span>
        <span className="hidden xl:inline">{t('status.shortcuts')}</span>
      </div>
    </footer>
  )
}
