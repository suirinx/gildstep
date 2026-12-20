import { describe, expect, it } from 'vitest'
import type { ImportRuleRecord } from '../../src/shared/types/domain'
import { buildCsvImportPreview, decodeCsvBytes } from '../../src/shared/engine/csv'
import {
  IMPORT_PRESETS,
  detectImportPreset,
  evaluateImportRules,
  parseDelimitedTable
} from '../../src/shared/engine/importPresets'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

describe('importPresets engine — TSV/CSV paste, 7 broker presets & ReDoS-free rules', () => {
  it('auto-detects Excel/web TSV paste vs RFC 4180 CSV and strips BOM & blank lines', () => {
    const pastedTsv =
      '\uFEFF\n\n日期\t操作\t代码\t数量\t价格\t金额\t币种\t备注\r\n' +
      '2026-12-01\t买入\tAAPL\t10\t225.50\t"2,255.00"\tUSD\t"Excel paste, with comma"\r\n\n'

    const parsed = parseDelimitedTable(pastedTsv)
    expect(parsed.delimiter).toBe('\t')
    expect(parsed.headers).toEqual(['日期', '操作', '代码', '数量', '价格', '金额', '币种', '备注'])
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0][5]).toBe('2,255.00')
    expect(parsed.rows[0][7]).toBe('Excel paste, with comma')

    const preview = buildCsvImportPreview({
      rawText: pastedTsv,
      targetAccountId: 'acc-us',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) =>
        cur === 'USD' && date === '2026-12-01'
          ? { rateMicros: toFxMicros('7.2450'), rateDate: '2026-12-01', source: 'fx_history' }
          : null
    })

    expect(preview.presetId).toBe('generic')
    expect(preview.sourceOrigin).toBe('paste')
    expect(preview.validRows).toHaveLength(1)
    expect(preview.validRows[0]).toMatchObject({
      symbol: 'AAPL',
      eventType: 'BUY',
      currency: 'USD',
      grossAmountMinor: toMinorUnits('2255.00', 'USD'),
      txFxRateMicros: toFxMicros('7.2450'),
      fxStatus: 'historical_lookup',
      fxDateUsed: '2026-12-01',
      fxSourceUsed: 'fx_history'
    })
    expect(preview.missingFxRowIndices).toEqual([])
  })

  it('registers metadata for all 18 broker presets (including schwab_csv & v1.4 6 new domestic/broker presets)', () => {
    expect(Object.keys(IMPORT_PRESETS).sort()).toEqual([
      'alipay_fund',
      'binance_spot',
      'citic_cn',
      'cmb_sec_cn',
      'cn_broker_gb',
      'danjuan_fund',
      'eastmoney_cn',
      'futu_cn',
      'generic',
      'huatai_cn',
      'ibkr_activity',
      'okx_spot',
      'schwab_csv',
      'snowball_x',
      'tiantian_fund',
      'tiger_brokers',
      'tonghuashun_cn',
      'wechat_lct'
    ])
  })

  it('futu_cn preset: pads HK 5-digit symbols, normalizes US/CN tickers, sums fees & stamp duty, and rejects options', () => {
    const futuCsv = [
      '成交时间,方向,市场,资产类别,代码,名称,成交数量,成交价格,成交金额,币种,佣金,平台使用费,交收费,印花税,订单号',
      '2026-12-01 10:15:00,买入,港股,股票,700,腾讯控股,100,410.20,41020.00,HKD,12.31,15.00,2.00,41.00,FT-001',
      '2026-12-02 22:30:00,卖出,美股,股票,US.AAPL,苹果,10,230.00,2300.00,USD,0.99,1.00,0.03,0,FT-002',
      '2026-12-03 14:00:00,股息,港股,股票,HK.9988,阿里巴巴,0,0,500.00,HKD,0,0,0,50.00,FT-003',
      '2026-12-04 10:00:00,买入,港股,期权,TCH261230C420,腾讯购权,1,12.00,1200.00,HKD,5.00,15.00,0,0,FT-004'
    ].join('\n')

    const parsed = parseDelimitedTable(futuCsv)
    expect(detectImportPreset(parsed.headers, parsed.rows).presetId).toBe('futu_cn')

    const preview = buildCsvImportPreview({
      rawText: futuCsv,
      targetAccountId: 'acc-futu',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) => {
        if (cur === 'HKD') return { rateMicros: toFxMicros('0.9300'), rateDate: date, source: 'fx_obs' }
        if (cur === 'USD') return { rateMicros: toFxMicros('7.2500'), rateDate: date, source: 'fx_obs' }
        return null
      }
    })

    expect(preview.presetId).toBe('futu_cn')
    expect(preview.validRows).toHaveLength(3)
    expect(preview.validRows[0]).toMatchObject({
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: '00700',
      currency: 'HKD',
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('410.20'),
      grossAmountMinor: toMinorUnits('41020.00', 'HKD'),
      feeMinor: toMinorUnits('29.31', 'HKD'), // 12.31 + 15.00 + 2.00
      taxMinor: toMinorUnits('41.00', 'HKD'),
      externalTxId: 'FT-001'
    })
    expect(preview.validRows[1]).toMatchObject({
      eventType: 'SELL',
      symbol: 'AAPL',
      currency: 'USD',
      feeMinor: toMinorUnits('2.02', 'USD')
    })
    expect(preview.validRows[2]).toMatchObject({
      eventType: 'DIVIDEND',
      symbol: '09988',
      currency: 'HKD',
      grossAmountMinor: toMinorUnits('500.00', 'HKD'),
      taxMinor: toMinorUnits('50.00', 'HKD')
    })

    expect(preview.invalidRows).toHaveLength(1)
    expect(preview.invalidRows[0]).toMatchObject({
      rowIndex: 3,
      errorCode: 'UNSUPPORTED_ASSET'
    })
    expect(preview.invalidRows[0].unsupportedReason).toContain('期权')
  })

  it('ibkr_activity preset: parses multi-section Activity Statement, reads explicit FXRateToBase, and rejects Options/Futures', () => {
    const ibkrCsv = [
      'Statement,Header,Field Name,Field Value',
      'Statement,Data,BrokerName,Interactive Brokers',
      'Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,Proceeds,Comm/Fee,FXRateToBase',
      'Trades,Data,Order,Stocks,USD,VOO,"2026-12-01, 09:35:00",5,520.00,-2600.00,-1.05,7.2400',
      'Trades,Data,Order,Equity and Index Options,USD,AAPL 261218C00250000,"2026-12-02, 10:00:00",1,4.50,-450.00,-0.65,7.2500',
      'Trades,Data,Order,Futures,USD,ESZ6,"2026-12-02, 11:00:00",1,6000.00,-300000.00,-2.25,7.2500',
      'Trades,SubTotal,,Stocks,USD,VOO,,5,,-2600.00,-1.05,',
      'Dividends,Header,Currency,Date,Description,Amount,FXRateToBase',
      'Dividends,Data,USD,2026-12-05,VOO(US9229083632) Cash Dividend USD 1.65 per Share,8.25,7.2300',
      'Dividends,Data,Total,,,,8.25,',
      'Deposits & Withdrawals,Header,Currency,Settle Date,Description,Amount',
      'Deposits & Withdrawals,Data,USD,2026-11-30,Electronic Fund Transfer,5000.00'
    ].join('\n')

    const parsed = parseDelimitedTable(ibkrCsv)
    expect(detectImportPreset(parsed.headers, parsed.rows).presetId).toBe('ibkr_activity')

    const preview = buildCsvImportPreview({
      rawText: ibkrCsv,
      targetAccountId: 'acc-ibkr',
      baseCurrency: 'CNY'
    })

    expect(preview.presetId).toBe('ibkr_activity')
    expect(preview.validRows).toHaveLength(3)

    // Trade row with explicit FXRateToBase
    expect(preview.validRows[0]).toMatchObject({
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: 'VOO',
      currency: 'USD',
      quantityScaled: toScaledQty('5'),
      unitPriceScaled: toScaledPrice('520.00'),
      grossAmountMinor: toMinorUnits('2600.00', 'USD'),
      feeMinor: toMinorUnits('1.05', 'USD'),
      txFxRateMicros: toFxMicros('7.2400'),
      fxStatus: 'row_explicit',
      fxSourceUsed: 'csv_column'
    })

    // Dividend row extracts VOO from description & uses explicit FX
    expect(preview.validRows[1]).toMatchObject({
      eventDate: '2026-12-05',
      eventType: 'DIVIDEND',
      symbol: 'VOO',
      grossAmountMinor: toMinorUnits('8.25', 'USD'),
      txFxRateMicros: toFxMicros('7.2300'),
      fxStatus: 'row_explicit'
    })

    // Deposit row has no FX column & no lookup -> flagged missing_historical_fx (NOT 1:1!)
    expect(preview.validRows[2]).toMatchObject({
      eventDate: '2026-11-30',
      eventType: 'DEPOSIT',
      currency: 'USD',
      grossAmountMinor: toMinorUnits('5000.00', 'USD'),
      txFxRateMicros: null,
      fxStatus: 'missing_historical_fx'
    })
    expect(preview.missingFxRowIndices).toEqual([preview.validRows[2].rowIndex])

    // Options and Futures explicitly rejected
    expect(preview.invalidRows).toHaveLength(2)
    expect(preview.invalidRows.every((r) => r.errorCode === 'UNSUPPORTED_ASSET')).toBe(true)
    expect(preview.invalidRows[0].unsupportedReason).toContain('期权')
    expect(preview.presetWarnings?.length).toBeGreaterThan(0)
  })

  it('cn_broker_gb preset: decodes GB18030 Chinese broker delivery slip, normalizes YYYYMMDD & fees/taxes', () => {
    // Real GB18030 encoded CN broker header + data row:
    // 发生日期,证券代码,业务名称,成交价格,成交数量,发生金额,佣金,印花税,过户费,合同编号
    // 20261201,SH600519,证券买入,1500.00,100,150000.00,30.00,0.00,1.50,HT20261201001
    // Also verify text decoding via decodeCsvBytes on GB18030 bytes for Chinese headers
    const gbBytes = new Uint8Array([
      // 发生日期,
      0xb7, 0xa2, 0xc9, 0xfa, 0xc8, 0xd5, 0xc6, 0xda, 0x2c,
      // 证券代码,
      0xd6, 0xa4, 0xc8, 0xaf, 0xb4, 0xfa, 0xc2, 0xeb, 0x2c,
      // 业务名称,
      0xd2, 0xb5, 0xce, 0xf1, 0xc3, 0xfb, 0xb3, 0xc6, 0x2c,
      // 成交价格,成交数量,发生金额,佣金,印花税,过户费,合同编号\r\n
      0xb3, 0xc9, 0xbd, 0xbb, 0xbc, 0xdb, 0xb8, 0xf1, 0x2c,
      0xb3, 0xc9, 0xbd, 0xbb, 0xca, 0xfd, 0xc1, 0xbf, 0x2c,
      0xb7, 0xa2, 0xc9, 0xfa, 0xbd, 0xf0, 0xb6, 0xee, 0x2c,
      0xd3, 0xb6, 0xbd, 0xf0, 0x2c,
      0xd3, 0xa1, 0xbb, 0xa8, 0xcb, 0xb0, 0x2c,
      0xb9, 0xfd, 0xbb, 0xa7, 0xb7, 0xd1, 0x2c,
      0xba, 0xcf, 0xcd, 0xac, 0xb1, 0xe0, 0xba, 0xc5, 0x0d, 0x0a,
      // 20261201,SH600519,证券买入,1500.00,100,150000.00,30.00,0.00,1.50,HT001\r\n
      0x32, 0x30, 0x32, 0x36, 0x31, 0x32, 0x30, 0x31, 0x2c,
      0x53, 0x48, 0x36, 0x30, 0x30, 0x35, 0x31, 0x39, 0x2c,
      0xd6, 0xa4, 0xc8, 0xaf, 0xc2, 0xf2, 0xc8, 0xeb, 0x2c,
      0x31, 0x35, 0x30, 0x30, 0x2e, 0x30, 0x30, 0x2c,
      0x31, 0x30, 0x30, 0x2c,
      0x31, 0x35, 0x30, 0x30, 0x30, 0x30, 0x2e, 0x30, 0x30, 0x2c,
      0x33, 0x30, 0x2e, 0x30, 0x30, 0x2c,
      0x30, 0x2e, 0x30, 0x30, 0x2c,
      0x31, 0x2e, 0x35, 0x30, 0x2c,
      0x48, 0x54, 0x30, 0x30, 0x31, 0x0d, 0x0a
    ])

    const decoded = decodeCsvBytes(gbBytes)
    expect(decoded.encoding).toBe('gb18030')
    const parsed = parseDelimitedTable(decoded.text)
    expect(detectImportPreset(parsed.headers, parsed.rows).presetId).toBe('cn_broker_gb')

    const preview = buildCsvImportPreview({
      headers: parsed.headers,
      rows: parsed.rows,
      encoding: decoded.encoding,
      sourceOrigin: 'file',
      targetAccountId: 'acc-htsc',
      baseCurrency: 'CNY'
    })

    expect(preview.presetId).toBe('cn_broker_gb')
    expect(preview.encoding).toBe('gb18030')
    expect(preview.validRows).toHaveLength(1)
    expect(preview.validRows[0]).toMatchObject({
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: '600519',
      currency: 'CNY',
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('1500.00'),
      grossAmountMinor: toMinorUnits('150000.00', 'CNY'),
      feeMinor: toMinorUnits('31.50', 'CNY'), // 30.00 commission + 1.50 transfer fee
      taxMinor: 0,
      externalTxId: 'HT001',
      fxStatus: 'base_currency'
    })
  })

  it('alipay_fund preset: distinguishes FUND_SUBSCRIBE_PENDING vs FUND_SUBSCRIBE_CONFIRM, SELL, DIVIDEND, and DRIP', () => {
    const alipayCsv = [
      '交易日期,基金代码,基金名称,交易类型,交易状态,申请金额,确认份额,确认净值,手续费,分红方式,交易单号',
      '2026-12-01,5827,易方达蓝筹精选,申购,待确认,1000.00,,,1.50,,AP-001',
      '2026-12-02,005827,易方达蓝筹精选,份额确认,已确认,1000.00,499.25,2.0000,1.50,,AP-002',
      '2026-12-05,005827,易方达蓝筹精选,赎回,已确认,500.00,250.00,2.0000,2.50,,AP-003',
      '2026-12-08,005827,易方达蓝筹精选,现金分红,已确认,45.00,0,0,0,现金分红,AP-004',
      '2026-12-09,005827,易方达蓝筹精选,分红,已确认,60.00,30.00,2.0000,0,红利再投资,AP-005'
    ].join('\n')

    const parsed = parseDelimitedTable(alipayCsv)
    expect(detectImportPreset(parsed.headers, parsed.rows).presetId).toBe('alipay_fund')

    const preview = buildCsvImportPreview({
      rawText: alipayCsv,
      targetAccountId: 'acc-alipay',
      baseCurrency: 'CNY'
    })

    expect(preview.presetId).toBe('alipay_fund')
    expect(preview.validRows).toHaveLength(5)
    expect(preview.validRows.map((r) => [r.symbol, r.eventType])).toEqual([
      ['005827', 'FUND_SUBSCRIBE_PENDING'],
      ['005827', 'FUND_SUBSCRIBE_CONFIRM'],
      ['005827', 'SELL'],
      ['005827', 'DIVIDEND'],
      ['005827', 'DRIP']
    ])
  })

  it('okx_spot preset: accepts fiat-quoted spot and strictly rejects USDT/USDC, perpetual swaps, and third-currency fees', () => {
    const okxCsv = [
      '成交时间,交易品种,产品类型,方向,成交均价,成交数量,成交额,手续费,手续费币种,订单ID',
      '2026-12-01 08:00:00,BTC-USD,SPOT,buy,95000.00,0.1,9500.00,9.50,USD,OKX-1',
      '2026-12-02 08:00:00,BTC-USDT,SPOT,buy,95000.00,0.1,9500.00,9.50,USDT,OKX-2',
      '2026-12-03 08:00:00,ETH-USDC,SPOT,sell,3500.00,1,3500.00,3.50,USDC,OKX-3',
      '2026-12-04 08:00:00,BTC-USD-SWAP,SWAP,buy,96000.00,1,96000.00,5.00,USD,OKX-4',
      '2026-12-05 08:00:00,ETH-USD,SPOT,buy,3500.00,1,3500.00,0.08,OKB,OKX-5'
    ].join('\n')

    const parsed = parseDelimitedTable(okxCsv)
    expect(detectImportPreset(parsed.headers, parsed.rows).presetId).toBe('okx_spot')

    const preview = buildCsvImportPreview({
      rawText: okxCsv,
      targetAccountId: 'acc-okx',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) =>
        cur === 'USD' ? { rateMicros: toFxMicros('7.2500'), rateDate: date, source: 'fx_obs' } : null
    })

    expect(preview.presetId).toBe('okx_spot')
    expect(preview.validRows).toHaveLength(1)
    expect(preview.validRows[0]).toMatchObject({
      symbol: 'BTC',
      currency: 'USD',
      eventType: 'BUY',
      quantityScaled: toScaledQty('0.1'),
      unitPriceScaled: toScaledPrice('95000.00'),
      grossAmountMinor: toMinorUnits('9500.00', 'USD'),
      feeMinor: toMinorUnits('9.50', 'USD')
    })

    // Rows 1 (USDT), 2 (USDC), 3 (SWAP), 4 (OKB third-currency fee) MUST all be rejected!
    expect(preview.invalidRows).toHaveLength(4)
    expect(preview.invalidRows[0]).toMatchObject({
      rowIndex: 1,
      errorCode: 'UNSUPPORTED_CURRENCY',
      fxStatus: 'unsupported_currency'
    })
    expect(preview.invalidRows[0].unsupportedReason).toContain('USDT')
    expect(preview.invalidRows[1]).toMatchObject({
      rowIndex: 2,
      errorCode: 'UNSUPPORTED_CURRENCY',
      fxStatus: 'unsupported_currency'
    })
    expect(preview.invalidRows[2]).toMatchObject({
      rowIndex: 3,
      errorCode: 'UNSUPPORTED_ASSET'
    })
    expect(preview.invalidRows[3]).toMatchObject({
      rowIndex: 4,
      errorCode: 'UNSUPPORTED_FEE_CURRENCY',
      fxStatus: 'unsupported_currency'
    })
  })

  it('binance_spot preset: accepts fiat-quoted spot & rejects USDT, derivatives, BNB fees, and incomplete single-leg rows', () => {
    const binanceTradeCsv = [
      'Date(UTC),Pair,Side,Price,Executed,Amount,Fee',
      '2026-12-01 09:00:00,BTCUSD,BUY,95000.00,0.1BTC,9500.00USD,9.50USD',
      '2026-12-02 09:00:00,BTCUSDT,BUY,95000.00,0.1BTC,9500.00USDT,9.50USDT',
      '2026-12-03 09:00:00,ETHUSD,SELL,3600.00,1ETH,3600.00USD,0.005BNB',
      '2026-12-04 09:00:00,BTCUSD_PERP,BUY,96000.00,1BTC,96000.00USD,5.00USD'
    ].join('\n')

    const parsedTrade = parseDelimitedTable(binanceTradeCsv)
    expect(detectImportPreset(parsedTrade.headers, parsedTrade.rows).presetId).toBe('binance_spot')

    const tradePreview = buildCsvImportPreview({
      rawText: binanceTradeCsv,
      targetAccountId: 'acc-bn',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) =>
        cur === 'USD' ? { rateMicros: toFxMicros('7.2500'), rateDate: date, source: 'fx_obs' } : null
    })

    expect(tradePreview.validRows).toHaveLength(1)
    expect(tradePreview.validRows[0]).toMatchObject({
      symbol: 'BTC',
      currency: 'USD',
      eventType: 'BUY',
      grossAmountMinor: toMinorUnits('9500.00', 'USD'),
      feeMinor: toMinorUnits('9.50', 'USD')
    })

    expect(tradePreview.invalidRows).toHaveLength(3)
    expect(tradePreview.invalidRows[0]).toMatchObject({
      rowIndex: 1,
      errorCode: 'UNSUPPORTED_CURRENCY',
      fxStatus: 'unsupported_currency'
    })
    expect(tradePreview.invalidRows[1]).toMatchObject({
      rowIndex: 2,
      errorCode: 'UNSUPPORTED_FEE_CURRENCY',
      fxStatus: 'unsupported_currency'
    })
    expect(tradePreview.invalidRows[2]).toMatchObject({
      rowIndex: 3,
      errorCode: 'UNSUPPORTED_ASSET'
    })

    // Binance Account Statement format: single-leg Transaction Spend / USDT rejected, fiat Deposit accepted
    const binanceStmtCsv = [
      'User_ID,UTC_Time,Account,Operation,Coin,Change,Remark',
      '10001,2026-12-01 10:00:00,Spot,Deposit,USD,5000.00,Wire transfer',
      '10001,2026-12-02 10:00:00,Spot,Transaction Spend,USD,-1000.00,',
      '10001,2026-12-03 10:00:00,Spot,Deposit,USDT,2000.00,',
      '10001,2026-12-04 10:00:00,USD-M Futures,Funding Fee,USD,-12.50,'
    ].join('\n')

    const stmtPreview = buildCsvImportPreview({
      rawText: binanceStmtCsv,
      targetAccountId: 'acc-bn',
      baseCurrency: 'CNY',
      historicalFxLookup: (cur, date) =>
        cur === 'USD' ? { rateMicros: toFxMicros('7.2500'), rateDate: date, source: 'fx_obs' } : null
    })

    expect(stmtPreview.presetId).toBe('binance_spot')
    expect(stmtPreview.validRows).toHaveLength(1)
    expect(stmtPreview.validRows[0]).toMatchObject({
      eventType: 'DEPOSIT',
      currency: 'USD',
      grossAmountMinor: toMinorUnits('5000.00', 'USD')
    })
    expect(stmtPreview.invalidRows).toHaveLength(3)
    expect(stmtPreview.invalidRows[0].errorCode).toBe('UNSUPPORTED_INCOMPLETE_ENTRY')
    expect(stmtPreview.invalidRows[1].errorCode).toBe('UNSUPPORTED_CURRENCY')
    expect(stmtPreview.invalidRows[1].fxStatus).toBe('unsupported_currency')
    expect(stmtPreview.invalidRows[2].errorCode).toBe('UNSUPPORTED_ASSET')
  })

  it('evaluateImportRules: enforces priority & id tie-break, institutionFilter, ReDoS-free matching, and fee handling', () => {
    const basePreview = buildCsvImportPreview({
      rawText: '日期,操作,代码,数量,价格,金额,手续费,币种,备注\n2026-12-01,买入,510300,100,4.00,400.00,0,CNY,定投扣款 (a+)+$ 计划\n',
      targetAccountId: 'acc-default',
      institutionCode: 'HTSC',
      baseCurrency: 'CNY'
    })
    const row = basePreview.validRows[0]

    const rules: ImportRuleRecord[] = [
      {
        id: 'rule-z-low-priority',
        name: '低优先级兜底规则',
        enabled: true,
        priority: 20,
        institutionFilter: null,
        matchField: 'note',
        matchOperator: 'contains',
        pattern: '定投',
        actionEventType: 'BUY',
        actionAccountId: 'acc-wrong',
        actionFeeHandling: 'source_included',
        actionFeeBps: null,
        actionNoteAppend: 'fallback',
        version: 1,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-b-tie',
        name: '同优先级 B',
        enabled: true,
        priority: 10,
        institutionFilter: 'HTSC',
        matchField: 'note',
        matchOperator: 'contains',
        pattern: '(a+)+$', // Literal ReDoS-like string treated strictly as plain substring!
        actionEventType: 'LEGACY_MATCHED',
        actionAccountId: 'acc-b',
        actionFeeHandling: 'source_included',
        actionFeeBps: null,
        actionNoteAppend: 'rule-b',
        version: 2,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-a-tie',
        name: '同优先级 A（ID 字典序胜出）',
        enabled: true,
        priority: 10,
        institutionFilter: 'htsc', // case-insensitive institutionFilter
        matchField: 'note',
        matchOperator: 'starts_with',
        pattern: '定投扣款',
        actionEventType: 'OPENING_POSITION',
        actionAccountId: 'acc-dca',
        actionFeeHandling: 'rule_added_bps',
        actionFeeBps: 25, // 0.25% of 400.00 = 1.00 CNY (100 minor)
        actionNoteAppend: '自动归类定投',
        version: 3,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-0-disabled',
        name: '已禁用最高优先级规则',
        enabled: false,
        priority: 1,
        institutionFilter: null,
        matchField: 'any',
        matchOperator: 'contains',
        pattern: '510300',
        actionEventType: 'FEE',
        actionAccountId: 'acc-disabled',
        actionFeeHandling: 'source_included',
        actionFeeBps: null,
        actionNoteAppend: null,
        version: 1,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      {
        id: 'rule-1-other-inst',
        name: '其他机构规则',
        enabled: true,
        priority: 1,
        institutionFilter: 'FUTU',
        matchField: 'symbol',
        matchOperator: 'equals',
        pattern: '510300',
        actionEventType: 'SELL',
        actionAccountId: 'acc-futu',
        actionFeeHandling: 'source_included',
        actionFeeBps: null,
        actionNoteAppend: null,
        version: 1,
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      }
    ]

    const result = evaluateImportRules(row, rules)
    expect(result.matchedRuleId).toBe('rule-a-tie')
    expect(result.matchedRuleVersion).toBe(3)
    expect(result.matchedRuleName).toBe('同优先级 A（ID 字典序胜出）')
    expect(result.row.eventType).toBe('OPENING_POSITION')
    expect(result.row.accountId).toBe('acc-dca')
    expect(result.row.feeMinor).toBe(toMinorUnits('1.00', 'CNY'))
    expect(result.row.feeSourceMode).toBe('rule_added_bps')
    expect(result.row.note).toBe('定投扣款 (a+)+$ 计划 | 自动归类定投')
    expect(result.row.contentFingerprint).not.toBe(row.contentFingerprint)

    // Verify source_included keeps source fee intact when rule-b matches
    const sourceIncludedRes = evaluateImportRules(
      { ...row, feeMinor: toMinorUnits('5.00', 'CNY') },
      rules.filter((r) => r.id === 'rule-b-tie')
    )
    expect(sourceIncludedRes.matchedRuleId).toBe('rule-b-tie')
    expect(sourceIncludedRes.row.feeMinor).toBe(toMinorUnits('5.00', 'CNY'))
    expect(sourceIncludedRes.row.feeSourceMode).toBe('source_included')
  })
})
