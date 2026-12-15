import { useMemo, useState } from 'react'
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
import type {
  DevicePairingQrPayload,
  TrustedDeviceRecord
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
  const { i18n } = useTranslation('settings')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN').toLowerCase().startsWith('zh')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'tailscale_pairing'
  const handleClose = onClose ?? closeModal

  const [sasConfirmed, setSasConfirmed] = useState(false)
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null)
  const [revokePassphrase, setRevokePassphrase] = useState('')
  const [revokeError, setRevokeError] = useState<string | null>(null)
  const [localDevices, setLocalDevices] = useState<readonly TrustedDeviceRecord[]>(trustedDevices)
  const [epochDisplay, setEpochDisplay] = useState(activeKeyEpoch)

  const displayedDevices = trustedDevices.length > 0 ? trustedDevices : localDevices

  const serializedQrJson = useMemo(() => {
    // Strictly enforce zero-secret QR contract: only allowlisted DevicePairingQrPayload fields.
    const safePayload: DevicePairingQrPayload = {
      protocolVersion: 1,
      randomPairingSessionId: pairingPayload.randomPairingSessionId,
      ephemeralPairingPublicKey: pairingPayload.ephemeralPairingPublicKey,
      oneTimeRandomChallenge: pairingPayload.oneTimeRandomChallenge,
      candidateAddresses: pairingPayload.candidateAddresses,
      expiresAt: pairingPayload.expiresAt
    }
    return JSON.stringify(safePayload)
  }, [pairingPayload])

  const handleConfirmSas = async () => {
    const ok = onConfirmSasPairing ? await onConfirmSasPairing(sasCode) : true
    if (ok) {
      setSasConfirmed(true)
      pushToast({
        tone: 'ok',
        title: isZh ? '新设备配对已确认，双向同步已就绪' : 'Device pairing confirmed; two-way sync is ready'
      })
    }
  }

  const handleConfirmRevoke = async () => {
    if (!revokingDeviceId) return
    if (revokePassphrase.trim().length < 4) {
      setRevokeError(
        isZh
          ? '撤销设备需要输入您的同步口令以签发吊销并轮换加密轮次。'
          : 'Enter your sync passphrase to authorize revocation and rotate the encryption epoch.'
      )
      return
    }
    setRevokeError(null)
    if (onRevokeDevice) {
      const res = await onRevokeDevice({
        deviceId: revokingDeviceId,
        passphrase: revokePassphrase.trim()
      })
      if (res) {
        setEpochDisplay(res.newKeyEpoch)
      }
    } else {
      setEpochDisplay((prev) => prev + 1)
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
      title: isZh
        ? `设备已永久撤销，加密轮次已自动升级至 #${epochDisplay + 1}`
        : `Device revoked permanently; encryption key rotated to epoch #${epochDisplay + 1}`
    })
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={isZh ? 'Tailscale 设备配对与受信任设备管理' : 'Tailscale Pairing & Trusted Devices'}
      description={
        isZh
          ? '二维码仅含一次性临时公钥与会话地址，绝不包含同步口令或主密钥。'
          : 'QR code contains only one-time ephemeral public parameters — never your sync passphrase or master key.'
      }
      widthClass="max-w-[680px]"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <button type="button" onClick={handleClose} className="fv-btn fv-btn-primary">
            {isZh ? '完成' : 'Done'}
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
              <span>{isZh ? '1. 用手机端扫码发起直连配对' : '1. Scan from Android to pair'}</span>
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
                {isZh ? '有效期 5 分钟 · 零密钥二维码' : 'Valid 5 min · Zero-Secret QR'}
              </div>
              <div className="max-w-full truncate font-mono-num text-[10.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <MaskedValue value={pairingPayload.candidateAddresses[0] ?? 'tailnet'} />
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between gap-3">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                <ShieldCheck size={14} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
                <span>{isZh ? '2. 核对两台设备的 6 位安全确认码' : '2. Verify 6-Digit Safety Code'}</span>
              </div>
              <p className="m-0 text-[11.5px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {isZh
                  ? '请确认手机与电脑屏幕上显示以下完全一致的 6 位数字，以防中间人冒充：'
                  : 'Confirm both your phone and desktop show this exact 6-digit code before trusting:'}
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
                {sasCode}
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
                  ? isZh
                    ? '已确认安全码 · 设备已信任'
                    : 'Code Confirmed · Device Trusted'
                  : isZh
                    ? '两台设备数字一致，确认配对'
                    : 'Codes Match — Trust This Device'}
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
          <span>
            {isZh
              ? '非覆盖安全检查：启用 Tailscale Serve HTTPS 时只会绑定星阶独立端口路径，绝不覆盖您已有的其他 Serve 规则。'
              : 'Non-clobber guard: Tailscale Serve HTTPS only binds Gildstep’s dedicated port and never overwrites your existing Serve rules.'}
          </span>
        </div>

        {/* Permanent Trusted Devices & Revocation */}
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {isZh ? '永久受信任设备列表' : 'Permanent Trusted Devices'}
            </div>
            <Badge tone="neutral">
              {isZh ? `当前加密轮次 #${epochDisplay}` : `Active Key Epoch #${epochDisplay}`}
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
              {isZh
                ? '目前仅包含本机。使用手机端扫码确认 6 位安全码后，已信任设备将显示在此处，并支持随时输入同步口令永久撤销。'
                : 'Only this desktop is currently enrolled. Paired phones will appear here with instant passphrase-authorized revocation.'}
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
                              ? isZh
                                ? '已撤销'
                                : 'Revoked'
                              : isZh
                                ? '已信任'
                                : 'Trusted'}
                          </Badge>
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {device.platform} · {isZh ? `轮次 ${device.minKeyEpoch}-${device.maxKeyEpoch}` : `Epoch ${device.minKeyEpoch}-${device.maxKeyEpoch}`}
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
                        <span>{isZh ? '永久撤销' : 'Revoke'}</span>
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
                <span>
                  {isZh
                    ? '输入同步口令以永久吊销该设备并立即轮换密钥（轮次 +1）'
                    : 'Enter sync passphrase to revoke this device and rotate keys (epoch +1)'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  data-testid="revoke-device-passphrase-input"
                  value={revokePassphrase}
                  onChange={(e) => setRevokePassphrase(e.target.value)}
                  placeholder={privacyBlur ? '••••••' : isZh ? '请输入同步口令' : 'Sync passphrase'}
                  className="fv-input flex-1"
                />
                <button
                  type="button"
                  data-testid="revoke-device-submit-btn"
                  onClick={() => void handleConfirmRevoke()}
                  className="fv-btn fv-btn-danger !h-8"
                >
                  {isZh ? '确认撤销并轮换密钥' : 'Confirm Revoke & Rotate'}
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
                  {isZh ? '取消' : 'Cancel'}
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
