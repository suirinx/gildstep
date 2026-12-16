import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Bell,
  BellRing,
  Building2,
  ExternalLink,
  Landmark,
  Plus,
  Upload,
  UserCheck
} from 'lucide-react'
import {
  BASELINE_13F_INSTITUTIONS,
  BASELINE_CONGRESS_DISCLOSURES,
  BASELINE_INSIDER_FORM4_DISCLOSURES
} from '@shared/engine/marketIntelligencePack'
import { Badge } from '../common/Badge'

type DisclosuresTab = '13f' | 'form4' | 'ptr'
type StyleGroup = 'long_term_value' | 'growth' | 'macro_multi_strategy' | 'quant_other'

export interface InstitutionDirectoryItem {
  id: string
  cik: string
  displayNameZh: string
  displayNameEn: string
  managerZh: string
  managerEn: string
  style: StyleGroup
  secSubmissionsUrl?: string
  holdings?: Array<{
    symbol: string
    name: string
    weightBps: number
    sharesChangePct?: number | null
    weightDeltaPpt?: number | null
    action?: 'new' | 'increased' | 'decreased' | 'exited' | 'unchanged'
  }>
}

export interface DisclosuresDirectoryPanelProps {
  initialTab?: DisclosuresTab
  initialInstitutions?: readonly InstitutionDirectoryItem[]
}

const DEFAULT_22_STYLE_GROUPS: readonly StyleGroup[] = [
  'long_term_value',
  'growth',
  'macro_multi_strategy',
  'quant_other'
]

function buildBaselineInstitutions(): InstitutionDirectoryItem[] {
  const styles: StyleGroup[] = [
    'long_term_value',
    'growth',
    'macro_multi_strategy',
    'quant_other'
  ]
  return BASELINE_13F_INSTITUTIONS.map((inst, idx) => ({
    id: inst.id,
    cik: inst.cik,
    displayNameZh: inst.nameZh,
    displayNameEn: inst.nameEn,
    managerZh: inst.managerZh,
    managerEn: inst.managerEn,
    style: styles[idx % styles.length],
    secSubmissionsUrl: `https://www.sec.gov/edgar/browse/?CIK=${inst.cik}`,
    holdings: inst.topPositions.map((h) => ({
      symbol: h.symbol,
      name: h.companyName,
      weightBps: h.weightBps,
      sharesChangePct:
        h.action === 'new' ? 100 : h.action === 'exited' ? -100 : h.qoqWeightDeltaBps / 100,
      weightDeltaPpt: h.qoqWeightDeltaBps / 100,
      action: h.action
    }))
  }))
}

export function DisclosuresDirectoryPanel({
  initialTab = '13f',
  initialInstitutions
}: DisclosuresDirectoryPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')

  const [activeTab, setActiveTab] = useState<DisclosuresTab>(initialTab)
  const [institutions, setInstitutions] = useState<InstitutionDirectoryItem[]>(() =>
    initialInstitutions ? [...initialInstitutions] : buildBaselineInstitutions()
  )
  const [selectedInstId, setSelectedInstId] = useState<string>(
    () => (initialInstitutions?.[0] ?? buildBaselineInstitutions()[0])?.id ?? ''
  )
  const [subscribedIds, setSubscribedIds] = useState<string[]>([])
  const [customCikOpen, setCustomCikOpen] = useState(false)
  const [customCik, setCustomCik] = useState('')
  const [customName, setCustomName] = useState('')
  const [ptrImportOpen, setPtrImportOpen] = useState(false)
  const [ptrRawText, setPtrRawText] = useState('')
  const [ptrRows, setPtrRows] = useState<
    Array<{
      id: string
      person: string
      chamber: string
      party: string
      symbol: string
      txType: string
      amountRange: string
      tradeDate: string
      sourceUrl: string
    }>
  >(() =>
    BASELINE_CONGRESS_DISCLOSURES.map((d) => ({
      id: d.id,
      person: isZh ? d.representativeNameZh : d.representativeNameEn,
      chamber: isZh ? d.chamberPartyZh : d.chamberPartyEn,
      party: '',
      symbol: d.symbol,
      txType: d.tradeType,
      amountRange: d.amountRangeLabel,
      tradeDate: d.tradeDate,
      sourceUrl: 'https://disclosures-clerk.house.gov/'
    }))
  )

  const loadDirectory = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge) return
    try {
      const [dirRes, subsRes] = await Promise.all([
        bridge.fetch13fDirectory?.(),
        bridge.listDisclosureSubscriptions?.()
      ])
      if (dirRes && dirRes.ok && Array.isArray(dirRes.data) && dirRes.data.length > 0) {
        const mapped = (dirRes.data as Array<Record<string, unknown>>).map((row) => ({
          id: String(row.id ?? row.cik ?? ''),
          cik: String(row.cik ?? ''),
          displayNameZh: String(row.displayNameZh ?? row.displayNameEn ?? ''),
          displayNameEn: String(row.displayNameEn ?? row.displayNameZh ?? ''),
          managerZh: String(row.managerZh ?? ''),
          managerEn: String(row.managerEn ?? ''),
          style: (row.style as StyleGroup) ?? 'long_term_value',
          secSubmissionsUrl: String(row.secSubmissionsUrl ?? '')
        }))
        setInstitutions(mapped)
        if (!selectedInstId && mapped[0]) setSelectedInstId(mapped[0].id)
      }
      if (subsRes && subsRes.ok && Array.isArray(subsRes.data)) {
        setSubscribedIds(subsRes.data.map((s) => s.entityId))
      }
    } catch {
      // Retain baseline directory cleanly
    }
  }, [selectedInstId])

  useEffect(() => {
    if (!initialInstitutions) {
      void loadDirectory()
    }
  }, [initialInstitutions, loadDirectory])

  const selectedInst = useMemo(
    () => institutions.find((i) => i.id === selectedInstId) ?? institutions[0] ?? null,
    [institutions, selectedInstId]
  )

  const diffKpis = useMemo(() => {
    const list = selectedInst?.holdings ?? []
    let newCount = 0
    let incCount = 0
    let decCount = 0
    let exitCount = 0
    let largestAdd: { symbol: string; delta: number } | null = null
    let largestCut: { symbol: string; delta: number } | null = null
    for (const h of list) {
      if (h.action === 'new') newCount += 1
      else if (h.action === 'increased') incCount += 1
      else if (h.action === 'decreased') decCount += 1
      else if (h.action === 'exited') exitCount += 1
      const d = h.weightDeltaPpt ?? 0
      if (d > 0 && (!largestAdd || d > largestAdd.delta)) largestAdd = { symbol: h.symbol, delta: d }
      if (d < 0 && (!largestCut || d < largestCut.delta)) largestCut = { symbol: h.symbol, delta: d }
    }
    return { newCount, incCount, decCount, exitCount, largestAdd, largestCut }
  }, [selectedInst])

  const form4Grouped = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string
        person: string
        company: string
        role: string
        trades: typeof BASELINE_INSIDER_FORM4_DISCLOSURES[number][]
      }
    >()
    for (const row of BASELINE_INSIDER_FORM4_DISCLOSURES) {
      const key = `${row.symbol}:${row.insiderName}`
      const cur = map.get(key)
      if (cur) {
        cur.trades.push(row)
      } else {
        map.set(key, {
          key,
          person: row.insiderName,
          company: row.symbol,
          role: isZh ? row.roleZh : row.roleEn,
          trades: [row]
        })
      }
    }
    return Array.from(map.values())
  }, [])

  const ptrGrouped = useMemo(() => {
    const map = new Map<string, { person: string; chamber: string; party: string; trades: typeof ptrRows }>()
    for (const r of ptrRows) {
      const cur = map.get(r.person)
      if (cur) {
        cur.trades.push(r)
      } else {
        map.set(r.person, {
          person: r.person,
          chamber: r.chamber,
          party: r.party,
          trades: [r]
        })
      }
    }
    return Array.from(map.values())
  }, [ptrRows])

  const handleToggleSub = async (
    entityKind: 'institution_13f' | 'congress_ptr' | 'insider_form4',
    entityId: string,
    displayName: string
  ) => {
    const isSub = subscribedIds.includes(entityId)
    setSubscribedIds((prev) =>
      isSub ? prev.filter((id) => id !== entityId) : [...prev, entityId]
    )
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (bridge?.toggleDisclosureSubscription) {
      await bridge.toggleDisclosureSubscription({
        entityKind,
        entityId,
        displayName,
        notifyOnNewFiling: true
      })
    }
  }

  const handleAddCustomCik = async () => {
    const digits = customCik.replace(/\D/g, '')
    if (!digits) return
    const padded = digits.padStart(10, '0')
    const name = customName.trim() || `SEC CIK ${padded}`
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (bridge?.addCustomCik) {
      await bridge.addCustomCik({
        cik: padded,
        displayNameZh: name,
        displayNameEn: name,
        style: 'quant_other'
      })
    }
    const nextItem: InstitutionDirectoryItem = {
      id: `inst-custom-${padded}`,
      cik: padded,
      displayNameZh: name,
      displayNameEn: name,
      managerZh: name,
      managerEn: name,
      style: 'quant_other',
      secSubmissionsUrl: `https://www.sec.gov/edgar/browse/?CIK=${padded}`
    }
    setInstitutions((prev) => [...prev, nextItem])
    setSelectedInstId(nextItem.id)
    setCustomCik('')
    setCustomName('')
    setCustomCikOpen(false)
  }

  const handleImportPtr = async () => {
    if (!ptrRawText.trim()) return
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (bridge?.importPtrFile) {
      await bridge.importPtrFile({ rawJsonText: ptrRawText })
    }
    try {
      const parsed = JSON.parse(ptrRawText) as Array<Record<string, unknown>>
      if (Array.isArray(parsed)) {
        const added = parsed.map((row, idx) => ({
          id: `ptr-imp-${idx}`,
          person: String(row.politician ?? row.person ?? 'Official Filer'),
          chamber: String(row.chamber ?? 'House'),
          party: String(row.party ?? ''),
          symbol: String(row.symbol ?? 'SPY').toUpperCase(),
          txType: String(row.txType ?? 'purchase'),
          amountRange: String(row.amountRange ?? '$15,001 - $50,000'),
          tradeDate: String(row.tradeDate ?? '2026-10-01'),
          sourceUrl: 'https://disclosures-clerk.house.gov/'
        }))
        setPtrRows((prev) => [...added, ...prev])
      }
    } catch {
      // Ignore malformed JSON preview
    }
    setPtrRawText('')
    setPtrImportOpen(false)
  }

  const styleTitle = (style: StyleGroup): string => {
    switch (style) {
      case 'long_term_value':
        return t('r5b45.disclosures.styleValue')
      case 'growth':
        return t('r5b45.disclosures.styleGrowth')
      case 'macro_multi_strategy':
        return t('r5b45.disclosures.styleMacro')
      default:
        return t('r5b45.disclosures.styleQuant')
    }
  }

  return (
    <section data-testid="disclosures-directory-panel" className="fv-panel flex flex-col gap-3.5 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Landmark size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <h2 className="m-0 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b45.disclosures.title')}
          </h2>
        </div>

        <div className="fv-segmented">
          <button
            type="button"
            data-testid="disclosures-tab-13f"
            data-active={activeTab === '13f' ? 'true' : 'false'}
            onClick={() => setActiveTab('13f')}
            className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
          >
            <Building2 size={12} />
            <span>{t('r5b45.disclosures.tab13f')}</span>
          </button>
          <button
            type="button"
            data-testid="disclosures-tab-form4"
            data-active={activeTab === 'form4' ? 'true' : 'false'}
            onClick={() => setActiveTab('form4')}
            className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
          >
            <UserCheck size={12} />
            <span>{t('r5b45.disclosures.tabForm4')}</span>
          </button>
          <button
            type="button"
            data-testid="disclosures-tab-ptr"
            data-active={activeTab === 'ptr' ? 'true' : 'false'}
            onClick={() => setActiveTab('ptr')}
            className="fv-segmented-btn !h-6 !px-2.5 !text-[11.5px]"
          >
            <Landmark size={12} />
            <span>{t('r5b45.disclosures.tabPtr')}</span>
          </button>
        </div>
      </div>

      {/* TAB 1: 13F Institutions Directory + Detail */}
      {activeTab === '13f' ? (
        <div data-testid="disclosures-13f-pane" className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Style-Grouped Institutions + Add Custom CIK */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="disclosures-add-cik-toggle"
                onClick={() => setCustomCikOpen((v) => !v)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <Plus size={12} />
                <span>{t('r5b45.disclosures.addCustomCikBtn')}</span>
              </button>
            </div>

            {customCikOpen ? (
              <div className="flex flex-col gap-2 rounded-[8px] border p-2.5" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                <input
                  type="text"
                  data-testid="disclosures-custom-cik-input"
                  value={customCik}
                  onChange={(e) => setCustomCik(e.target.value)}
                  placeholder={t('r5b45.disclosures.customCikPlaceholder')}
                  className="fv-input !h-7 !text-[11.5px]"
                />
                <input
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder={t('r5b45.disclosures.customNamePlaceholder')}
                  className="fv-input !h-7 !text-[11.5px]"
                />
                <button
                  type="button"
                  onClick={() => void handleAddCustomCik()}
                  className="fv-btn fv-btn-primary !h-7 !text-[11.5px]"
                >
                  {t('r5b45.disclosures.saveCikBtn')}
                </button>
              </div>
            ) : null}

            <div className="flex max-h-[380px] flex-col gap-2.5 overflow-y-auto pr-1">
              {DEFAULT_22_STYLE_GROUPS.map((style) => {
                const items = institutions.filter((i) => i.style === style)
                if (items.length === 0) return null
                return (
                  <div key={style} className="flex flex-col gap-1">
                    <div className="text-[10.5px] font-semibold uppercase tracking-[0.03em]" style={{ color: 'var(--ink-muted)' }}>
                      {styleTitle(style)} ({items.length})
                    </div>
                    {items.map((inst) => {
                      const active = selectedInst?.id === inst.id
                      return (
                        <button
                          key={inst.id}
                          type="button"
                          data-testid={`disclosure-13f-row-${inst.cik}`}
                          aria-pressed={active}
                          onClick={() => setSelectedInstId(inst.id)}
                          className="flex items-center justify-between gap-2 rounded-[7px] border px-2.5 py-2 text-left text-[12px]"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                            borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
                          }}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {isZh ? inst.displayNameZh : inst.displayNameEn}
                            </div>
                            <div className="truncate text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                              {isZh ? inst.managerZh : inst.managerEn} · CIK {inst.cik}
                            </div>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Right: Institution Detail w/ 4-KPI Diff & Separate Share % vs Weight ppt */}
          {selectedInst ? (
            <div data-testid="disclosures-13f-detail" className="flex flex-col gap-3 rounded-[8px] border p-3.5 lg:col-span-7" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    {isZh ? selectedInst.displayNameZh : selectedInst.displayNameEn}
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {isZh ? selectedInst.managerZh : selectedInst.managerEn} · CIK {selectedInst.cik}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid={`disclosure-subscribe-13f-${selectedInst.cik}`}
                    onClick={() =>
                      void handleToggleSub(
                        'institution_13f',
                        selectedInst.id,
                        isZh ? selectedInst.displayNameZh : selectedInst.displayNameEn
                      )
                    }
                    className={`fv-btn !h-7 !px-2.5 !text-[11px] ${subscribedIds.includes(selectedInst.id) ? 'fv-btn-primary' : ''}`}
                  >
                    {subscribedIds.includes(selectedInst.id) ? <BellRing size={12} /> : <Bell size={12} />}
                    <span>
                      {subscribedIds.includes(selectedInst.id)
                        ? t('r5b45.disclosures.subscribedBtn')
                        : t('r5b45.disclosures.subscribeBtn')}
                    </span>
                  </button>
                  {selectedInst.secSubmissionsUrl ? (
                    <a
                      href={selectedInst.secSubmissionsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="fv-btn !h-7 !px-2.5 !text-[11px]"
                    >
                      <ExternalLink size={11.5} />
                      <span>{t('r5b45.disclosures.secOfficialLink')}</span>
                    </a>
                  ) : null}
                </div>
              </div>

              {/* 4-KPI Quarterly Diff */}
              <div data-testid="disclosures-13f-kpis" className="grid grid-cols-4 gap-2 text-center font-mono tabular-nums">
                <div className="rounded-[6px] border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                  <div className="font-sans text-[10px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.disclosures.kpiNew')}</div>
                  <div className="text-[14px] font-semibold" style={{ color: 'var(--accent)' }}>{diffKpis.newCount}</div>
                </div>
                <div className="rounded-[6px] border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                  <div className="font-sans text-[10px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.disclosures.kpiIncreased')}</div>
                  <div className="text-[14px] font-semibold" style={{ color: 'var(--pnl-up)' }}>{diffKpis.incCount}</div>
                </div>
                <div className="rounded-[6px] border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                  <div className="font-sans text-[10px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.disclosures.kpiDecreased')}</div>
                  <div className="text-[14px] font-semibold" style={{ color: 'var(--pnl-down)' }}>{diffKpis.decCount}</div>
                </div>
                <div className="rounded-[6px] border p-2" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}>
                  <div className="font-sans text-[10px]" style={{ color: 'var(--ink-muted)' }}>{t('r5b45.disclosures.kpiExited')}</div>
                  <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>{diffKpis.exitCount}</div>
                </div>
              </div>

              {/* Separate Share-Count % Change vs Portfolio Weight ppt Change Table */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[11.5px] tabular-nums">
                  <thead>
                    <tr className="border-b text-left text-[10.5px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                      <th className="py-1.5 pr-2">Ticker</th>
                      <th className="py-1.5 pr-2 text-right">{t('r5b45.disclosures.colSharesDelta')}</th>
                      <th className="py-1.5 text-right">{t('r5b45.disclosures.colWeightDelta')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(selectedInst.holdings ?? []).map((h) => (
                      <tr key={h.symbol} className="border-b last:border-b-0" style={{ borderColor: 'var(--border-hairline)' }}>
                        <td className="py-1.5 pr-2 font-mono font-semibold" style={{ color: 'var(--ink-primary)' }}>
                          {h.symbol} <span className="font-sans font-normal" style={{ color: 'var(--ink-muted)' }}>{h.name}</span>
                        </td>
                        <td className="py-1.5 pr-2 text-right font-mono" style={{ color: (h.sharesChangePct ?? 0) >= 0 ? 'var(--pnl-up)' : 'var(--pnl-down)' }}>
                          {h.sharesChangePct !== null && h.sharesChangePct !== undefined
                            ? `${h.sharesChangePct > 0 ? '+' : ''}${h.sharesChangePct.toFixed(1)}%`
                            : '--'}
                        </td>
                        <td className="py-1.5 text-right font-mono" style={{ color: 'var(--ink-secondary)' }}>
                          {h.weightDeltaPpt !== null && h.weightDeltaPpt !== undefined
                            ? `${h.weightDeltaPpt > 0 ? '+' : ''}${h.weightDeltaPpt.toFixed(2)} ppt`
                            : '--'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {/* TAB 2: Form 4 Person-Grouped Executives */}
      {activeTab === 'form4' ? (
        <div data-testid="disclosures-form4-pane" className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {form4Grouped.map((grp) => {
            const sub = subscribedIds.includes(grp.key)
            return (
              <div key={grp.key} className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {grp.person}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {grp.company} · {grp.role} · {t('r5b45.disclosures.tradeCount', { count: grp.trades.length })}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleSub('insider_form4', grp.key, grp.person)}
                    className={`fv-btn !h-6 !px-2 !text-[10.5px] ${sub ? 'fv-btn-primary' : ''}`}
                  >
                    {sub ? <BellRing size={11} /> : <Bell size={11} />}
                    <span>{sub ? t('r5b45.disclosures.subscribedBtn') : t('r5b45.disclosures.subscribeBtn')}</span>
                  </button>
                </div>
                <div className="mt-2 flex flex-col gap-1 text-[11.5px]">
                  {grp.trades.map((tr) => (
                    <div key={tr.id} className="flex items-center justify-between gap-2 font-mono">
                      <span style={{ color: 'var(--ink-secondary)' }}>
                        {tr.tradeDate} · {tr.tradeType}
                      </span>
                      <Badge tone={tr.tradeType === 'buy' ? 'ok' : 'warn'}>
                        ${(tr.valueUsd / 1e6).toFixed(2)}M
                      </Badge>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      ) : null}

      {/* TAB 3: Congress PTR Directory + Import JSON/CSV */}
      {activeTab === 'ptr' ? (
        <div data-testid="disclosures-ptr-pane" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b45.disclosures.ptrComplianceNote')}
            </span>
            <button
              type="button"
              data-testid="disclosures-ptr-import-toggle"
              onClick={() => setPtrImportOpen((v) => !v)}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Upload size={12} />
              <span>{t('r5b45.disclosures.importPtrBtn')}</span>
            </button>
          </div>

          {ptrImportOpen ? (
            <div className="flex flex-col gap-2 rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              <textarea
                rows={3}
                data-testid="disclosures-ptr-import-textarea"
                value={ptrRawText}
                onChange={(e) => setPtrRawText(e.target.value)}
                placeholder={t('r5b45.disclosures.importPtrPlaceholder')}
                className="fv-input !h-auto py-2 font-mono !text-[11.5px]"
              />
              <button
                type="button"
                onClick={() => void handleImportPtr()}
                className="fv-btn fv-btn-primary self-start !h-7 !text-[11.5px]"
              >
                {t('r5b45.disclosures.importPtrSubmit')}
              </button>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            {ptrGrouped.map((grp) => (
              <div key={grp.person} className="rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {grp.person}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {grp.chamber} · {grp.party}
                    </div>
                  </div>
                  <Badge tone="neutral">{t('r5b45.disclosures.tradeCount', { count: grp.trades.length })}</Badge>
                </div>
                <div className="mt-2 flex flex-col gap-1 text-[11.5px] font-mono">
                  {grp.trades.map((tr) => (
                    <div key={tr.id} className="flex items-center justify-between gap-2">
                      <span style={{ color: 'var(--accent)' }}>
                        {tr.symbol} · {tr.txType} ({tr.tradeDate})
                      </span>
                      <span style={{ color: 'var(--ink-primary)' }}>{tr.amountRange}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  )
}
