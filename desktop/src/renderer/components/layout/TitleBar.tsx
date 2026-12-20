import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  ClipboardCheck,
  Copy,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Layers,
  Lock,
  Minus,
  Plus,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Wallet,
  X
} from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { formatShortcutLabel } from '../../utils/platform'

export interface TitleBarProps {
  /** Minimal mode used on LockScreen & RecoveryScreen (only brand + window controls) */
  minimal?: boolean
}

function BrandEmblem() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      {/* K2 Matte Pine-Charcoal Squircle */}
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="7.5"
        fill="#14191B"
        stroke="#D6B872"
        strokeOpacity="0.45"
        strokeWidth="1"
      />
      {/* Symmetric Satin Champagne Open Vault Ring */}
      <path
        d="M9.2 6.8A11.2 11.2 0 0 0 9.2 25.2M22.8 6.8A11.2 11.2 0 0 1 22.8 25.2"
        stroke="#D6B872"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Three Stepped Rounded Asset Bars (Sage -> Warm Ivory -> Warm Brass) */}
      <rect x="9.5" y="17.8" width="3.3" height="6.2" rx="1.4" fill="#75B89A" />
      <rect x="14.35" y="14.2" width="3.3" height="9.8" rx="1.4" fill="#F0EBDD" />
      <rect x="19.2" y="11.0" width="3.3" height="13.0" rx="1.4" fill="#D6B872" />
      {/* 4-Pointed Emerald-Gold Star Spark above Highest Bar */}
      <path
        d="M20.85 6.4L21.45 8.15L23.2 8.75L21.45 9.35L20.85 11.1L20.25 9.35L18.5 8.75L20.25 8.15Z"
        fill="#75B89A"
      />
    </svg>
  )
}

/**
 * Slim 44px TitleBar (B02): strictly 5 calm items —
 * 1) Brand mark, 2) Global Search (Ctrl+K), 3) Privacy Eye (+ Lock when enabled),
 * 4) Primary "+ Record" CTA, 5) Native Windows Caption Controls.
 * Market indices, Scope/Currency, and honest Storage vs Quote Status live in WorkspaceContextHeader.
 */
export function TitleBar({ minimal = false }: TitleBarProps) {
  const { t } = useTranslation('shell')
  const security = useAppStore((s) => s.security)
  const togglePrivacyBlur = useAppStore((s) => s.togglePrivacyBlur)
  const lockApp = useAppStore((s) => s.lockApp)
  const openModal = useAppStore((s) => s.openModal)
  const isWindowMaximized = useAppStore((s) => s.isWindowMaximized)
  const setIsWindowMaximized = useAppStore((s) => s.setIsWindowMaximized)

  const [quickMenuOpen, setQuickMenuOpen] = useState(false)
  const quickMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!quickMenuOpen) return
    const handlePointerDown = (e: MouseEvent) => {
      if (quickMenuRef.current && !quickMenuRef.current.contains(e.target as Node)) {
        setQuickMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setQuickMenuOpen(false)
    }
    window.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [quickMenuOpen])

  const isLab = useAppStore((s) => s.appUpdateState?.labBuild === true)
  const brandTitle = isLab ? t('labBrand') : t('brand')

  const handleMinimize = () => {
    void window.folioApi?.minimizeWindow?.()
  }

  const handleToggleMaximize = async () => {
    const res = await window.folioApi?.toggleMaximizeWindow?.()
    if (res && res.ok) {
      setIsWindowMaximized(res.data.maximized)
    }
  }

  const handleClose = () => {
    void window.folioApi?.closeWindow?.()
  }

  return (
    <header
      data-testid="app-titlebar"
      className="app-drag flex w-full max-w-full shrink-0 items-center justify-between gap-2 overflow-hidden border-b pl-3 select-none"
      style={{
        height: 'var(--titlebar-height, 44px)',
        backgroundColor: 'var(--bg-chrome)',
        borderColor: 'var(--border-hairline)'
      }}
    >
      {/* Item 1: Brand Mark */}
      <div className="flex shrink-0 items-center gap-2">
        <BrandEmblem />
        <span
          className="text-[13px] font-semibold tracking-[-0.015em] whitespace-nowrap"
          style={{ color: 'var(--ink-primary)' }}
        >
          {brandTitle}
        </span>
      </div>

      {/* Item 2: Centered Calm Global Search (Ctrl+K) */}
      {!minimal ? (
        <div className="app-no-drag flex min-w-0 flex-1 justify-center px-1.5">
          <button
            type="button"
            data-testid="titlebar-search-btn"
            onClick={() => openModal('command_palette')}
            className="flex h-7 w-full min-w-[96px] max-w-[320px] items-center justify-between gap-2 rounded-full border px-2.5 text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-muted)'
            }}
            aria-label={t('commands.open')}
            title={t('commands.hint')}
          >
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <Search size={13} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">{t('v1:titlebar.searchLabel')}</span>
            </span>
            <span className="hidden shrink-0 font-mono text-[10.5px] sm:inline">
              {formatShortcutLabel('K')}
            </span>
          </button>
        </div>
      ) : (
        <div className="flex-1" />
      )}

      {/* Items 3, 4, 5: Privacy Eye (+ Lock) + Primary "+ Record" CTA + Window Caption Controls */}
      <div className="app-no-drag flex h-full shrink-0 items-center">
        {!minimal ? (
          <div className="flex items-center gap-2 pr-2.5">
            {/* Item 3: Privacy Mask Toggle */}
            <button
              type="button"
              data-testid="titlebar-privacy-btn"
              onClick={() => void togglePrivacyBlur()}
              data-active={security.privacyBlur}
              aria-pressed={security.privacyBlur}
              className={
                security.privacyBlur
                  ? 'inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium whitespace-nowrap transition-colors'
                  : 'fv-icon-btn'
              }
              style={
                security.privacyBlur
                  ? {
                      backgroundColor: 'var(--accent-soft)',
                      borderColor: 'var(--accent)',
                      color: 'var(--accent)'
                    }
                  : undefined
              }
              aria-label={security.privacyBlur ? t('privacy.disable') : t('privacy.enable')}
              title={security.privacyBlur ? t('privacy.active') : t('privacy.hint')}
            >
              {security.privacyBlur ? (
                <>
                  <EyeOff size={13.5} strokeWidth={1.9} />
                  <span data-testid="titlebar-privacy-active-pill">
                    {t('privacy.activePill', { defaultValue: 'Amounts Hidden' })}
                  </span>
                </>
              ) : (
                <Eye size={14.5} strokeWidth={1.75} />
              )}
            </button>

            {security.isLockEnabled ? (
              <button
                type="button"
                data-testid="titlebar-lock-btn"
                onClick={() => void lockApp()}
                className="fv-icon-btn"
                aria-label={t('lock.now')}
                title={t('lock.shortcut')}
              >
                <Lock size={13.5} strokeWidth={1.75} />
              </button>
            ) : null}

            {/* Item 4: Primary "+ Record" CTA + Quick Actions Menu */}
            <div ref={quickMenuRef} className="relative flex items-center">
              <div className="flex items-center">
                <button
                  type="button"
                  data-testid="titlebar-record-btn"
                  onClick={() => openModal('quick_transaction')}
                  title={t('nav.tradeHint')}
                  aria-label={t('nav.trade')}
                  className="fv-btn fv-btn-primary !h-7 !rounded-l-full !rounded-r-none !border-r-0 !pr-2.5 !pl-3 !text-[12px] font-semibold whitespace-nowrap"
                >
                  <Plus size={13.5} strokeWidth={2.3} />
                  <span>{t('nav.tradeShort', { defaultValue: 'Record' })}</span>
                </button>
                <button
                  type="button"
                  data-testid="titlebar-quick-actions-btn"
                  onClick={() => setQuickMenuOpen((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={quickMenuOpen}
                  aria-label={t('nav.quickActions', { defaultValue: 'More entry & review actions' })}
                  title={t('nav.quickActions', { defaultValue: 'More entry & review actions' })}
                  className="fv-btn fv-btn-primary !h-7 !rounded-l-none !rounded-r-full !px-1.5"
                  style={{
                    borderLeft: '1px solid rgba(128, 128, 128, 0.28)'
                  }}
                >
                  <ChevronDown size={12} strokeWidth={2.2} />
                </button>
              </div>

              {quickMenuOpen ? (
                <div
                  role="menu"
                  className="fv-modal-enter absolute top-full right-0 z-50 mt-1.5 w-56 overflow-hidden rounded-[10px] border p-1"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    boxShadow: 'var(--shadow-popover)'
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('quick_transaction', { eventType: 'OPENING_POSITION' })
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Layers size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                    <span>{t('v1:progressive.quickAddHolding')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('quick_transaction', { eventType: 'BUY' })
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <span className="flex items-center gap-2">
                      <Plus size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                      <span>{t('nav.trade')}</span>
                    </span>
                    <span className="fv-kbd">N</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    data-testid="titlebar-nl-quick-entry-btn"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('nl_quick_entry')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Sparkles size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                    <span>{t('v14:ai.nlOpenBtn')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('calibration')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <SlidersHorizontal size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('nav.adjustShort')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('quick_checkin')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <ClipboardCheck size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('nav.checkin')}</span>
                  </button>

                  <div
                    className="my-1 border-t"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('repayment')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <Wallet size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('commands.repay')}</span>
                  </button>

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setQuickMenuOpen(false)
                      openModal('csv_import')
                    }}
                    className="flex w-full items-center gap-2 rounded-[6px] px-2.5 py-2 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <FileSpreadsheet size={13.5} strokeWidth={1.75} style={{ color: 'var(--ink-muted)' }} />
                    <span>{t('settings:csv.import')}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {/* Item 5: Native Windows Caption Controls */}
        <div
          className="flex h-full items-stretch border-l"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <button
            type="button"
            onClick={handleMinimize}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={t('window.minimizeLabel')}
            title={t('window.minimize')}
          >
            <Minus size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => void handleToggleMaximize()}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={isWindowMaximized ? t('window.restoreLabel') : t('window.maximizeLabel')}
            title={isWindowMaximized ? t('window.restore') : t('window.maximize')}
          >
            {isWindowMaximized ? (
              <Copy size={12.5} strokeWidth={1.75} />
            ) : (
              <Square size={12.5} strokeWidth={1.75} />
            )}
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="flex w-11 items-center justify-center transition-colors hover:bg-[#dc2626] hover:text-white"
            style={{ color: 'var(--ink-secondary)' }}
            aria-label={t('window.closeLabel')}
            title={t('window.close')}
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </header>
  )
}
