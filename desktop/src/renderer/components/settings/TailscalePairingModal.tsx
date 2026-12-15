import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  Laptop,
  QrCode,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2
} from 'lucide-react'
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

/**
 * Tailscale QR Pairing (6-digit SAS) & Permanent Trusted Device Manager (Task 18):
 * - QR payload contains ONLY ephemeral public parameters (strictly ZERO passphrase / master key).
 * - Confirms pairing via 6-digit Short Authentication String (SAS) verified on both screens.
 * - Lists permanent trusted devices and requires Sync Passphrase to revoke + rotate keyEpoch + 1.
 */
export function TailscalePairingModal({
  open: openProp,
  onClose,
  pairingPayload = DEFAULT_SAMPLE_QR_PAYLOAD,
  sasCode = '482 917',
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
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null)
  const [revokePassphrase, setRevokePassphrase] = useState('')
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const [localDevices, setLocalDevices] = useState<readonly TrustedDeviceRecord[]>(trustedDevices)
  const [epochDisplay, setEpochDisplay] = useState(activeKeyEpoch)

  useEffect(() => {
    if (!isOpen) return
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
  const effectiveSasCode = liveSasCode ?? sasCode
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

  const handleConfirmSas = async () => {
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
              className="flex flex-col items-center justify-center gap-2 rounded-[8px] border p-4 text-center"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <QrCode size={72} strokeWidth={1.35} style={{ color: 'var(--ink-primary)' }} />
              <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('tailscalePairing.qrMeta')}
              </div>
              <div className="max-w-full truncate font-mono-num text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <MaskedValue value={effectiveQrPayload.candidateAddresses[0] ?? 'tailnet'} />
              </div>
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
                className="rounded-[8px] border py-3 text-center font-mono-num text-[24px] font-bold tracking-[0.22em]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--accent)'
                }}
              >
                {effectiveSasCode}
              </div>
            </div>

            <button
              type="button"
              data-testid="tailscale-confirm-sas-btn"
              disabled={sasConfirmed}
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
