import { useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { normalizeLocale } from '@shared/i18n/runtime'
import { localizeBenchmark } from '@shared/engine/analytics'
import { AlertTriangle, Layers, Plus, Trash2, Upload } from 'lucide-react'
import {
  DISPLAY_CURRENCIES,
  type BenchmarkRebalanceFreq,
  type CurrencyCode
} from '@shared/types/domain'
import { BPS_SCALE, toScaledPrice } from '@shared/engine/money'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'

type ModalTab = 'blend' | 'import'

interface BlendDraftRow {
  rowKey: string
  benchmarkId: string
  weightPct: string
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export interface BenchmarkBlendModalProps {
  open: boolean
  onClose: () => void
  onSaved?: (createdBenchmarkId?: string) => void
}

function makeRowKey(): string {
  return `row-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
}

export function BenchmarkBlendModal({ open, onClose, onSaved }: BenchmarkBlendModalProps) {
  const { t, i18n } = useTranslation('overview')
  const locale = normalizeLocale(i18n.language)
  const REBALANCE_FREQ_OPTIONS: Array<{ value: BenchmarkRebalanceFreq; label: string }> = [
    { value: 'none', label: t('blend.none') },
    { value: 'monthly', label: t('blend.monthly') },
    { value: 'quarterly', label: t('blend.quarterly') },
    { value: 'annual', label: t('blend.annual') }
  ]

  const benchmarks = useAppStore((s) => s.benchmarks)
  const createBlendBenchmark = useAppStore((s) => s.createBlendBenchmark)
  const deleteBenchmark = useAppStore((s) => s.deleteBenchmark)
  const importBenchmarkPoints = useAppStore((s) => s.importBenchmarkPoints)
  const loadAnalyticsSuite = useAppStore((s) => s.loadAnalyticsSuite)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseBenchmarks = useMemo(
    () => benchmarks.filter((b) => b.kind !== 'custom_blend' && b.active).map((b) => localizeBenchmark(b, locale)),
    [benchmarks, locale]
  )
  const customBlends = useMemo(
    () => benchmarks.filter((b) => b.kind === 'custom_blend' && !b.isBuiltin),
    [benchmarks]
  )

  const [tab, setTab] = useState<ModalTab>('blend')

  // Tab 1: Custom Blend state
  const [blendName, setBlendName] = useState('')
  const [blendCurrency, setBlendCurrency] = useState<CurrencyCode>('CNY')
  const [rebalanceFreq, setRebalanceFreq] = useState<BenchmarkRebalanceFreq>('quarterly')
  const [rows, setRows] = useState<BlendDraftRow[]>(() => [
    { rowKey: 'init-1', benchmarkId: 'bm-csi300', weightPct: '60' },
    { rowKey: 'init-2', benchmarkId: 'bm-gold-cn', weightPct: '40' }
  ])
  const [savingBlend, setSavingBlend] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  // Tab 2: Manual Points / CPI Import state
  const [importTargetId, setImportTargetId] = useState<string>('bm-cpi-cn')
  const [pointsText, setPointsText] = useState('')
  const [importingPoints, setImportingPoints] = useState(false)

  const resolvedRows = useMemo(() => {
    const validIds = new Set(baseBenchmarks.map((b) => b.id))
    const fallbackFirst = baseBenchmarks[0]?.id ?? ''
    return rows.map((row) => ({
      ...row,
      effectiveBenchmarkId: validIds.has(row.benchmarkId) ? row.benchmarkId : fallbackFirst
    }))
  }, [baseBenchmarks, rows])

  const weightSummary = useMemo(() => {
    let totalBps = 0
    let hasInvalidWeight = false
    const seen = new Set<string>()
    let hasDuplicate = false

    for (const r of resolvedRows) {
      if (!r.effectiveBenchmarkId) {
        hasInvalidWeight = true
      } else if (seen.has(r.effectiveBenchmarkId)) {
        hasDuplicate = true
      } else {
        seen.add(r.effectiveBenchmarkId)
      }
      const parsed = Number.parseFloat(r.weightPct)
      if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100) {
        hasInvalidWeight = true
      } else {
        totalBps += Math.round(parsed * 100)
      }
    }

    return {
      totalBps,
      totalPct: (totalBps / 100).toFixed(2),
      isExact100: totalBps === BPS_SCALE,
      hasInvalidWeight,
      hasDuplicate
    }
  }, [resolvedRows])

  const parsedImportPreview = useMemo(() => {
    const lines = pointsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))

    const valid: Array<{ pointDate: string; valueScaled: number; source: string }> = []
    const invalidLines: Array<{ lineNo: number; text: string; reason: string }> = []

    lines.forEach((line, idx) => {
      const parts = line.split(/[,\t;\s]+/).filter(Boolean)
      if (parts.length < 2) {
        invalidLines.push({ lineNo: idx + 1, text: line, reason: t('blend.columns') })
        return
      }
      const [dateStr, rawVal] = parts
      if (!ISO_DATE_RE.test(dateStr)) {
        invalidLines.push({ lineNo: idx + 1, text: line, reason: t('blend.date') })
        return
      }
      try {
        const valueScaled = toScaledPrice(rawVal)
        if (valueScaled <= 0) {
          invalidLines.push({ lineNo: idx + 1, text: line, reason: t('blend.positive') })
          return
        }
        valid.push({ pointDate: dateStr, valueScaled, source: 'manual_import' })
      } catch {
        invalidLines.push({ lineNo: idx + 1, text: line, reason: t('blend.invalid') })
      }
    })

    return { valid, invalidLines }
  }, [pointsText, t])

  const effectiveImportTargetId = useMemo(() => {
    if (baseBenchmarks.some((b) => b.id === importTargetId)) return importTargetId
    return baseBenchmarks[0]?.id ?? ''
  }, [baseBenchmarks, importTargetId])

  const handleAddRow = () => {
    const used = new Set(resolvedRows.map((r) => r.effectiveBenchmarkId))
    const nextCandidate = baseBenchmarks.find((b) => !used.has(b.id)) ?? baseBenchmarks[0]
    setRows((prev) => [
      ...prev,
      {
        rowKey: makeRowKey(),
        benchmarkId: nextCandidate?.id ?? '',
        weightPct: '0'
      }
    ])
  }

  const handleEqualSplit = () => {
    if (rows.length === 0) return
    const baseBps = Math.floor(BPS_SCALE / rows.length)
    const remainder = BPS_SCALE - baseBps * rows.length
    setRows((prev) =>
      prev.map((row, idx) => ({
        ...row,
        weightPct: ((baseBps + (idx === 0 ? remainder : 0)) / 100).toFixed(2)
      }))
    )
  }

  const handleCreateBlend = async (e: FormEvent) => {
    e.preventDefault()
    if (savingBlend) return
    const trimmedName = blendName.trim()
    if (!trimmedName) {
      pushToast({ tone: 'warn', title: t('blend.required') })
      return
    }
    if (!weightSummary.isExact100 || weightSummary.hasInvalidWeight || weightSummary.hasDuplicate) {
      pushToast({ tone: 'warn', title: t('blend.invalidWeights') })
      return
    }

    setSavingBlend(true)
    const components = resolvedRows.map((r) => ({
      benchmarkId: r.effectiveBenchmarkId,
      weightBps: Math.round(Number.parseFloat(r.weightPct) * 100)
    }))
    const res = await createBlendBenchmark({
      name: trimmedName,
      currency: blendCurrency,
      rebalanceFreq,
      components
    })
    setSavingBlend(false)

    if (res && res.ok) {
      pushToast({ tone: 'ok', title: t('blend.created', { name: res.data.name }) })
      setBlendName('')
      onSaved?.(res.data.id)
      onClose()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('blend.creationFailed'), description: res.message })
    }
  }

  const handleDeleteBlend = async (id: string, name: string) => {
    if (deletingId) return
    setDeletingId(id)
    const res = await deleteBenchmark(id)
    setDeletingId(null)
    if (res && res.ok && res.data.deleted) {
      pushToast({ tone: 'ok', title: t('blend.deleted', { name }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('blend.deletionFailed'), description: res.message })
    }
  }

  const handleImportPoints = async (e: FormEvent) => {
    e.preventDefault()
    if (importingPoints || !effectiveImportTargetId) return
    if (parsedImportPreview.valid.length === 0) {
      pushToast({ tone: 'warn', title: t('blend.importRequired') })
      return
    }

    setImportingPoints(true)
    const res = await importBenchmarkPoints({
      benchmarkId: effectiveImportTargetId,
      points: parsedImportPreview.valid
    })
    setImportingPoints(false)

    if (res && res.ok) {
      pushToast({
        tone: 'ok',
        title: t('blend.imported', { added: res.data.importedCount, updated: res.data.updatedCount })
      })
      setPointsText('')
      await loadAnalyticsSuite()
      onSaved?.(effectiveImportTargetId)
      onClose()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('blend.importFailed'), description: res.message })
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('blend.title')}
      description={t('blend.intro')}
      widthClass="max-w-[580px]"
      footer={
        <>
          <button type="button" onClick={onClose} className="fv-btn">
            {t('blend.cancel')}
          </button>
          {tab === 'blend' ? (
            <button
              type="submit"
              form="benchmark-blend-form"
              disabled={
                savingBlend ||
                !blendName.trim() ||
                !weightSummary.isExact100 ||
                weightSummary.hasInvalidWeight ||
                weightSummary.hasDuplicate
              }
              className="fv-btn fv-btn-primary"
            >
              {savingBlend ? t('blend.saving') : t('blend.save')}
            </button>
          ) : (
            <button
              type="submit"
              form="benchmark-import-form"
              disabled={
                importingPoints ||
                !effectiveImportTargetId ||
                parsedImportPreview.valid.length === 0
              }
              className="fv-btn fv-btn-primary"
            >
              {importingPoints
                ? t('blend.importing')
                : t('blend.import', { total: parsedImportPreview.valid.length })}
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Segmented Mode Switcher */}
        <div
          className="flex items-center rounded-[6px] border p-0.5"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
          role="tablist"
          aria-label={t('blend.tabs')}
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'blend'}
            onClick={() => setTab('blend')}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-[4px] py-1.5 text-[12.5px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'blend' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'blend' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              boxShadow: tab === 'blend' ? 'var(--shadow-sm)' : 'none'
            }}
          >
            <Layers size={13.5} strokeWidth={1.75} />
            <span>{t('blend.custom')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'import'}
            onClick={() => setTab('import')}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-[4px] py-1.5 text-[12.5px] font-medium transition-colors"
            style={{
              backgroundColor: tab === 'import' ? 'var(--bg-surface)' : 'transparent',
              color: tab === 'import' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              boxShadow: tab === 'import' ? 'var(--shadow-sm)' : 'none'
            }}
          >
            <Upload size={13.5} strokeWidth={1.75} />
            <span>{t('blend.levels')}</span>
          </button>
        </div>

        {tab === 'blend' ? (
          <form id="benchmark-blend-form" onSubmit={handleCreateBlend} className="flex flex-col gap-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="flex flex-col gap-1 sm:col-span-5">
                <label
                  htmlFor="blend-name"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('blend.name')}
                </label>
                <input
                  id="blend-name"
                  type="text"
                  value={blendName}
                  onChange={(e) => setBlendName(e.target.value)}
                  placeholder={t('blend.example')}
                  className="fv-input"
                  required
                />
              </div>

              <div className="flex flex-col gap-1 sm:col-span-3">
                <label
                  htmlFor="blend-currency"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('blend.currency')}
                </label>
                <select
                  id="blend-currency"
                  value={blendCurrency}
                  onChange={(e) => setBlendCurrency(e.target.value as CurrencyCode)}
                  className="fv-select"
                >
                  {DISPLAY_CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1 sm:col-span-4">
                <label
                  htmlFor="blend-rebalance"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('blend.rebalance')}
                </label>
                <select
                  id="blend-rebalance"
                  value={rebalanceFreq}
                  onChange={(e) => setRebalanceFreq(e.target.value as BenchmarkRebalanceFreq)}
                  className="fv-select"
                >
                  {REBALANCE_FREQ_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Component Weight Rows */}
            <div
              className="rounded-[6px] border"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-canvas)' }}
            >
              <div
                className="flex flex-wrap items-center justify-between border-b px-3 py-2"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex items-center gap-2 text-[12px]">
                  <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('blend.weights')}
                  </span>
                  <Badge tone={weightSummary.isExact100 && !weightSummary.hasDuplicate ? 'ok' : 'warn'}>
                    {t('blend.total', { weight: weightSummary.totalPct })}
                  </Badge>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleEqualSplit}
                    className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11.5px]"
                  >
                    {t('blend.equal')}
                  </button>
                  <button
                    type="button"
                    onClick={handleAddRow}
                    disabled={rows.length >= baseBenchmarks.length}
                    className="fv-btn !h-6 !px-2 !text-[11.5px]"
                  >
                    <Plus size={12} strokeWidth={1.85} />
                    <span>{t('blend.add')}</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2 p-3">
                {resolvedRows.map((row, idx) => (
                  <div key={row.rowKey} className="grid grid-cols-12 items-center gap-2">
                    <select
                      aria-label={t('blend.component', { number: idx + 1 })}
                      value={row.effectiveBenchmarkId}
                      onChange={(e) =>
                        setRows((prev) =>
                          prev.map((item) =>
                            item.rowKey === row.rowKey
                              ? { ...item, benchmarkId: e.target.value }
                              : item
                          )
                        )
                      }
                      className="fv-select col-span-7 !h-8 !text-[12.5px]"
                    >
                      {baseBenchmarks.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.currency})
                        </option>
                      ))}
                    </select>

                    <div className="relative col-span-4 flex items-center">
                      <input
                        aria-label={t('blend.percentage', { number: idx + 1 })}
                        type="number"
                        step="0.01"
                        min="0.01"
                        max="100"
                        value={row.weightPct}
                        onChange={(e) =>
                          setRows((prev) =>
                            prev.map((item) =>
                              item.rowKey === row.rowKey
                                ? { ...item, weightPct: e.target.value }
                                : item
                            )
                          )
                        }
                        className="fv-input !h-8 w-full !pr-6 text-right tabular-nums !text-[12.5px]"
                      />
                      <span
                        className="pointer-events-none absolute right-2 text-[11.5px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        %
                      </span>
                    </div>

                    <div className="col-span-1 flex justify-end">
                      <button
                        type="button"
                        disabled={rows.length <= 1}
                        onClick={() =>
                          setRows((prev) => prev.filter((item) => item.rowKey !== row.rowKey))
                        }
                        className="fv-icon-btn !h-7 !w-7"
                        aria-label={t('blend.remove', { number: idx + 1 })}
                        title={t('blend.removeTitle')}
                      >
                        <Trash2 size={13} strokeWidth={1.75} />
                      </button>
                    </div>
                  </div>
                ))}

                {weightSummary.hasDuplicate || !weightSummary.isExact100 ? (
                  <div
                    className="mt-1 flex items-center gap-1.5 text-[11.5px]"
                    style={{ color: 'var(--status-warn)' }}
                  >
                    <AlertTriangle size={12.5} strokeWidth={1.85} />
                    <span>
                      {weightSummary.hasDuplicate
                        ? t('blend.duplicate')
                        : t('blend.sum', { weight: weightSummary.totalPct })}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>

            {/* Existing Custom Blends Management */}
            {customBlends.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <div className="text-[12px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {t('blend.saved', { total: customBlends.length })}
                </div>
                <div
                  className="divide-y rounded-[6px] border"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {customBlends.map((bm) => (
                    <div
                      key={bm.id}
                      className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {bm.name}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {bm.currency} ·{' '}
                          {REBALANCE_FREQ_OPTIONS.find((o) => o.value === bm.rebalanceFreq)?.label ??
                            bm.rebalanceFreq}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={deletingId === bm.id}
                        onClick={() => void handleDeleteBlend(bm.id, bm.name)}
                        className="fv-btn fv-btn-danger !h-6 !px-2 !text-[11px]"
                      >
                        <Trash2 size={11.5} strokeWidth={1.75} />
                        <span>{deletingId === bm.id ? t('blend.deleting') : t('blend.delete')}</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </form>
        ) : (
          <form id="benchmark-import-form" onSubmit={handleImportPoints} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="import-benchmark-target"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('blend.target')}
              </label>
              <select
                id="import-benchmark-target"
                value={effectiveImportTargetId}
                onChange={(e) => setImportTargetId(e.target.value)}
                className="fv-select"
              >
                {baseBenchmarks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code} · {b.currency})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="import-points-textarea"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('blend.paste')}
                </label>
                <Badge tone={parsedImportPreview.valid.length > 0 ? 'ok' : 'neutral'}>
                  {t('blend.parsed', { total: parsedImportPreview.valid.length })}
                </Badge>
              </div>
              <textarea
                id="import-points-textarea"
                rows={7}
                value={pointsText}
                onChange={(e) => setPointsText(e.target.value)}
                placeholder={'2026-01-31,100.00\n2026-02-28,100.40\n2026-03-31,100.65'}
                className="fv-input !h-auto w-full py-2 font-mono text-[12px] leading-relaxed"
              />
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('blend.cpi')}
              </span>
            </div>

            {parsedImportPreview.invalidLines.length > 0 ? (
              <div
                className="rounded-[6px] border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <div className="font-medium">
                  {t('blend.skipped', { total: parsedImportPreview.invalidLines.length })}
                </div>
                <div className="mt-1 flex flex-col gap-0.5 font-mono text-[11px]">
                  {parsedImportPreview.invalidLines.slice(0, 3).map((item) => (
                    <span key={item.lineNo}>
                      {t('blend.error', { number: item.lineNo, reason: item.reason })}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </form>
        )}
      </div>
    </Dialog>
  )
}
