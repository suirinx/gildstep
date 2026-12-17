package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.model.AccountRecord
import io.github.suirinx.gildstep.model.AccountType
import io.github.suirinx.gildstep.model.CashEntryRecord
import io.github.suirinx.gildstep.model.FxSnapshotRecord
import io.github.suirinx.gildstep.model.LedgerEventRecord
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit
import kotlin.math.abs

data class CreditCardCycleDates(
    val nextStatementDate: LocalDate?,
    val nextDueDate: LocalDate?,
    val daysUntilDue: Int?,
    val isOverdue: Boolean,
)

data class CreditCardCycleSnapshot(
    val accountId: String,
    val accountName: String,
    val currency: String,
    val meta: CreditCardProfileMeta,
    val usedMinor: Long,
    val creditLimitMinor: Long?,
    val availableLimitMinor: Long?,
    val utilizationBps: Int?,
    val nextStatementDate: LocalDate?,
    val nextDueDate: LocalDate?,
    val daysUntilDue: Int?,
    val isOverdue: Boolean,
    val isWithinReminderWindow: Boolean,
    val isUrgentForInAppBanner: Boolean,
)

data class CreditCardDueReminderEvent(
    val accountId: String,
    val accountName: String,
    val dueDateIso: String,
    val daysUntilDue: Int,
    val isOverdue: Boolean,
    val dedupeKey: String,
    val titleZh: String,
    val titleEn: String,
    val bodyZh: String,
    val bodyEn: String,
)

/**
 * Pure deterministic Credit Card billing/due cycle calculator and privacy-safe reminder engine.
 *
 * Redlines:
 * - Zero monetary amounts, limits, balances, or user memos in OS notification strings
 *   (strictly immune to Privacy Canary `8362517`!).
 * - Handles month-end clamping (e.g., day 31 in Feb -> Feb 28 in common years, Feb 29 in leap years)
 *   and cross-month cycles where `dueDay < billingDay`.
 */
object CreditCardReminderEngine {

    private const val OVERDUE_WINDOW_DAYS = 7

    fun clampDayOfMonth(yearMonth: YearMonth, dayOfMonth: Int): LocalDate =
        yearMonth.atDay(dayOfMonth.coerceIn(1, yearMonth.lengthOfMonth()))

    /**
     * Computes exact upcoming statement date, active due date, countdown `daysUntilDue`,
     * and overdue status.
     *
     * Rules:
     * - When both `billingDay` and `dueDay` are configured:
     *   - Each billing cycle statement falls on `clamp(stmtYm, billingDay)`.
     *   - Its due date falls on `clamp(stmtYm.plusMonths(1), dueDay)` when `dueDay < billingDay`
     *     (cross-month repayment window) or `clamp(stmtYm, dueDay)` when `dueDay >= billingDay`.
     *   - If the most recent past due date is within `1..7` days ago AND `usedMinor > 0`
     *     (and no newer statement has closed after it, or within overdue grace window),
     *     `nextDueDate` remains on that overdue date so `daysUntilDue < 0` and `isOverdue == true`.
     *   - Otherwise `nextDueDate` is the earliest cycle due date `>= today`.
     * - When only `dueDay` is configured (`billingDay == null`):
     *   - Same overdue window check against the most recent past `dueDay`, else earliest `>= today`.
     */
    fun computeCycleDates(
        today: LocalDate,
        billingDay: Int?,
        dueDay: Int?,
        usedMinor: Long = 0L,
    ): CreditCardCycleDates {
        val cleanBill = billingDay?.takeIf { it in 1..31 }
        val cleanDue = dueDay?.takeIf { it in 1..31 }
        val ym = YearMonth.from(today)

        val nextStatementDate: LocalDate? = cleanBill?.let { bDay ->
            val thisMonthStmt = clampDayOfMonth(ym, bDay)
            if (!thisMonthStmt.isBefore(today)) {
                thisMonthStmt
            } else {
                clampDayOfMonth(ym.plusMonths(1), bDay)
            }
        }

        if (cleanDue == null) {
            return CreditCardCycleDates(
                nextStatementDate = nextStatementDate,
                nextDueDate = null,
                daysUntilDue = null,
                isOverdue = false,
            )
        }

        val candidateDueDates: List<Pair<LocalDate?, LocalDate>> = if (cleanBill != null) {
            (-2L..2L).map { offset ->
                val stmtYm = ym.plusMonths(offset)
                val stmtDate = clampDayOfMonth(stmtYm, cleanBill)
                val dueYm = if (cleanDue < cleanBill) stmtYm.plusMonths(1) else stmtYm
                val dueDate = clampDayOfMonth(dueYm, cleanDue)
                stmtDate to dueDate
            }.sortedBy { it.second }
        } else {
            (-1L..2L).map { offset ->
                val targetYm = ym.plusMonths(offset)
                null to clampDayOfMonth(targetYm, cleanDue)
            }.sortedBy { it.second }
        }

        // Check for a recently passed due date with remaining unpaid balance -> overdue
        val latestPastPair = candidateDueDates.lastOrNull { (_, d) -> d.isBefore(today) }
        if (latestPastPair != null && usedMinor > 0L) {
            val pastDue = latestPastPair.second
            val daysPast = ChronoUnit.DAYS.between(pastDue, today).toInt()
            if (daysPast in 1..OVERDUE_WINDOW_DAYS) {
                return CreditCardCycleDates(
                    nextStatementDate = nextStatementDate,
                    nextDueDate = pastDue,
                    daysUntilDue = -daysPast,
                    isOverdue = true,
                )
            }
        }

        val upcomingDue = candidateDueDates.firstOrNull { (_, d) -> !d.isBefore(today) }?.second
            ?: clampDayOfMonth(ym.plusMonths(1), cleanDue)
        val daysUntil = ChronoUnit.DAYS.between(today, upcomingDue).toInt()

        return CreditCardCycleDates(
            nextStatementDate = nextStatementDate,
            nextDueDate = upcomingDue,
            daysUntilDue = daysUntil,
            isOverdue = false,
        )
    }

    /**
     * Computes positive unpaid balance (in each card's native `defaultCurrency` minor units)
     * from active non-reversal ledger events up through `todayIso`.
     */
    fun computeCardUsedBalancesMinor(
        accounts: List<AccountRecord>,
        events: List<LedgerEventRecord>,
        cashEntries: List<CashEntryRecord>,
        todayIso: String,
        fxSnapshots: Map<String, FxSnapshotRecord> = emptyMap(),
    ): Map<String, Long> {
        val cardAccounts = accounts
            .filter { !it.archived && it.accountType == AccountType.CREDIT_CARD }
            .associateBy { it.id }
        if (cardAccounts.isEmpty()) return emptyMap()

        val activeEventById = events
            .filter { it.materializedStatus == "active" && it.eventType != "REVERSAL" }
            .associateBy { it.id }

        val netByCard = linkedMapOf<String, Long>()
        for (ce in cashEntries) {
            val acc = cardAccounts[ce.accountId] ?: continue
            val ev = activeEventById[ce.eventId] ?: continue
            if (ev.businessDate > todayIso) continue
            val deltaInCardCur = if (ce.currency.equals(acc.defaultCurrency, ignoreCase = true)) {
                ce.amountDeltaMinor
            } else {
                convertMinorWithFx(ce.amountDeltaMinor, ce.currency, acc.defaultCurrency, fxSnapshots)
                    ?: ce.amountDeltaMinor
            }
            netByCard[acc.id] = (netByCard[acc.id] ?: 0L) + deltaInCardCur
        }

        return cardAccounts.keys.associateWith { id ->
            val net = netByCard[id] ?: 0L
            if (net < 0L) abs(net) else 0L
        }
    }

    private fun convertMinorWithFx(
        amountMinor: Long,
        fromCurrency: String,
        toCurrency: String,
        fxSnapshots: Map<String, FxSnapshotRecord>,
    ): Long? {
        val from = fromCurrency.trim().uppercase()
        val to = toCurrency.trim().uppercase()
        if (from == to) return amountMinor
        val direct = fxSnapshots["$from/$to"]?.rateMicros
        if (direct != null && direct > 0L) {
            return MoneyMath.convertCurrencyMinor(amountMinor, from, to, direct)
        }
        val inverse = fxSnapshots["$to/$from"]?.rateMicros
        if (inverse != null && inverse > 0L) {
            val invScaled = (MoneyMath.FX_SCALE * MoneyMath.FX_SCALE) / inverse
            return MoneyMath.convertCurrencyMinor(amountMinor, from, to, invScaled)
        }
        return null
    }

    fun buildSnapshot(
        account: AccountRecord,
        usedMinor: Long,
        today: LocalDate = LocalDate.now(),
    ): CreditCardCycleSnapshot {
        val safeUsed = usedMinor.coerceAtLeast(0L)
        val meta = CreditCardProfileCodec.decode(
            rawNotes = account.notes,
            currency = account.defaultCurrency,
            fallbackInstitution = account.institution,
        )
        val limit = meta.creditLimitMinor?.takeIf { it > 0L }
        val available = limit?.let { (it - safeUsed).coerceAtLeast(0L) }
        val utilBps = limit?.let { lim ->
            ((safeUsed.toDouble() / lim.toDouble()) * 10_000.0).toInt().coerceAtLeast(0)
        }
        val cycle = computeCycleDates(
            today = today,
            billingDay = meta.billingDay,
            dueDay = meta.dueDay,
            usedMinor = safeUsed,
        )
        val days = cycle.daysUntilDue
        val inReminderWindow = meta.reminderEnabled &&
            days != null &&
            (days in meta.remindDaysBefore || (cycle.isOverdue && safeUsed > 0L))
        val urgentInApp = days != null &&
            ((meta.reminderEnabled && (days in 0..3 || days in meta.remindDaysBefore)) || (cycle.isOverdue && safeUsed > 0L))

        return CreditCardCycleSnapshot(
            accountId = account.id,
            accountName = account.name,
            currency = account.defaultCurrency,
            meta = meta,
            usedMinor = safeUsed,
            creditLimitMinor = limit,
            availableLimitMinor = available,
            utilizationBps = utilBps,
            nextStatementDate = cycle.nextStatementDate,
            nextDueDate = cycle.nextDueDate,
            daysUntilDue = days,
            isOverdue = cycle.isOverdue,
            isWithinReminderWindow = inReminderWindow,
            isUrgentForInAppBanner = urgentInApp,
        )
    }

    fun evaluateSnapshots(
        accounts: List<AccountRecord>,
        usedBalanceByAccountId: Map<String, Long>,
        today: LocalDate = LocalDate.now(),
    ): List<CreditCardCycleSnapshot> =
        accounts
            .filter { !it.archived && it.accountType == AccountType.CREDIT_CARD }
            .map { acc -> buildSnapshot(acc, usedBalanceByAccountId[acc.id] ?: 0L, today) }
            .sortedWith(
                compareBy<CreditCardCycleSnapshot> { if (it.isOverdue) 0 else 1 }
                    .thenBy { it.daysUntilDue ?: Int.MAX_VALUE }
                    .thenBy { it.accountName },
            )

    fun bannerDismissKey(accountId: String, dueDateIso: String): String =
        "cc_banner:$accountId:$dueDateIso"

    fun bannerDismissKey(snapshot: CreditCardCycleSnapshot): String? =
        snapshot.nextDueDate?.let { due -> bannerDismissKey(snapshot.accountId, due.toString()) }

    fun filterUrgentBanners(
        snapshots: List<CreditCardCycleSnapshot>,
        featureEnabled: Boolean = true,
        remindersEnabled: Boolean = true,
        dismissedBannerKeys: Set<String> = emptySet(),
    ): List<CreditCardCycleSnapshot> {
        if (!featureEnabled || !remindersEnabled) return emptyList()
        return snapshots.filter { snap ->
            if (!snap.isUrgentForInAppBanner) return@filter false
            val key = bannerDismissKey(snap) ?: return@filter false
            key !in dismissedBannerKeys
        }
    }

    /**
     * Evaluates timely due reminders for every active credit card where `reminderEnabled == true`
     * and `dueDay != null`, filtering out any already-fired `dedupeKey`s and respecting global
     * `creditCardFeatureEnabled` & `creditCardRemindersEnabled` toggles.
     */
    fun evaluateDueReminders(
        snapshots: List<CreditCardCycleSnapshot>,
        firedKeys: Set<String> = emptySet(),
        featureEnabled: Boolean = true,
        remindersEnabled: Boolean = true,
    ): List<CreditCardDueReminderEvent> {
        if (!featureEnabled || !remindersEnabled) return emptyList()
        val events = mutableListOf<CreditCardDueReminderEvent>()
        for (snap in snapshots) {
            if (!snap.meta.reminderEnabled) continue
            val dueDate = snap.nextDueDate ?: continue
            val days = snap.daysUntilDue ?: continue
            val triggers = (days in snap.meta.remindDaysBefore) || (days < 0 && snap.usedMinor > 0L)
            if (!triggers) continue

            val dueIso = dueDate.toString()
            val dedupeKey = "cc:${snap.accountId}:${dueIso}:T$days"
            if (dedupeKey in firedKeys) continue

            events += buildPrivacySafeReminderNotification(
                snapshot = snap,
                dueDateIso = dueIso,
                daysUntilDue = days,
                dedupeKey = dedupeKey,
            )
        }
        return events
    }

    /**
     * Privacy-safe notification formatter (ZERO monetary amounts, balances, limits, or freeform notes!).
     */
    fun buildPrivacySafeReminderNotification(
        snapshot: CreditCardCycleSnapshot,
        dueDateIso: String,
        daysUntilDue: Int,
        dedupeKey: String,
    ): CreditCardDueReminderEvent {
        val tailZh = snapshot.meta.last4.takeIf { it.length == 4 }?.let { "（尾号 $it）" }.orEmpty()
        val tailEn = snapshot.meta.last4.takeIf { it.length == 4 }?.let { " (••$it)" }.orEmpty()
        val cardZh = "${snapshot.accountName}$tailZh"
        val cardEn = "${snapshot.accountName}$tailEn"
        val autoDebitZh = if (snapshot.meta.repayMode == CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT) {
            "已设自动扣款，"
        } else {
            ""
        }
        val autoDebitEn = if (snapshot.meta.repayMode == CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT) {
            "Auto-debit enabled; "
        } else {
            ""
        }

        val (titleZh, bodyZh, titleEn, bodyEn) = when {
            daysUntilDue < 0 -> Quad(
                "星阶 · 信用卡还款逾期提醒",
                "「$cardZh」本期账单已过还款日（$dueDateIso），请打开星阶核对并及时处理还款。",
                "Gildstep · Credit Card Overdue",
                "$cardEn passed its due date ($dueDateIso). Open Gildstep to review and record repayment.",
            )
            daysUntilDue == 0 -> Quad(
                "星阶 · 今日信用卡还款日",
                "「$cardZh」今日（$dueDateIso）为还款日，${autoDebitZh}请及时确认还款状态。",
                "Gildstep · Credit Card Due Today",
                "$cardEn is due today ($dueDateIso). ${autoDebitEn}Open Gildstep to confirm repayment.",
            )
            else -> Quad(
                "星阶 · 信用卡即将到期",
                "「$cardZh」距还款日（$dueDateIso）还有 $daysUntilDue 天，${autoDebitZh}请提前核对账单并备妥还款资金。",
                "Gildstep · Credit Card Due Soon",
                "$cardEn is due in $daysUntilDue day(s) ($dueDateIso). ${autoDebitEn}Open Gildstep to review your statement.",
            )
        }

        return CreditCardDueReminderEvent(
            accountId = snapshot.accountId,
            accountName = snapshot.accountName,
            dueDateIso = dueDateIso,
            daysUntilDue = daysUntilDue,
            isOverdue = daysUntilDue < 0,
            dedupeKey = dedupeKey,
            titleZh = titleZh,
            titleEn = titleEn,
            bodyZh = bodyZh,
            bodyEn = bodyEn,
        )
    }

    private data class Quad(
        val a: String,
        val b: String,
        val c: String,
        val d: String,
    )
}
