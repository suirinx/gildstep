import { useTranslation } from 'react-i18next'
import { useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, KeyRound, Lock, ShieldAlert } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { TitleBar } from './TitleBar'

function BrassMonogramMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeOpacity="0.45"
      />
      <path
        d="M8 7.5V16.5M16 7.5V16.5M8 12H16M11 7.5H13M11 16.5H13"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  )
}

export function LockScreen() {
  const { t } = useTranslation('shell')
  function formatRemainingSeconds(ms: number): string {
    const sec = Math.max(0, Math.ceil(ms / 1000))
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return m > 0 ? t('lock.minutes', { minutes: m, seconds: String(s).padStart(2, '0') }) : t('lock.seconds', { seconds: s })
  }

  const security = useAppStore((s) => s.security)
  const unlockWithPin = useAppStore((s) => s.unlockWithPin)
  const resetCorruptedLock = useAppStore((s) => s.resetCorruptedLock)

  const [pin, setPin] = useState('')
  const [confirmPhrase, setConfirmPhrase] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const lockedUntilMs = security.lockedUntilIso ? Date.parse(security.lockedUntilIso) : 0
  const remainingMs = Math.max(0, lockedUntilMs - nowMs)
  const isRateLimited = remainingMs > 0

  useEffect(() => {
    if (!lockedUntilMs || lockedUntilMs <= Date.now()) return
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 500)
    return () => window.clearInterval(timer)
  }, [lockedUntilMs])

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (!pin.trim() || isRateLimited || submitting) return
    setSubmitting(true)
    setErrorMsg(null)
    const res = await unlockWithPin(pin)
    setSubmitting(false)
    if (!res.ok) {
      setPin('')
      setErrorMsg(res.message || t('lock.invalid'))
    } else {
      setPin('')
    }
  }

  const handleResetCorrupted = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setErrorMsg(null)
    const res = await resetCorruptedLock(confirmPhrase.trim())
    setSubmitting(false)
    if (!res.ok) {
      setErrorMsg(res.message || t('lock.mismatch'))
    } else {
      setConfirmPhrase('')
    }
  }

  const isCorruptedConfig = security.lockConfigState === 'lock_config_corrupted'

  return (
    <div
      data-testid="lock-screen"
      className="flex h-full w-full flex-col"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage: 'radial-gradient(640px circle at 50% 18%, var(--accent-soft), transparent 72%)',
        color: 'var(--ink-primary)'
      }}
    >
      <TitleBar minimal />

      <div className="flex flex-1 items-center justify-center p-6">
        <div
          className="w-full max-w-[408px] overflow-hidden rounded-[12px] border"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: isCorruptedConfig ? 'var(--status-danger-border)' : 'var(--border-strong)',
            boxShadow: 'var(--shadow-modal)'
          }}
        >
          <div
            className="h-[2px] w-full"
            style={{
              backgroundColor: isCorruptedConfig ? 'var(--status-danger)' : 'var(--accent)'
            }}
          />

          <div className="p-6">
            <div className="flex items-center gap-3.5">
              <div
                className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border"
                style={{
                  backgroundColor: isCorruptedConfig ? 'var(--status-danger-soft)' : 'var(--accent-soft)',
                  borderColor: isCorruptedConfig ? 'var(--status-danger-border)' : 'var(--accent-border)',
                  color: isCorruptedConfig ? 'var(--status-danger)' : 'var(--accent)'
                }}
              >
                {isCorruptedConfig ? (
                  <ShieldAlert size={20} strokeWidth={1.85} />
                ) : (
                  <>
                    <BrassMonogramMark />
                    <span
                      className="absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-full border"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--accent)'
                      }}
                    >
                      <Lock size={9.5} strokeWidth={2.1} />
                    </span>
                  </>
                )}
              </div>
              <div className="min-w-0">
                <h1 className="m-0 text-[16px] font-semibold tracking-[-0.015em]">
                  {isCorruptedConfig ? t('lock.invalidConfig') : t('lock.locked')}
                </h1>
                <p className="mt-0.5 mb-0 text-[12px] leading-[1.45]" style={{ color: 'var(--ink-muted)' }}>
                  {isCorruptedConfig
                    ? t('lock.resetHint')
                    : t('lock.unlockHint')}
                </p>
              </div>
            </div>

            {isCorruptedConfig ? (
              <form onSubmit={handleResetCorrupted} className="mt-5 flex flex-col gap-3.5">
                <div
                  className="rounded-[8px] border p-3 text-[12px] leading-[1.55]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  {t('lock.corruptHint')}{' '}
                  <strong>RESET LOCK</strong>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="corrupted-lock-confirm"
                    className="text-[12px] font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('lock.phrase')}
                  </label>
                  <input
                    id="corrupted-lock-confirm"
                    type="text"
                    autoFocus
                    autoComplete="off"
                    value={confirmPhrase}
                    onChange={(e) => setConfirmPhrase(e.target.value)}
                    placeholder="RESET LOCK"
                    className="fv-input !h-10 font-mono"
                  />
                </div>

                {errorMsg ? (
                  <div className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--status-danger)' }}>
                    <AlertTriangle size={13.5} strokeWidth={1.85} />
                    <span>{errorMsg}</span>
                  </div>
                ) : null}

                <button
                  type="submit"
                  disabled={submitting || confirmPhrase.trim() !== 'RESET LOCK'}
                  className="fv-btn fv-btn-danger mt-1 !h-10 w-full !rounded-full"
                >
                  {submitting ? t('lock.resetting') : t('lock.reset')}
                </button>
              </form>
            ) : (
              <form onSubmit={handleUnlockSubmit} className="mt-5 flex flex-col gap-3.5">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="vault-pin-input"
                    className="text-[12px] font-medium"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {t('lock.pin')}
                  </label>
                  <div className="relative flex items-center">
                    <KeyRound
                      size={14}
                      strokeWidth={1.75}
                      className="pointer-events-none absolute left-3"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                    <input
                      id="vault-pin-input"
                      type="password"
                      autoFocus
                      autoComplete="off"
                      disabled={isRateLimited || submitting}
                      value={pin}
                      onChange={(e) => setPin(e.target.value)}
                      placeholder={t('lock.enter')}
                      className="fv-input !h-10 w-full !rounded-[8px] !pl-9"
                    />
                  </div>
                </div>

                {isRateLimited ? (
                  <div
                    className="flex items-center gap-2 rounded-[8px] border px-3 py-2 text-[12px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }}
                  >
                    <AlertTriangle size={14} strokeWidth={1.85} className="shrink-0" />
                    <span>
                      {t('lock.cooldown', { attempts: security.failedAttempts, time: formatRemainingSeconds(remainingMs) })}
                    </span>
                  </div>
                ) : null}

                {errorMsg && !isRateLimited ? (
                  <div
                    className="flex items-center gap-1.5 text-[12px]"
                    style={{ color: 'var(--status-danger)' }}
                  >
                    <AlertTriangle size={13.5} strokeWidth={1.85} />
                    <span>{errorMsg}</span>
                  </div>
                ) : null}

                <button
                  type="submit"
                  data-testid="lock-pin-submit-btn"
                  disabled={submitting || isRateLimited || pin.trim().length === 0}
                  className="fv-btn fv-btn-primary mt-1 !h-10 w-full"
                >
                  {submitting ? t('lock.checking') : t('lock.unlock')}
                </button>

                {security.failedAttempts > 0 && !isRateLimited ? (
                  <div className="text-center text-[11.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                    {t('lock.attempts', { attempts: security.failedAttempts })}
                  </div>
                ) : null}
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
