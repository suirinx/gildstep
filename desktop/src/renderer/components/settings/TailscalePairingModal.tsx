import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Laptop,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2
} from 'lucide-react'
import { generateQrMatrix } from '@shared/engine/qrMatrix'
import {
  getGildstepSyncApi,
  type DevicePairingQrPayload,
  type TrustedDeviceRecord
} from './syncUiTypes'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

export interface TailscalePairingModalProps {
  open?: boolean
  onClose?: () => void
  pairingPayload?: DevicePairingQrPayload
  sasCode?: string
  trustedDevices?: readonly TrustedDeviceRecord[]
  activeKeyEpoch?: number
  onConfirmSasPairing?: (sasCode: string) => Promise<boolean> | boolean
  onRevokeDevice?: (input: { deviceId: string; passphrase: string }) => Promise<{ newKeyEpoch: number } | null>
}

const DEFAULT_SAMPLE_QR_PAYLOAD: DevicePairingQrPayload = {
  protocolVersion: 1,
  randomPairingSessionId: 'pair-local-ephemeral-session',
  ephemeralPairingPublicKey: 'x25519-ephemeral-public-key-only',
  oneTimeRandomChallenge: 'nonce-one-time-challenge',
  candidateAddresses: ['https://desktop.tailnet.ts.net:8443', 'https://100.64.0.10:8443'],
  expiresAt: '2026-12-16T00:05:00.000Z'
}

function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function formatSasCode(raw: string): string {
  const digits = raw.replace(/\s+/g, '')
  if (digits.length === 6) {
    return `${digits.slice(0, 3)} ${digits.slice(3)}`
  }
  return raw
}

/**
 * Tailscale QR Pairing (6-digit SAS) & Permanent Trusted Device Manager (Task 18):
 * - QR payload contains ONLY ephemeral public parameters (strictly ZERO passphrase / master key).
 * - Renders a real ISO/IEC 18004 scannable QR SVG encoding `gildstep://pair/v1?p=<base64(safePayload)>`.
 * - Polls `syncApi.getPairingSas` while open and confirms 6-digit SAS verified on both screens.
 * - Lists permanent trusted devices and requires Sync Passphrase to revoke + rotate keyEpoch + 1.
 */
export function TailscalePairingModal({
  open: openProp,
  onClose,
  pairingPayload = DEFAULT_SAMPLE_QR_PAYLOAD,
  sasCode,
  trustedDevices = [],
  activeKeyEpoch = 1,
  onConfirmSasPairing,
  onRevokeDevice
}: TailscalePairingModalProps) {
  const { t } = useTranslation('v1')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'tailscale_pairing'
  const handleClose = onClose ?? closeModal

  const [sasConfirmed, setSasConfirmed] = useState(false)
  const [liveQrPayload, setLiveQrPayload] = useState<DevicePairingQrPayload | null>(null)
  const [liveSasCode, setLiveSasCode] = useState<string | null>(null)
  const [copiedUri, setCopiedUri] = useState(false)
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null)
  const [revokePassphrase, setRevokePassphrase] = useState('')
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const [localDevices, setLocalDevices] = useState<readonly TrustedDeviceRecord[]>(trustedDevices)
  const [epochDisplay, setEpochDisplay] = useState(activeKeyEpoch)

  useEffect(() => {
    if (!isOpen) {
      setLiveSasCode(null)
      setSasConfirmed(false)
      setCopiedUri(false)
      return
    }
    const syncApi = getGildstepSyncApi()
    if (!syncApi) return
    let cancelled = false
    void syncApi.getStatus().then((res) => {
      if (cancelled || !res.ok || !res.data) return
      if (trustedDevices.length === 0) {
        setLocalDevices(res.data.trustedDevices)
      }
      setEpochDisplay(res.data.activeKeyEpoch)
    })
    if (pairingPayload === DEFAULT_SAMPLE_QR_PAYLOAD) {
      void syncApi.startTailscalePairing({ preferredMode: 'direct_ip' }).then((res) => {
        if (!cancelled && res.ok && res.data) {
          setLiveQrPayload(res.data.qrPayload)
        }
      })
    }
    return () => {
      cancelled = true
    }
  }, [isOpen, pairingPayload, trustedDevices.length])

  const effectiveQrPayload = liveQrPayload ?? pairingPayload
  const activeSessionId = liveQrPayload?.randomPairingSessionId ?? null

  // Poll `syncApi.getPairingSas` while open until peer connects and produces a live 6-digit SAS.
  useEffect(() => {
    if (!isOpen || sasCode !== undefined || !activeSessionId || sasConfirmed) return
    const syncApi = getGildstepSyncApi()
    if (!syncApi) return
    let cancelled = false

    const pollOnce = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      void syncApi.getPairingSas({ pairingSessionId: activeSessionId }).then((res) => {
        if (cancelled || !res.ok || !res.data?.sasCode) return
        setLiveSasCode(res.data.sasCode)
      })
    }

    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        pollOnce()
      }
    }

    pollOnce()
    const timer = window.setInterval(pollOnce, 1000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility)
    }
    return () => {
      cancelled = true
      window.clearInterval(timer)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility)
      }
    }
  }, [isOpen, sasCode, activeSessionId, sasConfirmed])

  const effectiveSasCode = liveSasCode ?? sasCode ?? null
  const displayedDevices = trustedDevices.length > 0 ? trustedDevices : localDevices

  const serializedQrJson = useMemo(() => {
    // Strictly enforce zero-secret QR contract: only allowlisted DevicePairingQrPayload fields.
    const safePayload: DevicePairingQrPayload = {
      protocolVersion: 1,
      randomPairingSessionId: effectiveQrPayload.randomPairingSessionId,
      ephemeralPairingPublicKey: effectiveQrPayload.ephemeralPairingPublicKey,
      oneTimeRandomChallenge: effectiveQrPayload.oneTimeRandomChallenge,
      candidateAddresses: effectiveQrPayload.candidateAddresses,
      expiresAt: effectiveQrPayload.expiresAt
    }
    return JSON.stringify(safePayload)
  }, [effectiveQrPayload])

  const pairingUri = useMemo(() => {
    const encoded = encodeURIComponent(encodeUtf8ToBase64(serializedQrJson))
    return `gildstep://pair/v1?p=${encoded}`
  }, [serializedQrJson])

  const compactPairingUri = useMemo(() => {
    const params = new URLSearchParams({
      sid: effectiveQrPayload.randomPairingSessionId,
      pub: effectiveQrPayload.ephemeralPairingPublicKey,
      chal: effectiveQrPayload.oneTimeRandomChallenge,
      addrs: effectiveQrPayload.candidateAddresses.slice(0, 2).join(','),
      exp: effectiveQrPayload.expiresAt
    })
    return `gildstep://pair/v1?${params.toString()}`
  }, [effectiveQrPayload])

  const qrMatrix = useMemo(() => {
    try {
      return generateQrMatrix(pairingUri, 'M')
    } catch {
      try {
        return generateQrMatrix(pairingUri, 'L')
      } catch {
        try {
          return generateQrMatrix(compactPairingUri, 'L')
        } catch {
          return null
        }
      }
    }
  }, [pairingUri, compactPairingUri])

  const handleCopyPairingLink = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(pairingUri)
      }
      setCopiedUri(true)
      pushToast({
        tone: 'ok',
        title: t('tailscalePairing.copiedPairingLink')
      })
      window.setTimeout(() => setCopiedUri(false), 2000)
    } catch {
      // ignore clipboard errors in headless environments
    }
  }

  const handleConfirmSas = async () => {
    if (!effectiveSasCode) return
    let ok = true
    if (onConfirmSasPairing) {
      ok = await onConfirmSasPairing(effectiveSasCode)
    } else {
      const syncApi = getGildstepSyncApi()
      if (syncApi && liveQrPayload) {
        const sasCheck = await syncApi.getPairingSas({
          pairingSessionId: liveQrPayload.randomPairingSessionId
        })
        const resolvedSas = sasCheck.ok && sasCheck.data?.sasCode ? sasCheck.data.sasCode : effectiveSasCode
        if (resolvedSas !== effectiveSasCode) setLiveSasCode(resolvedSas)
        const confirmed = await syncApi.confirmPairingSas({
          pairingSessionId: liveQrPayload.randomPairingSessionId,
          sasCode: resolvedSas
        })
        ok = Boolean(confirmed.ok)
        if (confirmed.ok && confirmed.data) {
          setLocalDevices((prev) => [...prev.filter((d) => d.deviceId !== confirmed.data!.deviceId), confirmed.data!])
        }
      }
    }
    if (ok) {
      setSasConfirmed(true)
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gildstep:sync-config-changed'))
      }
      pushToast({
        tone: 'ok',
        title: t('tailscalePairing.toastConfirmed')
      })
    }
  }

  const handleConfirmRevoke = async () => {
    if (!revokingDeviceId) return
    if (revokePassphrase.trim().length < 4) {
      setRevokeError(t('tailscalePairing.errNeedPassphrase'))
      return
    }
    setRevokeError(null)
    let nextEpoch = epochDisplay + 1
    if (onRevokeDevice) {
      const res = await onRevokeDevice({
        deviceId: revokingDeviceId,
        passphrase: revokePassphrase.trim()
      })
      if (res) {
        nextEpoch = res.newKeyEpoch
        setEpochDisplay(res.newKeyEpoch)
      }
    } else {
      const syncApi = getGildstepSyncApi()
      if (syncApi) {
        const res = await syncApi.revokeDevice({
          revokedDeviceId: revokingDeviceId,
          passphrase: revokePassphrase.trim()
        })
        if (!res.ok) {
          setRevokeError(res.message || t('tailscalePairing.errRevokeFailed'))
          return
        }
        if (res.data) {
          nextEpoch = res.data.newKeyEpoch
          setEpochDisplay(res.data.newKeyEpoch)
        }
      } else {
        setEpochDisplay(nextEpoch)
      }
      setLocalDevices((prev) =>
        prev.map((d) =>
          d.deviceId === revokingDeviceId ? { ...d, status: 'revoked' as const } : d
        )
      )
    }
    setRevokingDeviceId(null)
    setRevokePassphrase('')
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('gildstep:sync-config-changed'))
    }
    pushToast({
      tone: 'ok',
      title: t('tailscalePairing.toastRevoked', { epoch: nextEpoch })
    })
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('tailscalePairing.title')}
      description={t('tailscalePairing.description')}
      widthClass="max-w-[680px]"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-primary">
            {t('tailscalePairing.done')}
          </button>
        </div>
      }
    >
      <div data-testid="tailscale-pairing-modal" className="space-y-4">
        {/* Step 1: Zero-Secret Pairing QR + 6-Digit SAS Verification */}
        <section
          className="grid grid-cols-1 gap-3.5 rounded-[8px] border p-3.5 sm:grid-cols-2"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <QrCode size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>{t('tailscalePairing.step1Heading')}</span>
            </div>
            <div
              data-testid="tailscale-qr-payload-box"
              data-qr-payload={serializedQrJson}
              data-pairing-uri={pairingUri}
              className="flex flex-col items-center justify-center gap-2 rounded-[8px] border p-3.5 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              {qrMatrix ? (
                <svg
                  data-testid="tailscale-qr-svg"
                  width="168"
                  height="168"
                  viewBox={`0 0 ${qrMatrix.size + 8} ${qrMatrix.size + 8}`}
                  role="img"
                  aria-label={t('tailscalePairing.step1Heading')}
                  shapeRendering="crispEdges"
                  className="rounded-[6px] bg-white p-1"
                >
                  <rect
                    x={0}
                    y={0}
                    width={qrMatrix.size + 8}
                    height={qrMatrix.size + 8}
                    fill="#FFFFFF"
                  />
                  {qrMatrix.modules.map((row, rIdx) =>
                    row.map((dark, cIdx) =>
                      dark ? (
                        <rect
                          key={`${rIdx}-${cIdx}`}
                          x={cIdx + 4}
                          y={rIdx + 4}
                          width={1}
                          height={1}
                          fill="#111827"
                        />
                      ) : null
                    )
                  )}
                </svg>
              ) : (
                <QrCode size={72} strokeWidth={1.35} style={{ color: 'var(--ink-primary)' }} />
              )}
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('tailscalePairing.qrMeta')}
              </div>
              <div className="max-w-full truncate font-mono-num text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <MaskedValue value={effectiveQrPayload.candidateAddresses[0] ?? 'tailnet'} />
              </div>
              <button
                type="button"
                data-testid="tailscale-copy-uri-btn"
                onClick={() => void handleCopyPairingLink()}
                className="fv-btn fv-btn-ghost mt-0.5 h-7 px-2.5 text-[11.5px]"
              >
                {copiedUri ? <Check size={12.5} strokeWidth={2} /> : <Copy size={12.5} strokeWidth={1.85} />}
                <span>
                  {copiedUri
                    ? t('tailscalePairing.copiedPairingLink')
                    : t('tailscalePairing.copyPairingLink')}
                </span>
              </button>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
                <span>{t('tailscalePairing.step2Heading')}</span>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {t('tailscalePairing.step2Desc')}
              </p>
              <div
                data-testid="tailscale-sas-code"
                data-sas-state={effectiveSasCode ? 'ready' : 'waiting'}
                className="rounded-[8px] border px-3 py-3 text-center"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: effectiveSasCode ? 'var(--accent-border)' : 'var(--border-hairline)',
                  color: effectiveSasCode ? 'var(--accent)' : 'var(--ink-muted)'
                }}
              >
                {effectiveSasCode ? (
                  <span className="font-mono-num text-[24px] font-bold tracking-[0.22em]">
                    {formatSasCode(effectiveSasCode)}
                  </span>
                ) : (
                  <span className="text-[12px] font-medium">
                    {t('tailscalePairing.waitingForPeerSas')}
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              data-testid="tailscale-confirm-sas-btn"
              disabled={sasConfirmed || !effectiveSasCode}
              onClick={() => void handleConfirmSas()}
              className="fv-btn fv-btn-primary w-full justify-center"
            >
              <CheckCircle2 size={13.5} strokeWidth={1.9} />
              <span>
                {sasConfirmed
                  ? t('tailscalePairing.sasConfirmedBtn')
                  : t('tailscalePairing.sasConfirmBtn')}
              </span>
            </button>
          </div>
        </section>

        {/* Serve HTTPS Privacy & Non-Clobber Notice */}
        <div
          className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--status-warn-soft)',
            borderColor: 'var(--status-warn-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
          <span>{t('tailscalePairing.nonClobberNotice')}</span>
        </div>

        {/* Permanent Trusted Devices & Revocation */}
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('tailscalePairing.trustedHeading')}
            </div>
            <Badge tone="neutral">
              {t('tailscalePairing.activeEpochBadge', { epoch: epochDisplay })}
            </Badge>
          </div>

          {displayedDevices.length === 0 ? (
            <div
              className="rounded-[6px] border px-3.5 py-3 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-muted)'
              }}
            >
              {t('tailscalePairing.emptyDevices')}
            </div>
          ) : (
            <div className="divide-y rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
              {displayedDevices.map((device) => {
                const isRevoked = device.status === 'revoked'
                return (
                  <div
                    key={device.deviceId}
                    data-testid={`trusted-device-row-${device.deviceId}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px]"
                  >
                    <div className="flex items-center gap-2.5">
                      {device.platform === 'android' || device.platform === 'ios' ? (
                        <Smartphone size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                      ) : (
                        <Laptop size={14} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                      )}
                      <div>
                        <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                          <MaskedValue value={device.displayName} />
                          <Badge tone={isRevoked ? 'danger' : 'ok'}>
                            {isRevoked
                              ? t('tailscalePairing.statusRevoked')
                              : t('tailscalePairing.statusTrusted')}
                          </Badge>
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {device.platform} · {t('tailscalePairing.epochRange', { min: device.minKeyEpoch, max: device.maxKeyEpoch })}
                        </div>
                      </div>
                    </div>

                    {!isRevoked ? (
                      <button
                        type="button"
                        data-testid={`revoke-device-btn-${device.deviceId}`}
                        onClick={() => {
                          setRevokingDeviceId(device.deviceId)
                          setRevokeError(null)
                        }}
                        className="fv-btn fv-btn-danger !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <Trash2 size={12} strokeWidth={1.85} />
                        <span>{t('tailscalePairing.revokeBtn')}</span>
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}

          {revokingDeviceId ? (
            <div
              data-testid="revoke-device-confirm-box"
              className="space-y-2.5 rounded-[8px] border p-3"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)'
              }}
            >
              <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--status-danger)' }}>
                <ShieldAlert size={14} strokeWidth={1.9} />
                <span>{t('tailscalePairing.revokeHeading')}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  data-testid="revoke-device-passphrase-input"
                  value={revokePassphrase}
                  onChange={(e) => setRevokePassphrase(e.target.value)}
                  placeholder={privacyBlur ? '••••••' : t('tailscalePairing.passphrasePlaceholder')}
                  className="fv-input flex-1"
                />
                <button
                  type="button"
                  data-testid="revoke-device-submit-btn"
                  onClick={() => void handleConfirmRevoke()}
                  className="fv-btn fv-btn-danger !h-8"
                >
                  {t('tailscalePairing.confirmRevokeBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRevokingDeviceId(null)
                    setRevokePassphrase('')
                    setRevokeError(null)
                  }}
                  className="fv-btn !h-8"
                >
                  {t('tailscalePairing.cancel')}
                </button>
              </div>
              {revokeError ? (
                <div className="text-[11.5px]" style={{ color: 'var(--status-danger)' }}>
                  {revokeError}
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>
    </Dialog>
  )
}
