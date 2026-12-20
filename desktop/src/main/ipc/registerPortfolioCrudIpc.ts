import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { tShared, type AppLocale } from '../../shared/i18n/core'
import type {
  CsvColumnMapping,
  CsvImportPreviewRow,
  CsvRepaymentMatchCandidate,
  CsvRowOverride,
  CurrencyCode,
  DbHealthStatus,
  ImportPresetId,
  ImportSourceOrigin,
  ProfileId
} from '../../shared/types/domain'
import {
  IPC_CHANNELS,
  type PickAndPreviewCsvResponse,
  type PreviewPasteCsvResponse,
  type RevalidateCsvPreviewResponse
} from '../../shared/types/ipc'
import {
  applyStockSplitSchema,
  archiveEntitySchema,
  confirmPendingFundSchema,
  createImportRuleSchema,
  createIncomeAnnouncementSchema,
  createSnapshotSchema,
  createTaxonomyDimensionSchema,
  createTaxonomyNodeSchema,
  csvCommitImportSchema,
  deleteByIdSchema,
  deleteCustomCsvMappingSchema,
  deleteImportRuleSchema,
  deleteIncomeAnnouncementSchema,
  deleteReconciliationLockSchema,
  getHoldingsAsOfDateSchema,
  getIncomeCalendarSchema,
  getOverviewSchema,
  getQuickCheckinDraftSchema,
  getRebalanceTargetSchema,
  getReconciliationStatusSchema,
  getTaxonomyBreakdownSchema,
  getTwrSeriesSchema,
  listCashBalancesSchema,
  listEventsFilterSchema,
  listImportRulesSchema,
  listInstrumentObservationsSchema,
  listInstrumentsSchema,
  listPositionsSchema,
  listReconciliationLocksSchema,
  pickAndPreviewCsvSchema,
  previewPasteCsvSchema,
  quickCheckinCommitSchema,
  recordCalibrationSchema,
  recordCashCheckpointSchema,
  recordTaxAdjustmentSchema,
  recordTradeSchema,
  revalidateCsvPreviewSchema,
  reverseEventSchema,
  saveCustomCsvMappingSchema,
  saveRebalanceTargetSchema,
  setAssetTaxonomyAssignmentsSchema,
  setReconciliationLockSchema,
  simulateRebalanceSchema,
  simulateTaxonomyRebalanceSchema,
  updateImportRuleSchema,
  upsertAccountSchema,
  upsertAssetSchema,
  upsertGroupSchema
} from '../../shared/schemas/ipc'
import { buildContentFingerprint } from '../../shared/engine/csvFingerprint'
import { fromMinorUnits, fromScaledPrice, fromScaledQty } from '../../shared/engine/money'
import { addDaysIso, getTodayIsoInTimezone } from '../../shared/engine/obligations'
import type { SqliteEngine } from '../db/engine'
import { createTriggeredAutoBackup } from '../db/backup'
import type { ProfileManager } from '../db/profiles'
import type { DomainRepositories } from '../db/repositories'
import {
  GuardIpcError,
  type GuardedIpcContext,
  type SecurityGuard
} from '../security/guard'
import {
  writeTextFileAtomically,
  type DesktopDialogsLike,
  type IpcRegisterFn,
  type RendererEventBroadcaster
} from './registerIpc'

const MAX_CSV_IMPORT_BYTES = 25 * 1024 * 1024 // 25 MiB cap on user-selected CSV import files
const MAX_PASTE_CSV_BYTES = 4 * 1024 * 1024 // 4 MiB cap on pasted CSV/TSV text (in-memory only)
const CSV_SESSION_TTL_MS = 30 * 60_000 // 30-minute opaque fileHandle & previewToken TTL
const MAX_ACTIVE_CSV_HANDLES = 32

interface BoundCsvFileHandle {
  handle: string
  sourceOrigin: ImportSourceOrigin
  filePath: string | null
  rawText: string | null
  fileName: string
  profile: ProfileId
  sessionEpoch: number
  ledgerGeneration: number
  expiresAtMs: number
}

interface CsvPreviewOptionsSnapshot {
  presetId?: ImportPresetId
  mapping?: Partial<CsvColumnMapping>
  targetAccountId?: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
  applyRules?: boolean
}

interface BoundCsvPreviewToken {
  token: string
  fileHandle: string
  mappingHash: string
  profile: ProfileId
  sessionEpoch: number
  ledgerGeneration: number
  ledgerMutationRevision: number
  dbLedgerGeneration: number
  expiresAtMs: number
  allowedRowsByIndex: Map<number, CsvImportPreviewRow>
  lastOptions: CsvPreviewOptionsSnapshot
}

const listEntitiesOptSchema = z
  .object({
    includeArchived: z.boolean().optional()
  })
  .optional()

function computeCsvMappingHash(
  fileHandle: string,
  options: CsvPreviewOptionsSnapshot & { rowOverrides?: readonly CsvRowOverride[] }
): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ fileHandle, options }), 'utf-8')
    .digest('hex')
}

function previewRowMatchesBound(submitted: CsvImportPreviewRow, bound: CsvImportPreviewRow): boolean {
  return (
    submitted.rowIndex === bound.rowIndex &&
    submitted.eventDate === bound.eventDate &&
    submitted.eventType === bound.eventType &&
    submitted.symbol === bound.symbol &&
    submitted.accountId === bound.accountId &&
    submitted.quantityScaled === bound.quantityScaled &&
    submitted.unitPriceScaled === bound.unitPriceScaled &&
    submitted.grossAmountMinor === bound.grossAmountMinor &&
    submitted.feeMinor === bound.feeMinor &&
    submitted.taxMinor === bound.taxMinor &&
    submitted.currency === bound.currency &&
    submitted.institutionCode === bound.institutionCode &&
    submitted.externalAccountRef === bound.externalAccountRef &&
    submitted.externalTxId === bound.externalTxId &&
    submitted.externalKey === bound.externalKey &&
    submitted.contentFingerprint === bound.contentFingerprint &&
    (submitted.txFxRateMicros ?? null) === (bound.txFxRateMicros ?? null) &&
    (submitted.fxStatus ?? null) === (bound.fxStatus ?? null)
  )
}

/**
 * Finds active unlinked manual repayments matching a bank CSV `REPAYMENT` row
 * (same account, cash currency, cash deducted amount, within ±3 days) so users can
 * explicitly choose whether to bind or leave unmatched (Invariant:).
 */
function findRepaymentCandidatesForPreviewRow(
  engine: SqliteEngine,
  row: CsvImportPreviewRow
): CsvRepaymentMatchCandidate[] {
  if (row.eventType !== 'REPAYMENT') return []
  const minDate = addDaysIso(row.eventDate, -3)
  const maxDate = addDaysIso(row.eventDate, 3)
  const matches = engine.all<{
    payment_id: string
    statement_id: string | null
    obligation_instance_id: string | null
    cycle_key: string
    paid_at: string
    bill_offset_minor: number
    bill_currency: CurrencyCode
    cash_deducted_minor: number
    cash_currency: CurrencyCode
  }>(
    `SELECT rp.id AS payment_id,
            rp.statement_id,
            rp.obligation_instance_id,
            rp.cycle_key,
            rp.paid_at,
            rp.bill_offset_minor,
            rp.bill_currency,
            rp.cash_deducted_minor,
            rp.cash_currency
     FROM repayment_payments rp
     JOIN ledger_events le ON le.id = rp.ledger_event_id
     JOIN cash_entries ce ON ce.event_id = le.id
     WHERE rp.status = 'active'
       AND ce.account_id = ?
       AND rp.cash_currency = ?
       AND rp.cash_deducted_minor = ?
       AND le.event_date BETWEEN ? AND ?
       AND le.external_tx_id IS NULL
     ORDER BY le.event_date ASC, rp.id ASC`,
    row.accountId,
    row.currency,
    row.grossAmountMinor,
    minDate,
    maxDate
  )
  return matches.map((m) => ({
    paymentId: m.payment_id,
    statementId: m.statement_id,
    obligationInstanceId: m.obligation_instance_id,
    cycleKey: m.cycle_key,
    paidAt: m.paid_at,
    billOffsetMinor: m.bill_offset_minor,
    billCurrency: m.bill_currency,
    cashDeductedMinor: m.cash_deducted_minor,
    cashCurrency: m.cash_currency
  }))
}

export interface RegisterPortfolioCrudIpcDeps {
  register: IpcRegisterFn
  guard: SecurityGuard
  profileManager: ProfileManager
  requireRepos: () => DomainRepositories
  requireHealthyEngine: () => SqliteEngine
  getDbHealthStatus: () => DbHealthStatus
  getLedgerMutationRevision: () => number
  readCurrentDbLedgerGeneration: () => number
  markLedgerMutated: () => void
  revokeAllCsvSessions: () => void
  assertNotFutureActualDate: (isoDate: string, fieldLabel: string) => void
  locale: () => AppLocale
  dialogText: (key: string) => string
  nowProvider: () => Date
  dialogs: DesktopDialogsLike
  broadcaster: RendererEventBroadcaster
}

export interface PortfolioCrudIpcHandle {
  clearCsvPreviewTokens: () => void
  clearAllCsvSessions: () => void
}

/**
 * Registers Portfolio CRUD, Unified Event Ledger, Rebalance Lab, CSV Import/Export,
 * Import Rules, Quick Check-in, Instruments, Income Calendar, Multi-Dimensional Taxonomy,
 * and Reconciliation Locks IPC handlers.
 */
export function registerPortfolioCrudIpcHandlers(
  deps: RegisterPortfolioCrudIpcDeps
): PortfolioCrudIpcHandle {
  const {
    register,
    guard,
    profileManager,
    requireRepos,
    requireHealthyEngine,
    getDbHealthStatus,
    getLedgerMutationRevision,
    readCurrentDbLedgerGeneration,
    markLedgerMutated,
    revokeAllCsvSessions,
    assertNotFutureActualDate,
    locale,
    dialogText,
    nowProvider,
    dialogs,
    broadcaster
  } = deps

  // Invariant:& R2 #26: Opaque native-dialog CSV file handles & bound one-time preview tokens
  const csvFileHandles = new Map<string, BoundCsvFileHandle>()
  const csvPreviewTokens = new Map<string, BoundCsvPreviewToken>()

  const revokeCsvPreviewTokensForHandle = (fileHandle: string): void => {
    for (const [token, entry] of csvPreviewTokens.entries()) {
      if (entry.fileHandle === fileHandle) {
        csvPreviewTokens.delete(token)
      }
    }
  }

  const pruneExpiredCsvSessions = (): void => {
    const nowMs = nowProvider().getTime()
    for (const [k, v] of csvFileHandles.entries()) {
      if (v.expiresAtMs <= nowMs) csvFileHandles.delete(k)
    }
    for (const [k, v] of csvPreviewTokens.entries()) {
      if (v.expiresAtMs <= nowMs) csvPreviewTokens.delete(k)
    }
  }

  // -------------------------------------------------------------------------
  // Portfolio
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.PORTFOLIO_GET_OVERVIEW, {}, (payload) => {
    const parsed = getOverviewSchema.parse(payload)
    return requireRepos().portfolio.getOverview(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_LIST_GROUPS, {}, () => requireRepos().portfolio.listGroups())

  register(IPC_CHANNELS.PORTFOLIO_UPSERT_GROUP, { mutatesDb: true }, (payload) => {
    const parsed = upsertGroupSchema.parse(payload)
    return requireRepos().portfolio.upsertGroup(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_DELETE_GROUP, { mutatesDb: true }, (payload) => {
    const parsed = deleteByIdSchema.parse(payload)
    return requireRepos().portfolio.deleteGroup(parsed.id)
  })

  register(IPC_CHANNELS.PORTFOLIO_LIST_ACCOUNTS, {}, (payload) => {
    const parsed = listEntitiesOptSchema.parse(payload)
    return requireRepos().portfolio.listAccounts(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_UPSERT_ACCOUNT, { mutatesDb: true }, (payload) => {
    const parsed = upsertAccountSchema.parse(payload)
    return requireRepos().portfolio.upsertAccount(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_ARCHIVE_ACCOUNT, { mutatesDb: true }, (payload) => {
    const parsed = archiveEntitySchema.parse(payload)
    return requireRepos().portfolio.archiveAccount(parsed.id, parsed.archived)
  })

  register(IPC_CHANNELS.PORTFOLIO_LIST_ASSETS, {}, (payload) => {
    const parsed = listEntitiesOptSchema.parse(payload)
    return requireRepos().portfolio.listAssets(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_UPSERT_ASSET, { mutatesDb: true }, (payload) => {
    const parsed = upsertAssetSchema.parse(payload)
    return requireRepos().portfolio.upsertAsset(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_ARCHIVE_ASSET, { mutatesDb: true }, (payload) => {
    const parsed = archiveEntitySchema.parse(payload)
    return requireRepos().portfolio.archiveAsset(parsed.id, parsed.archived)
  })

  register(IPC_CHANNELS.PORTFOLIO_LIST_POSITIONS, {}, (payload) => {
    const parsed = listPositionsSchema.parse(payload)
    return requireRepos().portfolio.listPositions(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_LIST_CASH_BALANCES, {}, (payload) => {
    const parsed = listCashBalancesSchema.parse(payload)
    return requireRepos().portfolio.listCashBalances(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_CREATE_SNAPSHOT, { mutatesDb: true }, (payload) => {
    const parsed = createSnapshotSchema.parse(payload)
    return requireRepos().portfolio.recordDailySnapshot(parsed?.snapshotDate)
  })

  register(IPC_CHANNELS.PORTFOLIO_GET_TWR_SERIES, {}, (payload) => {
    const parsed = getTwrSeriesSchema.parse(payload)
    return requireRepos().portfolio.getTwrSeries(parsed)
  })

  register(IPC_CHANNELS.PORTFOLIO_GET_HOLDINGS_AS_OF_DATE, {}, (payload) => {
    const parsed = getHoldingsAsOfDateSchema.parse(payload)
    return requireRepos().portfolio.getHoldingsAsOfDate(parsed)
  })

  // -------------------------------------------------------------------------
  // Unified Economic Event Ledger
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.LEDGER_LIST_EVENTS, {}, (payload) => {
    const parsed = listEventsFilterSchema.parse(payload)
    return requireRepos().portfolio.listEvents(parsed)
  })

  // Invariant: Full unsettled pending OTC fund subscriptions list
  register(IPC_CHANNELS.LEDGER_LIST_PENDING_FUNDS, {}, () =>
    requireRepos().portfolio.listPendingFundSubscriptions()
  )

  register(IPC_CHANNELS.LEDGER_RECORD_TRADE, { mutatesDb: true }, (payload) => {
    const parsed = recordTradeSchema.parse(payload)
    assertNotFutureActualDate(parsed.eventDate, dialogText('event'))
    const result = requireRepos().portfolio.recordTrade(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.PORTFOLIO_APPLY_STOCK_SPLIT, { mutatesDb: true }, (payload) => {
    const parsed = applyStockSplitSchema.parse(payload)
    assertNotFutureActualDate(parsed.eventDate, dialogText('event'))
    const result = requireRepos().portfolio.applyStockSplit(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.LEDGER_RECORD_CALIBRATION, { mutatesDb: true }, (payload) => {
    const parsed = recordCalibrationSchema.parse(payload)
    assertNotFutureActualDate(parsed.observedDate, dialogText('observed'))
    const result = requireRepos().portfolio.recordCalibration(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.LEDGER_RECORD_CASH_CHECKPOINT, { mutatesDb: true }, (payload) => {
    const parsed = recordCashCheckpointSchema.parse(payload)
    assertNotFutureActualDate(parsed.observedDate, dialogText('cash'))
    const result = requireRepos().portfolio.recordCashCheckpoint(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.LEDGER_CONFIRM_PENDING_FUND, { mutatesDb: true }, (payload) => {
    const parsed = confirmPendingFundSchema.parse(payload)
    assertNotFutureActualDate(parsed.confirmDate, dialogText('confirm'))
    const result = requireRepos().portfolio.confirmPendingFund(parsed)
    markLedgerMutated()
    return result
  })

  register(IPC_CHANNELS.LEDGER_REVERSE_EVENT, { mutatesDb: true }, (payload) => {
    const parsed = reverseEventSchema.parse(payload)
    const result = requireRepos().portfolio.reverseEvent(parsed.eventId, parsed.note)
    markLedgerMutated()
    return result
  })

  // -------------------------------------------------------------------------
  // Rebalance Lab
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.REBALANCE_GET_TARGET, {}, (payload) => {
    const parsed = getRebalanceTargetSchema.parse(payload)
    return requireRepos().portfolio.getRebalanceTarget(parsed.groupScopeKey, parsed.targetLevel)
  })

  register(IPC_CHANNELS.REBALANCE_SAVE_TARGET, { mutatesDb: true }, (payload) => {
    const parsed = saveRebalanceTargetSchema.parse(payload)
    return requireRepos().portfolio.saveRebalanceTarget(parsed)
  })

  register(IPC_CHANNELS.REBALANCE_SIMULATE_PLAN, {}, (payload) => {
    const parsed = simulateRebalanceSchema.parse(payload)
    return requireRepos().portfolio.simulateRebalance(parsed)
  })

  // -------------------------------------------------------------------------
  // CSV Import, Paste, Presets, Revalidation & Export (Invariant:+ v0.2)
  // -------------------------------------------------------------------------

  const readStagedCsvSource = async (
    boundHandle: BoundCsvFileHandle
  ): Promise<{ headers: string[]; rows: string[][]; encoding: 'utf-8' | 'gb18030' }> => {
    const { decodeCsvBytes, parseDelimitedTable } = await import('../../shared/engine/csv')
    if (boundHandle.sourceOrigin === 'paste') {
      const parsedTable = parseDelimitedTable(boundHandle.rawText ?? '')
      return { headers: parsedTable.headers, rows: parsedTable.rows, encoding: 'utf-8' }
    }
    const filePath = boundHandle.filePath
    if (!filePath || !fs.existsSync(filePath)) {
      csvFileHandles.delete(boundHandle.handle)
      throw new GuardIpcError('NOT_FOUND', 'Selected CSV file is no longer accessible')
    }
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size > MAX_CSV_IMPORT_BYTES) {
      throw new GuardIpcError(
        'VALIDATION_ERROR',
        `CSV file exceeds maximum allowed size (${MAX_CSV_IMPORT_BYTES} bytes)`
      )
    }
    const bytes = new Uint8Array(fs.readFileSync(filePath))
    const { text, encoding } = decodeCsvBytes(bytes)
    const parsedTable = parseDelimitedTable(text)
    return { headers: parsedTable.headers, rows: parsedTable.rows, encoding }
  }

  const buildAndBindCsvPreview = async (
    boundHandle: BoundCsvFileHandle,
    options: CsvPreviewOptionsSnapshot & { rowOverrides?: readonly CsvRowOverride[] },
    ctx: GuardedIpcContext,
    nowMs: number
  ): Promise<PickAndPreviewCsvResponse> => {
    const { buildCsvImportPreview, detectImportPreset } = await import('../../shared/engine/csv')
    const { headers, rows, encoding } = await readStagedCsvSource(boundHandle)
    const activeProfile = profileManager.getActiveProfile()

    const effectiveTargetAccountId = options.targetAccountId ?? options.mapping?.targetAccountId
    const effectiveDefaultCurrency = options.defaultCurrency ?? options.mapping?.defaultCurrency
    const effectiveInstitutionCode = options.institutionCode ?? options.mapping?.institutionCode
    const effectiveExternalAccountRef =
      options.externalAccountRef ?? options.mapping?.externalAccountRef
    const detectedPresetId = detectImportPreset(headers, rows.slice(0, 10)).presetId
    const effectivePresetId = options.presetId ?? detectedPresetId

    if (!effectiveTargetAccountId) {
      // Hardening: Incomplete mapping / missing target account invalidates any previous preview token for this handle
      revokeCsvPreviewTokensForHandle(boundHandle.handle)
      return {
        fileHandle: boundHandle.handle,
        fileName: boundHandle.fileName,
        previewToken: '',
        preview: {
          encoding,
          headers,
          sampleRows: rows.slice(0, 5),
          totalRows: rows.length,
          validRows: [],
          duplicateExactRows: [],
          suspectedDuplicateRows: [],
          invalidRows: [],
          fileHandle: boundHandle.handle,
          previewToken: '',
          sourceOrigin: boundHandle.sourceOrigin,
          presetId: effectivePresetId,
          ledgerGeneration: ctx.startLedgerGeneration
        }
      }
    }

    const repos = requireRepos()
    const settings = repos.portfolio.getSettings()
    const baseCurrency = settings.baseCurrency
    const dedupeSets = repos.portfolio.getExistingCsvDedupeSets()
    const importRules = repos.portfolio.listImportRules()

    let overridesMap: Map<number, CsvRowOverride> | undefined
    if (options.rowOverrides && options.rowOverrides.length > 0) {
      overridesMap = new Map<number, CsvRowOverride>()
      for (const ov of options.rowOverrides) {
        overridesMap.set(ov.rowIndex, ov)
      }
    }

    const rawPreview = buildCsvImportPreview({
      headers,
      rows,
      encoding,
      presetId: options.presetId,
      sourceOrigin: boundHandle.sourceOrigin,
      mapping: options.mapping,
      targetAccountId: effectiveTargetAccountId,
      defaultCurrency: effectiveDefaultCurrency,
      institutionCode: effectiveInstitutionCode,
      externalAccountRef: effectiveExternalAccountRef,
      existingExternalKeys: dedupeSets.existingExternalKeys,
      existingFingerprints: dedupeSets.existingFingerprints,
      baseCurrency,
      historicalFxLookup: (cur, date) =>
        repos.portfolio.lookupHistoricalFxRate(cur, date, baseCurrency),
      rules: importRules,
      applyRules: options.applyRules,
      overrides: overridesMap,
      ledgerGeneration: ctx.startLedgerGeneration
    })

    const engine = requireHealthyEngine()
    const enrichRow = (row: CsvImportPreviewRow): CsvImportPreviewRow => {
      if (row.eventType !== 'REPAYMENT') return row
      const candidates = findRepaymentCandidatesForPreviewRow(engine, row)
      return candidates.length > 0 ? { ...row, repaymentCandidates: candidates } : row
    }
    const preview = {
      ...rawPreview,
      validRows: rawPreview.validRows.map(enrichRow),
      duplicateExactRows: rawPreview.duplicateExactRows.map((d) =>
        d.externalKey && dedupeSets.reversedExternalKeys.has(d.externalKey)
          ? {
              ...d,
              reason: dialogText('duplicate')
            }
          : d
      ),
      suspectedDuplicateRows: rawPreview.suspectedDuplicateRows.map((s) => ({
        ...s,
        row: enrichRow(s.row)
      }))
    }

    // Invariant:& R2 #26: Keep strictly ONE active previewToken per fileHandle!
    revokeCsvPreviewTokensForHandle(boundHandle.handle)
    const previewToken = crypto.randomUUID()
    const allowedRowsByIndex = new Map<number, CsvImportPreviewRow>()
    for (const r of preview.validRows) {
      allowedRowsByIndex.set(r.rowIndex, r)
    }
    for (const s of preview.suspectedDuplicateRows) {
      allowedRowsByIndex.set(s.row.rowIndex, s.row)
    }

    const lastOptions: CsvPreviewOptionsSnapshot = {
      presetId: options.presetId,
      mapping: options.mapping,
      targetAccountId: effectiveTargetAccountId,
      defaultCurrency: effectiveDefaultCurrency,
      institutionCode: effectiveInstitutionCode,
      externalAccountRef: effectiveExternalAccountRef,
      applyRules: options.applyRules
    }

    csvPreviewTokens.set(previewToken, {
      token: previewToken,
      fileHandle: boundHandle.handle,
      mappingHash: computeCsvMappingHash(boundHandle.handle, {
        ...lastOptions,
        rowOverrides: options.rowOverrides
      }),
      profile: activeProfile,
      sessionEpoch: ctx.startEpoch,
      ledgerGeneration: ctx.startLedgerGeneration,
      ledgerMutationRevision: getLedgerMutationRevision(),
      dbLedgerGeneration: readCurrentDbLedgerGeneration(),
      expiresAtMs: nowMs + CSV_SESSION_TTL_MS,
      allowedRowsByIndex,
      lastOptions
    })

    return {
      fileHandle: boundHandle.handle,
      fileName: boundHandle.fileName,
      previewToken,
      preview: {
        ...preview,
        fileHandle: boundHandle.handle,
        previewToken,
        sourceOrigin: boundHandle.sourceOrigin,
        ledgerGeneration: ctx.startLedgerGeneration
      }
    }
  }

  register(
    IPC_CHANNELS.CSV_PICK_AND_PREVIEW,
    {},
    async (payload, ctx): Promise<PickAndPreviewCsvResponse> => {
      const parsed = pickAndPreviewCsvSchema.parse(payload)
      pruneExpiredCsvSessions()

      const activeProfile = profileManager.getActiveProfile()
      const nowMs = nowProvider().getTime()
      let boundHandle: BoundCsvFileHandle

      if (!parsed?.fileHandle) {
        // Invariant: Initial file selection MUST come strictly from native OS dialog (never arbitrary renderer path!)
        const picked = await dialogs.showOpenDialog({
          title: dialogText('openCsv'),
          filters: [{ name: dialogText('csvFile'), extensions: ['csv', 'txt'] }]
        })
        if (picked.canceled || !picked.filePaths[0]) {
          throw new GuardIpcError('CANCELLED', 'CSV selection cancelled by user')
        }

        ctx.assertStillAuthorized()
        const resolvedPath = path.resolve(picked.filePaths[0])
        if (!fs.existsSync(resolvedPath)) {
          throw new GuardIpcError('NOT_FOUND', `CSV file does not exist: ${resolvedPath}`)
        }
        const stat = fs.statSync(resolvedPath)
        if (!stat.isFile() || stat.size > MAX_CSV_IMPORT_BYTES) {
          throw new GuardIpcError(
            'VALIDATION_ERROR',
            `CSV file exceeds maximum allowed size (${MAX_CSV_IMPORT_BYTES} bytes)`
          )
        }

        if (csvFileHandles.size >= MAX_ACTIVE_CSV_HANDLES) {
          const oldestKey = csvFileHandles.keys().next().value
          if (oldestKey) csvFileHandles.delete(oldestKey)
        }

        const handle = crypto.randomUUID()
        boundHandle = {
          handle,
          sourceOrigin: 'file',
          filePath: resolvedPath,
          rawText: null,
          fileName: path.basename(resolvedPath),
          profile: activeProfile,
          sessionEpoch: ctx.startEpoch,
          ledgerGeneration: ctx.startLedgerGeneration,
          expiresAtMs: nowMs + CSV_SESSION_TTL_MS
        }
        csvFileHandles.set(handle, boundHandle)
      } else {
        const existing = csvFileHandles.get(parsed.fileHandle)
        if (
          !existing ||
          existing.expiresAtMs <= nowMs ||
          existing.profile !== activeProfile ||
          existing.sessionEpoch !== ctx.startEpoch ||
          existing.ledgerGeneration !== ctx.startLedgerGeneration
        ) {
          throw new GuardIpcError(
            'INVALID_FILE_HANDLE',
            'CSV file handle is invalid, expired, or bound to a different session/profile'
          )
        }
        boundHandle = existing
      }

      return buildAndBindCsvPreview(
        boundHandle,
        {
          presetId: parsed?.presetId,
          mapping: parsed?.mapping,
          targetAccountId: parsed?.targetAccountId,
          defaultCurrency: parsed?.defaultCurrency,
          institutionCode: parsed?.institutionCode,
          externalAccountRef: parsed?.externalAccountRef,
          applyRules: parsed?.applyRules
        },
        ctx,
        nowMs
      )
    }
  )

  register(
    IPC_CHANNELS.CSV_PREVIEW_PASTE,
    {},
    async (payload, ctx): Promise<PreviewPasteCsvResponse> => {
      const parsed = previewPasteCsvSchema.parse(payload)
      // Bound raw pasted text size strictly in memory (never logged or written to disk!)
      if (Buffer.byteLength(parsed.rawText, 'utf-8') > MAX_PASTE_CSV_BYTES) {
        throw new GuardIpcError(
          'VALIDATION_ERROR',
          `Pasted CSV/TSV text exceeds maximum allowed size (${MAX_PASTE_CSV_BYTES} bytes)`
        )
      }

      pruneExpiredCsvSessions()
      const activeProfile = profileManager.getActiveProfile()
      const nowMs = nowProvider().getTime()

      if (csvFileHandles.size >= MAX_ACTIVE_CSV_HANDLES) {
        const oldestKey = csvFileHandles.keys().next().value
        if (oldestKey) {
          revokeCsvPreviewTokensForHandle(oldestKey)
          csvFileHandles.delete(oldestKey)
        }
      }

      const handle = crypto.randomUUID()
      const boundHandle: BoundCsvFileHandle = {
        handle,
        sourceOrigin: 'paste',
        filePath: null,
        rawText: parsed.rawText,
        fileName: 'pasted-table.tsv',
        profile: activeProfile,
        sessionEpoch: ctx.startEpoch,
        ledgerGeneration: ctx.startLedgerGeneration,
        expiresAtMs: nowMs + CSV_SESSION_TTL_MS
      }
      csvFileHandles.set(handle, boundHandle)

      return buildAndBindCsvPreview(
        boundHandle,
        {
          presetId: parsed.presetId,
          mapping: parsed.mapping,
          targetAccountId: parsed.targetAccountId,
          defaultCurrency: parsed.defaultCurrency,
          institutionCode: parsed.institutionCode,
          externalAccountRef: parsed.externalAccountRef,
          applyRules: parsed.applyRules,
          rowOverrides: parsed.rowOverrides
        },
        ctx,
        nowMs
      )
    }
  )

  register(
    IPC_CHANNELS.CSV_REVALIDATE_PREVIEW,
    {},
    async (payload, ctx): Promise<RevalidateCsvPreviewResponse> => {
      const parsed = revalidateCsvPreviewSchema.parse(payload)
      pruneExpiredCsvSessions()

      const activeProfile = profileManager.getActiveProfile()
      const nowMs = nowProvider().getTime()

      const prevToken = csvPreviewTokens.get(parsed.previewToken)
      if (
        !prevToken ||
        prevToken.expiresAtMs <= nowMs ||
        prevToken.profile !== activeProfile ||
        prevToken.sessionEpoch !== ctx.startEpoch ||
        prevToken.ledgerGeneration !== ctx.startLedgerGeneration ||
        prevToken.ledgerMutationRevision !== getLedgerMutationRevision() ||
        prevToken.dbLedgerGeneration !== readCurrentDbLedgerGeneration()
      ) {
        csvPreviewTokens.delete(parsed.previewToken)
        throw new GuardIpcError(
          'INVALID_PREVIEW_TOKEN',
          'CSV preview token is invalid, expired, already used, or from a stale session/profile/ledger revision'
        )
      }

      if (parsed.fileHandle !== undefined && parsed.fileHandle !== prevToken.fileHandle) {
        throw new GuardIpcError(
          'INVALID_FILE_HANDLE',
          'Provided fileHandle does not match the bound previewToken'
        )
      }

      const boundHandle = csvFileHandles.get(prevToken.fileHandle)
      if (
        !boundHandle ||
        boundHandle.expiresAtMs <= nowMs ||
        boundHandle.profile !== activeProfile ||
        boundHandle.sessionEpoch !== ctx.startEpoch ||
        boundHandle.ledgerGeneration !== ctx.startLedgerGeneration
      ) {
        csvPreviewTokens.delete(parsed.previewToken)
        throw new GuardIpcError(
          'INVALID_FILE_HANDLE',
          'CSV source handle is invalid, expired, or bound to a different session/profile'
        )
      }

      return buildAndBindCsvPreview(
        boundHandle,
        {
          presetId: parsed.presetId ?? prevToken.lastOptions.presetId,
          mapping: parsed.mapping ?? prevToken.lastOptions.mapping,
          targetAccountId: parsed.targetAccountId ?? prevToken.lastOptions.targetAccountId,
          defaultCurrency: parsed.defaultCurrency ?? prevToken.lastOptions.defaultCurrency,
          institutionCode: parsed.institutionCode ?? prevToken.lastOptions.institutionCode,
          externalAccountRef: parsed.externalAccountRef ?? prevToken.lastOptions.externalAccountRef,
          applyRules: parsed.applyRules ?? prevToken.lastOptions.applyRules,
          rowOverrides: parsed.rowOverrides
        },
        ctx,
        nowMs
      )
    }
  )

  register(
    IPC_CHANNELS.CSV_COMMIT_IMPORT,
    { mutatesDb: true, allowLedgerGenerationChange: true },
    async (payload, ctx) => {
      const parsed = csvCommitImportSchema.parse(payload)
      pruneExpiredCsvSessions()

      // Invariant: Require and consume valid one-time previewToken matching session, profile, generation, and rows!
      if (!parsed.previewToken) {
        throw new GuardIpcError(
          'INVALID_PREVIEW_TOKEN',
          'CSV import commit requires a valid previewToken from csv:pickAndPreview or csv:previewPaste'
        )
      }

      const boundPreview = csvPreviewTokens.get(parsed.previewToken)
      const activeProfile = profileManager.getActiveProfile()
      const nowMs = nowProvider().getTime()

      if (
        !boundPreview ||
        boundPreview.expiresAtMs <= nowMs ||
        boundPreview.profile !== activeProfile ||
        boundPreview.sessionEpoch !== ctx.startEpoch ||
        boundPreview.ledgerGeneration !== ctx.startLedgerGeneration ||
        boundPreview.ledgerMutationRevision !== getLedgerMutationRevision() ||
        boundPreview.dbLedgerGeneration !== readCurrentDbLedgerGeneration()
      ) {
        csvPreviewTokens.delete(parsed.previewToken)
        throw new GuardIpcError(
          'INVALID_PREVIEW_TOKEN',
          'CSV preview token is invalid, expired, already used, or from a stale session/profile/ledger revision'
        )
      }

      const repos = requireRepos()
      const baseCurrency = repos.portfolio.getSettings().baseCurrency
      const overridesByRow = new Map<number, CsvRowOverride>()
      for (const ov of parsed.rowOverrides ?? []) {
        overridesByRow.set(ov.rowIndex, ov)
      }

      const effectiveRows: CsvImportPreviewRow[] = []
      let overrideSkippedCount = 0

      // Verify every submitted row matches the server-computed preview bound to this token (blocks stale mapping commits!)
      for (const row of parsed.rows) {
        const expected = boundPreview.allowedRowsByIndex.get(row.rowIndex)
        if (!expected || !previewRowMatchesBound(row, expected)) {
          throw new GuardIpcError(
            'INVALID_PREVIEW_TOKEN',
            `Submitted CSV row ${row.rowIndex} does not match the bound preview token; re-preview before importing`
          )
        }

        const ov = overridesByRow.get(row.rowIndex)
        if (ov?.skip === true) {
          overrideSkippedCount += 1
          continue
        }

        let effectiveRow: CsvImportPreviewRow = {
          ...expected,
          ...(row.repaymentResolution !== undefined
            ? { repaymentResolution: row.repaymentResolution }
            : {}),
          ...(row.linkedPaymentId !== undefined ? { linkedPaymentId: row.linkedPaymentId } : {})
        }

        if (ov) {
          let fingerprintDirty = false
          if (ov.eventType != null && ov.eventType !== effectiveRow.eventType) {
            effectiveRow = { ...effectiveRow, eventType: ov.eventType }
            fingerprintDirty = true
          }
          if (ov.accountId != null && ov.accountId !== effectiveRow.accountId) {
            effectiveRow = { ...effectiveRow, accountId: ov.accountId }
            fingerprintDirty = true
          }
          if (ov.repaymentResolution != null) {
            effectiveRow = { ...effectiveRow, repaymentResolution: ov.repaymentResolution }
          }
          if (ov.linkedPaymentId !== undefined) {
            effectiveRow = { ...effectiveRow, linkedPaymentId: ov.linkedPaymentId }
          }
          if (
            ov.txFxRateMicros != null &&
            Number.isSafeInteger(ov.txFxRateMicros) &&
            ov.txFxRateMicros > 0
          ) {
            effectiveRow = {
              ...effectiveRow,
              txFxRateMicros: ov.txFxRateMicros,
              fxStatus: 'row_explicit',
              fxDateUsed: effectiveRow.eventDate,
              fxSourceUsed: 'user_override'
            }
          }
          if (fingerprintDirty) {
            effectiveRow = {
              ...effectiveRow,
              contentFingerprint: buildContentFingerprint({
                accountId: effectiveRow.accountId,
                eventDate: effectiveRow.eventDate,
                eventType: effectiveRow.eventType,
                symbol: effectiveRow.symbol,
                quantityScaled: effectiveRow.quantityScaled,
                unitPriceScaled: effectiveRow.unitPriceScaled,
                grossAmountMinor: effectiveRow.grossAmountMinor,
                currency: effectiveRow.currency,
                feeMinor: effectiveRow.feeMinor,
                taxMinor: effectiveRow.taxMinor
              })
            }
          }
        }

        const effectiveRepayResolution =
          parsed.repaymentResolutions?.[effectiveRow.rowIndex]?.resolution ??
          effectiveRow.repaymentResolution
        const isSkippedRepayment =
          effectiveRow.eventType === 'REPAYMENT' && effectiveRepayResolution === 'skip'

        if (!isSkippedRepayment) {
          assertNotFutureActualDate(
            effectiveRow.eventDate,
            tShared(locale(), 'dialogs:rowDate', { row: effectiveRow.rowIndex })
          )
          if (
            effectiveRow.fxStatus === 'missing_historical_fx' ||
            (effectiveRow.currency !== baseCurrency &&
              !(
                typeof effectiveRow.txFxRateMicros === 'number' &&
                Number.isSafeInteger(effectiveRow.txFxRateMicros) &&
                effectiveRow.txFxRateMicros > 0
              ))
          ) {
            throw new GuardIpcError(
              'MISSING_HISTORICAL_FX',
              `CSV row ${effectiveRow.rowIndex} (${effectiveRow.currency} on ${effectiveRow.eventDate}) is missing historical FX rate; fill FX rate and revalidate before committing`
            )
          }
          if (effectiveRow.fxStatus === 'unsupported_currency') {
            throw new GuardIpcError(
              'UNSUPPORTED_ASSET',
              `CSV row ${effectiveRow.rowIndex} uses an unsupported currency`
            )
          }
          if (effectiveRow.unsupportedReason) {
            throw new GuardIpcError(
              'UNSUPPORTED_ASSET',
              `CSV row ${effectiveRow.rowIndex}: ${effectiveRow.unsupportedReason}`
            )
          }
        }

        effectiveRows.push(effectiveRow)
      }

      // One-time consumption of preview token (after all pre-commit validations pass)
      csvPreviewTokens.delete(parsed.previewToken)

      // Trigger 3 (Spec §6.5): Automatic local pre-batch-import backup before committing CSV rows
      const currentEngine = profileManager.getCurrentEngine()
      if (currentEngine && currentEngine.isOpen() && effectiveRows.length > 0) {
        try {
          await createTriggeredAutoBackup(currentEngine, profileManager.paths, 'pre_batch_import', {
            now: nowProvider()
          })
        } catch {
          // Best-effort pre-import snapshot; never leave stale token
        }
      }

      const commitRes = repos.portfolio.commitCsvImport({
        ...parsed,
        rows: effectiveRows
      })

      // Purge staged in-memory paste text immediately on commit
      const stagedHandle = csvFileHandles.get(boundPreview.fileHandle)
      if (stagedHandle?.sourceOrigin === 'paste') {
        csvFileHandles.delete(boundPreview.fileHandle)
      }

      guard.bumpLedgerGeneration()
      markLedgerMutated()
      ctx.assertStillAuthorized()
      broadcaster.sendDbHealthChanged(getDbHealthStatus())

      return {
        importedCount: commitRes.importedCount,
        skippedCount: commitRes.skippedCount + overrideSkippedCount
      }
    }
  )

  // Invariant: Full unpaginated consistent-snapshot ledger export covering EVERY event leg & calibration observation
  register(IPC_CHANNELS.CSV_EXPORT_LEDGER, {}, async (payload, ctx) => {
    const parsed = listEventsFilterSchema.parse(payload)
    const repos = requireRepos()
    const exported = repos.portfolio.exportAllLedgerRows(parsed)

    const headers = [
      'EventId',
      'LegKind',
      'Date',
      'SeqInDay',
      'EventType',
      'Account',
      'Symbol',
      'Quantity',
      'UnitPrice',
      'GrossAmount',
      'Fee',
      'Tax',
      'Currency',
      'CashDelta',
      'ObservedBalance',
      'FrozenBalance',
      'PrincipalCost',
      'ExternalTxId',
      'Note'
    ]

    const rows: Array<Array<string | number | null>> = exported.map((r) => {
      const legLabel =
        r.legKind === 'cash' && r.cashEntryRole
          ? `cash:${r.cashEntryRole}`
          : r.legKind === 'calibration' && r.calibrationEntryKind
            ? `calibration:${r.calibrationEntryKind}`
            : r.legKind
      const observedMinor = r.checkpointObservedTotalMinor ?? r.calibrationObservedBalanceMinor
      return [
        r.eventId,
        legLabel,
        r.eventDate,
        r.seqInDay,
        r.eventType,
        r.accountName ?? r.accountId ?? '',
        r.assetSymbol ?? '',
        r.quantityDeltaScaled !== null ? fromScaledQty(r.quantityDeltaScaled, true) : '',
        r.unitPriceScaled !== null ? fromScaledPrice(r.unitPriceScaled) : '',
        r.grossAmountMinor !== null && r.currency
          ? fromMinorUnits(r.grossAmountMinor, r.currency)
          : '',
        r.feeMinor !== null && r.currency ? fromMinorUnits(r.feeMinor, r.currency) : '',
        r.taxMinor !== null && r.currency ? fromMinorUnits(r.taxMinor, r.currency) : '',
        r.currency ?? '',
        r.cashDeltaMinor !== null && r.currency
          ? fromMinorUnits(r.cashDeltaMinor, r.currency)
          : '',
        observedMinor !== null && r.currency ? fromMinorUnits(observedMinor, r.currency) : '',
        r.checkpointFrozenMinor !== null && r.currency
          ? fromMinorUnits(r.checkpointFrozenMinor, r.currency)
          : '',
        r.calibrationPrincipalCostMinor !== null && r.currency
          ? fromMinorUnits(r.calibrationPrincipalCostMinor, r.currency)
          : '',
        r.externalTxId ?? '',
        r.note ?? ''
      ]
    })

    const { exportRowsToSafeCsv } = await import('../../shared/engine/csv')
    const csvText = exportRowsToSafeCsv(headers, rows, { includeUtf8Bom: true })
    const stamp = nowProvider().toISOString().slice(0, 10)
    const picked = await dialogs.showSaveDialog({
      title: dialogText('saveCsv'),
      defaultPath: `gildstep-ledger-${stamp}.csv`,
      filters: [{ name: dialogText('csvFile'), extensions: ['csv'] }]
    })
    if (picked.canceled || !picked.filePath) {
      throw new GuardIpcError('CANCELLED', 'CSV ledger export cancelled by user')
    }

    // Spec §5.3 & Review Focus #5: re-verify lock, epoch & ledgerGeneration RIGHT BEFORE writing file to disk!
    ctx.assertStillAuthorized()
    writeTextFileAtomically(picked.filePath, csvText)

    return {
      filePath: path.resolve(picked.filePath),
      rowCount: rows.length
    }
  })

  // -------------------------------------------------------------------------
  // Import Rules (Deterministic, ReDoS-Free)
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.IMPORT_RULES_LIST, {}, (payload) => {
    const parsed = listImportRulesSchema.parse(payload)
    const rules = requireRepos().portfolio.listImportRules()
    return parsed?.enabledOnly ? rules.filter((r) => r.enabled) : rules
  })

  register(IPC_CHANNELS.IMPORT_RULES_CREATE, { mutatesDb: true }, (payload) => {
    const parsed = createImportRuleSchema.parse(payload)
    return requireRepos().portfolio.createImportRule(parsed)
  })

  register(IPC_CHANNELS.IMPORT_RULES_UPDATE, { mutatesDb: true }, (payload) => {
    const parsed = updateImportRuleSchema.parse(payload)
    return requireRepos().portfolio.updateImportRule(parsed)
  })

  register(IPC_CHANNELS.IMPORT_RULES_DELETE, { mutatesDb: true }, (payload) => {
    const parsed = deleteImportRuleSchema.parse(payload)
    return requireRepos().portfolio.deleteImportRule(parsed.id)
  })

  // Saved Custom CSV Mapping Profiles (v1.9.5)
  register(IPC_CHANNELS.IMPORT_LIST_CUSTOM_MAPPINGS, {}, () =>
    requireRepos().portfolio.listCustomCsvMappings()
  )

  register(IPC_CHANNELS.IMPORT_SAVE_CUSTOM_MAPPING, { mutatesDb: true }, (payload) => {
    const parsed = saveCustomCsvMappingSchema.parse(payload)
    return requireRepos().portfolio.saveCustomCsvMapping(parsed)
  })

  register(IPC_CHANNELS.IMPORT_DELETE_CUSTOM_MAPPING, { mutatesDb: true }, (payload) => {
    const parsed = deleteCustomCsvMappingSchema.parse(payload)
    return requireRepos().portfolio.deleteCustomCsvMapping(parsed.id)
  })

  // -------------------------------------------------------------------------
  // Quick Monthly Check-in (月底 3 分钟快速盘点)
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.CHECKIN_GET_DRAFT, {}, (payload, ctx) => {
    const parsed = getQuickCheckinDraftSchema.parse(payload)
    const asOfDate = parsed?.asOfDate ?? getTodayIsoInTimezone(nowProvider(), 'Asia/Shanghai')
    const draft = requireRepos().portfolio.getQuickCheckinDraft(asOfDate)
    return {
      ...draft,
      baseGeneration: ctx.startLedgerGeneration
    }
  })

  register(
    IPC_CHANNELS.CHECKIN_COMMIT_BATCH,
    { mutatesDb: true, allowLedgerGenerationChange: true },
    (payload, ctx) => {
      const parsed = quickCheckinCommitSchema.parse(payload)
      assertNotFutureActualDate(parsed.asOfDate, dialogText('checkin'))
      const repos = requireRepos()
      const engine = requireHealthyEngine()

      // Enforce optimistic generation fence before mutation (allowing idempotent replay of an already-committed key)
      if (parsed.expectedGeneration !== guard.getLedgerGeneration()) {
        const existingBatch = engine.get<{ id: string }>(
          'SELECT id FROM checkin_batches WHERE idempotency_key = ? LIMIT 1',
          parsed.idempotencyKey
        )
        if (!existingBatch) {
          throw new GuardIpcError(
            'STALE_GENERATION',
            `Quick check-in expectedGeneration (${parsed.expectedGeneration}) does not match current ledgerGeneration (${guard.getLedgerGeneration()})`
          )
        }
      }

      const result = repos.portfolio.commitQuickCheckinBatch(parsed)

      if (!result.idempotentReplay) {
        const nextGen = guard.bumpLedgerGeneration()
        revokeAllCsvSessions()
        ctx.assertStillAuthorized()
        broadcaster.sendDbHealthChanged(getDbHealthStatus())
        return {
          ...result,
          ledgerGeneration: nextGen
        }
      }

      ctx.assertStillAuthorized()
      return result
    }
  )

  // -------------------------------------------------------------------------
  // Cross-Account Shared Instruments & Forward Observations
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.INSTRUMENTS_LIST, {}, (payload) => {
    const parsed = listInstrumentsSchema.parse(payload)
    let instruments = requireRepos().portfolio.listInstruments()
    if (parsed?.market) {
      instruments = instruments.filter((i) => i.market === parsed.market)
    }
    if (parsed?.search && parsed.search.length > 0) {
      const query = parsed.search.toLowerCase()
      instruments = instruments.filter(
        (i) =>
          i.symbol.toLowerCase().includes(query) ||
          i.name.toLowerCase().includes(query) ||
          i.canonicalKey.toLowerCase().includes(query)
      )
    }
    return instruments
  })

  register(IPC_CHANNELS.INSTRUMENTS_LIST_OBSERVATIONS, {}, (payload) => {
    const parsed = listInstrumentObservationsSchema.parse(payload)
    const repos = requireRepos()
    let targetInstrumentId = parsed?.instrumentId
    if (!targetInstrumentId && parsed?.assetId) {
      const asset = repos.portfolio
        .listAssets({ includeArchived: true })
        .find((a) => a.id === parsed.assetId)
      targetInstrumentId = asset?.instrumentId ?? undefined
    }
    if (!targetInstrumentId) {
      return []
    }
    return repos.portfolio.listPriceObservations({
      instrumentId: targetInstrumentId,
      fromDate: parsed?.fromDate,
      toDate: parsed?.toDate,
      limit: parsed?.limit
    })
  })

  // -------------------------------------------------------------------------
  // Income Calendar & Multi-Dimensional Taxonomy
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.INCOME_GET_CALENDAR, {}, (payload) => {
    const parsed = getIncomeCalendarSchema.parse(payload)
    return requireRepos().portfolio.getIncomeCalendar(parsed)
  })

  register(IPC_CHANNELS.INCOME_CREATE_ANNOUNCEMENT, { mutatesDb: true }, (payload) => {
    const parsed = createIncomeAnnouncementSchema.parse(payload)
    return requireRepos().portfolio.createIncomeAnnouncement(parsed)
  })

  register(IPC_CHANNELS.INCOME_DELETE_ANNOUNCEMENT, { mutatesDb: true }, (payload) => {
    const parsed = deleteIncomeAnnouncementSchema.parse(payload)
    return requireRepos().portfolio.deleteIncomeAnnouncement(parsed.id)
  })

  register(
    IPC_CHANNELS.INCOME_RECORD_TAX_ADJUSTMENT,
    { mutatesDb: true, allowLedgerGenerationChange: true },
    (payload, ctx) => {
      const parsed = recordTaxAdjustmentSchema.parse(payload)
      assertNotFutureActualDate(parsed.eventDate, dialogText('tax'))
      const result = requireRepos().portfolio.recordDividendTaxAdjustment(parsed)
      guard.bumpLedgerGeneration()
      revokeAllCsvSessions()
      ctx.assertStillAuthorized()
      broadcaster.sendDbHealthChanged(getDbHealthStatus())
      return result
    }
  )

  register(IPC_CHANNELS.TAXONOMY_LIST, {}, () => requireRepos().portfolio.listTaxonomy())

  register(IPC_CHANNELS.TAXONOMY_CREATE_DIMENSION, { mutatesDb: true }, (payload) => {
    const parsed = createTaxonomyDimensionSchema.parse(payload)
    return requireRepos().portfolio.createTaxonomyDimension(parsed)
  })

  register(IPC_CHANNELS.TAXONOMY_CREATE_NODE, { mutatesDb: true }, (payload) => {
    const parsed = createTaxonomyNodeSchema.parse(payload)
    return requireRepos().portfolio.createTaxonomyNode(parsed)
  })

  register(IPC_CHANNELS.TAXONOMY_SET_ASSIGNMENTS, { mutatesDb: true }, (payload) => {
    const parsed = setAssetTaxonomyAssignmentsSchema.parse(payload)
    return requireRepos().portfolio.setAssetTaxonomyAssignments(parsed)
  })

  register(IPC_CHANNELS.TAXONOMY_GET_BREAKDOWN, {}, (payload) => {
    const parsed = getTaxonomyBreakdownSchema.parse(payload)
    return requireRepos().portfolio.getTaxonomyBreakdown(parsed)
  })

  register(IPC_CHANNELS.TAXONOMY_SIMULATE_REBALANCE, {}, (payload) => {
    const parsed = simulateTaxonomyRebalanceSchema.parse(payload)
    return requireRepos().portfolio.simulateTaxonomyRebalance(parsed)
  })

  // -------------------------------------------------------------------------
  // Reconciliation Locks
  // -------------------------------------------------------------------------

  register(IPC_CHANNELS.RECONCILIATION_LIST_LOCKS, {}, (payload) => {
    const parsed = listReconciliationLocksSchema.parse(payload)
    return requireRepos().portfolio.reconciliation.listLocks(parsed)
  })

  register(IPC_CHANNELS.RECONCILIATION_SET_LOCK, { mutatesDb: true }, (payload) => {
    const parsed = setReconciliationLockSchema.parse(payload)
    return requireRepos().portfolio.reconciliation.setLock(parsed)
  })

  register(IPC_CHANNELS.RECONCILIATION_DELETE_LOCK, { mutatesDb: true }, (payload) => {
    const parsed = deleteReconciliationLockSchema.parse(payload)
    return requireRepos().portfolio.reconciliation.deleteLock(parsed.id)
  })

  register(IPC_CHANNELS.RECONCILIATION_GET_STATUS, {}, (payload) => {
    const parsed = getReconciliationStatusSchema.parse(payload)
    return requireRepos().portfolio.reconciliation.getStatus(parsed)
  })

  return {
    clearCsvPreviewTokens: () => {
      csvPreviewTokens.clear()
    },
    clearAllCsvSessions: () => {
      csvFileHandles.clear()
      csvPreviewTokens.clear()
    }
  }
}
