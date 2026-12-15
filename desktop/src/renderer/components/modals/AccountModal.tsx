import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  type AccountType,
  type CurrencyCode
} from '@shared/types/domain'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Dialog } from '../common/Dialog'
import {
  TrackingModeComparisonCards,
  type TrackingModeGuideChoice
} from '../v195/TrackingModeComparisonCards'

export interface AccountModalProps {
  open: boolean
  onClose: () => void
  onCreated?: () => void
}

export function AccountModal({ open, onClose, onCreated }: AccountModalProps) {
  const { t } = useTranslation('holdings')
  const ledgerText = useLedgerText()
  const groups = useAppStore((s) => s.groups)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const pushToast = useAppStore((s) => s.pushToast)

  const [accName, setAccName] = useState('')
  const [accInstitution, setAccInstitution] = useState('')
  const [accType, setAccType] = useState<AccountType>('broker')
  const [accCurrency, setAccCurrency] = useState<CurrencyCode>('CNY')
  const [accGroupId, setAccGroupId] = useState('')
  const [accLiquid, setAccLiquid] = useState(true)
  const [accIncludeInv, setAccIncludeInv] = useState(true)
  const [preferredTrackingGuide, setPreferredTrackingGuide] =
    useState<TrackingModeGuideChoice>('TRANSACTIONS')
  const [savingAcc, setSavingAcc] = useState(false)

  useEffect(() => {
    if (!open) return
    setAccGroupId((prev) => prev || groups[0]?.id || '')
  }, [groups, open])

  const handleAccountTypeChange = (nextType: AccountType) => {
    setAccType(nextType)
    if (nextType === 'bank' || nextType === 'fund_platform' || nextType === 'cash_wallet') {
      setPreferredTrackingGuide('HOLDINGS_SNAPSHOT')
    } else {
      setPreferredTrackingGuide('TRANSACTIONS')
    }
  }

  const handleCreateAccount = async (e: FormEvent) => {
    e.preventDefault()
    if (savingAcc) return
    const targetGroup = accGroupId || groups[0]?.id || ''
    if (!accName.trim() || !accInstitution.trim() || !targetGroup) {
      pushToast({ tone: 'warn', title: t('account.required') })
      return
    }
    setSavingAcc(true)
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAccount({
          name: accName.trim(),
          institution: accInstitution.trim(),
          accountType: accType,
          defaultCurrency: accCurrency,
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

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('account.title')}
      description={t('account.description')}
      widthClass="max-w-[540px]"
      footer={
        <>
          <button type="button" onClick={onClose} className="fv-btn">
            {t('cancel')}
          </button>
          <button
            type="submit"
            form="create-account-form"
            disabled={savingAcc}
            className="fv-btn fv-btn-primary"
          >
            {savingAcc ? t('creating') : t('account.create')}
          </button>
        </>
      }
    >
      <form
        id="create-account-form"
        data-testid="account-modal-form"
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
              required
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
              required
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
              {ACCOUNT_TYPES.map((type) => (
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

        <TrackingModeComparisonCards
          compact
          selectedMode={preferredTrackingGuide}
          onSelectMode={setPreferredTrackingGuide}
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
  )
}
