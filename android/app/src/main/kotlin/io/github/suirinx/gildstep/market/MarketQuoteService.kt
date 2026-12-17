package io.github.suirinx.gildstep.market

import android.content.ContentValues
import android.database.sqlite.SQLiteDatabase
import io.github.suirinx.gildstep.data.database.MarketCacheDbHelper
import io.github.suirinx.gildstep.domain.money.InstrumentIdentity
import io.github.suirinx.gildstep.domain.money.MoneyMath
import io.github.suirinx.gildstep.market.models.MarketQuoteRedlines
import io.github.suirinx.gildstep.market.models.MarketRedlineException
import io.github.suirinx.gildstep.market.models.UnifiedFxQuote
import io.github.suirinx.gildstep.market.models.UnifiedQuote
import io.github.suirinx.gildstep.market.providers.CnFundOfficialNavProvider
import io.github.suirinx.gildstep.market.providers.CryptoProvider
import io.github.suirinx.gildstep.market.providers.EastMoneyProvider
import io.github.suirinx.gildstep.market.providers.FxProvider
import io.github.suirinx.gildstep.market.providers.TencentProvider
import io.github.suirinx.gildstep.market.providers.YahooProvider
import io.github.suirinx.gildstep.model.MarketDataSourcePreference
import io.github.suirinx.gildstep.model.QuoteHistoryRecord
import io.github.suirinx.gildstep.model.UsMarketDataSource
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient

sealed interface FxResolutionResult {
    data class Available(val quote: UnifiedFxQuote) : FxResolutionResult

    /** Redline #5: Explicit unavailability — NEVER falls back to silent `1:1`! */
    data class Unavailable(val pair: String, val reason: String) : FxResolutionResult
}

data class QuoteBatchRefreshReport(
    val fetchedQuotes: Map<String, UnifiedQuote>,
    val failedInstrumentIds: List<String>,
    val fetchedFx: Map<String, UnifiedFxQuote>,
    val unavailableFxPairs: List<String>,
    val completedAtUtc: String,
)

/**
 * Independent Real-Time Quotes & FX Engine (Task 13-android & Spec §5.5):
 * - Runs completely standalone on Android (zero dependency on Desktop!).
 * - Uses ONLY `MARKET_DATA_POLICY` (zero sync/OAuth credentials).
 * - Bounded concurrency (`Semaphore`), per-request & batch timeouts, per-source [CircuitBreaker].
 * - Enforces all 8 financial redlines including:
 *   - Redline #1: `GOLD_CN` (`CNY/gram`) vs `GOLD_INTL` (`USD/oz`)
 *   - Redline #2: Zero futures/perpetual substitution for spot
 *   - Redline #3: Explicit `USD` vs `USDT` quote currency tracking
 *   - Redline #4: Explicit `CNY` vs `CNH` offshore FX distinction
 *   - Redline #5: ZERO silent `1:1` FX fallback!
 *   - Redline #6: Explicit `JPY/100` normalization
 *   - Redline #7: Official confirmed OTC fund NAV vs non-persisted intraday estimated NAV
 *   - Redline #8: `first_available_at` persisted on `quote_history` & `fx_history` (no look-ahead bias!)
 */
class MarketQuoteService(
    private val marketCacheDbHelper: MarketCacheDbHelper?,
    private val sharedMarketDataClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.MARKET_DATA_POLICY, 6_000L, 6_000L),
    private val eastMoneyProvider: EastMoneyProvider = EastMoneyProvider(client = sharedMarketDataClient),
    private val tencentProvider: TencentProvider = TencentProvider(client = sharedMarketDataClient),
    private val yahooProvider: YahooProvider = YahooProvider(client = sharedMarketDataClient),
    private val cnFundNavProvider: CnFundOfficialNavProvider = CnFundOfficialNavProvider(client = sharedMarketDataClient),
    private val cryptoProvider: CryptoProvider = CryptoProvider(client = sharedMarketDataClient),
    private val fxProvider: FxProvider = FxProvider(client = sharedMarketDataClient),
    val circuitBreaker: CircuitBreaker = CircuitBreaker(),
    private val maxConcurrency: Int = 4,
    private val perRequestTimeoutMs: Long = 6_000L,
    private val batchTimeoutMs: Long = 20_000L,
    private val onCacheUpdated: () -> Unit = {},
    private val getUsMarketDataSource: () -> UsMarketDataSource = { UsMarketDataSource.PUBLIC },
    private val getMarketDataSourcePreference: () -> MarketDataSourcePreference = { MarketDataSourcePreference.AUTO },
    private val schwabQuoteProvider: (suspend (InstrumentIdentity) -> UnifiedQuote?)? = null,
) {
    private val semaphore = Semaphore(maxConcurrency)

    suspend fun fetchQuote(identity: InstrumentIdentity): UnifiedQuote? {
        // Redline #2: Reject futures/perpetuals before hitting any network
        MarketQuoteRedlines.assertNotFuturesOrPerpetual(identity.standardSymbol)

        val sourcePref = getMarketDataSourcePreference()
        val emStep = eastMoneyProvider.sourceId to suspend { eastMoneyProvider.fetchQuote(identity) }
        val tcStep = tencentProvider.sourceId to suspend { tencentProvider.fetchQuote(identity) }
        val yhStep = yahooProvider.sourceId to suspend { yahooProvider.fetchQuote(identity) }

        val steps: List<Pair<String, suspend () -> UnifiedQuote?>> = when (identity.market) {
            "CN_A", "CN_ETF", "HK" -> when (sourcePref) {
                MarketDataSourcePreference.TENCENT -> listOf(tcStep, emStep, yhStep)
                MarketDataSourcePreference.YAHOO -> listOf(yhStep, tcStep, emStep)
                MarketDataSourcePreference.EASTMONEY -> listOf(emStep, tcStep, yhStep)
                MarketDataSourcePreference.AUTO -> listOf(emStep, tcStep, yhStep)
            }

            "CN_OTC_FUND" -> listOf(
                cnFundNavProvider.sourceId to { cnFundNavProvider.fetchOfficialNav(identity) },
            )

            "US" -> buildList {
                // Opt-in US official broker quote routing (T25): ordinary holdings stay strictly on public
                // Yahoo/Tencent feeds by default (`UsMarketDataSource.PUBLIC`) until user explicitly enables Schwab!
                if (getUsMarketDataSource() == UsMarketDataSource.SCHWAB && schwabQuoteProvider != null) {
                    add("schwab" to { schwabQuoteProvider.invoke(identity) })
                }
                when (sourcePref) {
                    MarketDataSourcePreference.TENCENT -> {
                        add(tcStep)
                        add(yhStep)
                    }
                    MarketDataSourcePreference.EASTMONEY -> {
                        add(emStep)
                        add(tcStep)
                        add(yhStep)
                    }
                    else -> {
                        add(yhStep)
                        add(tcStep)
                    }
                }
            }

            "JP", "KR" -> listOf(
                yahooProvider.sourceId to { yahooProvider.fetchQuote(identity) },
            )

            "GOLD_CN" -> listOf(
                eastMoneyProvider.sourceId to { eastMoneyProvider.fetchQuote(identity) },
            )

            "GOLD_INTL" -> listOf(
                yahooProvider.sourceId to { yahooProvider.fetchQuote(identity) },
                eastMoneyProvider.sourceId to { eastMoneyProvider.fetchQuote(identity) },
            )

            "CRYPTO" -> listOf(
                "okx" to { cryptoProvider.fetchFromOkx(identity) },
                "binance" to { cryptoProvider.fetchFromBinance(identity) },
                "coingecko" to { cryptoProvider.fetchFromCoinGecko(identity) },
            )

            else -> emptyList()
        }

        for ((sourceName, fetcher) in steps) {
            if (!circuitBreaker.allowRequest(sourceName)) continue
            var threwException = false
            val quote = try {
                withTimeout(perRequestTimeoutMs) { fetcher() }
            } catch (e: MarketRedlineException) {
                throw e
            } catch (_: Exception) {
                threwException = true
                null
            }
            if (quote != null) {
                circuitBreaker.recordSuccess(sourceName)
                persistQuoteIfConfirmed(quote)
                return quote
            } else {
                // Record failure strictly ONCE per attempt (eliminates double-counting!)
                circuitBreaker.recordFailure(sourceName)
                if (threwException) continue
            }
        }
        return null
    }

    /**
     * Resolves an FX rate `1 [fromCurrency] -> [toCurrency]`.
     * Strictly enforces Redline #5: NEVER falls back to `1:1` when providers & cache are unavailable!
     */
    suspend fun fetchFxRate(
        fromCurrency: String,
        toCurrency: String,
        useOffshoreCnh: Boolean = false,
    ): FxResolutionResult {
        val from = fromCurrency.uppercase()
        val to = toCurrency.uppercase()
        val pairLabel = if (useOffshoreCnh && to == "CNY") "$from/CNH"
        else if (useOffshoreCnh && from == "CNY") "CNH/$to"
        else "$from/$to"

        if (from == to && !useOffshoreCnh) {
            val ts = Instant.now().toString()
            return FxResolutionResult.Available(
                UnifiedFxQuote(
                    pair = "$from/$to",
                    fromCurrency = from,
                    toCurrency = to,
                    rateMicros = MoneyMath.FX_SCALE,
                    source = "identity",
                    isCnhOffshore = false,
                    referenceType = "market_spot",
                    observedAt = ts,
                    firstAvailableAt = ts,
                    fetchedAt = ts,
                    quality = "live",
                ),
            )
        }

        val steps: List<Pair<String, suspend () -> UnifiedFxQuote?>> = if (useOffshoreCnh || from == "CNH" || to == "CNH") {
            listOf("yahoo_fx" to { fxProvider.fetchFromYahooFx(from, to, useOffshoreCnh = true) })
        } else {
            listOf(
                "frankfurter_ecb" to { fxProvider.fetchFromFrankfurter(from, to) },
                "open_er_api" to { fxProvider.fetchFromOpenErApi(from, to) },
                "yahoo_fx" to { fxProvider.fetchFromYahooFx(from, to, useOffshoreCnh = false) },
            )
        }

        for ((sourceName, fetcher) in steps) {
            if (!circuitBreaker.allowRequest(sourceName)) continue
            val fx = try {
                withTimeout(perRequestTimeoutMs) { fetcher() }
            } catch (_: Exception) {
                null
            }
            if (fx != null) {
                circuitBreaker.recordSuccess(sourceName)
                persistFx(fx)
                return FxResolutionResult.Available(fx)
            } else {
                circuitBreaker.recordFailure(sourceName)
            }
        }

        // Check cached stale FX snapshot before reporting Unavailable (STILL never fabricates 1:1!)
        val cached = loadCachedFx(pairLabel)
        if (cached != null) {
            return FxResolutionResult.Available(cached.copy(quality = "cached_stale"))
        }

        return FxResolutionResult.Unavailable(
            pair = pairLabel,
            reason = "FX rate unavailable across all providers and local cache (zero 1:1 fallback enforced)",
        )
    }

    /**
     * Bounded-concurrency batch refresh for a list of instruments and currency pairs.
     */
    suspend fun refreshBatch(
        instruments: List<InstrumentIdentity>,
        fxPairs: List<Pair<String, String>> = emptyList(),
    ): QuoteBatchRefreshReport {
        val fetchedQuotes = linkedMapOf<String, UnifiedQuote>()
        val failedIds = mutableListOf<String>()
        val fetchedFx = linkedMapOf<String, UnifiedFxQuote>()
        val unavailableFx = mutableListOf<String>()

        withTimeoutOrNull(batchTimeoutMs) {
            coroutineScope {
                val quoteJobs = instruments.map { inst ->
                    async(Dispatchers.IO) {
                        semaphore.withPermit {
                            inst.identityKey to runCatching { fetchQuote(inst) }.getOrNull()
                        }
                    }
                }
                val fxJobs = fxPairs.distinct().map { (from, to) ->
                    async(Dispatchers.IO) {
                        semaphore.withPermit {
                            "$from/$to" to fetchFxRate(from, to)
                        }
                    }
                }
                for ((id, q) in quoteJobs.awaitAll()) {
                    if (q != null) fetchedQuotes[id] = q else failedIds += id
                }
                for ((pair, res) in fxJobs.awaitAll()) {
                    when (res) {
                        is FxResolutionResult.Available -> fetchedFx[pair] = res.quote
                        is FxResolutionResult.Unavailable -> unavailableFx += pair
                    }
                }
            }
        }

        if (fetchedQuotes.isNotEmpty() || fetchedFx.isNotEmpty()) {
            onCacheUpdated()
        }

        return QuoteBatchRefreshReport(
            fetchedQuotes = fetchedQuotes,
            failedInstrumentIds = failedIds,
            fetchedFx = fetchedFx,
            unavailableFxPairs = unavailableFx,
            completedAtUtc = Instant.now().toString(),
        )
    }

    /**
     * Redline #8: Queries `quote_history` strictly excluding any point where `first_available_at > valuationAsOfUtc`
     * so historical Point-in-Time / Time Machine replay NEVER suffers from look-ahead bias!
     */
    suspend fun queryPointInTimeQuote(
        instrumentId: String,
        asOfDate: String,
        valuationAsOfUtc: String,
    ): QuoteHistoryRecord? = withContext(Dispatchers.IO) {
        val db = marketCacheDbHelper?.readableDatabase ?: return@withContext null
        db.rawQuery(
            """
            SELECT id, instrument_id, market_trade_date, observed_at, first_available_at,
                   price_scaled, prev_close_scaled, currency, price_unit, price_type, source
            FROM quote_history
            WHERE instrument_id = ?
              AND market_trade_date <= ?
              AND first_available_at <= ?
            ORDER BY market_trade_date DESC, first_available_at DESC
            LIMIT 1
            """.trimIndent(),
            arrayOf(instrumentId, asOfDate, valuationAsOfUtc),
        ).use { c ->
            if (!c.moveToFirst()) null else QuoteHistoryRecord(
                id = c.getString(0),
                instrumentId = c.getString(1),
                marketTradeDate = c.getString(2),
                observedAt = c.getString(3),
                firstAvailableAt = c.getString(4),
                priceScaled = c.getLong(5),
                prevCloseScaled = if (c.isNull(6)) null else c.getLong(6),
                currency = c.getString(7),
                priceUnit = c.getString(8),
                priceType = c.getString(9),
                source = c.getString(10),
            )
        }
    }

    suspend fun persistQuoteIfConfirmed(quote: UnifiedQuote) = withContext(Dispatchers.IO) {
        // Redline #7: Intraday estimated NAV is NEVER written into confirmed quote_snapshots / quote_history!
        if (quote.isEstimatedNav || quote.priceType == "estimated_nav") return@withContext
        val db = marketCacheDbHelper?.writableDatabase ?: return@withContext

        val snapCv = ContentValues().apply {
            put("instrument_id", quote.instrumentId)
            put("source", quote.source)
            put("original_symbol", quote.originalSymbol)
            put("market", quote.market)
            put("currency", quote.currency)
            put("price_unit", quote.priceUnit)
            put("price_scaled", quote.priceScaled)
            put("prev_close_scaled", quote.prevCloseScaled)
            put("change_bps", quote.changeBps)
            put("price_type", quote.priceType)
            put("market_trade_date", quote.marketTradeDate)
            put("observed_at", quote.observedAt ?: "unknown")
            put("first_available_at", quote.firstAvailableAt)
            put("fetched_at", quote.fetchedAt)
            put("quality", quote.quality)
            put("quote_currency_raw", quote.quoteCurrencyRaw)
            put("nav_date", quote.navDate)
        }
        db.insertWithOnConflict("quote_snapshots", null, snapCv, SQLiteDatabase.CONFLICT_REPLACE)

        val histCv = ContentValues().apply {
            put("id", "qh-${UUID.randomUUID().toString().take(12)}")
            put("instrument_id", quote.instrumentId)
            put("market_trade_date", quote.marketTradeDate)
            put("observed_at", quote.observedAt ?: "unknown")
            put("first_available_at", quote.firstAvailableAt)
            put("price_scaled", quote.priceScaled)
            put("prev_close_scaled", quote.prevCloseScaled)
            put("currency", quote.currency)
            put("price_unit", quote.priceUnit)
            put("price_type", quote.priceType)
            put("source", quote.source)
            put("is_stale", 0)
            put("is_manual", if (quote.priceType == "manual") 1 else 0)
            put("created_at", quote.fetchedAt)
        }
        db.insertWithOnConflict("quote_history", null, histCv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    suspend fun persistFx(fx: UnifiedFxQuote) = withContext(Dispatchers.IO) {
        val db = marketCacheDbHelper?.writableDatabase ?: return@withContext
        val snapCv = ContentValues().apply {
            put("pair", fx.pair)
            put("from_currency", fx.fromCurrency)
            put("to_currency", fx.toCurrency)
            put("rate_micros", fx.rateMicros)
            put("source", fx.source)
            put("is_cnh_offshore", if (fx.isCnhOffshore) 1 else 0)
            put("reference_type", fx.referenceType)
            put("observed_at", fx.observedAt ?: "unknown")
            put("first_available_at", fx.firstAvailableAt)
            put("fetched_at", fx.fetchedAt)
            put("quality", fx.quality)
        }
        db.insertWithOnConflict("fx_snapshots", null, snapCv, SQLiteDatabase.CONFLICT_REPLACE)

        val rateDate = (fx.observedAt ?: fx.fetchedAt).take(10)
        val histCv = ContentValues().apply {
            put("pair", fx.pair)
            put("rate_date", rateDate)
            put("rate_micros", fx.rateMicros)
            put("source", fx.source)
            put("is_cnh_offshore", if (fx.isCnhOffshore) 1 else 0)
            put("observed_at", fx.observedAt ?: "unknown")
            put("first_available_at", fx.firstAvailableAt)
            put("is_manual", if (fx.referenceType == "manual") 1 else 0)
        }
        db.insertWithOnConflict("fx_history", null, histCv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private suspend fun loadCachedFx(pair: String): UnifiedFxQuote? = withContext(Dispatchers.IO) {
        val db = marketCacheDbHelper?.readableDatabase ?: return@withContext null
        db.rawQuery(
            """
            SELECT pair, from_currency, to_currency, rate_micros, source, is_cnh_offshore,
                   reference_type, observed_at, first_available_at, fetched_at, quality
            FROM fx_snapshots
            WHERE pair = ?
            """.trimIndent(),
            arrayOf(pair),
        ).use { c ->
            if (!c.moveToFirst()) null else UnifiedFxQuote(
                pair = c.getString(0),
                fromCurrency = c.getString(1),
                toCurrency = c.getString(2),
                rateMicros = c.getLong(3),
                source = c.getString(4),
                isCnhOffshore = c.getInt(5) == 1,
                referenceType = c.getString(6),
                observedAt = c.getString(7).takeUnless { it == "unknown" },
                firstAvailableAt = c.getString(8),
                fetchedAt = c.getString(9),
                quality = c.getString(10),
            )
        }
    }
}
