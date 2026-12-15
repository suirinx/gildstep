import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cloud,
  KeyRound,
  Laptop,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi
} from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'
import { SyncMirrorSection } from './SyncMirrorSection'

export interface SyncCenterSectionProps {
  /** Optional initial expanded state for the collapsed "More sync options" drawer (LAN / WebDAV / Folder). */
  initialMoreOptionsOpen?: boolean
  /** Optional override conflict count for SSR/unit tests or SyncCoordinator bridge. */
  openConflictCountOverride?: number
  /** Optional override trusted device count for SSR/unit tests or SyncCoordinator bridge. */
  trustedDeviceCountOverride?: number
}

/**
 * Everyday Multi-Device Sync Center (v1.0.0 Task 18):
 * - Promotes the 2 primary zero-config / end-to-end encrypted sync transports:
 *   1. Tailscale Native Direct Sync (Serve HTTPS / Direct IP + 6-digit SAS QR pairing)
 *   2. Google Drive Native Sync (private appData space + opt-in visible backup + BYO OAuth)
 * - Collapses secondary options (LAN, HTTPS WebDAV, Local Folder) under "More sync options".
 * - Uses plain everyday bilingual copy without technical jargon.
 */
export function SyncCenterSection({
  initialMoreOptionsOpen = false,
  openConflictCountOverride,
  trustedDeviceCountOverride
}: SyncCenterSectionProps) {
  const { i18n } = useTranslation('settings')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN').toLowerCase().startsWith('zh')

  const openModal = useAppStore((s) => s.openModal)
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const lanSyncStatus = useAppStore((s) => s.lanSyncStatus)
  const security = useAppStore((s) => s.security)
  const pushToast = useAppStore((s) => s.pushToast)

  const [moreOptionsOpen, setMoreOptionsOpen] = useState(initialMoreOptionsOpen)
  const [driveVisibleBackupOptIn, setDriveVisibleBackupOptIn] = useState(false)
  const [tailscaleMode, setTailscaleMode] = useState<'serve_https' | 'direct_ip'>('serve_https')
  const [syncingQuick, setSyncingQuick] = useState<'tailscale' | 'google_drive' | null>(null)

  const openConflictCount = useMemo(() => {
    if (typeof openConflictCountOverride === 'number') return openConflictCountOverride
    return syncMirrorStatus?.remoteStatus === 'conflict' ? 1 : 0
  }, [openConflictCountOverride, syncMirrorStatus?.remoteStatus])

  const trustedDeviceCount = useMemo(() => {
    if (typeof trustedDeviceCountOverride === 'number') return trustedDeviceCountOverride
    return lanSyncStatus?.running ? 2 : 1
  }, [trustedDeviceCountOverride, lanSyncStatus?.running])

  const handleQuickSyncCheck = async (target: 'tailscale' | 'google_drive') => {
    setSyncingQuick(target)
    try {
      await new Promise((resolve) => setTimeout(resolve, 120))
      pushToast({
        tone: 'info',
        title:
          target === 'tailscale'
            ? isZh
              ? '请先配对受信任设备以开始 Tailscale 直连同步'
              : 'Pair a trusted device first to start Tailscale direct sync'
            : isZh
              ? '请先连接 Google Drive 或配置自有 OAuth 凭据'
              : 'Connect Google Drive or configure your own OAuth credentials first'
      })
    } finally {
      setSyncingQuick(null)
    }
  }

  return (
    <section
      id="sync-center-section"
      data-testid="sync-center-section"
      className="flex flex-col gap-4"
    >
      {/* Header & Conflict / Device Summary */}
      <div className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Cloud size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {isZh ? '多设备加密同步中心' : 'Encrypted Multi-Device Sync'}
            </h2>
            <Badge tone="ok">
              <ShieldCheck size={11} strokeWidth={1.9} />
              <span>{isZh ? '端到端加密 · 零明文云端' : 'End-to-End Encrypted'}</span>
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="sync-open-conflicts-btn"
              onClick={() => openModal('conflict_center')}
              className="fv-btn !h-7 !text-[12px]"
              style={
                openConflictCount > 0
                  ? {
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--status-warn)'
                    }
                  : undefined
              }
            >
              {openConflictCount > 0 ? (
                <AlertTriangle size={12.5} strokeWidth={1.9} />
              ) : (
                <CheckCircle2 size={12.5} strokeWidth={1.85} />
              )}
              <span>
                {openConflictCount > 0
                  ? isZh
                    ? `${openConflictCount} 项同步冲突待确认`
                    : `${openConflictCount} Sync Conflict(s)`
                  : isZh
                    ? '冲突核对中心'
                    : 'Conflict Center'}
              </span>
            </button>

            <button
              type="button"
              data-testid="sync-open-devices-btn"
              onClick={() => openModal('tailscale_pairing')}
              className="fv-btn !h-7 !text-[12px]"
            >
              <Smartphone size={12.5} strokeWidth={1.8} />
              <span>
                {isZh
                  ? `受信任设备 (${trustedDeviceCount})`
                  : `Trusted Devices (${trustedDeviceCount})`}
              </span>
            </button>
          </div>
        </div>

        <div className="space-y-4 p-4">
          <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {isZh
              ? '所有同步记录都在本机先完成端到端加密再传输，云端和中继节点永远无法读取您的账户余额或持仓。日常推荐使用 Tailscale 直连或 Google Drive 私有空间。'
              : 'All changes are end-to-end encrypted on your device before leaving. Neither cloud providers nor relays can ever read your balances or holdings.'}
          </p>

          {/* Two Primary Sync Cards: Tailscale Native & Google Drive Native */}
          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
            {/* Primary 1: Tailscale Native Direct Sync */}
            <article
              data-testid="sync-card-tailscale"
              className="flex flex-col justify-between gap-3 rounded-[10px] border p-4"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--accent-border)'
              }}
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <h3
                      className="m-0 text-[13.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {isZh ? 'Tailscale 跨网直连同步' : 'Tailscale Direct Sync'}
                    </h3>
                  </div>
                  <Badge tone="accent">{isZh ? '推荐 · 极速直连' : 'Recommended · Direct'}</Badge>
                </div>

                <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh
                    ? '手机与电脑通过您的私有 Tailscale 网络直接双向同步，无需第三方云盘中转，支持扫码与 6 位安全确认码永久配对。'
                    : 'Sync directly between your desktop and phone over your private Tailscale network with zero third-party storage. Pair once using QR + 6-digit safety code.'}
                </p>

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    data-testid="sync-tailscale-mode-serve"
                    aria-pressed={tailscaleMode === 'serve_https'}
                    onClick={() => setTailscaleMode('serve_https')}
                    className={
                      tailscaleMode === 'serve_https'
                        ? 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'
                        : 'fv-btn !h-7 !px-2.5 !text-[11.5px]'
                    }
                  >
                    {isZh ? '模式 A：Tailscale Serve HTTPS' : 'Mode A: Serve HTTPS'}
                  </button>
                  <button
                    type="button"
                    data-testid="sync-tailscale-mode-direct"
                    aria-pressed={tailscaleMode === 'direct_ip'}
                    onClick={() => setTailscaleMode('direct_ip')}
                    className={
                      tailscaleMode === 'direct_ip'
                        ? 'fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]'
                        : 'fv-btn !h-7 !px-2.5 !text-[11.5px]'
                    }
                  >
                    {isZh ? '模式 B：Tailscale 直连 IP' : 'Mode B: Direct Tailnet IP'}
                  </button>
                </div>

                {tailscaleMode === 'serve_https' ? (
                  <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {isZh
                      ? '隐私提示：Serve HTTPS 会为设备的 .ts.net 域名申请公开证书（仅包含域名，不含任何账本数据）；如希望隐藏设备名，可切换为模式 B 直连 IP。'
                      : 'Privacy note: Serve HTTPS issues a public TLS certificate for your .ts.net hostname (never ledger data). Switch to Direct IP if you prefer not to publish a hostname.'}
                  </p>
                ) : (
                  <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
                    {isZh
                      ? '通过 100.x.y.z / fd7a 私有地址直连，应用层全程采用设备公钥双向校验与独立端到端加密。'
                      : 'Connects directly over your private 100.x.y.z / fd7a address with mutual device key authentication and end-to-end encryption.'}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <span className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  <Laptop size={12.5} strokeWidth={1.8} />
                  <MaskedValue
                    value={
                      isZh
                        ? `本机：${syncMirrorStatus?.settings?.deviceName || 'Windows 桌面端'}`
                        : `This PC: ${syncMirrorStatus?.settings?.deviceName || 'Windows Desktop'}`
                    }
                  />
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="sync-tailscale-pair-btn"
                    onClick={() => openModal('tailscale_pairing')}
                    className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                  >
                    <QrCode size={12.5} strokeWidth={1.85} />
                    <span>{isZh ? '扫码配对 / 管理设备' : 'Pair / Manage Devices'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="sync-tailscale-sync-now-btn"
                    disabled={syncingQuick === 'tailscale'}
                    onClick={() => void handleQuickSyncCheck('tailscale')}
                    className="fv-btn !h-7 !text-[12px]"
                  >
                    <RefreshCw
                      size={12}
                      strokeWidth={1.85}
                      className={syncingQuick === 'tailscale' ? 'fv-spin' : ''}
                    />
                    <span>{isZh ? '立即同步' : 'Sync Now'}</span>
                  </button>
                </div>
              </div>
            </article>

            {/* Primary 2: Google Drive Native Sync */}
            <article
              data-testid="sync-card-google-drive"
              className="flex flex-col justify-between gap-3 rounded-[10px] border p-4"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Cloud size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                    <h3
                      className="m-0 text-[13.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {isZh ? 'Google Drive 私有加密同步' : 'Google Drive Private Sync'}
                    </h3>
                  </div>
                  <Badge tone="ok">{isZh ? '推荐 · 离线随时同步' : 'Recommended · Cloud'}</Badge>
                </div>

                <p className="m-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                  {isZh
                    ? '默认仅使用应用专属隐藏空间（drive.appdata）保存加密变更包，不会访问您网盘中的任何其他文件，支持离线后自动增量续传。'
                    : 'Stores encrypted change packets exclusively in the hidden app-private space (drive.appdata). Never reads or lists any other files in your Drive.'}
                </p>

                <label className="flex cursor-pointer items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]" style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}>
                  <input
                    type="checkbox"
                    data-testid="sync-gdrive-visible-backup-optin"
                    checked={driveVisibleBackupOptIn}
                    onChange={(e) => setDriveVisibleBackupOptIn(e.target.checked)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span style={{ color: 'var(--ink-secondary)' }}>
                    {isZh
                      ? '额外开启可见文件夹导出（drive.file）：允许手动导出加密 .gsbackup 备份到我的云端硬盘'
                      : 'Optional visible backup export (drive.file): allow manually exporting encrypted .gsbackup copies to My Drive'}
                  </span>
                </label>

                <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {security.privacyBlur
                    ? isZh
                      ? '隐私遮罩已开启 · 账号与凭据状态已隐藏'
                      : 'Privacy mask active · account & credential status hidden'
                    : isZh
                      ? '支持内置同步接入，或随时配置您自己的 Google Cloud OAuth Client ID + Client Secret（Windows DPAPI 加密保存）。'
                      : 'Supports built-in sync or your own Google Cloud OAuth Client ID + Client Secret (stored encrypted via Windows DPAPI).'}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: 'var(--border-hairline)' }}>
                <button
                  type="button"
                  data-testid="sync-gdrive-byo-btn"
                  onClick={() => openModal('gdrive_byo')}
                  className="fv-btn !h-7 !text-[12px]"
                >
                  <KeyRound size={12.5} strokeWidth={1.85} />
                  <span>{isZh ? '自有 OAuth 凭据与迁移向导' : 'BYO OAuth & Migration'}</span>
                </button>

                <button
                  type="button"
                  data-testid="sync-gdrive-connect-btn"
                  disabled={syncingQuick === 'google_drive'}
                  onClick={() => void handleQuickSyncCheck('google_drive')}
                  className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                >
                  <RefreshCw
                    size={12}
                    strokeWidth={1.85}
                    className={syncingQuick === 'google_drive' ? 'fv-spin' : ''}
                  />
                  <span>{isZh ? '连接 / 立即同步' : 'Connect / Sync Now'}</span>
                </button>
              </div>
            </article>
          </div>
        </div>
      </div>

      {/* Collapsible Secondary Sync Options: LAN / HTTPS WebDAV / Local Folder */}
      <div className="fv-panel overflow-hidden">
        <button
          type="button"
          data-testid="sync-more-options-toggle"
          aria-expanded={moreOptionsOpen}
          onClick={() => setMoreOptionsOpen((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
          style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--ink-primary)' }}
        >
          <div className="flex items-center gap-2">
            {moreOptionsOpen ? (
              <ChevronDown size={15} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            ) : (
              <ChevronRight size={15} strokeWidth={1.9} style={{ color: 'var(--ink-muted)' }} />
            )}
            <span className="text-[13px] font-semibold">
              {isZh
                ? '更多同步方式（局域网 LAN / HTTPS WebDAV / 本地同步文件夹）'
                : 'More sync options (LAN / HTTPS WebDAV / Local Sync Folder)'}
            </span>
          </div>
          <Badge tone="neutral">
            {moreOptionsOpen
              ? isZh
                ? '点击收起'
                : 'Collapse'
              : isZh
                ? '默认折叠'
                : 'Collapsed'}
          </Badge>
        </button>

        {moreOptionsOpen ? (
          <div
            data-testid="sync-more-options-body"
            className="border-t p-4"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <SyncMirrorSection />
          </div>
        ) : null}
      </div>
    </section>
  )
}
