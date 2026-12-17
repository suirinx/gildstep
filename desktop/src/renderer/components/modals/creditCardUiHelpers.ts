import type {
  CardStatementRecord,
  CreditCardRecord,
  StatementRemainingInfo
} from '@shared/types/domain'
import { computeNextCardCycleDates, type NextCardCycleDates } from '@shared/engine/obligations'

export interface CreditCardDueReminderItem {
  card: CreditCardRecord
  cycle: NextCardCycleDates
  usedMinor: number
  availableMinor: number
  utilizationPct: number
  hasOverdueStatement: boolean
  isCyclePaid: boolean
  isDueWithinWindow: boolean
  maxRemindDay: number
}

export const CC_DUE_DISMISSED_STORAGE_KEY = 'gildstep.ccDueDismissedKeys.v1'
export const CC_DUE_DISMISSED_EVENT = 'gildstep:cc-due-dismissed-changed'
const MAX_STORED_DISMISSED_KEYS = 90

export function buildCardDueDismissKey(cardId: string, dueDate: string): string {
  return `cc_due_dismissed:${cardId}:${dueDate}`
}

function resolveDefaultStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      const candidate = (globalThis as unknown as { localStorage?: Storage }).localStorage
      if (candidate && typeof candidate.getItem === 'function') {
        return candidate
      }
    }
  } catch {
    // Ignore sandbox/SSR storage errors
  }
  return null
}

export function loadDismissedCardDueKeys(
  storage: Pick<Storage, 'getItem'> | null = resolveDefaultStorage()
): Set<string> {
  if (!storage) return new Set<string>()
  try {
    const raw = storage.getItem(CC_DUE_DISMISSED_STORAGE_KEY)
    if (!raw) return new Set<string>()
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return new Set<string>()
    return new Set(parsed.filter((k): k is string => typeof k === 'string' && k.startsWith('cc_due_dismissed:')))
  } catch {
    return new Set<string>()
  }
}

export function persistDismissedCardDueKeys(
  keysToAdd: readonly string[],
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = resolveDefaultStorage()
): Set<string> {
  const existing = Array.from(loadDismissedCardDueKeys(storage))
  const merged = Array.from(
    new Set([
      ...existing,
      ...keysToAdd.filter((k) => typeof k === 'string' && k.startsWith('cc_due_dismissed:'))
    ])
  ).slice(-MAX_STORED_DISMISSED_KEYS)

  if (storage) {
    try {
      storage.setItem(CC_DUE_DISMISSED_STORAGE_KEY, JSON.stringify(merged))
    } catch {
      // Ignore quota/sandbox errors gracefully
    }
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent(CC_DUE_DISMISSED_EVENT))
    }
  } catch {
    // Ignore SSR environments without CustomEvent
  }
  return new Set(merged)
}

export function filterVisibleDueReminderItems(
  items: readonly CreditCardDueReminderItem[],
  dismissedKeys: ReadonlySet<string>
): CreditCardDueReminderItem[] {
  return items.filter(
    (item) => !dismissedKeys.has(buildCardDueDismissKey(item.card.id, item.cycle.dueDate))
  )
}

export function parseCardRemindDaysList(remindDaysJson: string | null | undefined): number[] {
  if (!remindDaysJson) return [3, 1, 0]
  try {
    const parsed = JSON.parse(remindDaysJson) as unknown
    if (Array.isArray(parsed)) {
      const nums = parsed.filter(
        (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 30
      )
      if (nums.length > 0) return Array.from(new Set(nums)).sort((a, b) => b - a)
    }
  } catch {
    // Fallback below
  }
  return [3, 1, 0]
}

export function computeCardDueReminderItems(params: {
  cards: readonly CreditCardRecord[]
  statements: readonly CardStatementRecord[]
  statementsRemaining: readonly StatementRemainingInfo[]
  todayIso: string
}): CreditCardDueReminderItem[] {
  const { cards, statements, statementsRemaining, todayIso } = params

  return cards
    .filter((card) => card.active)
    .map((card) => {
      const cycle = computeNextCardCycleDates(card, todayIso)
      const remindDays = parseCardRemindDaysList(card.remindDaysJson)
      const maxRemindDay = remindDays.length > 0 ? Math.max(...remindDays) : 3

      const remRows = statementsRemaining.filter((st) => st.cardId === card.id)
      const rawRows = statements.filter((st) => st.cardId === card.id)

      const usedMinor =
        remRows.length > 0
          ? remRows.reduce((sum, st) => sum + Math.max(0, st.remainingMinor), 0)
          : rawRows
              .filter((st) => st.status !== 'paid')
              .reduce(
                (sum, st) =>
                  sum +
                  Math.max(
                    0,
                    st.priorBalanceCarriedMinor +
                      st.newChargesMinor +
                      st.adjustmentsMinor +
                      st.unbilledAmountMinor
                  ),
                0
              )

      const availableMinor = Math.max(0, card.creditLimitMinor - usedMinor)
      const utilizationPct =
        card.creditLimitMinor > 0
          ? Math.min(100, Math.round((usedMinor / card.creditLimitMinor) * 100))
          : 0

      const hasOverdueStatement =
        remRows.some((st) => st.isOverdue && st.remainingMinor > 0) ||
        rawRows.some((st) => st.status === 'overdue')

      const matchingRem = remRows.find(
        (st) => st.cycleKey === cycle.cycleKey || st.dueDate === cycle.dueDate
      )
      const matchingRaw = rawRows.find(
        (st) => st.cycleKey === cycle.cycleKey || st.dueDate === cycle.dueDate
      )
      const isCyclePaid =
        (matchingRem !== undefined && matchingRem.remainingMinor <= 0) ||
        (matchingRem === undefined && matchingRaw?.status === 'paid')

      const isDueWithinWindow =
        !isCyclePaid &&
        cycle.daysUntilDue >= 0 &&
        (remindDays.includes(cycle.daysUntilDue) || cycle.daysUntilDue <= maxRemindDay)

      return {
        card,
        cycle,
        usedMinor,
        availableMinor,
        utilizationPct,
        hasOverdueStatement,
        isCyclePaid,
        isDueWithinWindow,
        maxRemindDay
      }
    })
    .sort((a, b) => {
      if (a.hasOverdueStatement !== b.hasOverdueStatement) {
        return a.hasOverdueStatement ? -1 : 1
      }
      return a.cycle.daysUntilDue - b.cycle.daysUntilDue
    })
}
