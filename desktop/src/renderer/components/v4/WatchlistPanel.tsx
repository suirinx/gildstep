import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useLedgerText, useSystemText } from '@renderer/i18n'
import { normalizeLocale } from '@shared/i18n/runtime'
import {
  getAssetClassLabels,
  getMarketLabels,
  getWatchlistChangeLabel
} from '@shared/engine/riskExposure'
import {
  matchesPinyinQuery,
  searchQuickAddInstruments,
  type OfflineQuickAddInstrument
} from '@shared/engine/pinyinSearch'
import {
  ArrowDownRight,
  Bookmark,
  Bot,
  Edit3,
  Plus,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2
} from 'lucide-react'
import {
  ASSET_CLASSES,
  CURRENCIES,
  MARKETS,
  PRICE_UNITS,
  type AssetClass,
  type CurrencyCode,
  type Market,
  type PriceUnit,
  type WatchlistActionSeverity,
  type WatchlistItemRecord,
  type WatchlistNextActionItem,
  type WatchlistTriggerStatus
} from '@shared/types/domain'
import {
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromScaledPrice,
  toScaledPrice
} from '@shared/engine/money'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'
import { useAppStore } from '../../stores/useAppStore'

const NEXT_ACTION_SEVERITY_TONE: Record<WatchlistActionSeverity, BadgeTone> = {
  opportunity: 'ok',
  caution: 'warn',
  info: 'accent',
  unavailable: 'neutral'
}

function formatScaledPrice(priceScaled: number | null, currency: CurrencyCode): string {
  if (priceScaled === null) return '--'
  return `${currency} ${fromScaledPrice(priceScaled, 2)}`
}

export function WatchlistPanel() {
  const { t, i18n } = useTranslation('intel')
  const locale = normalizeLocale(i18n.language)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const marketLabels = useMemo(() => getMarketLabels(locale), [locale])
  const classLabels = useMemo(() => getAssetClassLabels(locale), [locale])
  const priceUnits: Record<PriceUnit, string> = {
    share: t('perShare'),
    unit_nav: t('perNav'),
    gram: t('perGram'),
    oz: t('perOz'),
    coin: t('perCoin'),
    fiat: t('perFiat')
  }
  const triggerMeta: Record<WatchlistTriggerStatus, { label: string; tone: BadgeTone }> = {
    target_hit: { label: t('targetHit'), tone: 'ok' },
    drawdown_hit: { label: t('drawdownHit'), tone: 'accent' },
    watching: { label: t('watching'), tone: 'neutral' }
  }

  const watchlistItems = useAppStore((s) => s.watchlistItems)
  const watchlistNextActions = useAppStore((s) => s.watchlistNextActions)
  const loadingWatchlist = useAppStore((s) => s.loadingWatchlist)
  const refreshingWatchlist = useAppStore((s) => s.refreshingWatchlist)
  const assets = useAppStore((s) => s.assets)
  const loadWatchlist = useAppStore((s) => s.loadWatchlist)
  const loadWatchlistNextActions = useAppStore((s) => s.loadWatchlistNextActions)
  const addWatchlistItem = useAppStore((s) => s.addWatchlistItem)
  const updateWatchlistItem = useAppStore((s) => s.updateWatchlistItem)
  const removeWatchlistItem = useAppStore((s) => s.removeWatchlistItem)
  const refreshWatchlistQuotes = useAppStore((s) => s.refreshWatchlistQuotes)
  const openTransactionWithPrefill = useAppStore((s) => s.openTransactionWithPrefill)
  const openAgentWorkbenchForSymbol = useAppStore((s) => s.openAgentWorkbenchForSymbol)
  const pushToast = useAppStore((s) => s.pushToast)

  const [searchText, setSearchText] = useState('')
  const [triggerFilter, setTriggerFilter] = useState<'all' | 'triggered' | 'watching'>('all')
  const [removingId, setRemovingId] = useState<string | null>(null)

  // Add / Edit Dialog state
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingItem, setEditingItem] = useState<WatchlistItemRecord | null>(null)
  const [symbol, setSymbol] = useState('')
  const [name, setName] = useState('')
  const [market, setMarket] = useState<Market>('US')
  const [assetClass, setAssetClass] = useState<AssetClass>('equity_us')
  const [currency, setCurrency] = useState<CurrencyCode>('USD')
  const [priceUnit, setPriceUnit] = useState<PriceUnit>('share')
  const [targetPriceStr, setTargetPriceStr] = useState('')
  const [high52wStr, setHigh52wStr] = useState('')
  const [drawdownPctStr, setDrawdownPctStr] = useState('')
  const [strategyTag, setStrategyTag] = useState('')
  const [thesisNote, setThesisNote] = useState('')
  const [createPriceAlert, setCreatePriceAlert] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    void loadWatchlist()
    void loadWatchlistNextActions()
  }, [loadWatchlist, loadWatchlistNextActions, locale])

  const nextActionByWatchlistId = useMemo(() => {
    const map = new Map<string, WatchlistNextActionItem>()
    for (const row of watchlistNextActions) {
      map.set(row.watchlistId, row)
    }
    return map
  }, [watchlistNextActions])

  const filteredItems = useMemo(() => {
    const q = searchText.trim()
    const qLower = q.toLowerCase()
    return watchlistItems.filter((item) => {
      if (triggerFilter === 'triggered' && item.triggerStatus === 'watching') return false
      if (triggerFilter === 'watching' && item.triggerStatus !== 'watching') return false
      if (q) {
        const fields = [
          item.symbol,
          item.name,
          ledgerText(item.name),
          item.strategyTag ?? '',
          item.strategyTag ? ledgerText(item.strategyTag) : '',
          item.thesisNote ?? '',
          item.thesisNote ? ledgerText(item.thesisNote) : ''
        ]
        const directMatch = fields.some((f) => f.toLowerCase().includes(qLower))
        const pinyinMatch = !directMatch && fields.some((f) => matchesPinyinQuery(f, q))
        if (!directMatch && !pinyinMatch) return false
      }
      return true
    })
  }, [ledgerText, searchText, triggerFilter, watchlistItems])

  const quickAddSuggestions = useMemo<OfflineQuickAddInstrument[]>(() => {
    if (editingItem) return []
    const q = (symbol.trim() || name.trim()).trim()
    if (!q) return []
    const seen = new Set<string>()
    const results: OfflineQuickAddInstrument[] = []

    for (const asset of assets) {
      if (asset.archived) continue
      const sym = asset.symbol.trim().toUpperCase()
      const key = `${asset.market}:${sym}`
      if (!sym || seen.has(key)) continue
      const displayName = ledgerText(asset.name)
      if (
        matchesPinyinQuery(sym, q) ||
        matchesPinyinQuery(asset.name, q) ||
        matchesPinyinQuery(displayName, q)
      ) {
        seen.add(key)
        results.push({
          symbol: sym,
          name: asset.name,
          nameEn: displayName,
          market: asset.market,
          currency: asset.currency,
          assetClass: asset.assetClass,
          priceUnit: asset.priceUnit
        })
        if (results.length >= 6) return results
      }
    }

    for (const entry of searchQuickAddInstruments(q, 6)) {
      const key = `${entry.market}:${entry.symbol}`
      if (seen.has(key)) continue
      seen.add(key)
      results.push(entry)
      if (results.length >= 6) break
    }
    return results
  }, [assets, editingItem, ledgerText, name, symbol])

  const applyQuickAddSuggestion = (item: OfflineQuickAddInstrument) => {
    setSymbol(item.symbol)
    setName(locale === 'en' ? item.nameEn : item.name)
    setMarket(item.market)
    setCurrency(item.currency)
    setAssetClass(item.assetClass)
    setPriceUnit(item.priceUnit)
  }

  const triggeredCount = useMemo(
    () => watchlistItems.filter((i) => i.triggerStatus !== 'watching').length,
    [watchlistItems]
  )

  const openAddDialog = () => {
    setEditingItem(null)
    setSymbol('')
    setName('')
    setMarket('US')
    setAssetClass('equity_us')
    setCurrency('USD')
    setPriceUnit('share')
    setTargetPriceStr('')
    setHigh52wStr('')
    setDrawdownPctStr('')
    setStrategyTag('')
    setThesisNote('')
    setCreatePriceAlert(false)
    setDialogOpen(true)
  }

  const openEditDialog = (item: WatchlistItemRecord) => {
    setEditingItem(item)
    setSymbol(item.symbol)
    setName(item.name)
    setMarket(item.market)
    setAssetClass(item.assetClass)
    setCurrency(item.currency)
    setPriceUnit(item.priceUnit)
    setTargetPriceStr(
      item.targetBuyPriceScaled !== null ? fromScaledPrice(item.targetBuyPriceScaled, 2) : ''
    )
    setHigh52wStr(
      item.high52wPriceScaled !== null ? fromScaledPrice(item.high52wPriceScaled, 2) : ''
    )
    setDrawdownPctStr(
      item.drawdownFromHighBps !== null ? (item.drawdownFromHighBps / 100).toFixed(1) : ''
    )
    setStrategyTag(item.strategyTag ?? '')
    setThesisNote(item.thesisNote ?? '')
    setCreatePriceAlert(false)
    setDialogOpen(true)
  }

  const handleSave = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    if (!symbol.trim() || !name.trim()) {
      pushToast({ tone: 'warn', title: t('watchRequired') })
      return
    }

    let targetBuyPriceScaled: number | null = null
    let high52wPriceScaled: number | null = null
    let drawdownFromHighBps: number | null = null
    try {
      if (targetPriceStr.trim()) {
        targetBuyPriceScaled = toScaledPrice(targetPriceStr)
        if (targetBuyPriceScaled <= 0) throw new Error('target')
      }
      if (high52wStr.trim()) {
        high52wPriceScaled = toScaledPrice(high52wStr)
        if (high52wPriceScaled <= 0) throw new Error('high')
      }
      if (drawdownPctStr.trim()) {
        const pct = Number.parseFloat(drawdownPctStr)
        if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) {
          pushToast({ tone: 'warn', title: t('drawdownError') })
          return
        }
        drawdownFromHighBps = Math.round(pct * 100)
      }
    } catch (err) {
      pushToast({
        tone: 'warn',
        title:
          err instanceof MoneyMathError
            ? formatMoneyErrorLocalized(err.code, t('priceField'), locale)
            : t('priceError')
      })
      return
    }

    setSaving(true)
    if (editingItem) {
      const res = await updateWatchlistItem({
        id: editingItem.id,
        name: name.trim(),
        targetBuyPriceScaled,
        high52wPriceScaled,
        drawdownFromHighBps,
        strategyTag: strategyTag.trim() || null,
        thesisNote: thesisNote.trim() || null
      })
      setSaving(false)
      if (res && res.ok) {
        setDialogOpen(false)
        pushToast({ tone: 'ok', title: t('watchUpdated', { name: ledgerText(name.trim()) }) })
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({ tone: 'danger', title: t('watchUpdateError'), description: res.message })
      }
      return
    }

    const res = await addWatchlistItem({
      market,
      symbol: symbol.trim().toUpperCase(),
      name: name.trim(),
      currency,
      priceUnit,
      assetClass,
      targetBuyPriceScaled,
      high52wPriceScaled,
      drawdownFromHighBps,
      strategyTag: strategyTag.trim() || null,
      thesisNote: thesisNote.trim() || null,
      createPriceAlert
    })
    setSaving(false)
    if (res && res.ok) {
      setDialogOpen(false)
      pushToast({ tone: 'ok', title: t('watchAdded', { name: ledgerText(name.trim()) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('watchAddError'), description: res.message })
    }
  }

  const handleRemove = async (item: WatchlistItemRecord) => {
    if (removingId) return
    setRemovingId(item.id)
    const res = await removeWatchlistItem(item.id)
    setRemovingId(null)
    if (res && res.ok && res.data.deleted) {
      pushToast({ tone: 'ok', title: t('watchRemoved', { name: ledgerText(item.name) }) })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'danger', title: t('watchRemoveError'), description: res.message })
    }
  }

  const handleRefreshQuotes = async () => {
    const res = await refreshWatchlistQuotes()
    if (res && res.ok) {
      void loadWatchlistNextActions()
      pushToast({
        tone: res.data.offlineMode ? 'warn' : 'ok',
        title: res.data.offlineMode
          ? t('watchOffline')
          : t('watchUpdatedQuotes', { total: res.data.updatedCount, triggers: res.data.triggeredCount })
      })
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      pushToast({ tone: 'warn', title: t('watchRefreshError'), description: res.message })
    }
  }

  const handleBuyAtTriggerPrice = (item: WatchlistItemRecord) => {
    const matchedAsset = assets.find(
      (a) => a.symbol.toUpperCase() === item.symbol.toUpperCase() && a.market === item.market
    )
    openTransactionWithPrefill({
      assetId: matchedAsset?.id,
      symbol: item.symbol,
      name: item.name,
      market: item.market,
      currency: item.currency,
      priceUnit: item.priceUnit,
      assetClass: item.assetClass,
      eventType: 'BUY',
      unitPriceScaled: item.latestPriceScaled ?? item.targetBuyPriceScaled,
      thesisNote: item.thesisNote,
      strategyTag: item.strategyTag
    })
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Scope Isolation Banner + Toolbar */}
      <section className="fv-panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">{t('watchScope')}</Badge>
          {triggeredCount > 0 ? (
            <Badge tone="ok">{t('triggerCount', { total: triggeredCount })}</Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <Search
              size={13.5}
              strokeWidth={1.75}
              className="pointer-events-none absolute left-2.5"
              style={{ color: 'var(--ink-muted)' }}
            />
            <input
              type="text"
              value={searchText}
              aria-label={t('watchSearch')}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={t('watchSearch')}
              className="fv-input !h-7 w-[220px] !pl-8 !text-[12px]"
            />
          </div>

          <div
            role="tablist"
            aria-label={t('watchFilter')}
            className="flex items-center rounded-[6px] border p-0.5"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            {(
              [
                { id: 'all', label: t('watchAll', { total: watchlistItems.length }) },
                { id: 'triggered', label: t('triggered', { total: triggeredCount }) },
                { id: 'watching', label: t('watching') }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={triggerFilter === tab.id}
                onClick={() => setTriggerFilter(tab.id)}
                className="rounded-[4px] px-2 py-0.5 text-[11.5px] font-medium transition-colors"
                style={{
                  backgroundColor: triggerFilter === tab.id ? 'var(--bg-surface)' : 'transparent',
                  color: triggerFilter === tab.id ? 'var(--ink-primary)' : 'var(--ink-secondary)'
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            disabled={refreshingWatchlist || loadingWatchlist}
            onClick={() => void handleRefreshQuotes()}
            className="fv-btn !h-7 !text-[12px]"
          >
            <RefreshCw
              size={12.5}
              strokeWidth={1.75}
              className={refreshingWatchlist ? 'fv-spin' : ''}
            />
            <span>{t('watchRefresh')}</span>
          </button>

          <button
            type="button"
            onClick={openAddDialog}
            className="fv-btn fv-btn-primary !h-7 !text-[12px]"
          >
            <Plus size={13} strokeWidth={2} />
            <span>{t('watchAdd')}</span>
          </button>
        </div>
      </section>

      {/* Watchlist Table */}
      <section className="fv-panel overflow-hidden">
        {filteredItems.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={<Bookmark size={18} strokeWidth={1.75} />}
              title={watchlistItems.length === 0 ? t('watchEmpty') : t('watchNoMatch')}
              description={t('watchHint')}
              action={
                watchlistItems.length === 0 ? (
                  <button type="button" onClick={openAddDialog} className="fv-btn fv-btn-primary">
                    <Plus size={13} strokeWidth={2} />
                    <span>{t('watchFirst')}</span>
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr
                  className="border-b text-[11.5px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="px-4 py-2">{t('watchSymbol')}</th>
                  <th className="px-3 py-2 text-right">{t('latestPrice')}</th>
                  <th className="px-3 py-2 text-right">{t('buyPrice')}</th>
                  <th className="px-3 py-2 text-right">{t('highDrawdown')}</th>
                  <th className="px-3 py-2">{t('entryStatus')}</th>
                  <th className="px-3 py-2">{t('nextAction')}</th>
                  <th className="px-3 py-2">{t('thesis')}</th>
                  <th className="px-4 py-2 text-right">{t('watchActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {filteredItems.map((item) => {
                  const meta = triggerMeta[item.triggerStatus]
                  const drawdownFromHighPct =
                    item.high52wPriceScaled &&
                    item.high52wPriceScaled > 0 &&
                    item.latestPriceScaled !== null
                      ? ((item.high52wPriceScaled - item.latestPriceScaled) /
                          item.high52wPriceScaled) *
                        100
                      : null

                  return (
                    <tr key={item.id} className="transition-colors hover:bg-[var(--bg-subtle)]">
                      <td className="px-4 py-2.5">
                        <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {ledgerText(item.name)}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                            {item.symbol}
                          </span>
                          <Badge tone="neutral">{marketLabels[item.market]}</Badge>
                          <Badge tone="neutral">{item.currency}</Badge>
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <div className="font-semibold">
                          <MaskedValue
                            value={formatScaledPrice(item.latestPriceScaled, item.currency)}
                          />
                        </div>
                        <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {item.latestQuoteAt ? item.latestQuoteAt.slice(0, 10) : t('needsRefresh')}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <MaskedValue
                          value={formatScaledPrice(item.targetBuyPriceScaled, item.currency)}
                        />
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <div>
                          <MaskedValue
                            value={formatScaledPrice(item.high52wPriceScaled, item.currency)}
                          />
                        </div>
                        <div className="flex items-center justify-end gap-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {item.drawdownFromHighBps !== null ? (
                            <span className="inline-flex items-center gap-0.5">
                              <ArrowDownRight size={11} />
                              {t('threshold', { value: (item.drawdownFromHighBps / 100).toFixed(1) })}
                            </span>
                          ) : (
                            <span>--</span>
                          )}
                          {drawdownFromHighPct !== null && drawdownFromHighPct > 0 ? (
                            <span>{t('drawdownNow', { value: drawdownFromHighPct.toFixed(1) })}</span>
                          ) : null}
                        </div>
                      </td>

                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </td>

                      <td className="max-w-[280px] px-3 py-2.5">
                        {(() => {
                          const nextAct = nextActionByWatchlistId.get(item.id)
                          if (!nextAct) {
                            return (
                              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                                {item.latestPriceScaled === null ? t('noQuote') : t('tracking')}
                              </span>
                            )
                          }
                          return (
                            <div className="flex flex-col gap-1 text-[11.5px]">
                              <div className="flex flex-wrap items-center gap-1">
                                <Badge className="!whitespace-normal" tone="neutral">{getWatchlistChangeLabel(nextAct, locale)}</Badge>
                                <Badge className="!whitespace-normal" tone={NEXT_ACTION_SEVERITY_TONE[nextAct.severity]}>
                                  {systemText(nextAct.statusLabel)}
                                </Badge>
                              </div>
                              <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                                {systemText(nextAct.nextActionLabel)}
                              </div>
                            </div>
                          )
                        })()}
                      </td>

                      <td className="max-w-[260px] px-3 py-2.5">
                        {item.strategyTag ? (
                          <div className="mb-0.5">
                            <Badge tone="accent">{ledgerText(item.strategyTag)}</Badge>
                          </div>
                        ) : null}
                        <div
                          className="truncate text-[11.5px]"
                          style={{ color: 'var(--ink-secondary)' }}
                          title={item.thesisNote ? ledgerText(item.thesisNote) : undefined}
                        >
                          {item.thesisNote ? ledgerText(item.thesisNote) : t('noThesis')}
                        </div>
                      </td>

                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openAgentWorkbenchForSymbol(item.symbol)}
                            className="fv-btn !h-6 !px-2 !text-[11.5px]"
                            title={t('openAgent')}
                          >
                            <Bot size={11.5} strokeWidth={1.85} />
                            <span>{t('agent')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleBuyAtTriggerPrice(item)}
                            className="fv-btn !h-6 !px-2 !text-[11.5px]"
                            style={{
                              backgroundColor: 'var(--accent-soft)',
                              borderColor: 'var(--accent-border)',
                              color: 'var(--accent)'
                            }}
                          >
                            <ShoppingCart size={11.5} strokeWidth={1.85} />
                            <span>{t('logBuy')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditDialog(item)}
                            className="fv-icon-btn !h-6 !w-6"
                            aria-label={t('editWatch', { name: ledgerText(item.name) })}
                            title={t('editWatchHint')}
                          >
                            <Edit3 size={12.5} strokeWidth={1.75} />
                          </button>
                          <button
                            type="button"
                            disabled={removingId === item.id}
                            onClick={() => void handleRemove(item)}
                            className="fv-icon-btn !h-6 !w-6"
                            aria-label={t('removeWatch', { name: ledgerText(item.name) })}
                            title={t('removeWatchHint')}
                          >
                            <Trash2 size={12.5} strokeWidth={1.75} />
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

      {/* Add / Edit Watchlist Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={editingItem ? t('editSymbol', { symbol: editingItem.symbol }) : t('newSymbol')}
        description={t('watchNotice')}
        widthClass="max-w-[540px]"
        footer={
          <>
            <button type="button" onClick={() => setDialogOpen(false)} className="fv-btn">
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="watchlist-item-form"
              disabled={saving}
              className="fv-btn fv-btn-primary"
            >
              {saving ? t('saving') : editingItem ? t('saveChanges') : t('addToWatch')}
            </button>
          </>
        }
      >
        <form
          id="watchlist-item-form"
          onSubmit={(e) => void handleSave(e)}
          className="flex flex-col gap-3"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="wl-symbol" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('symbolRequired')}
              </label>
              <input
                id="wl-symbol"
                type="text"
                value={symbol}
                disabled={Boolean(editingItem)}
                onChange={(e) => setSymbol(e.target.value)}
                placeholder={t('watchSymbolHint')}
                className="fv-input font-mono-num"
                required
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="wl-name" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('nameRequired')}
              </label>
              <input
                id="wl-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('watchNameHint')}
                className="fv-input"
                required
              />
            </div>
          </div>

          {!editingItem && quickAddSuggestions.length > 0 ? (
            <div
              data-testid="watchlist-quickadd-suggestions"
              aria-label={t('watchSearch')}
              className="flex flex-wrap gap-1.5 rounded-[6px] border px-2.5 py-2"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)'
              }}
            >
              {quickAddSuggestions.map((item) => (
                <button
                  key={`${item.market}:${item.symbol}`}
                  type="button"
                  data-testid={`watchlist-quickadd-${item.symbol}`}
                  onClick={() => applyQuickAddSuggestion(item)}
                  className="inline-flex items-center gap-1.5 rounded-[5px] border px-2 py-1 text-[11.5px] transition-colors"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                    {item.symbol}
                  </span>
                  <span>{locale === 'en' ? item.nameEn : item.name}</span>
                  <span className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {marketLabels[item.market]}
                  </span>
                </button>
              ))}
            </div>
          ) : null}

          {!editingItem ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="wl-market" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('market')}
                </label>
                <select
                  id="wl-market"
                  value={market}
                  onChange={(e) => {
                    const m = e.target.value as Market
                    setMarket(m)
                    if (m === 'CN_A') {
                      setCurrency('CNY')
                      setAssetClass('equity_cn')
                      setPriceUnit('share')
                    } else if (m === 'CN_ETF') {
                      setCurrency('CNY')
                      setAssetClass('etf')
                      setPriceUnit('share')
                    } else if (m === 'CN_OTC_FUND') {
                      setCurrency('CNY')
                      setAssetClass('mutual_fund')
                      setPriceUnit('unit_nav')
                    } else if (m === 'GOLD_CN') {
                      setCurrency('CNY')
                      setAssetClass('gold')
                      setPriceUnit('gram')
                    } else if (m === 'HK') {
                      setCurrency('HKD')
                      setAssetClass('equity_hk')
                      setPriceUnit('share')
                    } else if (m === 'US') {
                      setCurrency('USD')
                      setAssetClass('equity_us')
                      setPriceUnit('share')
                    } else if (m === 'JP') {
                      setCurrency('JPY')
                      setAssetClass('equity_global')
                      setPriceUnit('share')
                    } else if (m === 'KR') {
                      setCurrency('KRW')
                      setAssetClass('equity_global')
                      setPriceUnit('share')
                    } else if (m === 'GOLD_INTL') {
                      setCurrency('USD')
                      setAssetClass('gold')
                      setPriceUnit('oz')
                    } else if (m === 'CRYPTO') {
                      setCurrency('USD')
                      setAssetClass('crypto')
                      setPriceUnit('coin')
                    }
                  }}
                  className="fv-select"
                >
                  {MARKETS.map((m) => (
                    <option key={m} value={m}>
                      {marketLabels[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="wl-currency" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('currency')}
                </label>
                <select
                  id="wl-currency"
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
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
                <label htmlFor="wl-class" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('assetClass')}
                </label>
                <select
                  id="wl-class"
                  value={assetClass}
                  onChange={(e) => setAssetClass(e.target.value as AssetClass)}
                  className="fv-select"
                >
                  {ASSET_CLASSES.map((c) => (
                    <option key={c} value={c}>
                      {classLabels[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="wl-unit" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('priceUnit')}
                </label>
                <select
                  id="wl-unit"
                  value={priceUnit}
                  onChange={(e) => setPriceUnit(e.target.value as PriceUnit)}
                  className="fv-select"
                >
                  {PRICE_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {priceUnits[u]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MaskedNumberInput
              label={t('buyLabel', { currency })}
              value={targetPriceStr}
              onChange={setTargetPriceStr}
              prefix={currency}
              placeholder={t('buyExample')}
            />
            <MaskedNumberInput
              label={t('highLabel', { currency })}
              value={high52wStr}
              onChange={setHigh52wStr}
              prefix={currency}
              placeholder={t('optional')}
            />
            <div className="flex flex-col gap-1">
              <label htmlFor="wl-dd" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('drawdownLabel')}
              </label>
              <input
                id="wl-dd"
                type="number"
                min={0.5}
                max={95}
                step={0.5}
                value={drawdownPctStr}
                onChange={(e) => setDrawdownPctStr(e.target.value)}
                placeholder={t('drawdownExample')}
                className="fv-input tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="wl-strategy" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('strategyTag')}
            </label>
            <input
              id="wl-strategy"
              type="text"
              value={strategyTag}
              onChange={(e) => setStrategyTag(e.target.value)}
              placeholder={t('strategyHint')}
              className="fv-input"
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="wl-thesis" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('thesisLabel')}
            </label>
            <textarea
              id="wl-thesis"
              rows={2}
              value={thesisNote}
              onChange={(e) => setThesisNote(e.target.value)}
              placeholder={t('thesisHint')}
              className="fv-input !h-auto py-2"
            />
          </div>

          {!editingItem ? (
            <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={createPriceAlert}
                onChange={(e) => setCreatePriceAlert(e.target.checked)}
              />
              <span>{t('addAlert')}</span>
            </label>
          ) : null}
        </form>
      </Dialog>
    </div>
  )
}
