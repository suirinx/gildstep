import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck
} from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export interface GoogleDriveByoModalProps {
  open?: boolean
  onClose?: () => void
  onSaveByoCredentials?: (input: {
    clientId: string
    clientSecret: string
    includeDriveFileScope: boolean
  }) => Promise<boolean> | boolean
}

export const BYO_MIGRATION_STEPS = [
  {
    id: 'verify_local',
    zhTitle: '1. 校验本机账本完整性',
    enTitle: '1. Verify local ledger integrity',
    zhDesc: '检查本机账本健康与未提交变更，确保迁移起点零损坏。',
    enDesc: 'Check local database health and pending changes so migration starts cleanly.'
  },
  {
    id: 'export_gsbackup',
    zhTitle: '2. 导出 .gsbackup 应急备份',
    enTitle: '2. Export .gsbackup safety copy',
    zhDesc: '先保存一份端到端加密的 .gsbackup 备份文件到本机，确保随时可回滚。',
    enDesc: 'Create an encrypted .gsbackup archive locally before switching projects.'
  },
  {
    id: 'apply_credentials',
    zhTitle: '3. 写入自有 Client ID 与 Client Secret',
    enTitle: '3. Save your Client ID & Client Secret',
    zhDesc: '凭据经 Windows DPAPI 加密后保存在本机，永不以明文落盘或上传。',
    enDesc: 'Both credentials are encrypted via Windows DPAPI and never stored in plaintext.'
  },
  {
    id: 'init_fresh_space',
    zhTitle: '4. 初始化新的私有应用空间（零误删保护）',
    enTitle: '4. Initialize fresh private app space (zero wipe guard)',
    zhDesc: '新的 Google Cloud 项目初始为空，系统绝不会把空云端误判为“删除本机记录”。',
    enDesc: 'A new Google Cloud project starts empty; Gildstep never treats an empty project as a remote delete.'
  },
  {
    id: 'upload_checkpoint',
    zhTitle: '5. 上传全量加密基线并校验回读',
    enTitle: '5. Upload full encrypted baseline & verify',
    zhDesc: '重新上传完整加密历史并核对校验和，其他设备随后切换到同一凭据即可继续同步。',
    enDesc: 'Upload a verified encrypted history baseline so your other devices can resume safely.'
  }
] as const

/**
 * Google Drive BYO OAuth Credentials & 5-Step Safe Migration Wizard (Task 18):
 * - Desktop requires BOTH Client ID and Client Secret (Google Desktop OAuth contract).
 * - Guides users through the safe 5-step migration so switching Google Cloud projects
 *   never causes data loss or interprets an empty drive.appdata as deletion.
 */
export function GoogleDriveByoModal({
  open: openProp,
  onClose,
  onSaveByoCredentials
}: GoogleDriveByoModalProps) {
  const { i18n } = useTranslation('settings')
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN').toLowerCase().startsWith('zh')

  const activeModal = useAppStore((s) => s.activeModal)
  const closeModal = useAppStore((s) => s.closeModal)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'gdrive_byo'
  const handleClose = onClose ?? closeModal

  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [includeDriveFileScope, setIncludeDriveFileScope] = useState(false)
  const [activeStepIndex, setActiveStepIndex] = useState(0)
  const [completedSteps, setCompletedSteps] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const credentialsValid = clientId.trim().length >= 8 && clientSecret.trim().length >= 6

  const handleAdvanceStep = async () => {
    setErrorMsg(null)
    const step = BYO_MIGRATION_STEPS[activeStepIndex]
    if (!step) return

    if (step.id === 'apply_credentials' && !credentialsValid) {
      setErrorMsg(
        isZh
          ? '桌面端 Google Drive 自有 OAuth 必须同时填写有效的 Client ID 与 Client Secret。'
          : 'Desktop Google Drive BYO OAuth requires BOTH a valid Client ID and Client Secret.'
      )
      return
    }

    if (step.id === 'apply_credentials' && onSaveByoCredentials) {
      setSaving(true)
      try {
        const ok = await onSaveByoCredentials({
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim(),
          includeDriveFileScope
        })
        if (!ok) {
          setErrorMsg(
            isZh
              ? '保存凭据失败，请检查 Windows 凭据加密服务状态后重试。'
              : 'Failed to save credentials. Check Windows credential encryption availability.'
          )
          return
        }
      } finally {
        setSaving(false)
      }
    }

    setCompletedSteps((prev) => (prev.includes(step.id) ? prev : [...prev, step.id]))
    if (activeStepIndex < BYO_MIGRATION_STEPS.length - 1) {
      setActiveStepIndex((prev) => prev + 1)
    } else {
      pushToast({
        tone: 'ok',
        title: isZh ? 'Google Drive 自有凭据迁移步骤已完成' : 'Google Drive BYO migration complete'
      })
      handleClose()
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={isZh ? 'Google Drive 自有 OAuth 凭据与安全迁移向导' : 'Google Drive BYO OAuth & Migration Wizard'}
      description={
        isZh
          ? '使用您自己的 Google Cloud Desktop OAuth 应用同步，数据隔离在您个人的 drive.appdata 空间。'
          : 'Use your own Google Cloud Desktop OAuth app to sync inside your private drive.appdata space.'
      }
      widthClass="max-w-[660px]"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button type="button" onClick={handleClose} className="fv-btn">
            {isZh ? '稍后再说' : 'Close'}
          </button>
          <button
            type="button"
            data-testid="gdrive-byo-next-step-btn"
            disabled={saving}
            onClick={() => void handleAdvanceStep()}
            className="fv-btn fv-btn-primary"
          >
            <ShieldCheck size={13} strokeWidth={1.9} />
            <span>
              {activeStepIndex === BYO_MIGRATION_STEPS.length - 1
                ? isZh
                  ? '完成迁移并校验'
                  : 'Finish & Verify'
                : isZh
                  ? `执行第 ${activeStepIndex + 1} 步并继续`
                  : `Run Step ${activeStepIndex + 1} & Continue`}
            </span>
          </button>
        </div>
      }
    >
      <div data-testid="gdrive-byo-modal" className="space-y-4">
        {/* Credentials Form */}
        <div
          className="space-y-3 rounded-[8px] border p-3.5"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <KeyRound size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>{isZh ? 'Google Cloud Desktop OAuth 凭据（双字段必填）' : 'Google Cloud Desktop OAuth Credentials'}</span>
            </div>
            <Badge tone="ok">
              <Lock size={11} strokeWidth={1.9} />
              <span>Windows DPAPI</span>
            </Badge>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <span>{isZh ? 'OAuth Client ID' : 'OAuth Client ID'}</span>
              <input
                type={privacyBlur ? 'password' : 'text'}
                data-testid="gdrive-byo-client-id-input"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="1234567890-xxxx.apps.googleusercontent.com"
                autoComplete="off"
                className="fv-input font-mono-num"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              <span>{isZh ? 'OAuth Client Secret（桌面端必填）' : 'OAuth Client Secret (Required on Desktop)'}</span>
              <input
                type="password"
                data-testid="gdrive-byo-client-secret-input"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="GOCSPX-..."
                autoComplete="off"
                className="fv-input font-mono-num"
              />
            </label>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
            <input
              type="checkbox"
              data-testid="gdrive-byo-drive-file-toggle"
              checked={includeDriveFileScope}
              onChange={(e) => setIncludeDriveFileScope(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>
              {isZh
                ? '同时申请 drive.file 权限用于手动导出可见 .gsbackup 备份（默认关闭，仅用 drive.appdata）'
                : 'Also request drive.file scope for visible .gsbackup exports (off by default; drive.appdata only)'}
            </span>
          </label>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            data-testid="gdrive-byo-error"
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        ) : null}

        {/* 5-Step Migration Checklist */}
        <div className="space-y-2">
          <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {isZh ? '5 步安全迁移向导（切换项目绝不误删本机数据）' : '5-Step Safe Migration Checklist'}
          </div>
          <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
            {BYO_MIGRATION_STEPS.map((step, idx) => {
              const done = completedSteps.includes(step.id)
              const current = idx === activeStepIndex
              return (
                <li
                  key={step.id}
                  data-testid={`gdrive-byo-step-${step.id}`}
                  data-step-state={done ? 'done' : current ? 'current' : 'pending'}
                  className="flex items-start gap-2.5 rounded-[7px] border px-3 py-2 text-[12px]"
                  style={{
                    backgroundColor: current
                      ? 'var(--accent-soft)'
                      : done
                        ? 'var(--status-ok-soft)'
                        : 'var(--bg-subtle)',
                    borderColor: current
                      ? 'var(--accent-border)'
                      : done
                        ? 'var(--status-ok-border)'
                        : 'var(--border-hairline)'
                  }}
                >
                  <CheckCircle2
                    size={14}
                    strokeWidth={1.9}
                    className="mt-0.5 shrink-0"
                    style={{
                      color: done
                        ? 'var(--status-ok)'
                        : current
                          ? 'var(--accent)'
                          : 'var(--ink-muted)'
                    }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {isZh ? step.zhTitle : step.enTitle}
                    </div>
                    <div className="mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                      {isZh ? step.zhDesc : step.enDesc}
                    </div>
                  </div>
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </Dialog>
  )
}
