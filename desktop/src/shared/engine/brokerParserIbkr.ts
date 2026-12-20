// Interactive Brokers (IBKR) Flex Query XML & Activity Statement CSV Parser.
// Extracted from brokerSyncParsers.ts for modular maintainability (zero behavior change).
// Zero Electron / DOM / Node-FS dependencies.

import type {
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  IbkrFlexReadableScopes,
  LedgerEventType
} from '../types/domain'
import { parseDelimitedTable } from './csvFingerprint'
import {
  calcGrossMinor
} from './money'
import {
  buildNormalizedOptionPosition,
  classifyOptionPositions,
  extractLeadingTickerFromDescription,
  findColumnIndex,
  getCell,
  inferBrokerMarket,
  isEquityOptionCategory,
  isUnsupportedDerivativeCategory,
  makeTxFingerprint,
  mergeCashBalances,
  normalizeBrokerCurrency,
  normalizeBrokerDate,
  normalizeBrokerSymbol,
  parseOccOptionSymbol,
  parseSignedNumber,
  readXmlSimpleElementText,
  scanXmlElements,
  tryToMinorUnits,
  tryToScaledPrice,
  tryToScaledQty,
  type BrokerNormalizedOptionPosition,
  type BrokerNormalizedSnapshot
} from './brokerParserUtils'

// ---------------------------------------------------------------------------
// 4. IBKR Flex XML Parser + IBKR Activity CSV Parser
// ---------------------------------------------------------------------------

const IBKR_XML_TAGS = new Set<string>([
  'FlexStatementResponse',
  'OpenPosition',
  'Trade',
  'CashTransaction',
  'CorporateAction',
  'CashReportCurrency',
  'EquitySummaryInBase'
])

const IBKR_FLEX_STATEMENT_TAG = new Set<string>(['FlexStatement'])

interface FlexStatementSegment {
  accountId: string | null
  body: string
}

function firstNonBlank(...candidates: Array<string | undefined | null>): string {
  for (const raw of candidates) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed.length > 0) return trimmed
    }
  }
  return ''
}

/**
 * ReDoS-free linear extractor for `<FlexStatement ...>...</FlexStatement>` boundaries.
 * Preserves each statement's `accountId` attribute so multi-account Flex XML files are
 * isolated per statement and never silently conflated across accounts.
 */
function extractIbkrFlexStatementSegments(xmlText: string): FlexStatementSegment[] {
  const lower = xmlText.toLowerCase()
  const openToken = '<flexstatement'
  const closeToken = '</flexstatement>'
  const segments: FlexStatementSegment[] = []
  let cursor = 0

  while (cursor < xmlText.length) {
    const startIdx = lower.indexOf(openToken, cursor)
    if (startIdx < 0) break
    const afterNameChar = lower[startIdx + openToken.length] ?? ''
    if (
      afterNameChar !== '' &&
      afterNameChar !== '>' &&
      afterNameChar !== '/' &&
      !/\s/.test(afterNameChar)
    ) {
      cursor = startIdx + openToken.length
      continue
    }
    const openEndIdx = xmlText.indexOf('>', startIdx + openToken.length)
    if (openEndIdx < 0) break

    const openTag = xmlText.slice(startIdx, openEndIdx + 1)
    const parsedOpen = scanXmlElements(openTag, IBKR_FLEX_STATEMENT_TAG)
    const stmtAccountId = (parsedOpen[0]?.attrs.accountId ?? '').trim() || null

    if (openTag.endsWith('/>')) {
      segments.push({ accountId: stmtAccountId, body: '' })
      cursor = openEndIdx + 1
      continue
    }

    const closeIdx = lower.indexOf(closeToken, openEndIdx + 1)
    if (closeIdx < 0) {
      segments.push({
        accountId: stmtAccountId,
        body: xmlText.slice(openEndIdx + 1)
      })
      break
    }

    segments.push({
      accountId: stmtAccountId,
      body: xmlText.slice(openEndIdx + 1, closeIdx)
    })
    cursor = closeIdx + closeToken.length
  }

  if (segments.length === 0) {
    return [{ accountId: null, body: xmlText }]
  }
  return segments
}

export function parseIbkrFlexXml(
  xmlText: string,
  fileName?: string,
  scopes?: Partial<IbkrFlexReadableScopes>
): BrokerNormalizedSnapshot {
  const allowOpenPositions = scopes?.openPositions !== false
  const allowTrades = scopes?.trades !== false
  const allowCashTransactions = scopes?.cashTransactions !== false
  const allowCorporateActions = scopes?.corporateActions !== false
  const allowAccountSummary = scopes?.accountSummary !== false
  const sourceLabel = fileName?.trim() || 'IBKR Flex XML'
  const text = xmlText.replace(/^\uFEFF/, '').trim()
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []
  const brokerAccountIdSet = new Set<string>()

  if (text.length === 0) {
    warnings.push('Empty IBKR Flex XML input')
    return {
      provider: 'ibkr',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings,
      brokerAccountIds: []
    }
  }

  // Check if Flex Web Service returned an error envelope
  const envelopeEls = scanXmlElements(text, new Set<string>(['FlexStatementResponse']))
  for (const el of envelopeEls) {
    if (el.tagName === 'FlexStatementResponse' && (el.attrs.status ?? '').toLowerCase() === 'fail') {
      const errMsg = readXmlSimpleElementText(text, 'ErrorMessage')
      warnings.push(errMsg ? `IBKR Flex error: ${errMsg}` : 'IBKR Flex response reported failure status')
    }
  }

  if (!allowOpenPositions) {
    warnings.push('IBKR Flex OpenPosition section skipped (disabled_by_user)')
  }
  if (!allowTrades) {
    warnings.push('IBKR Flex Trade section skipped (disabled_by_user)')
  }
  if (!allowCashTransactions) {
    warnings.push('IBKR Flex CashTransaction section skipped (disabled_by_user)')
  }
  if (!allowCorporateActions) {
    warnings.push('IBKR Flex CorporateAction section skipped (disabled_by_user)')
  }
  if (!allowAccountSummary) {
    warnings.push('IBKR Flex account summary / CashReportCurrency skipped (disabled_by_user)')
  }

  const segments = extractIbkrFlexStatementSegments(text)
  let tradeSeq = 0
  let cashTxSeq = 0

  for (const segment of segments) {
    if (segment.accountId) {
      brokerAccountIdSet.add(segment.accountId)
    }
    const elements = scanXmlElements(segment.body, IBKR_XML_TAGS)
    const resolveRowAccountId = (attrs: Record<string, string>): string | null => {
      const id = (attrs.accountId ?? '').trim() || segment.accountId || null
      if (id) brokerAccountIdSet.add(id)
      return id
    }

    // Inspect OpenPosition levelOfDetail per FlexStatement so SUMMARY + LOT never double-count
    const openPosEls = allowOpenPositions ? elements.filter((e) => e.tagName === 'OpenPosition') : []
    const hasSummaryOpenPositions = openPosEls.some(
      (e) => (e.attrs.levelOfDetail ?? '').trim().toUpperCase() === 'SUMMARY'
    )

    for (const el of openPosEls) {
      const a = el.attrs
      const rowAccountId = resolveRowAccountId(a)
      const lod = (a.levelOfDetail ?? '').trim().toUpperCase()
      if (hasSummaryOpenPositions && lod === 'LOT') {
        continue
      }

      const assetCat = (a.assetCategory ?? '').trim()
      const rawSymbol = (a.symbol ?? '').trim()
      if (isEquityOptionCategory(assetCat) || (assetCat.length === 0 && parseOccOptionSymbol(rawSymbol) !== null)) {
        const rawCurrency = a.currency ?? ''
        const currency = normalizeBrokerCurrency(rawCurrency, 'USD')
        const signedContracts = parseSignedNumber(a.position ?? a.quantity)
        const multiplier = parseSignedNumber(a.multiplier)
        if (currency && signedContracts !== null && signedContracts !== 0 && rawSymbol.length > 0) {
          const parsedOpt = buildNormalizedOptionPosition({
            brokerSymbol: rawSymbol,
            underlyingSymbol: a.underlyingSymbol,
            putCall: a.putCall,
            strikeRaw: a.strike,
            expirationRaw: a.expiry,
            signedContracts,
            multiplier,
            currency,
            marketValueMinor: tryToMinorUnits(a.positionValue ?? a.markValue, currency),
            markPriceScaled: tryToScaledPrice(a.markPrice ?? a.closePrice),
            costBasisTotalMinor: tryToMinorUnits(a.costBasisMoney, currency),
            avgCostPriceScaled: tryToScaledPrice(a.costBasisPrice ?? a.openPrice),
            explicitUnrealizedPnlMinor: tryToMinorUnits(a.fifoPnlUnrealized, currency)
          })
          if (parsedOpt) {
            rawOptionPositions.push(parsedOpt)
            warnings.push(
              `Parsed read-only US equity option position (${assetCat || 'OPT'}, excluded from spot ledger commit): ${rawSymbol}`
            )
            continue
          }
        }
        warnings.push(`Skipped non-spot IBKR position (${assetCat || 'OPT'}): ${rawSymbol || 'unknown'}`)
        continue
      }
      if (isUnsupportedDerivativeCategory(assetCat)) {
        warnings.push(`Skipped non-spot IBKR position (${assetCat}): ${a.symbol || 'unknown'}`)
        continue
      }

      const rawCurrency = a.currency ?? ''
      const currency = normalizeBrokerCurrency(rawCurrency)
      if (!currency) {
        warnings.push(`Skipped IBKR position with unsupported currency "${rawCurrency}"`)
        continue
      }

      if (rawSymbol.length === 0) continue

      const market = inferBrokerMarket({
        symbol: rawSymbol,
        listingExchange: a.listingExchange,
        exchange: a.exchange,
        currency,
        rawCurrency,
        assetCategory: assetCat,
        description: a.description
      })
      const symbol = normalizeBrokerSymbol(rawSymbol, market)
      const quantityScaled = tryToScaledQty(a.position ?? a.quantity)
      if (quantityScaled === null || quantityScaled === 0) {
        continue
      }

      const costPriceScaled = tryToScaledPrice(a.costBasisPrice ?? a.openPrice)
      const marketPriceScaled = tryToScaledPrice(a.markPrice ?? a.closePrice)
      let marketValueMinor = tryToMinorUnits(a.positionValue ?? a.markValue, currency)
      if (marketValueMinor === null && marketPriceScaled !== null) {
        marketValueMinor = calcGrossMinor(Math.abs(quantityScaled), Math.abs(marketPriceScaled), currency)
      }

      positions.push({
        symbol,
        market,
        name: (a.description ?? '').trim() || symbol,
        currency,
        quantityScaled,
        costPriceScaled: costPriceScaled !== null ? Math.abs(costPriceScaled) : null,
        marketPriceScaled: marketPriceScaled !== null ? Math.abs(marketPriceScaled) : null,
        marketValueMinor,
        ...(rowAccountId ? { brokerAccountId: rowAccountId } : {})
      })
    }

    // Parse <Trade .../>
    const tradeEls = allowTrades ? elements.filter((e) => e.tagName === 'Trade') : []
    for (const el of tradeEls) {
      tradeSeq += 1
      const a = el.attrs
      const rowAccountId = resolveRowAccountId(a)
      const lod = (a.levelOfDetail ?? '').trim().toUpperCase()
      if (
        lod === 'SYMBOL_SUMMARY' ||
        lod === 'ASSET_SUMMARY' ||
        lod === 'CLOSED_LOT' ||
        lod === 'WASH_SALE' ||
        lod === 'SUBTOTAL' ||
        lod === 'TOTAL'
      ) {
        continue
      }

      const assetCat = (a.assetCategory ?? '').trim()
      if (isUnsupportedDerivativeCategory(assetCat)) {
        warnings.push(`Skipped non-spot IBKR trade (${assetCat}): ${a.symbol || 'unknown'}`)
        continue
      }

      const eventDate = normalizeBrokerDate(a.tradeDate ?? a.dateTime ?? a.settleDateTarget)
      if (!eventDate) {
        warnings.push(`Skipped IBKR trade with invalid date: ${a.tradeDate ?? a.dateTime ?? ''}`)
        continue
      }

      const rawCurrency = a.currency ?? ''
      const currency = normalizeBrokerCurrency(rawCurrency)
      if (!currency) {
        warnings.push(`Skipped IBKR trade with unsupported currency "${rawCurrency}"`)
        continue
      }

      const rawSymbol = (a.symbol ?? '').trim()
      if (rawSymbol.length === 0) continue

      const market = inferBrokerMarket({
        symbol: rawSymbol,
        listingExchange: a.listingExchange,
        exchange: a.exchange,
        currency,
        rawCurrency,
        assetCategory: assetCat,
        description: a.description
      })
      const symbol = normalizeBrokerSymbol(rawSymbol, market)

      const signedQty = tryToScaledQty(a.quantity)
      if (signedQty === null || signedQty === 0) {
        warnings.push(`Skipped IBKR trade with invalid quantity for ${symbol}`)
        continue
      }

      const buySellUpper = (a.buySell ?? '').trim().toUpperCase()
      let eventType: LedgerEventType
      if (buySellUpper.startsWith('BUY') || buySellUpper === 'BOT') {
        eventType = 'BUY'
      } else if (buySellUpper.startsWith('SELL') || buySellUpper === 'SLD') {
        eventType = 'SELL'
      } else {
        eventType = signedQty < 0 ? 'SELL' : 'BUY'
      }

      const quantityScaled = Math.abs(signedQty)
      const rawPrice = tryToScaledPrice(a.tradePrice ?? a.price)
      const unitPriceScaled = rawPrice !== null ? Math.abs(rawPrice) : 0

      const rawComm = tryToMinorUnits(a.ibCommission ?? a.commission, currency)
      const feeMinor = rawComm !== null ? Math.abs(rawComm) : 0
      const rawTax = tryToMinorUnits(a.taxes, currency)
      const taxMinor = rawTax !== null ? Math.abs(rawTax) : 0

      const rawProceeds = tryToMinorUnits(a.proceeds, currency)
      const rawNetCash = tryToMinorUnits(a.netCash, currency)
      let grossAmountMinor: number
      if (rawProceeds !== null) {
        grossAmountMinor = Math.abs(rawProceeds)
      } else if (quantityScaled > 0 && unitPriceScaled > 0) {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      } else if (rawNetCash !== null) {
        grossAmountMinor = Math.abs(rawNetCash)
      } else {
        grossAmountMinor = 0
      }

      // Strict cross-platform trade ID precedence matching Android 100%:
      // `firstNonBlank(ibExecID, tradeID, transactionID)` — NEVER use shared `ibOrderID` as unique trade ID!
      const cleanExecId = (a.ibExecID ?? '').trim()
      const cleanTradeId = (a.tradeID ?? '').trim()
      const cleanTxId = (a.transactionID ?? '').trim()
      const authoritativeTradeId = firstNonBlank(cleanExecId, cleanTradeId, cleanTxId)
      const authoritativeIdKeys: string[] = []
      if (cleanExecId) authoritativeIdKeys.push(`exec:${cleanExecId}`)
      if (cleanTradeId) authoritativeIdKeys.push(`trade:${cleanTradeId}`)
      if (cleanTxId) authoritativeIdKeys.push(`tx:${cleanTxId}`)
      const secondaryTradeIds = Array.from(
        new Set([cleanExecId, cleanTradeId, cleanTxId].filter((val) => val.length > 0 && val !== authoritativeTradeId))
      )
      const externalId =
        authoritativeTradeId || `ibkr-trade-${eventDate}-${symbol}-${tradeSeq}`

      const name = (a.description ?? '').trim() || symbol
      const noteParts = [name, a.listingExchange || a.exchange || ''].filter((p) => p.length > 0)
      const notes = noteParts.join(' · ')

      const contentFingerprint = makeTxFingerprint('ibkr', {
        eventDate,
        eventType,
        symbol,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        currency,
        feeMinor,
        taxMinor
      })

      transactions.push({
        externalId,
        eventDate,
        eventType,
        symbol,
        market,
        name,
        currency,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        notes,
        contentFingerprint,
        externalIdAuthoritative: authoritativeTradeId.length > 0,
        ...(secondaryTradeIds.length > 0 ? { secondaryExternalIds: secondaryTradeIds } : {}),
        ...(authoritativeIdKeys.length > 0 ? { authoritativeIdKeys } : {}),
        ...(rowAccountId ? { brokerAccountId: rowAccountId } : {})
      })
    }

    // Parse <CashTransaction .../> per FlexStatement boundary
    const cashTxEls = allowCashTransactions
      ? elements.filter((e) => e.tagName === 'CashTransaction')
      : []
    const hasDetailCashTx = cashTxEls.some(
      (e) => (e.attrs.levelOfDetail ?? '').trim().toUpperCase() === 'DETAIL'
    )
    for (const el of cashTxEls) {
      cashTxSeq += 1
      const a = el.attrs
      const rowAccountId = resolveRowAccountId(a)
      const lod = (a.levelOfDetail ?? '').trim().toUpperCase()
      if (hasDetailCashTx && lod === 'SUMMARY') continue
      if (lod === 'TOTAL' || lod === 'SUBTOTAL') continue

      const rawType = (a.type ?? '').trim()
      const typeLower = rawType.toLowerCase()
      if (typeLower.startsWith('total')) continue

      const eventDate = normalizeBrokerDate(a.dateTime ?? a.reportDate ?? a.settleDate)
      if (!eventDate) {
        warnings.push(`Skipped IBKR cash transaction with invalid date: ${a.dateTime ?? a.reportDate ?? ''}`)
        continue
      }

      const rawCurrency = a.currency ?? ''
      if (rawCurrency.trim().toUpperCase() === 'BASE_SUMMARY') continue
      const currency = normalizeBrokerCurrency(rawCurrency)
      if (!currency) {
        warnings.push(`Skipped IBKR cash transaction with unsupported currency "${rawCurrency}"`)
        continue
      }

      const signedAmt = tryToMinorUnits(a.amount, currency)
      if (signedAmt === null || signedAmt === 0) continue

      const desc = (a.description ?? '').trim()
      const rawSym = (a.symbol ?? '').trim() || extractLeadingTickerFromDescription(desc) || ''

      let eventType: LedgerEventType | null = null
      let grossAmountMinor = Math.abs(signedAmt)
      let feeMinor = 0
      let taxMinor = 0

      if (typeLower.includes('withholding tax') || typeLower.includes('tax')) {
        eventType = 'DIVIDEND_TAX_ADJUSTMENT'
        grossAmountMinor = 0
        taxMinor = Math.abs(signedAmt)
      } else if (typeLower.includes('dividend') || typeLower.includes('payment in lieu')) {
        eventType = 'DIVIDEND'
      } else if (typeLower.includes('interest')) {
        eventType = 'INTEREST'
      } else if (
        typeLower.includes('deposit') ||
        typeLower.includes('withdrawal') ||
        typeLower.includes('transfer')
      ) {
        eventType = signedAmt >= 0 ? 'DEPOSIT' : 'WITHDRAW'
      } else if (typeLower.includes('fee') || typeLower.includes('commission')) {
        eventType = 'FEE'
        grossAmountMinor = 0
        feeMinor = Math.abs(signedAmt)
      } else {
        warnings.push(`Skipped unrecognized IBKR cash transaction type "${rawType}"`)
        continue
      }

      const market =
        rawSym.length > 0
          ? inferBrokerMarket({
              symbol: rawSym,
              listingExchange: a.listingExchange,
              exchange: a.exchange,
              currency,
              rawCurrency,
              description: desc
            })
          : null
      const symbol = rawSym.length > 0 && market ? normalizeBrokerSymbol(rawSym, market) : null

      // ONLY transactionID is a unique cash-transaction identifier; NEVER use shared `actionID`
      // as a dedup alias because dividend + withholding tax share the same `actionID`!
      const cleanCashTxId = (a.transactionID ?? '').trim()
      const authoritativeCashId = firstNonBlank(cleanCashTxId)
      const cashAuthKeys = cleanCashTxId ? [`tx:${cleanCashTxId}`] : []
      const externalId =
        authoritativeCashId || `ibkr-cash-${eventDate}-${eventType}-${cashTxSeq}`

      const contentFingerprint = makeTxFingerprint('ibkr', {
        eventDate,
        eventType,
        symbol,
        quantityScaled: null,
        unitPriceScaled: null,
        grossAmountMinor,
        currency,
        feeMinor,
        taxMinor
      })

      transactions.push({
        externalId,
        eventDate,
        eventType,
        symbol,
        market,
        name: symbol ? desc || symbol : null,
        currency,
        quantityScaled: null,
        unitPriceScaled: null,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        notes: desc || rawType,
        contentFingerprint,
        externalIdAuthoritative: authoritativeCashId.length > 0,
        ...(cashAuthKeys.length > 0 ? { authoritativeIdKeys: cashAuthKeys } : {}),
        ...(rowAccountId ? { brokerAccountId: rowAccountId } : {})
      })
    }

    // Parse <CorporateAction .../> (when enabled)
    const corpActionEls = allowCorporateActions
      ? elements.filter((e) => e.tagName === 'CorporateAction')
      : []
    if (corpActionEls.length > 0) {
      for (const el of corpActionEls) {
        const a = el.attrs
        resolveRowAccountId(a)
        const rawSymbol = (a.symbol ?? '').trim()
        const eventDate = normalizeBrokerDate(a.reportDate ?? a.dateTime ?? a.actionDate)
        const desc = (a.description ?? a.type ?? 'CorporateAction').trim()
        if (rawSymbol && eventDate) {
          warnings.push(`IBKR Flex CorporateAction observed (${eventDate} ${rawSymbol}): ${desc}`)
        }
      }
    }

    // Parse <CashReportCurrency .../> and <EquitySummaryInBase .../>
    const cashReportEls = allowAccountSummary
      ? elements.filter((e) => e.tagName === 'CashReportCurrency')
      : []
    for (const el of cashReportEls) {
      const a = el.attrs
      const rowAccountId = resolveRowAccountId(a)
      const rawCur = (a.currency ?? '').trim()
      if (rawCur.toUpperCase() === 'BASE_SUMMARY' || rawCur.length === 0) {
        continue
      }
      const currency = normalizeBrokerCurrency(rawCur)
      if (!currency) {
        warnings.push(`Skipped IBKR cash report with unsupported currency "${rawCur}"`)
        continue
      }
      const endingMinor = tryToMinorUnits(a.endingCash ?? a.endingSettledCash, currency)
      if (endingMinor === null) continue
      rawCashBalances.push({
        currency,
        balanceMinor: endingMinor,
        ...(rowAccountId ? { brokerAccountId: rowAccountId } : {})
      })
    }
  }

  const brokerAccountIds = Array.from(brokerAccountIdSet)
  const optionPositions = classifyOptionPositions(rawOptionPositions, positions)
  const mergedCash = mergeCashBalances(rawCashBalances).map((cb) =>
    brokerAccountIds.length === 1 ? { ...cb, brokerAccountId: brokerAccountIds[0] } : cb
  )

  return {
    provider: 'ibkr',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergedCash,
    warnings,
    brokerAccountIds,
    calibrationEligible: allowAccountSummary && allowOpenPositions && brokerAccountIds.length <= 1
  }
}

export function parseIbkrCsv(rawText: string, fileName?: string): BrokerNormalizedSnapshot {
  const sourceLabel = fileName?.trim() || 'IBKR CSV'
  const { headers, rows } = parseDelimitedTable(rawText)
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []

  if (headers.length === 0) {
    warnings.push('Empty IBKR CSV input')
    return {
      provider: 'ibkr',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  const firstHeader = headers[0]?.trim() ?? ''
  const isMultiSection =
    headers[1]?.trim() === 'Header' ||
    headers[1]?.trim() === 'Data' ||
    firstHeader === 'Statement' ||
    firstHeader === 'Trades' ||
    firstHeader === 'Open Positions'

  const allRows: string[][] = isMultiSection ? [headers, ...rows] : rows
  const brokerAccountIdSet = new Set<string>()
  let statementAccountId: string | null = null
  let txSeq = 0

  const resolveCsvAccountId = (
    cols: ReadonlyArray<string>,
    payload: ReadonlyArray<string>
  ): string | null => {
    const raw = getCell(
      payload,
      findColumnIndex(cols, ['ClientAccountID', 'AccountId', 'Account ID', 'Account'])
    ).trim()
    const resolved = raw || statementAccountId || null
    if (resolved) brokerAccountIdSet.add(resolved)
    return resolved
  }

  const parseTradeRow = (cols: ReadonlyArray<string>, payload: ReadonlyArray<string>): void => {
    txSeq += 1
    const rowAccountId = resolveCsvAccountId(cols, payload)
    const assetCat = getCell(payload, findColumnIndex(cols, ['Asset Category', 'AssetClass']))
    if (isUnsupportedDerivativeCategory(assetCat)) {
      warnings.push(`Skipped non-spot IBKR CSV trade (${assetCat})`)
      return
    }
    const rawCur = getCell(payload, findColumnIndex(cols, ['Currency']))
    const currency = normalizeBrokerCurrency(rawCur, 'USD')
    if (!currency) {
      warnings.push(`Skipped IBKR CSV trade with unsupported currency "${rawCur}"`)
      return
    }
    const eventDate = normalizeBrokerDate(
      getCell(payload, findColumnIndex(cols, ['Date/Time', 'TradeDate', 'Date']))
    )
    if (!eventDate) return
    const rawSymbol = getCell(payload, findColumnIndex(cols, ['Symbol']))
    if (!rawSymbol) return
    if (parseOccOptionSymbol(rawSymbol) !== null) {
      warnings.push(`Skipped non-spot IBKR CSV option trade: ${rawSymbol}`)
      return
    }

    const exchange = getCell(payload, findColumnIndex(cols, ['ListingExchange', 'Exchange']))
    const desc = getCell(payload, findColumnIndex(cols, ['Description', 'Notes/Codes']))
    const market = inferBrokerMarket({
      symbol: rawSymbol,
      listingExchange: exchange,
      currency,
      rawCurrency: rawCur,
      assetCategory: assetCat,
      description: desc
    })
    const symbol = normalizeBrokerSymbol(rawSymbol, market)
    const signedQty = tryToScaledQty(getCell(payload, findColumnIndex(cols, ['Quantity'])))
    if (signedQty === null || signedQty === 0) return

    const rawSide = getCell(payload, findColumnIndex(cols, ['Buy/Sell', 'Side'])).toUpperCase()
    const eventType: LedgerEventType =
      rawSide.startsWith('BUY') || rawSide === 'BOT'
        ? 'BUY'
        : rawSide.startsWith('SELL') || rawSide === 'SLD'
          ? 'SELL'
          : signedQty < 0
            ? 'SELL'
            : 'BUY'
    const quantityScaled = Math.abs(signedQty)
    const unitPriceScaled = Math.abs(
      tryToScaledPrice(getCell(payload, findColumnIndex(cols, ['T. Price', 'TradePrice', 'Price']))) ?? 0
    )
    const rawProceeds = tryToMinorUnits(
      getCell(payload, findColumnIndex(cols, ['Proceeds', 'NetCash'])),
      currency
    )
    const grossAmountMinor =
      rawProceeds !== null
        ? Math.abs(rawProceeds)
        : calcGrossMinor(quantityScaled, unitPriceScaled, currency)
    const feeMinor = Math.abs(
      tryToMinorUnits(
        getCell(payload, findColumnIndex(cols, ['Comm/Fee', 'IBCommission', 'Fee'])),
        currency
      ) ?? 0
    )
    const csvIbExecId = getCell(payload, findColumnIndex(cols, ['IBExecID'])).trim()
    const csvTradeId = getCell(payload, findColumnIndex(cols, ['TradeID'])).trim()
    const csvTxId = getCell(payload, findColumnIndex(cols, ['TransactionID'])).trim()
    const csvAuthId = firstNonBlank(csvIbExecId, csvTradeId, csvTxId)
    const csvAuthKeys: string[] = []
    if (csvIbExecId) csvAuthKeys.push(`exec:${csvIbExecId}`)
    if (csvTradeId) csvAuthKeys.push(`trade:${csvTradeId}`)
    if (csvTxId) csvAuthKeys.push(`tx:${csvTxId}`)
    const csvSecondaryIds = Array.from(
      new Set([csvIbExecId, csvTradeId, csvTxId].filter((val) => val.length > 0 && val !== csvAuthId))
    )
    const externalId = csvAuthId || `ibkr-csv-${eventDate}-${symbol}-${txSeq}`

    transactions.push({
      externalId,
      eventDate,
      eventType,
      symbol,
      market,
      name: desc || symbol,
      currency,
      externalIdAuthoritative: csvAuthId.length > 0,
      ...(csvSecondaryIds.length > 0 ? { secondaryExternalIds: csvSecondaryIds } : {}),
      ...(csvAuthKeys.length > 0 ? { authoritativeIdKeys: csvAuthKeys } : {}),
      ...(rowAccountId ? { brokerAccountId: rowAccountId } : {}),
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor: 0,
      notes: desc || `${eventType} ${symbol}`,
      contentFingerprint: makeTxFingerprint('ibkr', {
        eventDate,
        eventType,
        symbol,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        currency,
        feeMinor,
        taxMinor: 0
      })
    })
  }

  if (isMultiSection) {
    const sectionHeaders = new Map<string, string[]>()
    for (const row of allRows) {
      const section = (row[0] ?? '').trim()
      const discriminator = (row[1] ?? '').trim()
      if (discriminator === 'Header') {
        sectionHeaders.set(section, row.slice(2).map((c) => c.trim()))
        continue
      }
      if (discriminator !== 'Data') continue
      const cols = sectionHeaders.get(section)
      if (!cols) continue
      const payload = row.slice(2)

      if (section === 'Account Information') {
        const fieldName = getCell(payload, findColumnIndex(cols, ['Field Name'])).trim().toLowerCase()
        const fieldVal = getCell(payload, findColumnIndex(cols, ['Field Value'])).trim()
        if ((fieldName === 'account' || fieldName === 'account id' || fieldName === 'clientaccountid') && fieldVal) {
          statementAccountId = fieldVal
          brokerAccountIdSet.add(fieldVal)
        }
      } else if (section === 'Trades') {
        const disc = getCell(payload, findColumnIndex(cols, ['DataDiscriminator']))
        if (disc && disc !== 'Order' && disc !== 'Trade') continue
        parseTradeRow(cols, payload)
      } else if (section === 'Open Positions') {
        const disc = getCell(payload, findColumnIndex(cols, ['DataDiscriminator']))
        if (disc && disc !== 'Summary') continue
        const assetCat = getCell(payload, findColumnIndex(cols, ['Asset Category']))
        const rawCur = getCell(payload, findColumnIndex(cols, ['Currency']))
        const currency = normalizeBrokerCurrency(rawCur)
        const rawSym = getCell(payload, findColumnIndex(cols, ['Symbol']))
        if (
          isEquityOptionCategory(assetCat) ||
          (rawSym.length > 0 && parseOccOptionSymbol(rawSym) !== null)
        ) {
          const signedContracts = parseSignedNumber(
            getCell(payload, findColumnIndex(cols, ['Quantity']))
          )
          const mult = parseSignedNumber(getCell(payload, findColumnIndex(cols, ['Mult', 'Multiplier'])))
          if (currency && rawSym && signedContracts !== null && signedContracts !== 0) {
            const parsedOpt = buildNormalizedOptionPosition({
              brokerSymbol: rawSym,
              signedContracts,
              multiplier: mult,
              currency,
              marketValueMinor: tryToMinorUnits(
                getCell(payload, findColumnIndex(cols, ['Value', 'PositionValue'])),
                currency
              ),
              markPriceScaled: tryToScaledPrice(
                getCell(payload, findColumnIndex(cols, ['Close Price', 'MarkPrice']))
              ),
              costBasisTotalMinor: tryToMinorUnits(
                getCell(payload, findColumnIndex(cols, ['Cost Basis', 'CostBasisMoney'])),
                currency
              ),
              avgCostPriceScaled: tryToScaledPrice(
                getCell(payload, findColumnIndex(cols, ['Cost Price', 'CostBasisPrice']))
              ),
              explicitUnrealizedPnlMinor: tryToMinorUnits(
                getCell(payload, findColumnIndex(cols, ['Unrealized P/L', 'Unrealized P&L', 'FifoPnlUnrealized'])),
                currency
              )
            })
            if (parsedOpt) {
              rawOptionPositions.push(parsedOpt)
              warnings.push(
                `Parsed read-only US equity option position (${assetCat || 'OPT'}, excluded from spot ledger commit): ${rawSym}`
              )
              continue
            }
          }
          warnings.push(`Skipped non-spot IBKR CSV position (${assetCat || 'OPT'}): ${rawSym || 'unknown'}`)
          continue
        }
        if (isUnsupportedDerivativeCategory(assetCat)) {
          warnings.push(`Skipped non-spot IBKR CSV position (${assetCat}): ${rawSym || 'unknown'}`)
          continue
        }
        if (!currency) continue
        if (!rawSym) continue
        const quantityScaled = tryToScaledQty(getCell(payload, findColumnIndex(cols, ['Quantity'])))
        if (quantityScaled === null || quantityScaled === 0) continue
        const market = inferBrokerMarket({
          symbol: rawSym,
          currency,
          rawCurrency: rawCur,
          assetCategory: assetCat
        })
        const symbol = normalizeBrokerSymbol(rawSym, market)
        const costPriceScaled = tryToScaledPrice(
          getCell(payload, findColumnIndex(cols, ['Cost Price', 'CostBasisPrice']))
        )
        const marketPriceScaled = tryToScaledPrice(
          getCell(payload, findColumnIndex(cols, ['Close Price', 'MarkPrice']))
        )
        const marketValueMinor = tryToMinorUnits(
          getCell(payload, findColumnIndex(cols, ['Value', 'PositionValue'])),
          currency
        )
        const posAccountId = resolveCsvAccountId(cols, payload)
        positions.push({
          symbol,
          market,
          name: symbol,
          currency,
          quantityScaled,
          costPriceScaled: costPriceScaled !== null ? Math.abs(costPriceScaled) : null,
          marketPriceScaled: marketPriceScaled !== null ? Math.abs(marketPriceScaled) : null,
          marketValueMinor,
          ...(posAccountId ? { brokerAccountId: posAccountId } : {})
        })
      } else if (section === 'Cash Report') {
        const curSummary = getCell(payload, findColumnIndex(cols, ['Currency Summary']))
        if (!curSummary.toLowerCase().includes('ending cash')) continue
        const rawCur = getCell(payload, findColumnIndex(cols, ['Currency']))
        if (rawCur.toLowerCase().includes('base currency')) continue
        const currency = normalizeBrokerCurrency(rawCur)
        if (!currency) continue
        const totalMinor = tryToMinorUnits(getCell(payload, findColumnIndex(cols, ['Total'])), currency)
        if (totalMinor === null) continue
        const cashAccountId = resolveCsvAccountId(cols, payload)
        rawCashBalances.push({
          currency,
          balanceMinor: totalMinor,
          ...(cashAccountId ? { brokerAccountId: cashAccountId } : {})
        })
      } else if (
        section === 'Dividends' ||
        section === 'Withholding Tax' ||
        section === 'Interest' ||
        section === 'Deposits & Withdrawals'
      ) {
        txSeq += 1
        const rawCur = getCell(payload, findColumnIndex(cols, ['Currency']))
        if (rawCur.toLowerCase().startsWith('total')) continue
        const currency = normalizeBrokerCurrency(rawCur)
        if (!currency) continue
        const eventDate = normalizeBrokerDate(
          getCell(payload, findColumnIndex(cols, ['Date', 'Settle Date']))
        )
        if (!eventDate) continue
        const signedAmt = tryToMinorUnits(getCell(payload, findColumnIndex(cols, ['Amount'])), currency)
        if (signedAmt === null || signedAmt === 0) continue
        const desc = getCell(payload, findColumnIndex(cols, ['Description']))
        const rawSym =
          getCell(payload, findColumnIndex(cols, ['Symbol'])) ||
          extractLeadingTickerFromDescription(desc) ||
          ''
        const market = rawSym ? inferBrokerMarket({ symbol: rawSym, currency, rawCurrency: rawCur }) : null
        const symbol = rawSym && market ? normalizeBrokerSymbol(rawSym, market) : null

        const eventType: LedgerEventType =
          section === 'Withholding Tax'
            ? 'DIVIDEND_TAX_ADJUSTMENT'
            : section === 'Dividends'
              ? 'DIVIDEND'
              : section === 'Interest'
                ? 'INTEREST'
                : signedAmt >= 0
                  ? 'DEPOSIT'
                  : 'WITHDRAW'

        const grossAmountMinor = eventType === 'DIVIDEND_TAX_ADJUSTMENT' ? 0 : Math.abs(signedAmt)
        const taxMinor = eventType === 'DIVIDEND_TAX_ADJUSTMENT' ? Math.abs(signedAmt) : 0

        const cashRowAccountId = resolveCsvAccountId(cols, payload)
        const cashTxId = getCell(payload, findColumnIndex(cols, ['TransactionID'])).trim()
        transactions.push({
          externalId: cashTxId || `ibkr-csv-${section.toLowerCase()}-${eventDate}-${txSeq}`,
          externalIdAuthoritative: cashTxId.length > 0,
          ...(cashTxId ? { authoritativeIdKeys: [`tx:${cashTxId}`] } : {}),
          ...(cashRowAccountId ? { brokerAccountId: cashRowAccountId } : {}),
          eventDate,
          eventType,
          symbol,
          market,
          name: symbol ? desc || symbol : null,
          currency,
          quantityScaled: null,
          unitPriceScaled: null,
          grossAmountMinor,
          feeMinor: 0,
          taxMinor,
          notes: desc || section,
          contentFingerprint: makeTxFingerprint('ibkr', {
            eventDate,
            eventType,
            symbol,
            quantityScaled: null,
            unitPriceScaled: null,
            grossAmountMinor,
            currency,
            feeMinor: 0,
            taxMinor
          })
        })
      }
    }
  } else {
    for (const row of allRows) {
      parseTradeRow(headers, row)
    }
  }

  const brokerAccountIds = Array.from(brokerAccountIdSet)
  const optionPositions = classifyOptionPositions(rawOptionPositions, positions)

  return {
    provider: 'ibkr',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergeCashBalances(rawCashBalances).map((cb) =>
      brokerAccountIds.length === 1 ? { ...cb, brokerAccountId: brokerAccountIds[0] } : cb
    ),
    warnings,
    brokerAccountIds
  }
}
