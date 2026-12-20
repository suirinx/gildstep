// Firstrade OFX/QFX (SGML 1.x & XML 2.x), Official History CSV & Positions CSV Parser.
// Extracted from brokerSyncParsers.ts for modular maintainability (zero behavior change).
// Zero Electron / DOM / Node-FS dependencies.

import type {
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  CurrencyCode,
  LedgerEventType
} from '../types/domain'
import { parseDelimitedTable } from './csvFingerprint'
import {
  calcGrossMinor
} from './money'
import {
  buildNormalizedOptionPosition,
  classifyOptionPositions,
  decodeXmlEntities,
  deriveUnitPriceFromTotalMinor,
  findColumnIndex,
  getCell,
  inferBrokerMarket,
  isEquityOptionCategory,
  isUnsupportedDerivativeCategory,
  locateCsvHeaderRow,
  makeTxFingerprint,
  mergeCashBalances,
  normalizeBrokerCurrency,
  normalizeBrokerDate,
  normalizeBrokerSymbol,
  parseOccOptionSymbol,
  parseSignedNumber,
  tryToMinorUnits,
  tryToScaledPrice,
  tryToScaledQty,
  type BrokerNormalizedOptionPosition,
  type BrokerNormalizedSnapshot
} from './brokerParserUtils'

// ---------------------------------------------------------------------------
// 6. Firstrade Parser (OFX/QFX + Official History CSV + Positions CSV)
// ---------------------------------------------------------------------------

/**
 * Linear-time O(n) OFX container block extractor (supports both SGML 1.x and XML 2.x).
 */
function extractOfxBlocks(content: string, tagName: string): string[] {
  const blocks: string[] = []
  const upper = content.toUpperCase()
  const openToken = `<${tagName.toUpperCase()}>`
  const closeToken = `</${tagName.toUpperCase()}>`
  let cursor = 0

  while (cursor < upper.length) {
    const startIdx = upper.indexOf(openToken, cursor)
    if (startIdx === -1) break
    const bodyStart = startIdx + openToken.length
    const endIdx = upper.indexOf(closeToken, bodyStart)
    if (endIdx === -1) {
      // Fallback for unclosed container at end of section
      blocks.push(content.slice(bodyStart))
      break
    }
    blocks.push(content.slice(bodyStart, endIdx))
    cursor = endIdx + closeToken.length
  }
  return blocks
}

/**
 * Linear-time O(n) OFX leaf field reader (handles both `<TAG>value\n` SGML and `<TAG>value</TAG>` XML).
 */
function readOfxTagValue(block: string, tagName: string): string | null {
  const upper = block.toUpperCase()
  const openToken = `<${tagName.toUpperCase()}>`
  const idx = upper.indexOf(openToken)
  if (idx === -1) return null
  const valStart = idx + openToken.length
  let valEnd = block.length
  for (let i = valStart; i < block.length; i++) {
    const ch = block[i]
    if (ch === '<' || ch === '\r' || ch === '\n') {
      valEnd = i
      break
    }
  }
  const value = decodeXmlEntities(block.slice(valStart, valEnd).trim())
  return value.length > 0 ? value : null
}

function isOfxContent(trimmed: string): boolean {
  const head = trimmed.slice(0, 2048).toUpperCase()
  return (
    head.includes('<OFX>') ||
    head.includes('OFXHEADER:') ||
    head.includes('<INVTRANLIST>') ||
    head.includes('<POSSTOCK>') ||
    head.includes('<POSOPT>') ||
    head.includes('<BUYSTOCK>') ||
    head.includes('<SELLSTOCK>')
  )
}

function parseFirstradeOfx(rawText: string, sourceLabel: string): BrokerNormalizedSnapshot {
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []

  const defaultCurrency = normalizeBrokerCurrency(readOfxTagValue(rawText, 'CURDEF'), 'USD') ?? 'USD'

  // 1. Parse <SECLIST> to map CUSIP/UNIQUEID -> { ticker, name } and <OPTINFO> option metadata
  const securityByUniqueId = new Map<string, { ticker: string; name: string }>()
  const secInfoBlocks = extractOfxBlocks(rawText, 'SECINFO')
  for (const secBlock of secInfoBlocks) {
    const uniqueId = readOfxTagValue(secBlock, 'UNIQUEID')
    const ticker = readOfxTagValue(secBlock, 'TICKER')
    const secName = readOfxTagValue(secBlock, 'SECNAME')
    if (uniqueId && ticker) {
      securityByUniqueId.set(uniqueId.toUpperCase(), {
        ticker: ticker.toUpperCase(),
        name: secName || ticker.toUpperCase()
      })
    }
  }

  interface OfxOptInfoMeta {
    ticker: string | null
    secName: string | null
    optType: string | null
    strikePrice: string | null
    dtExpire: string | null
    shPerCtrct: number | null
    underlyingUniqueId: string | null
  }
  const optInfoByUniqueId = new Map<string, OfxOptInfoMeta>()
  for (const optBlock of extractOfxBlocks(rawText, 'OPTINFO')) {
    const secInfoSlice = extractOfxBlocks(optBlock, 'SECINFO')[0] ?? optBlock
    const uniqueId = readOfxTagValue(secInfoSlice, 'UNIQUEID')
    if (!uniqueId) continue
    const secIdInOpt = extractOfxBlocks(optBlock, 'SECID')
    // When OPTINFO contains an underlying <SECID> outside <SECINFO>, capture it as underlying reference
    const underlyingUniqueId =
      secIdInOpt.length >= 2 ? readOfxTagValue(secIdInOpt[1], 'UNIQUEID') : null
    optInfoByUniqueId.set(uniqueId.toUpperCase(), {
      ticker: readOfxTagValue(secInfoSlice, 'TICKER'),
      secName: readOfxTagValue(secInfoSlice, 'SECNAME'),
      optType: readOfxTagValue(optBlock, 'OPTTYPE'),
      strikePrice: readOfxTagValue(optBlock, 'STRIKEPRICE'),
      dtExpire: readOfxTagValue(optBlock, 'DTEXPIRE'),
      shPerCtrct: parseSignedNumber(readOfxTagValue(optBlock, 'SHPERCTRCT')),
      underlyingUniqueId
    })
  }

  const resolveOfxSecurity = (block: string): { symbol: string | null; name: string | null } => {
    const directTicker = readOfxTagValue(block, 'TICKER')
    const uniqueId = readOfxTagValue(block, 'UNIQUEID')
    if (uniqueId) {
      const mapped = securityByUniqueId.get(uniqueId.toUpperCase())
      if (mapped) {
        return { symbol: mapped.ticker, name: mapped.name }
      }
    }
    if (directTicker) {
      return { symbol: directTicker.toUpperCase(), name: readOfxTagValue(block, 'SECNAME') || directTicker.toUpperCase() }
    }
    if (uniqueId) {
      return { symbol: uniqueId.toUpperCase(), name: uniqueId.toUpperCase() }
    }
    return { symbol: null, name: null }
  }

  let txSeq = 0

  // 2. Parse Buy / Sell / Reinvest blocks inside OFX
  const tradeTagSpecs: Array<{ tag: string; eventType: LedgerEventType }> = [
    { tag: 'BUYSTOCK', eventType: 'BUY' },
    { tag: 'BUYMF', eventType: 'BUY' },
    { tag: 'BUYDEBT', eventType: 'BUY' },
    { tag: 'BUYOTHER', eventType: 'BUY' },
    { tag: 'SELLSTOCK', eventType: 'SELL' },
    { tag: 'SELLMF', eventType: 'SELL' },
    { tag: 'SELLDEBT', eventType: 'SELL' },
    { tag: 'SELLOTHER', eventType: 'SELL' },
    { tag: 'REINVEST', eventType: 'DRIP' }
  ]

  for (const spec of tradeTagSpecs) {
    const blocks = extractOfxBlocks(rawText, spec.tag)
    for (const block of blocks) {
      txSeq += 1
      const eventDate = normalizeBrokerDate(
        readOfxTagValue(block, 'DTTRADE') ??
          readOfxTagValue(block, 'DTSETTLE') ??
          readOfxTagValue(block, 'DTPOSTED')
      )
      if (!eventDate) {
        warnings.push(`Skipped Firstrade OFX ${spec.tag} with invalid date`)
        continue
      }

      const cur = normalizeBrokerCurrency(readOfxTagValue(block, 'CURSYM'), defaultCurrency) ?? defaultCurrency
      const sec = resolveOfxSecurity(block)
      if (!sec.symbol) {
        warnings.push(`Skipped Firstrade OFX ${spec.tag} missing security symbol`)
        continue
      }
      if (parseOccOptionSymbol(sec.symbol) !== null) {
        warnings.push(`Skipped non-spot Firstrade OFX option transaction (${spec.tag}): ${sec.symbol}`)
        continue
      }
      const market = inferBrokerMarket({ symbol: sec.symbol, currency: cur })
      const symbol = normalizeBrokerSymbol(sec.symbol, market)

      const signedQty = tryToScaledQty(readOfxTagValue(block, 'UNITS'))
      if (signedQty === null || signedQty === 0) continue
      const quantityScaled = Math.abs(signedQty)
      const unitPriceScaled = Math.abs(tryToScaledPrice(readOfxTagValue(block, 'UNITPRICE')) ?? 0)
      const commMinor = Math.abs(tryToMinorUnits(readOfxTagValue(block, 'COMMISSION'), cur) ?? 0)
      const feesMinor = Math.abs(tryToMinorUnits(readOfxTagValue(block, 'FEES'), cur) ?? 0)
      const feeMinor = commMinor + feesMinor
      const taxMinor =
        Math.abs(tryToMinorUnits(readOfxTagValue(block, 'TAXES'), cur) ?? 0) +
        Math.abs(tryToMinorUnits(readOfxTagValue(block, 'WITHHOLDING'), cur) ?? 0)
      const totalMinor = tryToMinorUnits(readOfxTagValue(block, 'TOTAL'), cur)

      const grossAmountMinor =
        quantityScaled > 0 && unitPriceScaled > 0
          ? calcGrossMinor(quantityScaled, unitPriceScaled, cur)
          : Math.abs(totalMinor ?? 0)

      const fitId = readOfxTagValue(block, 'FITID') || `ft-ofx-${spec.tag.toLowerCase()}-${eventDate}-${txSeq}`
      const memo = readOfxTagValue(block, 'MEMO') || `${spec.eventType} ${symbol}`

      transactions.push({
        externalId: fitId,
        eventDate,
        eventType: spec.eventType,
        symbol,
        market,
        name: sec.name || symbol,
        currency: cur,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        notes: memo,
        contentFingerprint: makeTxFingerprint('firstrade', {
          eventDate,
          eventType: spec.eventType,
          symbol,
          quantityScaled,
          unitPriceScaled,
          grossAmountMinor,
          currency: cur,
          feeMinor,
          taxMinor
        })
      })
    }
  }

  // 3. Parse <INCOME> blocks (Dividends / Interest / Withholding)
  for (const block of extractOfxBlocks(rawText, 'INCOME')) {
    txSeq += 1
    const eventDate = normalizeBrokerDate(
      readOfxTagValue(block, 'DTTRADE') ??
        readOfxTagValue(block, 'DTSETTLE') ??
        readOfxTagValue(block, 'DTPOSTED')
    )
    if (!eventDate) continue
    const cur = normalizeBrokerCurrency(readOfxTagValue(block, 'CURSYM'), defaultCurrency) ?? defaultCurrency
    const incomeType = (readOfxTagValue(block, 'INCOMETYPE') ?? 'DIV').toUpperCase()
    const memo = readOfxTagValue(block, 'MEMO') || incomeType
    const sec = resolveOfxSecurity(block)
    const market = sec.symbol ? inferBrokerMarket({ symbol: sec.symbol, currency: cur }) : null
    const symbol = sec.symbol && market ? normalizeBrokerSymbol(sec.symbol, market) : null

    const totalMinor = tryToMinorUnits(readOfxTagValue(block, 'TOTAL'), cur) ?? 0
    const taxMinor = Math.abs(
      (tryToMinorUnits(readOfxTagValue(block, 'WITHHOLDING'), cur) ?? 0) +
        (tryToMinorUnits(readOfxTagValue(block, 'TAXES'), cur) ?? 0)
    )
    const eventType: LedgerEventType =
      incomeType === 'INTEREST' || memo.toLowerCase().includes('interest') ? 'INTEREST' : 'DIVIDEND'
    const grossAmountMinor = Math.abs(totalMinor)
    const fitId = readOfxTagValue(block, 'FITID') || `ft-ofx-income-${eventDate}-${txSeq}`

    transactions.push({
      externalId: fitId,
      eventDate,
      eventType,
      symbol,
      market,
      name: symbol ? sec.name || symbol : null,
      currency: cur,
      quantityScaled: null,
      unitPriceScaled: null,
      grossAmountMinor,
      feeMinor: 0,
      taxMinor,
      notes: memo,
      contentFingerprint: makeTxFingerprint('firstrade', {
        eventDate,
        eventType,
        symbol,
        quantityScaled: null,
        unitPriceScaled: null,
        grossAmountMinor,
        currency: cur,
        feeMinor: 0,
        taxMinor
      })
    })
  }

  // 4. Parse <INVBANKTRAN> (ACH / Wire / Cash Interest / Withholding)
  for (const bankBlock of extractOfxBlocks(rawText, 'INVBANKTRAN')) {
    txSeq += 1
    const eventDate = normalizeBrokerDate(readOfxTagValue(bankBlock, 'DTPOSTED'))
    if (!eventDate) continue
    const cur = normalizeBrokerCurrency(readOfxTagValue(bankBlock, 'CURSYM'), defaultCurrency) ?? defaultCurrency
    const trnAmt = tryToMinorUnits(readOfxTagValue(bankBlock, 'TRNAMT'), cur)
    if (trnAmt === null || trnAmt === 0) continue
    const trnType = (readOfxTagValue(bankBlock, 'TRNTYPE') ?? '').toUpperCase()
    const memo = readOfxTagValue(bankBlock, 'MEMO') || readOfxTagValue(bankBlock, 'NAME') || trnType
    const memoLower = memo.toLowerCase()

    let eventType: LedgerEventType
    let grossAmountMinor = Math.abs(trnAmt)
    let feeMinor = 0
    let taxMinor = 0

    if (memoLower.includes('withholding') || memoLower.includes('foreign tax') || memoLower.includes('nra tax')) {
      eventType = 'DIVIDEND_TAX_ADJUSTMENT'
      grossAmountMinor = 0
      taxMinor = Math.abs(trnAmt)
    } else if (trnType === 'INT' || memoLower.includes('interest')) {
      eventType = 'INTEREST'
    } else if (trnType === 'FEE' || trnType === 'SRVCHG') {
      eventType = 'FEE'
      grossAmountMinor = 0
      feeMinor = Math.abs(trnAmt)
    } else {
      eventType = trnAmt >= 0 ? 'DEPOSIT' : 'WITHDRAW'
    }

    const fitId = readOfxTagValue(bankBlock, 'FITID') || `ft-ofx-bank-${eventDate}-${txSeq}`

    transactions.push({
      externalId: fitId,
      eventDate,
      eventType,
      symbol: null,
      market: null,
      name: null,
      currency: cur,
      quantityScaled: null,
      unitPriceScaled: null,
      grossAmountMinor,
      feeMinor,
      taxMinor,
      notes: memo,
      contentFingerprint: makeTxFingerprint('firstrade', {
        eventDate,
        eventType,
        symbol: null,
        quantityScaled: null,
        unitPriceScaled: null,
        grossAmountMinor,
        currency: cur,
        feeMinor,
        taxMinor
      })
    })
  }

  // Skip non-spot OFX option trades (<BUYOPT>, <SELLOPT>, <CLOSUREOPT>) with explicit warnings
  for (const optTxTag of ['BUYOPT', 'SELLOPT', 'CLOSUREOPT']) {
    const optTxBlocks = extractOfxBlocks(rawText, optTxTag)
    for (const optTxBlock of optTxBlocks) {
      const sec = resolveOfxSecurity(optTxBlock)
      warnings.push(
        `Skipped non-spot Firstrade OFX option trade (${optTxTag}): ${sec.symbol || 'unknown'}`
      )
    }
  }

  // 5. Parse <POSSTOCK> / <POSMF> / <POSDEBT> / <POSOTHER> (and <POSOPT> as read-only optionPositions)
  for (const posTag of ['POSSTOCK', 'POSMF', 'POSDEBT', 'POSOTHER']) {
    for (const block of extractOfxBlocks(rawText, posTag)) {
      const cur = normalizeBrokerCurrency(readOfxTagValue(block, 'CURSYM'), defaultCurrency) ?? defaultCurrency
      const sec = resolveOfxSecurity(block)
      if (!sec.symbol) continue
      if (posTag === 'POSOTHER' && parseOccOptionSymbol(sec.symbol) !== null) {
        const rawUnits = parseSignedNumber(readOfxTagValue(block, 'UNITS'))
        const posType = (readOfxTagValue(block, 'POSTYPE') ?? '').toUpperCase()
        const signedContracts =
          rawUnits !== null && rawUnits !== 0
            ? posType === 'SHORT'
              ? -Math.abs(rawUnits)
              : rawUnits
            : null
        if (signedContracts !== null) {
          const parsedOpt = buildNormalizedOptionPosition({
            brokerSymbol: sec.symbol,
            signedContracts,
            currency: cur,
            marketValueMinor: tryToMinorUnits(readOfxTagValue(block, 'MKTVAL'), cur),
            markPriceScaled: tryToScaledPrice(readOfxTagValue(block, 'UNITPRICE')),
            costBasisTotalMinor: tryToMinorUnits(readOfxTagValue(block, 'COSTBASIS'), cur),
            avgCostPriceScaled: tryToScaledPrice(readOfxTagValue(block, 'AVGCOST'))
          })
          if (parsedOpt) {
            rawOptionPositions.push(parsedOpt)
            warnings.push(
              `Parsed read-only US equity option position (OPT, excluded from spot ledger commit): ${sec.symbol}`
            )
            continue
          }
        }
      }
      const market = inferBrokerMarket({ symbol: sec.symbol, currency: cur })
      const symbol = normalizeBrokerSymbol(sec.symbol, market)
      const quantityScaled = tryToScaledQty(readOfxTagValue(block, 'UNITS'))
      if (quantityScaled === null || quantityScaled === 0) continue

      const marketPriceScaled = tryToScaledPrice(readOfxTagValue(block, 'UNITPRICE'))
      let marketValueMinor = tryToMinorUnits(readOfxTagValue(block, 'MKTVAL'), cur)
      if (marketValueMinor === null && marketPriceScaled !== null) {
        marketValueMinor = calcGrossMinor(Math.abs(quantityScaled), Math.abs(marketPriceScaled), cur)
      }
      let costPriceScaled = tryToScaledPrice(readOfxTagValue(block, 'AVGCOST'))
      if (costPriceScaled === null) {
        const costBasisMinor = tryToMinorUnits(readOfxTagValue(block, 'COSTBASIS'), cur)
        if (costBasisMinor !== null) {
          costPriceScaled = deriveUnitPriceFromTotalMinor(costBasisMinor, quantityScaled, cur)
        }
      }

      positions.push({
        symbol,
        market,
        name: sec.name || symbol,
        currency: cur,
        quantityScaled,
        costPriceScaled: costPriceScaled !== null ? Math.abs(costPriceScaled) : null,
        marketPriceScaled: marketPriceScaled !== null ? Math.abs(marketPriceScaled) : null,
        marketValueMinor
      })
    }
  }

  for (const block of extractOfxBlocks(rawText, 'POSOPT')) {
    const cur = normalizeBrokerCurrency(readOfxTagValue(block, 'CURSYM'), defaultCurrency) ?? defaultCurrency
    const uniqueId = readOfxTagValue(block, 'UNIQUEID')
    const optMeta = uniqueId ? optInfoByUniqueId.get(uniqueId.toUpperCase()) : undefined
    const sec = resolveOfxSecurity(block)
    const brokerSym = optMeta?.ticker || sec.symbol || optMeta?.secName || uniqueId || ''
    const rawUnits = parseSignedNumber(readOfxTagValue(block, 'UNITS'))
    const posType = (readOfxTagValue(block, 'POSTYPE') ?? '').toUpperCase()
    const signedContracts =
      rawUnits !== null && rawUnits !== 0
        ? posType === 'SHORT'
          ? -Math.abs(rawUnits)
          : posType === 'LONG'
            ? Math.abs(rawUnits)
            : rawUnits
        : null

    if (brokerSym.length > 0 && signedContracts !== null) {
      const underlyingFromMeta =
        (optMeta?.underlyingUniqueId
          ? securityByUniqueId.get(optMeta.underlyingUniqueId.toUpperCase())?.ticker
          : undefined) ??
        (optMeta?.secName ? optMeta.secName.trim().split(/\s+/)[0] : undefined)
      const parsedOpt = buildNormalizedOptionPosition({
        brokerSymbol: brokerSym,
        underlyingSymbol: underlyingFromMeta,
        putCall: optMeta?.optType,
        strikeRaw: optMeta?.strikePrice,
        expirationRaw: optMeta?.dtExpire,
        signedContracts,
        multiplier: optMeta?.shPerCtrct,
        currency: cur,
        marketValueMinor: tryToMinorUnits(readOfxTagValue(block, 'MKTVAL'), cur),
        markPriceScaled: tryToScaledPrice(readOfxTagValue(block, 'UNITPRICE')),
        costBasisTotalMinor: tryToMinorUnits(readOfxTagValue(block, 'COSTBASIS'), cur),
        avgCostPriceScaled: tryToScaledPrice(readOfxTagValue(block, 'AVGCOST'))
      })
      if (parsedOpt) {
        rawOptionPositions.push(parsedOpt)
        warnings.push(
          `Parsed read-only US equity option position (OPT, excluded from spot ledger commit): ${brokerSym}`
        )
        continue
      }
    }
    warnings.push(`Skipped non-spot Firstrade OFX option position: ${brokerSym || 'unknown'}`)
  }

  // 6. Parse <INVBAL> / <LEDGERBAL>
  const invBalBlocks = extractOfxBlocks(rawText, 'INVBAL')
  for (const balBlock of invBalBlocks) {
    const availCash = tryToMinorUnits(
      readOfxTagValue(balBlock, 'AVAILCASH') ?? readOfxTagValue(balBlock, 'CASHBALANCE'),
      defaultCurrency
    )
    if (availCash !== null) {
      rawCashBalances.push({ currency: defaultCurrency, balanceMinor: availCash })
    }
  }
  if (rawCashBalances.length === 0) {
    for (const ledgerBal of extractOfxBlocks(rawText, 'LEDGERBAL')) {
      const balAmt = tryToMinorUnits(readOfxTagValue(ledgerBal, 'BALAMT'), defaultCurrency)
      if (balAmt !== null) {
        rawCashBalances.push({ currency: defaultCurrency, balanceMinor: balAmt })
      }
    }
  }

  const optionPositions = classifyOptionPositions(rawOptionPositions, positions)

  return {
    provider: 'firstrade',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergeCashBalances(rawCashBalances),
    warnings
  }
}

function mapFirstradeAction(
  rawAction: string,
  description: string,
  signedAmountMinor: number | null,
  interestMinor: number | null
): LedgerEventType | null {
  const act = rawAction.trim().toLowerCase()
  const desc = description.trim().toLowerCase()

  if (act === 'buy' || act === 'bought' || act.startsWith('buy ')) {
    return 'BUY'
  }
  if (act === 'sell' || act === 'sold' || act.startsWith('sell ')) {
    return 'SELL'
  }
  if (
    act.includes('withholding') ||
    act.includes('tax') ||
    desc.includes('withholding') ||
    desc.includes('tax withheld') ||
    desc.includes('foreign tax') ||
    desc.includes('nra tax')
  ) {
    return 'DIVIDEND_TAX_ADJUSTMENT'
  }
  if (act.includes('dividend') || act === 'div' || desc.includes('dividend')) {
    return 'DIVIDEND'
  }
  if (
    act.includes('interest') ||
    desc.includes('interest') ||
    (interestMinor !== null && interestMinor !== 0 && act === 'other')
  ) {
    return 'INTEREST'
  }
  if (act.includes('withdrawal') || act.includes('withdraw') || desc.includes('withdrawal') || desc.includes('wire out')) {
    return 'WITHDRAW'
  }
  if (act.includes('deposit') || desc.includes('deposit') || desc.includes('wire in')) {
    return 'DEPOSIT'
  }
  if (
    act.includes('ach') ||
    act.includes('wire') ||
    act.includes('journal') ||
    act.includes('transfer') ||
    desc.includes('ach') ||
    desc.includes('wire')
  ) {
    return (signedAmountMinor ?? 0) < 0 ? 'WITHDRAW' : 'DEPOSIT'
  }
  if (act.includes('fee') || desc.includes('adr fee') || desc.includes('service fee')) {
    return 'FEE'
  }
  if (act.includes('split') || desc.includes('split')) {
    return 'SPLIT'
  }
  return null
}

function parseFirstradeCsv(rawText: string, sourceLabel: string): BrokerNormalizedSnapshot {
  const { headers: firstRow, rows: restRows } = parseDelimitedTable(rawText)
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []

  if (firstRow.length === 0) {
    warnings.push('Empty Firstrade CSV input')
    return {
      provider: 'firstrade',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  const allRows: ReadonlyArray<ReadonlyArray<string>> = [firstRow, ...restRows]

  // 1. Official Firstrade History CSV: TradeDate + Action + Amount (or RecordType)
  const historyMatch = locateCsvHeaderRow(allRows, (cols) => {
    const dateCol = findColumnIndex(cols, ['TradeDate', 'Trade Date', 'Date'])
    const actionCol = findColumnIndex(cols, ['Action'])
    const amtCol = findColumnIndex(cols, ['Amount'])
    return dateCol >= 0 && actionCol >= 0 && amtCol >= 0
  })

  if (historyMatch) {
    const cols = historyMatch.headers
    const symCol = findColumnIndex(cols, ['Symbol'])
    const qtyCol = findColumnIndex(cols, ['Quantity', 'Qty'])
    const priceCol = findColumnIndex(cols, ['Price'])
    const actionCol = findColumnIndex(cols, ['Action'])
    const descCol = findColumnIndex(cols, ['Description'])
    const tradeDateCol = findColumnIndex(cols, ['TradeDate', 'Trade Date', 'Date'])
    const settledDateCol = findColumnIndex(cols, ['SettledDate', 'Settled Date', 'SettleDate'])
    const interestCol = findColumnIndex(cols, ['Interest'])
    const amountCol = findColumnIndex(cols, ['Amount'])
    const commCol = findColumnIndex(cols, ['Commission'])
    const feeCol = findColumnIndex(cols, ['Fee', 'Fees'])
    const cusipCol = findColumnIndex(cols, ['CUSIP'])
    const recTypeCol = findColumnIndex(cols, ['RecordType', 'Record Type'])

    let seq = 0
    for (const row of historyMatch.dataRows) {
      seq += 1
      const rawAction = getCell(row, actionCol)
      const desc = getCell(row, descCol)
      const recType = getCell(row, recTypeCol)
      const eventDate = normalizeBrokerDate(getCell(row, tradeDateCol) || getCell(row, settledDateCol))
      if (!eventDate) {
        if (rawAction || desc) {
          warnings.push(`Skipped Firstrade history row #${seq} with invalid date`)
        }
        continue
      }

      const currency: CurrencyCode = 'USD'
      const signedAmountMinor = tryToMinorUnits(getCell(row, amountCol), currency)
      const interestMinor = tryToMinorUnits(getCell(row, interestCol), currency)
      const eventType = mapFirstradeAction(rawAction, desc, signedAmountMinor, interestMinor)
      if (!eventType) {
        warnings.push(`Skipped unrecognized Firstrade action "${rawAction || recType}"`)
        continue
      }

      const rawSym = getCell(row, symCol)
      if (
        (rawSym.length > 0 && parseOccOptionSymbol(rawSym) !== null) ||
        isUnsupportedDerivativeCategory(recType)
      ) {
        warnings.push(
          `Skipped non-spot Firstrade history transaction (${rawAction || recType}): ${rawSym || 'unknown'}`
        )
        continue
      }
      const market = rawSym.length > 0 ? inferBrokerMarket({ symbol: rawSym, currency }) : null
      const symbol = rawSym.length > 0 && market ? normalizeBrokerSymbol(rawSym, market) : null

      const rawQty = tryToScaledQty(getCell(row, qtyCol))
      const rawPrice = tryToScaledPrice(getCell(row, priceCol))
      const isTrade = eventType === 'BUY' || eventType === 'SELL'
      const quantityScaled = rawQty !== null && rawQty !== 0 ? Math.abs(rawQty) : isTrade ? 0 : null
      const unitPriceScaled = rawPrice !== null && rawPrice !== 0 ? Math.abs(rawPrice) : isTrade ? 0 : null

      const commMinor = Math.abs(tryToMinorUnits(getCell(row, commCol), currency) ?? 0)
      const extraFeeMinor = Math.abs(tryToMinorUnits(getCell(row, feeCol), currency) ?? 0)
      let feeMinor = commMinor + extraFeeMinor
      let taxMinor = 0
      let grossAmountMinor: number

      if (eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
        grossAmountMinor = 0
        taxMinor = Math.abs(signedAmountMinor ?? 0)
      } else if (eventType === 'FEE') {
        grossAmountMinor = 0
        feeMinor = Math.abs(signedAmountMinor ?? feeMinor)
      } else if (isTrade && quantityScaled && quantityScaled > 0 && unitPriceScaled && unitPriceScaled > 0) {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      } else if (eventType === 'INTEREST') {
        const effAmt = signedAmountMinor !== null && signedAmountMinor !== 0 ? signedAmountMinor : (interestMinor ?? 0)
        grossAmountMinor = Math.abs(effAmt)
      } else {
        grossAmountMinor = Math.abs(signedAmountMinor ?? 0)
      }

      const cusip = getCell(row, cusipCol)
      const externalId = `ft-csv-${eventDate}-${eventType}-${symbol || cusip || 'CASH'}-${seq}`
      const notes = desc || rawAction || recType

      transactions.push({
        externalId,
        externalIdAuthoritative: false,
        eventDate,
        eventType,
        symbol,
        market,
        name: symbol ? desc || symbol : null,
        currency,
        quantityScaled,
        unitPriceScaled,
        grossAmountMinor,
        feeMinor,
        taxMinor,
        notes,
        contentFingerprint: makeTxFingerprint('firstrade', {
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
      })
    }

    return {
      provider: 'firstrade',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: mergeCashBalances(rawCashBalances),
      warnings
    }
  }

  // 2. Firstrade Positions CSV: Symbol + Quantity + (Market Value / Price / Cost Basis)
  const posMatch = locateCsvHeaderRow(allRows, (cols) => {
    const symCol = findColumnIndex(cols, ['Symbol', 'Ticker'])
    const qtyCol = findColumnIndex(cols, ['Quantity', 'Qty', 'Shares'])
    const valCol = findColumnIndex(cols, [
      'Market Value',
      'Mkt Value',
      'Current Value',
      'Last Price',
      'Price',
      'Cost Basis',
      'Total Cost'
    ])
    return symCol >= 0 && qtyCol >= 0 && valCol >= 0
  })

  if (!posMatch) {
    warnings.push('Unrecognized Firstrade CSV format (missing expected History or Positions headers)')
    return {
      provider: 'firstrade',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  const cols = posMatch.headers
  const symCol = findColumnIndex(cols, ['Symbol', 'Ticker'])
  const descCol = findColumnIndex(cols, ['Description', 'Name', 'Security Name'])
  const qtyCol = findColumnIndex(cols, ['Quantity', 'Qty', 'Shares'])
  const priceCol = findColumnIndex(cols, ['Last Price', 'Price', 'Market Price', 'Current Price'])
  const mktValCol = findColumnIndex(cols, ['Market Value', 'Mkt Value', 'Current Value', 'Value'])
  const avgCostCol = findColumnIndex(cols, ['Average Cost', 'Avg Cost', 'Cost/Share', 'Unit Cost', 'Price Paid'])
  const totalCostCol = findColumnIndex(cols, ['Cost Basis', 'Total Cost'])
  const gainLossCol = findColumnIndex(cols, ['Unrealized Gain/Loss', 'Gain/Loss', 'Gain/Loss $', 'Unrealized P&L'])
  const secTypeCol = findColumnIndex(cols, ['Security Type', 'Asset Type', 'Type', 'Asset Class'])

  for (const row of posMatch.dataRows) {
    const rawSym = getCell(row, symCol)
    const desc = getCell(row, descCol)
    const lowerSym = rawSym.toLowerCase()
    if (rawSym.length === 0) continue
    if (lowerSym === 'total' || lowerSym.includes('account total') || lowerSym.includes('portfolio total')) {
      continue
    }

    const currency: CurrencyCode = 'USD'
    if (lowerSym === 'cash' || lowerSym.includes('cash balance') || lowerSym.includes('total cash')) {
      const cashMinor = tryToMinorUnits(getCell(row, mktValCol) || getCell(row, priceCol), currency)
      if (cashMinor !== null) {
        rawCashBalances.push({ currency, balanceMinor: cashMinor })
      }
      continue
    }

    const secType = getCell(row, secTypeCol)
    if (
      isEquityOptionCategory(secType) ||
      parseOccOptionSymbol(rawSym) !== null ||
      (secType.length === 0 && parseOccOptionSymbol(desc) !== null)
    ) {
      const signedContracts = parseSignedNumber(getCell(row, qtyCol))
      const optionBrokerSym = parseOccOptionSymbol(rawSym) !== null ? rawSym : desc || rawSym
      if (signedContracts !== null && signedContracts !== 0) {
        const parsedOpt = buildNormalizedOptionPosition({
          brokerSymbol: optionBrokerSym,
          signedContracts,
          currency,
          marketValueMinor: tryToMinorUnits(getCell(row, mktValCol), currency),
          markPriceScaled: tryToScaledPrice(getCell(row, priceCol)),
          costBasisTotalMinor: tryToMinorUnits(getCell(row, totalCostCol), currency),
          avgCostPriceScaled: tryToScaledPrice(getCell(row, avgCostCol)),
          explicitUnrealizedPnlMinor: tryToMinorUnits(getCell(row, gainLossCol), currency)
        })
        if (parsedOpt) {
          rawOptionPositions.push(parsedOpt)
          warnings.push(
            `Parsed read-only US equity option position (${secType || 'OPT'}, excluded from spot ledger commit): ${optionBrokerSym}`
          )
          continue
        }
      }
      warnings.push(`Skipped non-spot Firstrade position (${secType || 'OPT'}): ${rawSym}`)
      continue
    }
    if (isUnsupportedDerivativeCategory(secType)) {
      warnings.push(`Skipped non-spot Firstrade position (${secType}): ${rawSym}`)
      continue
    }

    const quantityScaled = tryToScaledQty(getCell(row, qtyCol))
    if (quantityScaled === null || quantityScaled === 0) continue

    const market = inferBrokerMarket({ symbol: rawSym, currency, description: desc })
    const symbol = normalizeBrokerSymbol(rawSym, market)
    const marketPriceScaled = tryToScaledPrice(getCell(row, priceCol))
    let marketValueMinor = tryToMinorUnits(getCell(row, mktValCol), currency)
    if (marketValueMinor === null && marketPriceScaled !== null) {
      marketValueMinor = calcGrossMinor(Math.abs(quantityScaled), Math.abs(marketPriceScaled), currency)
    }

    let costPriceScaled = tryToScaledPrice(getCell(row, avgCostCol))
    if (costPriceScaled === null) {
      const totalCostMinor = tryToMinorUnits(getCell(row, totalCostCol), currency)
      if (totalCostMinor !== null) {
        costPriceScaled = deriveUnitPriceFromTotalMinor(totalCostMinor, quantityScaled, currency)
      }
    }

    positions.push({
      symbol,
      market,
      name: desc || symbol,
      currency,
      quantityScaled,
      costPriceScaled: costPriceScaled !== null ? Math.abs(costPriceScaled) : null,
      marketPriceScaled: marketPriceScaled !== null ? Math.abs(marketPriceScaled) : null,
      marketValueMinor
    })
  }

  const optionPositions = classifyOptionPositions(rawOptionPositions, positions)

  return {
    provider: 'firstrade',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergeCashBalances(rawCashBalances),
    warnings
  }
}

export function parseFirstradeExport(rawText: string, fileName?: string): BrokerNormalizedSnapshot {
  const sourceLabel = fileName?.trim() || 'Firstrade Export'
  const trimmed = rawText.replace(/^\uFEFF/, '').trim()
  if (trimmed.length === 0) {
    return {
      provider: 'firstrade',
      sourceLabel,
      positions: [],
      optionPositions: [],
      transactions: [],
      cashBalances: [],
      warnings: ['Empty Firstrade export input']
    }
  }

  if (isOfxContent(trimmed)) {
    return parseFirstradeOfx(trimmed, sourceLabel)
  }
  return parseFirstradeCsv(trimmed, sourceLabel)
}
