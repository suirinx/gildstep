import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Globe, Loader2, Plus, Search, Sparkles, X } from 'lucide-react'
import type { AssetClass, AssetRecord, CurrencyCode, Market } from '@shared/types/domain'
import { fromScaledPrice } from '@shared/engine/money'
import { useLedgerText } from '../../i18n'
import { useAppStore } from '../../stores/useAppStore'
import type { GildstepSymbolSearchItem } from '../../types/gildstepMarket'
import { Badge } from './Badge'

export interface SymbolSearchComboboxProps {
  id?: string
  assets: readonly AssetRecord[]
  selectedAssetId: string
  selectedCandidate: GildstepSymbolSearchItem | null
  allowOnline?: boolean
  privacyBlur?: boolean
  onSelectExistingAsset: (asset: AssetRecord) => void
  onSelectCandidate: (candidate: GildstepSymbolSearchItem) => void
  onClear?: () => void
}

function inferCustomCandidate(raw: string): GildstepSymbolSearchItem {
  const clean = raw.trim().toUpperCase()
  const isBse = /^(920|8[2378]|43)\d{3}$/.test(clean)
  const isCnEtf = /^(51|56|58|159)\d{3}$/.test(clean)
  const isCnStock = /^(60|68|00|30)\d{4}$/.test(clean) || isBse
  const isCnFund = /^\d{6}$/.test(clean) && !isCnEtf && !isCnStock
  const isHk = /^\d{5}$/.test(clean)

  const market: Market = isCnEtf
    ? 'CN_ETF'
    : isCnStock
      ? 'CN_A'
      : isCnFund
        ? 'CN_OTC_FUND'
        : isHk
          ? 'HK'
          : 'US'
  const exchange = isBse
    ? 'BJ'
    : isCnEtf || isCnStock
      ? /^(6|5)/.test(clean)
        ? 'SH'
        : 'SZ'
      : isCnFund
        ? 'OTC'
        : isHk
          ? 'HKEX'
          : 'US'
  const assetClass: AssetClass = isCnEtf
    ? 'etf'
    : isCnFund
      ? 'mutual_fund'
      : isCnStock
        ? 'equity_cn'
        : isHk
          ? 'equity_hk'
          : 'equity_us'
  const currency: CurrencyCode =
    market === 'HK' ? 'HKD' : market === 'US' ? 'USD' : 'CNY'

  return {
    symbol: clean,
    name: clean,
    market,
    exchange,
    assetClass,
    currency,
    pinyinFull: clean.toLowerCase(),
    pinyinInitials: '',
    isLocalHolding: false,
    isOnlineResult: false
  }
}

export function SymbolSearchCombobox({
  id = 'symbol-search-combobox',
  assets,
  selectedAssetId,
  selectedCandidate,
  allowOnline: allowOnlineProp,
  privacyBlur = false,
  onSelectExistingAsset,
  onSelectCandidate,
  onClear
}: SymbolSearchComboboxProps) {
  const { t, i18n } = useTranslation('v1')
  const activeLocale: 'zh-CN' | 'en' = i18n.language === 'en' ? 'en' : 'zh-CN'
  const ledgerText = useLedgerText()
  const storeAllowOnline = useAppStore((s) => s.uiPreferences.allowOnlineSymbolSearch)
  const allowOnline = allowOnlineProp ?? storeAllowOnline

  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === selectedAssetId) ?? null,
    [assets, selectedAssetId]
  )

  const displaySelectionText = selectedAsset
    ? `${selectedAsset.symbol} · ${ledgerText(selectedAsset.name)}`
    : selectedCandidate
      ? `${selectedCandidate.symbol} · ${selectedCandidate.name}`
      : ''

  const [query, setQuery] = useState(displaySelectionText)
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [remoteItems, setRemoteItems] = useState<GildstepSymbolSearchItem[]>([])
  const [searchingOnline, setSearchingOnline] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const rootRef = useRef<HTMLDivElement | null>(null)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    if (!dropdownOpen) {
      setQuery(displaySelectionText)
    }
  }, [displaySelectionText, dropdownOpen])

  // Close dropdown on outside click
  useEffect(() => {
    if (!dropdownOpen) return
    const onPointerDown = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setDropdownOpen(false)
      }
    }
    window.addEventListener('mousedown', onPointerDown)
    return () => window.removeEventListener('mousedown', onPointerDown)
  }, [dropdownOpen])

  // Instant in-memory matching against user's current holdings (<5ms)
  const instantHoldingMatches = useMemo<GildstepSymbolSearchItem[]>(() => {
    const q = query.trim().toLowerCase()
    return assets
      .filter((a) => {
        if (!q) return true
        return (
          a.symbol.toLowerCase().includes(q) ||
          a.name.toLowerCase().includes(q)
        )
      })
      .slice(0, 12)
      .map((a) => ({
        symbol: a.symbol,
        name: ledgerText(a.name),
        market: a.market,
        exchange: a.market === 'CN_A' && /^920\d{3}$/.test(a.symbol) ? 'BJ' : a.market,
        assetClass: a.assetClass,
        currency: a.currency,
        pinyinFull: a.name.toLowerCase(),
        pinyinInitials: '',
        isLocalHolding: true,
        localAssetId: a.id,
        isOnlineResult: false
      }))
  }, [assets, ledgerText, query])

  // Fast local catalog IPC (<50ms) + 200ms debounced online suggestion IPC
  // Round 6 (#144): NEVER query bare catalog dumps when query is empty!
  useEffect(() => {
    if (!dropdownOpen) return
    const trimmed = query.trim()
    if (trimmed.length === 0) {
      setRemoteItems([])
      setSearchingOnline(false)
      return
    }
    const bridge = window.gildstepMarket
    if (!bridge || typeof bridge.searchSymbols !== 'function') {
      setRemoteItems([])
      setSearchingOnline(false)
      return
    }

    const seq = ++requestSeqRef.current

    // Immediate local catalog fetch (<50ms, zero network)
    void bridge
      .searchSymbols({ query: trimmed, allowOnline: false, limit: 16, locale: activeLocale })
      .then((res) => {
        if (requestSeqRef.current !== seq) return
        if (res && res.ok) {
          setRemoteItems(res.data.merged)
        }
      })

    if (!allowOnline) {
      setSearchingOnline(false)
      return
    }

    setSearchingOnline(true)
    const timer = window.setTimeout(() => {
      void bridge
        .searchSymbols({ query: trimmed, allowOnline: true, limit: 16, locale: activeLocale })
        .then((res) => {
          if (requestSeqRef.current !== seq) return
          if (res && res.ok) {
            setRemoteItems(res.data.merged)
          }
        })
        .finally(() => {
          if (requestSeqRef.current === seq) {
            setSearchingOnline(false)
          }
        })
    }, 200)

    return () => {
      window.clearTimeout(timer)
    }
  }, [activeLocale, allowOnline, dropdownOpen, query])

  const mergedOptions = useMemo(() => {
    const seen = new Set<string>()
    const list: GildstepSymbolSearchItem[] = []
    for (const item of [...instantHoldingMatches, ...remoteItems]) {
      const key = `${item.market}:${item.symbol.toUpperCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      list.push(item)
      if (list.length >= 18) break
    }
    return list
  }, [instantHoldingMatches, remoteItems])

  useEffect(() => {
    setActiveIndex(0)
  }, [mergedOptions.length, query])

  const pickOption = (item: GildstepSymbolSearchItem) => {
    const existing = item.localAssetId
      ? assets.find((a) => a.id === item.localAssetId)
      : assets.find(
          (a) => a.symbol.toUpperCase() === item.symbol.toUpperCase() && a.market === item.market
        )
    if (existing) {
      onSelectExistingAsset(existing)
    } else {
      onSelectCandidate(item)
    }
    setQuery(`${item.symbol} · ${item.name}`)
    setDropdownOpen(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!dropdownOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        setDropdownOpen(true)
      }
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIndex((prev) => Math.min(Math.max(0, mergedOptions.length - 1), prev + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((prev) => Math.max(0, prev - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (mergedOptions[activeIndex]) {
        pickOption(mergedOptions[activeIndex])
      } else if (query.trim().length > 0) {
        pickOption(inferCustomCandidate(query))
      }
    } else if (e.key === 'Escape') {
      e.stopPropagation()
      setDropdownOpen(false)
    }
  }

  return (
    <div ref={rootRef} className="relative flex flex-col gap-1" data-testid="symbol-search-combobox">
      <div className="relative flex items-center">
        <Search
          size={14}
          strokeWidth={1.85}
          className="pointer-events-none absolute left-2.5"
          style={{ color: 'var(--ink-muted)' }}
        />
        <input
          id={id}
          type="text"
          role="combobox"
          aria-expanded={dropdownOpen}
          aria-autocomplete="list"
          aria-controls={`${id}-listbox`}
          data-testid="symbol-search-input"
          value={query}
          onFocus={() => {
            setDropdownOpen(true)
            if (displaySelectionText && query === displaySelectionText) {
              setQuery('')
            }
          }}
          onChange={(e) => {
            setQuery(e.target.value)
            setDropdownOpen(true)
          }}
          onKeyDown={handleKeyDown}
          placeholder={t('symbolSearch.placeholder')}
          className="fv-input w-full !pr-14 !pl-8"
          autoComplete="off"
        />
        <div className="absolute right-2 flex items-center gap-1">
          {searchingOnline ? (
            <Loader2 size={13} strokeWidth={2} className="fv-spin" style={{ color: 'var(--accent)' }} />
          ) : null}
          {query ? (
            <button
              type="button"
              data-testid="symbol-search-clear-btn"
              onClick={() => {
                setQuery('')
                onClear?.()
                setDropdownOpen(true)
              }}
              aria-label="Clear"
              className="inline-flex h-5 w-5 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--ink-muted)' }}
            >
              <X size={12} strokeWidth={2} />
            </button>
          ) : null}
        </div>
      </div>

      {dropdownOpen ? (
        <div
          id={`${id}-listbox`}
          role="listbox"
          data-testid="symbol-search-dropdown"
          className="fv-modal-enter absolute top-full right-0 left-0 z-50 mt-1 max-h-64 overflow-y-auto rounded-[10px] border p-1"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--shadow-popover)'
          }}
        >
          {!allowOnline ? (
            <div
              className="mb-1 flex items-center gap-1.5 rounded-[6px] px-2 py-1 text-[11px]"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-muted)' }}
            >
              <Globe size={11.5} strokeWidth={1.8} />
              <span>{t('symbolSearch.onlineDisabledHint')}</span>
            </div>
          ) : null}

          {mergedOptions.length > 0 ? (
            mergedOptions.map((item, idx) => {
              const isActive = idx === activeIndex
              return (
                <button
                  key={`${item.market}:${item.symbol}`}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  data-testid={`symbol-option-${item.symbol}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    pickOption(item)
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-2 text-left text-[12.5px] transition-colors"
                  style={{
                    backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                    color: 'var(--ink-primary)'
                  }}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div
                      className="flex min-w-0 items-center gap-1.5"
                      title={`${item.symbol} · ${item.name}`}
                      aria-label={`${item.symbol} ${item.name}`}
                    >
                      <span className="shrink-0 font-mono font-semibold">{item.symbol}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{item.name}</span>
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-1.5 text-[11px]"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      <span className="shrink-0 whitespace-nowrap">
                        {item.isLocalHolding ? (
                          <Badge tone="ok">{t('symbolSearch.heldBadge')}</Badge>
                        ) : (
                          <Badge tone="neutral">{t('symbolSearch.autoCreateBadge')}</Badge>
                        )}
                      </span>
                      <span className="shrink-0 whitespace-nowrap">{item.exchange}</span>
                      <span aria-hidden="true">·</span>
                      <span className="shrink-0 whitespace-nowrap">{item.currency}</span>
                      {item.categoryHint ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{item.categoryHint}</span>
                        </>
                      ) : null}
                      {item.isOnlineResult ? (
                        <span className="inline-flex shrink-0 items-center gap-0.5" style={{ color: 'var(--accent)' }}>
                          <Sparkles size={10} strokeWidth={1.9} />
                        </span>
                      ) : null}
                    </div>
                  </div>
                  {item.lastPriceScaled && item.lastPriceScaled > 0 && !privacyBlur ? (
                    <span className="font-mono-num shrink-0 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
                      {fromScaledPrice(item.lastPriceScaled, 2)}
                    </span>
                  ) : null}
                </button>
              )
            })
          ) : (
            <div
              data-testid={
                !searchingOnline && query.trim().length === 0
                  ? 'symbol-search-empty-prompt'
                  : 'symbol-search-no-results'
              }
              className="px-2.5 py-2 text-[12px]"
              style={{ color: 'var(--ink-muted)' }}
            >
              {searchingOnline
                ? t('symbolSearch.searching')
                : query.trim().length === 0
                  ? t('r6.findAsset.searchPrompt')
                  : t('symbolSearch.noResults')}
            </div>
          )}

          {query.trim().length > 0 &&
          !mergedOptions.some((o) => o.symbol.toUpperCase() === query.trim().toUpperCase()) ? (
            <button
              type="button"
              data-testid="symbol-option-custom"
              onMouseDown={(e) => {
                e.preventDefault()
                pickOption(inferCustomCandidate(query))
              }}
              className="mt-1 flex w-full items-center gap-2 rounded-[7px] border-t px-2.5 py-2 text-left text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-hairline)', color: 'var(--accent)' }}
            >
              <Plus size={13} strokeWidth={2} />
              <span>{t('symbolSearch.createCustom', { query: query.trim().toUpperCase() })}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
