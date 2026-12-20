import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Inbox,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Square,
  Wifi,
  WifiOff,
  X
} from 'lucide-react'
import type { MobileDraftInboxItem, MobileDraftKind, QrMatrix } from '@shared/types/domain'
import { fromScaledPrice, fromScaledQty } from '@shared/engine/money'
import { generateQrMatrix } from '@shared/engine/qrMatrix'
import { formatMoney, useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface MobileSyncCompanionSectionProps {
  /** Optional one-time sync passphrase entered in the parent SyncMirrorSection. */
  manualPassphrase?: string
}

const QR_QUIET_ZONE_MODULES = 4
// Explicit high-contrast monochrome palette strictly for physical camera QR scanning.
const QR_LIGHT_BG = '#FFFFFF'
const QR_DARK_MODULE = '#000000'

function formatPackageBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function buildQrSvgPath(matrix: QrMatrix, quietZone: number): string {
  const segments: string[] = []
  for (let row = 0; row < matrix.size; row += 1) {
    const line = matrix.modules[row]
    if (!line) continue
    let col = 0
    while (col < matrix.size) {
      if (!line[col]) {
        col += 1
        continue
      }
      const runStart = col
      while (col < matrix.size && line[col]) {
        col += 1
      }
      const runWidth = col - runStart
      segments.push(`M${runStart + quietZone} ${row + quietZone}h${runWidth}v1h-${runWidth}z`)
    }
  }
  return segments.join('')
}

function formatUtcTimestamp(iso: string | null | undefined): string {
  if (!iso) return ''
  return iso.replace('T', ' ').slice(0, 19)
}

function formatCountdownMmSs(expiresAtIso: string | null | undefined, nowMs: number): string {
  if (!expiresAtIso) return '15:00'
  const expiresMs = Date.parse(expiresAtIso)
  if (!Number.isFinite(expiresMs)) return '15:00'
  const remSec = Math.max(0, Math.floor((expiresMs - nowMs) / 1000))
  const mm = Math.floor(remSec / 60)
  const ss = remSec % 60
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`
}

function draftOperationCategory(kind: MobileDraftKind): 'create' | 'edit' | 'reverse' {
  if (kind === 'edit_activity_draft') return 'edit'
  if (kind === 'reverse_activity_draft') return 'reverse'
  return 'create'
}

export function MobileSyncCompanionSection({
  manualPassphrase = ''
}: MobileSyncCompanionSectionProps) {
  const { t } = useTranslation('settings')
  const ledgerText = useLedgerText()

  const activeProfile = useAppStore((s) => s.activeProfile)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const accounts = useAppStore((s) => s.accounts)
  const syncMirrorStatus = useAppStore((s) => s.syncMirrorStatus)
  const mobilePairingPayload = useAppStore((s) => s.mobilePairingPayload)
  const mobileDraftInbox = useAppStore((s) => s.mobileDraftInbox)
  const lastMobileProjectionPublish = useAppStore((s) => s.lastMobileProjectionPublish)
  const publishingMobileProjection = useAppStore((s) => s.publishingMobileProjection)
  const loadingMobilePairing = useAppStore((s) => s.loadingMobilePairing)
  const scanningMobileDrafts = useAppStore((s) => s.scanningMobileDrafts)
  const committingMobileDrafts = useAppStore((s) => s.committingMobileDrafts)
  const lanSyncStatus = useAppStore((s) => s.lanSyncStatus)
  const lanPendingDraftNotifications = useAppStore((s) => s.lanPendingDraftNotifications)
  const loadingLanSync = useAppStore((s) => s.loadingLanSync)

  const updateSyncMirrorSettings = useAppStore((s) => s.updateSyncMirrorSettings)
  const publishMobileProjectionNow = useAppStore((s) => s.publishMobileProjectionNow)
  const getMobilePairingPayload = useAppStore((s) => s.getMobilePairingPayload)
  const scanMobileDraftInbox = useAppStore((s) => s.scanMobileDraftInbox)
  const commitMobileDraftInboxItems = useAppStore((s) => s.commitMobileDraftInboxItems)
  const dismissMobileDraftInboxItem = useAppStore((s) => s.dismissMobileDraftInboxItem)
  const startLanSync = useAppStore((s) => s.startLanSync)
  const stopLanSync = useAppStore((s) => s.stopLanSync)
  const loadLanSyncStatus = useAppStore((s) => s.loadLanSyncStatus)
  const clearLanDraftNotifications = useAppStore((s) => s.clearLanDraftNotifications)
  const pushToast = useAppStore((s) => s.pushToast)

  const [togglingProjection, setTogglingProjection] = useState(false)
  const [togglingAutoRepublish, setTogglingAutoRepublish] = useState(false)
  const [copiedPairingUri, setCopiedPairingUri] = useState(false)
  const [dismissingDraftId, setDismissingDraftId] = useState<string | null>(null)
  const [selectedDraftIds, setSelectedDraftIds] = useState<string[]>([])
  const [defaultAccountId, setDefaultAccountId] = useState('')
  const [lanTickNowMs, setLanTickNowMs] = useState(() => Date.now())

  const syncSettings = syncMirrorStatus?.settings ?? null
  const publishEnabled = Boolean(syncSettings?.publishMobileProjection)
  const autoPublishEnabled = Boolean(syncSettings?.autoPublishMobileProjection)
  const projectionSummary =
    syncMirrorStatus?.mobileProjection ?? syncSettings?.mobileProjection ?? null

  const effectiveRevision =
    lastMobileProjectionPublish?.manifest.revision ??
    projectionSummary?.lastPublishedRevision ??
    null
  const effectiveUpdatedAt =
    lastMobileProjectionPublish?.manifest.updatedAt ??
    projectionSummary?.lastPublishedAt ??
    null
  const effectiveSizeBytes =
    lastMobileProjectionPublish?.sizeBytes ??
    projectionSummary?.lastPublishedSizeBytes ??
    null
  const effectiveSha256 =
    lastMobileProjectionPublish?.sha256 ??
    projectionSummary?.lastPublishedSha256 ??
    null
  const effectiveAckCount =
    projectionSummary?.acknowledgedDraftIdsCount ??
    lastMobileProjectionPublish?.acknowledgedDraftCount ??
    0

  const syncTargetSignature = syncSettings
    ? `${syncSettings.enabled}|${syncSettings.mode}|${syncSettings.targetIdentity ?? ''}|${syncSettings.deviceName}`
    : ''

  useEffect(() => {
    if (!syncSettings) return
    void getMobilePairingPayload()
  }, [getMobilePairingPayload, syncSettings, syncTargetSignature])

  useEffect(() => {
    if (activeProfile !== 'real') return
    void loadLanSyncStatus()
  }, [activeProfile, loadLanSyncStatus])

  useEffect(() => {
    if (!lanSyncStatus?.running || typeof window === 'undefined') return
    setLanTickNowMs(Date.now())
    const onVisibility = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        setLanTickNowMs(Date.now())
      }
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return
      setLanTickNowMs(Date.now())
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
  }, [lanSyncStatus?.running])

  const lanQrSvgData = useMemo(() => {
    if (!lanSyncStatus?.running) return null
    let matrix = lanSyncStatus.qrMatrix
    if ((!matrix || matrix.size <= 0) && lanSyncStatus.pairingUri) {
      try {
        matrix = generateQrMatrix(lanSyncStatus.pairingUri, 'M')
      } catch {
        matrix = null
      }
    }
    if (!matrix || matrix.size <= 0 || matrix.modules.length === 0) return null
    const totalModules = matrix.size + QR_QUIET_ZONE_MODULES * 2
    return {
      totalModules,
      pathD: buildQrSvgPath(matrix, QR_QUIET_ZONE_MODULES)
    }
  }, [lanSyncStatus?.pairingUri, lanSyncStatus?.qrMatrix, lanSyncStatus?.running])

  const pendingDrafts = useMemo(
    () => (mobileDraftInbox?.items ?? []).filter((item) => item.status === 'pending'),
    [mobileDraftInbox]
  )

  useEffect(() => {
    const validIds = new Set(pendingDrafts.map((item) => item.draftId))
    setSelectedDraftIds((prev) => prev.filter((id) => validIds.has(id)))
  }, [pendingDrafts])

  const activeAccounts = useMemo(
    () => accounts.filter((account) => !account.archived),
    [accounts]
  )

  const qrSvgData = useMemo(() => {
    const matrix = mobilePairingPayload?.qrMatrix
    if (!matrix || matrix.size <= 0 || matrix.modules.length === 0) return null
    const totalModules = matrix.size + QR_QUIET_ZONE_MODULES * 2
    return {
      totalModules,
      pathD: buildQrSvgPath(matrix, QR_QUIET_ZONE_MODULES)
    }
  }, [mobilePairingPayload?.qrMatrix])

  const draftKindMeta: Record<MobileDraftKind, { label: string; tone: BadgeTone }> = {
    transaction_draft: {
      label: t('mobileSync.kindTrade', { defaultValue: 'Trade' }),
      tone: 'accent'
    },
    cash_flow_draft: {
      label: t('mobileSync.kindCash', { defaultValue: 'Cash' }),
      tone: 'ok'
    },
    journal_note_draft: {
      label: t('mobileSync.kindJournal', { defaultValue: 'Journal' }),
      tone: 'neutral'
    },
    reconciliation_flag: {
      label: t('mobileSync.kindFlag', { defaultValue: 'Flag' }),
      tone: 'warn'
    },
    edit_activity_draft: {
      label: t('mobileSync.kindEdit', { defaultValue: 'Edit' }),
      tone: 'warn'
    },
    reverse_activity_draft: {
      label: t('mobileSync.kindReverse', { defaultValue: 'Reverse' }),
      tone: 'danger'
    }
  }

  const trimmedPassphrase = manualPassphrase.trim() || undefined

  const handleTogglePublishProjection = async (next: boolean) => {
    if (togglingProjection) return
    setTogglingProjection(true)
    try {
      const res = await updateSyncMirrorSettings({ publishMobileProjection: next })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('mobileSync.toggleFailedToast', {
              defaultValue: 'Could not update mobile projection setting'
            }),
            description: res.message
          })
        }
        return
      }
      pushToast({
        tone: 'ok',
        title: next
          ? t('mobileSync.toggleEnabledToast', {
              defaultValue: 'Automatic mobile projection publishing enabled'
            })
          : t('mobileSync.toggleDisabledToast', {
              defaultValue: 'Automatic mobile projection publishing disabled'
            })
      })
    } finally {
      setTogglingProjection(false)
    }
  }

  const handleToggleAutoRepublish = async (next: boolean) => {
    if (togglingAutoRepublish) return
    setTogglingAutoRepublish(true)
    try {
      const res = await updateSyncMirrorSettings({ autoPublishMobileProjection: next })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('mobileSync.toggleFailedToast', {
              defaultValue: 'Could not update mobile projection setting'
            }),
            description: res.message
          })
        }
        return
      }
      pushToast({
        tone: 'ok',
        title: next
          ? t('mobileSync.autoRepublishEnabledToast', {
              defaultValue: 'Auto-republish updated .gsproj after ledger commits enabled'
            })
          : t('mobileSync.autoRepublishDisabledToast', {
              defaultValue: 'Auto-republish updated .gsproj disabled'
            })
      })
    } finally {
      setTogglingAutoRepublish(false)
    }
  }

  const handleToggleLanSync = async () => {
    if (loadingLanSync || activeProfile !== 'real') return
    if (lanSyncStatus?.running) {
      const res = await stopLanSync()
      if (res && res.ok) {
        pushToast({
          tone: 'info',
          title: t('mobileSync.lanStoppedToast', {
            defaultValue: 'LAN Wi-Fi sync server stopped'
          })
        })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('mobileSync.lanToggleFailedToast', {
            defaultValue: 'Could not toggle LAN Wi-Fi sync'
          }),
          description: res.message
        })
      }
      return
    }
    const res = await startLanSync()
    if (res && res.ok) {
      pushToast({
        tone: 'ok',
        title: t('mobileSync.lanStartedToast', {
          defaultValue: 'LAN Wi-Fi two-way sync started (auto-stops after 15m idle)'
        })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('mobileSync.lanToggleFailedToast', {
          defaultValue: 'Could not toggle LAN Wi-Fi sync'
        }),
        description: res.message
      })
    }
  }

  const formatDraftChangedFields = (item: MobileDraftInboxItem): string[] => {
    const p = item.payload
    const fields: string[] = []
    if (p.eventDate) fields.push(`${t('mobileSync.inboxColDate', { defaultValue: 'Date' })}: ${p.eventDate}`)
    if (p.quantityScaled != null && p.quantityScaled > 0) {
      fields.push(`${t('mobileSync.fieldQty', { defaultValue: 'Qty' })}: ${fromScaledQty(p.quantityScaled, true)}`)
    }
    const effectivePrice = p.priceScaled ?? p.unitPriceScaled
    if (effectivePrice != null && effectivePrice > 0) {
      fields.push(`${t('mobileSync.fieldPrice', { defaultValue: 'Price' })}: ${fromScaledPrice(effectivePrice, 2)}`)
    }
    if (p.amountMinor !== 0) {
      fields.push(
        `${t('mobileSync.inboxColAmount', { defaultValue: 'Amount' })}: ${formatMoney(p.amountMinor, p.currency)}`
      )
    }
    if (p.feeMinor != null && p.feeMinor > 0) {
      fields.push(`${t('mobileSync.fieldFee', { defaultValue: 'Fee' })}: ${formatMoney(p.feeMinor, p.currency)}`)
    }
    if (p.taxMinor != null && p.taxMinor > 0) {
      fields.push(`${t('mobileSync.fieldTax', { defaultValue: 'Tax' })}: ${formatMoney(p.taxMinor, p.currency)}`)
    }
    return fields
  }

  const handlePublishProjection = async () => {
    const res = await publishMobileProjectionNow(
      trimmedPassphrase ? { passphrase: trimmedPassphrase } : undefined
    )
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('mobileSync.projPublishFailedToast', {
            defaultValue: 'Could not publish mobile projection'
          }),
          description: res.message
        })
      }
      return
    }
    pushToast({
      tone: 'ok',
      title: t('mobileSync.projPublishedToast', {
        revision: res.data.manifest.revision,
        defaultValue: 'Mobile projection r{{revision}} published'
      }),
      description: res.data.message
    })
  }

  const handleRefreshPairingQr = async () => {
    const res = await getMobilePairingPayload()
    if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({
        tone: 'danger',
        title: t('mobileSync.pairingLoadFailedToast', {
          defaultValue: 'Could not generate pairing QR'
        }),
        description: res.message
      })
    }
  }

  const handleCopyPairingUri = async () => {
    const uri = mobilePairingPayload?.uri
    if (!uri) return
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(uri)
        setCopiedPairingUri(true)
        pushToast({ tone: 'ok', title: t('copied') })
        setTimeout(() => setCopiedPairingUri(false), 1800)
        return
      }
      pushToast({ tone: 'warn', title: t('copyFailed') })
    } catch {
      pushToast({ tone: 'warn', title: t('copyFailed') })
    }
  }

  const handleScanDraftInbox = async () => {
    clearLanDraftNotifications()
    const res = await scanMobileDraftInbox(
      trimmedPassphrase ? { passphrase: trimmedPassphrase } : undefined
    )
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('mobileSync.inboxScanFailedToast', {
            defaultValue: 'Could not scan mobile draft inbox'
          }),
          description: res.message
        })
      }
      return
    }
    const nextPendingIds = res.data.items
      .filter((item) => item.status === 'pending')
      .map((item) => item.draftId)
    setSelectedDraftIds(nextPendingIds)
    pushToast({
      tone: 'ok',
      title: t('mobileSync.inboxScanSuccessToast', {
        total: res.data.totalFilesScanned,
        pending: res.data.pendingCount,
        defaultValue: 'Scanned {{total}} draft file(s) · {{pending}} pending'
      })
    })
  }

  const handleToggleSelectAll = (checked: boolean) => {
    setSelectedDraftIds(checked ? pendingDrafts.map((item) => item.draftId) : [])
  }

  const handleToggleDraftRow = (draftId: string, checked: boolean) => {
    setSelectedDraftIds((prev) => {
      if (checked) {
        return prev.includes(draftId) ? prev : [...prev, draftId]
      }
      return prev.filter((id) => id !== draftId)
    })
  }

  const handleCommitSelectedDrafts = async () => {
    if (selectedDraftIds.length === 0) return
    const res = await commitMobileDraftInboxItems({
      draftIds: selectedDraftIds,
      ...(trimmedPassphrase ? { passphrase: trimmedPassphrase } : {}),
      ...(defaultAccountId ? { defaultAccountId } : {})
    })
    if (!res) return
    if (!res.ok) {
      if (res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('mobileSync.inboxCommitFailedToast', {
            defaultValue: 'Could not commit mobile drafts'
          }),
          description: res.message
        })
      }
      return
    }
    const ackSet = new Set(res.data.acknowledgedDraftIds)
    setSelectedDraftIds((prev) => prev.filter((id) => !ackSet.has(id)))
    clearLanDraftNotifications()
    const republishedRev = res.data.republishedProjection?.manifest.revision ?? null
    pushToast({
      tone: 'ok',
      durationMs: 5500,
      title: t('mobileSync.inboxCommitSuccessToast', {
        committed: res.data.committedCount,
        skipped: res.data.skippedDuplicateCount,
        defaultValue: 'Committed {{committed}} draft(s) to ledger ({{skipped}} duplicate skipped)'
      }),
      description:
        republishedRev !== null
          ? t('mobileSync.inboxRepublishedDesc', {
              revision: republishedRev,
              defaultValue:
                'Automatic backup saved and updated encrypted .gsproj r{{revision}} republished to phone.'
            })
          : res.data.message
    })
  }

  const handleDismissDraft = async (draftId: string, fileName: string) => {
    if (dismissingDraftId) return
    setDismissingDraftId(draftId)
    try {
      const res = await dismissMobileDraftInboxItem({ draftId, fileName })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          pushToast({
            tone: 'danger',
            title: t('mobileSync.inboxDismissFailedToast', {
              defaultValue: 'Could not dismiss mobile draft'
            }),
            description: res.message
          })
        }
        return
      }
      setSelectedDraftIds((prev) => prev.filter((id) => id !== draftId))
      pushToast({
        tone: 'ok',
        title: t('mobileSync.inboxDismissSuccessToast', {
          defaultValue: 'Draft dismissed and recorded in acknowledgement list'
        })
      })
    } finally {
      setDismissingDraftId(null)
    }
  }

  const sanitizedMeta = mobilePairingPayload?.sanitizedMeta ?? null
  const sanitizedTargetSummary = sanitizedMeta
    ? sanitizedMeta.channel === 'webdav'
      ? [sanitizedMeta.webdavOrigin, sanitizedMeta.webdavBasePath, sanitizedMeta.webdavRemoteDir]
          .filter(Boolean)
          .join('')
      : sanitizedMeta.folderHint ?? '—'
    : '—'

  const allPendingSelected =
    pendingDrafts.length > 0 && selectedDraftIds.length === pendingDrafts.length

  const projectionBadge: { label: string; tone: BadgeTone } =
    effectiveRevision != null
      ? {
          label: t('mobileSync.projStatusPublished', { defaultValue: 'Published' }),
          tone: 'ok'
        }
      : publishEnabled
        ? {
            label: t('mobileSync.projStatusEnabled', { defaultValue: 'Enabled · Pending Push' }),
            tone: 'accent'
          }
        : {
            label: t('mobileSync.projStatusDisabled', { defaultValue: 'Disabled' }),
            tone: 'neutral'
          }

  return (
    <section
      data-testid="mobile-sync-companion-section"
      className="fv-panel overflow-hidden"
    >
      {/* Header Bar */}
      <div
        className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-chrome)'
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Smartphone size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h2
              className="m-0 text-[13.5px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('mobileSync.title', {
                defaultValue: 'Mobile Companion Sync & Encrypted Draft Inbox'
              })}
            </h2>
            <Badge tone="accent">
              {t('mobileSync.protocolBadge', { defaultValue: 'GSPROJ v1 · GSDRAFT v1' })}
            </Badge>
          </div>
          <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('mobileSync.subtitle', {
              defaultValue:
                'Publish encrypted read-only projections for Android 2.0 / iOS, pair via zero-secret QR code, and review encrypted mobile drafts before committing to the personal ledger.'
            })}
          </p>
        </div>
      </div>

      {/* Top Row: Card 1 (Projection) + Card 2 (Zero-Secret Pairing QR) */}
      <div
        className="grid grid-cols-1 divide-y border-b lg:grid-cols-12 lg:divide-x lg:divide-y-0"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        {/* Card 1: Mobile Readonly Projection (.gsproj v1) */}
        <div className="flex flex-col justify-between gap-4 p-4 lg:col-span-7">
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3
                  className="m-0 text-[13px] font-semibold"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('mobileSync.projTitle', {
                    defaultValue: 'Mobile Read-Only Projection (.gsproj v1)'
                  })}
                </h3>
                <Badge tone="neutral">
                  {t('mobileSync.projReadyBadge', { defaultValue: 'Android 2.0 / iOS Ready' })}
                </Badge>
              </div>
              <Badge tone={projectionBadge.tone}>{projectionBadge.label}</Badge>
            </div>

            {activeProfile === 'demo' ? (
              <div
                data-testid="mobile-proj-demo-notice"
                className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <AlertTriangle
                  size={14}
                  strokeWidth={1.85}
                  className="mt-0.5 shrink-0"
                  style={{ color: 'var(--status-warn)' }}
                />
                <span>
                  {t('mobileSync.demoReadOnlyNotice', {
                    defaultValue:
                      'Demo ledger is read-only for mobile sync. Switch to your personal ledger (gildstep.db) to publish .gsproj packages or commit mobile drafts.'
                  })}
                </span>
              </div>
            ) : null}

            {/* Toggle publishMobileProjection */}
            <label
              className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <input
                type="checkbox"
                data-testid="mobile-proj-toggle"
                checked={publishEnabled}
                disabled={togglingProjection}
                onChange={(e) => void handleTogglePublishProjection(e.target.checked)}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span
                  className="block text-[12.5px] font-medium"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('mobileSync.projToggleLabel', {
                    defaultValue: 'Auto-publish encrypted .gsproj projection on sync push'
                  })}
                </span>
                <span className="block text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('mobileSync.projToggleHint', {
                    defaultValue:
                      'Writes mobile/projection-manifest.json (zero amounts) and encrypted .gsproj snapshots using your sync passphrase.'
                  })}
                </span>
              </span>
            </label>

            {/* Toggle autoPublishMobileProjection */}
            <label
              className="flex cursor-pointer items-start gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <input
                type="checkbox"
                data-testid="mobile-proj-auto-republish-toggle"
                checked={autoPublishEnabled}
                disabled={togglingAutoRepublish}
                onChange={(e) => void handleToggleAutoRepublish(e.target.checked)}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="min-w-0 flex-1 space-y-0.5">
                <span
                  className="block text-[12.5px] font-medium"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  {t('mobileSync.autoRepublishLabel', {
                    defaultValue: 'Auto-republish encrypted .gsproj after reviewed commits'
                  })}
                </span>
                <span className="block text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('mobileSync.autoRepublishHint', {
                    defaultValue:
                      'Immediately pushes a fresh encrypted projection back to your phone after you review and confirm mobile drafts (mobile drafts still strictly require manual review).'
                  })}
                </span>
              </span>
            </label>

            {/* Projection Status Readout */}
            {effectiveRevision != null ? (
              <div
                className="space-y-2 rounded-[var(--radius-sm)] border p-3"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)'
                }}
              >
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="space-y-0.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.projRevisionLabel', { defaultValue: 'Revision' })}
                    </div>
                    <div
                      className="font-mono-num text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      r{effectiveRevision}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.projSizeLabel', { defaultValue: 'Package Size' })}
                    </div>
                    <div
                      className="font-mono-num text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {formatPackageBytes(effectiveSizeBytes)}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.projHashLabel', { defaultValue: 'SHA-256' })}
                    </div>
                    <div
                      className="font-mono-num text-[12px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {effectiveSha256 ? `${effectiveSha256.slice(0, 12)}…` : '—'}
                    </div>
                  </div>
                  <div className="space-y-0.5">
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.projAckLabel', { defaultValue: 'Acked Drafts' })}
                    </div>
                    <div
                      className="font-mono-num text-[12.5px] font-semibold"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {effectiveAckCount}
                    </div>
                  </div>
                </div>
                {effectiveUpdatedAt ? (
                  <div
                    className="border-t pt-2 text-[11px] tabular-nums"
                    style={{
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-muted)'
                    }}
                  >
                    {t('mobileSync.projUpdatedAt', {
                      date: formatUtcTimestamp(effectiveUpdatedAt),
                      defaultValue: 'Published {{date}} UTC'
                    })}
                  </div>
                ) : null}
              </div>
            ) : (
              <div
                className="rounded-[var(--radius-sm)] border border-dashed px-3 py-3 text-[12px]"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-muted)'
                }}
              >
                {t('mobileSync.projNeverPublished', {
                  defaultValue:
                    'No mobile projection published yet. Enable auto-publish or publish once from your personal ledger.'
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid="mobile-proj-publish-btn"
              disabled={publishingMobileProjection || activeProfile !== 'real'}
              onClick={() => void handlePublishProjection()}
              className="fv-btn fv-btn-primary"
            >
              {publishingMobileProjection ? (
                <RefreshCw size={13} strokeWidth={1.85} className="fv-spin" />
              ) : (
                <Send size={13} strokeWidth={1.85} />
              )}
              <span>
                {publishingMobileProjection
                  ? t('mobileSync.projPublishingBtn', { defaultValue: 'Publishing…' })
                  : t('mobileSync.projPublishBtn', {
                      defaultValue: 'Publish Mobile Projection Now'
                    })}
              </span>
            </button>
          </div>
        </div>

        {/* Card 2: Zero-Secret Pairing QR */}
        <div
          data-testid="mobile-pairing-qr-card"
          className="flex flex-col gap-3 p-4 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <QrCode size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h3
                className="m-0 text-[13px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('mobileSync.pairingTitle', { defaultValue: 'Zero-Secret Pairing QR' })}
              </h3>
            </div>
            <button
              type="button"
              disabled={loadingMobilePairing}
              onClick={() => void handleRefreshPairingQr()}
              className="fv-btn !h-7 !px-2 !text-[11px]"
            >
              <RefreshCw
                size={11.5}
                strokeWidth={1.8}
                className={loadingMobilePairing ? 'fv-spin' : ''}
              />
              <span>
                {t('mobileSync.pairingRefreshBtn', { defaultValue: 'Refresh QR' })}
              </span>
            </button>
          </div>

          {/* Explicit Matte Zero-Secret Security Badge */}
          <div
            className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-2.5 py-2 text-[11.5px] leading-[1.4]"
            style={{
              backgroundColor: 'var(--status-ok-soft)',
              borderColor: 'var(--status-ok-border)',
              color: 'var(--status-ok)'
            }}
          >
            <ShieldCheck size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
            <span className="font-medium">
              {t('mobileSync.pairingZeroSecretBadge', {
                defaultValue:
                  'Strictly Zero Passphrase / Zero Password / Zero Amounts — Enter Sync Passphrase Separately on Phone'
              })}
            </span>
          </div>

          {qrSvgData && sanitizedMeta ? (
            <div className="flex flex-col items-start gap-3 sm:flex-row">
              {/* Crisp High-Contrast Light Quiet-Zone Frame for Smartphone Camera Scanning */}
              <div
                className="shrink-0 rounded-[var(--radius-sm)] border p-2"
                style={{
                  backgroundColor: QR_LIGHT_BG,
                  borderColor: 'var(--border-strong)'
                }}
              >
                <svg
                  data-testid="mobile-pairing-qr-svg"
                  role="img"
                  aria-label={t('mobileSync.pairingQrAriaLabel', {
                    defaultValue: 'Zero-secret mobile pairing QR code'
                  })}
                  width={136}
                  height={136}
                  viewBox={`0 0 ${qrSvgData.totalModules} ${qrSvgData.totalModules}`}
                  shapeRendering="crispEdges"
                  className="block h-[136px] w-[136px]"
                >
                  <rect
                    width={qrSvgData.totalModules}
                    height={qrSvgData.totalModules}
                    fill={QR_LIGHT_BG}
                  />
                  <path d={qrSvgData.pathD} fill={QR_DARK_MODULE} />
                </svg>
              </div>

              {/* Sanitized Non-Secret Target Summary */}
              <div className="flex min-w-0 flex-1 flex-col justify-between gap-2.5 text-[11.5px]">
                <dl className="m-0 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <dt style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.pairingChannelLabel', { defaultValue: 'Channel' })}
                    </dt>
                    <dd className="m-0">
                      <Badge tone="neutral">
                        {sanitizedMeta.channel === 'webdav'
                          ? t('mobileSync.pairingChannelWebdav', { defaultValue: 'WebDAV' })
                          : t('mobileSync.pairingChannelFolder', {
                              defaultValue: 'Sync Folder'
                            })}
                      </Badge>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.pairingDeviceLabel', { defaultValue: 'Device' })}
                    </dt>
                    <dd
                      className="m-0 truncate font-mono text-[11.5px]"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {sanitizedMeta.deviceName}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.pairingAppIdLabel', { defaultValue: 'App ID' })}
                    </dt>
                    <dd
                      className="m-0 truncate font-mono text-[11px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {sanitizedMeta.appId}
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt style={{ color: 'var(--ink-muted)' }}>
                      {t('mobileSync.pairingTargetLabel', { defaultValue: 'Target' })}
                    </dt>
                    <dd
                      className="m-0 truncate font-mono text-[11px]"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {sanitizedTargetSummary}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  data-testid="mobile-pairing-copy-btn"
                  onClick={() => void handleCopyPairingUri()}
                  className="fv-btn !h-7 w-full !text-[11.5px]"
                >
                  {copiedPairingUri ? (
                    <Check size={12} strokeWidth={2} style={{ color: 'var(--status-ok)' }} />
                  ) : (
                    <Copy size={12} strokeWidth={1.8} />
                  )}
                  <span>
                    {copiedPairingUri
                      ? t('mobileSync.pairingCopiedBtn', { defaultValue: 'URI Copied' })
                      : t('mobileSync.pairingCopyBtn', { defaultValue: 'Copy Pairing URI' })}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div
              className="flex flex-col items-center justify-center gap-2 rounded-[var(--radius-sm)] border border-dashed px-4 py-6 text-center text-[12px]"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-muted)'
              }}
            >
              <QrCode size={20} strokeWidth={1.6} />
              <span>
                {t('mobileSync.pairingUnavailable', {
                  defaultValue:
                    'Save a sync folder or WebDAV destination above to generate a zero-secret pairing QR code.'
                })}
              </span>
              <button
                type="button"
                disabled={loadingMobilePairing}
                onClick={() => void handleRefreshPairingQr()}
                className="fv-btn !h-7 !text-[11.5px]"
              >
                {t('mobileSync.pairingGenerateBtn', { defaultValue: 'Generate Pairing QR' })}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Card 2.5: Opt-In LAN Wi-Fi 1-Tap Two-Way Sync (Strictly Off-by-Default) */}
      <div
        data-testid="mobile-lan-sync-card"
        className="space-y-3 border-b p-4"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {lanSyncStatus?.running ? (
                <Wifi size={15} strokeWidth={1.85} style={{ color: 'var(--status-ok)' }} />
              ) : (
                <WifiOff size={15} strokeWidth={1.85} style={{ color: 'var(--ink-muted)' }} />
              )}
              <h3
                className="m-0 text-[13px] font-semibold"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('mobileSync.lanTitle', {
                  defaultValue: 'Opt-In LAN Wi-Fi 1-Tap Two-Way Sync'
                })}
              </h3>
              <Badge tone={lanSyncStatus?.running ? 'ok' : 'neutral'}>
                {lanSyncStatus?.running
                  ? t('mobileSync.lanStatusRunning', { defaultValue: 'LAN Active' })
                  : t('mobileSync.lanStatusOff', { defaultValue: 'Off by Default' })}
              </Badge>
            </div>
            <p className="mt-1 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('mobileSync.lanSubtitle', {
                defaultValue:
                  'Same-Wi-Fi direct encrypted projection & draft transfer with 15-minute idle auto-stop and strict human review on all mobile drafts.'
              })}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              data-testid="mobile-lan-sync-toggle-btn"
              disabled={loadingLanSync || activeProfile !== 'real'}
              onClick={() => void handleToggleLanSync()}
              className={lanSyncStatus?.running ? 'fv-btn fv-btn-danger' : 'fv-btn fv-btn-primary'}
            >
              {loadingLanSync ? (
                <RefreshCw size={13} strokeWidth={1.85} className="fv-spin" />
              ) : lanSyncStatus?.running ? (
                <Square size={12} strokeWidth={2} />
              ) : (
                <Wifi size={13} strokeWidth={1.85} />
              )}
              <span>
                {lanSyncStatus?.running
                  ? t('mobileSync.lanStopBtn', { defaultValue: 'Stop LAN Sync' })
                  : t('mobileSync.lanStartBtn', { defaultValue: 'Start LAN Wi-Fi Sync' })}
              </span>
            </button>
          </div>
        </div>

        {lanSyncStatus?.running ? (
          <div
            data-testid="mobile-lan-sync-active-panel"
            className="flex flex-col gap-3 rounded-[var(--radius-sm)] border p-3 sm:flex-row sm:items-center"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            {lanQrSvgData ? (
              <div
                className="shrink-0 self-start rounded-[var(--radius-sm)] border p-2"
                style={{
                  backgroundColor: QR_LIGHT_BG,
                  borderColor: 'var(--border-strong)'
                }}
              >
                <svg
                  data-testid="mobile-lan-qr-svg"
                  role="img"
                  aria-label={t('mobileSync.lanQrAria', {
                    defaultValue: 'Zero-passphrase LAN Wi-Fi pairing QR code'
                  })}
                  width={120}
                  height={120}
                  viewBox={`0 0 ${lanQrSvgData.totalModules} ${lanQrSvgData.totalModules}`}
                  shapeRendering="crispEdges"
                  className="block h-[120px] w-[120px]"
                >
                  <rect
                    width={lanQrSvgData.totalModules}
                    height={lanQrSvgData.totalModules}
                    fill={QR_LIGHT_BG}
                  />
                  <path d={lanQrSvgData.pathD} fill={QR_DARK_MODULE} />
                </svg>
              </div>
            ) : null}

            <div className="min-w-0 flex-1 space-y-2 text-[12px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('mobileSync.lanUrlLabel', { defaultValue: 'Live LAN Endpoint' })}
                  </div>
                  <code
                    data-testid="mobile-lan-url"
                    className="font-mono text-[12px] font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <MaskedValue value={lanSyncStatus.lanUrl ?? '—'} />
                  </code>
                </div>

                <div className="flex items-center gap-2">
                  <Badge tone="accent">
                    <Clock size={11} strokeWidth={1.9} className="mr-1 inline" />
                    <span data-testid="mobile-lan-countdown" className="font-mono-num">
                      {t('mobileSync.lanIdleCountdown', {
                        time: formatCountdownMmSs(lanSyncStatus.expiresAt, lanTickNowMs),
                        defaultValue: 'Idle auto-stop {{time}}'
                      })}
                    </span>
                  </Badge>
                  <button
                    type="button"
                    data-testid="mobile-lan-sync-stop-btn"
                    disabled={loadingLanSync}
                    onClick={() => void handleToggleLanSync()}
                    className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                  >
                    <Square size={11} strokeWidth={2} />
                    <span>{t('mobileSync.lanStopShort', { defaultValue: 'Stop' })}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <span className="font-mono-num">
                  {t('mobileSync.lanRequestsServed', {
                    count: lanSyncStatus.requestsServed,
                    defaultValue: 'Requests served: {{count}}'
                  })}
                </span>
                <span className="font-mono-num">
                  {t('mobileSync.lanDraftsReceived', {
                    count: lanSyncStatus.draftsReceivedCount,
                    defaultValue: 'Drafts staged for review: {{count}}'
                  })}
                </span>
              </div>

              <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--status-ok)' }}>
                <ShieldCheck size={12.5} strokeWidth={1.9} className="shrink-0" />
                <span>
                  {t('mobileSync.lanZeroPassphraseNote', {
                    defaultValue:
                      'LAN QR carries only the temporary session token (zero passphrase, zero amounts); stops automatically on lock or sleep.'
                  })}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {lanPendingDraftNotifications.length > 0 ? (
          <div
            data-testid="mobile-lan-pending-notice"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <span className="font-medium">
              {t('mobileSync.lanPendingReviewNotice', {
                count: lanPendingDraftNotifications.length,
                defaultValue:
                  'Received {{count}} new mobile draft(s) over LAN Wi-Fi awaiting your explicit review.'
              })}
            </span>
            <button
              type="button"
              onClick={() => void handleScanDraftInbox()}
              className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
            >
              <RefreshCw size={12} strokeWidth={1.85} />
              <span>{t('mobileSync.lanScanNowBtn', { defaultValue: 'Load & Review Now' })}</span>
            </button>
          </div>
        ) : null}
      </div>

      {/* Card 3: Encrypted Mobile Draft Inbox */}
      <div data-testid="mobile-draft-inbox-panel" className="space-y-3.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Inbox size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <h3
              className="m-0 text-[13px] font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              {t('mobileSync.inboxTitle', { defaultValue: 'Encrypted Mobile Draft Inbox' })}
            </h3>
            <Badge tone={pendingDrafts.length > 0 ? 'accent' : 'neutral'}>
              {t('mobileSync.inboxPendingBadge', {
                count: pendingDrafts.length,
                defaultValue: '{{count}} pending'
              })}
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeAccounts.length > 0 ? (
              <label className="flex items-center gap-1.5 text-[11.5px]">
                <span style={{ color: 'var(--ink-muted)' }}>
                  {t('mobileSync.inboxDefaultAccountLabel', {
                    defaultValue: 'Fallback Ledger Account'
                  })}
                </span>
                <select
                  aria-label={t('mobileSync.inboxDefaultAccountLabel', {
                    defaultValue: 'Fallback Ledger Account'
                  })}
                  value={defaultAccountId}
                  onChange={(e) => setDefaultAccountId(e.target.value)}
                  className="fv-select !h-7 !text-[11.5px]"
                >
                  <option value="">
                    {t('mobileSync.inboxAutoAccountOption', {
                      defaultValue: 'Auto-resolve account'
                    })}
                  </option>
                  {activeAccounts.map((acct, idx) => (
                    <option key={acct.id} value={acct.id}>
                      {privacyBlur
                        ? t('mobileSync.maskedAccountOption', {
                            index: idx + 1,
                            defaultValue: 'Protected Account #{{index}}'
                          })
                        : ledgerText(acct.name)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <button
              type="button"
              data-testid="mobile-draft-scan-btn"
              disabled={scanningMobileDrafts}
              onClick={() => void handleScanDraftInbox()}
              className="fv-btn !h-7 !text-[11.5px]"
            >
              <RefreshCw
                size={12}
                strokeWidth={1.85}
                className={scanningMobileDrafts ? 'fv-spin' : ''}
              />
              <span>
                {scanningMobileDrafts
                  ? t('mobileSync.inboxScanningBtn', { defaultValue: 'Scanning…' })
                  : t('mobileSync.inboxScanBtn', {
                      defaultValue: 'Scan Mobile Drafts (inbox/*.gsdraft)'
                    })}
              </span>
            </button>
          </div>
        </div>

        {/* Explicit Strict Human Review & Automatic Backup + Republish Explanation */}
        <div
          data-testid="mobile-draft-human-review-notice"
          className="flex items-start gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px] leading-relaxed"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--ink-secondary)'
          }}
        >
          <ShieldCheck
            size={14}
            strokeWidth={1.85}
            className="mt-0.5 shrink-0"
            style={{ color: 'var(--accent)' }}
          />
          <span>
            {t('mobileSync.humanReviewPolicyNote', {
              defaultValue:
                'Strict Human Review: Every mobile Create, Edit, or Reverse draft requires your explicit review and click to commit (never committed automatically). Committing creates an automatic SQLite safety backup and immediately republishes the updated encrypted .gsproj back to your phone.'
            })}
          </span>
        </div>

        {mobileDraftInbox &&
        (mobileDraftInbox.rejectedFiles.length > 0 ||
          mobileDraftInbox.duplicateSkippedCount > 0) ? (
          <div
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <AlertTriangle
              size={13.5}
              strokeWidth={1.85}
              className="shrink-0"
              style={{ color: 'var(--status-warn)' }}
            />
            <span>
              {t('mobileSync.inboxRejectedNotice', {
                rejected: mobileDraftInbox.rejectedFiles.length,
                duplicates: mobileDraftInbox.duplicateSkippedCount,
                defaultValue:
                  'Skipped {{rejected}} invalid file(s) and {{duplicates}} duplicate(s) during verification.'
              })}
            </span>
          </div>
        ) : null}

        {pendingDrafts.length > 0 ? (
          <div className="space-y-3">
            <div
              className="overflow-x-auto rounded-[var(--radius-sm)] border"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr
                    className="border-b text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <th className="w-8 px-2.5 py-2 text-center">
                      <input
                        type="checkbox"
                        aria-label={t('mobileSync.inboxSelectAllAria', {
                          defaultValue: 'Select all pending drafts'
                        })}
                        checked={allPendingSelected}
                        onChange={(e) => handleToggleSelectAll(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                    </th>
                    <th className="px-2.5 py-2 text-left font-medium">
                      {t('mobileSync.inboxColKind', { defaultValue: 'Kind' })}
                    </th>
                    <th className="px-2.5 py-2 text-left font-medium">
                      {t('mobileSync.inboxColDate', { defaultValue: 'Date' })}
                    </th>
                    <th className="px-2.5 py-2 text-left font-medium">
                      {t('mobileSync.inboxColSymbol', { defaultValue: 'Symbol' })}
                    </th>
                    <th className="px-2.5 py-2 text-right font-medium">
                      {t('mobileSync.inboxColAmount', { defaultValue: 'Amount' })}
                    </th>
                    <th className="px-2.5 py-2 text-left font-medium">
                      {t('mobileSync.inboxColNote', { defaultValue: 'Note' })}
                    </th>
                    <th className="px-2.5 py-2 text-right font-medium">
                      {t('mobileSync.inboxColAction', { defaultValue: 'Action' })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pendingDrafts.map((item, idx) => {
                    const kindInfo = draftKindMeta[item.draftKind]
                    const opCategory = draftOperationCategory(item.draftKind)
                    const opBadgeTone: BadgeTone =
                      opCategory === 'reverse'
                        ? 'danger'
                        : opCategory === 'edit'
                          ? 'warn'
                          : 'accent'
                    const opBadgeLabel =
                      opCategory === 'reverse'
                        ? t('mobileSync.opReverse', { defaultValue: 'Reverse' })
                        : opCategory === 'edit'
                          ? t('mobileSync.opEdit', { defaultValue: 'Edit' })
                          : t('mobileSync.opCreate', { defaultValue: 'Create' })
                    const changedFields =
                      opCategory === 'edit' ? formatDraftChangedFields(item) : []
                    const checked = selectedDraftIds.includes(item.draftId)
                    const formattedAmount = formatMoney(
                      item.payload.amountMinor,
                      item.payload.currency
                    )
                    return (
                      <tr key={item.draftId} className="fv-table-row">
                        <td className="px-2.5 py-2 text-center">
                          <input
                            type="checkbox"
                            aria-label={t('mobileSync.inboxSelectRowAria', {
                              index: idx + 1,
                              defaultValue: 'Select draft row {{index}}'
                            })}
                            checked={checked}
                            onChange={(e) =>
                              handleToggleDraftRow(item.draftId, e.target.checked)
                            }
                            className="accent-[var(--accent)]"
                          />
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              data-testid={
                                privacyBlur
                                  ? `mobile-draft-op-badge-masked-${idx}`
                                  : `mobile-draft-op-badge-${item.draftId}`
                              }
                            >
                              <Badge tone={opBadgeTone}>{opBadgeLabel}</Badge>
                            </span>
                            {opCategory === 'create' ? (
                              <Badge tone={kindInfo.tone}>{kindInfo.label}</Badge>
                            ) : null}
                          </div>
                        </td>
                        <td
                          className="px-2.5 py-2 font-mono-num whitespace-nowrap"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {item.payload.eventDate}
                        </td>
                        <td
                          className="px-2.5 py-2 font-mono font-medium whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          {item.payload.symbol ? item.payload.symbol : '—'}
                        </td>
                        <td
                          className="px-2.5 py-2 text-right font-mono-num whitespace-nowrap"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <MaskedValue value={formattedAmount} />
                        </td>
                        <td
                          className="px-2.5 py-2 max-w-[280px]"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <div className="space-y-0.5">
                            {opCategory !== 'create' && item.payload.targetEventId ? (
                              <div className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {t('mobileSync.targetEventLabel', { defaultValue: 'Target:' })}{' '}
                                <MaskedValue value={item.payload.targetEventId} />
                              </div>
                            ) : null}
                            {changedFields.length > 0 ? (
                              <div className="text-[11px]" style={{ color: 'var(--ink-primary)' }}>
                                <MaskedValue value={changedFields.join(' · ')} />
                              </div>
                            ) : null}
                            {item.payload.reason || item.payload.note ? (
                              <MaskedValue
                                value={item.payload.reason ?? item.payload.note ?? ''}
                                className="block truncate"
                                unmaskedTitle={item.payload.reason ?? item.payload.note ?? ''}
                              />
                            ) : opCategory === 'create' ? (
                              <span style={{ color: 'var(--ink-muted)' }}>—</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            data-testid={
                              privacyBlur
                                ? `mobile-draft-dismiss-btn-masked-${idx}`
                                : `mobile-draft-dismiss-btn-${item.draftId}`
                            }
                            disabled={
                              dismissingDraftId === item.draftId || committingMobileDrafts
                            }
                            onClick={() =>
                              void handleDismissDraft(item.draftId, item.fileName)
                            }
                            className="fv-btn !h-6 !px-2 !text-[11px]"
                          >
                            <X size={11.5} strokeWidth={1.8} />
                            <span>
                              {t('mobileSync.inboxDismissBtn', { defaultValue: 'Dismiss' })}
                            </span>
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div
            className="rounded-[var(--radius-sm)] border border-dashed px-4 py-5 text-center text-[12px]"
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-muted)'
            }}
          >
            {mobileDraftInbox === null
              ? t('mobileSync.inboxNotScannedYet', {
                  defaultValue:
                    'Click Scan Mobile Drafts to decrypt and review pending inbox/*.gsdraft envelopes before ledger entry.'
                })
              : t('mobileSync.inboxEmptyAfterScan', {
                  defaultValue:
                    'No pending encrypted mobile drafts found in inbox/*.gsdraft.'
                })}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('mobileSync.inboxSelectedSummary', {
              selected: selectedDraftIds.length,
              total: pendingDrafts.length,
              defaultValue:
                'Selected {{selected}} of {{total}} pending draft(s) — reviewed entries commit atomically with a pre-write backup.'
            })}
          </span>
          <button
            type="button"
            data-testid="mobile-draft-commit-btn"
            disabled={
              committingMobileDrafts ||
              activeProfile !== 'real' ||
              selectedDraftIds.length === 0
            }
            onClick={() => void handleCommitSelectedDrafts()}
            className="fv-btn fv-btn-primary"
          >
            {committingMobileDrafts ? (
              <RefreshCw size={13} strokeWidth={1.85} className="fv-spin" />
            ) : (
              <CheckCircle2 size={13} strokeWidth={1.85} />
            )}
            <span>
              {committingMobileDrafts
                ? t('mobileSync.inboxCommittingBtn', { defaultValue: 'Committing…' })
                : t('mobileSync.inboxCommitBtn', {
                    defaultValue: 'Confirm & Republish to Phone'
                  })}
            </span>
          </button>
        </div>
      </div>
    </section>
  )
}
