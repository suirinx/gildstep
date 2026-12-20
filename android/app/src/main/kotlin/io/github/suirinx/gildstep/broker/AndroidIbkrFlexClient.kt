package io.github.suirinx.gildstep.broker

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import io.github.suirinx.gildstep.crypto.SecretCipher
import io.github.suirinx.gildstep.sync.NetworkPolicies
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.NetworkPolicyViolationException
import io.github.suirinx.gildstep.sync.PolicyValidationOptions
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.StringReader
import java.net.URI
import java.time.Instant
import java.util.Locale
import javax.xml.XMLConstants
import javax.xml.parsers.DocumentBuilderFactory
import javax.xml.parsers.ParserConfigurationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.w3c.dom.Document
import org.w3c.dom.Element
import org.xml.sax.InputSource

@Serializable
data class IbkrFlexStatementResult(
    val account: BrokerAccountSnapshot,
    val transactions: List<BrokerTransactionItem>,
    val rawReferenceCode: String,
    val accounts: List<BrokerAccountSnapshot> = listOf(account),
    val corporateActionsCount: Int = 0,
)

/**
 * Native Android Interactive Brokers (IBKR) Flex Web Service v3 read-only client.
 *
 * Security invariants:
 * - Encrypts `flexToken`, `queryId`, and `accountLabel` via [SecretCipher] inside
 *   `"gildstep_ibkr_flex_secrets"` — zero plaintext credentials on disk.
 * - Fails closed (`BrokerApiException("KEYSTORE_LOCKED", ...)`) whenever [isKeystoreLocked] is true.
 * - Validates BOTH Step 1 (`SendRequest`) and Step 2 (`<Url>` returned by IBKR) via
 *   [NetworkPolicies.assertOutboundUrl] (`BROKER_API_POLICY`) AND strictly restricts non-test hosts
 *   to `ndcdyn.interactivebrokers.com` / `gdcdyn.interactivebrokers.com`, blocking SSRF / token exfil.
 * - Parses XML with XXE protections enabled (`disallow-doctype-decl`, external entities disabled,
 *   empty EntityResolver, and explicit pre-parse DOCTYPE/ENTITY rejection).
 */
class AndroidIbkrFlexClient(
    context: Context,
    private val secretCipher: SecretCipher,
    private val isKeystoreLocked: () -> Boolean = { false },
    baseUrl: String = DEFAULT_BASE_URL,
    private val policyOptions: PolicyValidationOptions = PolicyValidationOptions(),
    private val okHttpClient: OkHttpClient = NetworkPolicies.buildClient(NetworkPolicyId.BROKER_API_POLICY),
    private val retryDelayMs: Long = 1_500L,
) {
    private val prefs: SharedPreferences =
        (context.applicationContext ?: context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    private val normalizedBaseUrl: String = baseUrl.trim().trimEnd('/')
    private val credentialLock = Any()
    private var credentialVersion = 0L

    fun saveFlexCredentials(flexToken: String, queryId: String) {
        assertKeystoreUnlocked()
        val cleanToken = flexToken.trim()
        val cleanQueryId = queryId.trim()
        if (cleanToken.isEmpty() || cleanQueryId.isEmpty()) {
            throw BrokerApiException(
                errorCode = "INVALID_CREDENTIALS",
                message = "IBKR Flex token and queryId must not be blank",
            )
        }
        synchronized(credentialLock) {
            val encryptedToken = encrypt(cleanToken)
            val encryptedQuery = encrypt(cleanQueryId)
            prefs.edit {
                putString(KEY_FLEX_TOKEN, encryptedToken)
                putString(KEY_QUERY_ID, encryptedQuery)
                remove(KEY_ACCOUNT_LABEL)
            }
            credentialVersion++
        }
    }

    fun getConnectionStatus(): BrokerConnectionStatus {
        if (isKeystoreLocked()) {
            return BrokerConnectionStatus(
                provider = BrokerProviderId.IBKR_FLEX,
                connected = false,
                accountLabel = null,
                tokenExpiresAtEpochMs = null,
                lastError = "KEYSTORE_LOCKED",
            )
        }
        return try {
            val token = loadDecrypted(KEY_FLEX_TOKEN)
            val queryId = loadDecrypted(KEY_QUERY_ID)
            val savedLabel = loadDecrypted(KEY_ACCOUNT_LABEL)
            val connected = !token.isNullOrBlank() && !queryId.isNullOrBlank()
            val label = savedLabel ?: if (connected) "IBKR Flex #$queryId" else null
            BrokerConnectionStatus(
                provider = BrokerProviderId.IBKR_FLEX,
                connected = connected,
                accountLabel = label,
                tokenExpiresAtEpochMs = null,
                lastError = null,
            )
        } catch (e: BrokerApiException) {
            BrokerConnectionStatus(
                provider = BrokerProviderId.IBKR_FLEX,
                connected = false,
                accountLabel = null,
                tokenExpiresAtEpochMs = null,
                lastError = e.errorCode,
            )
        }
    }

    fun disconnect() {
        synchronized(credentialLock) {
            credentialVersion++
            prefs.edit { clear() }
        }
    }

    suspend fun fetchStatement(
        maxRetries: Int = 4,
        scopes: IbkrFlexReadableScopes = IbkrFlexReadableScopes(),
    ): IbkrFlexStatementResult = withContext(Dispatchers.IO) {
        // P1 #6: Short-circuit BEFORE any network call when ALL 5 Flex sections are disabled!
        if (!scopes.openPositions &&
            !scopes.trades &&
            !scopes.cashTransactions &&
            !scopes.corporateActions &&
            !scopes.accountSummary
        ) {
            throw BrokerApiException(
                errorCode = "DISABLED_BY_USER",
                message = "All IBKR Flex readable sections are disabled by user; skipping Flex network request",
            )
        }
        assertKeystoreUnlocked()
        val (token, queryId, generation) = synchronized(credentialLock) {
            Triple(loadDecrypted(KEY_FLEX_TOKEN), loadDecrypted(KEY_QUERY_ID), credentialVersion)
        }
        if (token.isNullOrBlank() || queryId.isNullOrBlank()) {
            throw BrokerApiException(
                errorCode = "NOT_CONFIGURED",
                message = "IBKR Flex token and queryId must be configured first",
            )
        }

        // Step 1: SendRequest
        val sendUrl = buildString {
            append(normalizedBaseUrl)
            append("/AccountManagement/FlexWebService/SendRequest?t=")
            append(BrokerParsingUtils.urlEncode(token))
            append("&q=")
            append(BrokerParsingUtils.urlEncode(queryId))
            append("&v=3")
        }
        assertIbkrUrl(sendUrl)
        val sendXml = executeXmlGet(sendUrl)
        val sendDoc = parseXmlSecurely(sendXml)

        val sendStatus = sendDoc.firstTagText("Status").orEmpty()
        if (!sendStatus.equals("Success", ignoreCase = true)) {
            val errCode = sendDoc.firstTagText("ErrorCode") ?: "UNKNOWN"
            val errMsg = sendDoc.firstTagText("ErrorMessage") ?: "SendRequest failed"
            throw BrokerApiException(
                errorCode = "IBKR_FLEX_$errCode",
                message = "IBKR Flex SendRequest failed (code $errCode): $errMsg",
            )
        }

        val referenceCode = sendDoc.firstTagText("ReferenceCode")
            ?: throw BrokerApiException(
                errorCode = "IBKR_FLEX_MISSING_REF",
                message = "IBKR Flex SendRequest succeeded but returned no ReferenceCode",
            )

        // Step 2: Validate returned <Url> strictly before attaching token & calling GetStatement
        val rawDownloadUrl = sendDoc.firstTagText("Url")
            ?: "$normalizedBaseUrl/AccountManagement/FlexWebService/GetStatement"
        val validatedDownloadUri = assertIbkrUrl(rawDownloadUrl)
        val cleanDownloadBase = buildCleanBaseEndpoint(validatedDownloadUri)
        val getUrl = buildString {
            append(cleanDownloadBase)
            append("?q=")
            append(BrokerParsingUtils.urlEncode(referenceCode))
            append("&t=")
            append(BrokerParsingUtils.urlEncode(token))
            append("&v=3")
        }
        assertIbkrUrl(getUrl)

        val boundedRetries = maxRetries.coerceAtLeast(0)
        val safeDelayMs = retryDelayMs.coerceAtLeast(0L)

        for (attempt in 0..boundedRetries) {
            val stmtXml = executeXmlGet(getUrl)
            val stmtDoc = parseXmlSecurely(stmtXml)
            val rootTag = stmtDoc.documentElement?.tagName.orEmpty()

            if (rootTag.equals("FlexStatementResponse", ignoreCase = true)) {
                val status = stmtDoc.firstTagText("Status").orEmpty()
                val errCode = stmtDoc.firstTagText("ErrorCode").orEmpty()
                val errMsg = stmtDoc.firstTagText("ErrorMessage") ?: "GetStatement failed"

                if (errCode == ERROR_CODE_STATEMENT_GENERATING) {
                    if (attempt < boundedRetries) {
                        if (safeDelayMs > 0L) {
                            delay(safeDelayMs)
                        }
                        continue
                    }
                    throw BrokerApiException(
                        errorCode = "IBKR_FLEX_1019",
                        message = "IBKR Flex statement still generating after $boundedRetries retries: $errMsg",
                    )
                }

                if (status.equals("Fail", ignoreCase = true) || (errCode.isNotEmpty() && errCode != "0")) {
                    throw BrokerApiException(
                        errorCode = "IBKR_FLEX_${errCode.ifEmpty { "FAIL" }}",
                        message = "IBKR Flex GetStatement failed (code ${errCode.ifEmpty { "unknown" }}): $errMsg",
                    )
                }
            }

            val parsed = parseFlexQueryResponse(stmtDoc, referenceCode, scopes)
            synchronized(credentialLock) {
                if (credentialVersion != generation) {
                    throw BrokerApiException("SESSION_ENDPOINT_CHANGED", "Flex credentials changed during refresh")
                }
                prefs.edit { putString(KEY_ACCOUNT_LABEL, encrypt(parsed.account.accountName)) }
            }
            return@withContext parsed
        }

        throw BrokerApiException(
            errorCode = "IBKR_FLEX_1019",
            message = "IBKR Flex statement retrieval exhausted retry attempts",
        )
    }

    // -------------------------------------------------------------------------
    // XML parsing (<FlexQueryResponse>)
    // -------------------------------------------------------------------------

    /**
     * Parses `<FlexQueryResponse>` treating EACH `<FlexStatement>` as an isolated account boundary (P1 #13):
     * - Inherits `accountId` strictly from the owning `<FlexStatement>` / its child `<AccountInformation>`
     * - Rejects rows whose account identity cannot be verified
     * - Respects [IbkrFlexReadableScopes] section gating (`openPositions`, `trades`, `cashTransactions`, `corporateActions`, `accountSummary`)!
     */
    internal fun parseFlexQueryResponse(
        doc: Document,
        referenceCode: String,
        scopes: IbkrFlexReadableScopes = IbkrFlexReadableScopes(),
    ): IbkrFlexStatementResult {
        val fetchedAtUtc = Instant.now().toString()
        val flexStatements = doc.elementsByTag("FlexStatement")
        val statementRoots: List<Element> = if (flexStatements.isNotEmpty()) {
            flexStatements
        } else {
            listOfNotNull(doc.documentElement)
        }

        val accounts = mutableListOf<BrokerAccountSnapshot>()
        val allTransactions = mutableListOf<BrokerTransactionItem>()
        var totalCorporateActions = 0

        for (stmtRoot in statementRoots) {
            val acctInfoEl = stmtRoot.elementsByTag("AccountInformation").firstOrNull()
            val stmtAccountId = acctInfoEl?.attrOrNull("accountId")
                ?: stmtRoot.attrOrNull("accountId")
                ?: ""
            if (stmtAccountId.isBlank()) {
                throw BrokerApiException("IBKR_FLEX_MISSING_ACCOUNT_ID", "Missing Flex account")
            }
            val accountRows = buildList {
                add(stmtRoot)
                addAll(stmtRoot.elementsByTag("AccountInformation"))
                if (scopes.openPositions) addAll(stmtRoot.elementsByTag("OpenPosition"))
                if (scopes.trades) addAll(stmtRoot.elementsByTag("Trade"))
                if (scopes.cashTransactions) addAll(stmtRoot.elementsByTag("CashTransaction"))
                if (scopes.accountSummary) {
                    addAll(stmtRoot.elementsByTag("CashReportCurrency"))
                    addAll(stmtRoot.elementsByTag("EquitySummaryByReportDateInBase"))
                }
            }
            if (accountRows.any { row ->
                    row.attrOrNull("accountId")?.equals(stmtAccountId, ignoreCase = true) == false
                }
            ) throw BrokerApiException("IBKR_FLEX_ACCOUNT_CONFLICT", "Statement rows belong to a different account")
            val accountName = acctInfoEl?.attrOrNull("acctAlias")
                ?: acctInfoEl?.attrOrNull("name")
                ?: "IBKR $stmtAccountId"

            val cashReportEls = if (scopes.accountSummary) stmtRoot.elementsByTag("CashReportCurrency") else emptyList()
            val preferredCurrency = acctInfoEl?.attrOrNull("currency")
                ?.let { BrokerParsingUtils.normalizeCurrency(it, "") }
                ?.takeIf { it.isNotEmpty() }
                ?: cashReportEls
                    .mapNotNull { it.attrOrNull("currency") }
                    .firstOrNull { !it.equals("BASE_SUMMARY", ignoreCase = true) }
                    ?.let { BrokerParsingUtils.normalizeCurrency(it, "USD") }
                ?: "USD"

            val cashOpt = if (scopes.accountSummary && cashReportEls.isNotEmpty()) {
                extractCashBalanceMinorOpt(cashReportEls, preferredCurrency)
            } else {
                null
            }
            val positions = if (scopes.openPositions) {
                parseOpenPositions(stmtRoot.elementsByTag("OpenPosition"), preferredCurrency)
            } else {
                emptyList()
            }

            val equitySummaryEl = if (scopes.accountSummary) {
                stmtRoot.elementsByTag("EquitySummaryByReportDateInBase").firstOrNull()
            } else {
                null
            }
            val explicitNetLiqMinor = equitySummaryEl?.attrOrNull("total")?.let {
                BrokerParsingUtils.parseMinorUnits(it, preferredCurrency)
            }
            // A currency-mixed or incomplete report has no usable fallback valuation.
            val netLiqOpt = explicitNetLiqMinor ?: cashOpt?.takeIf {
                scopes.openPositions && stmtRoot.elementsByTag("OpenPositions").isNotEmpty() &&
                    positions.all { p -> p.currency == preferredCurrency && p.marketValueMinor != null }
            }?.let { cash ->
                runCatching { positions.fold(cash) { sum, p -> Math.addExact(sum, requireNotNull(p.marketValueMinor)) } }.getOrNull()
            }

            val trades = if (scopes.trades) {
                parseTrades(stmtRoot.elementsByTag("Trade"), stmtAccountId, preferredCurrency)
            } else {
                emptyList()
            }
            val cashTxs = if (scopes.cashTransactions) {
                parseCashTransactions(stmtRoot.elementsByTag("CashTransaction"), stmtAccountId, preferredCurrency)
            } else {
                emptyList()
            }
            if (scopes.corporateActions) {
                val corpEls = stmtRoot.elementsByTag("CorporateAction")
                totalCorporateActions += corpEls.size
            }

            accounts += BrokerAccountSnapshot(
                provider = BrokerProviderId.IBKR_FLEX,
                accountId = stmtAccountId,
                accountHash = "",
                accountName = accountName,
                currency = preferredCurrency,
                netLiquidationMinor = netLiqOpt ?: 0L,
                cashBalanceMinor = cashOpt ?: 0L,
                buyingPowerMinor = 0L,
                maintenanceRequirementMinor = 0L,
                excessLiquidityMinor = cashOpt?.coerceAtLeast(0L) ?: 0L,
                positions = positions,
                fetchedAtUtc = fetchedAtUtc,
                hasNetLiquidation = netLiqOpt != null,
                hasCashBalance = cashOpt != null,
                hasBuyingPower = false,
            )
            allTransactions += trades
            allTransactions += cashTxs
        }

        if (accounts.isEmpty()) {
            throw BrokerApiException(
                errorCode = "IBKR_FLEX_MISSING_ACCOUNT_ID",
                message = "IBKR Flex statement lacked valid FlexStatement accountId identity",
            )
        }

        return IbkrFlexStatementResult(
            account = accounts.first(),
            transactions = allTransactions,
            rawReferenceCode = referenceCode,
            accounts = accounts,
            corporateActionsCount = totalCorporateActions,
        )
    }

    private fun extractCashBalanceMinorOpt(
        cashReportEls: List<Element>,
        accountCurrency: String,
    ): Long? {
        if (cashReportEls.isEmpty()) return null
        val exactMatch = cashReportEls.firstOrNull {
            it.attrOrNull("currency").equals(accountCurrency, ignoreCase = true)
        }
        val baseSummary = cashReportEls.firstOrNull {
            it.attrOrNull("currency").equals("BASE_SUMMARY", ignoreCase = true)
        }
        // The base summary already includes converted balances from the other currencies.
        val selected = baseSummary ?: exactMatch?.takeIf {
            cashReportEls.all { row -> row.attrOrNull("currency").equals(accountCurrency, ignoreCase = true) }
        } ?: return null
        val rawCash = selected.attrOrNull("endingCash") ?: selected.attrOrNull("endingSettledCash")
        return BrokerParsingUtils.parseMinorUnits(rawCash, accountCurrency)
    }

    private fun parseOpenPositions(
        elements: List<Element>,
        accountCurrency: String,
    ): List<BrokerPositionItem> {
        if (elements.isEmpty()) return emptyList()
        fun positionKey(row: Element) = listOf(
            row.attrOrNull("symbol"), row.attrOrNull("currency") ?: accountCurrency, row.attrOrNull("assetCategory"),
        ).map { it?.uppercase(Locale.US) }
        val summarized = elements.filter {
            it.attrOrNull("levelOfDetail").equals("SUMMARY", ignoreCase = true)
        }.map(::positionKey).toSet()
        val positions = mutableListOf<BrokerPositionItem>()

        for (el in elements) {
            val lod = el.attrOrNull("levelOfDetail")?.uppercase(Locale.US).orEmpty()
            if (lod == "LOT" && positionKey(el) in summarized) continue

            val symbol = el.attrOrNull("symbol")?.uppercase(Locale.US) ?: continue
            val quantityScaled = BrokerParsingUtils.parseQuantityScaled(
                el.attrOrNull("position") ?: el.attrOrNull("quantity"),
            ) ?: continue
            if (quantityScaled == 0L) continue

            val currency = BrokerParsingUtils.normalizeCurrency(el.attrOrNull("currency"), accountCurrency)
            val rawCat = el.attrOrNull("assetCategory")?.uppercase(Locale.US).orEmpty()
            val subCat = el.attrOrNull("subCategory")?.uppercase(Locale.US).orEmpty()
            val description = el.attrOrNull("description") ?: symbol
            val occ = BrokerParsingUtils.parseOccOptionSymbol(symbol)
            val isOption = rawCat == "OPT" || (rawCat.isEmpty() && occ != null)

            val assetType = when {
                isOption -> "OPTION"
                rawCat == "ETF" || subCat == "ETF" ||
                    description.uppercase(Locale.US).contains("ETF") -> "ETF"
                rawCat == "STK" -> "EQUITY"
                rawCat == "FUND" -> "MUTUAL_FUND"
                rawCat.isNotEmpty() -> rawCat
                else -> "EQUITY"
            }

            val market = BrokerParsingUtils.inferMarket(
                symbol = symbol,
                exchange = el.attrOrNull("listingExchange") ?: el.attrOrNull("exchange"),
                currency = currency,
            )
            val multiplier = BrokerParsingUtils.parseLong(el.attrOrNull("multiplier"))
                ?.toInt()
                ?.takeIf { it > 0 }
                ?: if (isOption) 100 else 1

            val avgPriceScaled = BrokerParsingUtils.parsePriceScaled(
                el.attrOrNull("costBasisPrice") ?: el.attrOrNull("openPrice"),
            )?.let { kotlin.math.abs(it) } ?: 0L
            val marketPriceScaled = BrokerParsingUtils.parsePriceScaled(
                el.attrOrNull("markPrice") ?: el.attrOrNull("closePrice"),
            )?.let { kotlin.math.abs(it) }
            val marketValueMinor = BrokerParsingUtils.parseMinorUnits(
                el.attrOrNull("positionValue") ?: el.attrOrNull("markValue"),
                currency,
            ) ?: marketPriceScaled?.let {
                val signed = BrokerParsingUtils.calcGrossMinor(quantityScaled, it, multiplier, currency)
                if (quantityScaled < 0L) -signed else signed
            }
            val unrealizedPnlMinor = BrokerParsingUtils.parseMinorUnits(
                el.attrOrNull("fifoPnlUnrealized") ?: el.attrOrNull("unrealizedPnl"),
                currency,
            )

            val underlyingSymbol = if (isOption) {
                el.attrOrNull("underlyingSymbol")?.uppercase(Locale.US) ?: occ?.underlyingSymbol
            } else {
                null
            }
            val optionType = if (isOption) {
                BrokerParsingUtils.normalizeOptionPutCall(el.attrOrNull("putCall")) ?: occ?.putCall
            } else {
                null
            }
            val strikePriceScaled = if (isOption) {
                BrokerParsingUtils.parsePriceScaled(el.attrOrNull("strike")) ?: occ?.strikePriceScaled
            } else {
                null
            }
            val expirationDate = if (isOption) {
                BrokerParsingUtils.normalizeBrokerDate(el.attrOrNull("expiry")) ?: occ?.expirationDate
            } else {
                null
            }

            positions.add(
                BrokerPositionItem(
                    symbol = symbol,
                    assetName = description,
                    assetType = assetType,
                    market = market,
                    currency = currency,
                    quantityScaled = quantityScaled,
                    averagePriceScaled = avgPriceScaled,
                    marketPriceScaled = marketPriceScaled,
                    marketValueMinor = marketValueMinor,
                    unrealizedPnlMinor = unrealizedPnlMinor,
                    underlyingSymbol = underlyingSymbol,
                    optionType = optionType,
                    strikePriceScaled = strikePriceScaled,
                    expirationDate = expirationDate,
                    multiplier = multiplier,
                ),
            )
        }
        return positions
    }

    private fun parseTrades(
        elements: List<Element>,
        defaultAccountId: String,
        defaultCurrency: String,
    ): List<BrokerTransactionItem> {
        val result = mutableListOf<BrokerTransactionItem>()
        elements.forEachIndexed { idx, el ->
            val lod = el.attrOrNull("levelOfDetail")?.uppercase(Locale.US).orEmpty()
            if (lod in SKIPPED_TRADE_LODS) return@forEachIndexed

            val businessDate = BrokerParsingUtils.normalizeBrokerDate(
                el.attrOrNull("tradeDate")
                    ?: el.attrOrNull("dateTime")
                    ?: el.attrOrNull("settleDateTarget"),
            ) ?: return@forEachIndexed

            val symbol = el.attrOrNull("symbol")?.uppercase(Locale.US) ?: return@forEachIndexed
            val signedQty = BrokerParsingUtils.parseQuantityScaled(el.attrOrNull("quantity"))
                ?: return@forEachIndexed
            if (signedQty == 0L) return@forEachIndexed

            val currency = BrokerParsingUtils.normalizeCurrency(el.attrOrNull("currency"), defaultCurrency)
            val rawCat = el.attrOrNull("assetCategory")?.uppercase(Locale.US).orEmpty()
            val subCat = el.attrOrNull("subCategory")?.uppercase(Locale.US).orEmpty()
            val description = el.attrOrNull("description") ?: symbol
            val isOption = rawCat == "OPT" || BrokerParsingUtils.parseOccOptionSymbol(symbol) != null
            val assetType = when {
                isOption -> "OPTION"
                rawCat == "ETF" || subCat == "ETF" ||
                    description.uppercase(Locale.US).contains("ETF") -> "ETF"
                rawCat == "STK" -> "EQUITY"
                rawCat == "FUND" -> "MUTUAL_FUND"
                rawCat.isNotEmpty() -> rawCat
                else -> "EQUITY"
            }

            val buySell = el.attrOrNull("buySell")?.uppercase(Locale.US).orEmpty()
            val eventType = when {
                buySell.startsWith("BUY") || buySell == "BOT" -> "BUY"
                buySell.startsWith("SELL") || buySell == "SLD" -> "SELL"
                signedQty < 0L -> "SELL"
                else -> "BUY"
            }

            val quantityScaled = kotlin.math.abs(signedQty)
            val unitPriceScaled = BrokerParsingUtils.parsePriceScaled(
                el.attrOrNull("tradePrice") ?: el.attrOrNull("price"),
            )?.let { kotlin.math.abs(it) } ?: 0L
            val multiplier = BrokerParsingUtils.parseLong(el.attrOrNull("multiplier"))
                ?.toInt()
                ?.takeIf { it > 0 }
                ?: if (isOption) 100 else 1

            val feeMinor = BrokerParsingUtils.parseMinorUnits(
                el.attrOrNull("ibCommission") ?: el.attrOrNull("commission"),
                currency,
            )?.let { kotlin.math.abs(it) } ?: 0L
            val taxMinor = BrokerParsingUtils.parseMinorUnits(
                el.attrOrNull("taxes"),
                currency,
            )?.let { kotlin.math.abs(it) } ?: 0L

            val proceedsMinor = BrokerParsingUtils.parseMinorUnits(el.attrOrNull("proceeds"), currency)
            val netCashMinor = BrokerParsingUtils.parseMinorUnits(el.attrOrNull("netCash"), currency)
            val grossAmountMinor = when {
                proceedsMinor != null && proceedsMinor != 0L -> kotlin.math.abs(proceedsMinor)
                quantityScaled > 0L && unitPriceScaled > 0L ->
                    BrokerParsingUtils.calcGrossMinor(quantityScaled, unitPriceScaled, multiplier, currency)
                netCashMinor != null -> kotlin.math.abs(netCashMinor)
                else -> 0L
            }

            // P0 #3: Match Desktop trade identifier precedence 100% identically:
            // `firstNonBlank(ibExecID, tradeID, transactionID)` — NEVER pick shared `ibOrderID` as a unique trade ID!
            // Retain only execution/transaction-level secondary aliases (`ibExecID`, `tradeID`, `transactionID`).
            val ibExecId = el.attrOrNull("ibExecID")?.trim()?.takeIf { it.isNotEmpty() }
            val tradeId = el.attrOrNull("tradeID")?.trim()?.takeIf { it.isNotEmpty() }
            val txId = el.attrOrNull("transactionID")?.trim()?.takeIf { it.isNotEmpty() }
            val authoritativeId = ibExecId ?: tradeId ?: txId
            val externalId = authoritativeId ?: "synthetic:ibkr-trade:$businessDate:$symbol:${idx + 1}"
            val secondaryIds = listOfNotNull(ibExecId, tradeId, txId)
                .distinct()
                .filter { it != externalId }
            val namespacedIds = buildList {
                if (ibExecId != null) add("exec:$ibExecId")
                if (tradeId != null) add("trade:$tradeId")
                if (txId != null) add("tx:$txId")
            }
            val market = BrokerParsingUtils.inferMarket(
                symbol = symbol,
                exchange = el.attrOrNull("listingExchange") ?: el.attrOrNull("exchange"),
                currency = currency,
            )

            result.add(
                BrokerTransactionItem(
                    externalId = externalId,
                    provider = BrokerProviderId.IBKR_FLEX,
                    accountId = defaultAccountId,
                    eventType = eventType,
                    businessDate = businessDate,
                    symbol = symbol,
                    assetName = description,
                    assetType = assetType,
                    market = market,
                    currency = currency,
                    quantityScaled = quantityScaled,
                    unitPriceScaled = unitPriceScaled,
                    grossAmountMinor = grossAmountMinor,
                    feeMinor = feeMinor,
                    taxMinor = taxMinor,
                    note = description,
                    secondaryExternalIds = secondaryIds,
                    namespacedExternalIds = namespacedIds,
                    externalIdAuthoritative = authoritativeId != null,
                ),
            )
        }
        return result
    }

    private fun parseCashTransactions(
        elements: List<Element>,
        defaultAccountId: String,
        defaultCurrency: String,
    ): List<BrokerTransactionItem> {
        if (elements.isEmpty()) return emptyList()
        val hasDetail = elements.any {
            it.attrOrNull("levelOfDetail").equals("DETAIL", ignoreCase = true)
        }
        val result = mutableListOf<BrokerTransactionItem>()

        elements.forEachIndexed { idx, el ->
            val lod = el.attrOrNull("levelOfDetail")?.uppercase(Locale.US).orEmpty()
            if (hasDetail && lod == "SUMMARY") return@forEachIndexed
            if (lod == "TOTAL" || lod == "SUBTOTAL") return@forEachIndexed

            val rawType = el.attrOrNull("type").orEmpty()
            val typeLower = rawType.lowercase(Locale.US)
            if (typeLower.isEmpty() || typeLower.startsWith("total")) return@forEachIndexed

            val rawCurrency = el.attrOrNull("currency").orEmpty()
            if (rawCurrency.equals("BASE_SUMMARY", ignoreCase = true)) return@forEachIndexed
            val currency = BrokerParsingUtils.normalizeCurrency(rawCurrency, defaultCurrency)

            val businessDate = BrokerParsingUtils.normalizeBrokerDate(
                el.attrOrNull("dateTime")
                    ?: el.attrOrNull("reportDate")
                    ?: el.attrOrNull("settleDate"),
            ) ?: return@forEachIndexed

            val signedMinor = BrokerParsingUtils.parseMinorUnits(el.attrOrNull("amount"), currency)
                ?: return@forEachIndexed
            if (signedMinor == 0L) return@forEachIndexed

            val description = el.attrOrNull("description").orEmpty()
            val symbol = (el.attrOrNull("symbol")
                ?: BrokerParsingUtils.extractLeadingTickerFromDescription(description))
                ?.uppercase(Locale.US)
                ?.takeIf { it.isNotBlank() }
            val market = if (symbol != null) {
                BrokerParsingUtils.inferMarket(
                    symbol = symbol,
                    exchange = el.attrOrNull("listingExchange") ?: el.attrOrNull("exchange"),
                    currency = currency,
                )
            } else {
                "US"
            }

            var grossAmountMinor = kotlin.math.abs(signedMinor)
            var feeMinor = 0L
            var taxMinor = 0L

            val eventType = when {
                typeLower.contains("withholding tax") || typeLower.contains("tax") -> {
                    grossAmountMinor = 0L
                    taxMinor = kotlin.math.abs(signedMinor)
                    "DIVIDEND_TAX_ADJUSTMENT"
                }
                typeLower.contains("dividend") || typeLower.contains("payment in lieu") -> {
                    "DIVIDEND"
                }
                typeLower.contains("interest") -> {
                    grossAmountMinor = signedMinor
                    "INTEREST"
                }
                typeLower.contains("deposit") || typeLower.contains("withdrawal") || typeLower.contains("transfer") -> {
                    if (signedMinor >= 0L) "DEPOSIT" else "WITHDRAW"
                }
                typeLower.contains("fee") || typeLower.contains("commission") -> {
                    grossAmountMinor = 0L
                    feeMinor = kotlin.math.abs(signedMinor)
                    "FEE"
                }
                else -> return@forEachIndexed
            }

            // P0 #5, P0 #7, P0 #9: Strictly separate cash-transaction identity from trade references!
            // NEVER assign trade `ibExecID`/`tradeID` or shared `actionID` as the authoritative identity of a
            // separate cash/fee/dividend row lacking `transactionID` — unnumbered cash rows stay non-authoritative
            // `synthetic:flex-cash:...` so a separate fee referencing a trade execution is NEVER silently discarded!
            val cashTxId = el.attrOrNull("transactionID")?.trim()?.takeIf { it.isNotEmpty() }
            val authoritativeCashId = cashTxId
            val externalId = authoritativeCashId ?: "synthetic:flex-cash:$businessDate:$eventType:${idx + 1}"
            val secondaryCashIds = emptyList<String>()
            val namespacedCashIds = if (cashTxId != null) listOf("tx:$cashTxId") else emptyList()

            result.add(
                BrokerTransactionItem(
                    externalId = externalId,
                    provider = BrokerProviderId.IBKR_FLEX,
                    accountId = defaultAccountId,
                    eventType = eventType,
                    businessDate = businessDate,
                    symbol = symbol,
                    assetName = if (symbol != null) description.ifBlank { symbol } else null,
                    assetType = null,
                    market = market,
                    currency = currency,
                    quantityScaled = null,
                    unitPriceScaled = null,
                    grossAmountMinor = grossAmountMinor,
                    feeMinor = feeMinor,
                    taxMinor = taxMinor,
                    note = description.ifBlank { rawType },
                    secondaryExternalIds = secondaryCashIds,
                    namespacedExternalIds = namespacedCashIds,
                    externalIdAuthoritative = authoritativeCashId != null,
                ),
            )
        }
        return result
    }

    // -------------------------------------------------------------------------
    // HTTP, XXE-hardened XML, & keystore helpers
    // -------------------------------------------------------------------------

    private fun executeXmlGet(url: String): String {
        val request = Request.Builder()
            .url(url)
            .header("Accept", "application/xml, text/xml")
            .get()
            .build()
        val response = try {
            okHttpClient.newCall(request).execute()
        } catch (e: IOException) {
            throw BrokerApiException(
                errorCode = "NETWORK_ERROR",
                message = "IBKR Flex network error (${BrokerParsingUtils.redactUrlForLog(url)}): ${e.message}",
                cause = e,
            )
        }
        return response.use { resp ->
            if (resp.code in 300..399) {
                throw BrokerApiException(
                    errorCode = "REDIRECT_BLOCKED",
                    message = "HTTP ${resp.code} redirect blocked on IBKR Flex endpoint",
                    httpStatus = resp.code,
                )
            }
            if (resp.code !in 200..299) {
                throw BrokerApiException(
                    errorCode = "HTTP_${resp.code}",
                    message = "IBKR Flex request failed (${BrokerParsingUtils.redactUrlForLog(url)}) with HTTP ${resp.code}",
                    httpStatus = resp.code,
                )
            }
            readBoundedBody(resp)
        }
    }

    private fun readBoundedBody(response: Response): String {
        val body = response.body ?: return ""
        val stream = body.byteStream()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val read = stream.read(buf)
            if (read == -1) break
            total += read
            if (total > MAX_RESPONSE_BYTES) {
                throw BrokerApiException(
                    errorCode = "RESPONSE_TOO_LARGE",
                    message = "IBKR Flex response exceeded maximum allowed size ($MAX_RESPONSE_BYTES bytes)",
                    httpStatus = response.code,
                )
            }
            out.write(buf, 0, read)
        }
        return String(out.toByteArray(), Charsets.UTF_8)
    }

    private fun parseXmlSecurely(xmlText: String): Document {
        val cleaned = xmlText.removePrefix("\uFEFF").trim()
        if (cleaned.isEmpty()) {
            throw BrokerApiException(
                errorCode = "IBKR_XML_EMPTY",
                message = "IBKR Flex returned an empty XML document",
            )
        }
        if (FORBIDDEN_XML_DECL_RE.containsMatchIn(cleaned)) {
            throw BrokerApiException(
                errorCode = "XML_SECURITY_VIOLATION",
                message = "XML DOCTYPE and ENTITY declarations are strictly forbidden",
            )
        }
        val factory = DocumentBuilderFactory.newInstance()
        factory.isNamespaceAware = false
        factory.isXIncludeAware = false
        factory.isExpandEntityReferences = false
        setXmlFeatureSafe(factory, XMLConstants.FEATURE_SECURE_PROCESSING, true)
        setXmlFeatureSafe(factory, "http://apache.org/xml/features/disallow-doctype-decl", true)
        setXmlFeatureSafe(factory, "http://xml.org/sax/features/external-general-entities", false)
        setXmlFeatureSafe(factory, "http://xml.org/sax/features/external-parameter-entities", false)
        setXmlFeatureSafe(factory, "http://apache.org/xml/features/nonvalidating/load-external-dtd", false)

        return try {
            val builder = factory.newDocumentBuilder()
            builder.setEntityResolver { _, _ -> InputSource(StringReader("")) }
            builder.parse(InputSource(StringReader(cleaned)))
        } catch (e: BrokerApiException) {
            throw e
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "IBKR_XML_PARSE_ERROR",
                message = "Failed to parse IBKR Flex XML response",
                cause = e,
            )
        }
    }

    private fun setXmlFeatureSafe(factory: DocumentBuilderFactory, feature: String, enabled: Boolean) {
        try {
            factory.setFeature(feature, enabled)
        } catch (_: ParserConfigurationException) {
            // Android's Expat DOM implementation may not recognize every Xerces feature name;
            // explicit DOCTYPE/ENTITY rejection and empty EntityResolver still enforce fail-closed XXE defense.
        }
    }

    private fun assertIbkrUrl(url: String): URI {
        val uri = NetworkPolicies.assertOutboundUrl(NetworkPolicyId.BROKER_API_POLICY, url, policyOptions)
        val host = uri.host?.lowercase(Locale.US)?.trim('[', ']').orEmpty()
        if (policyOptions.allowLoopbackForTest && NetworkPolicies.isLoopback(host)) {
            return uri
        }
        if (host !in IBKR_ALLOWED_HOSTS) {
            throw NetworkPolicyViolationException(
                NetworkPolicyId.BROKER_API_POLICY,
                "IBKR Flex client rejected non-IBKR host '$host'",
            )
        }
        return uri
    }

    private fun buildCleanBaseEndpoint(uri: URI): String {
        val scheme = uri.scheme?.lowercase(Locale.US) ?: "https"
        val host = uri.host.orEmpty()
        val portPart = if (uri.port != -1) ":${uri.port}" else ""
        val path = uri.rawPath.orEmpty()
        return "$scheme://$host$portPart$path"
    }

    private fun assertKeystoreUnlocked() {
        if (isKeystoreLocked()) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Keystore is locked; IBKR Flex credentials cannot be accessed",
            )
        }
    }

    private fun encrypt(plaintext: String): String {
        assertKeystoreUnlocked()
        return try {
            secretCipher.encryptString(plaintext)
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Failed to encrypt IBKR Flex credential in keystore",
                cause = e,
            )
        }
    }

    private fun loadDecrypted(key: String): String? {
        assertKeystoreUnlocked()
        val encoded = prefs.getString(key, null) ?: return null
        return try {
            secretCipher.decryptString(encoded).takeIf { it.isNotEmpty() }
        } catch (e: Exception) {
            throw BrokerApiException(
                errorCode = "KEYSTORE_LOCKED",
                message = "Failed to decrypt IBKR Flex credential from keystore",
                cause = e,
            )
        }
    }

    private fun Document.firstTagText(tagName: String): String? {
        val nodes = getElementsByTagName(tagName)
        if (nodes.length == 0) return null
        return nodes.item(0)?.textContent?.trim()?.takeIf { it.isNotEmpty() }
    }

    private fun Document.elementsByTag(tagName: String): List<Element> {
        val nodes = getElementsByTagName(tagName)
        val out = ArrayList<Element>(nodes.length)
        for (i in 0 until nodes.length) {
            val item = nodes.item(i)
            if (item is Element) out.add(item)
        }
        return out
    }

    private fun Element.elementsByTag(tagName: String): List<Element> {
        val nodes = getElementsByTagName(tagName)
        val out = ArrayList<Element>(nodes.length)
        for (i in 0 until nodes.length) {
            val item = nodes.item(i)
            if (item is Element) out.add(item)
        }
        return out
    }

    private fun Element.attrOrNull(name: String): String? {
        if (!hasAttribute(name)) return null
        return getAttribute(name)?.trim()?.takeIf { it.isNotEmpty() }
    }

    companion object {
        const val DEFAULT_BASE_URL = "https://ndcdyn.interactivebrokers.com"
        const val PREFS_NAME = "gildstep_ibkr_flex_secrets"

        private val IBKR_ALLOWED_HOSTS = setOf(
            "ndcdyn.interactivebrokers.com",
            "gdcdyn.interactivebrokers.com",
        )
        private val SKIPPED_TRADE_LODS = setOf(
            "SYMBOL_SUMMARY",
            "ASSET_SUMMARY",
            "CLOSED_LOT",
            "WASH_SALE",
            "SUBTOTAL",
            "TOTAL",
        )
        private val FORBIDDEN_XML_DECL_RE = Regex("<!\\s*(?:DOCTYPE|ENTITY)\\b", RegexOption.IGNORE_CASE)
        private const val ERROR_CODE_STATEMENT_GENERATING = "1019"
        private const val MAX_RESPONSE_BYTES = 15 * 1024 * 1024

        private const val KEY_FLEX_TOKEN = "ibkr_flex_token_enc"
        private const val KEY_QUERY_ID = "ibkr_flex_query_id_enc"
        private const val KEY_ACCOUNT_LABEL = "ibkr_flex_account_label_enc"
    }
}
