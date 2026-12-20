import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FolderOpen,
  ListFilter,
  RefreshCw,
  Save,
  ScanText,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  XCircle
} from 'lucide-react'
import {
  CURRENCIES,
  IMPORT_PRESET_IDS,
  type CsvColumnMapping,
  type CsvImportPreviewResult,
  type CsvImportPreviewRow,
  type CsvInvalidRowItem,
  type CsvRepaymentResolution,
  type CsvRowOverride,
  type CurrencyCode,
  type ImportPresetId,
  type OcrEngineMode,
  type OcrParseResult
} from '@shared/types/domain'
import { guessCsvColumns } from '@shared/engine/csvHeaders'
import { CSV_ROW_ERROR_LABELS, IMPORT_PRESETS, type CsvRowErrorCode } from '@shared/engine/csv'
import {
  MoneyMathError,
  formatMoneyErrorLocalized,
  fromFxMicros,
  toFxMicros
} from '@shared/engine/money'
import { formatDate, formatMoney, formatNumber, formatQuantity } from '@shared/i18n/runtime'
import { useLedgerText, useSystemText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { MaskedValue } from '../common/MaskedValue'

export interface CsvImportModalProps {
  open?: boolean
  onClose?: () => void
  onImported?: () => void
  /** Optional initial input mode & text (primarily for automated privacy/import tests) */
  initialInputMode?: 'file' | 'paste' | 'ocr'
  initialPasteText?: string
}

type InputMode = 'file' | 'paste' | 'ocr'
type PresetSelection = 'auto' | ImportPresetId
type PreviewBucketTab = 'action_needed' | 'valid' | 'suspected' | 'duplicate' | 'invalid'

function extractHostDisplay(urlStr: string | null | undefined): string {
  if (!urlStr) return ''
  try {
    return new URL(urlStr).host
  } catch {
    return urlStr
  }
}

type RepaymentChoice = { resolution: CsvRepaymentResolution; linkedPaymentId?: string | null }

function isPendingRepaymentRow(row: CsvImportPreviewRow): boolean {
  return row.eventType === 'REPAYMENT' && row.repaymentResolution !== 'auto_exact'
}

function isMissingHistoricalFxRow(row: CsvImportPreviewRow): boolean {
  return row.fxStatus === 'missing_historical_fx'
}

function buildDefaultRepaymentResolutions(
  preview: CsvImportPreviewResult
): Record<number, RepaymentChoice> {
  const defaults: Record<number, RepaymentChoice> = {}
  const registerRow = (row: CsvImportPreviewRow) => {
    if (row.eventType !== 'REPAYMENT') return
    if (row.repaymentResolution === 'auto_exact') {
      defaults[row.rowIndex] = {
        resolution: 'auto_exact',
        linkedPaymentId: row.linkedPaymentId ?? null
      }
    } else {
      // R2 #27: Default unmatched bank repayment rows to explicit 'skip' so the rest of the batch imports cleanly
      defaults[row.rowIndex] = {
        resolution: 'skip',
        linkedPaymentId: null
      }
    }
  }
  for (const r of preview.validRows) registerRow(r)
  for (const s of preview.suspectedDuplicateRows) registerRow(s.row)
  return defaults
}

export function CsvImportModal({
  open: controlledOpen,
  onClose: controlledClose,
  onImported,
  initialInputMode = 'file',
  initialPasteText = ''
}: CsvImportModalProps) {
  const { t } = useTranslation('csvImport')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const systemText = useSystemText()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const accounts = useAppStore((s) => s.accounts)
  const settings = useAppStore((s) => s.settings)
  const importRules = useAppStore((s) => s.importRules)
  const customCsvMappings = useAppStore((s) => s.customCsvMappings)
  const ocrSettings = useAppStore((s) => s.ocrSettings)
  const loadImportRules = useAppStore((s) => s.loadImportRules)
  const loadCustomCsvMappings = useAppStore((s) => s.loadCustomCsvMappings)
  const saveCustomCsvMapping = useAppStore((s) => s.saveCustomCsvMapping)
  const deleteCustomCsvMapping = useAppStore((s) => s.deleteCustomCsvMapping)
  const loadOcrSettings = useAppStore((s) => s.loadOcrSettings)
  const pickAndParseOcrImage = useAppStore((s) => s.pickAndParseOcrImage)
  const previewPasteImport = useAppStore((s) => s.previewPasteImport)
  const revalidateCsvPreview = useAppStore((s) => s.revalidateCsvPreview)
  const commitCsvImport = useAppStore((s) => s.commitCsvImport)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const pushToast = useAppStore((s) => s.pushToast)

  const open = controlledOpen ?? activeModal === 'csv_import'
  const handleClose = controlledClose ?? closeStoreModal

  const baseCurrency: CurrencyCode = settings?.baseCurrency ?? 'CNY'
  const activeAccounts = useMemo(() => accounts.filter((a) => !a.archived), [accounts])
  const enabledRulesCount = useMemo(
    () => importRules.filter((r) => r.enabled).length,
    [importRules]
  )

  // Input mode: local file vs Excel/broker paste vs screenshot OCR
  const [inputMode, setInputMode] = useState<InputMode>(initialInputMode)
  const [pasteText, setPasteText] = useState(initialPasteText)
  const [revealPasteInPrivacy, setRevealPasteInPrivacy] = useState(false)
  const [ocrResult, setOcrResult] = useState<OcrParseResult | null>(null)
  const [ocrLoading, setOcrLoading] = useState(false)
  const [byokImagePathDraft, setByokImagePathDraft] = useState('')
  const [confirmedByokBinding, setConfirmedByokBinding] = useState<{
    targetHost: string
    filePath: string
  } | null>(null)
  const [presetSelection, setPresetSelection] = useState<PresetSelection>('auto')
  const [selectedCustomMappingId, setSelectedCustomMappingId] = useState('')
  const [customMappingName, setCustomMappingName] = useState('')
  const [savingCustomMapping, setSavingCustomMapping] = useState(false)
  const [deletingCustomMapping, setDeletingCustomMapping] = useState(false)
  const [applyRules, setApplyRules] = useState(true)
  const [showColumnMapping, setShowColumnMapping] = useState(false)

  // Invariant: Opaque native-dialog handle + one-time previewToken (ZERO arbitrary filePath)
  const [fileHandle, setFileHandle] = useState<string>('')
  const [fileName, setFileName] = useState<string>('')
  const [fileHeaders, setFileHeaders] = useState<string[]>([])
  const [previewToken, setPreviewToken] = useState<string>('')
  const [preview, setPreview] = useState<CsvImportPreviewResult | null>(null)
  const [previewInvalidated, setPreviewInvalidated] = useState(false)

  const [bucketTab, setBucketTab] = useState<PreviewBucketTab>('valid')
  const [pageSize, setPageSize] = useState<25 | 50>(25)
  const [currentPage, setCurrentPage] = useState(1)
  const [selectedSuspected, setSelectedSuspected] = useState<Record<number, boolean>>({})
  const [repaymentResolutions, setRepaymentResolutions] = useState<Record<number, RepaymentChoice>>({})
  // Inline historical FX overrides keyed by rowIndex
  const [fxDrafts, setFxDrafts] = useState<Record<number, string>>({})
  const [appliedFxOverrides, setAppliedFxOverrides] = useState<Record<number, number>>({})
  const [linkCashAccount, setLinkCashAccount] = useState(true)
  const [loading, setLoading] = useState(false)
  const [revalidating, setRevalidating] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [samplePreview, setSamplePreview] = useState<{
    presetId: ImportPresetId
    fileName: string
    csvContent: string
    description: string
  } | null>(null)
  const [loadingSample, setLoadingSample] = useState(false)

  // A language change must not discard the source, mapping, overrides or preview token.
  useEffect(() => setError(null), [locale])

  // R2 #26: Monotonic revision counter guards against late async preview responses resurrecting stale tokens/rows
  const mappingRevisionRef = useRef(0)
  const inFlightPreviewsRef = useRef(0)

  const [mapping, setMapping] = useState<CsvColumnMapping>({
    eventDateCol: 0,
    eventTypeCol: 1,
    symbolCol: 2,
    quantityCol: 3,
    unitPriceCol: 4,
    grossAmountCol: null,
    feeCol: null,
    taxCol: null,
    currencyCol: null,
    externalTxIdCol: null,
    noteCol: null,
    txFxRateCol: null,
    institutionCode: 'BROKER',
    externalAccountRef: 'DEFAULT',
    targetAccountId: '',
    defaultCurrency: 'CNY'
  })

  // Invariant:& R2 #26: Initialize ONLY on closed -> open transition and bump revision on close/open
  const wasOpenRef = useRef(false)
  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      mappingRevisionRef.current += 1
      return
    }
    if (wasOpenRef.current) return
    wasOpenRef.current = true
    mappingRevisionRef.current += 1

    setError(null)
    setInputMode(initialInputMode)
    setPasteText(initialPasteText)
    setRevealPasteInPrivacy(false)
    setOcrResult(null)
    setOcrLoading(false)
    setByokImagePathDraft('')
    setConfirmedByokBinding(null)
    setPresetSelection('auto')
    setApplyRules(true)
    setShowColumnMapping(false)
    setPreview(null)
    setPreviewToken('')
    setFileHandle('')
    setFileName('')
    setFileHeaders([])
    setPreviewInvalidated(false)
    setSelectedSuspected({})
    setRepaymentResolutions({})
    setFxDrafts({})
    setAppliedFxOverrides({})
    setBucketTab('valid')
    setCurrentPage(1)
    setSamplePreview(null)

    const defaultAcct = activeAccounts[0]
    setMapping((prev) => ({
      ...prev,
      targetAccountId: defaultAcct?.id || prev.targetAccountId || '',
      institutionCode: defaultAcct?.institution || prev.institutionCode || 'BROKER',
      defaultCurrency: defaultAcct?.defaultCurrency ?? 'CNY'
    }))
    void loadImportRules()
    void loadCustomCsvMappings()
    void loadOcrSettings()
  }, [open, activeAccounts, loadCustomCsvMappings, loadImportRules, loadOcrSettings])

  // Always re-mask pasted CSV content whenever Privacy Blur toggles
  useEffect(() => {
    setRevealPasteInPrivacy(false)
  }, [privacyBlur])

  const effectivePresetId: ImportPresetId =
    presetSelection === 'auto' ? (preview?.presetId ?? 'generic') : presetSelection

  const handleLoadSampleCsv = async (mode: 'preview' | 'download') => {
    const api = window.folioApi
    if (!api || typeof api.getImportSampleCsv !== 'function') return
    setLoadingSample(true)
    try {
      const res = await api.getImportSampleCsv({ presetId: effectivePresetId })
      if (!res.ok) {
        pushToast({ tone: 'danger', title: t('v14:csvSample.loadError') })
        return
      }
      if (mode === 'preview') {
        setSamplePreview(res.data)
      } else {
        const blob = new Blob([res.data.csvContent], { type: 'text/csv;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = res.data.fileName
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        pushToast({ tone: 'ok', title: t('v14:csvSample.downloadedToast') })
      }
    } finally {
      setLoadingSample(false)
    }
  }

  const pasteStats = useMemo(() => {
    const trimmed = pasteText.trim()
    if (!trimmed) return { chars: 0, rows: 0, isTsv: false }
    const lines = trimmed.split(/\r\n|\n|\r/).filter((l) => l.trim().length > 0)
    const isTsv = lines[0]?.includes('\t') ?? false
    return {
      chars: pasteText.length,
      rows: Math.max(0, lines.length - 1),
      isTsv
    }
  }, [pasteText])

  // Invariant:& R2 #26: Increment monotonic revision and immediately invalidate preview/token on ANY config edit
  const invalidateCurrentPreview = (markInvalidated = true) => {
    mappingRevisionRef.current += 1
    setPreview(null)
    setPreviewToken('')
    setSelectedSuspected({})
    setRepaymentResolutions({})
    setCurrentPage(1)
    if (markInvalidated && (fileHandle || (inputMode === 'paste' && pasteText.trim().length > 0))) {
      setPreviewInvalidated(true)
    }
  }

  const updateMappingAndInvalidate = (updater: (prev: CsvColumnMapping) => CsvColumnMapping) => {
    setMapping(updater)
    invalidateCurrentPreview(true)
  }

  const applyPreviewPayload = (
    data: {
      fileHandle: string
      fileName: string
      previewToken: string
      preview: CsvImportPreviewResult
    },
    isInitialPick: boolean,
    currentMapping: CsvColumnMapping
  ) => {
    const targetAcct = activeAccounts.find((a) => a.id === currentMapping.targetAccountId)
    setFileHandle(data.fileHandle)
    setFileName(data.fileName)
    setFileHeaders(data.preview.headers)
    setPreviewToken(data.previewToken)
    setPreview(data.preview)
    setPreviewInvalidated(false)
    setSelectedSuspected({})
    setRepaymentResolutions(buildDefaultRepaymentResolutions(data.preview))
    setCurrentPage(1)

    const hasMissingFx = (data.preview.missingFxRowIndices?.length ?? 0) > 0
    const hasPendingRepayment = data.preview.validRows.some(isPendingRepaymentRow)
    if (hasMissingFx || hasPendingRepayment || data.preview.suspectedDuplicateRows.length > 0) {
      setBucketTab('action_needed')
    } else if (data.preview.validRows.length === 0 && data.preview.invalidRows.length > 0) {
      setBucketTab('invalid')
    } else {
      setBucketTab('valid')
    }

    if (data.preview.presetId && data.preview.presetId !== 'generic') {
      setShowColumnMapping(false)
    } else if (data.preview.headers.length > 0) {
      setShowColumnMapping(true)
    }

    if (isInitialPick && data.preview.headers.length > 0) {
      setMapping({
        ...guessCsvColumns(data.preview.headers),
        institutionCode: currentMapping.institutionCode || targetAcct?.institution || 'BROKER',
        externalAccountRef: currentMapping.externalAccountRef || 'DEFAULT',
        targetAccountId: currentMapping.targetAccountId || activeAccounts[0]?.id || '',
        defaultCurrency: currentMapping.defaultCurrency || targetAcct?.defaultCurrency || 'CNY'
      })
    }
  }

  const handlePickOrRePreview = async (
    existingHandle?: string,
    overrideMapping?: CsvColumnMapping,
    overridePreset?: PresetSelection,
    overrideApplyRules?: boolean
  ) => {
    setError(null)
    if (!existingHandle) {
      mappingRevisionRef.current += 1
      setFxDrafts({})
      setAppliedFxOverrides({})
    }
    const reqRev = mappingRevisionRef.current
    inFlightPreviewsRef.current += 1
    setLoading(true)
    try {
      const m = overrideMapping ?? mapping
      const chosenPreset = overridePreset ?? presetSelection
      const useRules = overrideApplyRules ?? applyRules
      const targetAcct = activeAccounts.find((a) => a.id === m.targetAccountId)
      const presetArg: ImportPresetId | undefined =
        chosenPreset === 'auto' ? undefined : chosenPreset

      const res = await runEpochGuarded(
        (api) =>
          api.pickAndPreviewCsv(
            existingHandle
              ? {
                  fileHandle: existingHandle,
                  presetId: presetArg,
                  mapping: presetArg === 'generic' || (!presetArg && showColumnMapping) ? m : undefined,
                  targetAccountId: m.targetAccountId || undefined,
                  defaultCurrency: m.defaultCurrency,
                  institutionCode: m.institutionCode,
                  externalAccountRef: m.externalAccountRef,
                  applyRules: useRules
                }
              : {
                  presetId: presetArg,
                  targetAccountId: m.targetAccountId || activeAccounts[0]?.id || undefined,
                  defaultCurrency: m.defaultCurrency,
                  institutionCode: m.institutionCode || targetAcct?.institution || 'BROKER',
                  externalAccountRef: m.externalAccountRef || 'DEFAULT',
                  applyRules: useRules
                }
          ),
        (data) => {
          if (mappingRevisionRef.current !== reqRev) return
          applyPreviewPayload(data, !existingHandle, m)
        }
      )

      if (mappingRevisionRef.current === reqRev && res && !res.ok && res.error !== 'CANCELLED') {
        setError(ipcErrorText(res.error, locale))
      }
    } finally {
      inFlightPreviewsRef.current = Math.max(0, inFlightPreviewsRef.current - 1)
      if (inFlightPreviewsRef.current === 0) {
        setLoading(false)
      }
    }
  }

  const handlePreviewPaste = async (
    overridePreset?: PresetSelection,
    overrideApplyRules?: boolean,
    overrideRawText?: string
  ) => {
    const trimmed = (overrideRawText ?? pasteText).trim()
    if (!trimmed) {
      setError(t('paste.required'))
      return
    }
    setError(null)
    mappingRevisionRef.current += 1
    const reqRev = mappingRevisionRef.current
    inFlightPreviewsRef.current += 1
    setLoading(true)
    try {
      const chosenPreset = overridePreset ?? presetSelection
      const useRules = overrideApplyRules ?? applyRules
      const presetArg: ImportPresetId | undefined =
        chosenPreset === 'auto' ? undefined : chosenPreset
      const targetAcct = activeAccounts.find((a) => a.id === mapping.targetAccountId)

      const overrides: CsvRowOverride[] = Object.entries(appliedFxOverrides).map(
        ([idx, txFxRateMicros]) => ({
          rowIndex: Number(idx),
          txFxRateMicros
        })
      )

      const res = await previewPasteImport({
        rawText: trimmed,
        presetId: presetArg,
        mapping: presetArg === 'generic' && fileHeaders.length > 0 ? mapping : undefined,
        targetAccountId: mapping.targetAccountId || activeAccounts[0]?.id || undefined,
        defaultCurrency: mapping.defaultCurrency,
        institutionCode: mapping.institutionCode || targetAcct?.institution || 'BROKER',
        externalAccountRef: mapping.externalAccountRef || 'DEFAULT',
        applyRules: useRules,
        rowOverrides: overrides.length > 0 ? overrides : undefined
      })

      if (mappingRevisionRef.current !== reqRev) return
      if (!res) return
      if (!res.ok) {
        setError(ipcErrorText(res.error, locale))
        return
      }
      applyPreviewPayload(res.data, fileHeaders.length === 0, mapping)
    } finally {
      inFlightPreviewsRef.current = Math.max(0, inFlightPreviewsRef.current - 1)
      if (inFlightPreviewsRef.current === 0) {
        setLoading(false)
      }
    }
  }

  const activeOcrMode: OcrEngineMode = ocrSettings?.engineMode ?? 'local_tesseract'
  const byokTargetHost = extractHostDisplay(ocrSettings?.byokEndpointUrl)
  const displayHost = byokTargetHost || t('ocr.unconfigured')
  const currentByokBinding = useMemo(
    () => ({
      targetHost: byokTargetHost,
      filePath: byokImagePathDraft.trim() || '__single_next_selected_image__'
    }),
    [byokImagePathDraft, byokTargetHost]
  )
  const isByokConfirmedForCurrentImage =
    confirmedByokBinding !== null &&
    confirmedByokBinding.targetHost === currentByokBinding.targetHost &&
    confirmedByokBinding.filePath === currentByokBinding.filePath

  const handlePickAndRunOcr = async () => {
    if (activeOcrMode === 'byok_multimodal' && !isByokConfirmedForCurrentImage) {
      setError(t('ocr.consentRequired'))
      return
    }
    const explicitFilePath = byokImagePathDraft.trim() || undefined
    setError(null)
    setOcrLoading(true)
    try {
      const res = await pickAndParseOcrImage({
        engineMode: activeOcrMode,
        ...(activeOcrMode === 'byok_multimodal' && explicitFilePath
          ? { filePath: explicitFilePath }
          : {}),
        confirmExternalUpload:
          activeOcrMode === 'byok_multimodal' ? isByokConfirmedForCurrentImage : false
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'CANCELLED') {
          setError(ipcErrorText(res.error, locale))
        }
        return
      }
      setOcrResult(res.data)
      if (res.data.status !== 'ok') {
        setError(res.data.message)
      } else {
        pushToast({
          tone: 'ok',
          title: t('ocr.success', { total: res.data.candidates.length }),
          description: t('ocr.reviewFirst')
        })
      }
    } finally {
      // Strictly one-shot per image: clear BYOK external-send confirmation after every run
      setConfirmedByokBinding(null)
      setOcrLoading(false)
    }
  }

  const handleTransferOcrToPreview = async () => {
    if (!ocrResult || !ocrResult.csvTextForPreview.trim()) {
      setError(t('ocr.noResults'))
      return
    }
    const generatedCsv = ocrResult.csvTextForPreview
    setPasteText(generatedCsv)
    setInputMode('paste')
    setPresetSelection('generic')
    await handlePreviewPaste('generic', applyRules, generatedCsv)
  }

  // Revalidate preview via `csv:revalidatePreview` after user enters inline historical FX rates or tweaks config
  const handleRevalidatePreview = async () => {
    if (!previewToken) {
      if (inputMode === 'paste') {
        await handlePreviewPaste()
      } else if (fileHandle) {
        await handlePickOrRePreview(fileHandle, mapping)
      }
      return
    }
    setError(null)

    // Parse all non-empty inline FX drafts into positive micros
    const nextAppliedFx: Record<number, number> = { ...appliedFxOverrides }
    for (const [idxStr, rawVal] of Object.entries(fxDrafts)) {
      const trimmed = rawVal.trim()
      if (!trimmed) continue
      try {
        const micros = toFxMicros(trimmed)
        if (!Number.isSafeInteger(micros) || micros <= 0) {
          setError(t('fx.positive', { row: Number(idxStr) + 1 }))
          return
        }
        nextAppliedFx[Number(idxStr)] = micros
      } catch (err) {
        const reason = err instanceof MoneyMathError
          ? formatMoneyErrorLocalized(err.code, t('fx.label'), locale)
          : t('fx.invalid')
        setError(t('fx.error', { row: Number(idxStr) + 1, reason }))
        return
      }
    }

    const rowOverrides: CsvRowOverride[] = Object.entries(nextAppliedFx).map(
      ([idx, txFxRateMicros]) => ({
        rowIndex: Number(idx),
        txFxRateMicros
      })
    )

    const reqRev = ++mappingRevisionRef.current
    setRevalidating(true)
    try {
      const presetArg: ImportPresetId | undefined =
        presetSelection === 'auto' ? undefined : presetSelection
      const res = await revalidateCsvPreview({
        previewToken,
        fileHandle: fileHandle || undefined,
        presetId: presetArg,
        mapping: presetArg === 'generic' ? mapping : undefined,
        targetAccountId: mapping.targetAccountId || undefined,
        defaultCurrency: mapping.defaultCurrency,
        institutionCode: mapping.institutionCode,
        externalAccountRef: mapping.externalAccountRef,
        applyRules,
        rowOverrides: rowOverrides.length > 0 ? rowOverrides : undefined
      })
      if (mappingRevisionRef.current !== reqRev) return
      if (!res) return
      if (!res.ok) {
        setError(ipcErrorText(res.error, locale))
        return
      }
      setAppliedFxOverrides(nextAppliedFx)
      applyPreviewPayload(res.data, false, mapping)
      pushToast({
        tone: 'ok',
        title: t('preview.revalidated')
      })
    } finally {
      setRevalidating(false)
    }
  }

  const getEffectiveRepaymentChoice = (row: CsvImportPreviewRow): RepaymentChoice | null => {
    if (row.eventType !== 'REPAYMENT') return null
    const explicit = repaymentResolutions[row.rowIndex]
    if (explicit) return explicit
    if (row.repaymentResolution === 'auto_exact') {
      return { resolution: 'auto_exact', linkedPaymentId: row.linkedPaymentId ?? null }
    }
    return { resolution: 'skip', linkedPaymentId: null }
  }

  const chosenSuspectedIndices = useMemo(
    () =>
      Object.entries(selectedSuspected)
        .filter(([, checked]) => checked)
        .map(([idx]) => Number(idx)),
    [selectedSuspected]
  )

  const actionNeededItems = useMemo(() => {
    if (!preview) return []
    const items: Array<
      | { kind: 'missing_fx'; row: CsvImportPreviewRow; reason: string; isSuspected?: boolean }
      | { kind: 'pending_repayment'; row: CsvImportPreviewRow; reason: string }
      | { kind: 'suspected_duplicate'; row: CsvImportPreviewRow; reason: string }
    > = []
    const seenRowIndices = new Set<number>()

    for (const r of preview.validRows) {
      if (isMissingHistoricalFxRow(r)) {
        seenRowIndices.add(r.rowIndex)
        items.push({
          kind: 'missing_fx',
          row: r,
          reason: t('fx.required', {
            date: formatDate(locale, r.eventDate), currency: r.currency, baseCurrency
          })
        })
      } else if (isPendingRepaymentRow(r)) {
        seenRowIndices.add(r.rowIndex)
        const candCount = r.repaymentCandidates?.length ?? 0
        items.push({
          kind: 'pending_repayment',
          row: r,
          reason:
            candCount > 0
              ? t('repayment.candidates', { total: candCount })
              : t('repayment.noMatch')
        })
      }
    }

    for (const s of preview.suspectedDuplicateRows) {
      if (isMissingHistoricalFxRow(s.row) && !seenRowIndices.has(s.row.rowIndex)) {
        items.push({
          kind: 'missing_fx',
          row: s.row,
          isSuspected: true,
          reason: t('fx.alsoDuplicate', {
            date: formatDate(locale, s.row.eventDate), currency: s.row.currency, baseCurrency,
            reason: systemText(s.reason)
          })
        })
      } else {
        items.push({
          kind: 'suspected_duplicate',
          row: s.row,
          reason: systemText(s.reason)
        })
      }
    }

    return items.sort((a, b) => {
      if (a.kind === 'missing_fx' && b.kind !== 'missing_fx') return -1
      if (a.kind !== 'missing_fx' && b.kind === 'missing_fx') return 1
      return a.row.rowIndex - b.row.rowIndex
    })
  }, [baseCurrency, locale, preview, systemText, t])

  const unresolvedMissingFxRows = useMemo(() => {
    if (!preview) return []
    const rows: CsvImportPreviewRow[] = []
    for (const r of preview.validRows) {
      if (isMissingHistoricalFxRow(r)) rows.push(r)
    }
    for (const s of preview.suspectedDuplicateRows) {
      if (selectedSuspected[s.row.rowIndex] && isMissingHistoricalFxRow(s.row)) {
        rows.push(s.row)
      }
    }
    return rows
  }, [preview, selectedSuspected])

  const unsupportedInvalidCount = useMemo(() => {
    if (!preview) return 0
    return preview.invalidRows.filter(
      (r) =>
        r.errorCode === 'UNSUPPORTED_ASSET' ||
        r.errorCode === 'UNSUPPORTED_CURRENCY' ||
        r.errorCode === 'UNSUPPORTED_FEE_CURRENCY' ||
        r.errorCode === 'UNSUPPORTED_INCOMPLETE_ENTRY' ||
        Boolean(r.unsupportedReason)
    ).length
  }, [preview])

  const commitSummaryCounts = useMemo(() => {
    if (!preview) return { executableCount: 0, skippedRepaymentCount: 0, pendingRepaymentTotal: 0 }
    const suspectedIncluded = preview.suspectedDuplicateRows
      .filter((s) => selectedSuspected[s.row.rowIndex])
      .map((s) => s.row)
    const combined = [...preview.validRows, ...suspectedIncluded]
    let skippedRepaymentCount = 0
    for (const row of combined) {
      const choice = getEffectiveRepaymentChoice(row)
      if (choice && choice.resolution === 'skip') {
        skippedRepaymentCount += 1
      }
    }
    const pendingRepaymentTotal = preview.validRows.filter(isPendingRepaymentRow).length
    return {
      executableCount: combined.length - skippedRepaymentCount,
      skippedRepaymentCount,
      pendingRepaymentTotal
    }
  }, [preview, selectedSuspected, repaymentResolutions])

  const handleCommitImport = async () => {
    if (!preview || !previewToken || previewInvalidated) {
      setError(t('preview.expired'))
      return
    }
    if (unresolvedMissingFxRows.length > 0) {
      setError(t('fx.remaining', { total: unresolvedMissingFxRows.length }))
      setBucketTab('action_needed')
      return
    }
    setError(null)
    setCommitting(true)
    try {
      const suspectedRowsToInclude = preview.suspectedDuplicateRows
        .filter((s) => selectedSuspected[s.row.rowIndex])
        .map((s) => s.row)
      const effectiveResolutionMap: Record<number, RepaymentChoice> = {}
      const rowsToCommit = [...preview.validRows, ...suspectedRowsToInclude].map((row) => {
        const resChoice = getEffectiveRepaymentChoice(row)
        if (!resChoice) return row
        effectiveResolutionMap[row.rowIndex] = resChoice
        return {
          ...row,
          repaymentResolution: resChoice.resolution,
          linkedPaymentId: resChoice.linkedPaymentId ?? null
        }
      })

      const nonSkippedCount = rowsToCommit.filter(
        (r) => r.eventType !== 'REPAYMENT' || r.repaymentResolution !== 'skip'
      ).length
      if (nonSkippedCount === 0) {
        setError(t('preview.allSkipped'))
        return
      }

      const rowOverrides: CsvRowOverride[] = Object.entries(appliedFxOverrides).map(
        ([idx, txFxRateMicros]) => ({
          rowIndex: Number(idx),
          txFxRateMicros
        })
      )

      const res = await commitCsvImport({
        previewToken,
        rows: rowsToCommit,
        includeSuspectedRowIndices: chosenSuspectedIndices,
        linkCashAccount,
        autoCreateMissingEntities: true,
        repaymentResolutions:
          Object.keys(effectiveResolutionMap).length > 0 ? effectiveResolutionMap : undefined,
        rowOverrides: rowOverrides.length > 0 ? rowOverrides : undefined
      })
      if (!res.ok) {
        setError(ipcErrorText(res.error, locale))
        return
      }
      onImported?.()
      handleClose()
    } finally {
      setCommitting(false)
    }
  }

  const updateCol = (key: keyof CsvColumnMapping, val: string) => {
    const parsed = val === '' ? null : Number.parseInt(val, 10)
    updateMappingAndInvalidate((prev) => ({ ...prev, [key]: parsed }))
  }

  const handleSelectCustomMapping = (profileId: string) => {
    setSelectedCustomMappingId(profileId)
    if (!profileId) return
    const profile = customCsvMappings.find((item) => item.id === profileId)
    if (!profile) return
    setCustomMappingName(profile.name)
    setPresetSelection('generic')
    setShowColumnMapping(true)
    updateMappingAndInvalidate((prev) => ({
      ...prev,
      ...profile.mapping,
      defaultCurrency: profile.defaultCurrency ?? prev.defaultCurrency
    }))
  }

  const handleSaveCustomMapping = async () => {
    const trimmedName = customMappingName.trim()
    if (!trimmedName || savingCustomMapping) {
      setError(
        t('savedMappings.nameRequired', {
          defaultValue: 'Enter a profile name before saving this column mapping.'
        })
      )
      return
    }
    setError(null)
    setSavingCustomMapping(true)
    try {
      const res = await saveCustomCsvMapping({
        ...(selectedCustomMappingId ? { id: selectedCustomMappingId } : {}),
        name: trimmedName,
        mapping: {
          eventDateCol: mapping.eventDateCol,
          eventTypeCol: mapping.eventTypeCol,
          symbolCol: mapping.symbolCol,
          quantityCol: mapping.quantityCol,
          unitPriceCol: mapping.unitPriceCol,
          grossAmountCol: mapping.grossAmountCol,
          feeCol: mapping.feeCol,
          taxCol: mapping.taxCol,
          currencyCol: mapping.currencyCol,
          txFxRateCol: mapping.txFxRateCol,
          externalTxIdCol: mapping.externalTxIdCol,
          noteCol: mapping.noteCol,
          institutionCode: mapping.institutionCode,
          externalAccountRef: mapping.externalAccountRef
        },
        defaultCurrency: mapping.defaultCurrency
      })
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          setError(ipcErrorText(res.error, locale))
        }
        return
      }
      setSelectedCustomMappingId(res.data.id)
      pushToast({
        tone: 'ok',
        title: t('savedMappings.savedToast', {
          name: privacyBlur ? '••••••' : res.data.name,
          defaultValue: 'Saved custom CSV mapping "{{name}}"'
        })
      })
    } finally {
      setSavingCustomMapping(false)
    }
  }

  const handleDeleteCustomMapping = async () => {
    if (!selectedCustomMappingId || deletingCustomMapping) return
    setError(null)
    setDeletingCustomMapping(true)
    try {
      const res = await deleteCustomCsvMapping(selectedCustomMappingId)
      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          setError(ipcErrorText(res.error, locale))
        }
        return
      }
      setSelectedCustomMappingId('')
      setCustomMappingName('')
      pushToast({
        tone: 'info',
        title: t('savedMappings.deletedToast', {
          defaultValue: 'Deleted saved CSV mapping profile'
        })
      })
    } finally {
      setDeletingCustomMapping(false)
    }
  }

  const formatSafeCsvRowError = (row: CsvInvalidRowItem): string => {
    if (row.unsupportedReason) return systemText(row.unsupportedReason)
    const { errorCode, errorField } = row
    if (errorCode && Object.hasOwn(CSV_ROW_ERROR_LABELS, errorCode)) {
      const label = CSV_ROW_ERROR_LABELS[errorCode as CsvRowErrorCode]
      if (!errorField) return label
      const field = t(`field.${errorField}`, { defaultValue: errorField })
      return `[${field}] ${label}`
    }
    return privacyBlur ? t('preview.hiddenError') : systemText(row.error)
  }

  const renderRuleBadge = (r: CsvImportPreviewRow) => {
    if (!r.matchedRuleId) return null
    return (
      <Badge tone="accent" className="ml-1">
        {t('rules.badge', {
          name: ledgerText(r.matchedRuleName ?? r.matchedRuleId), version: r.matchedRuleVersion ?? 1
        })}
      </Badge>
    )
  }

  const renderFxBadgeOrInput = (r: CsvImportPreviewRow) => {
    if (r.fxStatus === 'missing_historical_fx') {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="danger">{t('fx.missing')}</Badge>
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
            1 {r.currency} =
          </span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={t('fx.row', { row: r.rowIndex + 1, currency: r.currency, baseCurrency })}
            placeholder={t('fx.hint')}
            value={fxDrafts[r.rowIndex] ?? ''}
            onChange={(e) =>
              setFxDrafts((prev) => ({
                ...prev,
                [r.rowIndex]: e.target.value.replace(/[^\d.]/g, '')
              }))
            }
            className="fv-input !h-6 w-[86px] font-mono-num !px-1.5 !text-[11.5px]"
          />
          <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            {baseCurrency}
          </span>
        </div>
      )
    }
    if (r.fxStatus === 'row_explicit' && r.txFxRateMicros) {
      return (
        <Badge tone="ok">
          {t('fx.explicit', {
            rate: fromFxMicros(r.txFxRateMicros),
            source: r.fxSourceUsed === 'user_override' ? t('fx.override') : t('fx.original')
          })}
        </Badge>
      )
    }
    if (r.fxStatus === 'historical_lookup' && r.txFxRateMicros) {
      return (
        <span className="font-mono-num text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
          {t('fx.historical', { rate: fromFxMicros(r.txFxRateMicros) })}
        </span>
      )
    }
    return null
  }

  const renderRepaymentSelector = (r: CsvImportPreviewRow) => {
    const candidates = r.repaymentCandidates ?? []
    const choice = getEffectiveRepaymentChoice(r)
    const selectVal =
      choice?.resolution === 'auto_exact'
        ? 'auto_exact'
        : choice?.resolution === 'link_existing' && choice.linkedPaymentId
          ? `link:${choice.linkedPaymentId}`
          : 'skip'

    return (
      <select
        aria-label={t('repayment.action', { row: r.rowIndex + 1 })}
        value={selectVal}
        onChange={(e) => {
          const val = e.target.value
          setRepaymentResolutions((prev) => ({
            ...prev,
            [r.rowIndex]:
              val === 'auto_exact'
                ? { resolution: 'auto_exact', linkedPaymentId: r.linkedPaymentId ?? null }
                : val.startsWith('link:')
                  ? { resolution: 'link_existing', linkedPaymentId: val.slice(5) }
                  : { resolution: 'skip', linkedPaymentId: null }
          }))
        }}
        className="fv-select !h-6 !px-1.5 !text-[11px]"
      >
        {r.repaymentResolution === 'auto_exact' ? (
          <option value="auto_exact">{t('repayment.matched')}</option>
        ) : null}
        <option value="skip">{t('repayment.skip')}</option>
        {candidates.map((c) => (
          <option key={c.paymentId} value={`link:${c.paymentId}`}>
            {t('repayment.link', { cycle: c.cycleKey, date: formatDate(locale, c.paidAt.slice(0, 10)) })}
          </option>
        ))}
      </select>
    )
  }

  const ocrMessage = (result: OcrParseResult): string => {
    if (result.status !== 'ok') return systemText(result.message)
    const records = result.candidates.length
    if (result.engineUsed === 'byok_multimodal') {
      return t('services:ocrByokResults', { host: result.externalHostUsed ?? displayHost, records })
    }
    if (result.engineUsed === 'ollama_local') {
      return t('services:ocrOllamaResults', { model: ocrSettings?.ollamaModel ?? 'Ollama', records })
    }
    return records > 0 ? t('services:ocrTesseractResults', { records }) : t('services:ocrTesseractNoMatch')
  }

  const activeTabTotalRows = !preview
    ? 0
    : bucketTab === 'action_needed'
      ? actionNeededItems.length
      : bucketTab === 'valid'
        ? preview.validRows.length
        : bucketTab === 'suspected'
          ? preview.suspectedDuplicateRows.length
          : bucketTab === 'duplicate'
            ? preview.duplicateExactRows.length
            : preview.invalidRows.length

  const totalPages = Math.max(1, Math.ceil(activeTabTotalRows / pageSize))
  const safePage = Math.min(currentPage, totalPages)
  const pageStart = (safePage - 1) * pageSize
  const pageEnd = Math.min(activeTabTotalRows, pageStart + pageSize)

  const hasPendingFxDrafts = Object.values(fxDrafts).some((v) => v.trim().length > 0)

  const canCommit =
    Boolean(preview) &&
    Boolean(previewToken) &&
    !previewInvalidated &&
    !committing &&
    !revalidating &&
    unresolvedMissingFxRows.length === 0 &&
    commitSummaryCounts.executableCount > 0

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('title')}
      description={t('description')}
      widthClass="max-w-[860px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11.5px]">
            {unresolvedMissingFxRows.length > 0 ? (
              <Badge tone="danger">
                {t('fx.blocked', { total: unresolvedMissingFxRows.length })}
              </Badge>
            ) : preview && (preview.ruleMatchCount ?? 0) > 0 ? (
              <Badge tone="accent">{t('rules.matched', { total: preview.ruleMatchCount })}</Badge>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
              {t('close')}
            </button>
            {unresolvedMissingFxRows.length > 0 || hasPendingFxDrafts ? (
              <button
                type="button"
                disabled={revalidating || loading}
                onClick={() => void handleRevalidatePreview()}
                className="fv-btn"
              >
                <RefreshCw size={13} strokeWidth={1.85} className={revalidating ? 'fv-spin' : ''} />
                <span>{revalidating ? t('preview.checking') : t('preview.revalidate')}</span>
              </button>
            ) : null}
            <button
              type="button"
              disabled={!canCommit}
              onClick={() => void handleCommitImport()}
              className="fv-btn fv-btn-primary"
            >
              <Upload size={13} strokeWidth={1.85} />
              <span>
                {committing
                  ? t('preview.committing')
                  : unresolvedMissingFxRows.length > 0
                    ? t('fx.complete', { total: unresolvedMissingFxRows.length })
                    : commitSummaryCounts.skippedRepaymentCount > 0
                      ? t('preview.confirmSkipping', {
                          total: commitSummaryCounts.executableCount,
                          skipped: commitSummaryCounts.skippedRepaymentCount
                        })
                      : t('preview.confirm', { total: commitSummaryCounts.executableCount })}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {error ? (
          <div
            role="alert"
            className="rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            {systemText(error)}
          </div>
        ) : null}

        {/* Top Input Mode Switch + Preset & Rules Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div
            role="tablist"
            aria-label={t('source.label')}
            className="fv-segmented flex-wrap"
          >
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'file'}
              onClick={() => {
                if (inputMode !== 'file') {
                  setInputMode('file')
                  invalidateCurrentPreview(false)
                  setError(null)
                }
              }}
              className="fv-segmented-btn !h-7 !px-3"
            >
              <FolderOpen
                size={13}
                strokeWidth={1.8}
                style={{ color: inputMode === 'file' ? 'var(--accent)' : 'var(--ink-muted)' }}
              />
              <span>{t('source.file')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'paste'}
              onClick={() => {
                if (inputMode !== 'paste') {
                  setInputMode('paste')
                  invalidateCurrentPreview(false)
                  setError(null)
                }
              }}
              className="fv-segmented-btn !h-7 !px-3"
            >
              <ClipboardPaste
                size={13}
                strokeWidth={1.8}
                style={{ color: inputMode === 'paste' ? 'var(--accent)' : 'var(--ink-muted)' }}
              />
              <span>{t('source.paste')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={inputMode === 'ocr'}
              onClick={() => {
                if (inputMode !== 'ocr') {
                  setInputMode('ocr')
                  invalidateCurrentPreview(false)
                  setError(null)
                }
              }}
              className="fv-segmented-btn !h-7 !px-3"
            >
              <ScanText
                size={13}
                strokeWidth={1.8}
                style={{ color: inputMode === 'ocr' ? 'var(--accent)' : 'var(--ink-muted)' }}
              />
              <span>{t('source.ocr')}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={applyRules}
                onChange={(e) => {
                  const next = e.target.checked
                  setApplyRules(next)
                  invalidateCurrentPreview(true)
                }}
              />
              <Wand2 size={12.5} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
              <span>{t('rules.apply', { total: enabledRulesCount })}</span>
            </label>

            <button
              type="button"
              onClick={() => {
                handleClose()
                setActiveView('settings')
                window.setTimeout(() => {
                  document.getElementById('import-rules-section')?.scrollIntoView({ behavior: 'smooth' })
                }, 80)
              }}
              className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
              title={t('rules.settingsHint')}
            >
              <Settings2 size={12.5} strokeWidth={1.75} />
              <span>{t('rules.settings')}</span>
            </button>
          </div>
        </div>

        {/* Broker / Platform Preset Selector Bar */}
        <div
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-[10px] border px-3.5 py-2.5"
          style={{ backgroundColor: 'var(--bg-drawer)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <label
              htmlFor="csv-preset-select"
              className="text-[12px] font-medium whitespace-nowrap"
              style={{ color: 'var(--ink-secondary)' }}
            >
              {t('preset.label')}
            </label>
            <select
              id="csv-preset-select"
              value={presetSelection}
              onChange={(e) => {
                const next = e.target.value as PresetSelection
                setPresetSelection(next)
                if (next !== 'auto') {
                  const def = IMPORT_PRESETS[next]
                  setMapping((m) => ({
                    ...m,
                    institutionCode: def.defaultInstitutionCode,
                    defaultCurrency: def.defaultCurrency
                  }))
                }
                invalidateCurrentPreview(true)
              }}
              className="fv-select !h-7 max-w-[270px] !text-[12px]"
            >
              <option value="auto">{t('preset.auto')}</option>
              {IMPORT_PRESET_IDS.map((pid) => (
                <option key={pid} value={pid}>
                  {IMPORT_PRESETS[pid].name}
                </option>
              ))}
            </select>

            {preview?.presetId ? (
              <Badge tone="accent">
                <Sparkles size={10.5} strokeWidth={2} className="mr-1 inline" />
                {presetSelection === 'auto'
                  ? t('preset.detected', { name: IMPORT_PRESETS[preview.presetId].name })
                  : t('preset.selected', { name: IMPORT_PRESETS[preview.presetId].name })}
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {IMPORT_PRESETS[effectivePresetId].notes}
            </span>
            <button
              type="button"
              data-testid="csv-sample-preview-btn"
              disabled={loadingSample}
              onClick={() => void handleLoadSampleCsv('preview')}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              <FileSpreadsheet size={11.5} strokeWidth={1.85} />
              <span>{t('v14:csvSample.previewBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="csv-sample-download-btn"
              disabled={loadingSample}
              onClick={() => void handleLoadSampleCsv('download')}
              className="fv-btn !h-6 !px-2 !text-[11px]"
            >
              <Download size={11.5} strokeWidth={1.85} />
              <span>{t('v14:csvSample.downloadBtn')}</span>
            </button>
          </div>
        </div>

        {samplePreview ? (
          <div
            data-testid="csv-sample-preview-box"
            className="space-y-2 rounded-[10px] border px-3.5 py-2.5 text-[11.5px]"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--accent-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('v14:csvSample.previewHeading', { fileName: samplePreview.fileName })}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="csv-sample-load-paste-btn"
                  onClick={() => {
                    setPasteText(samplePreview.csvContent)
                    setInputMode('paste')
                    setPresetSelection(samplePreview.presetId)
                    invalidateCurrentPreview(false)
                    pushToast({ tone: 'ok', title: t('v14:csvSample.loadedPasteToast') })
                  }}
                  className="fv-btn fv-btn-primary !h-6 !px-2 !text-[11px]"
                >
                  {t('v14:csvSample.loadToPasteBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setSamplePreview(null)}
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  {t('v14:csvSample.hidePreviewBtn')}
                </button>
              </div>
            </div>
            <pre
              className="m-0 max-h-[120px] overflow-auto rounded-[6px] border p-2 font-mono text-[11px]"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              {privacyBlur ? '••••••' : samplePreview.csvContent}
            </pre>
          </div>
        ) : null}

        {/* Saved Custom CSV Mapping Profiles Bar (v1.9.5) */}
        <div
          data-testid="csv-saved-mappings-bar"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3.5 py-2"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 text-[11.5px] font-medium whitespace-nowrap"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <Bookmark size={12.5} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <span>
                {t('savedMappings.label', { defaultValue: 'Saved Custom Mappings' })}
              </span>
            </span>
            <select
              data-testid="csv-saved-mappings-select"
              aria-label={t('savedMappings.selectAria', {
                defaultValue: 'Select saved custom CSV mapping profile'
              })}
              value={selectedCustomMappingId}
              onChange={(e) => handleSelectCustomMapping(e.target.value)}
              className="fv-select !h-7 min-w-[168px] max-w-[240px] !text-[11.5px]"
            >
              <option value="">
                {customCsvMappings.length > 0
                  ? t('savedMappings.placeholder', {
                      count: customCsvMappings.length,
                      defaultValue: 'Choose profile ({{count}})…'
                    })
                  : t('savedMappings.emptyOption', {
                      defaultValue: 'No saved profiles yet'
                    })}
              </option>
              {customCsvMappings.map((profile, idx) => (
                <option key={profile.id} value={profile.id}>
                  {privacyBlur ? `•••••• #${idx + 1}` : profile.name} ({profile.defaultCurrency})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type={privacyBlur ? 'password' : 'text'}
              data-testid="csv-mapping-name-input"
              aria-label={t('savedMappings.nameInputAria', {
                defaultValue: 'Custom mapping profile name'
              })}
              value={customMappingName}
              onChange={(e) => setCustomMappingName(e.target.value)}
              placeholder={
                privacyBlur
                  ? '••••••'
                  : t('savedMappings.namePlaceholder', {
                      defaultValue: 'e.g. Regional Broker CSV'
                    })
              }
              className="fv-input !h-7 !w-[168px] !text-[11.5px]"
            />
            <button
              type="button"
              data-testid="csv-save-mapping-btn"
              disabled={savingCustomMapping || !customMappingName.trim()}
              onClick={() => void handleSaveCustomMapping()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Save size={12} strokeWidth={1.85} />
              <span>
                {savingCustomMapping
                  ? t('savedMappings.savingBtn', { defaultValue: 'Saving…' })
                  : t('savedMappings.saveBtn', { defaultValue: 'Save Mapping' })}
              </span>
            </button>
            <button
              type="button"
              data-testid="csv-delete-mapping-btn"
              disabled={deletingCustomMapping || !selectedCustomMappingId}
              onClick={() => void handleDeleteCustomMapping()}
              className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
              aria-label={t('savedMappings.deleteBtn', { defaultValue: 'Delete' })}
            >
              <Trash2 size={12} strokeWidth={1.85} />
              <span>{t('savedMappings.deleteBtn', { defaultValue: 'Delete' })}</span>
            </button>
          </div>
        </div>

        {/* Input Source Area: File Picker OR Paste Textarea */}
        {inputMode === 'file' ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border px-3.5 py-3"
            style={{ backgroundColor: 'var(--bg-drawer)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex min-w-0 items-center gap-2">
              <FileSpreadsheet size={16} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
              <div className="min-w-0">
                <div className="truncate text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {fileName || t('file.empty')}
                </div>
                <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {preview ? (
                    <>
                      <Badge tone="accent">{preview.encoding.toUpperCase()}</Badge>
                      <span>{t('file.count', { total: preview.totalRows })}</span>
                    </>
                  ) : fileHandle ? (
                    <Badge tone="warn">{t('file.changed')}</Badge>
                  ) : (
                    <span>{t('file.hint')}</span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void handlePickOrRePreview()}
              className="fv-btn"
            >
              <FolderOpen size={13} strokeWidth={1.75} />
              <span>{loading ? t('file.reading') : fileHandle ? t('file.change') : t('file.choose')}</span>
            </button>
          </div>
        ) : inputMode === 'paste' ? (
          <div
            className="space-y-2 rounded-[10px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-drawer)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="csv-paste-textarea"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-primary)' }}
              >
                {t('paste.hint')}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                {privacyBlur && pasteText.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setRevealPasteInPrivacy((v) => !v)}
                    className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                  >
                    {revealPasteInPrivacy ? (
                      <>
                        <EyeOff size={12} strokeWidth={1.8} />
                        <span>{t('paste.hide')}</span>
                      </>
                    ) : (
                      <>
                        <Eye size={12} strokeWidth={1.8} />
                        <span>{t('paste.reveal')}</span>
                      </>
                    )}
                  </button>
                ) : null}
                <span className="font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  {pasteStats.chars > 0
                    ? t('paste.stats', {
                        chars: formatNumber(locale, pasteStats.chars), rows: formatNumber(locale, pasteStats.rows),
                        format: pasteStats.isTsv ? 'TSV' : 'CSV'
                      })
                    : t('paste.waiting')}
                </span>
              </div>
            </div>
            {privacyBlur && !revealPasteInPrivacy ? (
              <div
                data-testid="csv-paste-privacy-mask"
                data-privacy-masked="true"
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text')
                  if (typeof pasted === 'string' && pasted.length > 0) {
                    e.preventDefault()
                    setPasteText(pasted)
                    invalidateCurrentPreview(true)
                  }
                }}
                className="relative overflow-hidden rounded-[6px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)'
                }}
              >
                {/* Blurred backdrop placeholder (never renders raw clipboard amounts in DOM while masked) */}
                <textarea
                  id="csv-paste-textarea"
                  aria-label={t('paste.maskedLabel')}
                  data-privacy-masked="true"
                  rows={5}
                  spellCheck={false}
                  value={pasteText.length > 0 ? '••••••\t••••••\t••••••\n••••••\t••••••\t••••••' : ''}
                  onChange={(e) => {
                    if (pasteText.length === 0) {
                      setPasteText(e.target.value)
                      invalidateCurrentPreview(true)
                    }
                  }}
                  placeholder={t('paste.maskedHint')}
                  className="w-full p-2.5 font-mono-num text-[12px] leading-[1.45] outline-none select-none"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    color: 'var(--ink-muted)',
                    filter: pasteText.length > 0 ? 'blur(6px)' : undefined
                  }}
                />
                {pasteText.length > 0 ? (
                  <div
                    role="status"
                    className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4 text-center"
                    style={{
                      backgroundColor: 'color-mix(in srgb, var(--bg-surface) 82%, transparent)',
                      color: 'var(--ink-secondary)'
                    }}
                  >
                    <div className="font-mono-num text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('paste.masked')}
                    </div>
                    <div className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('paste.maskedStats', {
                        chars: formatNumber(locale, pasteStats.chars), rows: formatNumber(locale, pasteStats.rows),
                        format: pasteStats.isTsv ? 'TSV' : 'CSV'
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : (
              <textarea
                id="csv-paste-textarea"
                rows={5}
                spellCheck={false}
                value={pasteText}
                onChange={(e) => {
                  setPasteText(e.target.value)
                  invalidateCurrentPreview(true)
                }}
                placeholder={t('paste.example')}
                className="w-full rounded-[6px] border p-2.5 font-mono-num text-[12px] leading-[1.45] outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-primary)'
                }}
              />
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('paste.supported')}
              </span>
              <div className="flex items-center gap-2">
                {pasteText.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setPasteText('')
                      invalidateCurrentPreview(false)
                    }}
                    className="fv-btn fv-btn-ghost !h-7 !text-[11.5px]"
                  >
                    {t('paste.clear')}
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={loading || pasteText.trim().length === 0}
                  onClick={() => void handlePreviewPaste()}
                  className="fv-btn fv-btn-primary !h-7 !text-[12px]"
                >
                  <RefreshCw size={12} strokeWidth={1.85} className={loading ? 'fv-spin' : ''} />
                  <span>{loading ? t('paste.parsing') : t('paste.preview')}</span>
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {inputMode === 'ocr' ? (
          <div
            className="space-y-3 rounded-[10px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-drawer)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <ScanText size={15} strokeWidth={1.8} style={{ color: 'var(--accent)' }} />
                <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('ocr.heading')}
                </span>
                <Badge tone={activeOcrMode === 'byok_multimodal' ? 'warn' : 'ok'}>
                  {t('ocr.current', { mode: t(`ocr.mode.${activeOcrMode}`) })}
                </Badge>
              </div>

              <button
                type="button"
                onClick={() => {
                  handleClose()
                  setActiveView('settings')
                  window.setTimeout(() => {
                    document.getElementById('ocr-settings-section')?.scrollIntoView({ behavior: 'smooth' })
                  }, 80)
                }}
                className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
              >
                <Settings2 size={12} strokeWidth={1.8} />
                <span>{t('ocr.change')}</span>
              </button>
            </div>

            {activeOcrMode === 'byok_multimodal' ? (
              <div
                className="space-y-2 rounded-[6px] border px-3 py-2.5 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--ink-primary)'
                }}
              >
                <div className="flex items-start gap-2">
                  <ShieldAlert size={14} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    <strong>{t('ocr.external')}</strong>{' '}
                    {t('ocr.upload', { host: displayHost })}
                  </span>
                </div>
                <div className="pl-5">
                  <input
                    type="text"
                    value={byokImagePathDraft}
                    onChange={(e) => {
                      setByokImagePathDraft(e.target.value)
                      setConfirmedByokBinding(null)
                    }}
                    placeholder={t('ocr.path')}
                    className="fv-input !h-7 w-full font-mono-num !text-[11.5px]"
                  />
                </div>
                <label className="flex items-center gap-2 pl-5 text-[12px] font-medium">
                  <input
                    type="checkbox"
                    checked={isByokConfirmedForCurrentImage}
                    onChange={(e) =>
                      setConfirmedByokBinding(e.target.checked ? { ...currentByokBinding } : null)
                    }
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {t('ocr.consent', {
                      image: byokImagePathDraft.trim()
                        ? t('ocr.file', { path: byokImagePathDraft.trim() })
                        : t('ocr.single'),
                      host: displayHost
                    })}
                  </span>
                </label>
              </div>
            ) : (
              <div className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                {activeOcrMode === 'local_tesseract'
                  ? t('ocr.tesseract')
                  : t('ocr.ollama', { endpoint: ocrSettings?.ollamaBaseUrl ?? 'http://127.0.0.1:11434' })}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={
                  ocrLoading || (activeOcrMode === 'byok_multimodal' && !isByokConfirmedForCurrentImage)
                }
                onClick={() => void handlePickAndRunOcr()}
                className="fv-btn fv-btn-primary"
              >
                <ScanText size={13.5} strokeWidth={1.9} />
                <span>{ocrLoading ? t('ocr.reading') : t('ocr.choose')}</span>
              </button>

              {ocrResult && ocrResult.csvTextForPreview.trim().length > 0 ? (
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleTransferOcrToPreview()}
                  className="fv-btn"
                >
                  <ArrowRight size={13.5} strokeWidth={1.9} />
                  <span>{t('ocr.transfer')}</span>
                </button>
              ) : null}
            </div>

            {ocrResult ? (
              <div className="space-y-2.5 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={ocrResult.status === 'ok' ? 'ok' : 'warn'}>
                      {ocrResult.status === 'ok' ? t('ocr.done') : t('ocr.unavailable')}
                    </Badge>
                    <span style={{ color: 'var(--ink-secondary)' }}>
                      {t('ocr.count', { total: ocrResult.candidates.length })}
                    </span>
                    {ocrResult.externalHostUsed ? (
                      <Badge tone="warn">{t('ocr.host', { host: ocrResult.externalHostUsed })}</Badge>
                    ) : ocrResult.engineUsed === 'ollama_local' ? (
                      <Badge tone="ok">{t('ocr.local')}</Badge>
                    ) : (
                      <Badge tone="ok">{t('ocr.offline')}</Badge>
                    )}
                  </div>
                  <span style={{ color: 'var(--ink-muted)' }}>{ocrMessage(ocrResult)}</span>
                </div>

                {ocrResult.candidates.length > 0 ? (
                  <div
                    className="max-h-[210px] overflow-auto rounded-[6px] border"
                    style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
                  >
                    <table className="w-full border-collapse text-[11.5px] tabular-nums">
                      <thead>
                        <tr
                          className="border-b text-left text-[11px]"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--ink-muted)'
                          }}
                        >
                          <th className="px-2.5 py-1.5 font-medium">{t('field.symbol')}</th>
                          <th className="px-2.5 py-1.5 font-medium">{t('field.name')}</th>
                          <th className="px-2.5 py-1.5 font-medium">{t('ocr.guess')}</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">{t('field.quantity')}</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">{t('field.unitPrice')}</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">{t('field.amount')}</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">{t('ocr.confidence')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {ocrResult.candidates.map((cand) => (
                          <tr key={cand.rowIndex} className="fv-table-row">
                            <td className="px-2.5 py-1.5 font-mono-num font-medium">
                              {cand.symbol || '--'}
                            </td>
                            <td className="px-2.5 py-1.5">{cand.name}</td>
                            <td className="px-2.5 py-1.5">
                              <Badge tone="neutral">{t(`holdings:event.${cand.eventTypeGuess}`)}</Badge>
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono-num">
                              <MaskedValue value={cand.quantityText ?? '--'} />
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono-num">
                              <MaskedValue value={cand.priceText ? `${cand.currencyGuess} ${cand.priceText}` : '--'} />
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono-num">
                              <MaskedValue value={cand.amountText ? `${cand.currencyGuess} ${cand.amountText}` : '--'} />
                            </td>
                            <td className="px-2.5 py-1.5 text-right">
                              <Badge
                                tone={
                                  cand.confidence === 'high'
                                    ? 'ok'
                                    : cand.confidence === 'medium'
                                      ? 'warn'
                                      : 'danger'
                                }
                              >
                                {cand.confidence === 'high'
                                  ? t('ocr.high')
                                  : cand.confidence === 'medium'
                                    ? t('ocr.medium')
                                    : t('ocr.low')}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {ocrResult.rawTextPreview ? (
                  <details className="text-[11.5px]">
                    <summary className="cursor-pointer select-none" style={{ color: 'var(--ink-secondary)' }}>
                      {t('ocr.raw')}
                    </summary>
                    <pre
                      className="mt-1.5 max-h-[120px] overflow-auto rounded-[6px] border p-2 font-mono-num text-[11px] whitespace-pre-wrap"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--ink-secondary)'
                      }}
                    >
                      {privacyBlur ? t('ocr.masked') : ocrResult.rawTextPreview}
                    </pre>
                  </details>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Account Attribution & Optional Manual Column Mapping */}
        {fileHandle || preview || (inputMode === 'paste' && pasteText.trim().length > 0) ? (
          <div
            className="space-y-3 rounded-[10px] border p-3.5"
            style={{ backgroundColor: 'var(--bg-drawer)', borderColor: 'var(--border-hairline)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {t('mapping.heading')}
                </span>
                {fileHeaders.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowColumnMapping((v) => !v)}
                    className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                  >
                    {showColumnMapping ? (
                      <>
                        <ChevronUp size={12} strokeWidth={1.8} />
                        <span>{t('mapping.collapse')}</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown size={12} strokeWidth={1.8} />
                        <span>{t('mapping.expand', { total: fileHeaders.length })}</span>
                      </>
                    )}
                  </button>
                ) : null}
              </div>
              <button
                type="button"
                disabled={loading || revalidating}
                onClick={() => {
                  if (inputMode === 'paste') {
                    void handlePreviewPaste()
                  } else if (fileHandle) {
                    void handlePickOrRePreview(fileHandle, mapping)
                  }
                }}
                className={
                  previewInvalidated
                    ? 'fv-btn fv-btn-primary !h-7 !text-[11.5px]'
                    : 'fv-btn !h-7 !text-[11.5px]'
                }
              >
                <RefreshCw
                  size={12}
                  strokeWidth={1.75}
                  className={loading || revalidating ? 'fv-spin' : ''}
                />
                <span>{t('mapping.apply')}</span>
              </button>
            </div>

            {previewInvalidated ? (
              <div
                className="flex items-center gap-2 rounded-[4px] border px-2.5 py-1.5 text-[11.5px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <AlertTriangle size={13} strokeWidth={1.85} />
                <span>{t('mapping.changed')}</span>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="flex flex-col gap-1">
                <label htmlFor="csv-target-acct" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('mapping.account')}
                </label>
                <select
                  id="csv-target-acct"
                  value={mapping.targetAccountId}
                  onChange={(e) =>
                    updateMappingAndInvalidate((m) => ({ ...m, targetAccountId: e.target.value }))
                  }
                  className="fv-select !h-7 !text-[12px]"
                >
                  {activeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {ledgerText(a.name)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="csv-inst" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('mapping.institution')}
                </label>
                <input
                  id="csv-inst"
                  value={mapping.institutionCode}
                  onChange={(e) =>
                    updateMappingAndInvalidate((m) => ({ ...m, institutionCode: e.target.value }))
                  }
                  className="fv-input !h-7 !text-[12px]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="csv-ext-acct" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('mapping.externalAccount')}
                </label>
                <input
                  id="csv-ext-acct"
                  value={mapping.externalAccountRef}
                  onChange={(e) =>
                    updateMappingAndInvalidate((m) => ({ ...m, externalAccountRef: e.target.value }))
                  }
                  className="fv-input !h-7 !text-[12px]"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor="csv-def-cur" className="text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                  {t('mapping.defaultCurrency')}
                </label>
                <select
                  id="csv-def-cur"
                  value={mapping.defaultCurrency}
                  onChange={(e) =>
                    updateMappingAndInvalidate((m) => ({
                      ...m,
                      defaultCurrency: e.target.value as CurrencyCode
                    }))
                  }
                  className="fv-select !h-7 !text-[12px]"
                >
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {showColumnMapping && fileHeaders.length > 0 ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {(
                  [
                    { key: 'eventDateCol', label: t('mapping.eventDate'), optional: false },
                    { key: 'eventTypeCol', label: t('mapping.eventType'), optional: false },
                    { key: 'symbolCol', label: t('mapping.symbol'), optional: false },
                    { key: 'quantityCol', label: t('mapping.quantity'), optional: false },
                    { key: 'unitPriceCol', label: t('mapping.price'), optional: false },
                    { key: 'grossAmountCol', label: t('mapping.gross'), optional: true },
                    { key: 'feeCol', label: t('mapping.fee'), optional: true },
                    { key: 'taxCol', label: t('mapping.tax'), optional: true },
                    { key: 'currencyCol', label: t('mapping.currency'), optional: true },
                    { key: 'txFxRateCol', label: t('mapping.rate'), optional: true },
                    { key: 'externalTxIdCol', label: t('mapping.externalId'), optional: true },
                    { key: 'noteCol', label: t('mapping.note'), optional: true }
                  ] as const
                ).map((field) => {
                  const val = mapping[field.key]
                  return (
                    <div key={field.key} className="flex flex-col gap-0.5">
                      <label className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        {field.label}
                      </label>
                      <select
                        aria-label={field.label}
                        value={val === null || val === undefined ? '' : String(val)}
                        onChange={(e) => updateCol(field.key, e.target.value)}
                        className="fv-select !h-7 !px-1.5 !text-[11.5px]"
                      >
                        {field.optional ? <option value="">{t('mapping.ignore')}</option> : null}
                        {fileHeaders.map((header, idx) => (
                          <option key={`${header}-${idx}`} value={idx}>
                            #{idx + 1} {header || t('mapping.empty')}
                          </option>
                        ))}
                      </select>
                    </div>
                  )
                })}
              </div>
            ) : null}

            <label className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--ink-secondary)' }}>
              <input
                type="checkbox"
                checked={linkCashAccount}
                onChange={(e) => setLinkCashAccount(e.target.checked)}
              />
              <span>{t('mapping.linkCash')}</span>
            </label>
          </div>
        ) : null}

        {/* Preset Warnings & Unsupported Asset / USDT / Derivatives Explanation Banner */}
        {preview &&
        !previewInvalidated &&
        ((preview.presetWarnings && preview.presetWarnings.length > 0) || unsupportedInvalidCount > 0) ? (
          <div
            role="status"
            className="space-y-1 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--status-warn)'
            }}
          >
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13.5} strokeWidth={1.85} />
              <span>
                {t('preset.warning')}
                {unsupportedInvalidCount > 0 ? t('preset.blocked', { total: unsupportedInvalidCount }) : ''}
              </span>
            </div>
            {preview.presetWarnings && preview.presetWarnings.length > 0 ? (
              <ul className="m-0 list-disc pl-5 text-[11.5px]">
                {preview.presetWarnings.map((w, idx) => (
                  <li key={idx}>{systemText(w)}</li>
                ))}
              </ul>
            ) : (
              <div className="text-[11.5px]">
                {t('preset.blockedHint')}
              </div>
            )}
          </div>
        ) : null}

        {/* Missing Historical FX Action Banner */}
        {preview && !previewInvalidated && unresolvedMissingFxRows.length > 0 ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-danger-soft)',
              borderColor: 'var(--status-danger-border)',
              color: 'var(--status-danger)'
            }}
          >
            <span className="flex items-center gap-1.5">
              <AlertTriangle size={13.5} strokeWidth={1.85} />
              <span>
                {t('fx.explain', { total: unresolvedMissingFxRows.length })}
              </span>
            </span>
            <div className="flex items-center gap-1.5">
              {bucketTab !== 'action_needed' ? (
                <button
                  type="button"
                  onClick={() => {
                    setBucketTab('action_needed')
                    setCurrentPage(1)
                  }}
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  {t('fx.find')}
                </button>
              ) : null}
              <button
                type="button"
                disabled={revalidating}
                onClick={() => void handleRevalidatePreview()}
                className="fv-btn fv-btn-danger !h-6 !px-2.5 !text-[11px]"
              >
                <RefreshCw size={11.5} strokeWidth={1.85} className={revalidating ? 'fv-spin' : ''} />
                <span>{t('preview.revalidate')}</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* 5-Bucket Preview Tabs with Pagination & Action-Needed Filter (R2 #27) */}
        {preview && !previewInvalidated ? (
          <div className="space-y-2.5">
            {actionNeededItems.length > 0 &&
            bucketTab !== 'action_needed' &&
            unresolvedMissingFxRows.length === 0 ? (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-warn-soft)',
                  borderColor: 'var(--status-warn-border)',
                  color: 'var(--status-warn)'
                }}
              >
                <span className="flex items-center gap-1.5">
                  <ListFilter size={13.5} strokeWidth={1.85} />
                  <span>
                    {t('preview.reviewSummary', {
                      total: actionNeededItems.length,
                      payments: commitSummaryCounts.pendingRepaymentTotal,
                      duplicates: preview.suspectedDuplicateRows.length
                    })}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setBucketTab('action_needed')
                    setCurrentPage(1)
                  }}
                  className="fv-btn !h-6 !px-2 !text-[11px]"
                >
                  {t('preview.filter')}
                </button>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(
                [
                  {
                    id: 'action_needed',
                    label: t('tabs.review'),
                    count: actionNeededItems.length,
                    tone:
                      unresolvedMissingFxRows.length > 0
                        ? 'danger'
                        : actionNeededItems.length > 0
                          ? 'warn'
                          : 'neutral',
                    icon: ListFilter
                  },
                  {
                    id: 'valid',
                    label: t('tabs.valid'),
                    count: preview.validRows.length,
                    tone: 'ok',
                    icon: CheckCircle2
                  },
                  {
                    id: 'suspected',
                    label: t('tabs.suspected'),
                    count: preview.suspectedDuplicateRows.length,
                    tone: 'warn',
                    icon: AlertTriangle
                  },
                  {
                    id: 'duplicate',
                    label: t('tabs.duplicate'),
                    count: preview.duplicateExactRows.length,
                    tone: 'neutral',
                    icon: FileSpreadsheet
                  },
                  {
                    id: 'invalid',
                    label: t('tabs.invalid'),
                    count: preview.invalidRows.length,
                    tone: 'danger',
                    icon: XCircle
                  }
                ] as const
              ).map((b) => {
                const Icon = b.icon
                const active = bucketTab === b.id
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setBucketTab(b.id)
                      setCurrentPage(1)
                    }}
                    className="flex items-center justify-between rounded-[8px] border px-2.5 py-2 text-left transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)'
                    }}
                  >
                    <span className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      <Icon
                        size={13}
                        strokeWidth={active ? 2 : 1.75}
                        style={{ color: active ? 'var(--accent)' : 'var(--ink-muted)' }}
                      />
                      <span>{b.label}</span>
                    </span>
                    <Badge tone={b.tone}>{b.count}</Badge>
                  </button>
                )
              })}
            </div>

            <div
              className="max-h-[280px] overflow-auto rounded-[8px] border"
              style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-surface)' }}
            >
              {bucketTab === 'action_needed' ? (
                actionNeededItems.length === 0 ? (
                  <div className="p-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('preview.ready')}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('field.row')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('field.eventDate')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.assetTypeRule')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('field.grossAmount')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.action')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {actionNeededItems.slice(pageStart, pageEnd).map((item) => (
                        <tr
                          key={`${item.kind}-${item.row.rowIndex}`}
                          className="fv-table-row"
                          style={{
                            backgroundColor:
                              item.kind === 'missing_fx' ? 'var(--status-danger-soft)' : undefined
                          }}
                        >
                          <td className="px-2.5 py-1.5 font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                            {item.row.rowIndex + 1}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono-num whitespace-nowrap">
                            {formatDate(locale, item.row.eventDate)}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="font-mono-num font-medium">
                                {item.row.symbol || t('cash')}
                              </span>
                              <Badge tone={item.kind === 'missing_fx' ? 'danger' : 'warn'}>
                                {t(`holdings:event.${item.row.eventType}`)}
                              </Badge>
                              {renderRuleBadge(item.row)}
                            </div>
                            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                              {item.reason}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue value={formatMoney(locale, item.row.grossAmountMinor, item.row.currency)} />
                          </td>
                          <td className="px-2.5 py-1.5">
                            <div className="flex flex-col gap-1.5">
                              {item.kind === 'missing_fx' ? renderFxBadgeOrInput(item.row) : null}
                              {item.kind === 'suspected_duplicate' ||
                              (item.kind === 'missing_fx' && item.isSuspected) ? (
                                <label className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--ink-primary)' }}>
                                  <input
                                    type="checkbox"
                                    aria-label={t('preview.include', { row: item.row.rowIndex + 1 })}
                                    checked={Boolean(selectedSuspected[item.row.rowIndex])}
                                    onChange={(e) =>
                                      setSelectedSuspected((prev) => ({
                                        ...prev,
                                        [item.row.rowIndex]: e.target.checked
                                      }))
                                    }
                                  />
                                  <span>{t('preview.importSeparately')}</span>
                                </label>
                              ) : null}
                              {item.row.eventType === 'REPAYMENT' ? renderRepaymentSelector(item.row) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {bucketTab === 'valid' ? (
                preview.validRows.length === 0 ? (
                  <div className="p-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('preview.noValid')}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('field.row')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('field.eventDate')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.typeRule')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.asset')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('field.quantity')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('field.grossAmount')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.details')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.validRows.slice(pageStart, pageEnd).map((r) => (
                        <tr
                          key={r.rowIndex}
                          className="fv-table-row"
                        >
                          <td className="px-2.5 py-1.5 font-mono-num" style={{ color: 'var(--ink-muted)' }}>
                            {r.rowIndex + 1}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono-num whitespace-nowrap">{formatDate(locale, r.eventDate)}</td>
                          <td className="px-2.5 py-1.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge tone="accent">{t(`holdings:event.${r.eventType}`)}</Badge>
                              {renderRuleBadge(r)}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 font-mono-num font-medium">
                            {r.symbol || <span style={{ color: 'var(--ink-muted)' }}>{t('cash')}</span>}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue value={formatQuantity(locale, r.quantityScaled)} />
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue value={formatMoney(locale, r.grossAmountMinor, r.currency)} />
                          </td>
                          <td className="px-2.5 py-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            <div className="flex flex-col gap-1">
                              {renderFxBadgeOrInput(r)}
                              {r.eventType === 'REPAYMENT' ? (
                                renderRepaymentSelector(r)
                              ) : (
                                <span className="font-mono-num">{r.externalTxId ?? '-'}</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {bucketTab === 'suspected' ? (
                preview.suspectedDuplicateRows.length === 0 ? (
                  <div className="p-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('preview.noSuspected')}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.importAnyway')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.rowDate')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.assetTypeRule')}</th>
                        <th className="px-2.5 py-1.5 text-right font-medium">{t('field.grossAmount')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.reasonDetails')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.suspectedDuplicateRows.slice(pageStart, pageEnd).map((item) => (
                        <tr
                          key={item.row.rowIndex}
                          className="fv-table-row"
                        >
                          <td className="px-2.5 py-1.5">
                            <input
                              type="checkbox"
                              aria-label={t('preview.include', { row: item.row.rowIndex + 1 })}
                              checked={Boolean(selectedSuspected[item.row.rowIndex])}
                              onChange={(e) =>
                                setSelectedSuspected((prev) => ({
                                  ...prev,
                                  [item.row.rowIndex]: e.target.checked
                                }))
                              }
                            />
                          </td>
                          <td className="px-2.5 py-1.5 font-mono-num whitespace-nowrap">
                            #{item.row.rowIndex + 1} · {formatDate(locale, item.row.eventDate)}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="font-mono-num font-medium">{item.row.symbol || t('cash')}</span>
                              <Badge tone="warn">{t(`holdings:event.${item.row.eventType}`)}</Badge>
                              {renderRuleBadge(item.row)}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono-num whitespace-nowrap">
                            <MaskedValue value={formatMoney(locale, item.row.grossAmountMinor, item.row.currency)} />
                          </td>
                          <td className="px-2.5 py-1.5 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                            <div className="space-y-1">
                              <div>{systemText(item.reason)}</div>
                              {renderFxBadgeOrInput(item.row)}
                              {item.row.eventType === 'REPAYMENT' ? renderRepaymentSelector(item.row) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {bucketTab === 'duplicate' ? (
                preview.duplicateExactRows.length === 0 ? (
                  <div className="p-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('preview.noDuplicates')}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.rowNumber')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.externalKey')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.skipReason')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.duplicateExactRows.slice(pageStart, pageEnd).map((d) => (
                        <tr
                          key={d.rowIndex}
                          className="fv-table-row"
                        >
                          <td className="px-2.5 py-1.5 font-mono-num">{d.rowIndex + 1}</td>
                          <td className="px-2.5 py-1.5 font-mono-num text-[11.5px]">{d.externalKey}</td>
                          <td className="px-2.5 py-1.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {systemText(d.reason)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {bucketTab === 'invalid' ? (
                preview.invalidRows.length === 0 ? (
                  <div className="p-4 text-center text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('preview.noErrors')}
                  </div>
                ) : (
                  <table className="w-full border-collapse text-[12px] tabular-nums">
                    <thead>
                      <tr
                        className="border-b"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--ink-secondary)'
                        }}
                      >
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.rowNumber')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.error')}</th>
                        <th className="px-2.5 py-1.5 text-left font-medium">{t('column.rawRow')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.invalidRows.slice(pageStart, pageEnd).map((inv) => (
                        <tr
                          key={inv.rowIndex}
                          className="fv-table-row"
                        >
                          <td className="px-2.5 py-1.5 font-mono-num">{inv.rowIndex + 1}</td>
                          <td className="px-2.5 py-1.5" style={{ color: 'var(--status-danger)' }}>
                            {formatSafeCsvRowError(inv)}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono-num text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={inv.rawRow.join(' | ')} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}
            </div>

            {activeTabTotalRows > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                <div className="flex items-center gap-2">
                  <span className="font-mono-num">
                    {t('page.range', { first: pageStart + 1, last: pageEnd, total: activeTabTotalRows })}
                  </span>
                  <select
                    aria-label={t('page.size')}
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value) === 50 ? 50 : 25)
                      setCurrentPage(1)
                    }}
                    className="fv-select !h-6 !px-1.5 !text-[11px]"
                  >
                    <option value={25}>{t('page.perPage', { size: 25 })}</option>
                    <option value={50}>{t('page.perPage', { size: 50 })}</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    <ChevronLeft size={12} strokeWidth={1.85} />
                    <span>{t('page.previous')}</span>
                  </button>
                  <span className="font-mono-num px-1">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="fv-btn !h-6 !px-2 !text-[11px]"
                  >
                    <span>{t('page.next')}</span>
                    <ChevronRight size={12} strokeWidth={1.85} />
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  )
}
