import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Plus, RefreshCw, Tag, Trash2 } from 'lucide-react'
import type { ViewScope } from '@shared/types/domain'
import type { StrategyTagDefinition, StrategyTagsOverviewResult } from '@shared/types/v14Contracts'
import { formatMoney } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

export interface StrategyTagsPanelProps {
  viewScope: ViewScope
  groupScopeKey: string
}

const COLOR_SWATCHES = ['#0F766E', '#6366F1', '#2563EB', '#D97706', '#0EA5E9', '#DC2626', '#7C3AED']

function parseAssetTags(metadataJson: string | null | undefined): {
  strategyTags: string[]
  goalBucket: string | null
} {
  if (!metadataJson) return { strategyTags: [], goalBucket: null }
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>
    const tags = Array.isArray(parsed.strategyTags)
      ? parsed.strategyTags.filter((v): v is string => typeof v === 'string')
      : []
    const goalBucket = typeof parsed.goalBucket === 'string' && parsed.goalBucket ? parsed.goalBucket : null
    return { strategyTags: tags, goalBucket }
  } catch {
    return { strategyTags: [], goalBucket: null }
  }
}

export function StrategyTagsPanel({ viewScope, groupScopeKey }: StrategyTagsPanelProps) {
  const { t } = useTranslation('v14')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const positions = useAppStore((s) => s.positions)
  const loadHoldingsData = useAppStore((s) => s.loadHoldingsData)
  const pushToast = useAppStore((s) => s.pushToast)

  const [overview, setOverview] = useState<StrategyTagsOverviewResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedTagFilter, setSelectedTagFilter] = useState<string>('ALL')
  const [savingAssetId, setSavingAssetId] = useState<string | null>(null)

  // New custom tag form
  const [nameZh, setNameZh] = useState('')
  const [nameEn, setNameEn] = useState('')
  const [newKind, setNewKind] = useState<'strategy' | 'goal_bucket'>('strategy')
  const [newColor, setNewColor] = useState(COLOR_SWATCHES[0])
  const [creating, setCreating] = useState(false)

  const loadTags = useCallback(async () => {
    const api = window.folioApi
    if (!api || typeof api.listStrategyTags !== 'function') return
    setLoading(true)
    try {
      const res = await api.listStrategyTags({ scope: viewScope, groupScopeKey })
      if (res.ok) setOverview(res.data)
    } finally {
      setLoading(false)
    }
  }, [groupScopeKey, viewScope])

  useEffect(() => {
    void loadTags()
  }, [loadTags])

  const openPositions = useMemo(
    () => positions.filter((p) => p.quantityScaled > 0 && p.asset.assetClass !== 'liability'),
    [positions]
  )

  const [draftAssignments, setDraftAssignments] = useState<
    Record<string, { strategyTags: string[]; goalBucket: string | null }>
  >({})

  useEffect(() => {
    const next: Record<string, { strategyTags: string[]; goalBucket: string | null }> = {}
    for (const pos of openPositions) {
      next[pos.assetId] = parseAssetTags(pos.asset.metadataJson)
    }
    setDraftAssignments(next)
  }, [openPositions])

  const definitions: StrategyTagDefinition[] = overview?.definitions ?? []
  const goalDefinitions = definitions.filter((d) => d.kind === 'goal_bucket')
  const strategyDefinitions = definitions.filter((d) => d.kind === 'strategy')

  const filteredPositions = useMemo(() => {
    if (selectedTagFilter === 'ALL') return openPositions
    return openPositions.filter((pos) => {
      const meta = draftAssignments[pos.assetId] ?? parseAssetTags(pos.asset.metadataJson)
      if (selectedTagFilter === '__UNTAGGED__') {
        return meta.strategyTags.length === 0 && !meta.goalBucket
      }
      return meta.strategyTags.includes(selectedTagFilter) || meta.goalBucket === selectedTagFilter
    })
  }, [draftAssignments, openPositions, selectedTagFilter])

  const handleToggleAssetTag = (assetId: string, tagId: string) => {
    setDraftAssignments((prev) => {
      const cur = prev[assetId] ?? { strategyTags: [], goalBucket: null }
      const exists = cur.strategyTags.includes(tagId)
      return {
        ...prev,
        [assetId]: {
          ...cur,
          strategyTags: exists
            ? cur.strategyTags.filter((id) => id !== tagId)
            : [...cur.strategyTags, tagId]
        }
      }
    })
  }

  const handleGoalChange = (assetId: string, goalBucket: string | null) => {
    setDraftAssignments((prev) => {
      const cur = prev[assetId] ?? { strategyTags: [], goalBucket: null }
      return {
        ...prev,
        [assetId]: { ...cur, goalBucket }
      }
    })
  }

  const handleSaveAssetTags = async (assetId: string) => {
    const api = window.folioApi
    if (!api || typeof api.setAssetStrategyTags !== 'function') return
    const draft = draftAssignments[assetId] ?? { strategyTags: [], goalBucket: null }
    setSavingAssetId(assetId)
    try {
      const res = await api.setAssetStrategyTags({
        assetId,
        strategyTags: draft.strategyTags,
        goalBucket: draft.goalBucket
      })
      if (res.ok) {
        pushToast({ tone: 'ok', title: t('strategyTags.savedToast') })
        await Promise.all([loadTags(), loadHoldingsData()])
      } else {
        pushToast({
          tone: 'danger',
          title: t('strategyTags.saveFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('strategyTags.saveFailedToast') })
    } finally {
      setSavingAssetId(null)
    }
  }

  const handleCreateCustomTag = async () => {
    const api = window.folioApi
    if (!api || typeof api.upsertCustomStrategyTag !== 'function') return
    const zh = nameZh.trim() || nameEn.trim()
    const en = nameEn.trim() || nameZh.trim()
    if (!zh || !en) return
    setCreating(true)
    try {
      const res = await api.upsertCustomStrategyTag({
        nameZh: zh,
        nameEn: en,
        kind: newKind,
        color: newColor
      })
      if (res.ok) {
        setNameZh('')
        setNameEn('')
        pushToast({ tone: 'ok', title: t('strategyTags.createdToast') })
        await loadTags()
      } else {
        pushToast({
          tone: 'danger',
          title: t('strategyTags.createFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('strategyTags.createFailedToast') })
    } finally {
      setCreating(false)
    }
  }

  const handleDeleteCustomTag = async (tagId: string) => {
    const api = window.folioApi
    if (!api || typeof api.deleteCustomStrategyTag !== 'function') return
    try {
      const res = await api.deleteCustomStrategyTag({ tagId })
      if (res.ok) {
        pushToast({ tone: 'ok', title: t('strategyTags.deletedToast') })
        if (selectedTagFilter === tagId) setSelectedTagFilter('ALL')
        await loadTags()
      } else {
        pushToast({
          tone: 'danger',
          title: t('strategyTags.deleteFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('strategyTags.deleteFailedToast') })
    }
  }

  const baseCurrency = overview?.baseCurrency ?? 'CNY'

  return (
    <section
      data-testid="v14-strategy-tags-panel"
      className="flex flex-col gap-4"
    >
      {/* Header & Summary Cards */}
      <div className="fv-panel p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Tag size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h2 className="m-0 text-[14.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('strategyTags.title')}
              </h2>
              <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('strategyTags.subtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void loadTags()}
            className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
          >
            <RefreshCw size={12} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
          </button>
        </div>

        {/* Grouped Breakdown Grid */}
        {overview ? (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {overview.summaries.map((item) => {
              const active = selectedTagFilter === item.tagId
              const def = definitions.find((d) => d.id === item.tagId)
              return (
                <div
                  key={item.tagId}
                  data-testid={`v14-strategy-bucket-${item.tagId}`}
                  className="flex flex-col justify-between gap-2 rounded-[8px] border p-3 transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    borderColor: active ? 'var(--accent)' : 'var(--border-hairline)'
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedTagFilter(active ? 'ALL' : item.tagId)}
                      className="flex min-w-0 items-center gap-2 text-left"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {item.label}
                      </span>
                    </button>

                    <div className="flex items-center gap-1.5">
                      <Badge tone="neutral">{(item.weightBps / 100).toFixed(1)}%</Badge>
                      {def && !def.isBuiltin ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteCustomTag(def.id)}
                          aria-label={t('strategyTags.deleteBtn')}
                          className="fv-icon-btn !h-6 !w-6"
                        >
                          <Trash2 size={11.5} strokeWidth={1.8} />
                        </button>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-baseline justify-between gap-2 text-[11.5px] tabular-nums">
                    <span style={{ color: 'var(--ink-muted)' }}>
                      {t('strategyTags.holdingCount', { count: item.holdingCount })}
                    </span>
                    <span className="font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      <MaskedValue value={formatMoney(item.marketValueBaseMinor, baseCurrency, { showSymbol: true })} />
                    </span>
                  </div>
                </div>
              )
            })}

            {overview.untaggedHoldingCount > 0 ? (
              <button
                type="button"
                onClick={() =>
                  setSelectedTagFilter(selectedTagFilter === '__UNTAGGED__' ? 'ALL' : '__UNTAGGED__')
                }
                className="flex flex-col justify-between gap-2 rounded-[8px] border border-dashed p-3 text-left"
                style={{
                  backgroundColor:
                    selectedTagFilter === '__UNTAGGED__' ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)'
                }}
              >
                <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                  {t('strategyTags.untaggedLabel')}
                </span>
                <div className="flex w-full items-baseline justify-between text-[11.5px] tabular-nums">
                  <span style={{ color: 'var(--ink-muted)' }}>
                    {t('strategyTags.holdingCount', { count: overview.untaggedHoldingCount })}
                  </span>
                  <span className="font-mono">
                    <MaskedValue
                      value={formatMoney(overview.untaggedMarketValueBaseMinor, baseCurrency, {
                        showSymbol: true
                      })}
                    />
                  </span>
                </div>
              </button>
            ) : null}
          </div>
        ) : null}

        {/* Create Custom Tag Row */}
        <div
          className="space-y-2 rounded-[8px] border p-3"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('strategyTags.createTitle')}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              data-testid="v14-custom-tag-zh-input"
              value={nameZh}
              onChange={(e) => setNameZh(e.target.value)}
              placeholder={t('strategyTags.nameZhPlaceholder')}
              className="fv-input !h-8 min-w-[160px] flex-1 !text-[12px]"
            />
            <input
              type="text"
              data-testid="v14-custom-tag-en-input"
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              placeholder={t('strategyTags.nameEnPlaceholder')}
              className="fv-input !h-8 min-w-[160px] flex-1 !text-[12px]"
            />
            <select
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as 'strategy' | 'goal_bucket')}
              className="fv-select !h-8 !text-[12px]"
            >
              <option value="strategy">{t('strategyTags.kindStrategy')}</option>
              <option value="goal_bucket">{t('strategyTags.kindGoal')}</option>
            </select>
            <div className="flex items-center gap-1">
              {COLOR_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setNewColor(c)}
                  className="h-5 w-5 rounded-full border"
                  style={{
                    backgroundColor: c,
                    borderColor: newColor === c ? 'var(--ink-primary)' : 'transparent'
                  }}
                />
              ))}
            </div>
            <button
              type="button"
              data-testid="v14-create-custom-tag-btn"
              disabled={creating || (!nameZh.trim() && !nameEn.trim())}
              onClick={() => void handleCreateCustomTag()}
              className="fv-btn fv-btn-primary !h-8 !px-3 !text-[12px]"
            >
              <Plus size={12.5} strokeWidth={2} />
              <span>{t('strategyTags.createBtn')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Per-Holding Assignment Table */}
      <div className="fv-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('strategyTags.assignHeading')}
          </h3>
          {selectedTagFilter !== 'ALL' ? (
            <button
              type="button"
              onClick={() => setSelectedTagFilter('ALL')}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              {t('strategyTags.filterAll')}
            </button>
          ) : null}
        </div>

        {filteredPositions.length === 0 ? (
          <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
            {t('strategyTags.emptyHoldings')}
          </p>
        ) : (
          <div className="space-y-2">
            {filteredPositions.map((pos) => {
              const draft = draftAssignments[pos.assetId] ?? { strategyTags: [], goalBucket: null }
              return (
                <div
                  key={pos.assetId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-3 py-2.5"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="min-w-[140px]">
                    <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {pos.asset.symbol}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {pos.asset.name}
                    </div>
                  </div>

                  <div className="flex flex-1 flex-wrap items-center gap-1.5">
                    {strategyDefinitions.map((tag) => {
                      const active = draft.strategyTags.includes(tag.id)
                      const label = locale === 'en' ? tag.nameEn : tag.nameZh
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleToggleAssetTag(pos.assetId, tag.id)}
                          className="inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                            borderColor: active ? tag.color : 'var(--border-hairline)',
                            color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                          }}
                        >
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tag.color }} />
                          <span>{label}</span>
                        </button>
                      )
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={t('strategyTags.goalBucketLabel')}
                      value={draft.goalBucket ?? ''}
                      onChange={(e) => handleGoalChange(pos.assetId, e.target.value || null)}
                      className="fv-select !h-7 !text-[11.5px]"
                    >
                      <option value="">{t('strategyTags.noGoalBucket')}</option>
                      {goalDefinitions.map((g) => (
                        <option key={g.id} value={g.id}>
                          {locale === 'en' ? g.nameEn : g.nameZh}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      disabled={savingAssetId === pos.assetId}
                      onClick={() => void handleSaveAssetTags(pos.assetId)}
                      className="fv-btn fv-btn-primary !h-7 !px-2.5 !text-[11.5px]"
                    >
                      <Check size={12} strokeWidth={2} />
                      <span>{t('strategyTags.saveAssignBtn')}</span>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}
