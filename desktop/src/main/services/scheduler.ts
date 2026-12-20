import type {
  CardStatementRecord,
  CreditCardRecord,
  DbHealthState,
  Market,
  ObligationInstanceRecord,
  RecurringObligationRecord,
  StatementRemainingInfo,
  WriteGateState
} from '../../shared/types/domain'
import { computeNextCardCycleDates, diffDaysIso } from '../../shared/engine/obligations'
import type { PrivacyNotifier, SafeNotificationCategory } from './notifier'

export interface SchedulerGuardView {
  getDbHealth: () => DbHealthState
  getWriteGate: () => WriteGateState
  isLocked: () => boolean
  runWrite?: <T>(fn: () => Promise<T> | T) => Promise<T>
}

export interface DueReminderCandidate {
  targetKey: string
  triggerKey: string
  category: SafeNotificationCategory
}

export interface ObligationReminderScanInput {
  cards: readonly CreditCardRecord[]
  statementsWithRemaining: readonly StatementRemainingInfo[]
  recurringObligations: readonly RecurringObligationRecord[]
  obligationInstances: readonly ObligationInstanceRecord[]
  nowIso: string
  defaultTimeZone?: string
  /** When false, suppress ALL credit card statement & cycle reminders (default true). */
  creditCardFeatureEnabled?: boolean
  /** When false, suppress ALL credit card statement & cycle reminders (default true). */
  creditCardRemindersEnabled?: boolean
}

function getLocalDateAndHhmmInTimezone(
  nowDate: Date,
  timeZone: string
): { isoDate: string; hhmm: string } {
  const formatWithTz = (tz: string): { isoDate: string; hhmm: string } => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(nowDate)

    const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
    const month = parts.find((p) => p.type === 'month')?.value ?? '01'
    const day = parts.find((p) => p.type === 'day')?.value ?? '01'
    const rawHour = parts.find((p) => p.type === 'hour')?.value ?? '00'
    const hour = rawHour === '24' ? '00' : rawHour.padStart(2, '0')
    const minute = (parts.find((p) => p.type === 'minute')?.value ?? '00').padStart(2, '0')
    return {
      isoDate: `${year}-${month}-${day}`,
      hhmm: `${hour}:${minute}`
    }
  }

  try {
    return formatWithTz(timeZone)
  } catch {
    return formatWithTz('Asia/Shanghai')
  }
}

function parseRemindDaysJson(rawJson: string): number[] {
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
      )
    }
  } catch {
    // Fallback
  }
  return [3, 1, 0]
}

/**
 * Evaluates due & overdue credit card statements, card-level upcoming cycle due dates (even when
 * no manual statement row has been created yet), and recurring obligation instances — strictly
 * honoring each card's `calendarTz` and `remindTimeHhmm` (Invariant:).
 * Only dispatches reminders once local clock reaches `remindTimeHhmm`, preventing early morning
 * launches from burning the daily deduplication key ahead of schedule.
 */
export function scanDueObligationRemindersPure(
  input: ObligationReminderScanInput
): DueReminderCandidate[] {
  const nowDate = new Date(input.nowIso)
  if (Number.isNaN(nowDate.getTime())) return []

  const defaultTz = input.defaultTimeZone ?? 'Asia/Shanghai'
  const candidates: DueReminderCandidate[] = []

  const creditCardRemindersActive =
    input.creditCardFeatureEnabled !== false && input.creditCardRemindersEnabled !== false

  if (creditCardRemindersActive) {
    const cardsById = new Map(input.cards.map((c) => [c.id, c]))
    // Track statements that already cover a card's due date or billing cycle (whether unpaid and
    // evaluated below, or already paid/settled) so card-level reminders NEVER double-notify and
    // NEVER nag after payment.
    const coveredCardDueKeys = new Set<string>()
    const coveredCardCycleKeys = new Set<string>()

    for (const st of input.statementsWithRemaining) {
      if (st.remainingMinor > 0 || st.status === 'paid' || st.status === 'billed') {
        coveredCardDueKeys.add(`${st.cardId}\u0000${st.dueDate}`)
        coveredCardCycleKeys.add(`${st.cardId}\u0000${st.cycleKey}`)
      }
      if (st.remainingMinor <= 0) continue
      const card = cardsById.get(st.cardId)
      if (!card || !card.active) continue

      const tz = card.calendarTz || defaultTz
      const { isoDate: cardTodayIso, hhmm: cardNowHhmm } = getLocalDateAndHhmmInTimezone(
        nowDate,
        tz
      )
      const remindTime = card.remindTimeHhmm || '09:00'
      if (cardNowHhmm < remindTime) {
        // Not yet reached configured reminder clock time in card's timezone — do NOT fire or consume dedupe key
        continue
      }

      const daysUntilDue = diffDaysIso(cardTodayIso, st.dueDate)
      if (daysUntilDue < 0) {
        candidates.push({
          targetKey: `card_statement:${st.statementId}`,
          triggerKey: `${cardTodayIso}:overdue`,
          category: 'obligation_overdue'
        })
        continue
      }

      const remindDays = parseRemindDaysJson(card.remindDaysJson)
      if (remindDays.includes(daysUntilDue)) {
        candidates.push({
          targetKey: `card_statement:${st.statementId}`,
          triggerKey: `${st.dueDate}:T-${daysUntilDue}`,
          category: 'obligation_due'
        })
      }
    }

    // Card-level due-date reminders for every active credit card whose upcoming cycle is not already
    // covered by a statement row (unpaid or paid).
    for (const card of input.cards) {
      if (!card.active) continue
      if (
        !Number.isInteger(card.statementDay) ||
        card.statementDay < 1 ||
        card.statementDay > 31 ||
        !Number.isInteger(card.dueDayValue) ||
        card.dueDayValue < 1
      ) {
        continue
      }

      const tz = card.calendarTz || defaultTz
      const { isoDate: cardTodayIso, hhmm: cardNowHhmm } = getLocalDateAndHhmmInTimezone(
        nowDate,
        tz
      )
      const remindTime = card.remindTimeHhmm || '09:00'
      if (cardNowHhmm < remindTime) {
        continue
      }

      const nextCycle = computeNextCardCycleDates(card, cardTodayIso)
      if (
        coveredCardDueKeys.has(`${card.id}\u0000${nextCycle.dueDate}`) ||
        coveredCardCycleKeys.has(`${card.id}\u0000${nextCycle.cycleKey}`)
      ) {
        continue
      }

      const remindDays = parseRemindDaysJson(card.remindDaysJson)
      if (remindDays.includes(nextCycle.daysUntilDue)) {
        candidates.push({
          targetKey: `card_cycle:${card.id}:${nextCycle.cycleKey}`,
          triggerKey: `${nextCycle.dueDate}:T-${nextCycle.daysUntilDue}`,
          category: 'obligation_due'
        })
      }
    }
  }

  const { isoDate: defaultTodayIso, hhmm: defaultNowHhmm } = getLocalDateAndHhmmInTimezone(
    nowDate,
    defaultTz
  )
  const recurringById = new Map(input.recurringObligations.map((r) => [r.id, r]))
  for (const inst of input.obligationInstances) {
    if (inst.status === 'paid' || inst.status === 'skipped') continue
    const rule = recurringById.get(inst.obligationId)
    if (!rule || !rule.active) continue

    const remindTime = rule.remindTimeHhmm || '09:00'
    if (defaultNowHhmm < remindTime) {
      continue
    }

    const daysUntilDue = diffDaysIso(defaultTodayIso, inst.dueDate)
    if (daysUntilDue < 0) {
      candidates.push({
        targetKey: `obligation_instance:${inst.id}`,
        triggerKey: `${defaultTodayIso}:overdue`,
        category: 'obligation_overdue'
      })
      continue
    }

    const remindDays = parseRemindDaysJson(rule.remindDaysJson)
    if (remindDays.includes(daysUntilDue)) {
      candidates.push({
        targetKey: `obligation_instance:${inst.id}`,
        triggerKey: `${inst.dueDate}:T-${daysUntilDue}`,
        category: 'obligation_due'
      })
    }
  }

  return candidates
}

// Re-export unused type marker cleanly for callers
export type _CardStatementTypeAnchor = CardStatementRecord

export interface ReminderDedupeStore {
  hasDispatched: (targetKey: string, triggerKey: string) => Promise<boolean> | boolean
  recordDispatched: (
    targetKey: string,
    triggerKey: string,
    channel: 'os_notification' | 'in_app',
    dispatchedAtIso: string
  ) => Promise<void> | void
}

export class InMemoryReminderDedupeStore implements ReminderDedupeStore {
  private readonly keys = new Set<string>()

  private static makeKey(targetKey: string, triggerKey: string): string {
    return `${targetKey}\u0000${triggerKey}`
  }

  public hasDispatched(targetKey: string, triggerKey: string): boolean {
    return this.keys.has(InMemoryReminderDedupeStore.makeKey(targetKey, triggerKey))
  }

  public recordDispatched(
    targetKey: string,
    triggerKey: string,
    _channel: 'os_notification' | 'in_app',
    _dispatchedAtIso: string
  ): void {
    this.keys.add(InMemoryReminderDedupeStore.makeKey(targetKey, triggerKey))
  }
}

function getLocalWeekdayAndMinutesInTimezone(
  nowDate: Date,
  timeZone: string
): { weekday: number; minutesOfDay: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(nowDate)
    const wdStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
    const wdMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6
    }
    const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0')
    const hour = rawHour === 24 ? 0 : rawHour
    const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0')
    return {
      weekday: wdMap[wdStr] ?? 1,
      minutesOfDay: hour * 60 + minute
    }
  } catch {
    return { weekday: 1, minutesOfDay: 600 }
  }
}

/**
 * A16: Adaptive market-hours detector covering CN, HK, US (incl. extended), JP, KR,
 * 24/7 CRYPTO & GOLD_INTL, SGE GOLD_CN, and evening CN_OTC_FUND NAV window (20:00–23:30 Asia/Shanghai).
 * When `trackedMarkets` is provided, evaluates only the tracked markets; when omitted, checks
 * traditional exchange sessions plus the weekday evening CN_OTC_FUND NAV window (pausing on weekends).
 */
export function isAnyTrackedMarketOpen(
  nowDate: Date = new Date(),
  trackedMarkets?: Iterable<Market> | null
): boolean {
  const markets = trackedMarkets ? new Set<Market>(trackedMarkets) : null
  const hasFilter = markets !== null && markets.size > 0

  if (hasFilter && (markets.has('CRYPTO') || markets.has('GOLD_INTL'))) {
    return true
  }

  const cn = getLocalWeekdayAndMinutesInTimezone(nowDate, 'Asia/Shanghai')
  const isCnEquityOpen =
    cn.weekday >= 1 && cn.weekday <= 5 && cn.minutesOfDay >= 9 * 60 + 20 && cn.minutesOfDay <= 15 * 60 + 10
  const isCnOtcNavWindow =
    cn.weekday >= 1 && cn.weekday <= 5 && cn.minutesOfDay >= 20 * 60 && cn.minutesOfDay <= 23 * 60 + 30
  const isGoldCnOpen =
    (cn.weekday >= 1 &&
      cn.weekday <= 5 &&
      ((cn.minutesOfDay >= 8 * 60 + 55 && cn.minutesOfDay <= 15 * 60 + 35) ||
        cn.minutesOfDay >= 19 * 60 + 55 ||
        cn.minutesOfDay <= 2 * 60 + 35)) ||
    (cn.weekday === 6 && cn.minutesOfDay <= 2 * 60 + 35)

  if (!hasFilter) {
    if (isCnEquityOpen || isCnOtcNavWindow) return true
  } else {
    if ((markets.has('CN_A') || markets.has('CN_ETF')) && isCnEquityOpen) return true
    if (markets.has('CN_OTC_FUND') && isCnOtcNavWindow) return true
    if (markets.has('GOLD_CN') && isGoldCnOpen) return true
  }

  if (!hasFilter || markets.has('HK')) {
    const hk = getLocalWeekdayAndMinutesInTimezone(nowDate, 'Asia/Hong_Kong')
    if (hk.weekday >= 1 && hk.weekday <= 5 && hk.minutesOfDay >= 9 * 60 + 20 && hk.minutesOfDay <= 16 * 60 + 15) {
      return true
    }
  }

  if (!hasFilter || markets.has('JP')) {
    const jp = getLocalWeekdayAndMinutesInTimezone(nowDate, 'Asia/Tokyo')
    if (jp.weekday >= 1 && jp.weekday <= 5 && jp.minutesOfDay >= 8 * 60 + 55 && jp.minutesOfDay <= 15 * 60 + 35) {
      return true
    }
  }

  if (!hasFilter || markets.has('KR')) {
    const kr = getLocalWeekdayAndMinutesInTimezone(nowDate, 'Asia/Seoul')
    if (kr.weekday >= 1 && kr.weekday <= 5 && kr.minutesOfDay >= 8 * 60 + 55 && kr.minutesOfDay <= 15 * 60 + 35) {
      return true
    }
  }

  if (!hasFilter || markets.has('US')) {
    const us = getLocalWeekdayAndMinutesInTimezone(nowDate, 'America/New_York')
    if (us.weekday >= 1 && us.weekday <= 5 && us.minutesOfDay >= 4 * 60 && us.minutesOfDay <= 20 * 60) {
      return true
    }
  }

  return false
}

export interface BackgroundSchedulerOptions {
  guard: SchedulerGuardView
  notifier: PrivacyNotifier
  dedupeStore: ReminderDedupeStore
  onRefreshQuotes: () => Promise<void>
  onScanDueReminders: (nowIso: string) => Promise<DueReminderCandidate[]>
  onEvaluateAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  onEnsureDailySnapshot?: (nowIso: string) => Promise<void> | void
  /**
   * Optional weekday market-close desktop reminder check (v0.7).
   * STRICTLY notification-only (NEVER runs local agent CLI automatically) and only fires when unlocked.
   */
  onCheckMarketCloseReminder?: (
    nowIso: string
  ) => Promise<DueReminderCandidate | null> | DueReminderCandidate | null
  /** Round 5: Optional network gate (returns false when offline / proxy outage / user disabled network). */
  isNetworkAllowed?: () => boolean
  /** Round 5: Optional quiet-hours provider suppressing non-urgent OS notifications during local quiet window. */
  getQuietHours?: () => { startHhMm?: string | null; endHhMm?: string | null; timeZone?: string } | null
  /** Round 7.2b: Optional credit card toggle provider suppressing `card_statement:*` & `card_cycle:*` reminders when disabled. */
  getCreditCardReminderSettings?: () => {
    creditCardFeatureEnabled?: boolean
    creditCardRemindersEnabled?: boolean
  } | null
  /** Round 5: Background QDII Quota change alert scan (strictly via MarketIntelPolicy). */
  onEvaluateQdiiQuotaAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  /** Round 5: Background 52W / Peak Drawdown Hysteresis alert evaluation. */
  onEvaluateDrawdownAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  /** Round 5: Background subscribed Disclosure updates -> disclosure_inbox_items check. */
  onCheckDisclosureUpdates?: (nowIso: string) => Promise<DueReminderCandidate[]>
  /** Round 5: Background Morning Portfolio Daily Brief generator (privacy-safe OS notification). */
  onGenerateMorningDailyBrief?: (
    nowIso: string
  ) => Promise<DueReminderCandidate | null> | DueReminderCandidate | null
  quoteIntervalMinutes?: number
  /** A16: Optional sub-minute quote polling interval in seconds (15..3600) for adaptive market-hours polling */
  quoteIntervalSeconds?: number
  /** A16: Optional visibility check so polling pauses automatically while minimized/hidden */
  isWindowVisible?: () => boolean
  /** A16: Optional market-hours check so polling pauses automatically while all tracked markets are closed */
  isAnyMarketOpen?: (now: Date) => boolean
  reminderIntervalMinutes?: number
  nowProvider?: () => number
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
}

export interface SchedulerTickResult {
  skipped: boolean
  reason?:
    | 'paused'
    | 'locked'
    | 'db_unhealthy'
    | 'write_gate_closed'
    | 'already_running'
    | 'window_hidden'
    | 'markets_closed'
  dispatchedCount?: number
}

/**
 * Periodic quote refresh & due-bill / alert catch-up scheduler (Spec §4.3, §5.1, §5.2).
 * - Deduplicates dispatches by `(targetKey, triggerKey)` across app restarts & sleep wakeups.
 * - Automatically pauses/skips whenever `dbHealth !== 'healthy'`, `writeGate !== 'open'`, or explicitly paused (e.g., proxy switch).
 */
export class BackgroundScheduler {
  private readonly guard: SchedulerGuardView
  private readonly notifier: PrivacyNotifier
  private readonly dedupeStore: ReminderDedupeStore
  private readonly onRefreshQuotes: () => Promise<void>
  private readonly onScanDueReminders: (nowIso: string) => Promise<DueReminderCandidate[]>
  private readonly onEvaluateAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  private readonly onEnsureDailySnapshot?: (nowIso: string) => Promise<void> | void
  private readonly onCheckMarketCloseReminder?: (
    nowIso: string
  ) => Promise<DueReminderCandidate | null> | DueReminderCandidate | null
  private readonly isNetworkAllowed?: () => boolean
  private readonly getQuietHours?: () => { startHhMm?: string | null; endHhMm?: string | null; timeZone?: string } | null
  private readonly getCreditCardReminderSettings?: () => {
    creditCardFeatureEnabled?: boolean
    creditCardRemindersEnabled?: boolean
  } | null
  private readonly onEvaluateQdiiQuotaAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  private readonly onEvaluateDrawdownAlerts?: (nowIso: string) => Promise<DueReminderCandidate[]>
  private readonly onCheckDisclosureUpdates?: (nowIso: string) => Promise<DueReminderCandidate[]>
  private readonly onGenerateMorningDailyBrief?: (
    nowIso: string
  ) => Promise<DueReminderCandidate | null> | DueReminderCandidate | null
  private readonly nowProvider: () => number
  private readonly setIntervalFn: typeof setInterval
  private readonly clearIntervalFn: typeof clearInterval

  private readonly isWindowVisible?: () => boolean
  private readonly isAnyMarketOpen?: (now: Date) => boolean

  private quoteIntervalMs: number
  private readonly reminderIntervalMinutes: number
  private quoteTimer: ReturnType<typeof setInterval> | null = null
  private reminderTimer: ReturnType<typeof setInterval> | null = null
  private started = false
  private paused = false
  private quoteTickInFlight = false
  private reminderScanInFlight = false

  constructor(options: BackgroundSchedulerOptions) {
    this.guard = options.guard
    this.notifier = options.notifier
    this.dedupeStore = options.dedupeStore
    this.onRefreshQuotes = options.onRefreshQuotes
    this.onScanDueReminders = options.onScanDueReminders
    this.onEvaluateAlerts = options.onEvaluateAlerts
    this.onEnsureDailySnapshot = options.onEnsureDailySnapshot
    this.onCheckMarketCloseReminder = options.onCheckMarketCloseReminder
    this.isNetworkAllowed = options.isNetworkAllowed
    this.getQuietHours = options.getQuietHours
    this.getCreditCardReminderSettings = options.getCreditCardReminderSettings
    this.onEvaluateQdiiQuotaAlerts = options.onEvaluateQdiiQuotaAlerts
    this.onEvaluateDrawdownAlerts = options.onEvaluateDrawdownAlerts
    this.onCheckDisclosureUpdates = options.onCheckDisclosureUpdates
    this.onGenerateMorningDailyBrief = options.onGenerateMorningDailyBrief
    this.isWindowVisible = options.isWindowVisible
    this.isAnyMarketOpen = options.isAnyMarketOpen
    this.quoteIntervalMs =
      typeof options.quoteIntervalSeconds === 'number' && Number.isFinite(options.quoteIntervalSeconds)
        ? Math.max(15, Math.min(3600, Math.floor(options.quoteIntervalSeconds))) * 1_000
        : Math.max(1, options.quoteIntervalMinutes ?? 5) * 60_000
    this.reminderIntervalMinutes = Math.max(1, options.reminderIntervalMinutes ?? 15)
    this.nowProvider = options.nowProvider ?? (() => Date.now())
    this.setIntervalFn = options.setIntervalFn ?? setInterval
    this.clearIntervalFn = options.clearIntervalFn ?? clearInterval
  }

  public isPaused(): boolean {
    return this.paused
  }

  public pause(): void {
    this.paused = true
  }

  public resume(): void {
    this.paused = false
  }

  public start(): void {
    if (this.started) return
    this.started = true
    this.scheduleTimers()
  }

  public stop(): void {
    this.started = false
    if (this.quoteTimer !== null) {
      this.clearIntervalFn(this.quoteTimer)
      this.quoteTimer = null
    }
    if (this.reminderTimer !== null) {
      this.clearIntervalFn(this.reminderTimer)
      this.reminderTimer = null
    }
  }

  public updateQuoteInterval(minutes: number): void {
    const normalizedMs = Math.max(1, Math.min(1440, Math.floor(minutes))) * 60_000
    this.applyQuoteIntervalMs(normalizedMs)
  }

  public updateQuoteIntervalSeconds(seconds: number): void {
    const normalizedMs = Math.max(15, Math.min(3600, Math.floor(seconds))) * 1_000
    this.applyQuoteIntervalMs(normalizedMs)
  }

  private applyQuoteIntervalMs(nextMs: number): void {
    if (nextMs === this.quoteIntervalMs) return
    this.quoteIntervalMs = nextMs
    if (this.started) {
      if (this.quoteTimer !== null) {
        this.clearIntervalFn(this.quoteTimer)
        this.quoteTimer = null
      }
      this.quoteTimer = this.setIntervalFn(() => {
        void this.runQuoteRefreshTick()
      }, this.quoteIntervalMs)
    }
  }

  private scheduleTimers(): void {
    this.quoteTimer = this.setIntervalFn(() => {
      void this.runQuoteRefreshTick()
    }, this.quoteIntervalMs)

    this.reminderTimer = this.setIntervalFn(() => {
      void this.runCatchUpScan()
    }, this.reminderIntervalMinutes * 60_000)
  }

  private checkRunnable(): SchedulerTickResult | null {
    if (this.paused) {
      return { skipped: true, reason: 'paused' }
    }
    if (this.guard.getDbHealth() !== 'healthy') {
      return { skipped: true, reason: 'db_unhealthy' }
    }
    if (this.guard.getWriteGate() !== 'open') {
      return { skipped: true, reason: 'write_gate_closed' }
    }
    return null
  }

  public async runQuoteRefreshTick(): Promise<SchedulerTickResult> {
    const blocked = this.checkRunnable()
    if (blocked) return blocked
    if (this.guard.isLocked()) {
      return { skipped: true, reason: 'locked' }
    }
    if (this.isWindowVisible && !this.isWindowVisible()) {
      return { skipped: true, reason: 'window_hidden' }
    }
    if (this.isAnyMarketOpen && !this.isAnyMarketOpen(new Date(this.nowProvider()))) {
      return { skipped: true, reason: 'markets_closed' }
    }
    if (this.quoteTickInFlight) {
      return { skipped: true, reason: 'already_running' }
    }

    this.quoteTickInFlight = true
    try {
      await this.onRefreshQuotes()
      return { skipped: false }
    } finally {
      this.quoteTickInFlight = false
    }
  }

  /**
   * Scans due/overdue obligations & alerts after app launch, periodic ticks, or system sleep resume.
   * Deduplicates strictly by `(targetKey, triggerKey)` and sends privacy-safe OS notifications.
   */
  public async runCatchUpScan(): Promise<SchedulerTickResult> {
    const blocked = this.checkRunnable()
    if (blocked) return blocked
    if (this.reminderScanInFlight) {
      return { skipped: true, reason: 'already_running' }
    }

    this.reminderScanInFlight = true
    try {
      const nowIso = new Date(this.nowProvider()).toISOString()

      // Invariant: Ensure today's daily portfolio snapshot exists during startup/periodic/resume catch-up
      if (this.onEnsureDailySnapshot) {
        await this.onEnsureDailySnapshot(nowIso)
      }

      const candidates: DueReminderCandidate[] = []

      const ccSettings = this.getCreditCardReminderSettings?.()
      const suppressCardReminders =
        ccSettings?.creditCardFeatureEnabled === false ||
        ccSettings?.creditCardRemindersEnabled === false

      const dueItems = await this.onScanDueReminders(nowIso)
      candidates.push(
        ...(suppressCardReminders
          ? dueItems.filter(
              (item) =>
                !item.targetKey.startsWith('card_statement:') &&
                !item.targetKey.startsWith('card_cycle:')
            )
          : dueItems)
      )

      if (this.onEvaluateAlerts) {
        const alertItems = await this.onEvaluateAlerts(nowIso)
        candidates.push(...alertItems)
      }

      if (this.onCheckMarketCloseReminder && !this.guard.isLocked()) {
        const closeReminder = await this.onCheckMarketCloseReminder(nowIso)
        if (closeReminder) {
          candidates.push(closeReminder)
        }
      }

      // Round 5 background tasks (respect network gate, lock state & quiet hours)
      const networkAllowed = this.isNetworkAllowed ? this.isNetworkAllowed() : true
      const isQuietNow = ((): boolean => {
        const q = this.getQuietHours?.()
        if (!q?.startHhMm || !q?.endHhMm) return false
        const { hhmm } = getLocalDateAndHhmmInTimezone(
          new Date(nowIso),
          q.timeZone ?? 'Asia/Shanghai'
        )
        if (q.startHhMm === q.endHhMm) return false
        return q.startHhMm < q.endHhMm
          ? hhmm >= q.startHhMm && hhmm < q.endHhMm
          : hhmm >= q.startHhMm || hhmm < q.endHhMm
      })()

      if (!this.guard.isLocked()) {
        if (networkAllowed && this.onEvaluateQdiiQuotaAlerts) {
          const quotaItems = await this.onEvaluateQdiiQuotaAlerts(nowIso)
          if (!isQuietNow) candidates.push(...quotaItems)
        }
        if (this.onEvaluateDrawdownAlerts) {
          const drawdownItems = await this.onEvaluateDrawdownAlerts(nowIso)
          if (!isQuietNow) candidates.push(...drawdownItems)
        }
        if (networkAllowed && this.onCheckDisclosureUpdates) {
          const discItems = await this.onCheckDisclosureUpdates(nowIso)
          if (!isQuietNow) candidates.push(...discItems)
        }
        if (this.onGenerateMorningDailyBrief) {
          const briefCandidate = await this.onGenerateMorningDailyBrief(nowIso)
          if (briefCandidate && !isQuietNow) {
            candidates.push(briefCandidate)
          }
        }
      }

      // Filter unseen (targetKey, triggerKey) pairs; also dedupe within the same batch
      const batchSeen = new Set<string>()
      const unseen: DueReminderCandidate[] = []
      for (const item of candidates) {
        const batchKey = `${item.targetKey}\u0000${item.triggerKey}`
        if (batchSeen.has(batchKey)) continue
        batchSeen.add(batchKey)

        const already = await this.dedupeStore.hasDispatched(item.targetKey, item.triggerKey)
        if (!already) {
          unseen.push(item)
        }
      }

      if (unseen.length === 0) {
        return { skipped: false, dispatchedCount: 0 }
      }

      // Re-check health/writeGate right before recording dispatches & notifying
      const recheck = this.checkRunnable()
      if (recheck) return recheck

      // Group notifications by category to avoid spamming multiple OS popups at once
      const grouped = new Map<SafeNotificationCategory, DueReminderCandidate[]>()
      for (const item of unseen) {
        const list = grouped.get(item.category) ?? []
        list.push(item)
        grouped.set(item.category, list)
      }

      let dispatchedCount = 0
      const persistDispatch = async (
        items: DueReminderCandidate[],
        channel: 'os_notification' | 'in_app'
      ): Promise<void> => {
        const writeTask = async (): Promise<void> => {
          for (const item of items) {
            await this.dedupeStore.recordDispatched(
              item.targetKey,
              item.triggerKey,
              channel,
              nowIso
            )
          }
        }
        if (this.guard.runWrite) {
          await this.guard.runWrite(writeTask)
        } else {
          await writeTask()
        }
      }

      for (const [category, items] of grouped.entries()) {
        const res = this.notifier.notify({
          category,
          itemCount: items.length
        })
        const channel: 'os_notification' | 'in_app' = res.dispatched
          ? 'os_notification'
          : 'in_app'
        await persistDispatch(items, channel)
        dispatchedCount += items.length
      }

      return { skipped: false, dispatchedCount }
    } finally {
      this.reminderScanInFlight = false
    }
  }
}
