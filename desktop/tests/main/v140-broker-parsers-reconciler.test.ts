import { describe, expect, it } from 'vitest'
import {
  cleanNumericToken,
  normalizeBrokerDate,
  parseBrokerExportContent,
  parseFirstradeExport,
  parseIbkrFlexXml,
  parseSchwabExport
} from '../../src/shared/engine/brokerSyncParsers'
import {
  BROKER_RECONCILIATION_QTY_TOLERANCE_SCALED,
  DUPLICATE_TX_SKIP_REASON,
  reconcileBrokerSnapshotPure
} from '../../src/shared/engine/brokerSyncReconciler'
import { buildContentFingerprint } from '../../src/shared/engine/csv'
import { QTY_SCALE, PRICE_SCALE, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import {
  computeWatchlistNextActionsPure,
  computeWatchlistTriggerStatus,
  mapWatchlistItemRow,
  type WatchlistItemRow
} from '../../src/main/db/repositories/watchlistRepoHelpers'
import {
  MCP_DESTRUCTIVE_TOOLS,
  MCP_READ_ONLY_TOOLS,
  MCP_SUPPORTED_TOOLS,
  MCP_TOOL_METADATA,
  MCP_WRITE_TOOLS,
  buildStrictObjectSchema,
  getMcpToolCategory,
  isMcpSupportedTool,
  listMcpToolDefinitions
} from '../../src/main/services/mcp/mcpToolMetadata'

describe('Gildstep v1.4.0 — Pure Multi-Broker Parsers', () => {
  it('1. IBKR Flex XML: parses OpenPositions across USD/HKD/JPY/CNH, skips LOT duplicates & derivatives', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<FlexQueryResponse queryName="GildstepSync" type="AF">
  <FlexStatements count="1">
    <FlexStatement accountId="U1234567">
      <OpenPositions>
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" position="25.5" costBasisPrice="185.25" markPrice="228.50" positionValue="5826.75" />
        <OpenPosition levelOfDetail="LOT" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" position="25.5" costBasisPrice="185.25" markPrice="228.50" positionValue="5826.75" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="700" description="TENCENT HOLDINGS LTD" listingExchange="SEHK" currency="HKD" position="300" costBasisPrice="320.00" markPrice="410.20" positionValue="123060.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="7203" description="TOYOTA MOTOR CORP" listingExchange="TSEJ" currency="JPY" position="100" costBasisPrice="2650" markPrice="2890" positionValue="289000" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="600519" description="KWEICHOW MOUTAI" listingExchange="SEHKNTL" currency="CNH" position="10" costBasisPrice="1500.00" markPrice="1620.00" positionValue="16200.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="159915" description="CHINEXT ETF" listingExchange="SEHKSZSE" currency="CNH" position="1000" costBasisPrice="2.10" markPrice="2.35" positionValue="2350.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="OPT" symbol="AAPL 261218C00250000" listingExchange="SMART" currency="USD" position="1" costBasisPrice="5.00" markPrice="6.20" positionValue="620.00" />
      </OpenPositions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const snap = parseIbkrFlexXml(xml, 'ibkr-flex-2026.xml')
    expect(snap.provider).toBe('ibkr')
    expect(snap.sourceLabel).toBe('ibkr-flex-2026.xml')
    expect(snap.positions).toHaveLength(5)
    expect(snap.warnings.some((w) => w.includes('OPT'))).toBe(true)

    const aapl = snap.positions.find((p) => p.symbol === 'AAPL')!
    expect(aapl.market).toBe('US')
    expect(aapl.currency).toBe('USD')
    expect(aapl.quantityScaled).toBe(toScaledQty('25.5'))
    expect(aapl.costPriceScaled).toBe(toScaledPrice('185.25'))
    expect(aapl.marketPriceScaled).toBe(toScaledPrice('228.50'))
    expect(aapl.marketValueMinor).toBe(toMinorUnits('5826.75', 'USD'))

    const tencent = snap.positions.find((p) => p.symbol === '00700')!
    expect(tencent.market).toBe('HK')
    expect(tencent.currency).toBe('HKD')
    expect(tencent.quantityScaled).toBe(300 * QTY_SCALE)

    const toyota = snap.positions.find((p) => p.symbol === '7203')!
    expect(toyota.market).toBe('JP')
    expect(toyota.currency).toBe('JPY')
    expect(toyota.marketValueMinor).toBe(289000) // JPY has 0 minor decimals

    const moutai = snap.positions.find((p) => p.symbol === '600519')!
    expect(moutai.market).toBe('CN_A')
    expect(moutai.currency).toBe('CNY')

    const etf = snap.positions.find((p) => p.symbol === '159915')!
    expect(etf.market).toBe('CN_ETF')
    expect(etf.currency).toBe('CNY')
  })

  it('2. IBKR Flex XML: parses Trades (YYYYMMDD & YYYY-MM-DD) with deterministic buildContentFingerprint', () => {
    const xml = `<FlexQueryResponse>
  <FlexStatements>
    <FlexStatement>
      <Trades>
        <Trade levelOfDetail="EXECUTION" assetCategory="STK" symbol="NVDA" description="NVIDIA CORP" listingExchange="NASDAQ" currency="USD" tradeDate="20261201" buySell="BUY" quantity="10" tradePrice="140.50" proceeds="-1405.00" ibCommission="-1.05" netCash="-1406.05" tradeID="TRD-1001" />
        <Trade levelOfDetail="EXECUTION" assetCategory="STK" symbol="700" description="TENCENT" listingExchange="SEHK" currency="HKD" tradeDate="2026-12-03" buySell="SELL" quantity="-100" tradePrice="412.00" proceeds="41200.00" ibCommission="-45.20" taxes="41.20" netCash="41113.60" tradeID="TRD-1002" />
        <Trade levelOfDetail="SYMBOL_SUMMARY" assetCategory="STK" symbol="NVDA" listingExchange="NASDAQ" currency="USD" tradeDate="20261201" buySell="BUY" quantity="10" tradePrice="140.50" proceeds="-1405.00" ibCommission="-1.05" />
      </Trades>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const snap = parseIbkrFlexXml(xml)
    expect(snap.transactions).toHaveLength(2)

    const buy = snap.transactions[0]
    expect(buy.externalId).toBe('TRD-1001')
    expect(buy.eventDate).toBe('2026-12-01')
    expect(buy.eventType).toBe('BUY')
    expect(buy.symbol).toBe('NVDA')
    expect(buy.market).toBe('US')
    expect(buy.quantityScaled).toBe(10 * QTY_SCALE)
    expect(buy.unitPriceScaled).toBe(toScaledPrice('140.50'))
    expect(buy.grossAmountMinor).toBe(140500)
    expect(buy.feeMinor).toBe(105)
    expect(buy.taxMinor).toBe(0)
    expect(buy.contentFingerprint).toBe(
      buildContentFingerprint({
        accountId: 'ibkr',
        eventDate: '2026-12-01',
        eventType: 'BUY',
        symbol: 'NVDA',
        quantityScaled: 10 * QTY_SCALE,
        unitPriceScaled: toScaledPrice('140.50'),
        grossAmountMinor: 140500,
        currency: 'USD',
        feeMinor: 105,
        taxMinor: 0
      })
    )

    const sell = snap.transactions[1]
    expect(sell.eventDate).toBe('2026-12-03')
    expect(sell.eventType).toBe('SELL')
    expect(sell.symbol).toBe('00700')
    expect(sell.market).toBe('HK')
    expect(sell.currency).toBe('HKD')
    expect(sell.quantityScaled).toBe(100 * QTY_SCALE)
    expect(sell.grossAmountMinor).toBe(4120000)
    expect(sell.feeMinor).toBe(4520)
    expect(sell.taxMinor).toBe(4120)
  })

  it('3. IBKR Flex XML: parses CashTransactions (Dividends, Withholding Tax, Broker Interest, Deposits/Withdrawals)', () => {
    const xml = `<FlexQueryResponse>
  <FlexStatements>
    <FlexStatement>
      <CashTransactions>
        <CashTransaction type="Dividends" dateTime="20261115" amount="45.60" currency="USD" description="AAPL(US0378331005) Cash Dividend USD 0.25 per Share" transactionID="CT-1" />
        <CashTransaction type="Withholding Tax" dateTime="20261115" amount="-4.56" currency="USD" symbol="AAPL" listingExchange="NASDAQ" description="AAPL US Tax" transactionID="CT-2" />
        <CashTransaction type="Broker Interest Received" dateTime="20261201" amount="18.25" currency="USD" description="USD Credit Interest for Nov-2026" transactionID="CT-3" />
        <CashTransaction type="Deposits/Withdrawals" dateTime="20261101" amount="10000.00" currency="USD" description="Electronic Fund Transfer" transactionID="CT-4" />
        <CashTransaction type="Deposits/Withdrawals" dateTime="20261205" amount="-2500.00" currency="HKD" description="FPS Withdrawal" transactionID="CT-5" />
      </CashTransactions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const snap = parseIbkrFlexXml(xml)
    expect(snap.transactions).toHaveLength(5)

    expect(snap.transactions[0]).toMatchObject({
      externalId: 'CT-1',
      eventDate: '2026-11-15',
      eventType: 'DIVIDEND',
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      grossAmountMinor: 4560,
      taxMinor: 0
    })

    expect(snap.transactions[1]).toMatchObject({
      externalId: 'CT-2',
      eventType: 'DIVIDEND_TAX_ADJUSTMENT',
      symbol: 'AAPL',
      grossAmountMinor: 0,
      taxMinor: 456
    })

    expect(snap.transactions[2]).toMatchObject({
      externalId: 'CT-3',
      eventType: 'INTEREST',
      symbol: null,
      grossAmountMinor: 1825
    })

    expect(snap.transactions[3]).toMatchObject({
      externalId: 'CT-4',
      eventType: 'DEPOSIT',
      currency: 'USD',
      grossAmountMinor: 1000000
    })

    expect(snap.transactions[4]).toMatchObject({
      externalId: 'CT-5',
      eventType: 'WITHDRAW',
      currency: 'HKD',
      grossAmountMinor: 250000
    })
  })

  it('4. IBKR Flex XML: parses CashReportCurrency across USD/HKD/JPY and skips BASE_SUMMARY', () => {
    const xml = `<FlexQueryResponse>
  <FlexStatements>
    <FlexStatement>
      <CashReport>
        <CashReportCurrency currency="BASE_SUMMARY" endingCash="99999.99" />
        <CashReportCurrency currency="USD" endingCash="12345.67" />
        <CashReportCurrency currency="HKD" endingCash="50000.50" />
        <CashReportCurrency currency="JPY" endingCash="350000" />
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`

    const snap = parseIbkrFlexXml(xml)
    expect(snap.cashBalances).toEqual([
      { currency: 'HKD', balanceMinor: 5000050 },
      { currency: 'JPY', balanceMinor: 350000 },
      { currency: 'USD', balanceMinor: 1234567 }
    ])
  })

  it('5. IBKR Activity Statement CSV: parsed cleanly via unified parseBrokerExportContent dispatcher', () => {
    const csv = [
      'Statement,Header,Field Name,Field Value',
      'Statement,Data,BrokerName,Interactive Brokers',
      'Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity,Cost Price,Close Price,Value',
      'Open Positions,Data,Summary,Stocks,USD,MSFT,15,400.00,430.50,6457.50',
      'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee',
      'Trades,Data,Order,Stocks,USD,MSFT,"2026-12-01, 10:15:00",5,420.00,-2100.00,-1.00',
      'Cash Report,Header,Currency Summary,Currency,Total',
      'Cash Report,Data,Ending Cash,Base Currency Summary,10000.00',
      'Cash Report,Data,Ending Cash,USD,3210.45'
    ].join('\n')

    const snap = parseBrokerExportContent('ibkr', csv, 'ibkr-activity.csv')
    expect(snap.positions).toHaveLength(1)
    expect(snap.positions[0]).toMatchObject({
      symbol: 'MSFT',
      market: 'US',
      quantityScaled: 15 * QTY_SCALE,
      marketValueMinor: 645750
    })
    expect(snap.transactions).toHaveLength(1)
    expect(snap.transactions[0]).toMatchObject({
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: 'MSFT',
      grossAmountMinor: 210000,
      feeMinor: 100
    })
    expect(snap.cashBalances).toEqual([{ currency: 'USD', balanceMinor: 321045 }])
  })

  it('6. Charles Schwab Transactions CSV: handles "as of" dates, ($1,234.56) negatives, and all action types', () => {
    const csv = [
      '"Transactions for account Individual ...1234 as of 12/10/2026"',
      '""',
      '"Date","Action","Symbol","Description","Quantity","Price","Fees & Comm","Amount"',
      '"12/01/2026 as of 11/30/2026","Cash Dividend","SCHD","SCHWAB US DIVIDEND EQUITY ETF","","","","$84.50"',
      '"12/01/2026 as of 11/30/2026","NRA Tax Adj","SCHD","NON-RESIDENT ALIEN TAX","","","","($8.45)"',
      '"11/28/2026","Buy","AAPL","APPLE INC","10","$123.40","$0.56","($1,234.56)"',
      '"11/29/2026","Sell","MSFT","MICROSOFT CORP","2","$425.00","$0.12","$849.88"',
      '"11/30/2026","Qualified Dividend","VOO","VANGUARD S&P 500 ETF","","","","$52.00"',
      '"11/30/2026","Reinvest Dividend","VTI","VANGUARD TOTAL STOCK MKT","","","","$21.30"',
      '"12/01/2026","Bank Interest","","BANK INTEREST CREDIT","","","","$12.75"',
      '"11/10/2026","Wire Received","","INCOMING WIRE","","","","$5,000.00"',
      '"11/20/2026","MoneyLink Transfer","","ACH TO CHECKING","","","","($1,000.00)"',
      '"11/22/2026","Foreign Tax Paid","TSM","TAIWAN SEMICONDUCTOR ADR","","","","($3.20)"',
      '"Transactions Total","","","","","","","$3,774.22"'
    ].join('\n')

    const snap = parseSchwabExport(csv, 'schwab-transactions.csv')
    expect(snap.provider).toBe('schwab')
    expect(snap.transactions).toHaveLength(10)

    // "12/01/2026 as of 11/30/2026" resolves to effective date 2026-11-30
    expect(snap.transactions[0]).toMatchObject({
      eventDate: '2026-11-30',
      eventType: 'DIVIDEND',
      symbol: 'SCHD',
      grossAmountMinor: 8450
    })

    expect(snap.transactions[1]).toMatchObject({
      eventDate: '2026-11-30',
      eventType: 'DIVIDEND_TAX_ADJUSTMENT',
      symbol: 'SCHD',
      grossAmountMinor: 0,
      taxMinor: 845
    })

    // Buy: 10 * 123.40 = 1234.00 gross + 0.56 fee = 1234.56 total (no fee double counting)
    expect(snap.transactions[2]).toMatchObject({
      eventDate: '2026-11-28',
      eventType: 'BUY',
      symbol: 'AAPL',
      quantityScaled: 10 * QTY_SCALE,
      unitPriceScaled: toScaledPrice('123.40'),
      grossAmountMinor: 123400,
      feeMinor: 56
    })

    expect(snap.transactions[3]).toMatchObject({
      eventDate: '2026-11-29',
      eventType: 'SELL',
      symbol: 'MSFT',
      quantityScaled: 2 * QTY_SCALE,
      grossAmountMinor: 85000,
      feeMinor: 12
    })

    expect(snap.transactions[4].eventType).toBe('DIVIDEND')
    expect(snap.transactions[5].eventType).toBe('DIVIDEND')
    expect(snap.transactions[6]).toMatchObject({ eventType: 'INTEREST', grossAmountMinor: 1275 })
    expect(snap.transactions[7]).toMatchObject({ eventType: 'DEPOSIT', grossAmountMinor: 500000 })
    expect(snap.transactions[8]).toMatchObject({ eventType: 'WITHDRAW', grossAmountMinor: 100000 })
    expect(snap.transactions[9]).toMatchObject({
      eventType: 'DIVIDEND_TAX_ADJUSTMENT',
      symbol: 'TSM',
      grossAmountMinor: 0,
      taxMinor: 320
    })
  })

  it('7. Charles Schwab Positions CSV: extracts holdings, exact BigInt unit cost, and Cash & Cash Investments', () => {
    const csv = [
      '"Positions for account Individual ...1234 as of 04:00 PM ET, 2026/12/10"',
      '""',
      '"Symbol","Description","Qty (Quantity)","Price","Mkt Val (Market Value)","Cost Basis","Security Type"',
      '"AAPL","APPLE INC","20","$225.00","$4,500.00","$3,700.00","Equity"',
      '"BRK/B","BERKSHIRE HATHAWAY B","5","$460.50","$2,302.50","$2,000.00","Equity"',
      '"Cash & Cash Investments","Cash & Cash Investments","--","--","$1,845.32","--","Cash and Money Market"',
      '"Account Total","","--","--","$8,647.82","$5,700.00",""'
    ].join('\n')

    const snap = parseSchwabExport(csv, 'schwab-positions.csv')
    expect(snap.positions).toHaveLength(2)
    expect(snap.positions[0]).toMatchObject({
      symbol: 'AAPL',
      market: 'US',
      quantityScaled: 20 * QTY_SCALE,
      costPriceScaled: 185 * PRICE_SCALE, // 3700 / 20 = 185.000000
      marketPriceScaled: 225 * PRICE_SCALE,
      marketValueMinor: 450000
    })
    expect(snap.positions[1]).toMatchObject({
      symbol: 'BRK.B',
      market: 'US',
      quantityScaled: 5 * QTY_SCALE,
      costPriceScaled: 400 * PRICE_SCALE,
      marketValueMinor: 230250
    })
    expect(snap.cashBalances).toEqual([{ currency: 'USD', balanceMinor: 184532 }])
  })

  it('8. Charles Schwab Trader API JSON & Exported JSON: parses accounts/positions, cash, and transactions', () => {
    const apiPayload = JSON.stringify({
      accounts: [
        {
          securitiesAccount: {
            accountNumber: '12345678',
            currentBalances: {
              cashBalance: 4210.89
            },
            positions: [
              {
                longQuantity: 12.5,
                shortQuantity: 0,
                averagePrice: 510.2,
                marketValue: 6875.0,
                instrument: {
                  assetType: 'EQUITY',
                  symbol: 'VOO',
                  description: 'VANGUARD S&P 500 ETF',
                  closingPrice: 550.0
                }
              }
            ]
          }
        }
      ],
      transactions: [
        {
          activityId: 900012345,
          tradeDate: '2026-12-02T14:30:00+0000',
          type: 'TRADE',
          description: 'BUY VOO',
          netAmount: -1100.35,
          transferItems: [
            {
              instrument: { assetType: 'EQUITY', symbol: 'VOO', description: 'VANGUARD S&P 500 ETF' },
              amount: 2,
              price: 550.0,
              cost: -1100.0,
              positionEffect: 'OPENING'
            },
            {
              feeType: 'COMMISSION',
              cost: -0.35
            }
          ]
        },
        {
          activityId: 900012346,
          tradeDate: '2026-12-04T09:00:00+0000',
          type: 'DIVIDEND_OR_INTEREST',
          description: 'Credit Interest',
          netAmount: 9.42,
          transferItems: []
        }
      ]
    })

    const snap = parseSchwabExport(apiPayload, 'schwab-api.json')
    expect(snap.positions).toHaveLength(1)
    expect(snap.positions[0]).toMatchObject({
      symbol: 'VOO',
      market: 'US',
      quantityScaled: toScaledQty('12.5'),
      costPriceScaled: toScaledPrice('510.2'),
      marketPriceScaled: toScaledPrice('550'),
      marketValueMinor: 687500
    })
    expect(snap.cashBalances).toEqual([{ currency: 'USD', balanceMinor: 421089 }])
    expect(snap.transactions).toHaveLength(2)
    expect(snap.transactions[0]).toMatchObject({
      externalId: '900012345',
      eventDate: '2026-12-02',
      eventType: 'BUY',
      symbol: 'VOO',
      quantityScaled: 2 * QTY_SCALE,
      grossAmountMinor: 110000,
      feeMinor: 35
    })
    expect(snap.transactions[1]).toMatchObject({
      externalId: '900012346',
      eventDate: '2026-12-04',
      eventType: 'INTEREST',
      grossAmountMinor: 942
    })
  })

  it('9. Firstrade Official History CSV: parses BUY/SELL/Dividend/Interest/ACH/Wire/Withholding + Commission+Fee', () => {
    const csv = [
      'Symbol,Quantity,Price,Action,Description,TradeDate,SettledDate,Interest,Amount,Commission,Fee,CUSIP,RecordType',
      'AAPL,10,220.50,BUY,APPLE INC,2026-11-10,2026-11-11,0,-2205.15,0.10,0.05,037833100,Trade',
      'AAPL,-4,230.00,SELL,APPLE INC,2026-11-25,2026-11-26,0,919.88,0.00,0.12,037833100,Trade',
      'AAPL,0,0,Dividend,CASH DIVIDEND AAPL,2026-11-28,2026-11-28,0,15.00,0,0,037833100,Financial',
      'AAPL,0,0,Other,FOREIGN TAX WITHHELD AAPL,2026-11-28,2026-11-28,0,-1.50,0,0,037833100,Financial',
      ',0,0,Interest,CREDIT INTEREST,2026-11-30,2026-11-30,6.40,6.40,0,0,,Financial',
      ',0,0,ACH,ACH DEPOSIT FROM BANK,2026-11-01,2026-11-01,0,3000.00,0,0,,Financial',
      ',0,0,Wire,WIRE WITHDRAWAL,2026-12-01,2026-12-01,0,-500.00,0,0,,Financial'
    ].join('\n')

    const snap = parseFirstradeExport(csv, 'FT_CSV_History.csv')
    expect(snap.provider).toBe('firstrade')
    expect(snap.transactions).toHaveLength(7)

    expect(snap.transactions[0]).toMatchObject({
      eventDate: '2026-11-10',
      eventType: 'BUY',
      symbol: 'AAPL',
      quantityScaled: 10 * QTY_SCALE,
      unitPriceScaled: toScaledPrice('220.50'),
      grossAmountMinor: 220500,
      feeMinor: 15
    })
    expect(snap.transactions[1]).toMatchObject({
      eventType: 'SELL',
      quantityScaled: 4 * QTY_SCALE,
      grossAmountMinor: 92000,
      feeMinor: 12
    })
    expect(snap.transactions[2]).toMatchObject({
      eventType: 'DIVIDEND',
      symbol: 'AAPL',
      grossAmountMinor: 1500
    })
    expect(snap.transactions[3]).toMatchObject({
      eventType: 'DIVIDEND_TAX_ADJUSTMENT',
      symbol: 'AAPL',
      grossAmountMinor: 0,
      taxMinor: 150
    })
    expect(snap.transactions[4]).toMatchObject({
      eventType: 'INTEREST',
      grossAmountMinor: 640
    })
    expect(snap.transactions[5]).toMatchObject({
      eventType: 'DEPOSIT',
      grossAmountMinor: 300000
    })
    expect(snap.transactions[6]).toMatchObject({
      eventType: 'WITHDRAW',
      grossAmountMinor: 50000
    })
  })

  it('10. Firstrade Positions CSV: parses holdings, cost basis per share, and cash balance', () => {
    const csv = [
      'Symbol,Description,Quantity,Last Price,Cost Basis,Market Value',
      'QQQ,INVESCO QQQ TRUST,8,$510.25,"$3,600.00","$4,082.00"',
      'Cash Balance,Cash,0,$0.00,$0.00,"$1,250.75"',
      'Account Total,,0,$0.00,"$3,600.00","$5,332.75"'
    ].join('\n')

    const snap = parseFirstradeExport(csv, 'FT_Positions.csv')
    expect(snap.positions).toHaveLength(1)
    expect(snap.positions[0]).toMatchObject({
      symbol: 'QQQ',
      market: 'US',
      quantityScaled: 8 * QTY_SCALE,
      costPriceScaled: 450 * PRICE_SCALE, // 3600 / 8 = 450
      marketPriceScaled: toScaledPrice('510.25'),
      marketValueMinor: 408200
    })
    expect(snap.cashBalances).toEqual([{ currency: 'USD', balanceMinor: 125075 }])
  })

  it('11. Firstrade OFX/QFX (SGML 1.x): parses INVTRANLIST, SECLIST CUSIP->Ticker mapping, POSSTOCK, and INVBAL', () => {
    const ofx = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
  <INVSTMTMSGSRSV1>
    <INVSTMTTRNRS>
      <INVSTMTRS>
        <CURDEF>USD
        <INVTRANLIST>
          <BUYSTOCK>
            <INVBUY>
              <INVTRAN>
                <FITID>FT-OFX-BUY-1
                <DTTRADE>20261118120000[-5:EST]
                <MEMO>BUY 5 NVDA @ 138.00
              </INVTRAN>
              <SECID>
                <UNIQUEID>67066G104
                <UNIQUEIDTYPE>CUSIP
              </SECID>
              <UNITS>5
              <UNITPRICE>138.00
              <COMMISSION>0
              <FEES>0.04
              <TOTAL>-690.04
            </INVBUY>
          </BUYSTOCK>
          <SELLSTOCK>
            <INVSELL>
              <INVTRAN>
                <FITID>FT-OFX-SELL-1
                <DTTRADE>20261124150000[-5:EST]
                <MEMO>SELL 2 NVDA @ 145.00
              </INVTRAN>
              <SECID>
                <UNIQUEID>67066G104
                <UNIQUEIDTYPE>CUSIP
              </SECID>
              <UNITS>-2
              <UNITPRICE>145.00
              <COMMISSION>0
              <FEES>0.02
              <TOTAL>289.98
            </INVSELL>
          </SELLSTOCK>
          <INCOME>
            <INVTRAN>
              <FITID>FT-OFX-DIV-1
              <DTTRADE>20261128120000[-5:EST]
              <MEMO>DIVIDEND NVDA
            </INVTRAN>
            <SECID>
              <UNIQUEID>67066G104
              <UNIQUEIDTYPE>CUSIP
            </SECID>
            <INCOMETYPE>DIV
            <TOTAL>12.50
            <WITHHOLDING>1.25
          </INCOME>
          <INVBANKTRAN>
            <STMTTRN>
              <TRNTYPE>CREDIT
              <DTPOSTED>20261105120000[-5:EST]
              <TRNAMT>2500.00
              <FITID>FT-OFX-ACH-1
              <MEMO>ACH Deposit
            </STMTTRN>
          </INVBANKTRAN>
        </INVTRANLIST>
        <INVPOSLIST>
          <POSSTOCK>
            <INVPOS>
              <SECID>
                <UNIQUEID>67066G104
                <UNIQUEIDTYPE>CUSIP
              </SECID>
              <UNITS>3
              <UNITPRICE>146.50
              <MKTVAL>439.50
            </INVPOS>
          </POSSTOCK>
        </INVPOSLIST>
        <INVBAL>
          <AVAILCASH>2111.19
        </INVBAL>
      </INVSTMTRS>
    </INVSTMTTRNRS>
  </INVSTMTMSGSRSV1>
  <SECLISTMSGSRSV1>
    <SECLIST>
      <STOCKINFO>
        <SECINFO>
          <SECID>
            <UNIQUEID>67066G104
            <UNIQUEIDTYPE>CUSIP
          </SECID>
          <SECNAME>NVIDIA CORPORATION
          <TICKER>NVDA
        </SECINFO>
      </STOCKINFO>
    </SECLIST>
  </SECLISTMSGSRSV1>
</OFX>`

    const snap = parseBrokerExportContent('firstrade', ofx, 'firstrade-2026.qfx')
    expect(snap.provider).toBe('firstrade')
    expect(snap.transactions).toHaveLength(4)

    expect(snap.transactions[0]).toMatchObject({
      externalId: 'FT-OFX-BUY-1',
      eventDate: '2026-11-18',
      eventType: 'BUY',
      symbol: 'NVDA',
      market: 'US',
      quantityScaled: 5 * QTY_SCALE,
      unitPriceScaled: toScaledPrice('138'),
      grossAmountMinor: 69000,
      feeMinor: 4
    })
    expect(snap.transactions[1]).toMatchObject({
      externalId: 'FT-OFX-SELL-1',
      eventDate: '2026-11-24',
      eventType: 'SELL',
      symbol: 'NVDA',
      quantityScaled: 2 * QTY_SCALE,
      grossAmountMinor: 29000,
      feeMinor: 2
    })
    expect(snap.transactions[2]).toMatchObject({
      externalId: 'FT-OFX-DIV-1',
      eventDate: '2026-11-28',
      eventType: 'DIVIDEND',
      symbol: 'NVDA',
      grossAmountMinor: 1250,
      taxMinor: 125
    })
    expect(snap.transactions[3]).toMatchObject({
      externalId: 'FT-OFX-ACH-1',
      eventDate: '2026-11-05',
      eventType: 'DEPOSIT',
      grossAmountMinor: 250000
    })

    expect(snap.positions).toHaveLength(1)
    expect(snap.positions[0]).toMatchObject({
      symbol: 'NVDA',
      market: 'US',
      name: 'NVIDIA CORPORATION',
      quantityScaled: 3 * QTY_SCALE,
      marketPriceScaled: toScaledPrice('146.50'),
      marketValueMinor: 43950
    })
    expect(snap.cashBalances).toEqual([{ currency: 'USD', balanceMinor: 211119 }])
  })

  it('12. ReDoS safety & date/number edge cases: adversarial payloads parse in linear time with zero NaN', () => {
    expect(normalizeBrokerDate('12/01/2026 as of 11/30/2026')).toBe('2026-11-30')
    expect(normalizeBrokerDate('02/29/2026')).toBeNull() // 2026 is not a leap year
    expect(cleanNumericToken('($1,234.56)')).toBe('-1234.56')
    expect(cleanNumericToken('-$0.00')).toBe('0')
    expect(cleanNumericToken('not-a-number')).toBeNull()

    // Adversarial repetitive XML attributes / unclosed tags should never backtrack catastrophically
    const adversarialXml = `<FlexQueryResponse>${'<OpenPosition a="' + 'x'.repeat(20_000) + ' '}</FlexQueryResponse>`
    const t0 = Date.now()
    const snap = parseIbkrFlexXml(adversarialXml)
    const elapsedMs = Date.now() - t0
    expect(elapsedMs).toBeLessThan(200)
    expect(snap.positions).toEqual([])
  })
})

describe('Gildstep v1.4.0 — Pure Deterministic Reconciliation Engine', () => {
  it('13. reconcileBrokerSnapshotPure: flags existing ledger fingerprints (provider & account-bound) and intra-batch duplicates', () => {
    const csv = [
      'Date,Action,Symbol,Description,Quantity,Price,Fees & Comm,Amount',
      '11/28/2026,Buy,AAPL,APPLE INC,10,$123.40,$0.56,($1,234.56)',
      '11/29/2026,Sell,MSFT,MICROSOFT CORP,2,$425.00,$0.12,$849.88',
      '11/29/2026,Sell,MSFT,MICROSOFT CORP,2,$425.00,$0.12,$849.88',
      '11/30/2026,Cash Dividend,SCHD,SCHWAB US DIVIDEND,,,,$84.50'
    ].join('\n')
    const snapshot = parseSchwabExport(csv, 'schwab.csv')

    // Match tx[0] via account-bound ledger fingerprint, and tx[3] via raw provider fingerprint
    const accountBoundFpTx0 = buildContentFingerprint({
      accountId: 'acc-schwab-main',
      eventDate: '2026-11-28',
      eventType: 'BUY',
      symbol: 'AAPL',
      quantityScaled: 10 * QTY_SCALE,
      unitPriceScaled: toScaledPrice('123.40'),
      grossAmountMinor: 123400,
      currency: 'USD',
      feeMinor: 56,
      taxMinor: 0
    })

    const existingFingerprints = new Set<string>([
      accountBoundFpTx0,
      snapshot.transactions[3].contentFingerprint
    ])

    const preview = reconcileBrokerSnapshotPure({
      snapshot,
      targetAccountId: 'acc-schwab-main',
      existingFingerprints,
      localPositions: [],
      localCashByCurrency: new Map(),
      previewToken: 'tok-preview-001',
      nowIso: '2026-12-13T12:00:00.000Z'
    })

    expect(preview.previewToken).toBe('tok-preview-001')
    expect(preview.totalTransactionsParsed).toBe(4)
    expect(preview.newTransactionsCount).toBe(1)
    expect(preview.duplicateTransactionsCount).toBe(3)

    // tx[0]: matched existing account-bound fingerprint
    expect(preview.transactions[0]).toMatchObject({
      index: 0,
      duplicate: true,
      selectedByDefault: false,
      skipReason: DUPLICATE_TX_SKIP_REASON
    })
    // tx[1]: brand new
    expect(preview.transactions[1]).toMatchObject({
      index: 1,
      duplicate: false,
      selectedByDefault: true,
      skipReason: null
    })
    // tx[2]: intra-batch duplicate of tx[1]
    expect(preview.transactions[2]).toMatchObject({
      index: 2,
      duplicate: true,
      selectedByDefault: false,
      skipReason: DUPLICATE_TX_SKIP_REASON
    })
    // tx[3]: matched existing provider fingerprint
    expect(preview.transactions[3]).toMatchObject({
      index: 3,
      duplicate: true,
      selectedByDefault: false,
      skipReason: DUPLICATE_TX_SKIP_REASON
    })
  })

  it('14. reconcileBrokerSnapshotPure: classifies positionDiffs (matched within 1e-6, qty_mismatch, missing_locally, extra_locally)', () => {
    const snapshot = parseIbkrFlexXml(`<FlexQueryResponse>
  <FlexStatements>
    <FlexStatement>
      <OpenPositions>
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="AAPL" description="APPLE INC" listingExchange="NASDAQ" currency="USD" position="10.0000005" costBasisPrice="180" markPrice="220" positionValue="2200.00" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="700" description="TENCENT" listingExchange="SEHK" currency="HKD" position="300" costBasisPrice="320" markPrice="410" positionValue="123000" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="7203" description="TOYOTA" listingExchange="TSEJ" currency="JPY" position="100" costBasisPrice="2600" markPrice="2800" positionValue="280000" />
        <OpenPosition levelOfDetail="SUMMARY" assetCategory="STK" symbol="NVDA" description="NVIDIA" listingExchange="NASDAQ" currency="USD" position="50" costBasisPrice="110" markPrice="140" positionValue="7000" />
      </OpenPositions>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`)

    const preview = reconcileBrokerSnapshotPure({
      snapshot,
      targetAccountId: 'acc-ibkr',
      existingFingerprints: new Set(),
      localPositions: [
        // Within 1e-6 tolerance (diff = 50 <= 100 scaled units) -> matched
        { symbol: 'AAPL', market: 'US', name: 'Apple', currency: 'USD', quantityScaled: 10 * QTY_SCALE },
        // HK identity equivalence: local "0700.HK" matches broker "700" -> "00700", qty differs by 100 shares -> qty_mismatch
        { symbol: '0700.HK', market: 'HK', name: 'Tencent', currency: 'HKD', quantityScaled: 200 * QTY_SCALE },
        // JP identity equivalence: local "7203.T" matches broker "7203" -> matched
        { symbol: '7203.T', market: 'JP', name: 'Toyota', currency: 'JPY', quantityScaled: 100 * QTY_SCALE },
        // Only held locally -> extra_locally
        { symbol: 'BRK-B', market: 'US', name: 'Berkshire B', currency: 'USD', quantityScaled: 5 * QTY_SCALE },
        // Closed zero local position -> ignored (not flagged extra_locally)
        { symbol: 'TSLA', market: 'US', name: 'Tesla', currency: 'USD', quantityScaled: 0 }
      ],
      localCashByCurrency: new Map(),
      previewToken: 'tok-pos-001',
      nowIso: '2026-12-13T12:00:00.000Z'
    })

    expect(BROKER_RECONCILIATION_QTY_TOLERANCE_SCALED).toBe(100)
    expect(preview.positionDiffs).toHaveLength(5)

    const bySymbol = new Map(preview.positionDiffs.map((d) => [d.symbol, d]))
    expect(bySymbol.get('AAPL')).toMatchObject({
      status: 'matched',
      deltaQuantityScaled: 50
    })
    expect(bySymbol.get('00700')).toMatchObject({
      market: 'HK',
      status: 'qty_mismatch',
      brokerQuantityScaled: 300 * QTY_SCALE,
      localQuantityScaled: 200 * QTY_SCALE,
      deltaQuantityScaled: 100 * QTY_SCALE
    })
    expect(bySymbol.get('7203')).toMatchObject({
      market: 'JP',
      status: 'matched',
      deltaQuantityScaled: 0
    })
    expect(bySymbol.get('NVDA')).toMatchObject({
      status: 'missing_locally',
      brokerQuantityScaled: 50 * QTY_SCALE,
      localQuantityScaled: 0,
      deltaQuantityScaled: 50 * QTY_SCALE
    })
    expect(bySymbol.get('BRK.B')).toMatchObject({
      status: 'extra_locally',
      brokerQuantityScaled: 0,
      localQuantityScaled: 5 * QTY_SCALE,
      deltaQuantityScaled: -5 * QTY_SCALE
    })
    expect(bySymbol.has('TSLA')).toBe(false)
  })

  it('15. reconcileBrokerSnapshotPure: diffs multi-currency cash balances with zero NaN / precision drift', () => {
    const snapshot = parseIbkrFlexXml(`<FlexQueryResponse>
  <FlexStatements>
    <FlexStatement>
      <CashReport>
        <CashReportCurrency currency="USD" endingCash="10500.25" />
        <CashReportCurrency currency="HKD" endingCash="20000.00" />
        <CashReportCurrency currency="JPY" endingCash="150000" />
      </CashReport>
    </FlexStatement>
  </FlexStatements>
</FlexQueryResponse>`)

    const preview = reconcileBrokerSnapshotPure({
      snapshot,
      targetAccountId: 'acc-ibkr',
      existingFingerprints: new Set(),
      localPositions: [],
      localCashByCurrency: new Map([
        ['USD', 1050025], // exact match
        ['HKD', 1950000], // +500.00 HKD broker surplus
        ['EUR', 50000], // local-only cash -> mismatch (-500.00 EUR)
        ['CNY', 0] // zero unrelated local cash -> skipped
      ]),
      previewToken: 'tok-cash-001',
      nowIso: '2026-12-13T12:00:00.000Z'
    })

    expect(preview.cashDiffs).toEqual([
      {
        currency: 'EUR',
        brokerBalanceMinor: 0,
        localBalanceMinor: 50000,
        deltaMinor: -50000,
        status: 'mismatch'
      },
      {
        currency: 'HKD',
        brokerBalanceMinor: 2000000,
        localBalanceMinor: 1950000,
        deltaMinor: 50000,
        status: 'mismatch'
      },
      {
        currency: 'JPY',
        brokerBalanceMinor: 150000,
        localBalanceMinor: 0,
        deltaMinor: 150000,
        status: 'mismatch'
      },
      {
        currency: 'USD',
        brokerBalanceMinor: 1050025,
        localBalanceMinor: 1050025,
        deltaMinor: 0,
        status: 'matched'
      }
    ])

    for (const diff of preview.cashDiffs) {
      expect(Number.isSafeInteger(diff.brokerBalanceMinor)).toBe(true)
      expect(Number.isSafeInteger(diff.localBalanceMinor)).toBe(true)
      expect(Number.isSafeInteger(diff.deltaMinor)).toBe(true)
    }
  })
})

describe('Gildstep v1.4.0 — P2-05 Architectural Modularization Helpers', () => {
  it('16. watchlistRepoHelpers: computes exact BigInt trigger status and deterministic next actions', () => {
    const rowHit: WatchlistItemRow = {
      id: 'wl-1',
      instrument_id: 'inst-1',
      market: 'US',
      symbol: 'AAPL',
      name: 'Apple Inc.',
      currency: 'USD',
      price_unit: 'share',
      asset_class: 'equity_us',
      target_buy_price_scaled: 200 * PRICE_SCALE,
      drawdown_from_high_bps: 1500,
      high_52w_price_scaled: 240 * PRICE_SCALE,
      thesis_note: 'Core quality compounder',
      strategy_tag: '核心底仓',
      latest_price_scaled: 195 * PRICE_SCALE,
      latest_quote_at: '2026-12-10T21:00:00.000Z',
      latest_quote_source: 'yahoo',
      alert_rule_id: null,
      created_at: '2026-10-01T00:00:00.000Z',
      updated_at: '2026-12-10T21:00:00.000Z'
    }

    const rowDrawdown: WatchlistItemRow = {
      ...rowHit,
      id: 'wl-2',
      symbol: 'MSFT',
      name: 'Microsoft Corp.',
      target_buy_price_scaled: 350 * PRICE_SCALE,
      drawdown_from_high_bps: 1500, // 15% drawdown from 500 = 425
      high_52w_price_scaled: 500 * PRICE_SCALE,
      latest_price_scaled: 420 * PRICE_SCALE
    }

    expect(computeWatchlistTriggerStatus(rowHit)).toBe('target_hit')
    expect(computeWatchlistTriggerStatus(rowDrawdown)).toBe('drawdown_hit')

    const mapped = mapWatchlistItemRow(rowHit)
    expect(mapped.triggerStatus).toBe('target_hit')
    expect(mapped.latestQuoteSource).toBe('yahoo')

    const actions = computeWatchlistNextActionsPure(
      {
        rows: [rowHit, rowDrawdown],
        latestReportIdByInstrumentKey: { 'US:AAPL': 'rep-aapl-1' }
      },
      'en'
    )
    expect(actions).toHaveLength(2)
    expect(actions[0]).toMatchObject({
      watchlistId: 'wl-1',
      symbol: 'AAPL',
      severity: 'opportunity',
      latestReportId: 'rep-aapl-1',
      distanceToTargetBps: -250 // (195 - 200) / 200 = -2.50%
    })
    expect(actions[1]).toMatchObject({
      watchlistId: 'wl-2',
      symbol: 'MSFT',
      severity: 'opportunity',
      drawdownFromHighBps: 1600 // (500 - 420) / 500 = 16.00%
    })
  })

  it('17. mcpToolMetadata: exposes consistent 35-tool registry, category lookups, and strict schemas', () => {
    expect(MCP_READ_ONLY_TOOLS).toHaveLength(38)
    expect(MCP_WRITE_TOOLS).toHaveLength(22)
    expect(MCP_DESTRUCTIVE_TOOLS).toHaveLength(2)
    expect(MCP_SUPPORTED_TOOLS).toHaveLength(64)

    expect(getMcpToolCategory('get_portfolio_ratios')).toBe('read')
    expect(getMcpToolCategory('get_symbol_catalysts')).toBe('read')
    expect(getMcpToolCategory('get_annual_attribution')).toBe('read')
    expect(getMcpToolCategory('get_cross_asset_context')).toBe('read')
    expect(getMcpToolCategory('record_trade_event')).toBe('write')
    expect(getMcpToolCategory('destructive_delete_entity')).toBe('destructive')
    expect(getMcpToolCategory('nonexistent_tool')).toBeNull()
    expect(isMcpSupportedTool('get_fundamentals_snapshot')).toBe(true)
    expect(isMcpSupportedTool('get_symbol_catalysts')).toBe(true)
    expect(isMcpSupportedTool('get_annual_attribution')).toBe(true)
    expect(isMcpSupportedTool('get_cross_asset_context')).toBe(true)
    expect(isMcpSupportedTool('evil_sql_tool')).toBe(false)

    const allDefs = listMcpToolDefinitions()
    expect(allDefs).toHaveLength(64)
    for (const def of allDefs) {
      expect(MCP_TOOL_METADATA[def.name].category).toBe(def.category)
      expect(def.inputSchema.type).toBe('object')
      expect(def.inputSchema.additionalProperties).toBe(false)
    }

    const customSchema = buildStrictObjectSchema({ symbol: { type: 'string' } }, ['symbol'])
    expect(customSchema).toEqual({
      type: 'object',
      required: ['symbol'],
      properties: { symbol: { type: 'string' } },
      additionalProperties: false
    })
  })
})
