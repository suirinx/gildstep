import { useTranslation } from 'react-i18next'
import { FlaskConical, LogOut, RotateCcw, ShieldAlert } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'

/**
 * Persistent, non-dismissible top banner displayed across all views while
 * the physically isolated Demo Sandbox (`gildstep-demo.sqlite`) is active.
 */
export function DemoSandboxBanner() {
  const { t } = useTranslation('v14')
  const activeProfile = useAppStore((s) => s.activeProfile)
  const demoSandboxStatus = useAppStore((s) => s.demoSandboxStatus)
  const switchingDemoSandbox = useAppStore((s) => s.switchingDemoSandbox)
  const resetDemoSandbox = useAppStore((s) => s.resetDemoSandbox)
  const exitDemoSandbox = useAppStore((s) => s.exitDemoSandbox)

  const isDemoActive = Boolean(demoSandboxStatus?.active || activeProfile === 'demo')
  if (!isDemoActive) return null

  return (
    <div
      role="region"
      aria-label={t('demo.bannerTitle')}
      data-testid="demo-sandbox-banner"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[12px]"
      style={{
        backgroundColor: 'var(--status-warn-soft)',
        borderColor: 'var(--status-warn-border)',
        color: 'var(--ink-primary)'
      }}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--status-warn)'
          }}
        >
          <FlaskConical size={13.5} strokeWidth={2} />
        </span>
        <Badge tone="warn">
          <ShieldAlert size={11} strokeWidth={2} />
          <span>{t('demo.bannerTitle')}</span>
        </Badge>
        <span className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
          {t('demo.bannerDesc')}
        </span>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="demo-banner-reset-btn"
          disabled={switchingDemoSandbox}
          onClick={() => void resetDemoSandbox()}
          className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
        >
          <RotateCcw size={12} strokeWidth={1.9} className={switchingDemoSandbox ? 'fv-spin' : ''} />
          <span>{switchingDemoSandbox ? t('demo.resetting') : t('demo.resetBtn')}</span>
        </button>
        <button
          type="button"
          data-testid="demo-banner-exit-btn"
          disabled={switchingDemoSandbox}
          onClick={() => void exitDemoSandbox()}
          className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
        >
          <LogOut size={12} strokeWidth={1.9} />
          <span>{switchingDemoSandbox ? t('demo.exiting') : t('demo.exitBtn')}</span>
        </button>
      </div>
    </div>
  )
}

/**
 * Settings card allowing users to enter, reset, or cleanly exit the physically isolated
 * Demo Sandbox anytime without touching their real SQLite ledger.
 */
export function DemoSandboxSettingsCard() {
  const { t } = useTranslation('v14')
  const activeProfile = useAppStore((s) => s.activeProfile)
  const demoSandboxStatus = useAppStore((s) => s.demoSandboxStatus)
  const switchingDemoSandbox = useAppStore((s) => s.switchingDemoSandbox)
  const enterDemoSandbox = useAppStore((s) => s.enterDemoSandbox)
  const resetDemoSandbox = useAppStore((s) => s.resetDemoSandbox)
  const exitDemoSandbox = useAppStore((s) => s.exitDemoSandbox)

  const isDemoActive = Boolean(demoSandboxStatus?.active || activeProfile === 'demo')

  return (
    <section
      data-testid="settings-demo-sandbox-card"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <FlaskConical size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <div>
            <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('demo.settingsTitle')}
            </h3>
            <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('demo.settingsSubtitle')}
            </p>
          </div>
        </div>
        <Badge tone={isDemoActive ? 'warn' : 'ok'}>
          {isDemoActive ? t('demo.activeBadge') : t('demo.realBadge')}
        </Badge>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <p className="m-0 max-w-[620px] text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
          {isDemoActive ? t('demo.settingsActiveHint') : t('demo.settingsInactiveHint')}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          {isDemoActive ? (
            <>
              <button
                type="button"
                data-testid="settings-demo-reset-btn"
                disabled={switchingDemoSandbox}
                onClick={() => void resetDemoSandbox()}
                className="fv-btn !h-8 !text-[12px]"
              >
                <RotateCcw size={13} strokeWidth={1.85} className={switchingDemoSandbox ? 'fv-spin' : ''} />
                <span>{switchingDemoSandbox ? t('demo.resetting') : t('demo.resetBtn')}</span>
              </button>
              <button
                type="button"
                data-testid="settings-demo-exit-btn"
                disabled={switchingDemoSandbox}
                onClick={() => void exitDemoSandbox()}
                className="fv-btn fv-btn-primary !h-8 !text-[12px]"
              >
                <LogOut size={13} strokeWidth={1.85} />
                <span>{switchingDemoSandbox ? t('demo.exiting') : t('demo.exitBtn')}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="settings-demo-enter-btn"
              disabled={switchingDemoSandbox}
              onClick={() => void enterDemoSandbox()}
              className="fv-btn fv-btn-primary !h-8 !text-[12px]"
            >
              <FlaskConical size={13} strokeWidth={1.85} />
              <span>{switchingDemoSandbox ? t('demo.entering') : t('demo.enterCtaBtn')}</span>
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
