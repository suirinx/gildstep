package io.github.suirinx.gildstep.worker

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.github.suirinx.gildstep.domain.analytics.CreditCardDueReminderEvent
import io.github.suirinx.gildstep.domain.analytics.CreditCardReminderEngine
import io.github.suirinx.gildstep.domain.analytics.ProAlertsAndBriefEngine
import io.github.suirinx.gildstep.domain.ledger.LedgerEngine
import io.github.suirinx.gildstep.model.AppLocale
import io.github.suirinx.gildstep.model.PortfolioScope
import io.github.suirinx.gildstep.notifications.LiveValuationNotificationManager
import io.github.suirinx.gildstep.viewmodel.GildstepAppContainer
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.util.concurrent.TimeUnit

/**
 * Batch 5 Pro Background Evaluation Worker (`AlertBriefWorker`):
 * Periodically evaluates QDII Quota alerts (outage-immune), 52W Drawdown Hysteresis rules,
 * and Morning Daily Brief generation locally on-device.
 *
 * Strictly respects offline mode (`allowOnlineSymbolSearch`), fail-closed lock/recovery guard,
 * and privacy-safe lock-screen notification summaries (zero leaked amounts!).
 */
class AlertBriefWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val container = GildstepAppContainer.getInstance(applicationContext)
        container.boot()
        if (container.recoveryGuard.isWriteBlocked) return Result.success()

        val prefs = container.preferencesRepo.preferences.value
        val isZh = prefs.locale == AppLocale.ZH_CN

        // 0. 100% Offline-Capable Credit Card Timely Due-Date Reminders (runs BEFORE online gate!)
        runCatching {
            evaluateAndDispatchCreditCardDueReminders(container = container, isZh = isZh)
        }

        if (!prefs.allowOnlineSymbolSearch) {
            container.refreshSafeWidgetStatusSuspending()
            return Result.success()
        }

        val nowUtc = Instant.now().toString()

        // 1. Outage-immune On-Demand QDII Quota Alerts (ONLY user-watched funds — never blasts full 52-fund board!)
        val watchedCodes = prefs.watchedQuotaFundCodes.map { it.trim().uppercase() }.toSet()
        if (watchedCodes.isNotEmpty()) {
            runCatching {
                val latestQuotas = watchedCodes.take(8).map { code ->
                    container.qdiiFetcher.fetchSingleFundQuota(code, allowOnline = true)
                }
                val prevMemory = container.preferencesRepo.loadQuotaSnapshotMemory()
                val (nextMemory, alerts) = ProAlertsAndBriefEngine.detectQdiiQuotaChanges(
                    watchedFundCodes = watchedCodes,
                    previousMemory = prevMemory,
                    latestQuotas = latestQuotas,
                    nowUtc = nowUtc,
                )
                container.preferencesRepo.saveQuotaSnapshotMemory(nextMemory)
                alerts.firstOrNull()?.let { alert ->
                    container.liveValuationNotificationManager.postPrivacySafeAlert(
                        notificationId = LiveValuationNotificationManager.NOTIFICATION_ID_QUOTA,
                        title = if (isZh) "星阶 · QDII 申购额度变动" else "Gildstep · QDII Quota Update",
                        body = if (isZh) alert.summaryZh else alert.summaryEn,
                        isZh = isZh,
                    )
                }
            }
        }

        // 2. 52W Drawdown Hysteresis Alerts
        runCatching {
            val rules = container.preferencesRepo.listDrawdownAlertRules()
            if (rules.any { it.enabled }) {
                val indices = container.round5MarketFeedService.fetchCategorizedIndicesDirectory(allowOnline = true)
                val ddByCode = indices.associate { it.code.uppercase() to it.drawdown52wBps }
                val updated = mutableListOf<ProAlertsAndBriefEngine.DrawdownAlertRule>()
                var firedSummary: String? = null
                for (r in rules) {
                    val eval = ProAlertsAndBriefEngine.evaluateDrawdownRule(r, ddByCode[r.symbol.uppercase()], nowUtc)
                    updated += eval.updatedRule
                    if (eval.didFireNow && firedSummary == null) {
                        val ddPct = "%.1f".format((eval.observedDrawdownBps ?: 0) / 100.0)
                        firedSummary = if (isZh) {
                            "${r.displayNameZh} 较近一年高点回撤达到 $ddPct%，已触发关注提醒。"
                        } else {
                            "${r.displayNameEn} drawdown reached $ddPct% from 52W high."
                        }
                    }
                }
                container.preferencesRepo.saveDrawdownAlertRules(updated)
                firedSummary?.let { msg ->
                    container.liveValuationNotificationManager.postPrivacySafeAlert(
                        notificationId = LiveValuationNotificationManager.NOTIFICATION_ID_DRAWDOWN,
                        title = if (isZh) "星阶 · 前高回撤提醒" else "Gildstep · Drawdown Alert",
                        body = msg,
                        isZh = isZh,
                    )
                }
            }
        }

        // 3. Morning Daily Brief (once per day after configured hour)
        runCatching {
            val briefCfg = container.preferencesRepo.loadDailyBriefConfig()
            val today = LocalDate.now().toString()
            val existing = container.preferencesRepo.listMorningDailyBriefs()
            val alreadyGeneratedToday = existing.any { it.dateIso == today }
            val nowTime = LocalTime.now()
            val pastPushTime = nowTime.hour > briefCfg.pushHour ||
                (nowTime.hour == briefCfg.pushHour && nowTime.minute >= briefCfg.pushMinute)

            if (briefCfg.enabled && pastPushTime && !alreadyGeneratedToday) {
                val accounts = container.accountRepo.listAccounts(includeArchived = false)
                val assets = container.accountRepo.listAssets()
                val instruments = container.accountRepo.listInstruments()
                val summary = LedgerEngine.computePortfolioSummary(
                    scope = PortfolioScope.INVESTMENT,
                    asOfDate = today,
                    baseCurrency = prefs.baseCurrency,
                    accounts = accounts,
                    assets = assets,
                    events = container.ledgerRepo.listAllEvents(),
                    positionEntries = container.ledgerRepo.listAllPositionEntries(),
                    cashEntries = container.ledgerRepo.listAllCashEntries(),
                    quoteSnapshots = container.ledgerRepo.listQuoteSnapshots(),
                    fxSnapshots = container.ledgerRepo.listFxSnapshots(),
                    instruments = instruments,
                )
                val indices = container.qdiiFetcher.fetchMajorIndexSnapshots(allowOnline = true)
                val brief = ProAlertsAndBriefEngine.generateMorningDailyBrief(
                    dateIso = today,
                    baseCurrency = prefs.baseCurrency,
                    portfolioDailyPnlBaseMinor = summary.dailyPnlBaseMinor,
                    portfolioDailyReturnBps = summary.dailyReturnBps,
                    holdings = summary.holdings,
                    majorIndices = indices,
                    config = briefCfg,
                    nowUtc = nowUtc,
                )
                container.preferencesRepo.saveMorningDailyBrief(brief)
                val (nTitle, nBody) = ProAlertsAndBriefEngine.formatPrivacySafeDailyBriefNotification(brief, isZh)
                container.liveValuationNotificationManager.postPrivacySafeAlert(
                    notificationId = LiveValuationNotificationManager.NOTIFICATION_ID_DAILY_BRIEF,
                    title = nTitle,
                    body = nBody,
                    isZh = isZh,
                )
            }
        }

        // Refresh ongoing notification & widget safely
        container.refreshSafeWidgetStatusSuspending()
        return Result.success()
    }

    companion object {
        private const val UNIQUE_WORK_NAME = "gildstep_alert_brief_periodic_v1"

        internal suspend fun evaluateAndDispatchCreditCardDueReminders(
            container: GildstepAppContainer,
            isZh: Boolean = container.preferencesRepo.preferences.value.locale == AppLocale.ZH_CN,
            today: LocalDate = LocalDate.now(),
        ): List<CreditCardDueReminderEvent> {
            if (container.recoveryGuard.isWriteBlocked) return emptyList()
            val prefs = container.preferencesRepo.preferences.value
            if (!prefs.creditCardFeatureEnabled || !prefs.creditCardRemindersEnabled) return emptyList()
            val todayIso = today.toString()
            val accounts = container.accountRepo.listAccounts(includeArchived = false)
            val events = container.ledgerRepo.listAllEvents()
            val cashEntries = container.ledgerRepo.listAllCashEntries()
            val fx = container.ledgerRepo.listFxSnapshots()
            val usedByCard = CreditCardReminderEngine.computeCardUsedBalancesMinor(
                accounts = accounts,
                events = events,
                cashEntries = cashEntries,
                todayIso = todayIso,
                fxSnapshots = fx,
            )
            val snapshots = CreditCardReminderEngine.evaluateSnapshots(
                accounts = accounts,
                usedBalanceByAccountId = usedByCard,
                today = today,
            )
            val existingFired = container.preferencesRepo.loadFiredCreditCardReminderKeys()
            val dueReminders = CreditCardReminderEngine.evaluateDueReminders(
                snapshots = snapshots,
                firedKeys = existingFired.toSet(),
                featureEnabled = prefs.creditCardFeatureEnabled,
                remindersEnabled = prefs.creditCardRemindersEnabled,
            )
            if (dueReminders.isEmpty()) return emptyList()

            dueReminders.forEachIndexed { idx, reminder ->
                val notifId = LiveValuationNotificationManager.NOTIFICATION_ID_CREDIT_CARD_DUE +
                    ((reminder.accountId.hashCode() and 0x1FF) + idx)
                container.liveValuationNotificationManager.postCreditCardDueReminder(
                    notificationId = notifId,
                    title = if (isZh) reminder.titleZh else reminder.titleEn,
                    body = if (isZh) reminder.bodyZh else reminder.bodyEn,
                    isZh = isZh,
                    bannerDismissKey = CreditCardReminderEngine.bannerDismissKey(
                        accountId = reminder.accountId,
                        dueDateIso = reminder.dueDateIso,
                    ),
                )
            }
            container.preferencesRepo.saveFiredCreditCardReminderKeys(
                existingFired + dueReminders.map { it.dedupeKey },
            )
            return dueReminders
        }

        fun schedule(context: Context) {
            // No NetworkType.CONNECTED constraint so offline local credit-card due reminders fire reliably!
            val constraints = Constraints.Builder().build()
            val req = PeriodicWorkRequestBuilder<AlertBriefWorker>(2, TimeUnit.HOURS)
                .setConstraints(constraints)
                .build()
            runCatching {
                WorkManager.getInstance(context.applicationContext)
                    .enqueueUniquePeriodicWork(UNIQUE_WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, req)
            }
        }
    }
}
