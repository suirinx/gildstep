import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  Bell,
  BellRing,
  Building2,
  ExternalLink,
  Landmark,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
  UserCheck,
  X
} from 'lucide-react'
import {
  BASELINE_13F_INSTITUTIONS,
  BASELINE_CONGRESS_DISCLOSURES,
  BASELINE_INSIDER_FORM4_DISCLOSURES
} from '@shared/engine/marketIntelligencePack'
import type {
  CongressMemberDetailDto,
  CuratedForm4ExecutiveDto,
  CuratedPtrPoliticianDto,
  Flagship13fInstitutionDto,
  Form4ExecutiveActivityGroupDto,
  InstitutionStyleGroupDto,
  PtrImportedFilingRecordDto,
  Sec13fHoldingChangeKindDto,
  Sec13fQuarterlyDiffDto
} from '@shared/schemas/round5PreloadTypes'
import type { AgentAnalyzeDisclosureResult } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'

type DisclosuresTab = '13f' | 'form4' | 'ptr'
type HoldingFilterKind = 'all' | 'new' | 'increased' | 'decreased' | 'exited'

export interface InstitutionDirectoryItem {
  id: string
  cik: string
  displayNameZh: string
  displayNameEn: string
  managerZh: string
  managerEn: string
  style: InstitutionStyleGroupDto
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
  initial13fDetail?: Sec13fQuarterlyDiffDto | null
  initialForm4Exec?: CuratedForm4ExecutiveDto | null
  initialForm4Groups?: readonly Form4ExecutiveActivityGroupDto[]
  initialPtrDirectory?: readonly CuratedPtrPoliticianDto[]
  initialCongressDetail?: CongressMemberDetailDto | null
}

const ZH_TO_EN_POLITICIAN_MAP: ReadonlyMap<string, string> = new Map(
  BASELINE_CONGRESS_DISCLOSURES.map((d) => [
    d.representativeNameZh.trim().toLowerCase(),
    d.representativeNameEn.trim()
  ])
)

const EN_TO_ZH_POLITICIAN_MAP: ReadonlyMap<string, string> = new Map(
  BASELINE_CONGRESS_DISCLOSURES.map((d) => [
    d.representativeNameEn.trim().toLowerCase(),
    d.representativeNameZh.trim()
  ])
)

/**
 * Canonicalizes a politician's name across ZH/EN sources so Chinese baseline rows
 * NEVER duplicate English live House Clerk / curated directory rows.
 */
export function canonicalizePoliticianNameEn(rawName: string): string {
  const trimmed = rawName.trim()
  if (!trimmed) return ''
  const lower = trimmed.toLowerCase()
  return ZH_TO_EN_POLITICIAN_MAP.get(lower) ?? trimmed
}

function formatUsdCompact(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd) || usd <= 0) return '—'
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(2)}B`
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(2)}M`
  if (usd >= 1e3) return `$${(usd / 1e3).toFixed(1)}K`
  return `$${usd.toFixed(0)}`
}

const STYLE_GROUPS: readonly InstitutionStyleGroupDto[] = [
  'long_term_value',
  'growth',
  'macro_multi_strategy',
  'quant_other'
]

function buildBaselineInstitutions(): InstitutionDirectoryItem[] {
  return BASELINE_13F_INSTITUTIONS.map((inst, idx) => ({
    id: inst.id,
    cik: inst.cik,
    displayNameZh: inst.nameZh,
    displayNameEn: inst.nameEn,
    managerZh: inst.managerZh,
    managerEn: inst.managerEn,
    style: STYLE_GROUPS[idx % STYLE_GROUPS.length],
    secSubmissionsUrl: `https://www.sec.gov/edgar/browse/?CIK=${inst.cik}`,
    holdings: inst.topPositions.map((h) => ({
      symbol: h.symbol,
      name: h.companyName,
      weightBps: h.weightBps,
      sharesChangePct:
        h.action === 'new' ? 100 : h.action === 'exited' ? -100 : null,
      weightDeltaPpt: h.qoqWeightDeltaBps / 100,
      action: h.action
    }))
  }))
}

async function openExternalPublicUrl(url: string | null | undefined): Promise<void> {
  if (!url) return
  const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
  if (r5?.openPublicUrl) {
    await r5.openPublicUrl(url)
  }
}

function actionBadgeTone(kind: Sec13fHoldingChangeKindDto | string | undefined): BadgeTone {
  if (kind === 'new' || kind === 'increased') return 'ok'
  if (kind === 'decreased' || kind === 'exited') return 'danger'
  return 'neutral'
}

export function DisclosuresDirectoryPanel({
  initialTab = '13f',
  initialInstitutions,
  initial13fDetail = null,
  initialForm4Exec = null,
  initialForm4Groups,
  initialPtrDirectory,
  initialCongressDetail = null
}: DisclosuresDirectoryPanelProps) {
  const { t, i18n } = useTranslation('v1')
  const isZh = i18n.language.toLowerCase().startsWith('zh')
  const positions = useAppStore((s) => s.positions)
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const canUseAgentSynthesis = Boolean(
    agentFeatureConfig.enhancementsEnabled && agentFeatureConfig.toggles.disclosuresSynthesis
  )

  const [activeTab, setActiveTab] = useState<DisclosuresTab>(initialTab)
  const [institutions, setInstitutions] = useState<InstitutionDirectoryItem[]>(() =>
    initialInstitutions ? [...initialInstitutions] : buildBaselineInstitutions()
  )
  const [selectedInstId, setSelectedInstId] = useState<string>(
    () => (initialInstitutions?.[0] ?? buildBaselineInstitutions()[0])?.id ?? ''
  )
  const [detailByCik, setDetailByCik] = useState<Record<string, Sec13fQuarterlyDiffDto>>(() =>
    initial13fDetail ? { [initial13fDetail.cik]: initial13fDetail } : {}
  )
  const [loading13fCik, setLoading13fCik] = useState<string | null>(null)
  const [holdingFilter, setHoldingFilter] = useState<HoldingFilterKind>('all')
  const [subscribedIds, setSubscribedIds] = useState<string[]>([])
  const [customCikOpen, setCustomCikOpen] = useState(false)
  const [customCik, setCustomCik] = useState('')
  const [customName, setCustomName] = useState('')

  // Form 4 directory & live clickable detail
  const [form4Directory, setForm4Directory] = useState<CuratedForm4ExecutiveDto[]>([])
  const [selectedForm4Exec, setSelectedForm4Exec] = useState<CuratedForm4ExecutiveDto | null>(
    initialForm4Exec
  )
  const [form4ActivityGroups, setForm4ActivityGroups] = useState<Form4ExecutiveActivityGroupDto[]>(
    () => (initialForm4Groups ? [...initialForm4Groups] : [])
  )
  const [form4OnlyThisExec, setForm4OnlyThisExec] = useState(true)
  const [loadingForm4, setLoadingForm4] = useState(false)

  // PTR directory, House Clerk 2026 live detail, strict import & Agent synthesis
  const [ptrDirectory, setPtrDirectory] = useState<CuratedPtrPoliticianDto[]>(() =>
    initialPtrDirectory ? [...initialPtrDirectory] : []
  )
  const [selectedPtrPerson, setSelectedPtrPerson] = useState<string | null>(null)
  const [ptrHouseSearch, setPtrHouseSearch] = useState('')
  const [congressDetail, setCongressDetail] = useState<CongressMemberDetailDto | null>(
    initialCongressDetail
  )
  const [loadingCongress, setLoadingCongress] = useState(false)
  const [agentAnalysis, setAgentAnalysis] = useState<AgentAnalyzeDisclosureResult | null>(null)
  const [analyzingDisclosure, setAnalyzingDisclosure] = useState(false)
  const [ptrImportOpen, setPtrImportOpen] = useState(false)
  const [ptrRawText, setPtrRawText] = useState('')
  const [ptrImportErrors, setPtrImportErrors] = useState<string[]>([])
  const [ptrRows, setPtrRows] = useState<PtrImportedFilingRecordDto[]>(() =>
    BASELINE_CONGRESS_DISCLOSURES.map((d) => ({
      id: d.id,
      politicianId: d.id,
      personName: d.representativeNameEn,
      chamber: 'House',
      party: 'D',
      stateDistrict: isZh ? d.chamberPartyZh : d.chamberPartyEn,
      symbol: d.symbol,
      assetDescription: d.symbol,
      tradeType: d.tradeType === 'sell' ? 'sale' : 'purchase',
      transactionDate: d.tradeDate,
      disclosureDate: d.tradeDate,
      amountRangeUsd: d.amountRangeLabel,
      officialFilingUrl: 'https://disclosures-clerk.house.gov/'
    }))
  )

  const mapFlagshipDto = (dto: Flagship13fInstitutionDto): InstitutionDirectoryItem => ({
    id: dto.id,
    cik: dto.cik,
    displayNameZh: dto.displayNameZh,
    displayNameEn: dto.displayNameEn,
    managerZh: dto.managerZh,
    managerEn: dto.managerEn,
    style: dto.style,
    secSubmissionsUrl: dto.secSubmissionsUrl
  })

  const loadDirectory = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge) return
    try {
      const [dirRes, subsRes, form4Res, ptrRes] = await Promise.all([
        bridge.fetch13fDirectory?.(),
        bridge.listDisclosureSubscriptions?.(),
        bridge.fetchForm4Directory?.(),
        bridge.fetchPtrDirectory?.()
      ])
      if (dirRes && dirRes.ok && dirRes.data && Array.isArray(dirRes.data.institutions) && dirRes.data.institutions.length > 0) {
        const mapped = dirRes.data.institutions.map(mapFlagshipDto)
        setInstitutions(mapped)
        setSelectedInstId((prev) =>
          mapped.some((m) => m.id === prev) ? prev : mapped[0].id
        )
      }
      if (subsRes && subsRes.ok && Array.isArray(subsRes.data)) {
        setSubscribedIds(subsRes.data.map((s) => s.entityId))
      }
      if (form4Res && form4Res.ok && form4Res.data && Array.isArray(form4Res.data.executives)) {
        setForm4Directory(form4Res.data.executives)
      }
      if (ptrRes && ptrRes.ok && ptrRes.data && Array.isArray(ptrRes.data.politicians)) {
        setPtrDirectory(ptrRes.data.politicians)
      }
    } catch {
      // Retain baseline directory cleanly
    }
  }, [])

  useEffect(() => {
    if (!initialInstitutions) {
      void loadDirectory()
    }
  }, [initialInstitutions, loadDirectory])

  const selectedInst = useMemo(
    () => institutions.find((i) => i.id === selectedInstId) ?? institutions[0] ?? null,
    [institutions, selectedInstId]
  )

  const load13fDetail = useCallback(async (inst: InstitutionDirectoryItem) => {
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge?.fetch13fDetail) return
    setLoading13fCik(inst.cik)
    try {
      const res = await bridge.fetch13fDetail({
        cik: inst.cik,
        filerNameOverride: inst.displayNameEn
      })
      if (res && res.ok && res.data) {
        setDetailByCik((prev) => ({ ...prev, [inst.cik]: res.data }))
      }
    } catch {
      // Honest degraded UI
    } finally {
      setLoading13fCik((prev) => (prev === inst.cik ? null : prev))
    }
  }, [])

  useEffect(() => {
    if (activeTab !== '13f' || !selectedInst) return
    if (detailByCik[selectedInst.cik]) return
    if (initialInstitutions) return
    void load13fDetail(selectedInst)
  }, [activeTab, detailByCik, initialInstitutions, load13fDetail, selectedInst])

  const activeLiveDetail = selectedInst ? detailByCik[selectedInst.cik] ?? null : null

  const normalized13fRows = useMemo(() => {
    if (activeLiveDetail) {
      return activeLiveDetail.holdings.map((h) => ({
        key: `${h.cusip}:${h.symbol}`,
        symbol: h.symbol,
        name: h.issuerName,
        weightBps: h.currentWeightBps,
        shareChangePct: h.shareChangePct,
        weightDeltaPpt: h.weightChangePpt,
        changeKind: h.changeKind,
        valueThousandsUsd: h.currentValueThousandsUsd
      }))
    }
    return (selectedInst?.holdings ?? []).map((h, i) => ({
      key: `${h.symbol}:${i}`,
      symbol: h.symbol,
      name: h.name,
      weightBps: h.weightBps,
      shareChangePct: h.sharesChangePct ?? null,
      weightDeltaPpt: h.weightDeltaPpt ?? null,
      changeKind: (h.action ?? 'unchanged') as Sec13fHoldingChangeKindDto,
      valueThousandsUsd: null as number | null
    }))
  }, [activeLiveDetail, selectedInst])

  const filtered13fRows = useMemo(() => {
    if (holdingFilter === 'all') return normalized13fRows
    return normalized13fRows.filter((r) => r.changeKind === holdingFilter)
  }, [holdingFilter, normalized13fRows])

  const diffKpis = useMemo(() => {
    let newCount = 0
    let incCount = 0
    let decCount = 0
    let exitCount = 0
    let largestAdd: { symbol: string; delta: number } | null = null
    let largestCut: { symbol: string; delta: number } | null = null
    for (const h of normalized13fRows) {
      if (h.changeKind === 'new') newCount += 1
      else if (h.changeKind === 'increased') incCount += 1
      else if (h.changeKind === 'decreased') decCount += 1
      else if (h.changeKind === 'exited') exitCount += 1
      const d = h.weightDeltaPpt ?? 0
      if (d > 0 && (!largestAdd || d > largestAdd.delta)) largestAdd = { symbol: h.symbol, delta: d }
      if (d < 0 && (!largestCut || d < largestCut.delta)) largestCut = { symbol: h.symbol, delta: d }
    }
    return { newCount, incCount, decCount, exitCount, largestAdd, largestCut }
  }, [normalized13fRows])

  const handleOpenForm4Executive = async (
    exec: CuratedForm4ExecutiveDto,
    onlyThisOverride?: boolean
  ) => {
    const onlyThis = onlyThisOverride ?? form4OnlyThisExec
    setSelectedForm4Exec(exec)
    setForm4ActivityGroups([])
    setAgentAnalysis(null)
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge?.fetchForm4Activity) return
    setLoadingForm4(true)
    try {
      const res = await bridge.fetchForm4Activity({
        companyCik: exec.companyCik || undefined,
        symbol: exec.symbol,
        personName: onlyThis ? exec.personName : undefined,
        includeAllInsiders: !onlyThis,
        maxFilings: 15
      })
      if (res && res.ok && res.data && Array.isArray(res.data.groups)) {
        setForm4ActivityGroups(res.data.groups)
      }
    } catch {
      // Honest empty detail state
    } finally {
      setLoadingForm4(false)
    }
  }

  const heldUsSymbols = useMemo(() => {
    const seen = new Set<string>()
    const out: Array<{ symbol: string; name: string }> = []
    for (const p of positions) {
      if (p.quantityScaled <= 0 || p.asset.market !== 'US') continue
      const sym = p.asset.symbol.trim().toUpperCase()
      if (!sym || seen.has(sym)) continue
      seen.add(sym)
      out.push({ symbol: sym, name: p.asset.name })
    }
    return out
  }, [positions])

  const loadCongressDetail = async (queryText: string) => {
    const clean = queryText.trim()
    if (!clean) return
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!bridge?.fetchCongressMemberDetail) return
    setLoadingCongress(true)
    setAgentAnalysis(null)
    try {
      const tokens = clean.split(/\s+/)
      const lastName = tokens.length >= 2 ? tokens[tokens.length - 1] : clean
      const res = await bridge.fetchCongressMemberDetail({
        query: clean,
        lastName,
        maxPdfs: 6
      })
      if (res && res.ok && res.data) {
        setCongressDetail(res.data)
      }
    } catch {
      // keep existing state
    } finally {
      setLoadingCongress(false)
    }
  }

  const handleAnalyzeWithAgent = async (
    filingKind: '13f' | 'form4' | 'congress_ptr',
    entityName: string,
    tickers: string[],
    publicExcerptText: string
  ) => {
    const api = typeof window !== 'undefined' ? window.folioApi : undefined
    if (!api?.analyzeDisclosureWithAgent) return
    setAnalyzingDisclosure(true)
    try {
      const res = await api.analyzeDisclosureWithAgent({
        filingKind,
        entityName,
        tickers: tickers.slice(0, 20),
        publicExcerptText: publicExcerptText.slice(0, 4000),
        locale: isZh ? 'zh-CN' : 'en'
      })
      if (res && res.ok && res.data) {
        setAgentAnalysis(res.data)
      }
    } catch {
      // ignore transient error
    } finally {
      setAnalyzingDisclosure(false)
    }
  }

  const form4ExecutivesList: CuratedForm4ExecutiveDto[] = useMemo(() => {
    if (form4Directory.length > 0) return form4Directory
    const seen = new Set<string>()
    const out: CuratedForm4ExecutiveDto[] = []
    for (const row of BASELINE_INSIDER_FORM4_DISCLOSURES) {
      const key = `${row.symbol}:${row.insiderName}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        id: key,
        personName: row.insiderName,
        companyName: row.symbol,
        symbol: row.symbol,
        companyCik: '',
        roleZh: row.roleZh,
        roleEn: row.roleEn,
        secCompanyUrl: 'https://www.sec.gov/edgar/searchedgar/companysearch'
      })
    }
    return out
  }, [form4Directory])

  const ptrGrouped = useMemo(() => {
    const map = new Map<
      string,
      {
        canonicalKey: string
        personEn: string
        displayName: string
        chamber: string
        party: string
        officialUrl: string
        trades: PtrImportedFilingRecordDto[]
      }
    >()
    const formatDisplayName = (enName: string): string => {
      const zhName = EN_TO_ZH_POLITICIAN_MAP.get(enName.toLowerCase())
      return isZh && zhName ? `${zhName} (${enName})` : enName
    }
    for (const pol of ptrDirectory) {
      const enName = canonicalizePoliticianNameEn(pol.personName)
      const key = enName.toLowerCase()
      map.set(key, {
        canonicalKey: key,
        personEn: enName,
        displayName: formatDisplayName(enName),
        chamber: pol.chamber,
        party: `${pol.party}-${pol.stateDistrict}`,
        officialUrl: pol.officialDisclosureUrl,
        trades: []
      })
    }
    for (const r of ptrRows) {
      const enName = canonicalizePoliticianNameEn(r.personName)
      const key = enName.toLowerCase()
      const cur = map.get(key)
      if (cur) {
        cur.trades.push(r)
      } else {
        map.set(key, {
          canonicalKey: key,
          personEn: enName,
          displayName: formatDisplayName(enName),
          chamber: r.chamber,
          party: r.stateDistrict || r.party,
          officialUrl: r.officialFilingUrl,
          trades: [r]
        })
      }
    }
    return Array.from(map.values())
  }, [isZh, ptrDirectory, ptrRows])

  const selectedPtrGroup = useMemo(
    () =>
      ptrGrouped.find(
        (g) => g.canonicalKey === selectedPtrPerson || g.personEn === selectedPtrPerson
      ) ?? null,
    [ptrGrouped, selectedPtrPerson]
  )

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
      const res = await bridge.addCustomCik({
        cik: padded,
        displayNameZh: name,
        displayNameEn: name,
        style: 'quant_other'
      })
      if (res && res.ok && res.data && Array.isArray(res.data.institutions)) {
        const mapped = res.data.institutions.map(mapFlagshipDto)
        setInstitutions(mapped)
        const found = mapped.find((m) => m.cik === padded)
        if (found) setSelectedInstId(found.id)
        setCustomCik('')
        setCustomName('')
        setCustomCikOpen(false)
        return
      }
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
    setPtrImportErrors([])
    if (!ptrRawText.trim()) return
    const bridge = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (bridge?.importPtrFile) {
      const res = await bridge.importPtrFile({ rawJsonText: ptrRawText })
      if (res && res.ok && res.data) {
        if (res.data.errors.length > 0) {
          setPtrImportErrors(res.data.errors)
        }
        if (res.data.records.length > 0) {
          setPtrRows((prev) => [...res.data.records, ...prev])
        }
        if (res.data.errors.length === 0) {
          setPtrRawText('')
          setPtrImportOpen(false)
        }
        return
      }
      setPtrImportErrors([res && !res.ok ? res.message : t('r6.disclosures.ptrImportInvalid')])
      return
    }
    // Strict client validation when IPC unavailable: REJECT incomplete rows instead of fabricating defaults!
    try {
      const parsed = JSON.parse(ptrRawText) as unknown
      if (!Array.isArray(parsed)) {
        setPtrImportErrors([t('r6.disclosures.ptrImportInvalid')])
        return
      }
      const errors: string[] = []
      const valid: PtrImportedFilingRecordDto[] = []
      parsed.forEach((raw, idx) => {
        const r = raw as Record<string, unknown>
        const person = typeof r.personName === 'string' ? r.personName.trim() : typeof r.politician === 'string' ? r.politician.trim() : ''
        const symbol = typeof r.symbol === 'string' ? r.symbol.trim().toUpperCase() : ''
        const amountRangeUsd = typeof r.amountRangeUsd === 'string' ? r.amountRangeUsd.trim() : typeof r.amountRange === 'string' ? r.amountRange.trim() : ''
        const transactionDate = typeof r.transactionDate === 'string' ? r.transactionDate.trim() : typeof r.tradeDate === 'string' ? r.tradeDate.trim() : ''
        if (!person || !symbol || !amountRangeUsd || !/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) {
          errors.push(`Row #${idx + 1}: missing required personName / symbol / amountRangeUsd / YYYY-MM-DD transactionDate`)
          return
        }
        valid.push({
          id: `ptr-imp-${Date.now()}-${idx}`,
          politicianId: `ptr-${person.toLowerCase().replace(/\s+/g, '-')}`,
          personName: person,
          chamber: r.chamber === 'Senate' ? 'Senate' : 'House',
          party: r.party === 'R' ? 'R' : r.party === 'I' ? 'I' : 'D',
          stateDistrict: typeof r.stateDistrict === 'string' ? r.stateDistrict : '',
          symbol,
          assetDescription: typeof r.assetDescription === 'string' ? r.assetDescription : symbol,
          tradeType: r.tradeType === 'sale' || r.txType === 'sell' ? 'sale' : 'purchase',
          transactionDate,
          disclosureDate: typeof r.disclosureDate === 'string' ? r.disclosureDate : transactionDate,
          amountRangeUsd,
          officialFilingUrl: 'https://disclosures-clerk.house.gov/'
        })
      })
      if (errors.length > 0) {
        setPtrImportErrors(errors)
      }
      if (valid.length > 0) {
        setPtrRows((prev) => [...valid, ...prev])
      }
      if (errors.length === 0) {
        setPtrRawText('')
        setPtrImportOpen(false)
      }
    } catch {
      setPtrImportErrors([t('r6.disclosures.ptrImportInvalid')])
    }
  }

  const styleTitle = (style: InstitutionStyleGroupDto): string => {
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

  const actionLabel = (kind: Sec13fHoldingChangeKindDto): string => {
    switch (kind) {
      case 'new':
        return t('r5b45.disclosures.kpiNew')
      case 'increased':
        return t('r5b45.disclosures.kpiIncreased')
      case 'decreased':
        return t('r5b45.disclosures.kpiDecreased')
      case 'exited':
        return t('r5b45.disclosures.kpiExited')
      case 'no_prior_quarter':
        return t('r6.disclosures.noPriorShort')
      default:
        return t('r6.disclosures.unchanged')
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

      {/* TAB 1: 22 Live-Verified 13F Institutions Directory + Full Filterable Detail */}
      {activeTab === '13f' ? (
        <div data-testid="disclosures-13f-pane" className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Style-Grouped Institutions + Add Custom CIK */}
          <div className="flex flex-col gap-3 lg:col-span-5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r6.disclosures.institutionCount', { count: String(institutions.length) })}
              </span>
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

            <div className="flex max-h-[440px] flex-col gap-2.5 overflow-y-auto pr-1">
              {STYLE_GROUPS.map((style) => {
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
                          onClick={() => {
                            setSelectedInstId(inst.id)
                            setHoldingFilter('all')
                            void load13fDetail(inst)
                          }}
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

          {/* Right: Full Filterable 13F Quarterly Diff Detail */}
          <div className="flex flex-col gap-3 lg:col-span-7">
            {selectedInst ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {isZh ? selectedInst.displayNameZh : selectedInst.displayNameEn}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {isZh ? selectedInst.managerZh : selectedInst.managerEn} · CIK {selectedInst.cik}
                      {activeLiveDetail ? ` · ${activeLiveDetail.reportPeriod}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={loading13fCik === selectedInst.cik}
                      onClick={() => void load13fDetail(selectedInst)}
                      className="fv-icon-btn !h-7 !w-7"
                      aria-label={t('r5b23.marketHome.refreshAll')}
                    >
                      <RefreshCw size={12.5} className={loading13fCik === selectedInst.cik ? 'animate-spin' : ''} />
                    </button>
                    <button
                      type="button"
                      data-testid="disclosure-13f-subscribe-btn"
                      onClick={() =>
                        void handleToggleSub(
                          'institution_13f',
                          selectedInst.cik,
                          selectedInst.displayNameEn
                        )
                      }
                      className={`fv-btn !h-7 !px-2.5 !text-[11.5px] ${
                        subscribedIds.includes(selectedInst.cik) ? 'fv-btn-primary' : ''
                      }`}
                    >
                      {subscribedIds.includes(selectedInst.cik) ? (
                        <BellRing size={12} />
                      ) : (
                        <Bell size={12} />
                      )}
                      <span>
                        {subscribedIds.includes(selectedInst.cik)
                          ? t('r5b45.disclosures.subscribedBtn')
                          : t('r5b45.disclosures.subscribeBtn')}
                      </span>
                    </button>
                    {selectedInst.secSubmissionsUrl || activeLiveDetail?.secFilingUrl ? (
                      <button
                        type="button"
                        data-testid="disclosure-13f-open-sec-btn"
                        onClick={() =>
                          void openExternalPublicUrl(
                            activeLiveDetail?.secFilingUrl ?? selectedInst.secSubmissionsUrl
                          )
                        }
                        className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
                      >
                        <ExternalLink size={12} />
                        <span>{t('r5b45.disclosures.secOfficialBtn')}</span>
                      </button>
                    ) : null}
                  </div>
                </div>

                {activeLiveDetail?.comparisonStatus === 'prior_unavailable' ? (
                  <div
                    data-testid="disclosure-13f-prior-unavailable-banner"
                    className="flex items-center gap-2 rounded-[7px] border px-3 py-2 text-[11.5px]"
                    style={{
                      backgroundColor: 'var(--status-warn-soft)',
                      borderColor: 'var(--status-warn-border)',
                      color: 'var(--ink-primary)'
                    }}
                  >
                    <AlertTriangle size={14} style={{ color: 'var(--status-warn)' }} />
                    <span>{t('r6.disclosures.priorUnavailableBanner')}</span>
                  </div>
                ) : null}

                {/* 4-KPI Diff Summary (matches rows 100%) */}
                <div data-testid="disclosures-13f-kpis" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: t('r5b45.disclosures.kpiNew'), val: diffKpis.newCount, tone: 'var(--pnl-up)' },
                    { label: t('r5b45.disclosures.kpiIncreased'), val: diffKpis.incCount, tone: 'var(--pnl-up)' },
                    { label: t('r5b45.disclosures.kpiDecreased'), val: diffKpis.decCount, tone: 'var(--pnl-down)' },
                    { label: t('r5b45.disclosures.kpiExited'), val: diffKpis.exitCount, tone: 'var(--pnl-down)' }
                  ].map((k) => (
                    <div
                      key={k.label}
                      className="rounded-[7px] border px-2.5 py-2"
                      style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                    >
                      <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{k.label}</div>
                      <div className="font-mono text-[16px] font-semibold tabular-nums" style={{ color: k.tone }}>
                        {k.val}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Filter Pills: All | New | Increased | Decreased | Exited */}
                <div className="fv-segmented flex-wrap self-start">
                  {(
                    [
                      { id: 'all', label: t('r6.disclosures.filterAll') },
                      { id: 'new', label: t('r5b45.disclosures.kpiNew') },
                      { id: 'increased', label: t('r5b45.disclosures.kpiIncreased') },
                      { id: 'decreased', label: t('r5b45.disclosures.kpiDecreased') },
                      { id: 'exited', label: t('r5b45.disclosures.kpiExited') }
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      data-testid={`disclosure-13f-filter-${f.id}`}
                      data-active={holdingFilter === f.id ? 'true' : 'false'}
                      onClick={() => setHoldingFilter(f.id)}
                      className="fv-segmented-btn !h-6 !px-2 !text-[11px]"
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Full Holdings Table — Separate Share % Change vs Weight Delta (percentage points) */}
                <div className="max-h-[360px] overflow-auto rounded-[8px] border" style={{ borderColor: 'var(--border-hairline)' }}>
                  <table className="w-full border-collapse text-[11.5px]">
                    <thead>
                      <tr className="border-b text-left" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
                        <th className="px-2.5 py-1.5 font-medium">{t('r5b45.disclosures.colHolding')}</th>
                        <th className="px-2.5 py-1.5 font-medium">{t('r6.disclosures.colStatus')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('r5b45.disclosures.colWeight')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('r5b45.disclosures.colSharesDelta')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('r5b45.disclosures.colWeightDelta')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y font-mono tabular-nums" style={{ borderColor: 'var(--border-hairline)' }}>
                      {filtered13fRows.map((h) => (
                        <tr key={h.key} data-testid={`disclosure-13f-holding-${h.symbol}`}>
                          <td className="px-2.5 py-1.5 font-sans">
                            <span className="font-mono font-semibold" style={{ color: 'var(--accent)' }}>
                              {h.symbol}
                            </span>{' '}
                            <span style={{ color: 'var(--ink-secondary)' }}>{h.name}</span>
                          </td>
                          <td className="px-2.5 py-1.5 font-sans">
                            <Badge tone={actionBadgeTone(h.changeKind)}>
                              {actionLabel(h.changeKind)}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-1.5 text-right" style={{ color: 'var(--ink-primary)' }}>
                            {(h.weightBps / 100).toFixed(2)}%
                          </td>
                          <td
                            className="px-2.5 py-1.5 text-right"
                            style={{
                              color:
                                h.shareChangePct === null
                                  ? 'var(--ink-muted)'
                                  : h.shareChangePct > 0
                                    ? 'var(--pnl-up)'
                                    : h.shareChangePct < 0
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-secondary)'
                            }}
                          >
                            {h.shareChangePct !== null
                              ? `${h.shareChangePct > 0 ? '+' : ''}${h.shareChangePct.toFixed(1)}%`
                              : '—'}
                          </td>
                          <td
                            className="px-2.5 py-1.5 text-right"
                            style={{
                              color:
                                h.weightDeltaPpt === null
                                  ? 'var(--ink-muted)'
                                  : h.weightDeltaPpt > 0
                                    ? 'var(--pnl-up)'
                                    : h.weightDeltaPpt < 0
                                      ? 'var(--pnl-down)'
                                      : 'var(--ink-secondary)'
                            }}
                          >
                            {h.weightDeltaPpt !== null
                              ? `${h.weightDeltaPpt > 0 ? '+' : ''}${h.weightDeltaPpt.toFixed(2)} ${t('r6.units.pctPoints')}`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : null}
          </div>
        </div>
      ) : activeTab === 'form4' ? (
        /* TAB 2: Form 4 Executives — Click ANY row or Held US ticker to open live SEC Form 4 holdings & trades */
        <div data-testid="disclosures-form4-pane" className="grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="flex flex-col gap-2 lg:col-span-5">
            {heldUsSymbols.length > 0 ? (
              <div
                data-testid="form4-held-us-strip"
                className="flex flex-col gap-1.5 rounded-[8px] border p-2.5"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="text-[10.5px] font-semibold" style={{ color: 'var(--accent)' }}>
                  {t('r7.disclosures.heldUsTickersTitle')}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {heldUsSymbols.map((h) => (
                    <button
                      key={h.symbol}
                      type="button"
                      data-testid={`form4-held-chip-${h.symbol}`}
                      onClick={() =>
                        void handleOpenForm4Executive(
                          {
                            id: `held-${h.symbol}`,
                            personName: h.symbol,
                            companyName: h.name,
                            symbol: h.symbol,
                            companyCik: '',
                            roleZh: t('r7.disclosures.allCompanyInsiders'),
                            roleEn: t('r7.disclosures.allCompanyInsiders'),
                            secCompanyUrl: `https://www.sec.gov/edgar/browse/?CIK=${encodeURIComponent(h.symbol)}`
                          },
                          false
                        )
                      }
                      className="fv-btn !h-6 !px-2 font-mono !text-[11px]"
                    >
                      {h.symbol}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1">
              {form4ExecutivesList.map((exec) => {
                const active = selectedForm4Exec?.id === exec.id
                return (
                  <div
                    key={exec.id}
                    data-testid={`form4-exec-row-${exec.symbol}`}
                    className="flex items-center justify-between gap-2 rounded-[8px] border p-2.5"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => void handleOpenForm4Executive(exec)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {exec.personName} · {exec.symbol}
                      </div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {isZh ? exec.roleZh : exec.roleEn} · {exec.companyName}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleSub('insider_form4', exec.id, exec.personName)}
                      className={`fv-btn !h-6 !px-2 !text-[11px] ${
                        subscribedIds.includes(exec.id) ? 'fv-btn-primary' : ''
                      }`}
                    >
                      {subscribedIds.includes(exec.id)
                        ? t('r5b45.disclosures.subscribedBtn')
                        : t('r5b45.disclosures.subscribeBtn')}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          <div
            data-testid="disclosures-form4-detail"
            className="flex flex-col gap-2.5 rounded-[8px] border p-3.5 lg:col-span-7"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            {selectedForm4Exec ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {selectedForm4Exec.personName} ({selectedForm4Exec.symbol})
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {isZh ? selectedForm4Exec.roleZh : selectedForm4Exec.roleEn} · {selectedForm4Exec.companyName}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="fv-segmented">
                      <button
                        type="button"
                        data-testid="form4-scope-exec"
                        data-active={form4OnlyThisExec ? 'true' : undefined}
                        onClick={() => {
                          setForm4OnlyThisExec(true)
                          void handleOpenForm4Executive(selectedForm4Exec, true)
                        }}
                        className="fv-segmented-btn !h-6 !px-2 !text-[10.5px]"
                      >
                        {t('r7.disclosures.onlyThisExec')}
                      </button>
                      <button
                        type="button"
                        data-testid="form4-scope-all"
                        data-active={!form4OnlyThisExec ? 'true' : undefined}
                        onClick={() => {
                          setForm4OnlyThisExec(false)
                          void handleOpenForm4Executive(selectedForm4Exec, false)
                        }}
                        className="fv-segmented-btn !h-6 !px-2 !text-[10.5px]"
                      >
                        {t('r7.disclosures.allCompanyInsiders')}
                      </button>
                    </div>
                    <button
                      type="button"
                      data-testid="form4-open-sec-btn"
                      onClick={() => void openExternalPublicUrl(selectedForm4Exec.secCompanyUrl)}
                      className="fv-btn !h-7 !px-2.5 !text-[11px]"
                    >
                      <ExternalLink size={12} />
                      <span>{t('r5b45.disclosures.secOfficialBtn')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedForm4Exec(null)}
                      className="fv-icon-btn !h-6 !w-6"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
                {loadingForm4 ? (
                  <div className="py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('r6.search.searching')}
                  </div>
                ) : form4ActivityGroups.length === 0 ? (
                  <div className="py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('r6.disclosures.form4NoLiveFilings')}
                  </div>
                ) : (
                  <div className="flex max-h-[380px] flex-col gap-2 overflow-y-auto">
                    {form4ActivityGroups.map((grp) => (
                      <div
                        key={grp.personKey}
                        data-testid={`form4-group-${grp.personKey}`}
                        className="flex flex-col gap-1.5 rounded-[6px] border p-2.5"
                        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {grp.personName} · {grp.role}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                            {grp.latestSharesOwnedFollowing !== null ? (
                              <Badge tone="accent">
                                <span data-testid={`form4-shares-owned-${grp.personKey}`}>
                                  {t('r7.disclosures.currentSharesHeld')}:{' '}
                                  {Math.round(grp.latestSharesOwnedFollowing).toLocaleString()}
                                </span>
                              </Badge>
                            ) : null}
                            {grp.estimatedHoldingValueUsd !== null && grp.estimatedHoldingValueUsd > 0 ? (
                              <Badge tone="neutral">
                                <span data-testid={`form4-est-val-${grp.personKey}`}>
                                  {t('r7.disclosures.estimatedHoldingValue')}:{' '}
                                  {formatUsdCompact(grp.estimatedHoldingValueUsd)}
                                </span>
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                        {grp.trades.map((tr) => (
                          <div key={`${tr.accessionNo}-${tr.tradeDate}-${tr.shares}`} className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                            <span style={{ color: 'var(--ink-secondary)' }}>
                              {tr.tradeDate} · [{tr.transactionCode}] {tr.actionKind} · {tr.shares.toLocaleString()}
                              {tr.pricePerShareUsd !== null ? ` @ $${tr.pricePerShareUsd.toFixed(2)}` : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => void openExternalPublicUrl(tr.secFilingUrl)}
                              className="inline-flex items-center gap-1 font-sans text-[10.5px]"
                              style={{ color: 'var(--accent)' }}
                            >
                              <ExternalLink size={10.5} />
                              <span>SEC</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                {t('r6.disclosures.selectForm4Hint')}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* TAB 3: Congress PTR — Live Official House Clerk 2026FD Index + Electronic PDF Parser + Deduped ZH/EN Politicians */
        <div data-testid="disclosures-ptr-pane" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r5b45.disclosures.ptrComplianceNote')}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  data-testid="ptr-house-search-input"
                  value={ptrHouseSearch}
                  onChange={(e) => setPtrHouseSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void loadCongressDetail(ptrHouseSearch)
                  }}
                  placeholder={t('r7.disclosures.searchHousePlaceholder')}
                  className="fv-input !h-7 w-[220px] !text-[11.5px]"
                />
                <button
                  type="button"
                  data-testid="ptr-house-search-btn"
                  disabled={loadingCongress || !ptrHouseSearch.trim()}
                  onClick={() => void loadCongressDetail(ptrHouseSearch)}
                  className="fv-btn !h-7 !px-2.5 !text-[11px]"
                >
                  <Search size={11.5} />
                  <span>{t('r7.disclosures.searchHouseBtn')}</span>
                </button>
              </div>
              <button
                type="button"
                data-testid="disclosures-import-ptr-btn"
                onClick={() => setPtrImportOpen((v) => !v)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <Upload size={12} />
                <span>{t('r5b45.disclosures.importPtrBtn')}</span>
              </button>
            </div>
          </div>

          {ptrImportOpen ? (
            <div className="flex flex-col gap-2 rounded-[8px] border p-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
              <textarea
                data-testid="disclosures-ptr-textarea"
                rows={3}
                value={ptrRawText}
                onChange={(e) => setPtrRawText(e.target.value)}
                placeholder='[{"personName":"Nancy Pelosi","symbol":"NVDA","tradeType":"purchase","amountRangeUsd":"$1,000,001 - $5,000,000","transactionDate":"2026-10-15"}]'
                className="fv-input font-mono !text-[11px]"
              />
              {ptrImportErrors.length > 0 ? (
                <div
                  data-testid="disclosures-ptr-import-error"
                  className="rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                  style={{
                    backgroundColor: 'var(--status-danger-soft)',
                    borderColor: 'var(--status-danger-border)',
                    color: 'var(--status-danger)'
                  }}
                >
                  {ptrImportErrors.join(' | ')}
                </div>
              ) : null}
              <button
                type="button"
                data-testid="disclosures-ptr-confirm-import"
                onClick={() => void handleImportPtr()}
                className="fv-btn fv-btn-primary !h-7 self-start !text-[11.5px]"
              >
                {t('r5b45.disclosures.confirmImportPtr')}
              </button>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="flex flex-col gap-2 lg:col-span-5">
              {ptrGrouped.map((grp) => {
                const active = selectedPtrGroup?.canonicalKey === grp.canonicalKey
                return (
                  <div
                    key={grp.canonicalKey}
                    data-testid={`ptr-person-row-${grp.personEn}`}
                    className="flex items-center justify-between gap-2 rounded-[8px] border p-2.5"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPtrPerson(grp.canonicalKey)
                        void loadCongressDetail(grp.personEn)
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {grp.displayName}
                      </div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {grp.chamber} · {grp.party} · {grp.trades.length}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleToggleSub('congress_ptr', grp.personEn, grp.displayName)}
                      className={`fv-btn !h-6 !px-2 !text-[11px] ${
                        subscribedIds.includes(grp.personEn) ? 'fv-btn-primary' : ''
                      }`}
                    >
                      {subscribedIds.includes(grp.personEn)
                        ? t('r5b45.disclosures.subscribedBtn')
                        : t('r5b45.disclosures.subscribeBtn')}
                    </button>
                  </div>
                )
              })}
            </div>

            <div
              data-testid="disclosures-ptr-detail"
              className="flex flex-col gap-2.5 rounded-[8px] border p-3.5 lg:col-span-7"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              {selectedPtrGroup || congressDetail ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {selectedPtrGroup?.displayName ?? congressDetail?.matchedMemberName ?? congressDetail?.query}
                      </div>
                      <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {selectedPtrGroup
                          ? `${selectedPtrGroup.chamber} · ${selectedPtrGroup.party}`
                          : congressDetail?.stateDistrict ?? ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {canUseAgentSynthesis ? (
                        <button
                          type="button"
                          data-testid="ptr-agent-analyze-btn"
                          disabled={analyzingDisclosure}
                          onClick={() =>
                            void handleAnalyzeWithAgent(
                              'congress_ptr',
                              selectedPtrGroup?.personEn ?? congressDetail?.matchedMemberName ?? 'Congress Member',
                              congressDetail?.activeDisclosedSymbols ??
                                (selectedPtrGroup?.trades.map((tr) => tr.symbol) ?? []),
                              JSON.stringify({
                                filings: congressDetail?.filings.slice(0, 5) ?? [],
                                trades: congressDetail?.extractedTrades.slice(0, 10) ?? selectedPtrGroup?.trades ?? []
                              })
                            )
                          }
                          className="fv-btn !h-7 !px-2.5 !text-[11px]"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            borderColor: 'var(--accent-border)',
                            color: 'var(--accent)'
                          }}
                        >
                          <Sparkles size={11.5} />
                          <span>
                            {analyzingDisclosure
                              ? t('r7.disclosures.agentAnalyzing')
                              : t('r7.disclosures.agentAnalyzeBtn')}
                          </span>
                        </button>
                      ) : (
                        <Badge tone="neutral">{t('r7.agentEnhancements.canEnhanceBadge')}</Badge>
                      )}
                      {selectedPtrGroup?.officialUrl ? (
                        <button
                          type="button"
                          data-testid="ptr-open-official-btn"
                          onClick={() => void openExternalPublicUrl(selectedPtrGroup.officialUrl)}
                          className="fv-btn !h-7 !px-2.5 !text-[11px]"
                        >
                          <ExternalLink size={12} />
                          <span>{t('r5b45.disclosures.secOfficialBtn')}</span>
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {agentAnalysis ? (
                    <div
                      data-testid="disclosure-agent-analysis-card"
                      className="flex flex-col gap-1 rounded-[7px] border p-2.5 text-[11.5px]"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        borderColor: 'var(--accent-border)',
                        color: 'var(--ink-primary)'
                      }}
                    >
                      <div className="font-semibold" style={{ color: 'var(--accent)' }}>
                        {t('r7.disclosures.agentAnalysisTitle')}
                      </div>
                      <div>{isZh ? agentAnalysis.summaryZh : agentAnalysis.summaryEn}</div>
                    </div>
                  ) : null}

                  {loadingCongress ? (
                    <div className="py-3 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r6.search.searching')}
                    </div>
                  ) : null}

                  {congressDetail ? (
                    <div data-testid="ptr-live-house-detail" className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="accent">
                          {t('r7.disclosures.filingCountBadge', {
                            count: String(congressDetail.filings.length)
                          })}
                        </Badge>
                        {congressDetail.activeDisclosedSymbols.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {t('r7.disclosures.activeSymbolsTitle')}:
                            </span>
                            {congressDetail.activeDisclosedSymbols.slice(0, 12).map((sym) => (
                              <Badge key={sym} tone="ok">{sym}</Badge>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      {congressDetail.extractedTrades.length > 0 ? (
                        <div className="flex flex-col gap-1">
                          <div className="text-[11px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                            {t('r7.disclosures.extractedTradesTitle')}
                          </div>
                          {congressDetail.extractedTrades.map((tr, i) => (
                            <div
                              key={`${tr.docId}-${i}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                            >
                              <span>
                                <strong className="font-mono" style={{ color: 'var(--accent)' }}>
                                  {tr.symbol ?? '—'}
                                </strong>{' '}
                                · {tr.assetDescription} · {tr.tradeType} · {tr.transactionDate ?? tr.filingDate}
                              </span>
                              {tr.amountRangeUsd ? <Badge tone="neutral">{tr.amountRangeUsd}</Badge> : null}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {congressDetail.filings.length > 0 ? (
                        <div className="flex flex-col gap-1">
                          {congressDetail.filings.slice(0, 8).map((f) => (
                            <div
                              key={f.docId}
                              data-testid={`ptr-filing-${f.docId}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11px]"
                              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono">{f.filingDate}</span>
                                <span style={{ color: 'var(--ink-secondary)' }}>
                                  {f.firstName} {f.lastName} ({f.stateDistrict})
                                </span>
                                {f.isScannedPdf ? (
                                  <Badge tone="warn">{t('r7.disclosures.scannedPdfBadge')}</Badge>
                                ) : null}
                              </div>
                              <button
                                type="button"
                                onClick={() => void openExternalPublicUrl(f.pdfUrl)}
                                className="inline-flex items-center gap-1 font-medium"
                                style={{ color: 'var(--accent)' }}
                              >
                                <ExternalLink size={11} />
                                <span>{t('r7.disclosures.openOfficialPdf')}</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {selectedPtrGroup && selectedPtrGroup.trades.length > 0 ? (
                    <div className="flex flex-col gap-1.5">
                      {selectedPtrGroup.trades.map((tr) => (
                        <div
                          key={tr.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-1.5 text-[11.5px]"
                          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                        >
                          <span>
                            <strong className="font-mono" style={{ color: 'var(--accent)' }}>
                              {tr.symbol}
                            </strong>{' '}
                            · {tr.tradeType} · {tr.transactionDate}
                          </span>
                          <Badge tone="neutral">{tr.amountRangeUsd}</Badge>
                        </div>
                      ))}
                    </div>
                  ) : !congressDetail ? (
                    <div className="py-4 text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r6.disclosures.ptrNoImportedRows')}
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="py-6 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('r6.disclosures.selectPtrHint')}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
