import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CreditCard, Trash2 } from 'lucide-react'
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  type AccountRecord,
  type AccountTrackingMode,
  type AccountType,
  type CurrencyCode
} from '@shared/types/domain'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Dialog } from '../common/Dialog'
import {
  TrackingModeCards,
  recommendTrackingModeForAccountType
} from '../onboarding/TrackingModeCards'

export interface AccountModalProps {
  open: boolean
  onClose: () => void
  onCreated?: () => void
  /** A05: When provided, switches the modal to Edit Account mode (rename, institution, type, currency, tracking mode, archive/restore). */
  editingAccount?: AccountRecord | null
}

export function AccountModal({ open, onClose, onCreated, editingAccount = null }: AccountModalProps) {
  const { t } = useTranslation('holdings')
  const ledgerText = useLedgerText()
  const groups = useAppStore((s) => s.groups)
  const creditCardFeatureEnabled = useAppStore((s) => s.settings?.creditCardFeatureEnabled ?? true)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const openModal = useAppStore((s) => s.openModal)
  const pushToast = useAppStore((s) => s.pushToast)

  const [accName, setAccName] = useState(() => editingAccount?.name ?? '')
  const [accInstitution, setAccInstitution] = useState(() => editingAccount?.institution ?? '')
  const [accType, setAccType] = useState<AccountType>(() => editingAccount?.accountType ?? 'broker')
  const [accCurrency, setAccCurrency] = useState<CurrencyCode>(
    () => editingAccount?.defaultCurrency ?? 'CNY'
  )
  const [accGroupId, setAccGroupId] = useState(() => editingAccount?.groupId ?? '')
  const [accLiquid, setAccLiquid] = useState(() => editingAccount?.isLiquidCash ?? true)
  const [accIncludeInv, setAccIncludeInv] = useState(
    () => editingAccount?.includeInInvestment ?? true
  )
  const [defaultTrackingMode, setDefaultTrackingMode] = useState<AccountTrackingMode>(
    () =>
      editingAccount?.defaultTrackingMode ??
      (editingAccount ? recommendTrackingModeForAccountType(editingAccount.accountType) : 'transactions_full')
  )
  const [savingAcc, setSavingAcc] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deleteMode, setDeleteMode] = useState<'archive' | 'hard_delete'>('archive')
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1)
  const [deletingAccount, setDeletingAccount] = useState(false)

  useEffect(() => {
    if (!open) return
    setConfirmDeleteOpen(false)
    setDeleteStep(1)
    setDeleteMode('archive')
    if (editingAccount) {
      setAccName(editingAccount.name)
      setAccInstitution(editingAccount.institution)
      setAccType(editingAccount.accountType)
      setAccCurrency(editingAccount.defaultCurrency)
      setAccGroupId(editingAccount.groupId)
      setAccLiquid(editingAccount.isLiquidCash)
      setAccIncludeInv(editingAccount.includeInInvestment)
      setDefaultTrackingMode(
        editingAccount.defaultTrackingMode ??
          recommendTrackingModeForAccountType(editingAccount.accountType)
      )
    } else {
      setAccName('')
      setAccInstitution('')
      setAccType('broker')
      setAccCurrency('CNY')
      setAccGroupId((prev) => prev || groups[0]?.id || '')
      setAccLiquid(true)
      setAccIncludeInv(true)
      setDefaultTrackingMode('transactions_full')
    }
  }, [editingAccount, groups, open])

  const handleAccountTypeChange = (nextType: AccountType) => {
    setAccType(nextType)
    setDefaultTrackingMode(recommendTrackingModeForAccountType(nextType))
  }

  const handleCreateAccount = async (e: FormEvent) => {
    e.preventDefault()
    if (savingAcc) return
    const targetGroup = accGroupId || groups[0]?.id || ''
    if (!accName.trim() || !targetGroup) {
      pushToast({ tone: 'warn', title: t('account.required') })
      return
    }
    const resolvedInstitution = accInstitution.trim() || accName.trim()
    setSavingAcc(true)
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAccount({
          ...(editingAccount ? { id: editingAccount.id } : {}),
          name: accName.trim(),
          institution: resolvedInstitution,
          accountType: accType,
          defaultCurrency: accCurrency,
          defaultTrackingMode,
          isLiquidCash: accLiquid,
          includeInInvestment: accIncludeInv,
          groupId: targetGroup
        }),
      () => {
        pushToast({
          tone: 'ok',
          title: t('account.created', {
            name: privacyBlur ? '••••••' : accName.trim()
          })
        })
      }
    )
    setSavingAcc(false)
    if (res && res.ok) {
      setAccName('')
      setAccInstitution('')
      onClose()
      await loadWorkbenchData()
      onCreated?.()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('account.failed'), description: res.message })
    }
  }

  const handleToggleArchive = async () => {
    if (!editingAccount || savingAcc) return
    setSavingAcc(true)
    const nextArchived = !editingAccount.archived
    const res = await runEpochGuarded(
      (api) =>
        api.archiveAccount({
          id: editingAccount.id,
          archived: nextArchived
        }),
      () => {
        pushToast({
          tone: 'ok',
          title: nextArchived
            ? t('account.archived', { defaultValue: 'Account archived' })
            : t('account.restored', { defaultValue: 'Account restored' })
        })
      }
    )
    setSavingAcc(false)
    if (res && res.ok) {
      onClose()
      await loadWorkbenchData()
      onCreated?.()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('account.failed'), description: res.message })
    }
  }

  const handleConfirmAccountDeleteOrArchive = async () => {
    if (!editingAccount || deletingAccount) return
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    setDeletingAccount(true)
    try {
      if (api && typeof api.deleteAccountHard === 'function') {
        const res = await api.deleteAccountHard({
          accountId: editingAccount.id,
          mode: deleteMode
        })
        if (res && res.ok) {
          pushToast({
            tone: 'ok',
            title:
              deleteMode === 'hard_delete'
                ? t('v1:r7.confirm.accountHardDeleted')
                : t('account.archived', { defaultValue: 'Account archived' })
          })
          setConfirmDeleteOpen(false)
          setDeleteStep(1)
          onClose()
          await loadWorkbenchData()
          onCreated?.()
        } else if (res && !res.ok && res.error !== 'LOCKED') {
          pushToast({ tone: 'danger', title: t('account.failed'), description: res.message })
        }
      } else if (deleteMode === 'archive') {
        await handleToggleArchive()
        setConfirmDeleteOpen(false)
      }
    } finally {
      setDeletingAccount(false)
    }
  }

  return (
    <>
    <Dialog
      open={open}
      onClose={onClose}
      title={t('account.title')}
      description={t('account.description')}
      widthClass="max-w-[540px]"
      footer={
        <>
          {editingAccount ? (
            <div className="mr-auto flex items-center gap-1.5">
              {editingAccount.archived ? (
                <button
                  type="button"
                  data-testid="account-toggle-archive-btn"
                  disabled={savingAcc}
                  onClick={() => void handleToggleArchive()}
                  className="fv-btn"
                >
                  {t('account.restoreBtn', { defaultValue: 'Restore Account' })}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="account-toggle-archive-btn"
                  disabled={savingAcc}
                  onClick={() => {
                    setDeleteMode('archive')
                    setDeleteStep(1)
                    setConfirmDeleteOpen(true)
                  }}
                  className="fv-btn"
                  style={{ color: 'var(--status-danger)' }}
                >
                  <Trash2 size={12.5} strokeWidth={1.85} />
                  <span>{t('v1:r7.confirm.accountArchiveOrDeleteBtn')}</span>
                </button>
              )}
            </div>
          ) : null}
          <button type="button" onClick={onClose} className="fv-btn">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="create-account-form"
            disabled={savingAcc}
            className="fv-btn fv-btn-primary"
          >
            {savingAcc
              ? t('creating')
              : editingAccount
                ? t('account.saveChanges', { defaultValue: 'Save Changes' })
                : t('account.create')}
          </button>
        </>
      }
    >
      <form
        id="create-account-form"
        data-testid="account-modal-form"
        noValidate
        onSubmit={handleCreateAccount}
        className="flex flex-col gap-3.5"
      >
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="acc-name"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('account.name')}
            </label>
            <input
              id="acc-name"
              type={privacyBlur ? 'password' : 'text'}
              value={accName}
              onChange={(e) => setAccName(e.target.value)}
              placeholder={privacyBlur ? '••••••' : t('account.nameExample')}
              className="fv-input"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="acc-inst"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('account.institution')}
            </label>
            <input
              id="acc-inst"
              type={privacyBlur ? 'password' : 'text'}
              value={accInstitution}
              onChange={(e) => setAccInstitution(e.target.value)}
              placeholder={privacyBlur ? '••••••' : t('account.institutionExample')}
              className="fv-input"
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div className="flex flex-col gap-1">
            <label
              htmlFor="acc-type"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('account.type')}
            </label>
            <select
              id="acc-type"
              value={accType}
              onChange={(e) => handleAccountTypeChange(e.target.value as AccountType)}
              className="fv-select"
            >
              {ACCOUNT_TYPES.filter(
                (type) => creditCardFeatureEnabled || type !== 'credit_card' || editingAccount?.accountType === 'credit_card'
              ).map((type) => (
                <option key={type} value={type}>
                  {t(`accountType.${type}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="acc-curr"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('account.currency')}
            </label>
            <select
              id="acc-curr"
              value={accCurrency}
              onChange={(e) => setAccCurrency(e.target.value as CurrencyCode)}
              className="fv-select"
            >
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label
              htmlFor="acc-group"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('account.group')}
            </label>
            <select
              id="acc-group"
              value={accGroupId || groups[0]?.id || ''}
              onChange={(e) => setAccGroupId(e.target.value)}
              className="fv-select"
            >
              {groups.map((g, idx) => (
                <option key={g.id} value={g.id}>
                  {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(g.name)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {creditCardFeatureEnabled && accType === 'credit_card' ? (
          <div
            data-testid="account-cc-profile-hint"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-[11.5px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <CreditCard size={13.5} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--accent)' }} />
              <span>{t('v1:r72.creditCard.accountProfileHint')}</span>
            </div>
            <button
              type="button"
              data-testid="account-open-card-profile-btn"
              onClick={() => {
                onClose()
                openModal('credit_card', {
                  tab: 'card',
                  defaultAccountId: editingAccount?.id
                })
              }}
              className="fv-btn !h-6 shrink-0 !px-2 !text-[11px]"
            >
              {t('v1:r72.creditCard.configureCardProfileBtn')}
            </button>
          </div>
        ) : null}

        <TrackingModeCards
          compact
          selectedMode={defaultTrackingMode}
          onSelectMode={setDefaultTrackingMode}
        />

        <div className="flex flex-wrap items-center gap-4 pt-0.5 text-[12.5px]">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={accLiquid}
              onChange={(e) => setAccLiquid(e.target.checked)}
            />
            <span>{t('account.liquid')}</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={accIncludeInv}
              onChange={(e) => setAccIncludeInv(e.target.checked)}
            />
            <span>{t('include')}</span>
          </label>
        </div>
      </form>
    </Dialog>

    <Dialog
      open={confirmDeleteOpen && Boolean(editingAccount)}
      onClose={() => {
        setConfirmDeleteOpen(false)
        setDeleteStep(1)
      }}
      title={t('v1:r7.confirm.accountDeleteTitle', {
        name: editingAccount ? (privacyBlur ? '••••••' : ledgerText(editingAccount.name)) : ''
      })}
      description={t('v1:r7.confirm.accountDeleteDesc')}
      widthClass="max-w-[460px]"
      footer={
        <>
          <button
            type="button"
            onClick={() => {
              if (deleteStep === 2) setDeleteStep(1)
              else setConfirmDeleteOpen(false)
            }}
            className="fv-btn"
          >
            {deleteStep === 2 ? t('v1:r7.confirm.backBtn') : t('cancel')}
          </button>
          {deleteStep === 1 ? (
            <button
              type="button"
              data-testid="account-delete-next-step-btn"
              onClick={() => setDeleteStep(2)}
              className="fv-btn fv-btn-primary"
              style={
                deleteMode === 'hard_delete'
                  ? {
                      backgroundColor: 'var(--status-danger)',
                      borderColor: 'var(--status-danger)',
                      color: '#ffffff'
                    }
                  : undefined
              }
            >
              {t('v1:r7.confirm.continueStep2')}
            </button>
          ) : (
            <button
              type="button"
              data-testid="account-delete-confirm-btn"
              disabled={deletingAccount}
              onClick={() => void handleConfirmAccountDeleteOrArchive()}
              className="fv-btn fv-btn-primary"
              style={
                deleteMode === 'hard_delete'
                  ? {
                      backgroundColor: 'var(--status-danger)',
                      borderColor: 'var(--status-danger)',
                      color: '#ffffff'
                    }
                  : undefined
              }
            >
              {deletingAccount
                ? t('creating')
                : deleteMode === 'hard_delete'
                  ? t('v1:r7.confirm.accountConfirmHardDeleteBtn')
                  : t('v1:r7.confirm.accountConfirmArchiveBtn')}
            </button>
          )}
        </>
      }
    >
      <div data-testid="account-delete-confirm-dialog" className="flex flex-col gap-2.5 text-[12px]">
        {deleteStep === 1 ? (
          <>
            <label
              className="flex cursor-pointer items-start gap-2 rounded-[8px] border p-2.5"
              style={{
                backgroundColor:
                  deleteMode === 'archive' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor:
                  deleteMode === 'archive' ? 'var(--accent-border)' : 'var(--border-hairline)'
              }}
            >
              <input
                type="radio"
                name="account-delete-mode"
                data-testid="account-delete-mode-archive"
                checked={deleteMode === 'archive'}
                onChange={() => setDeleteMode('archive')}
                className="mt-0.5"
              />
              <div>
                <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('v1:r7.confirm.accountModeArchiveTitle')}
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('v1:r7.confirm.accountModeArchiveDesc')}
                </div>
              </div>
            </label>
            <label
              className="flex cursor-pointer items-start gap-2 rounded-[8px] border p-2.5"
              style={{
                backgroundColor:
                  deleteMode === 'hard_delete' ? 'var(--status-danger-soft)' : 'var(--bg-subtle)',
                borderColor:
                  deleteMode === 'hard_delete'
                    ? 'var(--status-danger-border)'
                    : 'var(--border-hairline)'
              }}
            >
              <input
                type="radio"
                name="account-delete-mode"
                data-testid="account-delete-mode-hard_delete"
                checked={deleteMode === 'hard_delete'}
                onChange={() => setDeleteMode('hard_delete')}
                className="mt-0.5"
              />
              <div>
                <div className="font-semibold" style={{ color: 'var(--status-danger)' }}>
                  {t('v1:r7.confirm.accountModeHardDeleteTitle')}
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('v1:r7.confirm.accountModeHardDeleteDesc')}
                </div>
              </div>
            </label>
          </>
        ) : (
          <div
            data-testid="account-delete-step2"
            className="flex items-start gap-2 rounded-[8px] border p-3"
            style={{
              backgroundColor:
                deleteMode === 'hard_delete'
                  ? 'var(--status-danger-soft)'
                  : 'var(--status-warn-soft)',
              borderColor:
                deleteMode === 'hard_delete'
                  ? 'var(--status-danger-border)'
                  : 'var(--status-warn-border)'
            }}
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>
              {deleteMode === 'hard_delete'
                ? t('v1:r7.confirm.accountStep2HardDeleteWarn')
                : t('v1:r7.confirm.accountStep2ArchiveWarn')}
            </span>
          </div>
        )}
      </div>
    </Dialog>
    </>
  )
}
