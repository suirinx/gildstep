import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { formatMoney, useLedgerText } from '@renderer/i18n'
import {
  CheckCircle2,
  FolderPlus,
  Layers,
  Plus,
  SlidersHorizontal,
  Tag
} from 'lucide-react'
import type {
  AssetRecord,
  TaxonomyDimensionRecord,
  TaxonomyKind,
  TaxonomyNodeRecord
} from '@shared/types/domain'
import { formatPercent } from '@shared/i18n/runtime'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedValue } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

const NODE_COLOR_SWATCHES = [
  '#D4B66A',
  '#86C09C',
  '#8EA6CF',
  '#B2A3D9',
  '#C88A78',
  '#A8A59B'
]

export function TaxonomyManagerPanel() {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const taxonomyOverview = useAppStore((s) => s.taxonomyOverview)
  const selectedDimensionId = useAppStore((s) => s.selectedTaxonomyDimensionId)
  const taxonomyBreakdown = useAppStore((s) => s.taxonomyBreakdown)
  const loadingTaxonomy = useAppStore((s) => s.loadingTaxonomy)
  const positions = useAppStore((s) => s.positions)
  const assets = useAppStore((s) => s.assets)
  const settings = useAppStore((s) => s.settings)
  const viewScope = useAppStore((s) => s.viewScope)
  const groupScopeKey = useAppStore((s) => s.groupScopeKey)
  const loadTaxonomies = useAppStore((s) => s.loadTaxonomies)
  const loadTaxonomyBreakdown = useAppStore((s) => s.loadTaxonomyBreakdown)
  const setSelectedTaxonomyDimensionId = useAppStore((s) => s.setSelectedTaxonomyDimensionId)
  const createTaxonomyDimension = useAppStore((s) => s.createTaxonomyDimension)
  const createTaxonomyNode = useAppStore((s) => s.createTaxonomyNode)
  const setAssetTaxonomyAssignments = useAppStore((s) => s.setAssetTaxonomyAssignments)
  const pushToast = useAppStore((s) => s.pushToast)

  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  // Create Dimension Dialog
  const [showDimDialog, setShowDimDialog] = useState(false)
  const [dimName, setDimName] = useState('')
  const [dimCode, setDimCode] = useState('')
  const [dimKind, setDimKind] = useState<TaxonomyKind>('allocation')
  const [dimDesc, setDimDesc] = useState('')
  const [savingDim, setSavingDim] = useState(false)

  // Create Node Dialog
  const [showNodeDialog, setShowNodeDialog] = useState(false)
  const [nodeName, setNodeName] = useState('')
  const [nodeCode, setNodeCode] = useState('')
  const [nodeParentId, setNodeParentId] = useState('')
  const [nodeColor, setNodeColor] = useState(NODE_COLOR_SWATCHES[0])
  const [savingNode, setSavingNode] = useState(false)

  // Assign / Split Weight Dialog
  const [assignAsset, setAssignAsset] = useState<AssetRecord | null>(null)
  const [draftWeightsPct, setDraftWeightsPct] = useState<Record<string, string>>({})
  const [draftFreeTagIds, setDraftFreeTagIds] = useState<Set<string>>(new Set())
  const [savingAssign, setSavingAssign] = useState(false)

  useEffect(() => {
    void loadTaxonomies()
  }, [loadTaxonomies, locale])

  const dimensions = taxonomyOverview?.dimensions ?? []
  const allNodes = taxonomyOverview?.nodes ?? []
  const allAssignments = taxonomyOverview?.assignments ?? []

  const activeDimension: TaxonomyDimensionRecord | null = useMemo(() => {
    if (dimensions.length === 0) return null
    return dimensions.find((d) => d.id === selectedDimensionId) ?? dimensions[0]
  }, [dimensions, selectedDimensionId])

  useEffect(() => {
    if (activeDimension) {
      void loadTaxonomyBreakdown({
        dimensionId: activeDimension.id,
        scope: viewScope,
        groupScopeKey
      })
    }
  }, [activeDimension?.id, groupScopeKey, loadTaxonomyBreakdown, locale, viewScope])

  const dimNodes = useMemo(
    () => (activeDimension ? allNodes.filter((n) => n.dimensionId === activeDimension.id) : []),
    [activeDimension, allNodes]
  )

  const parentNodeIds = useMemo(() => {
    const set = new Set<string>()
    for (const n of dimNodes) {
      if (n.parentId) set.add(n.parentId)
    }
    return set
  }, [dimNodes])

  const leafNodes = useMemo(
    () => dimNodes.filter((n) => !parentNodeIds.has(n.id)),
    [dimNodes, parentNodeIds]
  )

  const nodeMap = useMemo(() => new Map(dimNodes.map((n) => [n.id, n])), [dimNodes])

  const assignmentsByAsset = useMemo(() => {
    const map = new Map<string, Array<{ node: TaxonomyNodeRecord; weightBps: number }>>()
    if (!activeDimension) return map
    for (const asgn of allAssignments) {
      if (asgn.dimensionId !== activeDimension.id) continue
      const node = nodeMap.get(asgn.nodeId)
      if (!node) continue
      const list = map.get(asgn.assetId) ?? []
      list.push({ node, weightBps: asgn.weightBps })
      map.set(asgn.assetId, list)
    }
    return map
  }, [activeDimension, allAssignments, nodeMap])

  const assignableHoldings = useMemo(() => {
    if (positions.length > 0) {
      return positions.map((p) => ({
        asset: p.asset,
        marketValueBaseMinor: p.marketValueBaseMinor
      }))
    }
    return assets.map((a) => ({ asset: a, marketValueBaseMinor: null as number | null }))
  }, [assets, positions])

  const openAssignDialog = (asset: AssetRecord) => {
    if (!activeDimension) return
    setAssignAsset(asset)
    const existing = assignmentsByAsset.get(asset.id) ?? []
    if (activeDimension.kind === 'free_tag') {
      setDraftFreeTagIds(new Set(existing.map((e) => e.node.id)))
      setDraftWeightsPct({})
    } else {
      const next: Record<string, string> = {}
      for (const n of leafNodes) {
        const hit = existing.find((e) => e.node.id === n.id)
        next[n.id] = hit ? (hit.weightBps / 100).toFixed(0) : ''
      }
      setDraftWeightsPct(next)
      setDraftFreeTagIds(new Set())
    }
  }

  const draftAllocationSumBps = useMemo(() => {
    let sum = 0
    for (const raw of Object.values(draftWeightsPct)) {
      const num = Number.parseFloat(raw)
      if (Number.isFinite(num) && num > 0) {
        sum += Math.round(num * 100)
      }
    }
    return sum
  }, [draftWeightsPct])

  const draftUnclassifiedBps = Math.max(0, 10_000 - draftAllocationSumBps)
  const draftOverAllocated = draftAllocationSumBps > 10_000

  const handleSaveAssignments = async (e: FormEvent) => {
    e.preventDefault()
    if (!assignAsset || !activeDimension || savingAssign) return

    let assignments: Array<{ nodeId: string; weightBps: number }> = []
    if (activeDimension.kind === 'free_tag') {
      assignments = Array.from(draftFreeTagIds).map((nodeId) => ({
        nodeId,
        weightBps: 10_000
      }))
    } else {
      if (draftOverAllocated) {
        pushToast({ tone: 'warn', title: t('classification.limit') })
        return
      }
      for (const [nodeId, raw] of Object.entries(draftWeightsPct)) {
        const num = Number.parseFloat(raw)
        if (Number.isFinite(num) && num > 0) {
          assignments.push({ nodeId, weightBps: Math.round(num * 100) })
        }
      }
    }

    setSavingAssign(true)
    const res = await setAssetTaxonomyAssignments({
      assetId: assignAsset.id,
      dimensionId: activeDimension.id,
      assignments
    })
    setSavingAssign(false)

    if (res && res.ok) {
      setAssignAsset(null)
      pushToast({ tone: 'ok', title: t('classification.saved', { name: ledgerText(assignAsset.name) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('classification.saveError'), description: res.message })
    }
  }

  const handleCreateDimension = async (e: FormEvent) => {
    e.preventDefault()
    if (savingDim || !dimName.trim()) return
    const safeCode =
      dimCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') ||
      `dim_${Date.now().toString(36)}`
    setSavingDim(true)
    const res = await createTaxonomyDimension({
      code: safeCode,
      name: dimName.trim(),
      kind: dimKind,
      description: dimDesc.trim() || null
    })
    setSavingDim(false)
    if (res && res.ok) {
      setShowDimDialog(false)
      setDimName('')
      setDimCode('')
      setDimDesc('')
      pushToast({ tone: 'ok', title: t('classification.created', { name: ledgerText(res.data.name) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('classification.createError'), description: res.message })
    }
  }

  const handleCreateNode = async (e: FormEvent) => {
    e.preventDefault()
    if (savingNode || !activeDimension || !nodeName.trim()) return
    const safeCode =
      nodeCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') ||
      `node_${Date.now().toString(36)}`
    setSavingNode(true)
    const res = await createTaxonomyNode({
      dimensionId: activeDimension.id,
      parentId: nodeParentId || null,
      code: safeCode,
      name: nodeName.trim(),
      color: nodeColor
    })
    setSavingNode(false)
    if (res && res.ok) {
      setShowNodeDialog(false)
      setNodeName('')
      setNodeCode('')
      setNodeParentId('')
      pushToast({ tone: 'ok', title: t('classification.nodeCreated', { dimension: ledgerText(activeDimension.name), name: ledgerText(res.data.name) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('classification.nodeError'), description: res.message })
    }
  }

  const spectrumNodes = useMemo(
    () => (taxonomyBreakdown?.nodes ?? []).filter((n) => n.isLeaf && n.weightBps > 0),
    [taxonomyBreakdown]
  )

  return (
    <div className="flex flex-col gap-4">
      {/* Dimension Switcher Toolbar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="fv-segmented flex-wrap">
          {dimensions.map((dim) => {
            const active = activeDimension?.id === dim.id
            return (
              <button
                key={dim.id}
                type="button"
                data-active={active ? 'true' : 'false'}
                onClick={() => setSelectedTaxonomyDimensionId(dim.id)}
                className="fv-segmented-btn"
              >
                {dim.kind === 'free_tag' ? (
                  <Tag size={12} strokeWidth={1.8} style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }} />
                ) : (
                  <Layers size={12} strokeWidth={1.8} style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }} />
                )}
                <span>{ledgerText(dim.name)}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!activeDimension}
            onClick={() => setShowNodeDialog(true)}
            className="fv-btn !h-7 !text-[12px]"
          >
            <Plus size={12.5} strokeWidth={1.85} />
            <span>{t('classification.addNode')}</span>
          </button>
          <button
            type="button"
            onClick={() => setShowDimDialog(true)}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            <FolderPlus size={12.5} strokeWidth={1.85} />
            <span>{t('classification.addDimension')}</span>
          </button>
        </div>
      </section>

      {/* Conserved Breakdown Spectrum & Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {activeDimension ? t('classification.title', { dimension: ledgerText(activeDimension.name) }) : t('classification.overview')}
            </h2>
            {taxonomyBreakdown ? (
              taxonomyBreakdown.kind === 'allocation' ? (
                <Badge tone={taxonomyBreakdown.conservationDeltaMinor === 0 ? 'ok' : 'warn'}>
                  <CheckCircle2 size={11} />
                  {taxonomyBreakdown.conservationDeltaMinor === 0
                    ? t('classification.balanced')
                    : t('classification.delta', { amount: taxonomyBreakdown.conservationDeltaMinor })}
                </Badge>
              ) : (
                <Badge tone="neutral">{t('classification.freeTags')}</Badge>
              )
            ) : null}
          </div>
          {taxonomyBreakdown ? (
            <div className="text-[12px] font-mono-num" style={{ color: 'var(--ink-secondary)' }}>
              {t('classification.total')}
              <strong className="ml-1" style={{ color: 'var(--ink-primary)' }}>
                <MaskedValue
                  value={formatMoney(taxonomyBreakdown.totalAssetsBaseMinor, baseCurrency)}
                />
              </strong>
            </div>
          ) : null}
        </div>

        <div className="flex flex-col gap-4 p-4">
          {activeDimension?.description ? (
            <p className="m-0 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {ledgerText(activeDimension.description)}
            </p>
          ) : null}

          {/* Horizontal Spectrum Bar (Allocation Dimensions) */}
          {taxonomyBreakdown && taxonomyBreakdown.kind === 'allocation' && spectrumNodes.length > 0 ? (
            <div
              className="flex h-3 w-full overflow-hidden rounded-[4px] border"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
              role="img"
              aria-label={t('classification.chart')}
            >
              {spectrumNodes.map((n) => (
                <div
                  key={n.nodeId}
                  style={{
                    width: `${(n.weightBps / 100).toFixed(2)}%`,
                    backgroundColor: n.color
                  }}
                  title={`${ledgerText(n.name)}: ${formatPercent(locale, n.weightBps / 10000)}`}
                />
              ))}
            </div>
          ) : null}

          {loadingTaxonomy && !taxonomyBreakdown ? (
            <div className="py-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
              {t('classification.loading')}
            </div>
          ) : !taxonomyBreakdown || taxonomyBreakdown.nodes.length === 0 ? (
            <EmptyState
              compact
              icon={<Layers size={18} strokeWidth={1.75} />}
              title={t('classification.empty')}
              description={t('classification.emptyHint')}
            />
          ) : (
            <div className="overflow-x-auto rounded-[6px] border" style={{ borderColor: 'var(--border-hairline)' }}>
              <table className="w-full border-collapse text-[12.5px] tabular-nums">
                <thead>
                  <tr
                    className="border-b"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <th className="px-3.5 py-2 text-left font-medium">{t('classification.node')}</th>
                    <th className="px-3 py-2 text-left font-medium">{t('classification.level')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('classification.assets')}</th>
                    <th className="px-3 py-2 text-right font-medium">{t('classification.value', { currency: baseCurrency })}</th>
                    <th className="px-3.5 py-2 text-right font-medium">{t('classification.weight')}</th>
                  </tr>
                </thead>
                <tbody>
                  {taxonomyBreakdown.nodes.map((node) => (
                    <tr key={node.nodeId} className="fv-table-row">
                      <td className="px-3.5 py-2">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: node.color }}
                          />
                          <span
                            className={node.isLeaf ? 'font-medium' : 'font-semibold'}
                            style={{
                              color: node.isUnclassified
                                ? 'var(--ink-muted)'
                                : 'var(--ink-primary)'
                            }}
                          >
                            {node.parentId ? `└ ${ledgerText(node.name)}` : ledgerText(node.name)}
                          </span>
                          {node.isUnclassified ? <Badge tone="neutral">{t('classification.remaining')}</Badge> : null}
                        </div>
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={node.isLeaf ? 'neutral' : 'accent'}>
                          {node.isLeaf ? t('classification.leaf') : t('classification.subtotal')}
                        </Badge>
                      </td>
                      <td className="px-3 py-2 text-right font-mono-num">{node.assetCount}</td>
                      <td className="px-3 py-2 text-right font-mono-num font-medium whitespace-nowrap">
                        <MaskedValue value={formatMoney(node.valueBaseMinor, baseCurrency)} />
                      </td>
                      <td className="px-3.5 py-2 text-right font-mono-num font-semibold whitespace-nowrap">
                        {formatPercent(locale, node.weightBps / 10000)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Holdings Assignment Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('classification.assignHint')}
          </h2>
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('classification.remainderHint')}
          </span>
        </div>

        {assignableHoldings.length === 0 ? (
          <div className="px-4 py-6 text-center text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('classification.noHoldings')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px] tabular-nums">
              <thead>
                <tr
                  className="border-b"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  <th className="px-4 py-2 text-left font-medium">{t('classification.asset')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('classification.currentValue', { currency: baseCurrency })}</th>
                  <th className="px-3 py-2 text-left font-medium">
                    {t('classification.assignment', { dimension: ledgerText(activeDimension?.name ?? '--') })}
                  </th>
                  <th className="px-4 py-2 text-right font-medium">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {assignableHoldings.map(({ asset, marketValueBaseMinor }) => {
                  const assigned = assignmentsByAsset.get(asset.id) ?? []
                  const totalAssignedBps = assigned.reduce((acc, a) => acc + a.weightBps, 0)
                  const remainderBps =
                    activeDimension?.kind === 'allocation'
                      ? Math.max(0, 10_000 - totalAssignedBps)
                      : 0

                  return (
                    <tr
                      key={asset.id}
                      onClick={() => openAssignDialog(asset)}
                      className="fv-table-row cursor-pointer"
                    >
                      <td className="px-4 py-2.5">
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {ledgerText(asset.name)}
                        </div>
                        <div className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {asset.symbol} · {asset.currency}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        {marketValueBaseMinor !== null ? (
                          <MaskedValue value={formatMoney(marketValueBaseMinor, baseCurrency)} />
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>--</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {assigned.map((entry) => (
                            <span
                              key={entry.node.id}
                              className="inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[11.5px]"
                              style={{
                                backgroundColor: 'var(--bg-surface)',
                                borderColor: 'var(--border-hairline)',
                                color: 'var(--ink-primary)'
                              }}
                            >
                              <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: entry.node.color }}
                              />
                              <span>{ledgerText(entry.node.name)}</span>
                              {activeDimension?.kind === 'allocation' ? (
                                <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                                  {formatPercent(locale, entry.weightBps / 10000, 0)}
                                </span>
                              ) : null}
                            </span>
                          ))}
                          {activeDimension?.kind === 'allocation' && remainderBps > 0 ? (
                            <Badge tone="neutral">
                              {t('classification.unclassified', { percent: formatPercent(locale, remainderBps / 10000, 0) })}
                            </Badge>
                          ) : null}
                          {activeDimension?.kind === 'free_tag' && assigned.length === 0 ? (
                            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('classification.untagged')}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td
                        className="px-4 py-2.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => openAssignDialog(asset)}
                          className="fv-btn !h-6 !px-2 !text-[11.5px]"
                        >
                          <SlidersHorizontal size={11.5} strokeWidth={1.75} />
                          <span>{t('classification.assign')}</span>
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Dialog: Assign / Split Weights */}
      <Dialog
        open={assignAsset !== null}
        onClose={() => setAssignAsset(null)}
        title={
          assignAsset && activeDimension
            ? t('classification.assignTitle', { name: ledgerText(assignAsset.name), dimension: ledgerText(activeDimension.name) })
            : t('classification.assignDefault')
        }
        description={
          activeDimension?.kind === 'free_tag'
            ? t('classification.tagHint')
            : t('classification.splitHint')
        }
        widthClass="max-w-[500px]"
        footer={
          <>
            <button type="button" onClick={() => setAssignAsset(null)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="assign-taxonomy-form"
              disabled={savingAssign || (activeDimension?.kind === 'allocation' && draftOverAllocated)}
              className="fv-btn fv-btn-primary"
            >
              {savingAssign ? t('saving') : t('classification.save')}
            </button>
          </>
        }
      >
        <form
          id="assign-taxonomy-form"
          onSubmit={(e) => void handleSaveAssignments(e)}
          className="flex flex-col gap-3"
        >
          {activeDimension?.kind === 'allocation' ? (
            <>
              <div
                className="flex items-center justify-between rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: draftOverAllocated
                    ? 'var(--status-danger-soft)'
                    : 'var(--bg-subtle)',
                  borderColor: draftOverAllocated
                    ? 'var(--status-danger-border)'
                    : 'var(--border-hairline)'
                }}
              >
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {t('classification.assigned')}
                  <strong
                    className="ml-1 font-mono-num"
                    style={{
                      color: draftOverAllocated ? 'var(--status-danger)' : 'var(--ink-primary)'
                    }}
                  >
                    {formatPercent(locale, draftAllocationSumBps / 10000)}
                  </strong>
                </span>
                {draftOverAllocated ? (
                  <Badge tone="danger">{t('classification.over')}</Badge>
                ) : (
                  <Badge tone={draftUnclassifiedBps === 0 ? 'ok' : 'neutral'}>
                    {t('classification.unclassified', { percent: formatPercent(locale, draftUnclassifiedBps / 10000) })}
                  </Badge>
                )}
              </div>

              <div className="flex flex-col gap-2">
                {leafNodes.map((node) => (
                  <div
                    key={node.id}
                    className="flex items-center justify-between gap-3 rounded-[6px] border px-3 py-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div className="flex items-center gap-2 text-[12.5px]">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: node.color }}
                      />
                      <span className="font-medium">{ledgerText(node.name)}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const cleared: Record<string, string> = {}
                          for (const n of leafNodes) cleared[n.id] = n.id === node.id ? '100' : ''
                          setDraftWeightsPct(cleared)
                        }}
                        className="fv-btn fv-btn-ghost !h-6 !px-1.5 !text-[11px]"
                      >
                        100%
                      </button>
                      <input
                        type="number"
                        aria-label={t('classification.percent', { name: ledgerText(node.name) })}
                        min={0}
                        max={100}
                        step={1}
                        value={draftWeightsPct[node.id] ?? ''}
                        onChange={(e) =>
                          setDraftWeightsPct((prev) => ({ ...prev, [node.id]: e.target.value }))
                        }
                        placeholder="0"
                        className="fv-input !h-7 w-[74px] !px-2 text-right font-mono-num text-[12px]"
                      />
                      <span className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                        %
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="flex flex-col gap-2">
              {leafNodes.map((node) => {
                const checked = draftFreeTagIds.has(node.id)
                return (
                  <label
                    key={node.id}
                    className="flex cursor-pointer items-center justify-between rounded-[6px] border px-3 py-2 text-[12.5px]"
                    style={{
                      backgroundColor: checked ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      borderColor: checked ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: node.color }}
                      />
                      <span className="font-medium">{ledgerText(node.name)}</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setDraftFreeTagIds((prev) => {
                          const next = new Set(prev)
                          if (e.target.checked) next.add(node.id)
                          else next.delete(node.id)
                          return next
                        })
                      }}
                    />
                  </label>
                )
              })}
            </div>
          )}
        </form>
      </Dialog>

      {/* Dialog: Create Dimension */}
      <Dialog
        open={showDimDialog}
        onClose={() => setShowDimDialog(false)}
        title={t('classification.dimensionTitle')}
        description={t('classification.dimensionHint')}
        widthClass="max-w-[460px]"
        footer={
          <>
            <button type="button" onClick={() => setShowDimDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="create-dimension-form"
              disabled={savingDim}
              className="fv-btn fv-btn-primary"
            >
              {savingDim ? t('creating') : t('classification.createDimension')}
            </button>
          </>
        }
      >
        <form
          id="create-dimension-form"
          onSubmit={(e) => void handleCreateDimension(e)}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor="dim-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('classification.dimensionName')}
            </label>
            <input
              id="dim-name"
              type="text"
              value={dimName}
              onChange={(e) => setDimName(e.target.value)}
              placeholder={t('classification.nameExample')}
              className="fv-input"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="dim-code" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('classification.code')}
              </label>
              <input
                id="dim-code"
                type="text"
                value={dimCode}
                onChange={(e) => setDimCode(e.target.value)}
                placeholder={t('classification.codeExample')}
                className="fv-input font-mono-num"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="dim-kind" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('classification.type')}
              </label>
              <select
                id="dim-kind"
                value={dimKind}
                onChange={(e) => setDimKind(e.target.value as TaxonomyKind)}
                className="fv-select"
              >
                <option value="allocation">{t('classification.allocation')}</option>
                <option value="free_tag">{t('classification.tags')}</option>
              </select>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="dim-desc" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('classification.description')}
            </label>
            <input
              id="dim-desc"
              type="text"
              value={dimDesc}
              onChange={(e) => setDimDesc(e.target.value)}
              placeholder={t('classification.descriptionExample')}
              className="fv-input"
            />
          </div>
        </form>
      </Dialog>

      {/* Dialog: Create Node */}
      <Dialog
        open={showNodeDialog}
        onClose={() => setShowNodeDialog(false)}
        title={t('classification.nodeTitle', { dimension: ledgerText(activeDimension?.name ?? '') })}
        widthClass="max-w-[460px]"
        footer={
          <>
            <button type="button" onClick={() => setShowNodeDialog(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="create-node-form"
              disabled={savingNode}
              className="fv-btn fv-btn-primary"
            >
              {savingNode ? t('creating') : t('classification.createNode')}
            </button>
          </>
        }
      >
        <form
          id="create-node-form"
          onSubmit={(e) => void handleCreateNode(e)}
          className="flex flex-col gap-3"
        >
          <div className="flex flex-col gap-1">
            <label htmlFor="node-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('classification.nodeName')}
            </label>
            <input
              id="node-name"
              type="text"
              value={nodeName}
              onChange={(e) => setNodeName(e.target.value)}
              placeholder={t('classification.nodeExample')}
              className="fv-input"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="node-code" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('classification.code')}
              </label>
              <input
                id="node-code"
                type="text"
                value={nodeCode}
                onChange={(e) => setNodeCode(e.target.value)}
                placeholder={t('classification.nodeCodeExample')}
                className="fv-input font-mono-num"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="node-parent" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('classification.parent')}
              </label>
              <select
                id="node-parent"
                value={nodeParentId}
                onChange={(e) => setNodeParentId(e.target.value)}
                className="fv-select"
              >
                <option value="">{t('classification.top')}</option>
                {dimNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {ledgerText(n.name)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('classification.color')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {NODE_COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-label={t('classification.chooseColor', { color: swatch })}
                  onClick={() => setNodeColor(swatch)}
                  className="h-6 w-6 rounded-[4px] border"
                  style={{
                    backgroundColor: swatch,
                    borderColor: nodeColor === swatch ? 'var(--ink-primary)' : 'transparent',
                    boxShadow:
                      nodeColor === swatch ? '0 0 0 2px var(--accent-ring)' : 'none'
                  }}
                />
              ))}
            </div>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
