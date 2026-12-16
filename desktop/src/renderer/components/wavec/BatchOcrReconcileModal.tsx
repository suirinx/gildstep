import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, ImagePlus, ShieldAlert, Trash2 } from 'lucide-react'
import {
  EXPANDED_QDII_FUND_CATALOG,
  HOT_QDII_ESTIMATE_FUNDS
} from '@shared/engine/marketIntelligencePack'
import type { AssetClass, CurrencyCode, Market } from '@shared/types/domain'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { DEFAULT_MASKED_PLACEHOLDER, MaskedValue } from '../common/MaskedValue'

export type OcrReconcileAction = 'new_holding' | 'calibrate_shares' | 'unchanged'

export interface OcrExistingPosition {
  accountId: string
  symbol: string
  name?: string
  quantity: number
  avgCost?: number | null
  currency?: CurrencyCode
}

export interface OcrAccountOption {
  id: string
  name: string
  currency: CurrencyCode
}

export interface OcrExtractedRow {
  id: string
  sourceFileName?: string
  symbol: string
  name?: string
  quantity: number
  avgCost: number
  currency?: CurrencyCode
}

export interface BatchOcrCommitRow {
  id: string
  symbol: string
  name?: string
  quantity: number
  avgCost: number
  action: OcrReconcileAction
  previousQuantity: number | null
  idempotencyKey: string
}

export interface BatchOcrCommitPayload {
  accountId: string
  batchIdempotencyKey: string
  rows: BatchOcrCommitRow[]
}

export interface OcrInstrumentClassification {
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  lotSizeUnits: number
  allowFractional: boolean
}

const KNOWN_OTC_FUND_CODES = new Set<string>([
  ...EXPANDED_QDII_FUND_CATALOG.map((item) => item.fundCode.trim().toUpperCase()),
  ...HOT_QDII_ESTIMATE_FUNDS.map((item) => item.fundCode.trim().toUpperCase())
])

const KNOWN_OTC_FUND_CURRENCY = new Map<string, CurrencyCode>([
  ...EXPANDED_QDII_FUND_CATALOG.map((item): [string, CurrencyCode] => [
    item.fundCode.trim().toUpperCase(),
    item.currency
  ]),
  ...HOT_QDII_ESTIMATE_FUNDS.map((item): [string, CurrencyCode] => [
    item.fundCode.trim().toUpperCase(),
    item.currency
  ])
])

/**
 * Classifies an OCR-extracted ticker into exact Market / AssetClass / Currency / Lot rules
 * without misclassifying 6-digit CN OTC funds or CN ETFs as CN_A equities.
 */
export function classifyOcrSymbolInstrument(
  rawSymbol: string,
  fallbackCurrency: CurrencyCode = 'CNY'
): OcrInstrumentClassification {
  const sym = rawSymbol.trim().toUpperCase()

  if (/^\d{6}$/.test(sym)) {
    // 1. Explicit QDII / OTC fund catalog match takes highest precedence (e.g. 000055, 006479, 161125, 270042)
    if (KNOWN_OTC_FUND_CODES.has(sym)) {
      return {
        market: 'CN_OTC_FUND',
        assetClass: 'mutual_fund',
        currency: KNOWN_OTC_FUND_CURRENCY.get(sym) ?? 'CNY',
        lotSizeUnits: 1,
        allowFractional: true
      }
    }
    // 2. Exchange-traded CN ETF prefixes (SH 51xxxx/56xxxx/58xxxx, SZ 159xxx)
    if (/^(51|56|58)\d{4}$/.test(sym) || /^159\d{3}$/.test(sym)) {
      return {
        market: 'CN_ETF',
        assetClass: 'etf',
        currency: 'CNY',
        lotSizeUnits: 100,
        allowFractional: false
      }
    }
    // 3. Mainland CN A-share stock prefixes (SH 600/601/603/605/688/689, SZ 000/001/002/003/300/301, BJ 920/83/87/43)
    if (
      /^(600|601|603|605|688|689|000|001|002|003|300|301|920)\d{3}$/.test(sym) ||
      /^(43|83|87)\d{4}$/.test(sym)
    ) {
      return {
        market: 'CN_A',
        assetClass: 'equity_cn',
        currency: 'CNY',
        lotSizeUnits: 100,
        allowFractional: false
      }
    }
    // 4. All other 6-digit CN codes (e.g. 004xxx-099xxx, 11xxxx, 16xxxx, 27xxxx, 50xxxx) are CN OTC funds
    return {
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      currency: 'CNY',
      lotSizeUnits: 1,
      allowFractional: true
    }
  }

  if (/^\d{5}$/.test(sym)) {
    return {
      market: 'HK',
      assetClass: 'equity_hk',
      currency: 'HKD',
      lotSizeUnits: 100,
      allowFractional: false
    }
  }

  return {
    market: 'US',
    assetClass: 'equity_us',
    currency: fallbackCurrency === 'CNY' ? 'USD' : fallbackCurrency,
    lotSizeUnits: 1,
    allowFractional: true
  }
}

function stableHashHex(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 ^= ch + i
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

/**
 * Builds the actionable commit payload strictly excluding `unchanged` rows and attaching
 * deterministic idempotency keys so re-submitting the same screenshot never duplicates positions.
 */
export function buildBatchOcrCommitPayload(
  accountId: string,
  entries: ReadonlyArray<{
    row: { id: string; symbol: string; name: string; selected: boolean }
    safeQty: number
    safeCost: number
    existing: OcrExistingPosition | undefined
    action: OcrReconcileAction
  }>
): BatchOcrCommitPayload | null {
  const cleanAccount = accountId.trim()
  if (!cleanAccount) return null

  const actionable = entries.filter(
    (item) =>
      item.row.selected &&
      item.action !== 'unchanged' &&
      item.row.symbol.trim().length > 0 &&
      item.safeQty > 0
  )
  if (actionable.length === 0) return null

  const rows: BatchOcrCommitRow[] = actionable.map((item) => {
    const sym = item.row.symbol.trim().toUpperCase()
    const qtyNorm = Number(item.safeQty.toFixed(8))
    const costNorm = Number(item.safeCost.toFixed(6))
    const rowSig = `${cleanAccount}|${sym}|${item.action}|${qtyNorm}|${costNorm}`
    return {
      id: item.row.id,
      symbol: sym,
      name: item.row.name.trim() || undefined,
      quantity: item.safeQty,
      avgCost: item.safeCost,
      action: item.action,
      previousQuantity: item.existing ? item.existing.quantity : null,
      idempotencyKey: `ocr-row-${stableHashHex(rowSig)}`
    }
  })

  const batchSig = rows
    .map((r) => `${r.symbol}:${r.action}:${r.quantity.toFixed(8)}:${r.avgCost.toFixed(6)}`)
    .sort()
    .join(';')
  const batchIdempotencyKey = `ocr-batch-${stableHashHex(`${cleanAccount}|${batchSig}`)}`

  return {
    accountId: cleanAccount,
    batchIdempotencyKey,
    rows
  }
}

export interface BatchOcrReconcileModalProps {
  open: boolean
  onClose: () => void
  existingPositions: readonly OcrExistingPosition[]
  accounts: readonly OcrAccountOption[]
  privacyBlur: boolean
  onPickScreenshots: () => Promise<readonly OcrExtractedRow[]> | readonly OcrExtractedRow[]
  onCommitBatch: (payload: BatchOcrCommitPayload) => Promise<void> | void
  initialExtractedRows?: readonly OcrExtractedRow[]
}

interface EditableOcrRow {
  id: string
  sourceFileName?: string
  symbol: string
  name: string
  quantityText: string
  avgCostText: string
  selected: boolean
}

function normalizeSymbol(symbol: string): string {
  return symbol.trim().toUpperCase()
}

function toEditableRow(row: OcrExtractedRow): EditableOcrRow {
  return {
    id: row.id,
    sourceFileName: row.sourceFileName,
    symbol: row.symbol,
    name: row.name ?? '',
    quantityText: String(row.quantity),
    avgCostText: String(row.avgCost),
    selected: true
  }
}

function classifyAction(
  existing: OcrExistingPosition | undefined,
  qty: number
): OcrReconcileAction {
  if (!existing) return 'new_holding'
  return Math.abs(existing.quantity - qty) < 1e-6 ? 'unchanged' : 'calibrate_shares'
}

function actionTone(action: OcrReconcileAction): BadgeTone {
  switch (action) {
    case 'new_holding':
      return 'accent'
    case 'calibrate_shares':
      return 'warn'
    case 'unchanged':
      return 'ok'
  }
}

export function BatchOcrReconcileModal({
  open,
  onClose,
  existingPositions,
  accounts,
  privacyBlur,
  onPickScreenshots,
  onCommitBatch,
  initialExtractedRows = []
}: BatchOcrReconcileModalProps) {
  const { t } = useTranslation('v1')
  const [targetAccountId, setTargetAccountId] = useState<string>(accounts[0]?.id ?? '')
  const [rows, setRows] = useState<EditableOcrRow[]>(() =>
    initialExtractedRows.map(toEditableRow)
  )
  const [picking, setPicking] = useState(false)
  const [committing, setCommitting] = useState(false)
  const submittedBatchKeysRef = useRef<Set<string>>(new Set())

  const existingMap = useMemo(() => {
    const map = new Map<string, OcrExistingPosition>()
    for (const pos of existingPositions) {
      if (targetAccountId && pos.accountId !== targetAccountId) continue
      map.set(normalizeSymbol(pos.symbol), pos)
    }
    return map
  }, [existingPositions, targetAccountId])

  const reconciledRows = useMemo(() => {
    return rows.map((row) => {
      const qty = Number(row.quantityText)
      const cost = Number(row.avgCostText)
      const safeQty = Number.isFinite(qty) && qty >= 0 ? qty : 0
      const safeCost = Number.isFinite(cost) && cost >= 0 ? cost : 0
      const existing = existingMap.get(normalizeSymbol(row.symbol))
      const action = classifyAction(existing, safeQty)
      return {
        row,
        safeQty,
        safeCost,
        existing,
        action
      }
    })
  }, [rows, existingMap])

  const summary = useMemo(() => {
    let newCount = 0
    let calibrateCount = 0
    let unchangedCount = 0
    let actionableSelected = 0
    for (const entry of reconciledRows) {
      if (entry.action === 'new_holding') newCount += 1
      else if (entry.action === 'calibrate_shares') calibrateCount += 1
      else unchangedCount += 1
      if (entry.row.selected && entry.action !== 'unchanged' && entry.row.symbol.trim()) {
        actionableSelected += 1
      }
    }
    return { newCount, calibrateCount, unchangedCount, actionableSelected }
  }, [reconciledRows])

  const actionLabel = (action: OcrReconcileAction): string => {
    switch (action) {
      case 'new_holding':
        return t('v1:wavec.ocr.actionNew', { defaultValue: 'New Holding' })
      case 'calibrate_shares':
        return t('v1:wavec.ocr.actionCalibrate', { defaultValue: 'Calibrate Shares' })
      case 'unchanged':
        return t('v1:wavec.ocr.actionUnchanged', { defaultValue: 'Unchanged' })
    }
  }

  const handlePick = async () => {
    setPicking(true)
    try {
      const picked = await onPickScreenshots()
      if (picked && picked.length > 0) {
        setRows((prev) => [...prev, ...picked.map(toEditableRow)])
      }
    } finally {
      setPicking(false)
    }
  }

  const updateRow = (id: string, patch: Partial<EditableOcrRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  }

  const removeRow = (id: string) => {
    setRows((prev) => prev.filter((r) => r.id !== id))
  }

  const handleCommit = async () => {
    const selectedAccount = targetAccountId || accounts[0]?.id || ''
    const payload = buildBatchOcrCommitPayload(selectedAccount, reconciledRows)
    if (!payload) return
    if (submittedBatchKeysRef.current.has(payload.batchIdempotencyKey)) {
      onClose()
      return
    }
    setCommitting(true)
    try {
      await onCommitBatch(payload)
      submittedBatchKeysRef.current.add(payload.batchIdempotencyKey)
      onClose()
    } finally {
      setCommitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('v1:wavec.ocr.title', {
        defaultValue: 'Batch Screenshot OCR Holdings Reconciliation'
      })}
      description={t('v1:wavec.ocr.description', {
        defaultValue:
          'Upload multiple brokerage or fund screenshots locally to detect new holdings and calibrate share counts in one atomic batch.'
      })}
      widthClass="max-w-[840px]"
      footer={
        <>
          <button
            type="button"
            data-testid="batch-ocr-cancel-btn"
            onClick={onClose}
            className="fv-btn"
          >
            {t('v1:wavec.ocr.cancelBtn', { defaultValue: 'Cancel' })}
          </button>
          <button
            type="button"
            data-testid="batch-ocr-commit-btn"
            disabled={committing || summary.actionableSelected === 0 || !targetAccountId}
            onClick={handleCommit}
            className="fv-btn fv-btn-primary"
          >
            <CheckCircle2 size={14} strokeWidth={1.9} />
            <span>
              {committing
                ? t('v1:wavec.ocr.applyingBtn', { defaultValue: 'Applying Batch…' })
                : t('v1:wavec.ocr.applyBtn', {
                    defaultValue: 'Apply {{count}} Reconciled Change(s)',
                    count: String(summary.actionableSelected)
                  })}
            </span>
          </button>
        </>
      }
    >
      <div data-testid="batch-ocr-reconcile-modal" className="flex flex-col gap-3.5">
        {privacyBlur ? (
          <div
            data-testid="batch-ocr-privacy-banner"
            className="flex items-center gap-2 rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
            style={{
              backgroundColor: 'var(--status-warn-soft)',
              borderColor: 'var(--status-warn-border)',
              color: 'var(--ink-secondary)'
            }}
          >
            <ShieldAlert
              size={14}
              strokeWidth={1.9}
              style={{ color: 'var(--status-warn)' }}
            />
            <span>
              {t('v1:wavec.ocr.privacyMaskedNotice', {
                defaultValue:
                  'Privacy mask is enabled. Share counts and average cost inputs are hidden and locked until privacy blur is turned off.'
              })}
            </span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex min-w-[220px] flex-1 flex-col gap-1">
            <label
              htmlFor="batch-ocr-account-select"
              className="text-[11px] font-medium"
              style={{ color: 'var(--ink-muted)' }}
            >
              {t('v1:wavec.ocr.targetAccountLabel', { defaultValue: 'Target Account' })}
            </label>
            <select
              id="batch-ocr-account-select"
              data-testid="batch-ocr-account-select"
              value={targetAccountId}
              onChange={(e) => setTargetAccountId(e.target.value)}
              className="fv-select w-full"
            >
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.name} ({acc.currency})
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            data-testid="batch-ocr-pick-btn"
            disabled={picking}
            onClick={handlePick}
            className="fv-btn"
          >
            <ImagePlus size={14} strokeWidth={1.85} />
            <span>
              {picking
                ? t('v1:wavec.ocr.pickingBtn', { defaultValue: 'Parsing Screenshots…' })
                : t('v1:wavec.ocr.pickBtn', { defaultValue: 'Select Screenshots' })}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">
            {t('v1:wavec.ocr.summaryNew', {
              defaultValue: 'New: {{count}}',
              count: String(summary.newCount)
            })}
          </Badge>
          <Badge tone="warn">
            {t('v1:wavec.ocr.summaryCalibrate', {
              defaultValue: 'Calibrate: {{count}}',
              count: String(summary.calibrateCount)
            })}
          </Badge>
          <Badge tone="ok">
            {t('v1:wavec.ocr.summaryUnchanged', {
              defaultValue: 'Unchanged: {{count}}',
              count: String(summary.unchangedCount)
            })}
          </Badge>
        </div>

        {reconciledRows.length === 0 ? (
          <div
            className="rounded-[var(--radius-sm)] border border-dashed px-4 py-8 text-center text-[12.5px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-muted)'
            }}
          >
            {t('v1:wavec.ocr.emptyDropzone', {
              defaultValue:
                'No screenshots parsed yet. Click "Select Screenshots" to extract holdings locally with zero cloud upload.'
            })}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[12px]">
              <thead>
                <tr
                  className="border-b text-left text-[11px]"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="py-1.5 pr-2 font-medium">
                    {t('v1:wavec.ocr.colApply', { defaultValue: 'Apply' })}
                  </th>
                  <th className="py-1.5 pr-2 font-medium">
                    {t('v1:wavec.ocr.colStatus', { defaultValue: 'Diff Status' })}
                  </th>
                  <th className="py-1.5 pr-2 font-medium">
                    {t('v1:wavec.ocr.colSymbol', { defaultValue: 'Symbol' })}
                  </th>
                  <th className="py-1.5 pr-2 text-right font-medium">
                    {t('v1:wavec.ocr.colCurrentQty', { defaultValue: 'Current Qty' })}
                  </th>
                  <th className="py-1.5 pr-2 text-right font-medium">
                    {t('v1:wavec.ocr.colParsedQty', { defaultValue: 'Parsed Qty' })}
                  </th>
                  <th className="py-1.5 pr-2 text-right font-medium">
                    {t('v1:wavec.ocr.colAvgCost', { defaultValue: 'Avg Cost' })}
                  </th>
                  <th className="py-1.5 text-right font-medium">
                    {t('v1:wavec.ocr.colRemove', { defaultValue: 'Remove' })}
                  </th>
                </tr>
              </thead>
              <tbody>
                {reconciledRows.map(({ row, existing, action }) => (
                  <tr
                    key={row.id}
                    data-testid={`batch-ocr-row-${row.id}`}
                    className="fv-table-row"
                  >
                    <td className="py-2 pr-2">
                      <input
                        type="checkbox"
                        checked={row.selected}
                        onChange={(e) => updateRow(row.id, { selected: e.target.checked })}
                        aria-label={t('v1:wavec.ocr.selectRowAria', {
                          defaultValue: 'Include {{symbol}} in batch apply',
                          symbol: row.symbol
                        })}
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <Badge tone={actionTone(action)}>{actionLabel(action)}</Badge>
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        type="text"
                        data-testid={`batch-ocr-symbol-${row.id}`}
                        value={row.symbol}
                        onChange={(e) => updateRow(row.id, { symbol: e.target.value })}
                        className="fv-input !h-7 w-[108px] font-mono-num uppercase"
                      />
                    </td>
                    <td
                      className="py-2 pr-2 text-right font-mono-num tabular-nums"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {existing ? (
                        <MaskedValue
                          value={String(existing.quantity)}
                          forceMask={privacyBlur}
                        />
                      ) : (
                        <span>--</span>
                      )}
                    </td>
                    <td className="py-2 pr-2 text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        data-testid={`batch-ocr-qty-${row.id}`}
                        readOnly={privacyBlur}
                        value={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : row.quantityText}
                        onChange={(e) => {
                          if (!privacyBlur) updateRow(row.id, { quantityText: e.target.value })
                        }}
                        className="fv-input !h-7 w-[96px] text-right font-mono-num tabular-nums"
                      />
                    </td>
                    <td className="py-2 pr-2 text-right">
                      <input
                        type="text"
                        inputMode="decimal"
                        data-testid={`batch-ocr-cost-${row.id}`}
                        readOnly={privacyBlur}
                        value={privacyBlur ? DEFAULT_MASKED_PLACEHOLDER : row.avgCostText}
                        onChange={(e) => {
                          if (!privacyBlur) updateRow(row.id, { avgCostText: e.target.value })
                        }}
                        className="fv-input !h-7 w-[96px] text-right font-mono-num tabular-nums"
                      />
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        data-testid={`batch-ocr-remove-${row.id}`}
                        onClick={() => removeRow(row.id)}
                        aria-label={t('v1:wavec.ocr.removeRowAria', {
                          defaultValue: 'Remove {{symbol}}',
                          symbol: row.symbol
                        })}
                        className="fv-icon-btn"
                      >
                        <Trash2 size={13} strokeWidth={1.85} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  )
}
