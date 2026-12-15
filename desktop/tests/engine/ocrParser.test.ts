import { describe, expect, it } from 'vitest'
import { parseOcrTextToCandidates } from '../../src/shared/engine/ocrParser'

describe('Offline OCR Text Parser Engine', () => {
  it('extracts CN A-share, HK, and US candidates and generates preview CSV without mutating any ledger', () => {
    const rawBrokerText = `
名称 代码 持仓数量 成本价 市值
贵州茅台 600519 100 1650.50 165050.00
腾讯控股 00700.HK 200 380.00 76000.00
买入 AAPL 50 185.20 9260.00 USD
卖出 NVDA 10 120.00 1200.00
随机噪音行不含有效数字
`
    const result = parseOcrTextToCandidates(rawBrokerText, '2026-05-15')

    expect(result.candidates).toHaveLength(4)

    expect(result.candidates[0]).toMatchObject({
      symbol: '600519',
      name: '贵州茅台',
      quantityText: '100',
      priceText: '1650.50',
      amountText: '165050.00',
      currencyGuess: 'CNY',
      eventTypeGuess: 'OPENING_POSITION',
      confidence: 'high'
    })

    expect(result.candidates[1]).toMatchObject({
      symbol: '00700',
      name: '腾讯控股',
      quantityText: '200',
      priceText: '380.00',
      amountText: '76000.00',
      currencyGuess: 'HKD',
      confidence: 'high'
    })

    expect(result.candidates[2]).toMatchObject({
      symbol: 'AAPL',
      quantityText: '50',
      priceText: '185.20',
      amountText: '9260.00',
      currencyGuess: 'USD',
      eventTypeGuess: 'BUY',
      confidence: 'high'
    })

    expect(result.candidates[3]).toMatchObject({
      symbol: 'NVDA',
      eventTypeGuess: 'SELL',
      currencyGuess: 'USD',
      confidence: 'high'
    })

    // Preview CSV is compatible with csv:previewPaste
    const csvLines = result.csvTextForPreview.split('\n')
    expect(csvLines[0]).toBe('date,event_type,symbol,quantity,unit_price,gross_amount,currency,note')
    expect(csvLines).toHaveLength(5)
    expect(csvLines[1]).toContain('2026-05-15,OPENING_POSITION,600519,100,1650.50,165050.00,CNY')
    expect(csvLines[3]).toContain('2026-05-15,BUY,AAPL,50,185.20,9260.00,USD')
  })

  it('ignores dates and percentages when extracting numeric fields', () => {
    const raw = '2026-05-14 14:22:00 沪深300ETF 510300 1000 3.850 +2.35%'
    const result = parseOcrTextToCandidates(raw, '2026-05-14')

    expect(result.candidates).toHaveLength(1)
    expect(result.candidates[0].symbol).toBe('510300')
    expect(result.candidates[0].quantityText).toBe('1000')
    expect(result.candidates[0].priceText).toBe('3.850')
    expect(result.candidates[0].amountText).toBe('3850.00')
  })
})
