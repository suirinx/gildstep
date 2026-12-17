// Charles Schwab Trader API JSON, Exported JSON, Positions CSV & Transactions CSV Parser.
// Extracted from brokerSyncParsers.ts for modular maintainability (zero behavior change).
// Zero Electron / DOM / Node-FS dependencies.

import type {
  BrokerParsedCashBalance,
  BrokerParsedPosition,
  BrokerParsedTransaction,
  CurrencyCode,
  LedgerEventType
} from '../types/domain'
import { parseDelimitedTable } from './csv'
import {
  calcGrossMinor,
  toSafeNumber
} from './money'
import {
  buildNormalizedOptionPosition,
  classifyOptionPositions,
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
// 5. Charles Schwab Parser (Trader API JSON + Exported JSON + Positions/Tx CSV)
// ---------------------------------------------------------------------------

function mapSchwabAction(
  rawAction: string,
  description: string,
  signedAmountMinor: number | null
): LedgerEventType | null {
  const act = rawAction.trim().toLowerCase()
  const desc = description.trim().toLowerCase()

  if (
    act.includes('nra tax') ||
    act.includes('foreign tax') ||
    act.includes('withholding') ||
    act.includes('tax adj')
  ) {
    return 'DIVIDEND_TAX_ADJUSTMENT'
  }
  if (
    act === 'buy' ||
    act.startsWith('buy ') ||
    act === 'reinvest shares' ||
    act.includes('buy to open') ||
    act.includes('buy to cover')
  ) {
    return 'BUY'
  }
  if (
    act === 'sell' ||
    act.startsWith('sell ') ||
    act.includes('sell to close') ||
    act.includes('sell short')
  ) {
    return 'SELL'
  }
  if (
    act.includes('dividend') ||
    act.includes('cap gain') ||
    act.includes('cash div') ||
    act.includes('qual div')
  ) {
    return 'DIVIDEND'
  }
  if (act.includes('interest')) {
    return 'INTEREST'
  }
  if (
    act.includes('wire received') ||
    act.includes('wire funds received') ||
    act.includes('deposit') ||
    act.includes('funds received')
  ) {
    return 'DEPOSIT'
  }
  if (act.includes('wire sent') || act.includes('withdrawal') || act.includes('withdraw')) {
    return 'WITHDRAW'
  }
  if (
    act.includes('moneylink') ||
    act.includes('ach') ||
    act.includes('wire') ||
    act.includes('journal') ||
    act.includes('transfer') ||
    act.includes('check')
  ) {
    if (desc.includes('withdraw') || desc.includes('sent') || (signedAmountMinor ?? 0) < 0) {
      return 'WITHDRAW'
    }
    return 'DEPOSIT'
  }
  if (act.includes('fee') || act.includes('adr mgmt')) {
    return 'FEE'
  }
  if (act.includes('split')) {
    return 'SPLIT'
  }
  return null
}

function buildSchwabTransactionFromFields(
  fields: {
    date: string
    action: string
    symbol: string
    description: string
    quantity: unknown
    price: unknown
    fees: unknown
    amount: unknown
    currency?: string
    externalId?: string
  },
  seq: number,
  warnings: string[]
): BrokerParsedTransaction | null {
  const actionTrimmed = fields.action.trim()
  if (
    actionTrimmed.length === 0 ||
    actionTrimmed.toLowerCase().includes('total') ||
    fields.date.trim().toLowerCase().includes('total')
  ) {
    return null
  }

  const eventDate = normalizeBrokerDate(fields.date)
  if (!eventDate) {
    warnings.push(`Skipped Schwab transaction with invalid date "${fields.date}"`)
    return null
  }

  const currency = normalizeBrokerCurrency(fields.currency, 'USD') ?? 'USD'
  const signedAmountMinor = tryToMinorUnits(fields.amount, currency)
  const eventType = mapSchwabAction(actionTrimmed, fields.description, signedAmountMinor)
  if (!eventType) {
    warnings.push(`Skipped unsupported Schwab action "${actionTrimmed}"`)
    return null
  }

  const rawSym = fields.symbol.trim()
  if (rawSym.length > 0 && parseOccOptionSymbol(rawSym) !== null) {
    warnings.push(`Skipped non-spot Schwab option transaction (${actionTrimmed}): ${rawSym}`)
    return null
  }
  const market = rawSym.length > 0 ? inferBrokerMarket({ symbol: rawSym, currency }) : null
  const symbol = rawSym.length > 0 && market ? normalizeBrokerSymbol(rawSym, market) : null

  const rawQty = tryToScaledQty(fields.quantity)
  const rawPrice = tryToScaledPrice(fields.price)
  const isTrade = eventType === 'BUY' || eventType === 'SELL'
  const quantityScaled = rawQty !== null && rawQty !== 0 ? Math.abs(rawQty) : isTrade ? 0 : null
  const unitPriceScaled = rawPrice !== null && rawPrice !== 0 ? Math.abs(rawPrice) : isTrade ? 0 : null

  const rawFee = tryToMinorUnits(fields.fees, currency)
  let feeMinor = rawFee !== null ? Math.abs(rawFee) : 0
  let taxMinor = 0
  let grossAmountMinor: number

  if (eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
    grossAmountMinor = 0
    taxMinor = Math.abs(signedAmountMinor ?? 0)
  } else if (eventType === 'FEE') {
    grossAmountMinor = 0
    feeMinor = Math.abs(signedAmountMinor ?? feeMinor)
  } else if (isTrade && quantityScaled && quantityScaled > 0 && unitPriceScaled && unitPriceScaled > 0) {
    // Schwab Amount includes Fees & Comm; derive gross from qty * price to avoid double-counting fees
    grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
  } else {
    grossAmountMinor = Math.abs(signedAmountMinor ?? 0)
  }

  const authoritativeId = fields.externalId?.trim() ?? ''
  const externalId =
    authoritativeId ||
    `schwab-tx-${eventDate}-${eventType}-${symbol || 'CASH'}-${seq}`

  const desc = fields.description.trim()
  const notes = desc ? `${actionTrimmed} · ${desc}` : actionTrimmed

  const contentFingerprint = makeTxFingerprint('schwab', {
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

  return {
    externalId,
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
    contentFingerprint,
    externalIdAuthoritative: authoritativeId.length > 0
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function parseSchwabApiAccountObject(
  accountWrapper: Record<string, unknown>,
  positions: BrokerParsedPosition[],
  rawOptionPositions: BrokerNormalizedOptionPosition[],
  rawCashBalances: BrokerParsedCashBalance[],
  warnings: string[]
): { calibrationEligible: boolean } {
  const secAcct = asRecord(accountWrapper.securitiesAccount) ?? accountWrapper
  const hasExplicitPositionsArray = Array.isArray(secAcct.positions)

  // Centralized authoritative current-cash validation for BOTH API AND JSON file imports:
  // Require explicit `currentBalances.cashBalance` or `currentBalances.totalCash` (NEVER falling
  // back to `cashAvailableForTrading` / `buyingPower` / `availableFunds` or `initialBalances`!).
  // Reject missing or conflicting `cashBalance` vs `totalCash` with `calibrationEligible = false`.
  const curBalances = asRecord(secAcct.currentBalances)
  let hasVerifiedAuthoritativeCurrentCash = false
  if (curBalances) {
    const currency = normalizeBrokerCurrency(asString(curBalances.currency), 'USD') ?? 'USD'
    const cashBalanceMinor = tryToMinorUnits(curBalances.cashBalance, currency)
    const totalCashMinor = tryToMinorUnits(curBalances.totalCash, currency)
    const hasConflict =
      cashBalanceMinor !== null &&
      totalCashMinor !== null &&
      Math.abs(cashBalanceMinor - totalCashMinor) > 1
    if (hasConflict) {
      warnings.push(
        'Charles Schwab currentBalances reported conflicting cashBalance and totalCash; cash calibration disabled'
      )
    } else if (cashBalanceMinor !== null || totalCashMinor !== null) {
      const authoritativeMinor = cashBalanceMinor ?? totalCashMinor!
      rawCashBalances.push({ currency, balanceMinor: authoritativeMinor })
      hasVerifiedAuthoritativeCurrentCash = true
    } else {
      warnings.push(
        'Charles Schwab currentBalances missing authoritative cashBalance/totalCash; cash calibration disabled'
      )
    }
  } else if (asRecord(secAcct.initialBalances)) {
    warnings.push(
      'Charles Schwab account contains initialBalances only without currentBalances; cash calibration disabled'
    )
  }

  // Extract positions
  const rawPositions = Array.isArray(secAcct.positions) ? secAcct.positions : []
  for (const posItem of rawPositions) {
    const pos = asRecord(posItem)
    if (!pos) continue
    const inst = asRecord(pos.instrument) ?? {}
    const assetType = asString(inst.assetType).toUpperCase()
    const rawSymbol = asString(inst.symbol || pos.symbol).trim()

    if (
      isEquityOptionCategory(assetType) ||
      (assetType.length === 0 && rawSymbol.length > 0 && parseOccOptionSymbol(rawSymbol) !== null)
    ) {
      const currency = normalizeBrokerCurrency(asString(inst.currency || pos.currency), 'USD') ?? 'USD'
      const longContracts = parseSignedNumber(pos.longQuantity ?? pos.settledLongQuantity ?? pos.quantity) ?? 0
      const shortContracts = parseSignedNumber(pos.shortQuantity ?? pos.settledShortQuantity) ?? 0
      const signedContracts = longContracts - Math.abs(shortContracts)
      const mult = parseSignedNumber(inst.multiplier)
      if (rawSymbol.length > 0 && signedContracts !== 0) {
        const parsedOpt = buildNormalizedOptionPosition({
          brokerSymbol: rawSymbol,
          underlyingSymbol: asString(inst.underlyingSymbol) || undefined,
          putCall: asString(inst.putCall) || undefined,
          strikeRaw: inst.strikePrice ?? inst.strike,
          expirationRaw: asString(inst.expirationDate || inst.maturityDate) || undefined,
          signedContracts,
          multiplier: mult,
          currency,
          marketValueMinor: tryToMinorUnits(pos.marketValue, currency),
          markPriceScaled: tryToScaledPrice(inst.closingPrice ?? pos.marketPrice ?? pos.currentPrice),
          costBasisTotalMinor: tryToMinorUnits(
            pos.costBasis ?? pos.longOpenCost ?? pos.shortOpenCost,
            currency
          ),
          avgCostPriceScaled: tryToScaledPrice(
            pos.averagePrice ?? pos.averageLongPrice ?? pos.averageShortPrice ?? pos.costBasisPrice
          ),
          explicitUnrealizedPnlMinor: tryToMinorUnits(
            pos.openProfitLoss ?? pos.shortOpenProfitLoss ?? pos.longOpenProfitLoss,
            currency
          )
        })
        if (parsedOpt) {
          rawOptionPositions.push(parsedOpt)
          warnings.push(
            `Parsed read-only US equity option position (${assetType || 'OPTION'}, excluded from spot ledger commit): ${rawSymbol}`
          )
          continue
        }
      }
      warnings.push(`Skipped non-spot Schwab API position (${assetType || 'OPTION'}): ${rawSymbol}`)
      continue
    }
    if (isUnsupportedDerivativeCategory(assetType)) {
      warnings.push(`Skipped non-spot Schwab API position (${assetType}): ${asString(inst.symbol)}`)
      continue
    }

    if (!rawSymbol) continue
    const currency = normalizeBrokerCurrency(asString(inst.currency || pos.currency), 'USD') ?? 'USD'
    const market = inferBrokerMarket({
      symbol: rawSymbol,
      listingExchange: asString(inst.exchange),
      currency,
      assetCategory: assetType,
      description: asString(inst.description)
    })
    const symbol = normalizeBrokerSymbol(rawSymbol, market)

    const longQty = tryToScaledQty(pos.longQuantity ?? pos.settledLongQuantity ?? pos.quantity) ?? 0
    const shortQty = tryToScaledQty(pos.shortQuantity ?? pos.settledShortQuantity) ?? 0
    const quantityScaled = longQty - Math.abs(shortQty)
    if (quantityScaled === 0) continue

    const costPriceScaled = tryToScaledPrice(pos.averagePrice ?? pos.averageLongPrice ?? pos.costBasisPrice)
    const marketValueMinor = tryToMinorUnits(pos.marketValue, currency)
    let marketPriceScaled = tryToScaledPrice(inst.closingPrice ?? pos.marketPrice ?? pos.currentPrice)
    if (marketPriceScaled === null && marketValueMinor !== null) {
      marketPriceScaled = deriveUnitPriceFromTotalMinor(marketValueMinor, quantityScaled, currency)
    }

    positions.push({
      symbol,
      market,
      name: asString(inst.description).trim() || symbol,
      currency,
      quantityScaled,
      costPriceScaled: costPriceScaled !== null ? Math.abs(costPriceScaled) : null,
      marketPriceScaled: marketPriceScaled !== null ? Math.abs(marketPriceScaled) : null,
      marketValueMinor
    })
  }

  return {
    calibrationEligible: hasExplicitPositionsArray && hasVerifiedAuthoritativeCurrentCash
  }
}

function parseSchwabApiTransactionObject(
  txObj: Record<string, unknown>,
  seq: number,
  warnings: string[]
): BrokerParsedTransaction | null {
  const apiType = asString(txObj.type).trim().toUpperCase()
  const desc = asString(txObj.description).trim()
  const descLower = desc.toLowerCase()
  const eventDate = normalizeBrokerDate(
    asString(txObj.tradeDate) || asString(txObj.time) || asString(txObj.settlementDate)
  )
  if (!eventDate) {
    warnings.push(`Skipped Schwab API transaction with invalid date`)
    return null
  }

  const currency = normalizeBrokerCurrency(asString(txObj.currency), 'USD') ?? 'USD'
  const netAmountMinor = tryToMinorUnits(txObj.netAmount, currency) ?? 0
  const transferItems = Array.isArray(txObj.transferItems)
    ? txObj.transferItems.map(asRecord).filter((x): x is Record<string, unknown> => x !== null)
    : []

  let feeMinorBig = 0n
  let primaryItem: Record<string, unknown> | null = null
  for (const item of transferItems) {
    const feeType = asString(item.feeType).trim()
    const inst = asRecord(item.instrument)
    const assetType = asString(inst?.assetType).toUpperCase()
    if (feeType.length > 0 || assetType === 'CURRENCY') {
      if (feeType.length > 0) {
        const feeVal = tryToMinorUnits(item.cost ?? item.amount, currency)
        if (feeVal !== null) feeMinorBig += BigInt(Math.abs(feeVal))
      }
      continue
    }
    if (!primaryItem) {
      primaryItem = item
    }
  }

  const primaryInst = asRecord(primaryItem?.instrument)
  const assetType = asString(primaryInst?.assetType).toUpperCase()
  if (isUnsupportedDerivativeCategory(assetType)) {
    warnings.push(`Skipped non-spot Schwab API transaction (${assetType})`)
    return null
  }

  const rawSymbol = asString(primaryInst?.symbol ?? txObj.symbol).trim()
  const market = rawSymbol.length > 0 ? inferBrokerMarket({ symbol: rawSymbol, currency }) : null
  const symbol = rawSymbol.length > 0 && market ? normalizeBrokerSymbol(rawSymbol, market) : null
  const name = symbol ? asString(primaryInst?.description).trim() || desc || symbol : null

  let eventType: LedgerEventType | null = null
  let quantityScaled: number | null = null
  let unitPriceScaled: number | null = null
  let grossAmountMinor = Math.abs(netAmountMinor)
  let feeMinor = toSafeNumber(feeMinorBig, 'schwabApi.feeMinor')
  let taxMinor = 0

  if (apiType === 'TRADE') {
    const signedQty = tryToScaledQty(primaryItem?.amount)
    const posEffect = asString(primaryItem?.positionEffect).toUpperCase()
    if (signedQty !== null && signedQty !== 0) {
      eventType = signedQty < 0 || posEffect === 'CLOSING' ? 'SELL' : 'BUY'
      quantityScaled = Math.abs(signedQty)
    } else {
      eventType = netAmountMinor > 0 ? 'SELL' : 'BUY'
      quantityScaled = 0
    }
    const px = tryToScaledPrice(primaryItem?.price)
    unitPriceScaled = px !== null ? Math.abs(px) : 0
    const itemCost = tryToMinorUnits(primaryItem?.cost, currency)
    if (quantityScaled > 0 && unitPriceScaled > 0) {
      grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
    } else if (itemCost !== null) {
      grossAmountMinor = Math.abs(itemCost)
    }
  } else if (apiType === 'DIVIDEND_OR_INTEREST') {
    if (descLower.includes('tax') || descLower.includes('withholding') || descLower.includes('nra')) {
      eventType = 'DIVIDEND_TAX_ADJUSTMENT'
      grossAmountMinor = 0
      taxMinor = Math.abs(netAmountMinor)
    } else if (descLower.includes('interest')) {
      eventType = 'INTEREST'
    } else {
      eventType = 'DIVIDEND'
    }
  } else if (
    apiType === 'ELECTRONIC_FUND' ||
    apiType === 'WIRE_IN' ||
    apiType === 'WIRE_OUT' ||
    apiType === 'JOURNAL' ||
    apiType === 'CASH_RECEIPT' ||
    apiType === 'CASH_DISBURSEMENT'
  ) {
    eventType = apiType === 'WIRE_OUT' || apiType === 'CASH_DISBURSEMENT' || netAmountMinor < 0 ? 'WITHDRAW' : 'DEPOSIT'
  } else if (apiType === 'TAX' || descLower.includes('withholding') || descLower.includes('nra tax')) {
    eventType = 'DIVIDEND_TAX_ADJUSTMENT'
    grossAmountMinor = 0
    taxMinor = Math.abs(netAmountMinor)
  } else if (apiType === 'FEE' || apiType === 'MEMORANDUM') {
    eventType = 'FEE'
    grossAmountMinor = 0
    feeMinor = Math.abs(netAmountMinor || feeMinor)
  } else {
    eventType = mapSchwabAction(apiType, desc, netAmountMinor)
    if (!eventType) {
      warnings.push(`Skipped unrecognized Schwab API transaction type "${apiType}"`)
      return null
    }
  }

  const rawActivityId =
    txObj.activityId !== undefined && txObj.activityId !== null
      ? String(txObj.activityId).trim()
      : ''
  const externalId =
    rawActivityId || `schwab-api-${eventDate}-${eventType}-${seq}`

  const contentFingerprint = makeTxFingerprint('schwab', {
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

  return {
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
    notes: desc || apiType,
    contentFingerprint,
    externalIdAuthoritative: rawActivityId.length > 0,
    ...(rawActivityId.length > 0 ? { authoritativeIdKeys: [`act:${rawActivityId}`] } : {})
  }
}

function parseSchwabJson(rawText: string, sourceLabel: string): BrokerNormalizedSnapshot {
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    warnings.push('Invalid Schwab JSON payload')
    return {
      provider: 'schwab',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  let txSeq = 0
  const ingestTransactionEntry = (entry: unknown): void => {
    const obj = asRecord(entry)
    if (!obj) return
    txSeq += 1
    // Exported Schwab web JSON shape (`{ Date, Action, Symbol, ... }`)
    if ('Date' in obj && 'Action' in obj) {
      const tx = buildSchwabTransactionFromFields(
        {
          date: asString(obj.Date),
          action: asString(obj.Action),
          symbol: asString(obj.Symbol),
          description: asString(obj.Description),
          quantity: obj.Quantity,
          price: obj.Price,
          fees: obj['Fees & Comm'] ?? obj.Fees,
          amount: obj.Amount
        },
        txSeq,
        warnings
      )
      if (tx) transactions.push(tx)
      return
    }
    // Schwab Trader API `/transactions` shape
    const tx = parseSchwabApiTransactionObject(obj, txSeq, warnings)
    if (tx) transactions.push(tx)
  }

  let parsedAccountCount = 0
  let allAccountsCalibrationEligible = true
  const ingestAccountObject = (acctObj: Record<string, unknown>): void => {
    parsedAccountCount += 1
    const res = parseSchwabApiAccountObject(
      acctObj,
      positions,
      rawOptionPositions,
      rawCashBalances,
      warnings
    )
    if (!res.calibrationEligible) {
      allAccountsCalibrationEligible = false
    }
  }

  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      const obj = asRecord(item)
      if (!obj) continue
      if (
        'securitiesAccount' in obj ||
        'currentBalances' in obj ||
        'initialBalances' in obj ||
        ('positions' in obj && !('transferItems' in obj))
      ) {
        ingestAccountObject(obj)
      } else {
        ingestTransactionEntry(obj)
      }
    }
  } else {
    const root = asRecord(parsed)
    if (root) {
      if (
        'securitiesAccount' in root ||
        'currentBalances' in root ||
        'initialBalances' in root ||
        ('positions' in root && !('transferItems' in root))
      ) {
        ingestAccountObject(root)
      }
      if (asRecord(root.account)) {
        ingestAccountObject(asRecord(root.account)!)
      }
      if (Array.isArray(root.accounts)) {
        for (const acct of root.accounts) {
          const acctObj = asRecord(acct)
          if (acctObj) {
            ingestAccountObject(acctObj)
          }
        }
      } else if (asRecord(root.accounts)) {
        ingestAccountObject(asRecord(root.accounts)!)
      }
      if (Array.isArray(root.transactions)) {
        for (const tx of root.transactions) ingestTransactionEntry(tx)
      }
      if (Array.isArray(root.BrokerageTransactions)) {
        for (const tx of root.BrokerageTransactions) ingestTransactionEntry(tx)
      }
    }
  }

  const optionPositions = classifyOptionPositions(rawOptionPositions, positions)

  return {
    provider: 'schwab',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergeCashBalances(rawCashBalances),
    warnings,
    calibrationEligible: parsedAccountCount === 1 && allAccountsCalibrationEligible
  }
}

function parseSchwabCsv(rawText: string, sourceLabel: string): BrokerNormalizedSnapshot {
  const { headers: firstRow, rows: restRows } = parseDelimitedTable(rawText)
  const positions: BrokerParsedPosition[] = []
  const rawOptionPositions: BrokerNormalizedOptionPosition[] = []
  const transactions: BrokerParsedTransaction[] = []
  const rawCashBalances: BrokerParsedCashBalance[] = []
  const warnings: string[] = []

  if (firstRow.length === 0) {
    warnings.push('Empty Schwab CSV input')
    return {
      provider: 'schwab',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  const allRows: ReadonlyArray<ReadonlyArray<string>> = [firstRow, ...restRows]

  // Detect Transactions CSV: Date + Action + Amount
  const txMatch = locateCsvHeaderRow(allRows, (cols) => {
    const dateCol = findColumnIndex(cols, ['Date'])
    const actionCol = findColumnIndex(cols, ['Action'])
    const amtCol = findColumnIndex(cols, ['Amount'])
    return dateCol >= 0 && actionCol >= 0 && amtCol >= 0
  })

  if (txMatch) {
    const cols = txMatch.headers
    const dateCol = findColumnIndex(cols, ['Date'])
    const actionCol = findColumnIndex(cols, ['Action'])
    const symbolCol = findColumnIndex(cols, ['Symbol'])
    const descCol = findColumnIndex(cols, ['Description'])
    const qtyCol = findColumnIndex(cols, ['Quantity', 'Qty'])
    const priceCol = findColumnIndex(cols, ['Price'])
    const feesCol = findColumnIndex(cols, ['Fees & Comm', 'Fees&Comm', 'Fees', 'Commission'])
    const amountCol = findColumnIndex(cols, ['Amount'])

    let seq = 0
    for (const row of txMatch.dataRows) {
      seq += 1
      const tx = buildSchwabTransactionFromFields(
        {
          date: getCell(row, dateCol),
          action: getCell(row, actionCol),
          symbol: getCell(row, symbolCol),
          description: getCell(row, descCol),
          quantity: getCell(row, qtyCol),
          price: getCell(row, priceCol),
          fees: getCell(row, feesCol),
          amount: getCell(row, amountCol)
        },
        seq,
        warnings
      )
      if (tx) transactions.push(tx)
    }

    return {
      provider: 'schwab',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: mergeCashBalances(rawCashBalances),
      warnings
    }
  }

  // Detect Positions CSV: Symbol + Quantity/Qty (Quantity) + (Market Value / Mkt Val / Price)
  const posMatch = locateCsvHeaderRow(allRows, (cols) => {
    const symCol = findColumnIndex(cols, ['Symbol'])
    const qtyCol = findColumnIndex(cols, ['Qty (Quantity)', 'Quantity', 'Qty', 'Shares'])
    const valCol = findColumnIndex(cols, [
      'Mkt Val (Market Value)',
      'Market Value',
      'Mkt Val',
      'Price',
      'Cost Basis'
    ])
    return symCol >= 0 && qtyCol >= 0 && valCol >= 0
  })

  if (!posMatch) {
    warnings.push('Unrecognized Schwab CSV format (missing expected Transactions or Positions headers)')
    return {
      provider: 'schwab',
      sourceLabel,
      positions,
      optionPositions: [],
      transactions,
      cashBalances: [],
      warnings
    }
  }

  const cols = posMatch.headers
  const symCol = findColumnIndex(cols, ['Symbol'])
  const descCol = findColumnIndex(cols, ['Description', 'Name'])
  const qtyCol = findColumnIndex(cols, ['Qty (Quantity)', 'Quantity', 'Qty', 'Shares'])
  const priceCol = findColumnIndex(cols, ['Price', 'Last Price', 'Market Price'])
  const mktValCol = findColumnIndex(cols, ['Mkt Val (Market Value)', 'Market Value', 'Mkt Val'])
  const costBasisCol = findColumnIndex(cols, ['Cost Basis', 'Total Cost'])
  const avgCostCol = findColumnIndex(cols, ['Average Cost', 'Cost/Share', 'Avg Cost', 'Cost Basis Price'])
  const gainLossCol = findColumnIndex(cols, [
    'Gain $ (Gain/Loss $)',
    'Gain/Loss $',
    'Gain $',
    'Unrealized Gain/Loss',
    'Unrealized P&L'
  ])
  const secTypeCol = findColumnIndex(cols, ['Security Type', 'Asset Type'])

  for (const row of posMatch.dataRows) {
    const rawSym = getCell(row, symCol)
    const desc = getCell(row, descCol)
    const lowerSym = rawSym.toLowerCase()
    const lowerDesc = desc.toLowerCase()

    if (rawSym.length === 0) continue
    if (lowerSym.includes('account total') || lowerSym.includes('positions total') || lowerSym === 'total') {
      continue
    }

    const currency: CurrencyCode = 'USD'
    if (
      lowerSym.includes('cash & cash investments') ||
      lowerSym === 'cash' ||
      lowerDesc.includes('cash & cash investments')
    ) {
      const cashMinor = tryToMinorUnits(getCell(row, mktValCol) || getCell(row, priceCol), currency)
      if (cashMinor !== null) {
        rawCashBalances.push({ currency, balanceMinor: cashMinor })
      }
      continue
    }

    const secType = getCell(row, secTypeCol)
    if (isEquityOptionCategory(secType) || parseOccOptionSymbol(rawSym) !== null) {
      const signedContracts = parseSignedNumber(getCell(row, qtyCol))
      if (signedContracts !== null && signedContracts !== 0) {
        const parsedOpt = buildNormalizedOptionPosition({
          brokerSymbol: rawSym,
          signedContracts,
          currency,
          marketValueMinor: tryToMinorUnits(getCell(row, mktValCol), currency),
          markPriceScaled: tryToScaledPrice(getCell(row, priceCol)),
          costBasisTotalMinor: tryToMinorUnits(getCell(row, costBasisCol), currency),
          avgCostPriceScaled: tryToScaledPrice(getCell(row, avgCostCol)),
          explicitUnrealizedPnlMinor: tryToMinorUnits(getCell(row, gainLossCol), currency)
        })
        if (parsedOpt) {
          rawOptionPositions.push(parsedOpt)
          warnings.push(
            `Parsed read-only US equity option position (${secType || 'OPTION'}, excluded from spot ledger commit): ${rawSym}`
          )
          continue
        }
      }
      warnings.push(`Skipped non-spot Schwab position (${secType || 'OPTION'}): ${rawSym}`)
      continue
    }
    if (isUnsupportedDerivativeCategory(secType)) {
      warnings.push(`Skipped non-spot Schwab position (${secType}): ${rawSym}`)
      continue
    }

    const quantityScaled = tryToScaledQty(getCell(row, qtyCol))
    if (quantityScaled === null || quantityScaled === 0) continue

    const market = inferBrokerMarket({ symbol: rawSym, currency, description: desc, assetCategory: secType })
    const symbol = normalizeBrokerSymbol(rawSym, market)
    const marketPriceScaled = tryToScaledPrice(getCell(row, priceCol))
    let marketValueMinor = tryToMinorUnits(getCell(row, mktValCol), currency)
    if (marketValueMinor === null && marketPriceScaled !== null) {
      marketValueMinor = calcGrossMinor(Math.abs(quantityScaled), Math.abs(marketPriceScaled), currency)
    }

    let costPriceScaled = tryToScaledPrice(getCell(row, avgCostCol))
    if (costPriceScaled === null) {
      const totalCostMinor = tryToMinorUnits(getCell(row, costBasisCol), currency)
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
    provider: 'schwab',
    sourceLabel,
    positions,
    optionPositions,
    transactions,
    cashBalances: mergeCashBalances(rawCashBalances),
    warnings
  }
}

export function parseSchwabExport(rawText: string, fileName?: string): BrokerNormalizedSnapshot {
  const sourceLabel = fileName?.trim() || 'Charles Schwab Export'
  const trimmed = rawText.replace(/^\uFEFF/, '').trim()
  if (trimmed.length === 0) {
    return {
      provider: 'schwab',
      sourceLabel,
      positions: [],
      optionPositions: [],
      transactions: [],
      cashBalances: [],
      warnings: ['Empty Charles Schwab export input']
    }
  }

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseSchwabJson(trimmed, sourceLabel)
  }
  return parseSchwabCsv(trimmed, sourceLabel)
}
