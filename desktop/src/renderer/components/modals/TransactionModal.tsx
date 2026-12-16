import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, Clock, Layers, Plus, RefreshCw, SlidersHorizontal, Sparkles } from 'lucide-react'
import {
  CURRENCIES,
  UNLINKED_BACKFILL_EVENT_TYPES,
  isNonInvestmentAssetClass,
  type AssetRecord,
  type CurrencyCode,
  type FxRateRecord,
  type ParsedNlActionDraft,
  type UnlinkedBackfillEventType
} from '@shared/types/domain'
import type { RecordTradeInput } from '@shared/types/ipc'
import {
  FX_SCALE,
  FX_SCALE_BIGINT,
  MoneyMathError,
  QTY_SCALE,
  calcGrossMinor,
  formatMoneyErrorLocalized,
  fromFxMicros,
  fromMinorUnits,
  fromScaledPrice,
  mulDivHalfEven,
  toFxMicros,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '@shared/engine/money'
import { useTranslation } from 'react-i18next'
import { formatDate } from '@shared/i18n'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import type { GildstepSymbolSearchItem } from '../../types/gildstepMarket'
import { Dialog } from '../common/Dialog'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { SymbolSearchCombobox } from '../common/SymbolSearchCombobox'
import { OverlapCalibrationModal } from '../onboarding/OverlapCalibrationModal'
import {
  detectOpeningSnapshotOverlap,
  type OpeningSnapshotOverlapResult
} from '../onboarding/overlapCalibration'
import { NlActionDraftCards } from '../v19/NlActionDraftCards'

const TRADE_MODE_OPTIONS = [
  'OPENING_POSITION',
  'BUY',
  'SELL',
  'CALIBRATE_SHARES',
  'DIVIDEND',
  'INTEREST',
  'DRIP',
  'FUND_SUBSCRIBE_PENDING',
  'DEPOSIT',
  'WITHDRAW',
  'FEE',
  'SPLIT',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL'
] as const

type UiTradeMode = (typeof TRADE_MODE_OPTIONS)[number]

function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/**
 * Resolves live FX quote string from store fxRates without fabricating 1:1 parity (Invariant:).
 */
function lookupLiveFxText(
  fromCurrency: CurrencyCode,
  baseCurrency: CurrencyCode,
  fxRates: FxRateRecord[]
): string {
  if (fromCurrency === baseCurrency) return '1.000000'
  const direct = fxRates.find((r) => r.pair === `${fromCurrency}/${baseCurrency}`)
  if (direct) {
    const micros = direct.manualOverrideMicros ?? direct.rateMicros
    if (micros > 0) return fromFxMicros(micros)
  }
  const inverse = fxRates.find((r) => r.pair === `${baseCurrency}/${fromCurrency}`)
  if (inverse) {
    const invMicros = inverse.manualOverrideMicros ?? inverse.rateMicros
    if (invMicros > 0) {
      const inverted = Number(mulDivHalfEven(FX_SCALE_BIGINT, FX_SCALE_BIGINT, BigInt(invMicros)))
      if (inverted > 0) return fromFxMicros(inverted)
    }
  }
  return ''
}

export type DividendThreeWayAnchor = 'gross' | 'net'

export interface DividendThreeWayResult {
  grossStr: string
  taxStr: string
  netStr: string
  grossMinor: number | null
  taxMinor: number
  netMinor: number | null
  effectiveTaxRatePct: number | null
}

/**
 * Pure fixed-point integer 3-way calculator for Pre-Tax Gross / Withholding Tax / Net Received.
 * - Editing Gross + Tax auto-computes Net = max(0, Gross - Tax).
 * - Editing Net + Tax auto-computes Gross = Net + Tax.
 */
export function computeDividendThreeWay(input: {
  editedField: 'gross' | 'tax' | 'net'
  grossStr: string
  taxStr: string
  netStr: string
  anchor: DividendThreeWayAnchor
  currency: CurrencyCode
}): DividendThreeWayResult {
  const { editedField, currency } = input
  let grossStr = input.grossStr
  const taxStr = input.taxStr
  let netStr = input.netStr

  let taxMinor = 0
  if (taxStr.trim()) {
    try {
      const parsed = toMinorUnits(taxStr.trim(), currency)
      if (parsed >= 0) taxMinor = parsed
    } catch {
      return {
        grossStr,
        taxStr,
        netStr,
        grossMinor: null,
        taxMinor: 0,
        netMinor: null,
        effectiveTaxRatePct: null
      }
    }
  }

  const computeFromGross = (): DividendThreeWayResult => {
    if (!grossStr.trim()) {
      return {
        grossStr,
        taxStr,
        netStr: editedField === 'gross' ? '' : netStr,
        grossMinor: null,
        taxMinor,
        netMinor: null,
        effectiveTaxRatePct: null
      }
    }
    try {
      const grossMinor = toMinorUnits(grossStr.trim(), currency)
      if (grossMinor < 0) {
        return {
          grossStr,
          taxStr,
          netStr,
          grossMinor: null,
          taxMinor,
          netMinor: null,
          effectiveTaxRatePct: null
        }
      }
      const netMinor = Math.max(0, grossMinor - taxMinor)
      netStr = fromMinorUnits(netMinor, currency)
      const effectiveTaxRatePct = grossMinor > 0 ? (taxMinor / grossMinor) * 100 : null
      return { grossStr, taxStr, netStr, grossMinor, taxMinor, netMinor, effectiveTaxRatePct }
    } catch {
      return {
        grossStr,
        taxStr,
        netStr,
        grossMinor: null,
        taxMinor,
        netMinor: null,
        effectiveTaxRatePct: null
      }
    }
  }

  const computeFromNet = (): DividendThreeWayResult => {
    if (!netStr.trim()) {
      return {
        grossStr: editedField === 'net' ? '' : grossStr,
        taxStr,
        netStr,
        grossMinor: null,
        taxMinor,
        netMinor: null,
        effectiveTaxRatePct: null
      }
    }
    try {
      const netMinor = toMinorUnits(netStr.trim(), currency)
      if (netMinor < 0) {
        return {
          grossStr,
          taxStr,
          netStr,
          grossMinor: null,
          taxMinor,
          netMinor: null,
          effectiveTaxRatePct: null
        }
      }
      const grossMinor = netMinor + taxMinor
      grossStr = fromMinorUnits(grossMinor, currency)
      const effectiveTaxRatePct = grossMinor > 0 ? (taxMinor / grossMinor) * 100 : null
      return { grossStr, taxStr, netStr, grossMinor, taxMinor, netMinor, effectiveTaxRatePct }
    } catch {
      return {
        grossStr,
        taxStr,
        netStr,
        grossMinor: null,
        taxMinor,
        netMinor: null,
        effectiveTaxRatePct: null
      }
    }
  }

  if (editedField === 'gross') return computeFromGross()
  if (editedField === 'net') return computeFromNet()
  return input.anchor === 'net' ? computeFromNet() : computeFromGross()
}

export interface TransactionModalProps {
  open?: boolean
  onClose?: () => void
  initialEntryMode?: 'manual' | 'ai_nl'
  initialMode?: UiTradeMode
}

export function TransactionModal({
  open: openProp,
  onClose,
  initialEntryMode = 'manual',
  initialMode
}: TransactionModalProps) {
  const { t } = useTranslation('entryDialogs')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const modalPayload = useAppStore((s) => s.modalPayload)
  const transactionPrefill = useAppStore((s) => s.transactionPrefill)
  const setTransactionPrefill = useAppStore((s) => s.setTransactionPrefill)
  const closeModal = useAppStore((s) => s.closeModal)
  const accounts = useAppStore((s) => s.accounts)
  const groups = useAppStore((s) => s.groups)
  const assets = useAppStore((s) => s.assets)
  const fxRates = useAppStore((s) => s.fxRates)
  const settings = useAppStore((s) => s.settings)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const refreshQuotesNow = useAppStore((s) => s.refreshQuotesNow)
  const pushToast = useAppStore((s) => s.pushToast)

  const isOpen = openProp ?? activeModal === 'quick_transaction'
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)
  const submitLockRef = useRef(false)

  const forceClose = () => {
    setConfirmDiscardOpen(false)
    setTransactionPrefill(null)
    if (onClose) onClose()
    else closeModal()
  }
  const baseCurrency = settings?.baseCurrency ?? 'CNY'

  const [entryMode, setEntryMode] = useState<'manual' | 'ai_nl'>(initialEntryMode)
  const [nlInput, setNlInput] = useState('')
  const [nlParsing, setNlParsing] = useState(false)
  const [nlParseError, setNlParseError] = useState<string | null>(null)
  const [nlDrafts, setNlDrafts] = useState<ParsedNlActionDraft[]>([])
  const [nlWarnings, setNlWarnings] = useState<string[]>([])
  const [nlUnmatchedLines, setNlUnmatchedLines] = useState<string[]>([])

  const [mode, setMode] = useState<UiTradeMode>(initialMode ?? 'BUY')
  const [eventDate, setEventDate] = useState(todayIso())
  const [accountId, setAccountId] = useState('')
  const [assetId, setAssetId] = useState('')
  const [selectedCandidate, setSelectedCandidate] = useState<GildstepSymbolSearchItem | null>(null)
  const [targetAccountId, setTargetAccountId] = useState('')
  const [cashAccountId, setCashAccountId] = useState('')
  const [linkCashAccount, setLinkCashAccount] = useState(true)
  const [unlinkedType, setUnlinkedType] = useState<UnlinkedBackfillEventType>('OPENING_POSITION')
  const [pendingOverlapReview, setPendingOverlapReview] = useState<{
    overlap: OpeningSnapshotOverlapResult
    payload: RecordTradeInput
    symbol: string
    currency: CurrencyCode
  } | null>(null)

  const [currency, setCurrency] = useState<CurrencyCode>('CNY')
  const [quantityStr, setQuantityStr] = useState('')
  const [unitPriceStr, setUnitPriceStr] = useState('')
  const [grossAmountStr, setGrossAmountStr] = useState('')
  const [netReceivedStr, setNetReceivedStr] = useState('')
  const [dividendAnchor, setDividendAnchor] = useState<DividendThreeWayAnchor>('gross')
  const [feeStr, setFeeStr] = useState('0')
  const [taxStr, setTaxStr] = useState('0')
  const [txFxStr, setTxFxStr] = useState('1.000000')
  const [fxManuallyEdited, setFxManuallyEdited] = useState(false)
  const [costBasisOverrideStr, setCostBasisOverrideStr] = useState('')
  const [splitNumStr, setSplitNumStr] = useState('2')
  const [splitDenStr, setSplitDenStr] = useState('1')
  const [isSpecialDistribution, setIsSpecialDistribution] = useState(false)
  const [taxUnknown, setTaxUnknown] = useState(false)
  const [note, setNote] = useState('')
  const [creatingPrefillAsset, setCreatingPrefillAsset] = useState(false)
  const [creatingDefaultAccount, setCreatingDefaultAccount] = useState(false)

  // Collapsible Trade Journal
  const [journalExpanded, setJournalExpanded] = useState(false)
  const [thesis, setThesis] = useState('')
  const [strategyTag, setStrategyTag] = useState('')
  const [emotionTag, setEmotionTag] = useState('')
  const [targetPriceStr, setTargetPriceStr] = useState('')
  const [stopLossPriceStr, setStopLossPriceStr] = useState('')

  const [formError, setFormError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => setFormError(null), [locale])

  const liquidAccounts = useMemo(() => accounts.filter((a) => a.isLiquidCash), [accounts])

  // Invariant: Initialize draft fields ONLY on closed -> open transition (never wipe on background quote refreshes!)
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    wasOpenRef.current = isOpen
    if (!isOpen || wasOpen) return

    setFormError(null)
    setEntryMode(initialEntryMode)
    setNlInput('')
    setNlParseError(null)
    setNlDrafts([])
    setNlWarnings([])
    setNlUnmatchedLines([])
    const preAssetId =
      transactionPrefill?.assetId ??
      (typeof modalPayload?.assetId === 'string' ? modalPayload.assetId : '')
    const preAccountId = typeof modalPayload?.accountId === 'string' ? modalPayload.accountId : ''
    const matchedBySymbol =
      !preAssetId && transactionPrefill?.symbol
        ? assets.find(
            (a) =>
              a.symbol.toUpperCase() === transactionPrefill.symbol!.toUpperCase() &&
              (!transactionPrefill.market || a.market === transactionPrefill.market)
          ) ?? null
        : null
    // P0-09: NEVER silently fall back to unrelated assets[0]; only preselect an explicit prefill target
    const resolvedAsset =
      assets.find((a) => a.id === preAssetId) ?? matchedBySymbol ?? null
    const resolvedAccount =
      accounts.find((a) => a.id === preAccountId) ??
      (resolvedAsset ? accounts.find((a) => a.id === resolvedAsset.accountId) : null) ??
      accounts[0] ??
      null
    const initialCurrency =
      transactionPrefill?.currency ??
      resolvedAsset?.currency ??
      resolvedAccount?.defaultCurrency ??
      baseCurrency

    const rawPreMode =
      initialMode ??
      transactionPrefill?.eventType ??
      (typeof modalPayload?.eventType === 'string' ? modalPayload.eventType : undefined)
    const validPreMode = TRADE_MODE_OPTIONS.find((option) => option === rawPreMode) ?? 'BUY'

    setConfirmDiscardOpen(false)
    submitLockRef.current = false
    setMode(validPreMode)
    setEventDate(todayIso())
    setAssetId(resolvedAsset?.id ?? '')
    setSelectedCandidate(null)
    setAccountId(resolvedAccount?.id ?? '')
    setCashAccountId(liquidAccounts[0]?.id ?? resolvedAccount?.id ?? '')
    setTargetAccountId(accounts.find((a) => a.id !== resolvedAccount?.id)?.id ?? '')
    setCurrency(initialCurrency)
    setLinkCashAccount(validPreMode !== 'OPENING_POSITION' && validPreMode !== 'CALIBRATE_SHARES')
    setUnlinkedType('OPENING_POSITION')
    setQuantityStr('')
    setUnitPriceStr(
      transactionPrefill?.unitPriceScaled && transactionPrefill.unitPriceScaled > 0
        ? fromScaledPrice(transactionPrefill.unitPriceScaled, 2)
        : ''
    )
    setGrossAmountStr('')
    setNetReceivedStr('')
    setDividendAnchor('gross')
    setFeeStr('0')
    setTaxStr('0')
    setTxFxStr(lookupLiveFxText(initialCurrency, baseCurrency, fxRates))
    setFxManuallyEdited(false)
    setCostBasisOverrideStr('')
    setIsSpecialDistribution(false)
    setTaxUnknown(false)
    setNote('')
    const hasPrefillJournal = Boolean(
      transactionPrefill?.thesisNote?.trim() || transactionPrefill?.strategyTag?.trim()
    )
    setJournalExpanded(hasPrefillJournal)
    setThesis(transactionPrefill?.thesisNote ?? '')
    setStrategyTag(transactionPrefill?.strategyTag ?? '')
    setEmotionTag('')
    setTargetPriceStr('')
    setStopLossPriceStr('')
  }, [
    accounts,
    assets,
    baseCurrency,
    fxRates,
    initialEntryMode,
    isOpen,
    liquidAccounts,
    modalPayload,
    transactionPrefill
  ])

  // A10: Clean mode switch clears hidden/unrelated fields so stale values never leak across modes
  const handleSwitchMode = (nextMode: UiTradeMode) => {
    setMode(nextMode)
    setFormError(null)
    setConfirmDiscardOpen(false)
    setQuantityStr('')
    setUnitPriceStr('')
    setGrossAmountStr('')
    setNetReceivedStr('')
    setFeeStr('0')
    setTaxStr('0')
    setCostBasisOverrideStr('')
    setIsSpecialDistribution(false)
    setTaxUnknown(false)
    if (nextMode === 'OPENING_POSITION' || nextMode === 'CALIBRATE_SHARES') {
      setLinkCashAccount(false)
    } else if (nextMode === 'BUY' || nextMode === 'SELL') {
      setLinkCashAccount(true)
    }
  }

  const isDirty = Boolean(
    quantityStr.trim() ||
      unitPriceStr.trim() ||
      grossAmountStr.trim() ||
      netReceivedStr.trim() ||
      note.trim() ||
      nlInput.trim() ||
      selectedCandidate
  )

  const handleClose = () => {
    if (isDirty && !confirmDiscardOpen && !submitting) {
      setConfirmDiscardOpen(true)
      return
    }
    forceClose()
  }

  const isHistoricalDate = Boolean(eventDate && eventDate < todayIso())

  // Sync currency & real FX lookup when user explicitly switches selected asset or currency
  const handleSelectExistingAsset = (ast: AssetRecord) => {
    setAssetId(ast.id)
    setSelectedCandidate(null)
    setCurrency(ast.currency)
    setFxManuallyEdited(false)
    setTxFxStr(
      eventDate < todayIso() ? '' : lookupLiveFxText(ast.currency, baseCurrency, fxRates)
    )
    setAccountId(ast.accountId)
  }

  const handleSelectSearchCandidate = (candidate: GildstepSymbolSearchItem) => {
    setAssetId('')
    setSelectedCandidate(candidate)
    setCurrency(candidate.currency)
    setFxManuallyEdited(false)
    setTxFxStr(
      eventDate < todayIso() ? '' : lookupLiveFxText(candidate.currency, baseCurrency, fxRates)
    )
    if (candidate.lastPriceScaled && candidate.lastPriceScaled > 0 && !unitPriceStr.trim()) {
      setUnitPriceStr(fromScaledPrice(candidate.lastPriceScaled, 2))
    }
  }

  const handleCurrencyChange = (nextCurrency: CurrencyCode) => {
    setCurrency(nextCurrency)
    setFxManuallyEdited(false)
    setTxFxStr(
      eventDate < todayIso() ? '' : lookupLiveFxText(nextCurrency, baseCurrency, fxRates)
    )
  }

  const handleEventDateChange = (nextDate: string) => {
    setEventDate(nextDate)
    if (!fxManuallyEdited) {
      if (nextDate && nextDate < todayIso()) {
        setTxFxStr('')
      } else {
        setTxFxStr(lookupLiveFxText(currency, baseCurrency, fxRates))
      }
    }
  }

  // Auto-calculate gross amount from quantity * unitPrice when both are valid
  useEffect(() => {
    if (
      mode !== 'OPENING_POSITION' &&
      mode !== 'BUY' &&
      mode !== 'SELL' &&
      mode !== 'DRIP' &&
      mode !== 'TRANSFER_EXTERNAL'
    ) {
      return
    }
    if (!quantityStr.trim() || !unitPriceStr.trim()) return
    try {
      const qtyScaled = toScaledQty(quantityStr)
      const priceScaled = toScaledPrice(unitPriceStr)
      if (qtyScaled > 0 && priceScaled > 0) {
        const grossMinor = calcGrossMinor(qtyScaled, priceScaled, currency)
        setGrossAmountStr(fromMinorUnits(grossMinor, currency))
      }
    } catch {
      // Wait for user to complete input
    }
  }, [currency, mode, quantityStr, unitPriceStr])

  const needsAsset =
    mode === 'OPENING_POSITION' ||
    mode === 'CALIBRATE_SHARES' ||
    mode === 'BUY' ||
    mode === 'SELL' ||
    mode === 'DIVIDEND' ||
    mode === 'DRIP' ||
    mode === 'SPLIT' ||
    mode === 'TRANSFER_EXTERNAL' ||
    mode === 'FUND_SUBSCRIBE_PENDING'

  const showAssetPicker = needsAsset || mode === 'TRANSFER_INTERNAL' || mode === 'INTEREST'
  const isPureCashTransfer = mode === 'TRANSFER_INTERNAL' && !assetId && !selectedCandidate

  const needsQtyPrice =
    mode === 'OPENING_POSITION' ||
    mode === 'BUY' ||
    mode === 'SELL' ||
    mode === 'DRIP' ||
    mode === 'TRANSFER_EXTERNAL'

  const isOtcFundTarget = useMemo(() => {
    if (selectedCandidate) {
      return selectedCandidate.market === 'CN_OTC_FUND' || selectedCandidate.assetClass === 'mutual_fund'
    }
    const existing = assets.find((a) => a.id === assetId)
    return Boolean(existing && (existing.market === 'CN_OTC_FUND' || existing.assetClass === 'mutual_fund'))
  }, [assetId, assets, selectedCandidate])

  const isAfter1500Local = useMemo(() => {
    const now = new Date()
    return now.getHours() >= 15
  }, [])

  const isDividendOrInterest = mode === 'DIVIDEND' || mode === 'INTEREST'

  const handleDividendGrossChange = (nextVal: string) => {
    setDividendAnchor('gross')
    const calc = computeDividendThreeWay({
      editedField: 'gross',
      grossStr: nextVal,
      taxStr,
      netStr: netReceivedStr,
      anchor: 'gross',
      currency
    })
    setGrossAmountStr(calc.grossStr)
    setNetReceivedStr(calc.netStr)
  }

  const handleDividendTaxChange = (nextVal: string) => {
    const calc = computeDividendThreeWay({
      editedField: 'tax',
      grossStr: grossAmountStr,
      taxStr: nextVal,
      netStr: netReceivedStr,
      anchor: dividendAnchor,
      currency
    })
    setTaxStr(calc.taxStr)
    setGrossAmountStr(calc.grossStr)
    setNetReceivedStr(calc.netStr)
  }

  const handleDividendNetChange = (nextVal: string) => {
    setDividendAnchor('net')
    const calc = computeDividendThreeWay({
      editedField: 'net',
      grossStr: grossAmountStr,
      taxStr,
      netStr: nextVal,
      anchor: 'net',
      currency
    })
    setNetReceivedStr(calc.netStr)
    setGrossAmountStr(calc.grossStr)
  }

  const dividendEffectiveTaxPct = useMemo(() => {
    if (!isDividendOrInterest || !grossAmountStr.trim()) return null
    try {
      const g = toMinorUnits(grossAmountStr.trim(), currency)
      const tx = taxStr.trim() ? toMinorUnits(taxStr.trim(), currency) : 0
      if (g > 0 && tx >= 0) return (tx / g) * 100
    } catch {
      return null
    }
    return null
  }, [currency, grossAmountStr, isDividendOrInterest, taxStr])

  const showCashLinkToggle =
    mode === 'BUY' || mode === 'SELL' || mode === 'DIVIDEND' || mode === 'INTEREST' || mode === 'FEE'
  const isUnlinkedBuyBackfill = mode === 'BUY' && !linkCashAccount

  const prefillMissingAsset = useMemo(() => {
    if (!transactionPrefill?.symbol) return false
    return !assets.some(
      (a) =>
        a.symbol.toUpperCase() === transactionPrefill.symbol!.toUpperCase() &&
        (!transactionPrefill.market || a.market === transactionPrefill.market)
    )
  }, [assets, transactionPrefill])

  const handleCreateDefaultAccount = async () => {
    if (creatingDefaultAccount) return
    setFormError(null)
    setEntryMode(initialEntryMode)
    setNlInput('')
    setNlParseError(null)
    setNlDrafts([])
    setNlWarnings([])
    setNlUnmatchedLines([])
    setCreatingDefaultAccount(true)
    const targetGroupId =
      groups.find((g) => g.isDefault)?.id ?? groups[0]?.id ?? 'grp-default-invest'
    const defaultName = t('trade.defaultAccountName', {
      defaultValue: 'Primary Personal Account'
    })
    const defaultInstitution = t('trade.defaultAccountInstitution', {
      defaultValue: 'Personal'
    })
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAccount({
          name: defaultName,
          institution: defaultInstitution,
          accountType: 'broker',
          defaultCurrency: baseCurrency,
          isLiquidCash: true,
          includeInInvestment: true,
          groupId: targetGroupId
        }),
      (created) => {
        setAccountId(created.id)
        setCashAccountId(created.id)
        setCurrency(created.defaultCurrency)
        setFormError(null)
    setEntryMode(initialEntryMode)
    setNlInput('')
    setNlParseError(null)
    setNlDrafts([])
    setNlWarnings([])
    setNlUnmatchedLines([])
        pushToast({
          tone: 'ok',
          title: t('trade.defaultAccountCreated', {
            name: created.name,
            defaultValue: 'Created default account "{{name}}"'
          })
        })
      }
    )
    setCreatingDefaultAccount(false)
    if (res && res.ok) {
      await loadWorkbenchData()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      setFormError(
        res.error === 'INTERNAL_ERROR' ? t('trade.createError') : ipcErrorText(res.error, locale)
      )
    }
  }

  const handleQuickCreatePrefillAsset = async () => {
    if (!transactionPrefill?.symbol || !accountId || creatingPrefillAsset) return
    const targetMarket = transactionPrefill.market ?? 'US'
    const targetClass =
      transactionPrefill.assetClass ??
      (targetMarket === 'JP' || targetMarket === 'KR'
        ? 'equity_global'
        : targetMarket === 'HK'
          ? 'equity_hk'
          : targetMarket === 'CN_A'
            ? 'equity_cn'
            : targetMarket === 'CN_ETF'
              ? 'etf'
              : 'equity_us')
    const targetCurrency = transactionPrefill.currency ?? currency
    const targetPriceUnit = transactionPrefill.priceUnit ?? 'share'
    setCreatingPrefillAsset(true)
    const res = await runEpochGuarded(
      (api) =>
        api.upsertAsset({
          symbol: transactionPrefill.symbol!.toUpperCase(),
          name: transactionPrefill.name || transactionPrefill.symbol!.toUpperCase(),
          market: targetMarket,
          assetClass: targetClass,
          currency: targetCurrency,
          priceUnit: targetPriceUnit,
          quoteMode: 'auto',
          trackingMode: 'ledger',
          lotSizeScaled:
            targetMarket === 'CN_A' || targetMarket === 'CN_ETF' || targetMarket === 'JP'
              ? 100 * QTY_SCALE
              : QTY_SCALE,
          allowFractional: targetMarket === 'US' || targetMarket === 'CRYPTO' || targetMarket === 'CN_OTC_FUND',
          defaultFeeBps: 3,
          includeInInvestment: !isNonInvestmentAssetClass(targetClass),
          accountId
        }),
      (created) => {
        setAssetId(created.id)
        setCurrency(created.currency)
        setFxManuallyEdited(false)
        setTxFxStr(
          eventDate < todayIso() ? '' : lookupLiveFxText(created.currency, baseCurrency, fxRates)
        )
        pushToast({ tone: 'ok', title: t('trade.created', { name: ledgerText(created.name) }) })
      }
    )
    setCreatingPrefillAsset(false)
    if (res && res.ok) {
      await loadWorkbenchData()
    } else if (res && !res.ok && res.error !== 'LOCKED') {
      setFormError(res.error === 'INTERNAL_ERROR' ? t('trade.createError') : ipcErrorText(res.error, locale))
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting || submitLockRef.current) return
    submitLockRef.current = true
    setFormError(null)
    setConfirmDiscardOpen(false)

    try {
    let effectiveAccountId = accountId
    if (!effectiveAccountId && accounts.length === 0) {
      // Auto-create default account inline so zero-account users hit zero dead ends (A06/T05)
      const targetGroupId =
        groups.find((g) => g.isDefault)?.id ?? groups[0]?.id ?? 'grp-default-invest'
      const createdAccRes = await runEpochGuarded(
        (api) =>
          api.upsertAccount({
            name: t('v1:symbolSearch.quickCreateAccountDefaultName'),
            institution: t('trade.defaultAccountInstitution', { defaultValue: 'Personal' }),
            accountType: 'broker',
            defaultCurrency: currency || baseCurrency,
            isLiquidCash: true,
            includeInInvestment: true,
            groupId: targetGroupId
          }),
        (created) => {
          effectiveAccountId = created.id
          setAccountId(created.id)
          setCashAccountId(created.id)
        }
      )
      if (!createdAccRes || !createdAccRes.ok) {
        setFormError(t('trade.accountRequired'))
        return
      }
    }

    if (!effectiveAccountId) {
      setFormError(t('trade.accountRequired'))
      return
    }
    const maxAllowedDate = todayIso()
    if (!eventDate || eventDate > maxAllowedDate) {
      setFormError(t('trade.futureDate', { today: formatDate(locale, maxAllowedDate) }))
      return
    }
    if (needsAsset && !assetId && !selectedCandidate) {
      setFormError(t('trade.assetRequired'))
      return
    }
    if (mode === 'TRANSFER_INTERNAL' && (!targetAccountId || targetAccountId === effectiveAccountId)) {
      setFormError(t('trade.differentAccount'))
      return
    }

    // A06: Auto-create newly searched symbol before recording holding/trade
    let effectiveAssetId = assetId
    if (showAssetPicker && !effectiveAssetId && selectedCandidate) {
      const cand = selectedCandidate
      const createAssetRes = await runEpochGuarded(
        (api) =>
          api.upsertAsset({
            symbol: cand.symbol.toUpperCase(),
            name: cand.name || cand.symbol.toUpperCase(),
            market: cand.market,
            assetClass: cand.assetClass,
            currency: cand.currency,
            priceUnit: cand.market === 'CN_OTC_FUND' ? 'unit_nav' : 'share',
            quoteMode: 'auto',
            trackingMode: 'ledger',
            lotSizeScaled:
              cand.market === 'CN_A' || cand.market === 'CN_ETF' || cand.market === 'JP'
                ? 100 * QTY_SCALE
                : QTY_SCALE,
            allowFractional:
              cand.market === 'US' || cand.market === 'CRYPTO' || cand.market === 'CN_OTC_FUND',
            defaultFeeBps: 3,
            includeInInvestment: !isNonInvestmentAssetClass(cand.assetClass),
            accountId: effectiveAccountId
          }),
        (created) => {
          effectiveAssetId = created.id
          setAssetId(created.id)
        }
      )
      if (!createAssetRes || !createAssetRes.ok) {
        setFormError(
          createAssetRes && !createAssetRes.ok && createAssetRes.error !== 'LOCKED'
            ? ipcErrorText(createAssetRes.error, locale)
            : t('trade.createError')
        )
        return
      }
    }

    // Strict account consistency: ensure selected existing asset matches owning account or allow cross-account opening cleanly
    let quantityScaled: number | undefined
    let unitPriceScaled: number | undefined
    let grossAmountMinor = 0
    let feeMinor = 0
    let taxMinor = 0
    let txFxRateMicros: number | undefined = currency === baseCurrency ? FX_SCALE : undefined
    let costBasisOverrideMinor: number | null = null

    let activeFieldLabel = t('trade.field.value')
    try {
      if (
        needsQtyPrice ||
        mode === 'CALIBRATE_SHARES' ||
        (mode === 'TRANSFER_INTERNAL' && Boolean(effectiveAssetId))
      ) {
        if (!quantityStr.trim()) {
          setFormError(t('trade.quantityRequired'))
          return
        }
        activeFieldLabel = t('trade.field.quantity')
        quantityScaled = toScaledQty(quantityStr)
        if (quantityScaled <= 0 && mode !== 'CALIBRATE_SHARES') {
          setFormError(t('trade.positiveQuantity'))
          return
        }
      }
      if (unitPriceStr.trim()) {
        activeFieldLabel = t('trade.field.price')
        unitPriceScaled = toScaledPrice(unitPriceStr)
      }
      if (grossAmountStr.trim()) {
        activeFieldLabel = t('trade.field.amount')
        grossAmountMinor = toMinorUnits(grossAmountStr, currency)
      }
      activeFieldLabel = t('trade.field.fee')
      feeMinor = feeStr.trim() ? toMinorUnits(feeStr, currency) : 0
      activeFieldLabel = t('trade.field.tax')
      taxMinor = taxStr.trim() ? toMinorUnits(taxStr, currency) : 0
      if (currency !== baseCurrency) {
        if (isHistoricalDate) {
          if (fxManuallyEdited && txFxStr.trim()) {
            activeFieldLabel = t('trade.field.rate')
            const parsedFx = toFxMicros(txFxStr)
            if (parsedFx <= 0) {
              setFormError(t('trade.invalidRate', { currency, baseCurrency }))
              return
            }
            txFxRateMicros = parsedFx
          } else {
            txFxRateMicros = undefined
          }
        } else {
          if (!txFxStr.trim()) {
            setFormError(t('trade.missingRate', { currency, baseCurrency }))
            return
          }
          activeFieldLabel = t('trade.field.rate')
          const parsedFx = toFxMicros(txFxStr)
          if (parsedFx <= 0) {
            setFormError(t('trade.invalidRate', { currency, baseCurrency }))
            return
          }
          txFxRateMicros = parsedFx
        }
      }
      if (costBasisOverrideStr.trim()) {
        activeFieldLabel = t('trade.field.cost')
        costBasisOverrideMinor = toMinorUnits(costBasisOverrideStr, currency)
      }
    } catch (err) {
      setFormError(
        err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, activeFieldLabel, locale)
          : t('trade.invalidField', { field: activeFieldLabel })
      )
      return
    }

    // Calibrate Total Shares first-class path -> routes to atomic CALIBRATE_SHARES trade event (zero cash deduction)
    if (mode === 'CALIBRATE_SHARES') {
      setSubmitting(true)
      const calRes = await runEpochGuarded(
        (api) =>
          api.recordTrade({
            eventType: 'CALIBRATE_SHARES',
            eventDate,
            accountId: effectiveAccountId,
            assetId: effectiveAssetId,
            linkCashAccount: false,
            cashAccountId: null,
            quantityScaled: quantityScaled ?? 0,
            unitPriceScaled,
            grossAmountMinor: 0,
            feeMinor: 0,
            taxMinor: 0,
            currency,
            txFxRateMicros,
            note: note.trim() || null
          }),
        () => {
          pushToast({ tone: 'ok', title: t('trade.recorded') })
        }
      )
      setSubmitting(false)
      if (calRes && calRes.ok) {
        forceClose()
        await loadWorkbenchData()
        void refreshQuotesNow()
      } else if (calRes && !calRes.ok && calRes.error !== 'LOCKED') {
        setFormError(ipcErrorText(calRes.error, locale))
      }
      return
    }

    // Spec §4.1 & P0-05: OPENING_POSITION NEVER deducts account cash!
    const resolvedEventType: RecordTradeInput['eventType'] =
      mode === 'OPENING_POSITION'
        ? 'OPENING_POSITION'
        : isUnlinkedBuyBackfill
          ? unlinkedType
          : mode

    const resolvedLinkCash =
      resolvedEventType === 'OPENING_POSITION' ||
      isUnlinkedBuyBackfill ||
      mode === 'TRANSFER_EXTERNAL' ||
      mode === 'SPLIT' ||
      mode === 'DRIP'
        ? false
        : mode === 'DEPOSIT' || mode === 'WITHDRAW' || mode === 'FUND_SUBSCRIBE_PENDING'
          ? true
          : linkCashAccount

    if (
      (resolvedEventType === 'OPENING_POSITION' ||
        resolvedEventType === 'LEGACY_MATCHED' ||
        resolvedEventType === 'TRANSFER_EXTERNAL') &&
      costBasisOverrideMinor === null &&
      grossAmountMinor <= 0 &&
      (unitPriceScaled ?? 0) <= 0
    ) {
      setFormError(t('trade.costRequired'))
      return
    }

    let journalPayload: RecordTradeInput['journal'] = null
    if (journalExpanded && thesis.trim().length > 0) {
      try {
        journalPayload = {
          thesis: thesis.trim(),
          strategyTag: strategyTag.trim() || null,
          emotionTag: emotionTag.trim() || null,
          targetPriceScaled: targetPriceStr.trim() ? toScaledPrice(targetPriceStr) : null,
          stopLossPriceScaled: stopLossPriceStr.trim() ? toScaledPrice(stopLossPriceStr) : null
        }
      } catch {
        setFormError(t('trade.journalPriceError'))
        return
      }
    }

    const payload: RecordTradeInput = {
      eventType: resolvedEventType,
      eventDate,
      accountId: effectiveAccountId,
      assetId: showAssetPicker ? effectiveAssetId || null : null,
      targetAccountId: mode === 'TRANSFER_INTERNAL' ? targetAccountId : null,
      cashAccountId:
        mode === 'DEPOSIT' || mode === 'WITHDRAW'
          ? effectiveAccountId
          : resolvedLinkCash
            ? cashAccountId || effectiveAccountId
            : null,
      linkCashAccount: resolvedLinkCash,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      txFxRateMicros,
      costBasisOverrideMinor,
      pendingConfirmation: mode === 'FUND_SUBSCRIBE_PENDING' ? true : undefined,
      cutoffWindow:
        isOtcFundTarget && (mode === 'BUY' || mode === 'FUND_SUBSCRIBE_PENDING')
          ? isAfter1500Local
            ? 'AFTER_1500'
            : 'BEFORE_1500'
          : undefined,
      splitRatioNumerator: mode === 'SPLIT' ? Math.max(1, Number.parseInt(splitNumStr, 10) || 1) : undefined,
      splitRatioDenominator: mode === 'SPLIT' ? Math.max(1, Number.parseInt(splitDenStr, 10) || 1) : undefined,
      isSpecialDistribution:
        mode === 'DIVIDEND' || mode === 'INTEREST' ? isSpecialDistribution : undefined,
      taxUnknown: mode === 'DIVIDEND' || mode === 'INTEREST' ? taxUnknown : undefined,
      note: note.trim() || null,
      journal: journalPayload
    }

    const commitTradePayload = async (finalPayload: RecordTradeInput) => {
      setSubmitting(true)
      const res = await runEpochGuarded(
        (api) => api.recordTrade(finalPayload),
        () => {
          pushToast({ tone: 'ok', title: t('trade.recorded') })
        }
      )
      setSubmitting(false)

      if (res && res.ok) {
        setPendingOverlapReview(null)
        forceClose()
        await loadWorkbenchData()
        if (finalPayload.assetId) {
          void refreshQuotesNow()
        }
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        const msg =
          res.error === 'OVERSELL_ERROR'
            ? t('trade.oversell')
            : res.error === 'STALE_GENERATION'
              ? t('trade.stale')
              : res.error === 'VALIDATION_ERROR'
                ? t('trade.invalid')
                : res.error === 'INTERNAL_ERROR'
                  ? t('trade.saveError')
                  : ipcErrorText(res.error, locale)
        setFormError(msg)
      }
    }

    if (
      (resolvedEventType === 'BUY' || resolvedEventType === 'SELL') &&
      effectiveAccountId &&
      effectiveAssetId &&
      quantityScaled &&
      quantityScaled > 0
    ) {
      let existingOpeningSnapshots: Array<{
        eventDate: string
        quantityScaled: number
        costBasisMinor: number | null
      }> = []
      const api = window.folioApi
      if (api && typeof api.listEvents === 'function') {
        const listRes = await api.listEvents({
          accountId: effectiveAccountId,
          assetId: effectiveAssetId,
          eventTypes: ['OPENING_POSITION'],
          limit: 50
        })
        if (listRes.ok) {
          existingOpeningSnapshots = listRes.data
            .map(
              (
                item
              ): {
                eventDate: string
                quantityScaled: number
                costBasisMinor: number | null
              } | null => {
                const pos = item.positionEntries.find(
                  (pe) =>
                    pe.accountId === effectiveAccountId &&
                    pe.assetId === effectiveAssetId &&
                    pe.quantityDeltaScaled > 0
                )
                if (!pos) return null
                return {
                  eventDate: item.event.eventDate,
                  quantityScaled: pos.quantityDeltaScaled,
                  costBasisMinor: pos.costBasisOverrideMinor ?? pos.grossAmountMinor
                }
              }
            )
            .filter(
              (
                row
              ): row is {
                eventDate: string
                quantityScaled: number
                costBasisMinor: number | null
              } => row !== null
            )
        }
      }
      if (existingOpeningSnapshots.length > 0) {
        const latestOpening = existingOpeningSnapshots.reduce((acc, cur) =>
          cur.eventDate >= acc.eventDate ? cur : acc
        )
        const overlap = detectOpeningSnapshotOverlap({
          openingSnapshot: {
            asOfDate: latestOpening.eventDate,
            quantityScaled: latestOpening.quantityScaled,
            costBasisMinor: latestOpening.costBasisMinor
          },
          backfillTrade: {
            eventType: resolvedEventType,
            businessDate: eventDate,
            quantityScaled,
            grossAmountMinor
          }
        })
        if (overlap.hasOverlap) {
          const matchedAsset = assets.find((a) => a.id === effectiveAssetId)
          setPendingOverlapReview({
            overlap,
            payload,
            symbol: matchedAsset ? matchedAsset.symbol : selectedCandidate?.symbol ?? effectiveAssetId,
            currency
          })
          return
        }
      }
    }

    await commitTradePayload(payload)
    } finally {
      submitLockRef.current = false
    }
  }

  const handleConfirmOverlapCalibration = async () => {
    if (!pendingOverlapReview || submitting || submitLockRef.current) return
    submitLockRef.current = true
    const { payload } = pendingOverlapReview
    setSubmitting(true)
    try {
      const atomicPayload: RecordTradeInput = {
        ...payload,
        calibrateOpeningSnapshot: true
      }
      const res = await runEpochGuarded(
        (api) => api.recordTrade(atomicPayload),
        () => {
          pushToast({ tone: 'ok', title: t('trade.recorded') })
        }
      )
      if (res && res.ok) {
        setPendingOverlapReview(null)
        forceClose()
        await loadWorkbenchData()
        if (payload.assetId) {
          void refreshQuotesNow()
        }
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        setFormError(ipcErrorText(res.error, locale))
      }
    } finally {
      setSubmitting(false)
      submitLockRef.current = false
    }
  }

  const handleParseNlActions = async () => {
    const trimmed = nlInput.trim()
    if (!trimmed || nlParsing) return
    setNlParseError(null)
    setNlParsing(true)
    try {
      const res = await runEpochGuarded(
        (api) => {
          if (typeof api.parseNaturalLanguageActions !== 'function') {
            return Promise.resolve({
              ok: false as const,
              error: 'INTERNAL_ERROR' as const,
              message: t('trade.aiNl.unavailable', {
                defaultValue: 'Natural-language parser is unavailable right now.'
              })
            })
          }
          return api.parseNaturalLanguageActions({ rawText: trimmed })
        },
        (parsed) => {
          setNlDrafts(parsed.drafts)
          setNlWarnings(parsed.warnings)
          setNlUnmatchedLines(parsed.unmatchedLines)
          if (parsed.drafts.length === 0 && parsed.warnings.length === 0) {
            setNlParseError(
              t('trade.aiNl.noDrafts', {
                defaultValue:
                  'Could not identify a trade, deposit, alert, SIP, or goal. Try including symbol, quantity, and price.'
              })
            )
          }
        }
      )
      if (res && !res.ok && res.error !== 'LOCKED') {
        setNlParseError(res.message)
      }
    } finally {
      setNlParsing(false)
    }
  }

  return (
    <>
    <Dialog
      open={isOpen}
      onClose={handleClose}
      title={t('trade.title')}
      description={t('trade.description')}
      widthClass="max-w-[600px]"
      footer={
        <>
          <button type="button" onClick={handleClose} className="fv-btn">
            {t('trade.cancel')}
          </button>
          {entryMode === 'manual' ? (
            <button
              type="submit"
              form="record-trade-form"
              disabled={submitting}
              className="fv-btn fv-btn-primary"
            >
              {submitting ? t('trade.submitting') : t('trade.submit')}
            </button>
          ) : null}
        </>
      }
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div
          className="fv-segmented"
          role="tablist"
          aria-label={t('trade.entryModeAria', { defaultValue: 'Transaction entry mode' })}
        >
          <button
            type="button"
            role="tab"
            data-testid="trade-mode-manual"
            aria-selected={entryMode === 'manual'}
            data-active={entryMode === 'manual' ? 'true' : 'false'}
            onClick={() => setEntryMode('manual')}
            className="fv-segmented-btn"
          >
            <span>{t('trade.modeManualTab', { defaultValue: 'Manual Form' })}</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="trade-mode-ai-nl"
            aria-selected={entryMode === 'ai_nl'}
            data-active={entryMode === 'ai_nl' ? 'true' : 'false'}
            onClick={() => setEntryMode('ai_nl')}
            className="fv-segmented-btn"
          >
            <Sparkles size={12} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('trade.modeAiNlTab', { defaultValue: 'AI 1-Sentence Entry' })}</span>
          </button>
        </div>
        {entryMode === 'ai_nl' ? (
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {t('trade.aiNl.offlineBadge', { defaultValue: '100% local deterministic parser · 0 cloud calls' })}
          </span>
        ) : null}
      </div>

      {entryMode === 'ai_nl' ? (
        <div data-testid="trade-ai-nl-panel" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="trade-ai-nl-input"
              className="text-[12px] font-medium"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('trade.aiNl.promptLabel', {
                defaultValue: 'Describe trades, cash transfers, alerts, SIPs, or goals in plain language'
              })}
            </label>
            {privacyBlur ? (
              <input
                id="trade-ai-nl-input"
                data-testid="trade-ai-nl-input"
                type="password"
                autoComplete="off"
                value={nlInput}
                onChange={(e) => setNlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleParseNlActions()
                  }
                }}
                placeholder={t('trade.aiNl.privacyPlaceholder', {
                  defaultValue: 'Privacy mode hides typed bookkeeping notes…'
                })}
                className="fv-input font-mono-num"
              />
            ) : (
              <textarea
                id="trade-ai-nl-input"
                data-testid="trade-ai-nl-input"
                rows={3}
                value={nlInput}
                onChange={(e) => setNlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault()
                    void handleParseNlActions()
                  }
                }}
                placeholder={t('trade.aiNl.placeholder', {
                  defaultValue:
                    'e.g. Buy 20 AAPL at 240 USD yesterday; Deposit 50000 CNY into CMB; Alert me if AAPL drops below 200 USD'
                })}
                className="fv-input !h-auto w-full resize-none py-2 !text-[12.5px] leading-relaxed"
              />
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="trade-ai-nl-example-1"
                  onClick={() =>
                    setNlInput(
                      t('trade.aiNl.example1', {
                        defaultValue: 'Buy 20 AAPL at 240 USD yesterday; Deposit 10000 USD into Schwab'
                      })
                    )
                  }
                  className="rounded-full border px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  {t('trade.aiNl.example1Chip', { defaultValue: 'Trade + Cash Deposit' })}
                </button>
                <button
                  type="button"
                  data-testid="trade-ai-nl-example-2"
                  onClick={() =>
                    setNlInput(
                      t('trade.aiNl.example2', {
                        defaultValue:
                          'Monthly SIP 3000 CNY into 510300.SH; Alert me if 600519.SH goes above 1800'
                      })
                    )
                  }
                  className="rounded-full border px-2 py-0.5 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-secondary)'
                  }}
                >
                  {t('trade.aiNl.example2Chip', { defaultValue: 'SIP + Price Alert' })}
                </button>
              </div>

              <button
                type="button"
                data-testid="trade-ai-nl-parse-btn"
                disabled={nlParsing || !nlInput.trim()}
                onClick={() => void handleParseNlActions()}
                className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
              >
                {nlParsing ? (
                  <RefreshCw size={12} strokeWidth={2} className="fv-spin" />
                ) : (
                  <Sparkles size={12} strokeWidth={2} />
                )}
                <span>
                  {nlParsing
                    ? t('trade.aiNl.parsing', { defaultValue: 'Parsing…' })
                    : t('trade.aiNl.parseBtn', { defaultValue: 'Smart Parse' })}
                </span>
              </button>
            </div>
          </div>

          {nlParseError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
              <span>{nlParseError}</span>
            </div>
          ) : null}

          <NlActionDraftCards
            drafts={nlDrafts}
            warnings={nlWarnings}
            unmatchedLines={nlUnmatchedLines}
            onDraftsChange={setNlDrafts}
            onClear={() => {
              setNlDrafts([])
              setNlWarnings([])
              setNlUnmatchedLines([])
              setNlParseError(null)
            }}
            onCommitted={(result) => {
              if (result.committedCount > 0 && result.failedCount === 0) {
                handleClose()
              }
            }}
          />
        </div>
      ) : (
      <form id="record-trade-form" onSubmit={handleSubmit} className="flex flex-col gap-3.5">
        {/* B09: Dirty-form close confirmation banner */}
        {confirmDiscardOpen ? (
          <div
            role="alertdialog"
            data-testid="trade-dirty-confirm-banner"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <span>{t('v1:symbolSearch.dirtyCloseConfirm')}</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="trade-keep-editing-btn"
                onClick={() => setConfirmDiscardOpen(false)}
                className="fv-btn !h-7 !text-[11.5px]"
              >
                {t('v1:symbolSearch.keepEditingBtn')}
              </button>
              <button
                type="button"
                data-testid="trade-discard-close-btn"
                onClick={forceClose}
                className="fv-btn fv-btn-danger !h-7 !text-[11.5px]"
              >
                {t('v1:symbolSearch.discardBtn')}
              </button>
            </div>
          </div>
        ) : null}

        {/* A07/P0-05: First-class 4-mode quick selector */}
        <div
          data-testid="trade-quick-mode-pills"
          className="grid grid-cols-2 gap-1.5 sm:grid-cols-4"
        >
          {[
            {
              key: 'OPENING_POSITION' as const,
              active: mode === 'OPENING_POSITION',
              icon: Layers,
              label: t('v1:symbolSearch.entryModeOpening')
            },
            {
              key: 'BUY' as const,
              active: mode === 'BUY' || mode === 'SELL' || mode === 'FUND_SUBSCRIBE_PENDING',
              icon: Plus,
              label: t('v1:symbolSearch.entryModeTrade')
            },
            {
              key: 'CALIBRATE_SHARES' as const,
              active: mode === 'CALIBRATE_SHARES',
              icon: SlidersHorizontal,
              label: t('v1:symbolSearch.entryModeCalibrate')
            },
            {
              key: 'DEPOSIT' as const,
              active:
                mode === 'DEPOSIT' ||
                mode === 'WITHDRAW' ||
                mode === 'TRANSFER_INTERNAL' ||
                mode === 'DIVIDEND' ||
                mode === 'INTEREST',
              icon: RefreshCw,
              label: t('v1:symbolSearch.entryModeCash')
            }
          ].map((pill) => {
            const Icon = pill.icon
            return (
              <button
                key={pill.key}
                type="button"
                data-testid={`trade-quick-mode-${pill.key}`}
                aria-pressed={pill.active}
                onClick={() => handleSwitchMode(pill.key)}
                className="flex items-center justify-center gap-1.5 rounded-[8px] border px-2 py-2 text-[12px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: pill.active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  borderColor: pill.active ? 'var(--accent)' : 'var(--border-hairline)',
                  color: pill.active ? 'var(--accent)' : 'var(--ink-secondary)'
                }}
              >
                <Icon size={13} strokeWidth={1.9} />
                <span className="truncate">{pill.label}</span>
              </button>
            )
          })}
        </div>
        {transactionPrefill ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <span>
              {t('trade.watchlist')}
              <strong className="ml-1 font-mono-num">
                {transactionPrefill.name ? ledgerText(transactionPrefill.name) : transactionPrefill.symbol}
                {transactionPrefill.symbol ? ` (${transactionPrefill.symbol})` : ''}
              </strong>
              {transactionPrefill.thesisNote ? t('trade.prefilledThesis') : ''}
            </span>
            {prefillMissingAsset ? (
              <button
                type="button"
                disabled={creatingPrefillAsset}
                onClick={() => void handleQuickCreatePrefillAsset()}
                className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
              >
                {creatingPrefillAsset ? t('trade.creating') : t('trade.create')}
              </button>
            ) : null}
          </div>
        ) : null}

        {accounts.length === 0 ? (
          <div
            data-testid="trade-no-account-banner"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-[8px] border px-3.5 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <span className="leading-snug">
              {t('trade.noAccountHint', {
                defaultValue:
                  'No account yet. Create a default primary account in one click to continue recording.'
              })}
            </span>
            <button
              type="button"
              data-testid="trade-create-default-account-btn"
              disabled={creatingDefaultAccount}
              onClick={() => void handleCreateDefaultAccount()}
              className="fv-btn fv-btn-primary !h-7 shrink-0 !text-[11.5px]"
            >
              <Plus size={12.5} strokeWidth={2.1} />
              <span>
                {creatingDefaultAccount
                  ? t('trade.creating')
                  : t('trade.createDefaultAccountBtn', {
                      defaultValue: 'Create Default Account & Continue'
                    })}
              </span>
            </button>
          </div>
        ) : null}

        {formError ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <AlertTriangle size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" />
            <span>{formError}</span>
          </div>
        ) : null}

        {/* Event Type & Date */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1 sm:col-span-2">
            <label htmlFor="tx-mode" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('trade.eventType')}
            </label>
            <select
              id="tx-mode"
              value={mode}
              onChange={(e) => handleSwitchMode(e.target.value as UiTradeMode)}
              className="fv-select"
            >
              {TRADE_MODE_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt === 'OPENING_POSITION'
                    ? t('v1:symbolSearch.entryModeOpening')
                    : opt === 'CALIBRATE_SHARES'
                      ? t('v1:symbolSearch.entryModeCalibrate')
                      : t(`trade.mode.${opt}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="tx-date" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('trade.eventDate')}
            </label>
            <input
              id="tx-date"
              type="date"
              value={eventDate}
              max={todayIso()}
              onChange={(e) => handleEventDateChange(e.target.value)}
              className="fv-input tabular-nums"
              required
            />
          </div>
        </div>

        {/* Account & Asset */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="tx-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {mode === 'TRANSFER_INTERNAL' ? t('trade.sourceAccount') : t('trade.account')}
            </label>
            <select
              id="tx-account"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="fv-select"
              required
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {ledgerText(a.name)} ({a.defaultCurrency})
                </option>
              ))}
            </select>
          </div>

          {showAssetPicker ? (
            <div className="flex flex-col gap-1">
              <label htmlFor="tx-asset-search" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {mode === 'TRANSFER_INTERNAL'
                  ? t('trade.transferAsset')
                  : mode === 'INTEREST'
                    ? t('trade.interestAsset')
                    : t('v1:symbolSearch.label')}
              </label>
              <SymbolSearchCombobox
                id="tx-asset-search"
                assets={assets}
                selectedAssetId={assetId}
                selectedCandidate={selectedCandidate}
                privacyBlur={privacyBlur}
                onSelectExistingAsset={handleSelectExistingAsset}
                onSelectCandidate={handleSelectSearchCandidate}
                onClear={() => {
                  setAssetId('')
                  setSelectedCandidate(null)
                }}
              />
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              <label htmlFor="tx-currency" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('trade.currency')}
              </label>
              <select
                id="tx-currency"
                value={currency}
                onChange={(e) => handleCurrencyChange(e.target.value as CurrencyCode)}
                className="fv-select"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Transfer target account */}
        {mode === 'TRANSFER_INTERNAL' ? (
          <div className="flex flex-col gap-1">
            <label htmlFor="tx-target-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('trade.targetAccount')}
            </label>
            <select
              id="tx-target-account"
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
              className="fv-select"
              required
            >
              {accounts
                .filter((a) => a.id !== accountId)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {ledgerText(a.name)} ({a.defaultCurrency})
                  </option>
                ))}
            </select>
          </div>
        ) : null}

        {/* Split ratio */}
        {mode === 'SPLIT' ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor="split-num" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('trade.splitNumerator')}
              </label>
              <input
                id="split-num"
                type="number"
                min={1}
                value={splitNumStr}
                onChange={(e) => setSplitNumStr(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="split-den" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('trade.splitDenominator')}
              </label>
              <input
                id="split-den"
                type="number"
                min={1}
                value={splitDenStr}
                onChange={(e) => setSplitDenStr(e.target.value)}
                className="fv-input tabular-nums"
              />
            </div>
          </div>
        ) : null}

        {/* Pre-Tax Gross / Withholding Tax / Net Received 3-Way Calculator for DIVIDEND & INTEREST */}
        {isDividendOrInterest ? (
          <div
            data-testid="tx-dividend-3way-calc"
            className="flex flex-col gap-2.5 rounded-[var(--radius-md)] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('trade.dividend3WayHeading', {
                  defaultValue: 'Pre-Tax Dividend / Interest 3-Way Calculator'
                })}
              </span>
              <span className="font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                {dividendEffectiveTaxPct !== null
                  ? t('trade.dividendEffectiveTaxPct', {
                      pct: dividendEffectiveTaxPct.toFixed(1),
                      defaultValue: 'Effective tax {{pct}}%'
                    })
                  : t('trade.dividendFormulaHint', {
                      defaultValue: 'Gross − Tax = Net Received'
                    })}
              </span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <MaskedNumberInput
                id="tx-pretax-gross"
                dataTestId="tx-pretax-gross-input"
                label={t('trade.preTaxGross', {
                  currency,
                  defaultValue: 'Pre-Tax Gross ({{currency}})'
                })}
                value={grossAmountStr}
                onChange={handleDividendGrossChange}
                prefix={currency}
                required
              />
              <MaskedNumberInput
                id="tx-withholding-tax"
                dataTestId="tx-withholding-tax-input"
                label={t('trade.withholdingTax', {
                  currency,
                  defaultValue: 'Withholding Tax ({{currency}})'
                })}
                value={taxStr}
                onChange={handleDividendTaxChange}
                prefix={currency}
              />
              <MaskedNumberInput
                id="tx-net-received"
                dataTestId="tx-net-received-input"
                label={t('trade.netReceived', {
                  currency,
                  defaultValue: 'Net Received ({{currency}})'
                })}
                value={netReceivedStr}
                onChange={handleDividendNetChange}
                prefix={currency}
              />
            </div>
          </div>
        ) : null}

        {/* A13: OTC / QDII Fund 15:00 Cutoff Helper + Pending Confirmation Switch */}
        {isOtcFundTarget && (mode === 'BUY' || mode === 'FUND_SUBSCRIBE_PENDING') ? (
          <div
            data-testid="otc-fund-cutoff-helper"
            className="flex flex-col gap-2 rounded-[8px] border px-3 py-2.5 text-[12px]"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--ink-primary)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <Clock size={13.5} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('v1:symbolSearch.cutoffHeading')}</span>
            </div>
            <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
              {isAfter1500Local
                ? t('v1:symbolSearch.cutoffAfter15')
                : t('v1:symbolSearch.cutoffBefore15')}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[12px]">
              <input
                type="checkbox"
                data-testid="otc-pending-order-toggle"
                checked={mode === 'FUND_SUBSCRIBE_PENDING'}
                onChange={(e) => setMode(e.target.checked ? 'FUND_SUBSCRIBE_PENDING' : 'BUY')}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
              />
              <span>{t('v1:symbolSearch.pendingOrderCheckbox')}</span>
            </label>
          </div>
        ) : null}

        {/* Quantity, Unit Price, Gross Amount */}
        {mode !== 'SPLIT' && !isDividendOrInterest ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {needsQtyPrice ||
            mode === 'CALIBRATE_SHARES' ||
            (mode === 'TRANSFER_INTERNAL' && !isPureCashTransfer) ? (
              <MaskedNumberInput
                id="tx-qty"
                label={t('trade.quantity')}
                value={quantityStr}
                onChange={setQuantityStr}
                placeholder={t('trade.quantityHint')}
                required
              />
            ) : null}

            {needsQtyPrice || mode === 'CALIBRATE_SHARES' ? (
              <MaskedNumberInput
                label={t('trade.unitPrice', { currency })}
                value={unitPriceStr}
                onChange={setUnitPriceStr}
                prefix={currency}
                placeholder="0.0000"
              />
            ) : null}

            {mode !== 'CALIBRATE_SHARES' ? (
              <MaskedNumberInput
                label={t('trade.amount', { currency })}
                value={grossAmountStr}
                onChange={setGrossAmountStr}
                prefix={currency}
                required={mode !== 'TRANSFER_INTERNAL' || isPureCashTransfer}
              />
            ) : null}
          </div>
        ) : null}

        {/* Fee, Tax, FX */}
        {mode !== 'SPLIT' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <MaskedNumberInput
              label={t('trade.fee', { currency })}
              value={feeStr}
              onChange={setFeeStr}
              prefix={currency}
            />
            {!isDividendOrInterest ? (
              <MaskedNumberInput
                label={t('trade.tax', { currency })}
                value={taxStr}
                onChange={setTaxStr}
                prefix={currency}
              />
            ) : null}
            {currency !== baseCurrency ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="tx-fx" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {isHistoricalDate
                    ? t('trade.historicalRate', { currency, baseCurrency })
                    : t('trade.rate', { currency, baseCurrency })}
                </label>
                <input
                  id="tx-fx"
                  type="text"
                  inputMode="decimal"
                  value={txFxStr}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^\d.]/g, '')
                    setTxFxStr(cleaned)
                    setFxManuallyEdited(cleaned.trim().length > 0)
                  }}
                  placeholder={
                    isHistoricalDate
                      ? t('trade.historicalHint')
                      : t('trade.rateHint')
                  }
                  className="fv-input tabular-nums"
                  required={!isHistoricalDate}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Dedicated Settlement Cash Account Selector for OTC Fund Pending Subscription */}
        {mode === 'FUND_SUBSCRIBE_PENDING' ? (
          <div
            className="flex flex-col gap-1.5 rounded-[6px] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <label htmlFor="tx-cash-account" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('trade.paymentAccount')}
            </label>
            <select
              id="tx-cash-account"
              value={cashAccountId || accountId}
              onChange={(e) => setCashAccountId(e.target.value)}
              className="fv-select !h-8 !text-[12.5px]"
              required
            >
              {(liquidAccounts.length > 0 ? liquidAccounts : accounts).map((a) => (
                <option key={a.id} value={a.id}>
                  {ledgerText(a.name)} ({a.defaultCurrency})
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {/* Cash Linkage & Mandatory Unlinked Backfill Classification (Spec §4.1) */}
        {showCashLinkToggle ? (
          <div
            className="flex flex-col gap-2.5 rounded-[6px] border p-3"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)'
            }}
          >
            <label className="flex items-center gap-2 text-[12.5px] font-medium">
              <input
                type="checkbox"
                checked={linkCashAccount}
                onChange={(e) => setLinkCashAccount(e.target.checked)}
              />
              <span>
                {mode === 'BUY'
                  ? t('trade.linkBuy')
                  : t('trade.link')}
              </span>
            </label>

            {linkCashAccount ? (
              <div className="flex flex-col gap-1">
                <label htmlFor="tx-cash-account" className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('trade.cashAccount')}
                </label>
                <select
                  id="tx-cash-account"
                  value={cashAccountId}
                  onChange={(e) => setCashAccountId(e.target.value)}
                  className="fv-select !h-8 !text-[12.5px]"
                >
                  {(liquidAccounts.length > 0 ? liquidAccounts : accounts).map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)} ({a.defaultCurrency})
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {isUnlinkedBuyBackfill ? (
              <div className="flex flex-col gap-2 border-t pt-2.5" style={{ borderColor: 'var(--border-hairline)' }}>
                <div className="text-[12px] font-semibold" style={{ color: 'var(--status-warn)' }}>
                  {t('trade.unlinked')}
                </div>
                <div className="flex flex-col gap-1.5">
                  {UNLINKED_BACKFILL_EVENT_TYPES.map((opt) => (
                    <label
                      key={opt}
                      className="flex cursor-pointer items-start gap-2 rounded-[5px] border px-2.5 py-2 text-[12px]"
                      style={{
                        backgroundColor:
                          unlinkedType === opt ? 'var(--bg-surface)' : 'transparent',
                        borderColor:
                          unlinkedType === opt
                            ? 'var(--accent-border)'
                            : 'var(--border-hairline)'
                      }}
                    >
                      <input
                        type="radio"
                        name="unlinked-backfill-type"
                        checked={unlinkedType === opt}
                        onChange={() => setUnlinkedType(opt)}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-medium">{t(`trade.backfill.${opt}.label`)}</div>
                        <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                          {t(`trade.backfill.${opt}.hint`)}
                        </div>
                      </div>
                    </label>
                  ))}
                </div>
                <MaskedNumberInput
                  label={t('trade.costOverride', { currency })}
                  value={costBasisOverrideStr}
                  onChange={setCostBasisOverrideStr}
                  prefix={currency}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {mode === 'TRANSFER_EXTERNAL' ? (
          <MaskedNumberInput
            label={t('trade.externalCost', { currency })}
            value={costBasisOverrideStr}
            onChange={setCostBasisOverrideStr}
            prefix={currency}
          />
        ) : null}

        {mode === 'DIVIDEND' || mode === 'INTEREST' ? (
          <div className="flex flex-wrap items-center gap-4 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={isSpecialDistribution}
                onChange={(e) => setIsSpecialDistribution(e.target.checked)}
              />
              <span>{t('trade.special')}</span>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={taxUnknown}
                onChange={(e) => setTaxUnknown(e.target.checked)}
              />
              <span>{t('trade.taxUnknown')}</span>
            </label>
          </div>
        ) : null}

        {/* Note */}
        <div className="flex flex-col gap-1">
          <label htmlFor="tx-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
            {t('trade.note')}
          </label>
          <input
            id="tx-note"
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('trade.noteHint')}
            className="fv-input"
          />
        </div>

        {/* Collapsible Trade Journal */}
        <div
          className="rounded-[6px] border"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <button
            type="button"
            onClick={() => setJournalExpanded((v) => !v)}
            className="flex w-full items-center justify-between px-3 py-2 text-[12.5px] font-medium"
            style={{ color: 'var(--ink-primary)' }}
          >
            <span className="flex items-center gap-2">
              <BookOpen size={13.5} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
              <span>{t('trade.journal')}</span>
            </span>
            {journalExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>

          {journalExpanded ? (
            <div
              className="flex flex-col gap-2.5 border-t p-3"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
            >
              <div className="flex flex-col gap-1">
                <label htmlFor="journal-thesis" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                  {t('trade.thesis')}
                </label>
                <textarea
                  id="journal-thesis"
                  rows={2}
                  value={ledgerText(thesis)}
                  onChange={(e) => setThesis(e.target.value)}
                  placeholder={t('trade.thesisHint')}
                  className="fv-input !h-auto py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <label htmlFor="journal-strategy" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('trade.strategy')}
                  </label>
                  <input
                    id="journal-strategy"
                    type="text"
                    value={ledgerText(strategyTag)}
                    onChange={(e) => setStrategyTag(e.target.value)}
                    placeholder={t('trade.strategyHint')}
                    className="fv-input"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="journal-emotion" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                    {t('trade.emotion')}
                  </label>
                  <input
                    id="journal-emotion"
                    type="text"
                    value={emotionTag}
                    onChange={(e) => setEmotionTag(e.target.value)}
                    placeholder={t('trade.emotionHint')}
                    className="fv-input"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <MaskedNumberInput
                  label={t('trade.target', { currency })}
                  value={targetPriceStr}
                  onChange={setTargetPriceStr}
                  prefix={currency}
                />
                <MaskedNumberInput
                  label={t('trade.stopLoss', { currency })}
                  value={stopLossPriceStr}
                  onChange={setStopLossPriceStr}
                  prefix={currency}
                />
              </div>
            </div>
          ) : null}
        </div>
      </form>
      )}
    </Dialog>
    {pendingOverlapReview ? (
      <OverlapCalibrationModal
        open={true}
        onCancel={() => setPendingOverlapReview(null)}
        symbol={pendingOverlapReview.symbol}
        currency={pendingOverlapReview.currency}
        overlap={pendingOverlapReview.overlap}
        onConfirmCalibrated={() => void handleConfirmOverlapCalibration()}
      />
    ) : null}
    </>
  )
}
