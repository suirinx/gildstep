import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  CheckSquare,
  ExternalLink,
  Filter,
  Pencil,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Tag,
  Undo2,
  X
} from 'lucide-react'
import type { LedgerActivityItem, LedgerEventType } from '@shared/types/domain'
import type { RecordTradeInput } from '@shared/types/ipc'
import {
  calcGrossMinor,
  formatMoneyErrorLocalized,
  fromMinorUnits,
  fromScaledPrice,
  fromScaledQty,
  MoneyMathError,
  toMinorUnits,
  toScaledPrice,
  toScaledQty
} from '@shared/engine/money'
import { formatDate } from '@shared/i18n/runtime'
import { formatMoney, useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import { useVirtualRows } from '../../hooks/useVirtualRows'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'
import { EmptyState } from '../common/EmptyState'
import { MaskedNumberInput } from '../common/MaskedNumberInput'
import { MaskedValue } from '../common/MaskedValue'

type ActivityTypeChipId = 'all' | 'trade' | 'buy' | 'sell' | 'dividend' | 'cash' | 'pending' | 'split' | 'fee'

const ACTIVITY_TYPE_CHIP_EVENTS: Record<ActivityTypeChipId, LedgerEventType[] | undefined> = {
  all: undefined,
  trade: [
    'BUY',
    'SELL',
    'OPENING_POSITION',
    'LEGACY_MATCHED',
    'FUND_SUBSCRIBE_CONFIRM',
    'CONTRIBUTION',
    'REDEMPTION'
  ],
  buy: [
    'BUY',
    'OPENING_POSITION',
    'LEGACY_MATCHED',
    'FUND_SUBSCRIBE_CONFIRM',
    'CONTRIBUTION'
  ],
  sell: ['SELL', 'REDEMPTION'],
  dividend: ['DIVIDEND', 'INTEREST', 'DRIP', 'DIVIDEND_TAX_ADJUSTMENT'],
  cash: [
    'DEPOSIT',
    'WITHDRAW',
    'TRANSFER_INTERNAL',
    'TRANSFER_EXTERNAL',
    'REPAYMENT',
    'CALIBRATION',
    'VALUATION'
  ],
  pending: ['FUND_SUBSCRIBE_PENDING'],
  split: ['SPLIT'],
  fee: ['FEE']
}

const ACTIVITY_CHIP_ORDER: readonly ActivityTypeChipId[] = [
  'all',
  'trade',
  'dividend',
  'cash',
  'pending',
  'buy',
  'sell',
  'split',
  'fee'
] as const

const PAGE_LIMIT = 50
const ACTIVITIES_VIRTUAL_ROW_HEIGHT = 56
const ACTIVITIES_VIRTUAL_THRESHOLD = 60

const EDITABLE_ACTIVITY_EVENT_TYPES: ReadonlySet<LedgerEventType> = new Set([
  'BUY',
  'SELL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL',
  'TRANSFER_INTERNAL',
  'DEPOSIT',
  'WITHDRAW',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'CONTRIBUTION',
  'REDEMPTION',
  'CALIBRATION',
  'VALUATION',
  'FUND_SUBSCRIBE_PENDING'
])

const QTY_PRICE_ACTIVITY_TYPES: ReadonlySet<LedgerEventType> = new Set([
  'BUY',
  'SELL',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL'
])

const REPOSTABLE_REVERSE_TYPES = new Set<RecordTradeInput['eventType']>([
  'BUY',
  'SELL',
  'DIVIDEND',
  'INTEREST',
  'FEE',
  'OPENING_POSITION',
  'LEGACY_MATCHED',
  'TRANSFER_EXTERNAL',
  'DEPOSIT',
  'WITHDRAW'
])

function isEditableActivity(item: LedgerActivityItem): boolean {
  return Boolean(item.canReverse && !item.isReversed && EDITABLE_ACTIVITY_EVENT_TYPES.has(item.eventType))
}

function activityUsesQuantityPrice(item: LedgerActivityItem): boolean {
  return (
    QTY_PRICE_ACTIVITY_TYPES.has(item.eventType) ||
    (item.quantityDeltaScaled !== null && item.quantityDeltaScaled !== 0)
  )
}

function initialEditAmountMinor(item: LedgerActivityItem): number {
  if (item.grossAmountMinor !== 0) return Math.abs(item.grossAmountMinor)
  if (item.netCashDeltaMinor !== null && item.netCashDeltaMinor !== 0) {
    return Math.abs(item.netCashDeltaMinor)
  }
  return 0
}

export interface ActivitiesExplorerPanelProps {
  /** Optional initial activity target for edit dialog (useful in SSR tests) */
  initialEditTarget?: LedgerActivityItem | null
}

function eventBadgeTone(eventType: LedgerEventType, isReversed: boolean): BadgeTone {
  if (isReversed) return 'neutral'
  if (eventType === 'REVERSAL') return 'warn'
  if (eventType === 'BUY' || eventType === 'OPENING_POSITION' || eventType === 'CONTRIBUTION') {
    return 'accent'
  }
  if (eventType === 'SELL' || eventType === 'REDEMPTION') return 'warn'
  if (eventType === 'DIVIDEND' || eventType === 'INTEREST' || eventType === 'DRIP') return 'ok'
  if (eventType === 'FEE' || eventType === 'DIVIDEND_TAX_ADJUSTMENT') return 'danger'
  return 'neutral'
}

function formatReadableUnitPrice(scaledPrice: number): string {
  const raw = fromScaledPrice(scaledPrice, 2)
  const [intPart, fracPart] = raw.split('.')
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (!fracPart) return groupedInt
  const trimmedFrac = fracPart.length > 4 ? fracPart.slice(0, 4).replace(/0+$/, '') : fracPart
  const finalFrac = trimmedFrac.length < 2 ? trimmedFrac.padEnd(2, '0') : trimmedFrac
  return `${groupedInt}.${finalFrac}`
}

export function ActivitiesExplorerPanel({
  initialEditTarget = null
}: ActivitiesExplorerPanelProps = {}) {
  const { t } = useTranslation('holdings')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const ledgerText = useLedgerText()
  const accounts = useAppStore((s) => s.accounts)
  const ledgerActivities = useAppStore((s) => s.ledgerActivities)
  const loadingActivities = useAppStore((s) => s.loadingActivities)
  const highlightedEventIds = useAppStore((s) => s.highlightedEventIds)
  const clearHighlightedEventIds = useAppStore((s) => s.clearHighlightedEventIds)
  const ledgerGeneration = useAppStore((s) => s.ledgerGeneration)
  const snapshotRevision = useAppStore((s) => s.snapshotRevision)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const loadLedgerActivities = useAppStore((s) => s.loadLedgerActivities)
  const batchTagActivities = useAppStore((s) => s.batchTagActivities)
  const reverseLedgerActivity = useAppStore((s) => s.reverseLedgerActivity)
  const editLedgerActivity = useAppStore((s) => s.editLedgerActivity)
  const runEpochGuarded = useAppStore((s) => s.runEpochGuarded)
  const loadWorkbenchData = useAppStore((s) => s.loadWorkbenchData)
  const openModal = useAppStore((s) => s.openModal)
  const openAssetReviewDrawer = useAppStore((s) => s.openAssetReviewDrawer)
  const pushToast = useAppStore((s) => s.pushToast)

  const [searchText, setSearchText] = useState('')
  const [accountFilter, setAccountFilter] = useState<string>('ALL')
  const [typeChip, setTypeChip] = useState<ActivityTypeChipId>('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [tagFilter, setTagFilter] = useState<string>('')
  // Round 6: fold reversed/reversal entries cleanly by default
  const [includeReversed, setIncludeReversed] = useState(false)
  const [offset, setOffset] = useState(0)

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [batchTagInput, setBatchTagInput] = useState('')
  const [batchTagMode, setBatchTagMode] = useState<'add' | 'replace'>('add')
  const [applyingTags, setApplyingTags] = useState(false)

  const [reverseTarget, setReverseTarget] = useState<LedgerActivityItem | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reversing, setReversing] = useState(false)

  const [editTarget, setEditTarget] = useState<LedgerActivityItem | null>(() => initialEditTarget)
  const [editDate, setEditDate] = useState(() => initialEditTarget?.eventDate ?? '')
  const [editQty, setEditQty] = useState(() =>
    initialEditTarget && initialEditTarget.quantityDeltaScaled !== null && initialEditTarget.quantityDeltaScaled !== 0
      ? fromScaledQty(Math.abs(initialEditTarget.quantityDeltaScaled), true)
      : ''
  )
  const [editUnitPrice, setEditUnitPrice] = useState(() =>
    initialEditTarget && initialEditTarget.unitPriceScaled !== null && initialEditTarget.unitPriceScaled > 0
      ? fromScaledPrice(initialEditTarget.unitPriceScaled, 2)
      : ''
  )
  const [editAmount, setEditAmount] = useState(() => {
    if (!initialEditTarget) return ''
    const minor = initialEditAmountMinor(initialEditTarget)
    return minor > 0 ? fromMinorUnits(minor, initialEditTarget.currency) : ''
  })
  const [editFee, setEditFee] = useState(() =>
    initialEditTarget ? fromMinorUnits(initialEditTarget.feeMinor, initialEditTarget.currency) : '0'
  )
  const [editTax, setEditTax] = useState(() =>
    initialEditTarget ? fromMinorUnits(initialEditTarget.taxMinor, initialEditTarget.currency) : '0'
  )
  const [editNote, setEditNote] = useState(() => initialEditTarget?.note ?? '')
  const [editError, setEditError] = useState<string | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)

  const fetchActivities = useCallback(async () => {
    await loadLedgerActivities({
      accountId: accountFilter === 'ALL' ? undefined : accountFilter,
      eventTypes: ACTIVITY_TYPE_CHIP_EVENTS[typeChip],
      dateFrom: dateFrom.trim() || undefined,
      dateTo: dateTo.trim() || undefined,
      search: searchText.trim() || undefined,
      tag: tagFilter.trim() || undefined,
      includeReversed,
      limit: PAGE_LIMIT,
      offset
    })
  }, [
    accountFilter,
    dateFrom,
    dateTo,
    includeReversed,
    loadLedgerActivities,
    offset,
    searchText,
    tagFilter,
    typeChip
  ])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchActivities()
    }, 100)
    return () => window.clearTimeout(timer)
  }, [fetchActivities, ledgerGeneration, snapshotRevision])

  const items = ledgerActivities?.items ?? []
  const totalCount = ledgerActivities?.totalCount ?? 0
  const allTags = ledgerActivities?.allTags ?? []
  const highlightedIdSet = useMemo(() => new Set(highlightedEventIds), [highlightedEventIds])

  const tableScrollRef = useRef<HTMLDivElement | null>(null)
  const virtualRows = useVirtualRows({
    itemCount: items.length,
    rowHeight: ACTIVITIES_VIRTUAL_ROW_HEIGHT,
    overscan: 10,
    threshold: ACTIVITIES_VIRTUAL_THRESHOLD,
    containerRef: tableScrollRef,
    enabled: items.length > 0
  })
  const visibleItems = virtualRows.isVirtualized
    ? items.slice(virtualRows.startIndex, virtualRows.endIndex)
    : items

  // Keep selectedIds pruned to visible items whenever page/filter changes
  const visibleIdSet = useMemo(() => new Set(items.map((item) => item.eventId)), [items])
  const effectiveSelectedIds = useMemo(
    () => Array.from(selectedIds).filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  )
  const allVisibleSelected = items.length > 0 && effectiveSelectedIds.length === items.length

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(items.map((item) => item.eventId)))
    }
  }

  const toggleSelectRow = (eventId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(eventId)) next.delete(eventId)
      else next.add(eventId)
      return next
    })
  }

  const resetFilters = () => {
    setSearchText('')
    setAccountFilter('ALL')
    setTypeChip('all')
    setDateFrom('')
    setDateTo('')
    setTagFilter('')
    setIncludeReversed(false)
    setOffset(0)
  }

  const hasActiveFilters = Boolean(
    searchText.trim() ||
      accountFilter !== 'ALL' ||
      typeChip !== 'all' ||
      dateFrom.trim() ||
      dateTo.trim() ||
      tagFilter.trim() ||
      includeReversed
  )

  const handleApplyBatchTags = async (e: FormEvent) => {
    e.preventDefault()
    if (applyingTags || effectiveSelectedIds.length === 0) return
    const parsedTags = batchTagInput
      .split(/[,;\s]+/)
      .map((tag) => tag.trim().replace(/^#/, ''))
      .filter((tag) => tag.length > 0)

    if (batchTagMode === 'add' && parsedTags.length === 0) {
      pushToast({
        tone: 'warn',
        title: t('activitiesExplorer.tagsRequired', {
          defaultValue: 'Enter at least one tag to apply.'
        })
      })
      return
    }

    setApplyingTags(true)
    try {
      const res = await batchTagActivities({
        eventIds: effectiveSelectedIds,
        tags: parsedTags,
        mode: batchTagMode
      })
      if (res && res.ok) {
        pushToast({
          tone: 'ok',
          title: t('activitiesExplorer.tagsApplied', {
            count: res.data.updatedCount,
            defaultValue: 'Updated tags on {{count}} activity row(s).'
          })
        })
        setBatchTagInput('')
        setSelectedIds(new Set())
        await fetchActivities()
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('activitiesExplorer.tagsFailed', { defaultValue: 'Could not update tags' }),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setApplyingTags(false)
    }
  }

  const openEditDialog = (item: LedgerActivityItem) => {
    setEditTarget(item)
    setEditDate(item.eventDate)
    setEditQty(
      item.quantityDeltaScaled !== null && item.quantityDeltaScaled !== 0
        ? fromScaledQty(Math.abs(item.quantityDeltaScaled), true)
        : ''
    )
    setEditUnitPrice(
      item.unitPriceScaled !== null && item.unitPriceScaled > 0
        ? fromScaledPrice(item.unitPriceScaled, 2)
        : ''
    )
    const minor = initialEditAmountMinor(item)
    setEditAmount(minor > 0 ? fromMinorUnits(minor, item.currency) : '')
    setEditFee(fromMinorUnits(item.feeMinor, item.currency))
    setEditTax(fromMinorUnits(item.taxMinor, item.currency))
    setEditNote(item.note ?? '')
    setEditError(null)
  }

  const recomputeAmountFromQtyPrice = (
    nextQtyRaw: string,
    nextPriceRaw: string,
    target: LedgerActivityItem
  ) => {
    if (!nextQtyRaw.trim() || !nextPriceRaw.trim()) return
    try {
      const q = toScaledQty(nextQtyRaw)
      const p = toScaledPrice(nextPriceRaw)
      if (q > 0 && p > 0) {
        const computedMinor = calcGrossMinor(q, p, target.currency)
        if (computedMinor > 0) {
          setEditAmount(fromMinorUnits(computedMinor, target.currency))
        }
      }
    } catch {
      // Allow partial user input while typing
    }
  }

  const handleConfirmEdit = async (e: FormEvent) => {
    e.preventDefault()
    if (!editTarget || savingEdit) return
    setEditError(null)

    const trimmedDate = editDate.trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      setEditError(
        t('activitiesExplorer.editInvalidDate', {
          defaultValue: 'Please enter a valid date (YYYY-MM-DD).'
        })
      )
      return
    }

    const showQtyPrice = activityUsesQuantityPrice(editTarget)
    let quantityScaled: number | null | undefined = undefined
    let unitPriceScaled: number | null | undefined = undefined
    let amountMinor: number | null | undefined = undefined
    let feeMinor = 0
    let taxMinor = 0

    try {
      if (showQtyPrice) {
        if (editQty.trim()) {
          const q = toScaledQty(editQty.trim())
          if (q <= 0) {
            setEditError(
              t('activitiesExplorer.editInvalidNumber', {
                defaultValue: 'Quantity, price, and amount must be valid positive numbers.'
              })
            )
            return
          }
          quantityScaled = q
        }
        if (editUnitPrice.trim()) {
          const p = toScaledPrice(editUnitPrice.trim())
          if (p <= 0) {
            setEditError(
              t('activitiesExplorer.editInvalidNumber', {
                defaultValue: 'Quantity, price, and amount must be valid positive numbers.'
              })
            )
            return
          }
          unitPriceScaled = p
        }
      }

      if (editAmount.trim()) {
        const m = toMinorUnits(editAmount.trim(), editTarget.currency)
        if (m < 0 || (m === 0 && !showQtyPrice)) {
          setEditError(
            t('activitiesExplorer.editInvalidNumber', {
              defaultValue: 'Quantity, price, and amount must be valid positive numbers.'
            })
          )
          return
        }
        amountMinor = m
      } else if (quantityScaled && unitPriceScaled) {
        amountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, editTarget.currency)
      }

      if (editFee.trim()) {
        const f = toMinorUnits(editFee.trim(), editTarget.currency)
        if (f < 0) {
          setEditError(
            t('activitiesExplorer.editInvalidFeeTax', {
              defaultValue: 'Fee and tax must be zero or positive.'
            })
          )
          return
        }
        feeMinor = f
      }

      if (editTax.trim()) {
        const tx = toMinorUnits(editTax.trim(), editTarget.currency)
        if (tx < 0) {
          setEditError(
            t('activitiesExplorer.editInvalidFeeTax', {
              defaultValue: 'Fee and tax must be zero or positive.'
            })
          )
          return
        }
        taxMinor = tx
      }
    } catch (err) {
      if (err instanceof MoneyMathError) {
        setEditError(formatMoneyErrorLocalized(err.code, undefined, locale))
      } else {
        setEditError(
          t('activitiesExplorer.editInvalidNumber', {
            defaultValue: 'Quantity, price, and amount must be valid positive numbers.'
          })
        )
      }
      return
    }

    const originalSnapshot = {
      eventDate: editTarget.eventDate,
      quantityScaled:
        editTarget.quantityDeltaScaled !== null && editTarget.quantityDeltaScaled !== 0
          ? Math.abs(editTarget.quantityDeltaScaled)
          : null,
      unitPriceScaled: editTarget.unitPriceScaled,
      amountMinor: initialEditAmountMinor(editTarget),
      feeMinor: editTarget.feeMinor,
      taxMinor: editTarget.taxMinor,
      note: editTarget.note
    }

    setSavingEdit(true)
    try {
      const res = await editLedgerActivity({
        eventId: editTarget.eventId,
        eventDate: trimmedDate,
        ...(quantityScaled !== undefined ? { quantityScaled } : {}),
        ...(unitPriceScaled !== undefined ? { unitPriceScaled } : {}),
        ...(amountMinor !== undefined ? { amountMinor } : {}),
        feeMinor,
        taxMinor,
        note: editNote.trim() || null
      })

      if (!res) return
      if (!res.ok) {
        if (res.error !== 'LOCKED') {
          setEditError(ipcErrorText(res.error, locale))
        }
        return
      }

      const replacementEventId = res.data.newEventId
      setEditTarget(null)
      setEditError(null)
      await Promise.all([fetchActivities(), loadWorkbenchData()])

      pushToast({
        tone: 'ok',
        title: t('activitiesExplorer.editSuccessToast', {
          defaultValue: 'Activity updated (original entry reversed cleanly)'
        }),
        description: t('activitiesExplorer.editAuditTrailHint', {
          defaultValue: '100% double-entry audit trail preserved.'
        }),
        actionLabel: t('activitiesExplorer.undoBtn', { defaultValue: 'Undo' }),
        onAction: async () => {
          const undoRes = await editLedgerActivity({
            eventId: replacementEventId,
            eventDate: originalSnapshot.eventDate,
            ...(originalSnapshot.quantityScaled !== null
              ? { quantityScaled: originalSnapshot.quantityScaled }
              : {}),
            ...(originalSnapshot.unitPriceScaled !== null
              ? { unitPriceScaled: originalSnapshot.unitPriceScaled }
              : {}),
            amountMinor: originalSnapshot.amountMinor,
            feeMinor: originalSnapshot.feeMinor,
            taxMinor: originalSnapshot.taxMinor,
            note: originalSnapshot.note,
            reason: t('activitiesExplorer.undoEditReason', {
              defaultValue: 'Undo activity edit'
            })
          })
          if (undoRes && undoRes.ok) {
            await Promise.all([fetchActivities(), loadWorkbenchData()])
            pushToast({
              tone: 'info',
              title: t('activitiesExplorer.undoAppliedToast', {
                defaultValue: 'Previous entry restored'
              })
            })
          } else if (undoRes && !undoRes.ok && undoRes.error !== 'LOCKED') {
            pushToast({
              tone: 'danger',
              title: t('activitiesExplorer.undoFailedToast', {
                defaultValue: 'Could not undo change'
              }),
              description: ipcErrorText(undoRes.error, locale)
            })
          }
        }
      })
    } finally {
      setSavingEdit(false)
    }
  }

  const handleConfirmReverse = async () => {
    if (!reverseTarget || reversing) return
    const targetSnapshot = reverseTarget
    setReversing(true)
    try {
      const res = await reverseLedgerActivity({
        eventId: targetSnapshot.eventId,
        reason: reverseReason.trim() || undefined
      })
      if (res && res.ok) {
        setReverseTarget(null)
        setReverseReason('')
        await Promise.all([fetchActivities(), loadWorkbenchData()])

        const canUndoReversal =
          Boolean(targetSnapshot.accountId) &&
          REPOSTABLE_REVERSE_TYPES.has(targetSnapshot.eventType as RecordTradeInput['eventType'])

        if (canUndoReversal && targetSnapshot.accountId) {
          const grossAmt = initialEditAmountMinor(targetSnapshot)
          const hasCashLeg =
            targetSnapshot.netCashDeltaMinor !== null && targetSnapshot.netCashDeltaMinor !== 0
          const restorePayload: RecordTradeInput = {
            eventType: targetSnapshot.eventType as RecordTradeInput['eventType'],
            eventDate: targetSnapshot.eventDate,
            accountId: targetSnapshot.accountId,
            assetId: targetSnapshot.assetId ?? null,
            cashAccountId: hasCashLeg ? targetSnapshot.accountId : null,
            linkCashAccount: hasCashLeg,
            ...(targetSnapshot.quantityDeltaScaled !== null &&
            targetSnapshot.quantityDeltaScaled !== 0
              ? { quantityScaled: Math.abs(targetSnapshot.quantityDeltaScaled) }
              : {}),
            ...(targetSnapshot.unitPriceScaled !== null && targetSnapshot.unitPriceScaled > 0
              ? { unitPriceScaled: targetSnapshot.unitPriceScaled }
              : {}),
            grossAmountMinor: grossAmt,
            feeMinor: targetSnapshot.feeMinor,
            taxMinor: targetSnapshot.taxMinor,
            currency: targetSnapshot.currency,
            note: targetSnapshot.note ?? undefined
          }
          pushToast({
            tone: 'ok',
            title: t('activity.reversedToast'),
            actionLabel: t('activitiesExplorer.undoBtn', { defaultValue: 'Undo' }),
            onAction: async () => {
              const undoRes = await runEpochGuarded(
                (api) => api.recordTrade(restorePayload),
                () => {}
              )
              if (undoRes && undoRes.ok) {
                await Promise.all([fetchActivities(), loadWorkbenchData()])
                pushToast({
                  tone: 'info',
                  title: t('activitiesExplorer.undoAppliedToast', {
                    defaultValue: 'Previous entry restored'
                  })
                })
              } else if (undoRes && !undoRes.ok && undoRes.error !== 'LOCKED') {
                pushToast({
                  tone: 'danger',
                  title: t('activitiesExplorer.undoFailedToast', {
                    defaultValue: 'Could not undo change'
                  }),
                  description: ipcErrorText(undoRes.error, locale)
                })
              }
            }
          })
        } else {
          pushToast({ tone: 'ok', title: t('activity.reversedToast') })
        }
      } else if (res && !res.ok && res.error !== 'LOCKED') {
        pushToast({
          tone: 'danger',
          title: t('activity.failed'),
          description: ipcErrorText(res.error, locale)
        })
      }
    } finally {
      setReversing(false)
    }
  }

  const chipLabel = (chip: ActivityTypeChipId): string => {
    switch (chip) {
      case 'all':
        return t('activitiesExplorer.chipAll', { defaultValue: 'All' })
      case 'trade':
        return t('v1:r6.activities.chipTrade')
      case 'buy':
        return t('activitiesExplorer.chipBuy', { defaultValue: 'Buy' })
      case 'sell':
        return t('activitiesExplorer.chipSell', { defaultValue: 'Sell' })
      case 'dividend':
        return t('activitiesExplorer.chipDividend', { defaultValue: 'Dividend' })
      case 'cash':
        return t('activitiesExplorer.chipCash', { defaultValue: 'Cash' })
      case 'pending':
        return t('v1:r6.activities.chipPending')
      case 'split':
        return t('activitiesExplorer.chipSplit', { defaultValue: 'Split' })
      case 'fee':
        return t('activitiesExplorer.chipFee', { defaultValue: 'Fee' })
    }
  }

  const pageStart = totalCount === 0 ? 0 : offset + 1
  const pageEnd = Math.min(totalCount, offset + items.length)
  const hasPrev = offset > 0
  const hasNext = offset + PAGE_LIMIT < totalCount

  return (
    <div data-testid="activities-explorer-panel" className="flex flex-col gap-3.5">
      {/* Compact Filter Toolbar */}
      <section className="fv-panel flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {/* Search Input */}
            <div className="relative flex items-center">
              <Search
                size={13.5}
                strokeWidth={1.75}
                className="pointer-events-none absolute left-2.5"
                style={{ color: 'var(--ink-muted)' }}
              />
              <input
                type={privacyBlur ? 'password' : 'text'}
                data-testid="activities-search-input"
                aria-label={t('activitiesExplorer.searchPlaceholder', {
                  defaultValue: 'Search symbol, note, account or tag…'
                })}
                disabled={privacyBlur}
                value={privacyBlur && searchText ? '••••••' : searchText}
                onChange={(e) => {
                  setSearchText(e.target.value)
                  setOffset(0)
                }}
                placeholder={t('activitiesExplorer.searchPlaceholder', {
                  defaultValue: 'Search symbol, note, account or tag…'
                })}
                className="fv-input !h-8 !w-[240px] !pl-8 !pr-7 !text-[12px]"
              />
              {searchText && !privacyBlur ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchText('')
                    setOffset(0)
                  }}
                  aria-label={t('cancel')}
                  className="fv-icon-btn absolute right-1 !h-6 !w-6"
                >
                  <X size={12} strokeWidth={1.8} />
                </button>
              ) : null}
            </div>

            {/* Account Select */}
            <select
              data-testid="activities-account-select"
              aria-label={t('positions.filterAccount')}
              value={accountFilter}
              onChange={(e) => {
                setAccountFilter(e.target.value)
                setOffset(0)
              }}
              className="fv-select !h-8 !w-auto max-w-[240px] !text-[12px]"
            >
              <option value="ALL">{t('positions.allAccounts', { total: accounts.length })}</option>
              {accounts.map((acc, idx) => (
                <option key={acc.id} value={acc.id}>
                  {privacyBlur ? `•••••• #${idx + 1}` : ledgerText(acc.name)}
                </option>
              ))}
            </select>

            {/* Date Range Inputs */}
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                data-testid="activities-date-from"
                aria-label={t('activitiesExplorer.dateFrom', { defaultValue: 'Start date' })}
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value)
                  setOffset(0)
                }}
                className="fv-input !h-8 !w-[132px] !text-[12px] tabular-nums"
              />
              <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                →
              </span>
              <input
                type="date"
                data-testid="activities-date-to"
                aria-label={t('activitiesExplorer.dateTo', { defaultValue: 'End date' })}
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value)
                  setOffset(0)
                }}
                className="fv-input !h-8 !w-[132px] !text-[12px] tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label
              className="inline-flex items-center gap-1.5 text-[11.5px] select-none"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <input
                type="checkbox"
                checked={includeReversed}
                onChange={(e) => {
                  setIncludeReversed(e.target.checked)
                  setOffset(0)
                }}
              />
              <span>
                {t('activitiesExplorer.showReversed', { defaultValue: 'Show reversed' })}
              </span>
            </label>

            {hasActiveFilters ? (
              <button
                type="button"
                onClick={resetFilters}
                className="fv-btn fv-btn-ghost !h-7 !px-2 !text-[11.5px]"
              >
                <X size={12} strokeWidth={1.8} />
                <span>{t('activitiesExplorer.clearFilters', { defaultValue: 'Reset' })}</span>
              </button>
            ) : null}

            <button
              type="button"
              data-testid="activities-transfer-review-btn"
              onClick={() => openModal('transfer_review')}
              className="fv-btn !h-7 !px-2.5 !text-[12px]"
            >
              <ArrowLeftRight size={12.5} strokeWidth={1.75} style={{ color: 'var(--accent)' }} />
              <span>
                {t('activitiesExplorer.matchTransfersBtn', { defaultValue: 'Match Transfers' })}
              </span>
            </button>

            <button
              type="button"
              disabled={loadingActivities}
              onClick={() => void fetchActivities()}
              className="fv-btn !h-7 !px-2.5 !text-[12px]"
            >
              <RefreshCw
                size={12.5}
                strokeWidth={1.75}
                className={loadingActivities ? 'fv-spin' : ''}
              />
              <span>{t('activitiesExplorer.refresh', { defaultValue: 'Refresh' })}</span>
            </button>
          </div>
        </div>

        {/* Event Type Chips & Active Tag Chips */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={t('activitiesExplorer.typeFilterAria', {
              defaultValue: 'Filter by activity type'
            })}
            className="flex flex-wrap items-center gap-1"
          >
            {ACTIVITY_CHIP_ORDER.map((chip) => {
              const active = typeChip === chip
              return (
                <button
                  key={chip}
                  type="button"
                  data-testid={`activities-type-chip-${chip}`}
                  aria-pressed={active}
                  onClick={() => {
                    setTypeChip(chip)
                    setOffset(0)
                  }}
                  className="rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                    borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                    color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                  }}
                >
                  {chipLabel(chip)}
                </button>
              )
            })}
          </div>

          {allTags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <Filter size={11.5} strokeWidth={1.8} style={{ color: 'var(--ink-muted)' }} />
              {allTags.slice(0, 8).map((tag) => {
                const active = tagFilter === tag
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => {
                      setTagFilter((prev) => (prev === tag ? '' : tag))
                      setOffset(0)
                    }}
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      borderColor: active ? 'var(--accent-border)' : 'var(--border-hairline)',
                      color: active ? 'var(--accent)' : 'var(--ink-secondary)'
                    }}
                  >
                    <Tag size={10} strokeWidth={1.85} />
                    <span>{privacyBlur ? '••••' : tag}</span>
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      </section>

      {/* Multi-Select Batch Tag Bar */}
      {effectiveSelectedIds.length > 0 ? (
        <form
          data-testid="activities-batch-tag-bar"
          onSubmit={(e) => void handleApplyBatchTags(e)}
          className="fv-panel flex flex-wrap items-center justify-between gap-2.5 px-4 py-2.5"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-border)'
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone="accent">
              {t('activitiesExplorer.selectedCount', {
                count: effectiveSelectedIds.length,
                defaultValue: '{{count}} selected'
              })}
            </Badge>
            <input
              type="text"
              data-testid="activities-batch-tag-input"
              aria-label={t('activitiesExplorer.batchTagPlaceholder', {
                defaultValue: 'Add tags separated by comma (e.g. core, dca)'
              })}
              value={batchTagInput}
              onChange={(e) => setBatchTagInput(e.target.value)}
              placeholder={t('activitiesExplorer.batchTagPlaceholder', {
                defaultValue: 'Add tags separated by comma (e.g. core, dca)'
              })}
              className="fv-input !h-7 !w-[240px] !text-[12px]"
            />
            <select
              aria-label={t('activitiesExplorer.batchTagMode', { defaultValue: 'Tagging mode' })}
              value={batchTagMode}
              onChange={(e) => setBatchTagMode(e.target.value as 'add' | 'replace')}
              className="fv-select !h-7 !w-auto !text-[12px]"
            >
              <option value="add">
                {t('activitiesExplorer.modeAdd', { defaultValue: 'Append tags' })}
              </option>
              <option value="replace">
                {t('activitiesExplorer.modeReplace', { defaultValue: 'Replace tags' })}
              </option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="fv-btn fv-btn-ghost !h-7 !px-2.5 !text-[11.5px]"
            >
              {t('activitiesExplorer.clearSelection', { defaultValue: 'Clear' })}
            </button>
            <button
              type="submit"
              data-testid="activities-batch-tag-apply"
              disabled={applyingTags}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
            >
              <Tag size={12} strokeWidth={1.85} />
              <span>
                {applyingTags
                  ? t('saving')
                  : t('activitiesExplorer.applyTags', { defaultValue: 'Apply Tags' })}
              </span>
            </button>
          </div>
        </form>
      ) : null}

      {/* Agent-Highlighted Ledger Events Banner */}
      {highlightedEventIds.length > 0 ? (
        <div
          role="status"
          data-testid="activities-highlighted-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border px-3.5 py-2 text-[12px]"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <span className="font-medium">
            {t('agent:monitor.highlightedBanner', { count: highlightedEventIds.length })}
          </span>
          <button
            type="button"
            data-testid="activities-clear-highlight-btn"
            onClick={() => clearHighlightedEventIds()}
            className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
          >
            <X size={11.5} strokeWidth={1.9} />
            <span>{t('agent:monitor.clearHighlightBtn')}</span>
          </button>
        </div>
      ) : null}

      {/* Unified Activities Table */}
      <section className="fv-panel overflow-hidden">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('activitiesExplorer.title', {
                total: totalCount,
                defaultValue: 'Activities Explorer ({{total}})'
              })}
            </h2>
            {tagFilter ? (
              <Badge tone="accent">
                <Tag size={10.5} strokeWidth={1.85} />
                <span>{privacyBlur ? '••••' : tagFilter}</span>
              </Badge>
            ) : null}
          </div>
          <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
            {totalCount > 0
              ? t('activitiesExplorer.rangeSummary', {
                  from: pageStart,
                  to: pageEnd,
                  total: totalCount,
                  defaultValue: 'Showing {{from}}–{{to}} of {{total}}'
                })
              : t('activitiesExplorer.subtitle', {
                  defaultValue: 'Search, filter, tag, and safely reverse double-entry ledger events.'
                })}
          </span>
        </div>

        {items.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              icon={<Search size={18} strokeWidth={1.75} />}
              title={t('activitiesExplorer.emptyTitle', {
                defaultValue: 'No matching activities'
              })}
              description={t('activitiesExplorer.emptyHint', {
                defaultValue:
                  'Adjust your search, event type, or date filters, or record a new ledger entry.'
              })}
              action={
                hasActiveFilters ? (
                  <button type="button" onClick={resetFilters} className="fv-btn">
                    {t('activitiesExplorer.clearFilters', { defaultValue: 'Reset' })}
                  </button>
                ) : undefined
              }
            />
          </div>
        ) : (
          <div
            ref={tableScrollRef}
            data-virtualized={virtualRows.isVirtualized ? 'true' : 'false'}
            className={
              items.length > ACTIVITIES_VIRTUAL_THRESHOLD
                ? 'max-h-[68vh] overflow-auto'
                : 'overflow-x-auto'
            }
          >
            <table className="w-full min-w-[960px] border-collapse text-left text-[12px] tabular-nums">
              <thead
                className={
                  items.length > ACTIVITIES_VIRTUAL_THRESHOLD ? 'sticky top-0 z-10' : undefined
                }
              >
                <tr
                  className="border-b text-[11px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--ink-muted)'
                  }}
                >
                  <th className="w-9 px-3 py-2">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      aria-label={t('activitiesExplorer.selectAll', {
                        defaultValue: 'Select all visible rows'
                      })}
                      className="fv-icon-btn !h-6 !w-6"
                    >
                      {allVisibleSelected ? (
                        <CheckSquare size={14} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
                      ) : (
                        <Square size={14} strokeWidth={1.75} />
                      )}
                    </button>
                  </th>
                  <th className="px-3 py-2">{t('activity.date')}</th>
                  <th className="px-3 py-2">{t('activity.type')}</th>
                  <th className="px-3 py-2">
                    {t('activitiesExplorer.assetAccount', { defaultValue: 'Asset / Account' })}
                  </th>
                  <th className="px-3 py-2 text-right">
                    {t('activitiesExplorer.qtyPrice', { defaultValue: 'Qty / Price' })}
                  </th>
                  <th className="px-3 py-2 text-right">{t('activity.amount')}</th>
                  <th className="px-3 py-2">
                    {t('activitiesExplorer.tagsNote', { defaultValue: 'Tags & Note' })}
                  </th>
                  <th className="px-4 py-2 text-right">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {virtualRows.topSpacerPx > 0 ? (
                  <tr
                    aria-hidden="true"
                    data-virtual-spacer="top"
                    style={{ height: `${virtualRows.topSpacerPx}px` }}
                  >
                    <td
                      colSpan={8}
                      style={{ height: `${virtualRows.topSpacerPx}px`, padding: 0, border: 0 }}
                    />
                  </tr>
                ) : null}
                {visibleItems.map((item) => {
                  const selected = selectedIds.has(item.eventId)
                  const highlighted = highlightedIdSet.has(item.eventId)
                  const amountToneColor =
                    item.isReversed
                      ? 'var(--ink-muted)'
                      : item.netCashDeltaMinor !== null && item.netCashDeltaMinor > 0
                        ? 'var(--pnl-up)'
                        : item.netCashDeltaMinor !== null && item.netCashDeltaMinor < 0
                          ? 'var(--ink-primary)'
                          : 'var(--ink-primary)'

                  return (
                    <tr
                      key={item.eventId}
                      data-testid={`activity-row-${item.eventId}`}
                      data-highlighted={highlighted ? 'true' : undefined}
                      className="fv-table-row"
                      style={{
                        opacity: item.isReversed ? 0.68 : 1,
                        backgroundColor:
                          selected || highlighted ? 'var(--accent-soft)' : undefined,
                        boxShadow: highlighted ? 'inset 3px 0 0 var(--accent)' : undefined
                      }}
                    >
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => toggleSelectRow(item.eventId)}
                          aria-label={t('activitiesExplorer.selectRow', {
                            defaultValue: 'Select activity row'
                          })}
                          className="fv-icon-btn !h-6 !w-6"
                        >
                          {selected ? (
                            <CheckSquare
                              size={14}
                              strokeWidth={1.9}
                              style={{ color: 'var(--accent)' }}
                            />
                          ) : (
                            <Square size={14} strokeWidth={1.75} />
                          )}
                        </button>
                      </td>

                      <td
                        className="px-3 py-2.5 font-mono-num whitespace-nowrap"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <div>{formatDate(locale, item.eventDate)}</div>
                        <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                          {t(`source.${item.source}`)}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <Badge tone={eventBadgeTone(item.eventType, item.isReversed)}>
                            {t(`event.${item.eventType}`)}
                          </Badge>
                          {item.isReversed ? (
                            <Badge tone="danger">{t('activity.reversed')}</Badge>
                          ) : null}
                        </div>
                      </td>

                      <td className="px-3 py-2.5">
                        {item.symbol || item.assetName ? (
                          <div className="flex items-center gap-1.5">
                            {item.assetId ? (
                              <button
                                type="button"
                                onClick={() => void openAssetReviewDrawer(item.assetId!)}
                                className="inline-flex items-center gap-1 text-left font-medium hover:underline"
                                style={{ color: 'var(--ink-primary)' }}
                              >
                                <span className="font-mono-num" style={{ color: 'var(--accent)' }}>
                                  {item.symbol ?? '--'}
                                </span>
                                <span className="max-w-[160px] truncate">
                                  {item.assetName ? ledgerText(item.assetName) : ''}
                                </span>
                                <ExternalLink size={10.5} strokeWidth={1.8} />
                              </button>
                            ) : (
                              <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                                {item.symbol ?? ''}{' '}
                                {item.assetName ? ledgerText(item.assetName) : ''}
                              </span>
                            )}
                          </div>
                        ) : null}
                        {item.accountName ? (
                          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            <MaskedValue value={ledgerText(item.accountName)} />
                          </div>
                        ) : null}
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        {item.quantityDeltaScaled !== null && item.quantityDeltaScaled !== 0 ? (
                          <div>
                            <MaskedValue value={fromScaledQty(item.quantityDeltaScaled, true)} />
                          </div>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>--</span>
                        )}
                        {item.unitPriceScaled !== null && item.unitPriceScaled > 0 ? (
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            @{' '}
                            <MaskedValue
                              value={`${item.currency} ${formatReadableUnitPrice(item.unitPriceScaled)}`}
                            />
                          </div>
                        ) : null}
                      </td>

                      <td className="px-3 py-2.5 text-right font-mono-num whitespace-nowrap">
                        <div className="font-medium" style={{ color: amountToneColor }}>
                          <MaskedValue
                            value={
                              item.grossAmountMinor !== 0
                                ? formatMoney(item.grossAmountMinor, item.currency)
                                : item.netCashDeltaMinor !== null
                                  ? formatMoney(item.netCashDeltaMinor, item.currency, {
                                      showSign: true
                                    })
                                  : '--'
                            }
                          />
                        </div>
                        {item.feeMinor > 0 || item.taxMinor > 0 ? (
                          <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                            {t('activitiesExplorer.feeTaxInline', { defaultValue: 'Fee/Tax' })}{' '}
                            <MaskedValue
                              value={formatMoney(item.feeMinor + item.taxMinor, item.currency)}
                            />
                          </div>
                        ) : null}
                      </td>

                      <td className="max-w-[260px] px-3 py-2.5">
                        {item.tags.length > 0 ? (
                          <div className="mb-1 flex flex-wrap items-center gap-1">
                            {item.tags.map((tag) => (
                              <button
                                key={tag}
                                type="button"
                                onClick={() => {
                                  setTagFilter(tag)
                                  setOffset(0)
                                }}
                                className="inline-flex items-center gap-0.5 rounded-full border px-1.5 py-[1px] text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: 'var(--bg-subtle)',
                                  borderColor: 'var(--border-hairline)',
                                  color: 'var(--ink-secondary)'
                                }}
                              >
                                <Tag size={9.5} strokeWidth={1.85} />
                                <span>{privacyBlur ? '••••' : tag}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                        <div className="truncate text-[11.5px]" style={{ color: 'var(--ink-secondary)' }}>
                          {item.note ? (
                            <MaskedValue value={ledgerText(item.note)} />
                          ) : (
                            <span style={{ color: 'var(--ink-muted)' }}>--</span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {item.canReverse && !item.isReversed ? (
                          <div className="inline-flex items-center justify-end gap-1">
                            {isEditableActivity(item) ? (
                              <button
                                type="button"
                                data-testid={`activity-edit-btn-${item.eventId}`}
                                onClick={() => openEditDialog(item)}
                                className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                                title={t('activitiesExplorer.editHint', {
                                  defaultValue:
                                    'Edit entry cleanly (reverses original and posts replacement)'
                                })}
                              >
                                <Pencil size={11.5} strokeWidth={1.8} />
                                <span>{t('activitiesExplorer.editBtn', { defaultValue: 'Edit' })}</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              data-testid={`activity-reverse-btn-${item.eventId}`}
                              onClick={() => {
                                setReverseTarget(item)
                                setReverseReason('')
                              }}
                              className="fv-btn fv-btn-ghost !h-6 !px-2 !text-[11px]"
                              title={t('activity.reverseHint')}
                            >
                              <Undo2 size={12} strokeWidth={1.75} />
                              <span>{t('activity.reverse')}</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            --
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {virtualRows.bottomSpacerPx > 0 ? (
                  <tr
                    aria-hidden="true"
                    data-virtual-spacer="bottom"
                    style={{ height: `${virtualRows.bottomSpacerPx}px` }}
                  >
                    <td
                      colSpan={8}
                      style={{ height: `${virtualRows.bottomSpacerPx}px`, padding: 0, border: 0 }}
                    />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {totalCount > PAGE_LIMIT ? (
          <div
            className="flex items-center justify-between gap-2 border-t px-4 py-2.5 text-[11.5px]"
            style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
          >
            <span className="tabular-nums" style={{ color: 'var(--ink-muted)' }}>
              {t('activitiesExplorer.rangeSummary', {
                from: pageStart,
                to: pageEnd,
                total: totalCount,
                defaultValue: 'Showing {{from}}–{{to}} of {{total}}'
              })}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!hasPrev || loadingActivities}
                onClick={() => setOffset((prev) => Math.max(0, prev - PAGE_LIMIT))}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                {t('activitiesExplorer.prevPage', { defaultValue: 'Previous' })}
              </button>
              <button
                type="button"
                disabled={!hasNext || loadingActivities}
                onClick={() => setOffset((prev) => prev + PAGE_LIMIT)}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                {t('activitiesExplorer.nextPage', { defaultValue: 'Next' })}
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {/* Inline Activity Edit Modal (Atomic REVERSAL + Replacement Entry) */}
      <Dialog
        open={editTarget !== null}
        onClose={() => {
          if (!savingEdit) {
            setEditTarget(null)
            setEditError(null)
          }
        }}
        title={t('activitiesExplorer.editDialogTitle', {
          defaultValue: 'Edit Ledger Activity'
        })}
        description={t('activitiesExplorer.editDialogDesc', {
          defaultValue: 'Update date, quantity, price, fees, or note without losing audit history.'
        })}
        widthClass="max-w-[500px]"
        footer={
          <>
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => {
                setEditTarget(null)
                setEditError(null)
              }}
              className="fv-btn"
            >
              {t('cancel')}
            </button>
            <button
              type="submit"
              form="activity-edit-form"
              data-testid="activity-edit-save-btn"
              disabled={savingEdit}
              className="fv-btn fv-btn-primary"
            >
              <span>
                {savingEdit
                  ? t('saving')
                  : t('activitiesExplorer.editSaveBtn', { defaultValue: 'Save Changes' })}
              </span>
            </button>
          </>
        }
      >
        {editTarget ? (
          <form
            id="activity-edit-form"
            data-testid="activity-edit-dialog"
            onSubmit={(e) => void handleConfirmEdit(e)}
            className="flex flex-col gap-3.5"
          >
            {/* Target Context Strip */}
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone={eventBadgeTone(editTarget.eventType, false)}>
                  {t(`event.${editTarget.eventType}`)}
                </Badge>
                <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                  {editTarget.symbol ? (
                    <span className="font-mono-num" style={{ color: 'var(--accent)' }}>
                      {editTarget.symbol}
                    </span>
                  ) : null}
                  {editTarget.assetName ? ` ${ledgerText(editTarget.assetName)}` : ''}
                </span>
              </div>
              <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {editTarget.accountName ? (
                  <MaskedValue value={ledgerText(editTarget.accountName)} />
                ) : null}
                <Badge tone="neutral">{editTarget.currency}</Badge>
              </div>
            </div>

            {editError ? (
              <div
                role="alert"
                data-testid="activity-edit-error"
                className="rounded-[6px] border px-3 py-2 text-[12px]"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)'
                }}
              >
                {editError}
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="activity-edit-date"
                  className="text-[12px] font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  {t('activity.date')}
                </label>
                <input
                  id="activity-edit-date"
                  data-testid="activity-edit-date-input"
                  type="date"
                  required
                  value={editDate}
                  onChange={(e) => setEditDate(e.target.value)}
                  className="fv-input tabular-nums"
                />
              </div>

              {activityUsesQuantityPrice(editTarget) ? (
                <MaskedNumberInput
                  id="activity-edit-qty"
                  name="quantity"
                  label={t('activity.qty')}
                  value={editQty}
                  onChange={(next) => {
                    setEditQty(next)
                    recomputeAmountFromQtyPrice(next, editUnitPrice, editTarget)
                  }}
                />
              ) : (
                <MaskedNumberInput
                  id="activity-edit-amount"
                  name="amount"
                  label={t('activitiesExplorer.editAmountLabel', { defaultValue: 'Amount' })}
                  prefix={editTarget.currency}
                  value={editAmount}
                  onChange={setEditAmount}
                />
              )}

              {activityUsesQuantityPrice(editTarget) ? (
                <>
                  <MaskedNumberInput
                    id="activity-edit-price"
                    name="unitPrice"
                    label={t('activitiesExplorer.editUnitPriceLabel', {
                      defaultValue: 'Unit Price'
                    })}
                    prefix={editTarget.currency}
                    value={editUnitPrice}
                    onChange={(next) => {
                      setEditUnitPrice(next)
                      recomputeAmountFromQtyPrice(editQty, next, editTarget)
                    }}
                  />
                  <MaskedNumberInput
                    id="activity-edit-amount"
                    name="amount"
                    label={t('activitiesExplorer.editAmountLabel', { defaultValue: 'Amount' })}
                    prefix={editTarget.currency}
                    value={editAmount}
                    onChange={setEditAmount}
                  />
                </>
              ) : null}

              <MaskedNumberInput
                id="activity-edit-fee"
                name="fee"
                label={t('activitiesExplorer.editFeeLabel', { defaultValue: 'Fee' })}
                prefix={editTarget.currency}
                value={editFee}
                onChange={setEditFee}
              />

              <MaskedNumberInput
                id="activity-edit-tax"
                name="tax"
                label={t('activitiesExplorer.editTaxLabel', { defaultValue: 'Tax' })}
                prefix={editTarget.currency}
                value={editTax}
                onChange={setEditTax}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="activity-edit-note"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('activity.note')}
              </label>
              <input
                id="activity-edit-note"
                data-testid="activity-edit-note-input"
                type={privacyBlur ? 'password' : 'text'}
                autoComplete="off"
                value={editNote}
                onChange={(e) => setEditNote(e.target.value)}
                placeholder={
                  privacyBlur
                    ? '••••••'
                    : t('activitiesExplorer.editNotePlaceholder', {
                        defaultValue: 'Optional note or thesis memo'
                      })
                }
                className="fv-input"
              />
            </div>

            {/* Reassuring 1-line Double-Entry Audit Trail Note */}
            <div
              data-testid="activity-edit-audit-note"
              className="flex items-start gap-2 rounded-[6px] border px-3 py-2 text-[11.5px] leading-relaxed"
              style={{
                backgroundColor: 'var(--status-ok-soft)',
                borderColor: 'var(--status-ok-border)',
                color: 'var(--ink-secondary)'
              }}
            >
              <ShieldCheck
                size={14}
                strokeWidth={1.9}
                className="mt-0.5 shrink-0"
                style={{ color: 'var(--status-ok)' }}
              />
              <span>
                {t('activitiesExplorer.editAuditNote', {
                  defaultValue:
                    'Saving automatically reverses the original entry and posts a new record, preserving 100% of the double-entry audit trail.'
                })}
              </span>
            </div>
          </form>
        ) : null}
      </Dialog>

      {/* Safe Reversal Confirmation Dialog */}
      <Dialog
        open={reverseTarget !== null}
        onClose={() => {
          if (!reversing) setReverseTarget(null)
        }}
        title={t('activitiesExplorer.reverseDialogTitle', {
          defaultValue: 'Confirm Ledger Reversal'
        })}
        description={t('activitiesExplorer.reverseDialogDesc', {
          defaultValue:
            'This posts an immutable offsetting REVERSAL entry and restores affected position and cash balances without erasing audit history.'
        })}
        widthClass="max-w-[460px]"
        footer={
          <>
            <button
              type="button"
              disabled={reversing}
              onClick={() => setReverseTarget(null)}
              className="fv-btn"
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              data-testid="activity-reverse-confirm-btn"
              disabled={reversing}
              onClick={() => void handleConfirmReverse()}
              className="fv-btn fv-btn-danger"
            >
              <Undo2 size={13} strokeWidth={1.85} />
              <span>{reversing ? t('activity.reversing') : t('activity.reverse')}</span>
            </button>
          </>
        }
      >
        {reverseTarget ? (
          <div className="flex flex-col gap-3">
            <div
              className="flex flex-col gap-1.5 rounded-[8px] border p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <Badge tone="warn">{t(`event.${reverseTarget.eventType}`)}</Badge>
                <span className="font-mono-num text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {formatDate(locale, reverseTarget.eventDate)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--ink-secondary)' }}>
                  {reverseTarget.symbol ?? ''}{' '}
                  {reverseTarget.assetName ? ledgerText(reverseTarget.assetName) : ''}
                  {reverseTarget.accountName ? (
                    <>
                      {' · '}
                      <MaskedValue value={ledgerText(reverseTarget.accountName)} />
                    </>
                  ) : null}
                </span>
                <span className="font-mono-num font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  <MaskedValue
                    value={
                      reverseTarget.grossAmountMinor !== 0
                        ? formatMoney(reverseTarget.grossAmountMinor, reverseTarget.currency)
                        : reverseTarget.netCashDeltaMinor !== null
                          ? formatMoney(reverseTarget.netCashDeltaMinor, reverseTarget.currency, {
                              showSign: true
                            })
                          : '--'
                    }
                  />
                </span>
              </div>
            </div>

            {/* Pre-Reversal Share & Cash Impact Preview (Round 6) */}
            <div
              data-testid="activity-reverse-impact-preview"
              className="flex flex-col gap-1 rounded-[8px] border px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="font-semibold" style={{ color: 'var(--status-warn)' }}>
                {t('v1:r6.activities.reverseImpactTitle')}
              </div>
              <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
                {reverseTarget.quantityDeltaScaled !== null && reverseTarget.quantityDeltaScaled !== 0 ? (
                  <span>
                    {t('v1:r6.activities.reverseImpactShares')}:{' '}
                    <MaskedValue
                      value={`${reverseTarget.quantityDeltaScaled > 0 ? '-' : '+'}${fromScaledQty(
                        Math.abs(reverseTarget.quantityDeltaScaled),
                        true
                      )}`}
                    />
                  </span>
                ) : null}
                {reverseTarget.netCashDeltaMinor !== null && reverseTarget.netCashDeltaMinor !== 0 ? (
                  <span>
                    {t('v1:r6.activities.reverseImpactCash')}:{' '}
                    <MaskedValue
                      value={formatMoney(-reverseTarget.netCashDeltaMinor, reverseTarget.currency, {
                        showSign: true
                      })}
                    />
                  </span>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label
                htmlFor="activity-reverse-reason"
                className="text-[12px] font-medium"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {t('activitiesExplorer.reverseReasonLabel', {
                  defaultValue: 'Reversal reason (optional)'
                })}
              </label>
              <input
                id="activity-reverse-reason"
                type="text"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder={t('activitiesExplorer.reverseReasonPlaceholder', {
                  defaultValue: 'e.g. Duplicate import entry or wrong price'
                })}
                className="fv-input"
              />
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  )
}
