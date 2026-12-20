import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText } from '@renderer/i18n'
import { ipcErrorText } from '../i18n/ipcErrorText'
import { formatDate, formatMoney, formatNumber, formatPercent, formatPrice } from '@shared/i18n/runtime'
import { localizedAlert } from '@renderer/i18n/localizedAlert'
import {
  Bell,
  Check,
  Edit3,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react'
import {
  ALERT_RULE_KINDS,
  ALL_GROUP_SCOPE_KEY,
  CURRENCIES,
  type AlertRuleKind,
  type AlertRuleRecord,
  type CurrencyCode
} from '@shared/types/domain'
import {
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromMinorUnits,
  fromScaledPrice,
  toMinorUnits,
  toScaledPrice
} from '@shared/engine/money'
import type { ViewSlotProps } from '../App'
import { Badge, type BadgeTone } from '../components/common/Badge'
import { Dialog } from '../components/common/Dialog'
import { EmptyState } from '../components/common/EmptyState'
import { MaskedNumberInput } from '../components/common/MaskedNumberInput'
import { MaskedValue } from '../components/common/MaskedValue'
import { useAppStore } from '../stores/useAppStore'

const RULE_KIND_META: Record<
  AlertRuleKind,
  { tone: BadgeTone; thresholdUnit: 'price' | 'bps' | 'minor' }
> = {
  price_above: { tone: 'accent', thresholdUnit: 'price' },
  price_below: { tone: 'warn', thresholdUnit: 'price' },
  daily_change_pct: { tone: 'accent', thresholdUnit: 'bps' },
  drift_bps: { tone: 'warn', thresholdUnit: 'bps' },
  low_balance: { tone: 'danger', thresholdUnit: 'minor' },
  shortfall: { tone: 'danger', thresholdUnit: 'minor' }
}

export function AlertsView({ groupScopeKey }: ViewSlotProps) {
  const { t } = useTranslation('alertRules')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const alertRules = useAppStore((s) => s.alertRules)
  const alertEvents = useAppStore((s) => s.alertEvents)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const assets = useAppStore((s) => s.assets)
  const accounts = useAppStore((s) => s.accounts)
  const groups = useAppStore((s) => s.groups)
  const loadAlertsData = useAppStore((s) => s.loadAlertsData)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)

  const [loading, setLoading] = useState(false)
  const [evaluating, setEvaluating] = useState(false)
  const [editorOpen, setEditorOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  // Rule form state
  const [editId, setEditId] = useState<string | undefined>(undefined)
  const [name, setName] = useState('')
  const [kind, setKind] = useState<AlertRuleKind>('price_above')
  const [assetId, setAssetId] = useState('')
  const [accountId, setAccountId] = useState('')
  const [ruleGroupScopeKey, setRuleGroupScopeKey] = useState<string>(ALL_GROUP_SCOPE_KEY)
  const [thresholdText, setThresholdText] = useState('')
  const [thresholdCurrency, setThresholdCurrency] = useState<CurrencyCode>('CNY')
  const [cooldownMinutes, setCooldownMinutes] = useState('60')
  const [enabled, setEnabled] = useState(true)

  const refreshAll = useCallback(async () => {
    setLoading(true)
    try {
      await Promise.all([loadAlertsData(), loadHoldingsData()])
    } finally {
      setLoading(false)
    }
  }, [loadAlertsData, loadHoldingsData])

  useEffect(() => setFormError(null), [locale])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets])
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const ruleMap = useMemo(() => new Map(alertRules.map((r) => [r.id, r])), [alertRules])

  const openEditor = (rule?: AlertRuleRecord) => {
    setFormError(null)
    if (rule) {
      setEditId(rule.id)
      setName(rule.name)
      setKind(rule.kind)
      setAssetId(rule.assetId ?? '')
      setAccountId(rule.accountId ?? '')
      setRuleGroupScopeKey(rule.groupScopeKey ?? ALL_GROUP_SCOPE_KEY)
      setCooldownMinutes(String(rule.cooldownMinutes))
      setEnabled(rule.enabled)

      const unit = RULE_KIND_META[rule.kind].thresholdUnit
      if (unit === 'price') {
        const cur = (rule.assetId ? assetMap.get(rule.assetId)?.currency : null) ?? 'CNY'
        setThresholdCurrency(cur)
        setThresholdText(fromScaledPrice(rule.thresholdValue))
      } else if (unit === 'bps') {
        setThresholdCurrency('CNY')
        setThresholdText((rule.thresholdValue / 100).toFixed(2))
      } else {
        const cur =
          rule.thresholdCurrency ??
          (rule.accountId ? accountMap.get(rule.accountId)?.defaultCurrency : null) ??
          'CNY'
        setThresholdCurrency(cur)
        setThresholdText(fromMinorUnits(rule.thresholdValue, cur))
      }
    } else {
      const defCashAcct = accounts.find((a) => a.isLiquidCash) ?? accounts[0]
      setEditId(undefined)
      setName('')
      setKind('price_above')
      setAssetId(assets[0]?.id ?? '')
      setAccountId(defCashAcct?.id ?? '')
      setRuleGroupScopeKey(groupScopeKey || ALL_GROUP_SCOPE_KEY)
      setThresholdCurrency(defCashAcct?.defaultCurrency ?? 'CNY')
      setThresholdText('')
      setCooldownMinutes('60')
      setEnabled(true)
    }
    setEditorOpen(true)
  }

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)
    const unit = RULE_KIND_META[kind].thresholdUnit

    try {
      let thresholdValue: number
      if (unit === 'price') {
        if (!assetId) {
          setFormError(t('validation.selectAsset'))
          return
        }
        thresholdValue = toScaledPrice(thresholdText)
        if (thresholdValue <= 0) {
          setFormError(t('validation.price'))
          return
        }
      } else if (unit === 'bps') {
        if (kind === 'daily_change_pct' && !assetId) {
          setFormError(t('validation.selectAsset'))
          return
        }
        const pct = Number.parseFloat(thresholdText)
        if (!Number.isFinite(pct) || pct === 0) {
          setFormError(t('validation.percent'))
          return
        }
        thresholdValue = Math.round(pct * 100)
      } else {
        thresholdValue = toMinorUnits(thresholdText || '0', thresholdCurrency)
      }

      const cooldown = Number.parseInt(cooldownMinutes, 10)
      if (!Number.isInteger(cooldown) || cooldown < 1 || cooldown > 10080) {
        setFormError(t('validation.cooldown'))
        return
      }

      setSaving(true)
      const res = await runEpochGuarded(
        (api) =>
          api.upsertAlertRule({
            id: editId,
            name: name.trim(),
            kind,
            assetId: kind === 'price_above' || kind === 'price_below' || kind === 'daily_change_pct' ? assetId || null : null,
            accountId: kind === 'low_balance' || kind === 'shortfall' ? accountId || null : null,
            groupScopeKey: kind === 'drift_bps' ? ruleGroupScopeKey : null,
            thresholdValue,
            thresholdCurrency: kind === 'low_balance' || kind === 'shortfall' ? thresholdCurrency : null,
            cooldownMinutes: cooldown,
            enabled
          }),
        () => {
          pushToast({ tone: 'ok', title: editId ? t('toast.updated') : t('toast.created') })
        }
      )
      if (!res) return
      if (!res.ok) {
        setFormError(ipcErrorText(res.error, locale))
        return
      }
      await loadAlertsData()
      setEditorOpen(false)
    } catch (err) {
      // Hardening: NEVER display raw err.message beside masked inputs
      setFormError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, t('rules.threshold'), locale)
          : t('validation.input')
      )
    } finally {
      setSaving(false)
    }
  }

  const handleToggleRule = async (rule: AlertRuleRecord) => {
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAlertRule({
          id: rule.id,
          name: rule.name,
          kind: rule.kind,
          assetId: rule.assetId,
          accountId: rule.accountId,
          groupScopeKey: rule.groupScopeKey,
          thresholdValue: rule.thresholdValue,
          thresholdCurrency: rule.thresholdCurrency ?? null,
          cooldownMinutes: rule.cooldownMinutes,
          enabled: !rule.enabled
        }),
      () => {
        pushToast({ tone: 'info', title: !rule.enabled ? t('toast.enabled') : t('toast.paused') })
      }
    )
    if (res && res.ok) {
      await loadAlertsData()
    }
  }

  const handleDeleteRule = async (id: string) => {
    const res = await runEpochGuarded(
      (api) => api.deleteAlertRule({ id }),
      () => {
        pushToast({ tone: 'ok', title: t('toast.deleted') })
      }
    )
    if (res && res.ok) {
      await loadAlertsData()
    }
  }

  const handleAckEvent = async (id: string, status: 'acknowledged' | 'dismissed') => {
    const res = await runEpochGuarded(
      (api) => api.acknowledgeAlertEvent({ id, status }),
      () => {
        pushToast({ tone: 'ok', title: status === 'acknowledged' ? t('toast.read') : t('toast.dismissed') })
      }
    )
    if (res && res.ok) {
      await loadAlertsData()
    }
  }

  const handleEvaluateNow = async () => {
    setEvaluating(true)
    try {
      const res = await runEpochGuarded(
        (api) => api.evaluateAlertsNow(),
        (data) => {
          pushToast({
            tone: data.triggeredCount > 0 ? 'warn' : 'ok',
            title:
              data.triggeredCount > 0
                ? t('toast.triggered', { total: data.triggeredCount })
                : t('toast.none')
          })
        }
      )
      if (res && res.ok) {
        await loadAlertsData()
      }
    } finally {
      setEvaluating(false)
    }
  }

  const renderThresholdCell = (rule: AlertRuleRecord) => {
    const unit = RULE_KIND_META[rule.kind].thresholdUnit
    if (unit === 'bps') {
      const pct = formatPercent(locale, rule.thresholdValue / 10_000)
      return <span className="font-mono-num">{rule.thresholdValue > 0 && rule.kind === 'daily_change_pct' ? `±${pct}` : pct}</span>
    }
    if (unit === 'price') {
      const cur = (rule.assetId ? assetMap.get(rule.assetId)?.currency : null) ?? 'CNY'
      return (
        <span className="font-mono-num">
          <MaskedValue value={formatPrice(locale, rule.thresholdValue, cur, 2)} />
        </span>
      )
    }
    const cur =
      rule.thresholdCurrency ??
      (rule.accountId ? accountMap.get(rule.accountId)?.defaultCurrency : null) ??
      'CNY'
    return (
      <span className="inline-flex items-center justify-end gap-1.5 font-mono-num">
        <MaskedValue value={formatMoney(locale, rule.thresholdValue, cur)} />
      </span>
    )
  }

  const currentFormCurrency =
    RULE_KIND_META[kind].thresholdUnit === 'price'
      ? (assetMap.get(assetId)?.currency ?? 'CNY')
      : thresholdCurrency

  return (
    <div className="fv-page-container flex flex-col gap-5 px-4 py-5 lg:px-6 2xl:px-8">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="m-0 text-[20px] font-semibold tracking-[-0.02em]" style={{ color: 'var(--ink-primary)' }}>
            {t('title')}
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('description')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button type="button" disabled={loading} onClick={() => void refreshAll()} className="fv-btn">
            <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'fv-spin' : ''} />
            <span>{t('refresh')}</span>
          </button>
          <button type="button" disabled={evaluating} onClick={() => void handleEvaluateNow()} className="fv-btn">
            <Play size={13} strokeWidth={1.85} />
            <span>{evaluating ? t('evaluating') : t('evaluate')}</span>
          </button>
          <button type="button" onClick={() => openEditor()} className="fv-btn fv-btn-primary">
            <Plus size={14} strokeWidth={2} />
            <span>{t('newRule')}</span>
          </button>
        </div>
      </div>

      {/* Privacy Safe OS Notification Guarantee Banner */}
      <div
        className="flex items-center gap-2.5 rounded-[10px] border px-4 py-3 text-[12px]"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-secondary)'
        }}
      >
        <ShieldCheck size={15} strokeWidth={1.85} className="shrink-0" style={{ color: 'var(--status-ok)' }} />
        <span>
          <strong style={{ color: 'var(--ink-primary)' }}>{t('privacy.title')}</strong>{' '}
          {t('privacy.detail')}
        </span>
      </div>

      {/* Rules Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <div className="flex items-center gap-2">
            <Bell size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
            <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('rules.title', { total: alertRules.length })}
            </h2>
          </div>
        </div>

        {alertRules.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={<Bell size={18} strokeWidth={1.75} />}
              title={t('rules.empty')}
              description={t('rules.emptyHint')}
              action={
                <button type="button" onClick={() => openEditor()} className="fv-btn fv-btn-primary">
                  <Plus size={13} strokeWidth={2} />
                  <span>{t('rules.create')}</span>
                </button>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr
                  className="border-b text-[11.5px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2.5 text-left font-medium">{t('rules.name')}</th>
                  <th className="px-3 py-2.5 text-left font-medium">{t('rules.type')}</th>
                  <th className="px-3 py-2.5 text-left font-medium">{t('rules.target')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('rules.threshold')}</th>
                  <th className="px-3 py-2.5 text-right font-medium">{t('rules.cooldown')}</th>
                  <th className="px-3 py-2.5 text-center font-medium">{t('rules.active')}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t('rules.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {alertRules.map((rule) => {
                  const meta = RULE_KIND_META[rule.kind]
                  const targetLabel = rule.assetId
                    ? (() => {
                        const a = assetMap.get(rule.assetId)
                        return a ? `${a.symbol} · ${ledgerText(a.name)}` : rule.assetId
                      })()
                    : rule.accountId
                      ? ledgerText(accountMap.get(rule.accountId)?.name ?? rule.accountId)
                      : rule.groupScopeKey
                        ? rule.groupScopeKey === ALL_GROUP_SCOPE_KEY
                          ? t('rules.portfolios')
                          : ledgerText(groups.find((g) => g.id === rule.groupScopeKey)?.name ?? rule.groupScopeKey)
                        : t('rules.cash')

                  return (
                    <tr key={rule.id} className="fv-table-row">
                      <td className="px-4 py-3 font-medium" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue value={ledgerText(rule.name)} />
                      </td>
                      <td className="px-3 py-3">
                        <Badge tone={meta.tone}>{t(`kind.${rule.kind}`)}</Badge>
                      </td>
                      <td className="px-3 py-3" style={{ color: 'var(--ink-secondary)' }}>
                        {rule.accountId || rule.assetId ? (
                          <MaskedValue value={targetLabel} />
                        ) : (
                          targetLabel
                        )}
                      </td>
                      <td className="px-3 py-3 text-right font-mono-num">{renderThresholdCell(rule)}</td>
                      <td className="px-3 py-3 text-right font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                        {t('rules.minutes', { minutes: formatNumber(locale, rule.cooldownMinutes) })}
                      </td>
                      <td className="px-3 py-3 text-center">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={rule.enabled}
                          aria-label={privacyBlur ? t('rules.active') : t('rules.toggle', { name: ledgerText(rule.name) })}
                          onClick={() => void handleToggleRule(rule)}
                          className="inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors"
                          style={
                            rule.enabled
                              ? {
                                  backgroundColor: 'var(--status-ok-soft)',
                                  borderColor: 'var(--status-ok-border)',
                                  color: 'var(--status-ok)'
                                }
                              : {
                                  backgroundColor: 'var(--bg-subtle)',
                                  borderColor: 'var(--border-hairline)',
                                  color: 'var(--ink-muted)'
                                }
                          }
                        >
                          {rule.enabled ? t('rules.enabled') : t('rules.paused')}
                        </button>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditor(rule)}
                            className="fv-icon-btn !h-7 !w-7"
                            aria-label={privacyBlur ? t('rules.edit') : t('rules.editLabel', { name: ledgerText(rule.name) })}
                            title={t('rules.edit')}
                          >
                            <Edit3 size={13} strokeWidth={1.75} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRule(rule.id)}
                            className="fv-icon-btn !h-7 !w-7"
                            aria-label={privacyBlur ? t('rules.delete') : t('rules.deleteLabel', { name: ledgerText(rule.name) })}
                            title={t('rules.delete')}
                          >
                            <Trash2 size={13} strokeWidth={1.75} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Alert Events Log */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
        >
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('history.title', { total: alertEvents.length })}
          </h2>
        </div>

        {alertEvents.length === 0 ? (
          <div className="p-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('history.empty')}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
            {alertEvents.map((ev) => {
              const rule = ruleMap.get(ev.ruleId)
              const summary = ledgerText(localizedAlert(ev, locale))
              return (
                <div
                  key={ev.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-[var(--bg-hover)]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          ev.status === 'unread' ? 'warn' : ev.status === 'acknowledged' ? 'ok' : 'neutral'
                        }
                      >
                        {ev.status === 'unread' ? t('history.unread') : ev.status === 'acknowledged' ? t('history.read') : t('history.dismissed')}
                      </Badge>
                      <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        <MaskedValue value={rule ? ledgerText(rule.name) : ev.ruleId} />
                      </span>
                      <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                        {formatDate(locale, ev.triggeredAt, { dateStyle: 'medium', timeStyle: 'medium' })}
                      </span>
                    </div>
                    <p className="mt-1 mb-0 text-[12px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                      {privacyBlur
                        ? summary.replace(
                            /(?:HK\$|US\$|CN¥|JP¥|S\$|[¥￥$€£₩]|(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW))\s*[\d,]+(?:\.\d+)?/g,
                            '••••••'
                          )
                        : summary}
                    </p>
                  </div>

                  {ev.status === 'unread' ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleAckEvent(ev.id, 'acknowledged')}
                        className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <Check size={12.5} strokeWidth={1.85} />
                        <span>{t('history.markRead')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAckEvent(ev.id, 'dismissed')}
                        className="fv-icon-btn !h-7 !w-7"
                        aria-label={t('history.dismissLabel')}
                        title={t('history.dismiss')}
                      >
                        <X size={13} strokeWidth={1.75} />
                      </button>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Create / Edit Rule Dialog */}
      <Dialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editId ? t('editor.title') : t('newRule')}
        description={t('editor.hint')}
        widthClass="max-w-[520px]"
        footer={
          <>
            <button type="button" onClick={() => setEditorOpen(false)} className="fv-btn fv-btn-ghost">
              {t('editor.cancel')}
            </button>
            <button
              type="submit"
              form="alert-rule-form"
              disabled={saving}
              className="fv-btn fv-btn-primary"
            >
              {saving ? t('editor.saving') : t('editor.save')}
            </button>
          </>
        }
      >
        {formError ? (
          <div
            role="alert"
            className="mb-3 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            {formError}
          </div>
        ) : null}

        <form id="alert-rule-form" onSubmit={(e) => void handleSaveRule(e)} className="space-y-3.5">
          <div className="flex flex-col gap-1">
            <label htmlFor="al-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('editor.name')}
            </label>
            <input
              id="al-name"
              type={privacyBlur ? 'password' : 'text'}
              required
              value={ledgerText(name)}
              onChange={(e) => setName(e.target.value)}
              placeholder={privacyBlur ? '••••••' : t('editor.example')}
              className="fv-input"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="al-kind" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.type')}
              </label>
              <select
                id="al-kind"
                value={kind}
                onChange={(e) => setKind(e.target.value as AlertRuleKind)}
                className="fv-select"
              >
                {ALERT_RULE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`kind.${k}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="al-cooldown" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.cooldown')}
              </label>
              <input
                id="al-cooldown"
                type="number"
                min={1}
                max={10080}
                required
                value={cooldownMinutes}
                onChange={(e) => setCooldownMinutes(e.target.value)}
                className="fv-input font-mono-num"
              />
            </div>
          </div>

          {kind === 'price_above' || kind === 'price_below' || kind === 'daily_change_pct' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="al-asset" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.asset')}
              </label>
              <select
                id="al-asset"
                required
                value={assetId}
                onChange={(e) => setAssetId(e.target.value)}
                className="fv-select"
              >
                <option value="">{t('editor.assetPrompt')}</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.symbol} · {ledgerText(a.name)} ({a.currency})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {kind === 'low_balance' || kind === 'shortfall' ? (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2 flex flex-col gap-1">
                <label htmlFor="al-acct" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('editor.account')}
                </label>
                <select
                  id="al-acct"
                  value={accountId}
                  onChange={(e) => {
                    const nextId = e.target.value
                    setAccountId(nextId)
                    const acctCur = accountMap.get(nextId)?.defaultCurrency
                    if (acctCur) setThresholdCurrency(acctCur)
                  }}
                  className="fv-select"
                >
                  <option value="">{t('editor.allAccounts')}</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {privacyBlur ? '••••••' : ledgerText(a.name)} ({a.defaultCurrency})
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="al-cur" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('editor.currency')}
                </label>
                <select
                  id="al-cur"
                  value={thresholdCurrency}
                  onChange={(e) => setThresholdCurrency(e.target.value as CurrencyCode)}
                  className="fv-select"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : null}

          {kind === 'drift_bps' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="al-group" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('editor.group')}
              </label>
              <select
                id="al-group"
                value={ruleGroupScopeKey}
                onChange={(e) => setRuleGroupScopeKey(e.target.value)}
                className="fv-select"
              >
                <option value={ALL_GROUP_SCOPE_KEY}>{t('editor.allGroups')}</option>
                {groups
                  .filter((g) => g.scope === 'investment')
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {ledgerText(g.name)}
                    </option>
                  ))}
              </select>
            </div>
          ) : null}

          {RULE_KIND_META[kind].thresholdUnit === 'bps' ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="al-pct" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {kind === 'daily_change_pct'
                  ? t('editor.change')
                  : t('editor.drift')}
              </label>
              <input
                id="al-pct"
                type="number"
                step="0.1"
                required
                value={thresholdText}
                onChange={(e) => setThresholdText(e.target.value)}
                placeholder="5.0"
                className="fv-input font-mono-num"
              />
            </div>
          ) : (
            <MaskedNumberInput
              label={
                RULE_KIND_META[kind].thresholdUnit === 'price'
                  ? t('editor.price', { currency: currentFormCurrency })
                  : kind === 'low_balance'
                    ? t('editor.balance', { currency: currentFormCurrency })
                    : t('editor.shortfall', { currency: currentFormCurrency, minimum: currentFormCurrency === 'JPY' || currentFormCurrency === 'KRW' ? 1 : 0.01 })
              }
              required
              prefix={currentFormCurrency}
              value={thresholdText}
              onChange={setThresholdText}
            />
          )}

          <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>{t('editor.enable')}</span>
          </label>
        </form>
      </Dialog>
    </div>
  )
}
