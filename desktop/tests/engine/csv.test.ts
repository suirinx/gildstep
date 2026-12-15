import { describe, expect, it } from 'vitest'
import type { CsvColumnMapping } from '../../src/shared/types/domain'
import {
  buildContentFingerprint,
  buildCsvImportPreview,
  buildExternalTxKey,
  decodeCsvBytes,
  exportRowsToSafeCsv,
  mapCsvTransactions,
  parseCsvTable,
  sanitizeCsvCellForFormula
} from '../../src/shared/engine/csv'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '../../src/shared/engine/money'

describe('csv engine — UTF-8 BOM / GB18030 decoding, dedupe & formula injection safety', () => {
  it('handles Review Focus #3: decodes UTF-8 BOM and GB18030 Chinese broker CSVs cleanly', () => {
    const utf8Content = '日期,操作,代码,数量,价格\n2026-12-01,买入,510300,100,4.12\n'
    const utf8Encoder = new TextEncoder()
    const payload = utf8Encoder.encode(utf8Content)
    const withBom = new Uint8Array(3 + payload.length)
    withBom.set([0xef, 0xbb, 0xbf], 0)
    withBom.set(payload, 3)

    const decodedUtf8 = decodeCsvBytes(withBom)
    expect(decodedUtf8.encoding).toBe('utf-8')
    expect(decodedUtf8.text.startsWith('日期,操作')).toBe(true)
    const tableUtf8 = parseCsvTable(decodedUtf8.text)
    expect(tableUtf8.headers).toEqual(['日期', '操作', '代码', '数量', '价格'])
    expect(tableUtf8.rows).toEqual([['2026-12-01', '买入', '510300', '100', '4.12']])

    // Real GB18030 / GBK bytes for: "日期,操作,代码\r\n2026-12-01,买入,510300\r\n"
    // 日=C8D5 期=C6DA 操=B2D9 作=D7F7 代=B4FA 码=C2EB 买=C2F2 入=C8EB
    const gb18030Bytes = new Uint8Array([
      0xc8, 0xd5, 0xc6, 0xda, 0x2c, // 日期,
      0xb2, 0xd9, 0xd7, 0xf7, 0x2c, // 操作,
      0xb4, 0xfa, 0xc2, 0xeb, 0x0d, 0x0a, // 代码\r\n
      0x32, 0x30, 0x32, 0x36, 0x2d, 0x31, 0x32, 0x2d, 0x30, 0x31, 0x2c, // 2026-12-01,
      0xc2, 0xf2, 0xc8, 0xeb, 0x2c, // 买入,
      0x35, 0x31, 0x30, 0x33, 0x30, 0x30, 0x0d, 0x0a // 510300\r\n
    ])
    const decodedGb = decodeCsvBytes(gb18030Bytes)
    expect(decodedGb.encoding).toBe('gb18030')
    const tableGb = parseCsvTable(decodedGb.text)
    expect(tableGb.headers).toEqual(['日期', '操作', '代码'])
    expect(tableGb.rows).toEqual([['2026-12-01', '买入', '510300']])
  })

  it('dedupes strictly by (institution_code, external_account_ref, external_tx_id) and flags missing-ID same-day duplicates as suspected', () => {
    const headers = ['date', 'type', 'symbol', 'qty', 'price', 'fee', 'tx_id', 'note']
    const mappingBankA: CsvColumnMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      feeCol: 5,
      externalTxIdCol: 6,
      noteCol: 7,
      institutionCode: 'BANK_A',
      externalAccountRef: 'ACCT-01',
      targetAccountId: 'acc-a',
      defaultCurrency: 'CNY'
    }
    const mappingBankB: CsvColumnMapping = {
      ...mappingBankA,
      institutionCode: 'BANK_B',
      targetAccountId: 'acc-b'
    }

    // Bank A has tx '001' already imported in DB; Bank B also has tx '001' -> Bank B MUST import cleanly!
    const existingExternalKeys = [buildExternalTxKey('BANK_A', 'ACCT-01', '001')!]

    const bankAResult = mapCsvTransactions(
      [['2026-12-01', 'BUY', '510300', '100', '4.10', '5', '001', 'duplicate from Bank A']],
      mappingBankA,
      existingExternalKeys,
      [],
      headers,
      'utf-8'
    )
    expect(bankAResult.validRows).toHaveLength(0)
    expect(bankAResult.duplicateExactRows).toHaveLength(1)
    expect(bankAResult.duplicateExactRows[0].externalKey).toBe('BANK_A::ACCT-01::001')

    const bankBResult = mapCsvTransactions(
      [['2026-12-01', 'BUY', '510300', '100', '4.10', '5', '001', 'distinct tx from Bank B']],
      mappingBankB,
      existingExternalKeys,
      [],
      headers,
      'utf-8'
    )
    expect(bankBResult.validRows).toHaveLength(1)
    expect(bankBResult.duplicateExactRows).toHaveLength(0)
    expect(bankBResult.validRows[0].externalKey).toBe('BANK_B::ACCT-01::001')
    expect(bankBResult.validRows[0].quantityScaled).toBe(toScaledQty('100'))
    expect(bankBResult.validRows[0].unitPriceScaled).toBe(toScaledPrice('4.10'))
    expect(bankBResult.validRows[0].grossAmountMinor).toBe(toMinorUnits('410', 'CNY'))
    expect(bankBResult.validRows[0].feeMinor).toBe(toMinorUnits('5', 'CNY'))

    // Missing external ID: two identical same-day trades -> 1st valid, 2nd flagged in suspectedDuplicateRows (NOT silently dropped!)
    const noIdRows = [
      ['2026-12-02', '买入', '510300', '100', '4.20', '1', '', 'first fill'],
      ['2026-12-02', '买入', '510300', '100', '4.20', '1', '', 'second identical fill'],
      ['bad-date', 'BUY', '510300', '100', '4.20', '1', '', 'invalid row']
    ]
    const noIdPreview = mapCsvTransactions(noIdRows, mappingBankA, [], [], headers, 'utf-8')
    expect(noIdPreview.validRows).toHaveLength(1)
    expect(noIdPreview.duplicateExactRows).toHaveLength(0)
    expect(noIdPreview.suspectedDuplicateRows).toHaveLength(1)
    expect(noIdPreview.suspectedDuplicateRows[0].row.rowIndex).toBe(1)
    expect(noIdPreview.suspectedDuplicateRows[0].row.symbol).toBe('510300')
    expect(noIdPreview.invalidRows).toHaveLength(1)
    expect(noIdPreview.invalidRows[0].rowIndex).toBe(2)
  })

  it('neutralizes spreadsheet formula injection (=, +, @, dangerous -) while preserving negative numbers -123.45 and round-tripping cleanly', () => {
    expect(sanitizeCsvCellForFormula('=HYPERLINK("http://evil.example","click")')).toBe(
      '\'=HYPERLINK("http://evil.example","click")'
    )
    expect(sanitizeCsvCellForFormula('+cmd|/C calc!A0')).toBe("'+cmd|/C calc!A0")
    expect(sanitizeCsvCellForFormula('@SUM(1+1)')).toBe("'@SUM(1+1)")
    expect(sanitizeCsvCellForFormula('-SUM(A1:A5)')).toBe("'-SUM(A1:A5)")
    expect(sanitizeCsvCellForFormula('\t=1+1')).toBe("'\t=1+1")

    // Negative plain numbers MUST remain valid numeric cells without leading apostrophe
    expect(sanitizeCsvCellForFormula('-123.45')).toBe('-123.45')
    expect(sanitizeCsvCellForFormula('-0.00000001')).toBe('-0.00000001')
    expect(sanitizeCsvCellForFormula('-1000')).toBe('-1000')
    expect(sanitizeCsvCellForFormula(-123.45)).toBe('-123.45')

    const headers = ['date', 'symbol', 'amount', 'note']
    const rows = [
      ['2026-12-01', 'AAPL', '-123.45', 'Normal note, with "quotes" & comma'],
      ['2026-12-02', 'TSLA', '500.00', '=HYPERLINK("https://bad.test","x")'],
      ['2026-12-03', 'MSFT', '-99.50', '+cmd|calc'],
      ['2026-12-04', 'NVDA', '10.00', '@SUM(A1:A3)']
    ]

    const exported = exportRowsToSafeCsv(headers, rows)
    const reparsed = parseCsvTable(exported)

    expect(reparsed.headers).toEqual(headers)
    expect(reparsed.rows).toHaveLength(4)
    expect(reparsed.rows[0]).toEqual(['2026-12-01', 'AAPL', '-123.45', 'Normal note, with "quotes" & comma'])
    expect(reparsed.rows[1][2]).toBe('500.00')
    expect(reparsed.rows[1][3]).toBe('\'=HYPERLINK("https://bad.test","x")')
    expect(reparsed.rows[2][2]).toBe('-99.50')
    expect(reparsed.rows[2][3]).toBe("'+cmd|calc")
    expect(reparsed.rows[3][3]).toBe("'@SUM(A1:A3)")

    // Rejects invalid leap date (2026-02-29) and handles compact YYYYMMDD Chinese broker dates
    const dateMapping: CsvColumnMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      institutionCode: 'HTSC',
      externalAccountRef: 'A001',
      targetAccountId: 'acc-1',
      defaultCurrency: 'CNY'
    }
    const dateRes = mapCsvTransactions(
      [
        ['20261201', '证券买入', '510300', '100', '4.00'],
        ['2026-02-29', 'BUY', '510300', '100', '4.00']
      ],
      dateMapping,
      [],
      []
    )
    expect(dateRes.validRows).toHaveLength(1)
    expect(dateRes.validRows[0].eventDate).toBe('2026-12-01')
    expect(dateRes.invalidRows).toHaveLength(1)
  })

  it('Invariant: omits raw monetary values from CSV error messages and permits symbol-less cash/repayment rows', () => {
    const bankMapping: CsvColumnMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      grossAmountCol: 5,
      externalTxIdCol: 6,
      institutionCode: 'CMB',
      externalAccountRef: 'CARD-01',
      targetAccountId: 'acc-bank',
      defaultCurrency: 'CNY'
    }

    const res = mapCsvTransactions(
      [
        // Invariant: bank cash deposit & card repayment without security symbol
        ['2026-12-01', '入金', '', '0', '0', '10000.00', 'BNK-001'],
        ['2026-12-02', '还款', '', '0', '0', '-3200.00', 'BNK-002'],
        // Invariant: negative BUY gross amount MUST NOT leak raw '-98765.43' into error text!
        ['2026-12-03', 'BUY', '510300', '100', '4.00', '-98765.43', 'BNK-003'],
        // Security BUY without symbol is still rejected
        ['2026-12-04', 'BUY', '', '100', '4.00', '400.00', 'BNK-004']
      ],
      bankMapping,
      [],
      []
    )

    expect(res.validRows).toHaveLength(2)
    expect(res.validRows[0]).toMatchObject({
      eventType: 'DEPOSIT',
      symbol: '',
      grossAmountMinor: toMinorUnits('10000', 'CNY')
    })
    expect(res.validRows[1]).toMatchObject({
      eventType: 'REPAYMENT',
      symbol: '',
      grossAmountMinor: toMinorUnits('3200', 'CNY')
    })

    expect(res.invalidRows).toHaveLength(2)
    expect(res.invalidRows[0].error).not.toContain('98765')
    expect(res.invalidRows[0].error).not.toMatch(/\d/)
  })

  it('Hardening: rejects symbol-less CALIBRATION in preview with MISSING_SYMBOL while accepting symbol-present CALIBRATION', () => {
    const mapping: CsvColumnMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      grossAmountCol: 5,
      externalTxIdCol: 6,
      institutionCode: 'BANK_CD',
      externalAccountRef: 'ACCT-99',
      targetAccountId: 'acc-bank',
      defaultCurrency: 'CNY'
    }

    const res = mapCsvTransactions(
      [
        // Symbol-less CALIBRATION MUST fail cleanly at preview (never pass preview only to throw NOT_FOUND at commit!)
        ['2026-12-01', 'CALIBRATION', '', '0', '0', '50000.00', 'CAL-001'],
        // CALIBRATION with explicit asset symbol passes preview cleanly
        ['2026-12-02', 'CALIBRATION', 'CD-2026', '0', '0', '50000.00', 'CAL-002']
      ],
      mapping,
      [],
      []
    )

    expect(res.validRows).toHaveLength(1)
    expect(res.validRows[0]).toMatchObject({
      eventType: 'CALIBRATION',
      symbol: 'CD-2026',
      grossAmountMinor: toMinorUnits('50000', 'CNY')
    })

    expect(res.invalidRows).toHaveLength(1)
    expect(res.invalidRows[0]).toMatchObject({
      rowIndex: 0,
      errorCode: 'MISSING_SYMBOL',
      errorField: 'symbol'
    })
    expect(res.invalidRows[0].error).not.toContain('50000')
  })

  it('v0.2: includes feeMinor and taxMinor in buildContentFingerprint to avoid false collisions while still flagging true duplicates', () => {
    const fp1 = buildContentFingerprint({
      accountId: 'acc-1',
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: '510300',
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('4.10'),
      grossAmountMinor: toMinorUnits('410', 'CNY'),
      currency: 'CNY',
      feeMinor: toMinorUnits('5', 'CNY'),
      taxMinor: 0
    })
    const fp2 = buildContentFingerprint({
      accountId: 'acc-1',
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: '510300',
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('4.10'),
      grossAmountMinor: toMinorUnits('410', 'CNY'),
      currency: 'CNY',
      feeMinor: toMinorUnits('6', 'CNY'),
      taxMinor: 0
    })
    const fp3 = buildContentFingerprint({
      accountId: 'acc-1',
      eventDate: '2026-12-01',
      eventType: 'BUY',
      symbol: '510300',
      quantityScaled: toScaledQty('100'),
      unitPriceScaled: toScaledPrice('4.10'),
      grossAmountMinor: toMinorUnits('410', 'CNY'),
      currency: 'CNY',
      feeMinor: toMinorUnits('5', 'CNY'),
      taxMinor: toMinorUnits('1', 'CNY')
    })

    expect(fp1).not.toBe(fp2)
    expect(fp1).not.toBe(fp3)

    const headers = ['date', 'type', 'symbol', 'qty', 'price', 'fee', 'tax']
    const mapping: CsvColumnMapping = {
      eventDateCol: 0,
      eventTypeCol: 1,
      symbolCol: 2,
      quantityCol: 3,
      unitPriceCol: 4,
      feeCol: 5,
      taxCol: 6,
      institutionCode: 'HTSC',
      externalAccountRef: 'A1',
      targetAccountId: 'acc-1',
      defaultCurrency: 'CNY'
    }

    const preview = mapCsvTransactions(
      [
        ['2026-12-01', 'BUY', '510300', '100', '4.10', '5.00', '0.00'],
        ['2026-12-01', 'BUY', '510300', '100', '4.10', '6.00', '0.00'], // Different fee -> NOT a false duplicate!
        ['2026-12-01', 'BUY', '510300', '100', '4.10', '5.00', '0.00'] // Exact same fee & tax -> suspected duplicate!
      ],
      mapping,
      [],
      [],
      headers
    )
    expect(preview.validRows).toHaveLength(2)
    expect(preview.suspectedDuplicateRows).toHaveLength(1)
    expect(preview.suspectedDuplicateRows[0].row.rowIndex).toBe(2)
  })

  it('v0.2: flags missing_historical_fx instead of fabricating 1:1/spot FX and resolves via rowOverrides', () => {
    const csvText = [
      '日期,操作,代码,数量,价格,币种',
      '2026-12-01,BUY,AAPL,10,230.00,USD',
      '2026-12-02,BUY,MSFT,5,420.00,USD',
      '2026-12-02,BUY,510300,100,4.10,CNY'
    ].join('\n')

    const historicalFxLookup = (currency: string, eventDate: string) => {
      if (currency === 'USD' && eventDate === '2026-12-01') {
        return { rateMicros: toFxMicros('7.2400'), rateDate: '2026-12-01', source: 'fx_observations' }
      }
      return null // 2026-12-02 USD rate missing!
    }

    const initial = buildCsvImportPreview({
      rawText: csvText,
      targetAccountId: 'acc-global',
      baseCurrency: 'CNY',
      historicalFxLookup
    })

    expect(initial.validRows).toHaveLength(3)
    expect(initial.validRows[0]).toMatchObject({
      fxStatus: 'historical_lookup',
      txFxRateMicros: toFxMicros('7.2400'),
      fxDateUsed: '2026-12-01',
      fxSourceUsed: 'fx_observations'
    })
    // Row 1 MUST NOT fabricate 1_000_000 or spot rate!
    expect(initial.validRows[1]).toMatchObject({
      rowIndex: 1,
      fxStatus: 'missing_historical_fx',
      txFxRateMicros: null
    })
    expect(initial.validRows[2]).toMatchObject({
      fxStatus: 'base_currency',
      txFxRateMicros: 1_000_000
    })
    expect(initial.missingFxRowIndices).toEqual([1])

    // Resolve row 1 with explicit user FX override
    const resolved = buildCsvImportPreview({
      rawText: csvText,
      targetAccountId: 'acc-global',
      baseCurrency: 'CNY',
      historicalFxLookup,
      overrides: new Map([[1, { rowIndex: 1, txFxRateMicros: toFxMicros('7.2650') }]])
    })

    expect(resolved.missingFxRowIndices).toEqual([])
    expect(resolved.validRows[1]).toMatchObject({
      rowIndex: 1,
      fxStatus: 'row_explicit',
      txFxRateMicros: toFxMicros('7.2650'),
      fxSourceUsed: 'user_override'
    })

    // Or skip row 1 cleanly via override
    const skipped = buildCsvImportPreview({
      rawText: csvText,
      targetAccountId: 'acc-global',
      baseCurrency: 'CNY',
      historicalFxLookup,
      overrides: new Map([[1, { rowIndex: 1, skip: true }]])
    })
    expect(skipped.missingFxRowIndices).toEqual([])
    expect(skipped.validRows).toHaveLength(2)
  })
})
