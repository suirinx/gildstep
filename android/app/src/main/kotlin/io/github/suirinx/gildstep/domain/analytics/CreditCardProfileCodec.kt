package io.github.suirinx.gildstep.domain.analytics

import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.domain.money.MoneyParseResult
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/**
 * Structured credit card profile persisted inside `accounts.notes` with prefix [PREFIX].
 * Seamlessly preserves legacy `limit=..;billDay=..;dueDay=..` entries AND plain-text user notes
 * so existing user data is never lost across upgrades.
 */
@Serializable
data class CreditCardProfileMeta(
    val issuer: String = "",
    val last4: String = "",
    val creditLimitMinor: Long? = null,
    val billingDay: Int? = null,
    val dueDay: Int? = null,
    val remindDaysBefore: List<Int> = DEFAULT_REMIND_DAYS,
    val reminderEnabled: Boolean = true,
    val repayMode: String = REPAY_MODE_MANUAL,
    val memo: String = "",
) {
    companion object {
        const val REPAY_MODE_MANUAL = "manual"
        const val REPAY_MODE_AUTO_DEBIT = "auto_debit"
        val DEFAULT_REMIND_DAYS: List<Int> = listOf(3, 1, 0)
    }
}

object CreditCardProfileCodec {
    const val PREFIX = "GILDSTEP_CC_V1:"

    private val json = Json {
        encodeDefaults = true
        ignoreUnknownKeys = true
    }

    fun normalize(meta: CreditCardProfileMeta): CreditCardProfileMeta {
        val cleanLast4 = meta.last4.filter { it.isDigit() }.takeLast(4)
        val cleanBill = meta.billingDay?.takeIf { it in 1..31 }
        val cleanDue = meta.dueDay?.takeIf { it in 1..31 }
        val cleanLimit = meta.creditLimitMinor?.takeIf { it > 0L }
        val cleanRemind = meta.remindDaysBefore
            .filter { it in 0..30 }
            .distinct()
            .sortedDescending()
            .ifEmpty { CreditCardProfileMeta.DEFAULT_REMIND_DAYS }
        val cleanRepayMode = if (meta.repayMode.equals(CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT, ignoreCase = true)) {
            CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT
        } else {
            CreditCardProfileMeta.REPAY_MODE_MANUAL
        }
        return CreditCardProfileMeta(
            issuer = meta.issuer.trim(),
            last4 = cleanLast4,
            creditLimitMinor = cleanLimit,
            billingDay = cleanBill,
            dueDay = cleanDue,
            remindDaysBefore = cleanRemind,
            reminderEnabled = meta.reminderEnabled,
            repayMode = cleanRepayMode,
            memo = meta.memo.trim(),
        )
    }

    fun encode(meta: CreditCardProfileMeta): String {
        val normalized = normalize(meta)
        return PREFIX + json.encodeToString(CreditCardProfileMeta.serializer(), normalized)
    }

    fun decode(
        rawNotes: String?,
        currency: String = "CNY",
        fallbackInstitution: String = "",
    ): CreditCardProfileMeta {
        val fallbackIssuer = fallbackInstitution.trim()
        val trimmed = rawNotes?.trim().orEmpty()
        if (trimmed.isEmpty()) {
            return CreditCardProfileMeta(issuer = fallbackIssuer)
        }

        if (trimmed.startsWith(PREFIX)) {
            val payload = trimmed.removePrefix(PREFIX).trim()
            val decoded = runCatching {
                json.decodeFromString(CreditCardProfileMeta.serializer(), payload)
            }.getOrNull()
            if (decoded != null) {
                return normalize(
                    decoded.copy(
                        issuer = decoded.issuer.trim().ifEmpty { fallbackIssuer },
                    ),
                )
            }
            // Corrupt JSON after prefix: degrade safely without losing raw text
            return CreditCardProfileMeta(
                issuer = fallbackIssuer,
                memo = payload,
            )
        }

        // Legacy `limit=50000;billDay=5;dueDay=25` migration + preserve any extra text verbatim in `memo`
        var parsedLimit: Long? = null
        var parsedBillDay: Int? = null
        var parsedDueDay: Int? = null
        var parsedIssuer: String = fallbackIssuer
        var parsedLast4 = ""
        var parsedRepayMode = CreditCardProfileMeta.REPAY_MODE_MANUAL
        var matchedLegacyKey = false
        val leftoverSegments = mutableListOf<String>()

        for (segment in trimmed.split(';')) {
            val seg = segment.trim()
            if (seg.isEmpty()) continue
            val eqIdx = seg.indexOf('=')
            if (eqIdx <= 0) {
                leftoverSegments += seg
                continue
            }
            val key = seg.substring(0, eqIdx).trim().lowercase()
            val value = seg.substring(eqIdx + 1).trim()
            when (key) {
                "limit", "creditlimit", "credit_limit" -> {
                    when (val res = MoneyMath.parseMinorUnits(value, currency)) {
                        is MoneyParseResult.Ok -> if (res.value > 0L) {
                            parsedLimit = res.value
                            matchedLegacyKey = true
                        }
                        is MoneyParseResult.Err -> leftoverSegments += seg
                    }
                }
                "billday", "billingday", "bill_day", "billing_day" -> {
                    val d = value.toIntOrNull()?.takeIf { it in 1..31 }
                    if (d != null) {
                        parsedBillDay = d
                        matchedLegacyKey = true
                    } else {
                        leftoverSegments += seg
                    }
                }
                "dueday", "due_day" -> {
                    val d = value.toIntOrNull()?.takeIf { it in 1..31 }
                    if (d != null) {
                        parsedDueDay = d
                        matchedLegacyKey = true
                    } else {
                        leftoverSegments += seg
                    }
                }
                "issuer" -> {
                    if (value.isNotEmpty()) {
                        parsedIssuer = value
                        matchedLegacyKey = true
                    }
                }
                "last4" -> {
                    val digits = value.filter { it.isDigit() }.takeLast(4)
                    if (digits.isNotEmpty()) {
                        parsedLast4 = digits
                        matchedLegacyKey = true
                    }
                }
                "repaymode", "repay_mode" -> {
                    if (value.equals(CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT, ignoreCase = true) ||
                        value.equals("auto", ignoreCase = true)
                    ) {
                        parsedRepayMode = CreditCardProfileMeta.REPAY_MODE_AUTO_DEBIT
                        matchedLegacyKey = true
                    } else if (value.equals(CreditCardProfileMeta.REPAY_MODE_MANUAL, ignoreCase = true)) {
                        parsedRepayMode = CreditCardProfileMeta.REPAY_MODE_MANUAL
                        matchedLegacyKey = true
                    } else {
                        leftoverSegments += seg
                    }
                }
                "memo", "note" -> {
                    if (value.isNotEmpty()) {
                        leftoverSegments += value
                        matchedLegacyKey = true
                    }
                }
                else -> leftoverSegments += seg
            }
        }

        if (!matchedLegacyKey) {
            return CreditCardProfileMeta(
                issuer = fallbackIssuer,
                memo = trimmed,
            )
        }

        return normalize(
            CreditCardProfileMeta(
                issuer = parsedIssuer,
                last4 = parsedLast4,
                creditLimitMinor = parsedLimit,
                billingDay = parsedBillDay,
                dueDay = parsedDueDay,
                remindDaysBefore = CreditCardProfileMeta.DEFAULT_REMIND_DAYS,
                reminderEnabled = true,
                repayMode = parsedRepayMode,
                memo = leftoverSegments.joinToString("; "),
            ),
        )
    }

    fun parseRemindDaysText(
        raw: String,
        defaultDays: List<Int> = CreditCardProfileMeta.DEFAULT_REMIND_DAYS,
    ): List<Int> {
        val parsed = raw
            .split(',', '，', '、', ' ', ';', '；', '/')
            .mapNotNull { token -> token.trim().toIntOrNull()?.takeIf { it in 0..30 } }
            .distinct()
            .sortedDescending()
        return parsed.ifEmpty { defaultDays }
    }

    fun formatRemindDaysText(days: List<Int>): String =
        days.filter { it in 0..30 }
            .distinct()
            .sortedDescending()
            .ifEmpty { CreditCardProfileMeta.DEFAULT_REMIND_DAYS }
            .joinToString(", ")

    fun parseDayOfMonth(raw: String): Int? =
        raw.trim().filter { it.isDigit() }.toIntOrNull()?.takeIf { it in 1..31 }
}
