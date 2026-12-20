package io.github.suirinx.gildstep.data.demo

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.core.database.sqlite.transaction
import io.github.suirinx.gildstep.data.database.GildstepLedgerDbHelper
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefActionItem
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefEnvelope
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefHighlight
import io.github.suirinx.gildstep.domain.ai.AiWeeklyBriefValidator
import io.github.suirinx.gildstep.domain.money.InstrumentIdentityResolver
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.File
import java.time.Instant
import java.time.LocalDate
import kotlin.math.sin

/**
 * Physically Isolated Demo Sandbox Mode (`docs/V1_4_CONTRACT.md` Section C):
 * - Uses completely separate ephemeral SQLite files (`gildstep_demo.db` & `gildstep_demo_market_cache.db`)
 *   while the real `gildstep_ledger.db` remains closed and byte-for-byte untouched!
 * - Seeds deterministic multi-market dataset `demo_seed_v1`:
 *   5 accounts, US/CN/HK/OTC funds/cash + mandatory reserve obligation, 185+ unbroken daily snapshots,
 *   benchmarks (`^GSPC`, `^NDX`, `000300.SH`), spot + historical FX, 8 TTM dividends + 3 announced payouts,
 *   strategy tags, and localized `ai_weekly_brief_v1` envelopes (`zh-CN` & `en`).
 * - Clean exit closes handles and deletes `gildstep_demo.db` (+ `-wal`, `-shm`, `-journal`) verifying removal.
 */
class DemoSandboxManager(
    private val context: Context,
    private val realLedgerDbHelper: GildstepLedgerDbHelper,
    private val realMarketCacheDbHelper: MarketCacheDbHelper,
    private val demoDbName: String = DEMO_LEDGER_DB_NAME,
    private val demoCacheDbName: String = DEMO_CACHE_DB_NAME,
) {
    private var demoLedgerHelper: GildstepLedgerDbHelper? = null
    private var demoCacheHelper: MarketCacheDbHelper? = null

    val isActive: Boolean
        get() = realLedgerDbHelper.demoDelegate != null

    fun demoDbFile(): File = context.getDatabasePath(demoDbName)
    fun demoCacheDbFile(): File = context.getDatabasePath(demoCacheDbName)

    /**
     * Opens a clean freshly-seeded Demo DB, attaches it as delegate on both DB helpers,
     * and closes real DB handles so real ledger files are untouched while Demo Mode runs.
     */
    @Synchronized
    fun enterDemoMode(
        anchorDate: LocalDate = LocalDate.now(),
        localeTag: String = "zh-CN",
    ): Boolean {
        if (isActive) return true
        // Close real DB handles cleanly before delegating
        runCatching { realLedgerDbHelper.close() }
        runCatching { realMarketCacheDbHelper.close() }

        // Wipe any leftover demo files from a previous crash
        deleteDbWithCompanions(demoDbName)
        deleteDbWithCompanions(demoCacheDbName)

        val dLedger = GildstepLedgerDbHelper(context.applicationContext, dbName = demoDbName)
        val dCache = MarketCacheDbHelper(context.applicationContext, dbName = demoCacheDbName)

        seedDemoDatabase(
            ledgerDb = dLedger.writableDatabase,
            cacheDb = dCache.writableDatabase,
            anchorDate = anchorDate,
            localeTag = localeTag,
        )

        demoLedgerHelper = dLedger
        demoCacheHelper = dCache
        realLedgerDbHelper.demoDelegate = dLedger
        realMarketCacheDbHelper.demoDelegate = dCache
        return true
    }

    /**
     * Deterministic Exit Sequence (`docs/V1_4_CONTRACT.md` Section C.4):
     * 1. Detach delegates and close Demo SQLite connections cleanly.
     * 2. Delete `gildstep_demo.db` & `gildstep_demo_market_cache.db` + `-wal`, `-shm`, `-journal`.
     * 3. Verify files are gone so zero demo traces linger on disk.
     */
    @Synchronized
    fun exitDemoMode(): Boolean {
        val dLedger = demoLedgerHelper
        val dCache = demoCacheHelper
        realLedgerDbHelper.demoDelegate = null
        realMarketCacheDbHelper.demoDelegate = null
        demoLedgerHelper = null
        demoCacheHelper = null

        runCatching {
            dLedger?.writableDatabase?.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)?.use { it.moveToFirst() }
        }
        runCatching {
            dCache?.writableDatabase?.rawQuery("PRAGMA wal_checkpoint(TRUNCATE)", null)?.use { it.moveToFirst() }
        }
        runCatching { dLedger?.close() }
        runCatching { dCache?.close() }
        runCatching { SQLiteDatabase.releaseMemory() }

        val ledgerDeleted = deleteDbWithCompanions(demoDbName)
        val cacheDeleted = deleteDbWithCompanions(demoCacheDbName)
        return ledgerDeleted && cacheDeleted
    }

    private fun deleteDbWithCompanions(dbName: String): Boolean {
        val base = context.getDatabasePath(dbName)
        val companions = listOf(
            base,
            File(base.path + "-wal"),
            File(base.path + "-shm"),
            File(base.path + "-journal"),
        )
        repeat(6) { attempt ->
            runCatching { context.deleteDatabase(dbName) }
            var allGone = true
            for (f in companions) {
                if (f.exists() && !f.delete()) {
                    allGone = false
                }
            }
            if (allGone && !base.exists()) return true
            if (attempt < 5) {
                runCatching { SQLiteDatabase.releaseMemory() }
                runCatching { Thread.sleep(30L * (attempt + 1)) }
            }
        }
        return companions.none { it.exists() }
    }

    private fun seedDemoDatabase(
        ledgerDb: SQLiteDatabase,
        cacheDb: SQLiteDatabase,
        anchorDate: LocalDate,
        localeTag: String,
    ) {
        val nowUtc = Instant.now().toString()
        val isZh = localeTag.startsWith("zh", ignoreCase = true)

        data class HoldingSeed(
            val instId: String,
            val assetId: String,
            val accountId: String,
            val market: String,
            val symbol: String,
            val nameZh: String,
            val nameEn: String,
            val ccy: String,
            val assetClass: String,
            val assetTypeHint: String,
            val qtyScaled: Long,
            val buyPriceScaled: Long,
            val spotPriceScaled: Long,
            val prevCloseScaled: Long,
            val txFxMicros: Long,
        )

        val holdings = listOf(
            HoldingSeed("inst-demo-aapl", "ast-demo-aapl", "acc-demo-us", "US", "AAPL", "苹果 (Apple)", "Apple Inc.", "USD", "equity_us", "stock", 80L * MoneyMath.QTY_SCALE, 198_500_000L, 228_400_000L, 226_100_000L, 7_180_000L),
            HoldingSeed("inst-demo-msft", "ast-demo-msft", "acc-demo-us", "US", "MSFT", "微软 (Microsoft)", "Microsoft Corp.", "USD", "equity_us", "stock", 35L * MoneyMath.QTY_SCALE, 395_000_000L, 436_200_000L, 432_800_000L, 7_180_000L),
            HoldingSeed("inst-demo-voo", "ast-demo-voo", "acc-demo-us", "US", "VOO", "标普500 ETF (VOO)", "Vanguard S&P 500 ETF", "USD", "etf", "etf", 45L * MoneyMath.QTY_SCALE, 468_000_000L, 538_500_000L, 535_200_000L, 7_180_000L),
            HoldingSeed("inst-demo-600519", "ast-demo-600519", "acc-demo-cn", "CN_A", "600519", "贵州茅台", "Kweichow Moutai", "CNY", "equity_cn", "stock", 100L * MoneyMath.QTY_SCALE, 1_460_000_000L, 1_548_000_000L, 1_536_000_000L, MoneyMath.FX_SCALE),
            HoldingSeed("inst-demo-510300", "ast-demo-510300", "acc-demo-cn", "CN_ETF", "510300", "沪深300ETF", "CSI 300 ETF", "CNY", "etf", "etf", 25_000L * MoneyMath.QTY_SCALE, 3_680_000L, 4_140_000L, 4_105_000L, MoneyMath.FX_SCALE),
            HoldingSeed("inst-demo-00700", "ast-demo-00700", "acc-demo-hk", "HK", "00700", "腾讯控股", "Tencent Holdings", "HKD", "equity_hk", "stock", 300L * MoneyMath.QTY_SCALE, 352_000_000L, 418_600_000L, 412_400_000L, 922_000L),
            HoldingSeed("inst-demo-110011", "ast-demo-110011", "acc-demo-fund", "CN_OTC_FUND", "110011", "易方达优质精选混合", "E Fund Quality Select", "CNY", "mutual_fund", "fund", 18_000L * MoneyMath.QTY_SCALE, 3_820_000L, 4_160_000L, 4_135_000L, MoneyMath.FX_SCALE),
        )

        ledgerDb.transaction {
            // Preferences & Demo metadata
            val demoLedgerId = SyncCrypto.sha256Hex("gildstep-demo-sandbox-v1".toByteArray(Charsets.UTF_8))
            insertMeta(this, "ledger_id", "\"$demoLedgerId\"", nowUtc)
            insertMeta(this, "demo_seed_version", "\"demo_seed_v1\"", nowUtc)
            insertMeta(this, "demo_anchor_date", "\"$anchorDate\"", nowUtc)
            insertMeta(this, "onboarding_completed", "true", nowUtc)
            insertMeta(this, "base_currency", "\"CNY\"", nowUtc)
            insertMeta(this, "locale", "\"${if (isZh) "zh-CN" else "en"}\"", nowUtc)

            // Canonical portfolio_groups
            replaceRow(
                this,
                "portfolio_groups",
                ContentValues().apply {
                    put("id", "grp-demo-inv")
                    put("name", if (isZh) "投资组合" else "Investment Portfolio")
                    put("scope", "investment")
                    put("color", "#D6B872")
                    put("sort_order", 0)
                    put("is_default", 1)
                    put("created_at", nowUtc)
                    put("updated_at", nowUtc)
                },
            )
            replaceRow(
                this,
                "portfolio_groups",
                ContentValues().apply {
                    put("id", "grp-demo-cash")
                    put("name", if (isZh) "流动现金池" else "Cash Reserve")
                    put("scope", "investment")
                    put("color", "#75B89A")
                    put("sort_order", 1)
                    put("is_default", 0)
                    put("created_at", nowUtc)
                    put("updated_at", nowUtc)
                },
            )

            // 5 Demo Accounts (US, CN A-Share, HK, CN OTC Fund, Cash Reserve)
            data class AcctSeed(
                val id: String,
                val grp: String,
                val name: String,
                val accountType: String,
                val ccy: String,
                val inst: String,
            )
            val accounts = listOf(
                AcctSeed("acc-demo-us", "grp-demo-inv", if (isZh) "美股券商账户 (Demo)" else "US Equities Broker (Demo)", "broker", "USD", "DEMO_US"),
                AcctSeed("acc-demo-cn", "grp-demo-inv", if (isZh) "A股券商账户 (Demo)" else "CN A-Share Broker (Demo)", "broker", "CNY", "DEMO_CN"),
                AcctSeed("acc-demo-hk", "grp-demo-inv", if (isZh) "港股券商账户 (Demo)" else "HK Equities Broker (Demo)", "broker", "HKD", "DEMO_HK"),
                AcctSeed("acc-demo-fund", "grp-demo-inv", if (isZh) "场外基金账户 (Demo)" else "CN OTC Fund Account (Demo)", "fund_platform", "CNY", "DEMO_FUND"),
                AcctSeed("acc-demo-cash", "grp-demo-cash", if (isZh) "现金与应急钱包 (Demo)" else "Cash Reserve Wallet (Demo)", "cash_wallet", "CNY", "DEMO_BANK"),
            )
            for (a in accounts) {
                replaceRow(
                    this,
                    "accounts",
                    ContentValues().apply {
                        put("id", a.id)
                        put("name", a.name)
                        put("institution", a.inst)
                        put("account_type", a.accountType)
                        put("default_currency", a.ccy)
                        put("default_tracking_mode", "transactions_full")
                        put("is_liquid_cash", 1)
                        put("include_in_investment", 1)
                        put("group_id", a.grp)
                        put("archived", 0)
                        put("created_at", nowUtc)
                        put("updated_at", nowUtc)
                    },
                )
            }

            // 7 Multi-Market Instruments, Assets & Initial Buys
            val buyDate = anchorDate.minusDays(210).toString()
            var evtIdx = 1
            for (h in holdings) {
                val displayName = if (isZh) h.nameZh else h.nameEn
                val resolved = InstrumentIdentityResolver.resolve(
                    symbol = h.symbol,
                    market = h.market,
                    assetType = h.assetTypeHint,
                    currencyOverride = h.ccy,
                )
                replaceRow(
                    this,
                    "instruments",
                    ContentValues().apply {
                        put("id", h.instId)
                        put("identity_key", resolved.identityKey)
                        put("market", resolved.market)
                        put("exchange", resolved.exchange)
                        put("standard_symbol", resolved.standardSymbol)
                        put("display_symbol", resolved.displaySymbol)
                        put("asset_type", resolved.assetType)
                        put("name", displayName)
                        put("currency", resolved.currency)
                        put("quote_unit", resolved.quoteUnit)
                        put("trading_timezone", resolved.tradingTimezone)
                        put("provider_symbol_map_json", "{}")
                        put("asset_class", h.assetClass)
                        put("created_at", nowUtc)
                        put("updated_at", nowUtc)
                    },
                )
                replaceRow(
                    this,
                    "assets",
                    ContentValues().apply {
                        put("id", h.assetId)
                        put("instrument_id", h.instId)
                        put("account_id", h.accountId)
                        put("group_id", "grp-demo-inv")
                        put("symbol", resolved.displaySymbol)
                        put("market", resolved.market)
                        put("asset_class", h.assetClass)
                        put("name", displayName)
                        put("currency", resolved.currency)
                        put("quote_unit", resolved.quoteUnit)
                        put("quote_mode", "auto")
                        put("lot_size_scaled", MoneyMath.QTY_SCALE)
                        put("allow_fractional", 1)
                        put("min_trade_minor", 0L)
                        put("default_fee_bps", 0)
                        put("include_in_investment", 1)
                        put("archived", 0)
                        put("created_at", nowUtc)
                        put("updated_at", nowUtc)
                    },
                )

                val grossMinor = MoneyMath.calcGrossMinor(h.qtyScaled, h.buyPriceScaled, h.ccy)
                val baseMinor = MoneyMath.convertCurrencyMinor(grossMinor, h.ccy, "CNY", h.txFxMicros) ?: grossMinor

                // Deposit funding + BUY event
                val depEvtId = "evt-demo-dep-$evtIdx"
                insertEvent(this, depEvtId, "DEPOSIT", buyDate, nowUtc, "Demo funding ${h.symbol}")
                insertCashEntry(
                    db = this,
                    id = "cash-demo-dep-$evtIdx",
                    eventId = depEvtId,
                    accountId = h.accountId,
                    groupId = "grp-demo-inv",
                    includeInv = 1,
                    currency = h.ccy,
                    amountDeltaMinor = grossMinor,
                    txFxMicros = h.txFxMicros,
                    baseAmountMinor = baseMinor,
                    entryRole = "deposit_withdraw",
                )

                val buyEvtId = "evt-demo-buy-$evtIdx"
                insertEvent(this, buyEvtId, "BUY", buyDate, nowUtc, "Demo buy ${h.symbol}")
                insertPositionEntry(
                    db = this,
                    id = "pos-demo-buy-$evtIdx",
                    eventId = buyEvtId,
                    assetId = h.assetId,
                    instId = h.instId,
                    accountId = h.accountId,
                    qtyDeltaScaled = h.qtyScaled,
                    unitPriceScaled = h.buyPriceScaled,
                    grossMinor = grossMinor,
                    feeMinor = 0L,
                    taxMinor = 0L,
                    currency = h.ccy,
                    txFxMicros = h.txFxMicros,
                    baseAmountMinor = baseMinor,
                )
                insertCashEntry(
                    db = this,
                    id = "cash-demo-buy-$evtIdx",
                    eventId = buyEvtId,
                    accountId = h.accountId,
                    groupId = "grp-demo-inv",
                    includeInv = 1,
                    currency = h.ccy,
                    amountDeltaMinor = -grossMinor,
                    txFxMicros = h.txFxMicros,
                    baseAmountMinor = -baseMinor,
                    entryRole = "trade_settlement",
                )
                evtIdx += 1
            }

            // Cash Reserve Wallet balances (CNY 85,000 + USD 6,500)
            insertEvent(this, "evt-demo-cash-cny", "DEPOSIT", buyDate, nowUtc, "Demo CNY cash reserve")
            insertCashEntry(
                db = this,
                id = "cash-demo-reserve-cny",
                eventId = "evt-demo-cash-cny",
                accountId = "acc-demo-cash",
                groupId = "grp-demo-cash",
                includeInv = 1,
                currency = "CNY",
                amountDeltaMinor = 8_500_000L,
                txFxMicros = MoneyMath.FX_SCALE,
                baseAmountMinor = 8_500_000L,
                entryRole = "deposit_withdraw",
            )
            insertEvent(this, "evt-demo-cash-usd", "DEPOSIT", buyDate, nowUtc, "Demo USD cash reserve")
            insertCashEntry(
                db = this,
                id = "cash-demo-reserve-usd",
                eventId = "evt-demo-cash-usd",
                accountId = "acc-demo-us",
                groupId = "grp-demo-inv",
                includeInv = 1,
                currency = "USD",
                amountDeltaMinor = 650_000L,
                txFxMicros = 7_240_000L,
                baseAmountMinor = 4_706_000L,
                entryRole = "deposit_withdraw",
            )

            // 1 Upcoming Mandatory Reserve Obligation (CNY 60,000 due in 20 days -> showcases Investable Cash & What-If Shortfall)
            val dueDate = anchorDate.plusDays(20).toString()
            replaceRow(
                this,
                "obligations",
                ContentValues().apply {
                    put("id", "obl-demo-1")
                    put("name", if (isZh) "季度税费与房贷预留 (Demo)" else "Quarterly Tax & Mortgage Reserve (Demo)")
                    put("kind", "other_mandatory")
                    put("linked_cash_account_id", "acc-demo-cash")
                    put("amount_minor", 6_000_000L)
                    put("currency", "CNY")
                    put("day_of_month", 15)
                    put("repay_mode", "manual")
                    put("active", 1)
                    put("created_at", nowUtc)
                    put("updated_at", nowUtc)
                },
            )
            replaceRow(
                this,
                "obligation_instances",
                ContentValues().apply {
                    put("id", "obli-demo-1")
                    put("obligation_id", "obl-demo-1")
                    put("cycle_key", dueDate.take(7))
                    put("due_date", dueDate)
                    put("expected_amount_minor", 6_000_000L)
                    put("currency", "CNY")
                    put("linked_cash_account_id_snapshot", "acc-demo-cash")
                    put("status", "upcoming")
                },
            )

            // 8 TTM Regular Dividend Receipts across US / CN / HK
            data class DivSeed(
                val id: String,
                val assetId: String,
                val instId: String,
                val accountId: String,
                val daysAgo: Long,
                val grossMinor: Long,
                val taxMinor: Long,
                val ccy: String,
                val fxMicros: Long,
            )
            val divs = listOf(
                DivSeed("div-demo-1", "ast-demo-aapl", "inst-demo-aapl", "acc-demo-us", 310, 2_000L, 200L, "USD", 7_180_000L),
                DivSeed("div-demo-2", "ast-demo-aapl", "inst-demo-aapl", "acc-demo-us", 215, 2_000L, 200L, "USD", 7_200_000L),
                DivSeed("div-demo-3", "ast-demo-aapl", "inst-demo-aapl", "acc-demo-us", 125, 2_000L, 200L, "USD", 7_220_000L),
                DivSeed("div-demo-4", "ast-demo-aapl", "inst-demo-aapl", "acc-demo-us", 35, 2_100L, 210L, "USD", 7_240_000L),
                DivSeed("div-demo-5", "ast-demo-voo", "inst-demo-voo", "acc-demo-us", 190, 7_600L, 760L, "USD", 7_210_000L),
                DivSeed("div-demo-6", "ast-demo-voo", "inst-demo-voo", "acc-demo-us", 95, 7_800L, 780L, "USD", 7_230_000L),
                DivSeed("div-demo-7", "ast-demo-600519", "inst-demo-600519", "acc-demo-cn", 150, 238_820L, 0L, "CNY", MoneyMath.FX_SCALE),
                DivSeed("div-demo-8", "ast-demo-00700", "inst-demo-00700", "acc-demo-hk", 170, 102_000L, 20_400L, "HKD", 925_000L),
            )
            for (d in divs) {
                val dDate = anchorDate.minusDays(d.daysAgo).toString()
                val netMinor = d.grossMinor - d.taxMinor
                val baseMinor = MoneyMath.convertCurrencyMinor(netMinor, d.ccy, "CNY", d.fxMicros) ?: netMinor
                insertEvent(this, d.id, "DIVIDEND", dDate, nowUtc, "Demo regular dividend")
                insertPositionEntry(
                    db = this,
                    id = "pos-${d.id}",
                    eventId = d.id,
                    assetId = d.assetId,
                    instId = d.instId,
                    accountId = d.accountId,
                    qtyDeltaScaled = 0L,
                    unitPriceScaled = 0L,
                    grossMinor = d.grossMinor,
                    feeMinor = 0L,
                    taxMinor = d.taxMinor,
                    currency = d.ccy,
                    txFxMicros = d.fxMicros,
                    baseAmountMinor = baseMinor,
                )
                insertCashEntry(
                    db = this,
                    id = "cash-${d.id}",
                    eventId = d.id,
                    accountId = d.accountId,
                    groupId = "grp-demo-inv",
                    includeInv = 1,
                    currency = d.ccy,
                    amountDeltaMinor = netMinor,
                    txFxMicros = d.fxMicros,
                    baseAmountMinor = baseMinor,
                    entryRole = "dividend",
                )
            }

            // 3 Future Announced Dividend Payouts
            data class AnnSeed(val id: String, val assetId: String, val instId: String, val payDate: String, val perUnit: Long, val estGross: Long, val ccy: String)
            val anns = listOf(
                AnnSeed("ann-demo-aapl", "ast-demo-aapl", "inst-demo-aapl", anchorDate.plusDays(38).toString(), 260_000L, 2_080L, "USD"),
                AnnSeed("ann-demo-voo", "ast-demo-voo", "inst-demo-voo", anchorDate.plusDays(72).toString(), 1_780_000L, 8_010L, "USD"),
                AnnSeed("ann-demo-00700", "ast-demo-00700", "inst-demo-00700", anchorDate.plusDays(140).toString(), 3_600_000L, 108_000L, "HKD"),
            )
            for (ann in anns) {
                replaceRow(
                    this,
                    "income_announcements",
                    ContentValues().apply {
                        put("id", ann.id)
                        put("asset_id", ann.assetId)
                        put("instrument_id", ann.instId)
                        put("kind", "dividend")
                        put("pay_date", ann.payDate)
                        put("per_unit_gross_scaled", ann.perUnit)
                        put("estimated_total_gross_minor", ann.estGross)
                        put("currency", ann.ccy)
                        put("is_special", 0)
                        put("source", "demo_seed_v1")
                        put("created_at", nowUtc)
                    },
                )
            }

            // Default Dividend Tax Rules
            replaceRow(
                this,
                "dividend_tax_rules",
                ContentValues().apply {
                    put("id", "dtax-demo-us")
                    put("scope_kind", "market")
                    put("scope_key", "US")
                    put("withholding_bps", 1000)
                    put("updated_at", nowUtc)
                },
            )
            replaceRow(
                this,
                "dividend_tax_rules",
                ContentValues().apply {
                    put("id", "dtax-demo-hk")
                    put("scope_kind", "market")
                    put("scope_key", "HK")
                    put("withholding_bps", 2000)
                    put("updated_at", nowUtc)
                },
            )

            // Custom Strategy Tags / Goal Buckets
            val tagCore = "tag-demo-core"
            val tagIncome = "tag-demo-income"
            val tagDca = "tag-demo-dca"
            val tags = listOf(
                Triple(tagCore, if (isZh) "核心蓝筹" else "Core Compounders", "#1D7A5F"),
                Triple(tagIncome, if (isZh) "红利现金流" else "Dividend Income", "#2563EB"),
                Triple(tagDca, if (isZh) "长期指数定投" else "Index DCA Bucket", "#B45309"),
            )
            for ((tid, tname, tcolor) in tags) {
                replaceRow(
                    this,
                    "tags",
                    ContentValues().apply {
                        put("id", tid)
                        put("name", tname)
                        put("color", tcolor)
                        put("is_deleted", 0)
                        put("created_at", nowUtc)
                        put("updated_at", nowUtc)
                    },
                )
            }

            val tagLinks = listOf(
                "ast-demo-aapl" to tagCore,
                "ast-demo-msft" to tagCore,
                "ast-demo-00700" to tagCore,
                "ast-demo-600519" to tagIncome,
                "ast-demo-voo" to tagDca,
                "ast-demo-510300" to tagDca,
                "ast-demo-110011" to tagDca,
            )
            tagLinks.forEachIndexed { idx, (aid, tid) ->
                insertWithOnConflict(
                    "entity_tags",
                    null,
                    ContentValues().apply {
                        put("entity_type", "asset")
                        put("entity_id", aid)
                        put("tag_id", tid)
                        put("add_op_id", "demo-tag-op-$idx")
                    },
                    SQLiteDatabase.CONFLICT_IGNORE,
                )
            }

            // Localized AI Weekly Briefs (zh-CN + en)
            val periodLabel = "${anchorDate.minusDays(6)} ~ $anchorDate"
            val briefZh = AiWeeklyBriefEnvelope(
                briefId = "brief-demo-${anchorDate}-zh-CN",
                generatedAt = nowUtc,
                locale = "zh-CN",
                sourceDevice = "Demo Sandbox",
                periodLabel = periodLabel,
                auditIssueCount = 0,
                rebalanceDriftMaxBps = 340,
                upcomingEarningsCount = 2,
                headline = "演示组合近半年 TWRR 跑赢沪深300基准，美股核心仓位略有漂移，现金安全垫覆盖下月预留支出。",
                highlights = listOf(
                    AiWeeklyBriefHighlight("performance", "ok", "净值稳健上行", "过去 185 天时间加权收益保持正向超额，最大回撤控制在个位数区间。"),
                    AiWeeklyBriefHighlight("attribution", "info", "三因子归因清晰", "价格上涨贡献主要收益，美元汇率小幅正向增厚，分红净流入稳定累积。"),
                    AiWeeklyBriefHighlight("dividend", "ok", "未来 12 个月被动现金流可期", "AAPL、VOO 与腾讯控股已公告分红，叠加历史规律股息构成多币种被动现金流。"),
                    AiWeeklyBriefHighlight("rebalance", "warn", "美股权重略高于目标", "受美股科技涨幅影响，美股权重偏离目标约 +3.4%，可用新增定投优先补齐 A 股与债基桶。"),
                ),
                actionItems = listOf(
                    AiWeeklyBriefActionItem("act-demo-1", "medium", "使用压力测试校验美股回调风险", "在深度分析 What-If 沙盒模拟 -30% 美股回调，确认应急现金池仍覆盖房贷预留。", "analytics", "AAPL"),
                    AiWeeklyBriefActionItem("act-demo-2", "low", "查看未来 12 个月分红日历", "核对美股 W-8BEN 10% 与港股通 20% 预扣税假设，跟踪成本收益率 (YoC)。", "income", "VOO"),
                ),
                disclaimer = "演示账本数据仅供参考，不构成投资、税务或法律建议。",
            )
            val briefEn = AiWeeklyBriefEnvelope(
                briefId = "brief-demo-${anchorDate}-en",
                generatedAt = nowUtc,
                locale = "en",
                sourceDevice = "Demo Sandbox",
                periodLabel = periodLabel,
                auditIssueCount = 0,
                rebalanceDriftMaxBps = 340,
                upcomingEarningsCount = 2,
                headline = "Demo portfolio outperformed CSI 300 over 185 days; US equity weight drifted +3.4% above target while cash reserve covers upcoming obligation.",
                highlights = listOf(
                    AiWeeklyBriefHighlight("performance", "ok", "Steady Outperformance", "Unbroken 185-day TWRR tracks ahead of benchmark with contained single-digit max drawdown."),
                    AiWeeklyBriefHighlight("attribution", "info", "Exact 3-Factor Attribution", "Price appreciation drives the majority of gains, supported by mild USD FX tailwind and net dividends."),
                    AiWeeklyBriefHighlight("dividend", "ok", "12M Passive Income Visibility", "Announced payouts for AAPL, VOO, and 00700 supplement trailing regular multi-currency cashflow."),
                ),
                actionItems = listOf(
                    AiWeeklyBriefActionItem("act-demo-en-1", "medium", "Stress-Test US Equity Drawdown", "Run the -30% US Tech shock in What-If Sandbox to verify investable cash resilience.", "analytics", "AAPL"),
                    AiWeeklyBriefActionItem("act-demo-en-2", "low", "Review Dividend Calendar & YoC", "Inspect 12M projected net passive income and withholding tax assumptions.", "income", "VOO"),
                ),
                disclaimer = "Demo sandbox data for illustration only; not investment, tax, or legal advice.",
            )
            for (b in listOf(briefZh, briefEn)) {
                replaceRow(
                    this,
                    "ai_weekly_briefs",
                    ContentValues().apply {
                        put("brief_id", b.briefId)
                        put("schema_version", b.schemaVersion)
                        put("generated_at", b.generatedAt)
                        put("locale", b.locale)
                        put("source_device", b.sourceDevice)
                        put("period_label", b.periodLabel)
                        put("audit_issue_count", b.auditIssueCount)
                        put("rebalance_drift_max_bps", b.rebalanceDriftMaxBps)
                        put("upcoming_earnings_count", b.upcomingEarningsCount)
                        put("headline", b.headline)
                        put("envelope_json", AiWeeklyBriefValidator.encodeEnvelopeJson(b))
                        put("updated_at", nowUtc)
                    },
                )
            }
        }

        // Seed Market Cache DB: quotes, FX, benchmarks (^GSPC, ^NDX, 000300.SH), and 185 continuous daily valuation snapshots!
        cacheDb.transaction {
            val tradeDate = anchorDate.toString()

            // Spot Quotes matching instruments.id
            for (h in holdings) {
                val resolved = InstrumentIdentityResolver.resolve(
                    symbol = h.symbol,
                    market = h.market,
                    assetType = h.assetTypeHint,
                    currencyOverride = h.ccy,
                )
                val bps = MoneyMath.mulDivHalfEven(h.spotPriceScaled - h.prevCloseScaled, MoneyMath.BPS_SCALE, h.prevCloseScaled).toInt()
                replaceRow(
                    this,
                    "quote_snapshots",
                    ContentValues().apply {
                        put("instrument_id", h.instId)
                        put("source", "demo_seed_v1")
                        put("original_symbol", resolved.displaySymbol)
                        put("market", resolved.market)
                        put("currency", resolved.currency)
                        put("price_unit", resolved.quoteUnit)
                        put("price_scaled", h.spotPriceScaled)
                        put("prev_close_scaled", h.prevCloseScaled)
                        put("change_bps", bps)
                        put("price_type", "spot")
                        put("market_trade_date", tradeDate)
                        put("observed_at", nowUtc)
                        put("first_available_at", nowUtc)
                        put("fetched_at", nowUtc)
                        put("quality", "live")
                    },
                )
            }

            // Spot FX Snapshots
            val fxList = listOf(
                Triple("USD/CNY", "USD" to "CNY", 7_240_000L),
                Triple("HKD/CNY", "HKD" to "CNY", 928_000L),
                Triple("JPY/CNY", "JPY" to "CNY", 48_200L),
                Triple("CNY/USD", "CNY" to "USD", 138_122L),
                Triple("HKD/USD", "HKD" to "USD", 128_205L),
            )
            for ((pair, ccys, rate) in fxList) {
                replaceRow(
                    this,
                    "fx_snapshots",
                    ContentValues().apply {
                        put("pair", pair)
                        put("from_currency", ccys.first)
                        put("to_currency", ccys.second)
                        put("rate_micros", rate)
                        put("source", "demo_seed_v1")
                        put("is_cnh_offshore", 0)
                        put("reference_type", "market_spot")
                        put("observed_at", nowUtc)
                        put("first_available_at", nowUtc)
                        put("fetched_at", nowUtc)
                        put("quality", "live")
                    },
                )
            }

            // Benchmark Definitions
            data class BmDef(val id: String, val code: String, val name: String, val ccy: String, val market: String)
            val benchmarks = listOf(
                BmDef("bm-sp500", "^GSPC", "S&P 500", "USD", "US"),
                BmDef("bm-ndx100", "^NDX", "Nasdaq-100", "USD", "US"),
                BmDef("bm-csi300", "000300.SH", "CSI 300", "CNY", "CN_A"),
            )
            for (bm in benchmarks) {
                replaceRow(
                    this,
                    "benchmark_definitions",
                    ContentValues().apply {
                        put("id", bm.id)
                        put("code", bm.code)
                        put("name", bm.name)
                        put("kind", "index_price")
                        put("currency", bm.ccy)
                        put("price_unit", "share")
                        put("symbol", bm.code)
                        put("market", bm.market)
                        put("provider_source", "demo_seed_v1")
                        put("license_note", "Demo deterministic series")
                        put("is_builtin", 1)
                        put("active", 1)
                        put("created_at", nowUtc)
                        put("updated_at", nowUtc)
                    },
                )
            }

            // 185 Continuous Calendar Days of Portfolio Valuation Snapshots + Benchmarks + FX History
            val totalDays = 185
            val basePortMinor = 96_000_000L // CNY 960,000 starting portfolio
            val baseSp500 = 5_420_000_000L
            val baseNdx = 19_200_000_000L
            val baseCsi = 3_760_000_000L

            for (i in 0..totalDays) {
                val d = anchorDate.minusDays((totalDays - i).toLong()).toString()
                val progress = i.toDouble() / totalDays.toDouble()
                val wave1 = sin(i * 0.14) * 0.022 + sin(i * 0.045) * 0.018
                val portMult = 1.0 + 0.135 * progress + wave1
                val spMult = 1.0 + 0.105 * progress + sin(i * 0.12 + 0.5) * 0.020
                val ndxMult = 1.0 + 0.128 * progress + sin(i * 0.15 + 1.0) * 0.028
                val csiMult = 1.0 + 0.068 * progress + sin(i * 0.11 + 2.0) * 0.024

                val nwMinor = (basePortMinor * portMult).toLong()
                val bodFlow = if (i == 60 || i == 120) 2_500_000L else 0L
                val cumulativeFlowAdj = (if (i >= 60) 2_500_000L else 0L) + (if (i >= 120) 2_500_000L else 0L)
                val finalNw = nwMinor + cumulativeFlowAdj

                for (scope in listOf("investment", "net_worth")) {
                    replaceRow(
                        this,
                        "valuation_snapshots",
                        ContentValues().apply {
                            put("id", "vsnap-demo-${scope}-$i")
                            put("scope", scope)
                            put("group_scope_key", "ALL")
                            put("snapshot_date", d)
                            put("base_currency", "CNY")
                            put("rules_version", 1)
                            put("valuation_as_of", d)
                            put("total_assets_minor", finalNw)
                            put("total_liabilities_minor", 0L)
                            put("net_worth_minor", finalNw)
                            put("bod_external_cashflow_minor", bodFlow)
                            put("recalc_dirty", 0)
                        },
                    )
                }

                replaceRow(
                    this,
                    "benchmark_points",
                    ContentValues().apply {
                        put("benchmark_id", "bm-sp500")
                        put("point_date", d)
                        put("value_scaled", (baseSp500 * spMult).toLong())
                        put("currency", "USD")
                        put("source", "demo_seed_v1")
                        put("is_manual", 0)
                        put("first_available_at", nowUtc)
                    },
                )
                replaceRow(
                    this,
                    "benchmark_points",
                    ContentValues().apply {
                        put("benchmark_id", "bm-ndx100")
                        put("point_date", d)
                        put("value_scaled", (baseNdx * ndxMult).toLong())
                        put("currency", "USD")
                        put("source", "demo_seed_v1")
                        put("is_manual", 0)
                        put("first_available_at", nowUtc)
                    },
                )
                replaceRow(
                    this,
                    "benchmark_points",
                    ContentValues().apply {
                        put("benchmark_id", "bm-csi300")
                        put("point_date", d)
                        put("value_scaled", (baseCsi * csiMult).toLong())
                        put("currency", "CNY")
                        put("source", "demo_seed_v1")
                        put("is_manual", 0)
                        put("first_available_at", nowUtc)
                    },
                )

                val usdCny = (7_180_000L + (60_000.0 * progress + sin(i * 0.08) * 18_000.0).toLong()).coerceAtLeast(6_800_000L)
                val hkdCny = (922_000L + (6_000.0 * progress + sin(i * 0.08) * 2_000.0).toLong()).coerceAtLeast(880_000L)
                replaceRow(
                    this,
                    "fx_history",
                    ContentValues().apply {
                        put("pair", "USD/CNY")
                        put("rate_date", d)
                        put("rate_micros", usdCny)
                        put("source", "demo_seed_v1")
                        put("is_cnh_offshore", 0)
                        put("observed_at", nowUtc)
                        put("first_available_at", nowUtc)
                        put("is_manual", 0)
                    },
                )
                replaceRow(
                    this,
                    "fx_history",
                    ContentValues().apply {
                        put("pair", "HKD/CNY")
                        put("rate_date", d)
                        put("rate_micros", hkdCny)
                        put("source", "demo_seed_v1")
                        put("is_cnh_offshore", 0)
                        put("observed_at", nowUtc)
                        put("first_available_at", nowUtc)
                        put("is_manual", 0)
                    },
                )
            }
        }
    }

    private fun replaceRow(db: SQLiteDatabase, table: String, cv: ContentValues) {
        db.insertWithOnConflict(table, null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun insertMeta(db: SQLiteDatabase, key: String, valueJson: String, nowUtc: String) {
        replaceRow(
            db,
            "app_meta",
            ContentValues().apply {
                put("key", key)
                put("value_json", valueJson)
                put("updated_at", nowUtc)
            },
        )
    }

    private fun insertEvent(
        db: SQLiteDatabase,
        id: String,
        eventType: String,
        businessDate: String,
        recordedAtUtc: String,
        note: String,
    ) {
        replaceRow(
            db,
            "ledger_events",
            ContentValues().apply {
                put("id", id)
                put("event_type", eventType)
                put("business_date", businessDate)
                put("op_priority_rank", 50)
                put("operation_hash", "demo-hash-$id")
                put("recorded_at_utc", recordedAtUtc)
                put("source", "manual")
                put("content_fingerprint", "demo-fp-$id")
                put("note", note)
                put("materialized_status", "active")
            },
        )
    }

    private fun insertPositionEntry(
        db: SQLiteDatabase,
        id: String,
        eventId: String,
        assetId: String,
        instId: String,
        accountId: String,
        qtyDeltaScaled: Long,
        unitPriceScaled: Long,
        grossMinor: Long,
        feeMinor: Long,
        taxMinor: Long,
        currency: String,
        txFxMicros: Long,
        baseAmountMinor: Long,
    ) {
        replaceRow(
            db,
            "position_entries",
            ContentValues().apply {
                put("id", id)
                put("event_id", eventId)
                put("asset_id", assetId)
                put("instrument_id", instId)
                put("account_id", accountId)
                put("group_id_snapshot", "grp-demo-inv")
                put("include_in_investment_snapshot", 1)
                put("quantity_delta_scaled", qtyDeltaScaled)
                put("unit_price_scaled", unitPriceScaled)
                put("gross_amount_minor", grossMinor)
                put("fee_minor", feeMinor)
                put("tax_minor", taxMinor)
                put("currency", currency)
                put("tx_fx_rate_micros", txFxMicros)
                put("base_amount_minor", baseAmountMinor)
                put("pending_status", "settled")
            },
        )
    }

    private fun insertCashEntry(
        db: SQLiteDatabase,
        id: String,
        eventId: String,
        accountId: String,
        groupId: String,
        includeInv: Int,
        currency: String,
        amountDeltaMinor: Long,
        txFxMicros: Long,
        baseAmountMinor: Long,
        entryRole: String,
    ) {
        replaceRow(
            db,
            "cash_entries",
            ContentValues().apply {
                put("id", id)
                put("event_id", eventId)
                put("account_id", accountId)
                put("group_id_snapshot", groupId)
                put("include_in_investment_snapshot", includeInv)
                put("currency", currency)
                put("amount_delta_minor", amountDeltaMinor)
                put("tx_fx_rate_micros", txFxMicros)
                put("base_amount_minor", baseAmountMinor)
                put("settlement_status", "settled")
                put("entry_role", entryRole)
            },
        )
    }

    companion object {
        const val DEMO_LEDGER_DB_NAME = "gildstep_demo.db"
        const val DEMO_CACHE_DB_NAME = "gildstep_demo_market_cache.db"
    }
}
