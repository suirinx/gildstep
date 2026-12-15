import { afterEach, describe, expect, it } from 'vitest'
import { createUpdateCheckService } from '../../src/main/services/updateCheckService'
import { buildCsvImportPreview, CSV_ROW_ERROR_LABELS, IMPORT_PRESETS } from '../../src/shared/engine/csv'
import { FIRE_PRESETS } from '../../src/shared/engine/fire'
import { DIVIDEND_TAX_PRESETS, getIncomeForecastDisclaimer } from '../../src/shared/engine/income'
import { formatMoneyErrorLocalized } from '../../src/shared/engine/money'
import { parseOcrTextToCandidates } from '../../src/shared/engine/ocrParser'
import { RECONCILIATION_DIFF_CATEGORY_LABELS } from '../../src/shared/engine/reconciliation'
import { getAppLocale, setAppLocale } from '../../src/shared/i18n/locale'

const initial = getAppLocale()
afterEach(() => setAppLocale(initial))

describe('ledger display language', () => {
  it('localizes errors without changing Chinese broker parsing, amounts or OCR output', () => {
    const preview = () => buildCsvImportPreview({
      rawText: [
        '成交时间,方向,市场,代码,成交数量,成交价格,成交金额,币种',
        '2026-12-01,买入,港股,700,10,410.20,4102.00,HKD',
        'invalid,买入,港股,700,10,410.20,4102.00,HKD'
      ].join('\n'),
      targetAccountId: 'demo',
      baseCurrency: 'HKD'
    })
    const ocr = () => parseOcrTextToCandidates('600519 买入 10 20 200 人民币', '2026-12-01')
    setAppLocale('zh-CN')
    const chinese = preview()
    const original = ocr()
    expect(chinese.invalidRows[0].error).toMatch(/日期/)
    setAppLocale('en')
    const english = preview()
    expect(english.presetId).toBe('futu_cn')
    expect(english.validRows[0]).toMatchObject({
      eventType: 'BUY', symbol: '00700', currency: 'HKD', grossAmountMinor: 410200
    })
    expect(english.validRows).toEqual(chinese.validRows)
    expect(english.invalidRows[0].errorCode).toBe(chinese.invalidRows[0].errorCode)
    expect(english.invalidRows[0].error).toBe(CSV_ROW_ERROR_LABELS.INVALID_DATE)
    expect(english.invalidRows[0].error).toMatch(/date/i)
    expect(ocr()).toEqual(original)
    expect(original.candidates[0]).toMatchObject({ eventTypeGuess: 'BUY', currencyGuess: 'CNY' })
  })

  it('refreshes imported preset labels without changing rates or exposing the input value', () => {
    setAppLocale('zh-CN')
    const rates = DIVIDEND_TAX_PRESETS.map((p) => p.taxRateBps)
    expect(FIRE_PRESETS[0].label).toContain('稳健')
    setAppLocale('en')
    const labels = [
      ...Object.values(IMPORT_PRESETS).flatMap((p) => [p.name, p.description, p.notes]),
      ...Object.values(CSV_ROW_ERROR_LABELS),
      ...Object.values(RECONCILIATION_DIFF_CATEGORY_LABELS),
      ...DIVIDEND_TAX_PRESETS.flatMap((p) => [p.label, p.marketHint, p.disclaimer]),
      ...FIRE_PRESETS.flatMap((p) => [p.label, p.description]),
      getIncomeForecastDisclaimer()
    ]
    for (const label of labels) expect(label).not.toMatch(/\p{Script=Han}|ledger:|^$/u)
    expect(DIVIDEND_TAX_PRESETS.map((p) => p.taxRateBps)).toEqual(rates)
    expect(formatMoneyErrorLocalized('INVALID_DECIMAL', 'Amount')).toMatch(/^Amount: Enter/)
    expect(formatMoneyErrorLocalized('123456789')).not.toContain('123456789')
    setAppLocale('zh-CN')
    expect(FIRE_PRESETS[0].label).toContain('稳健')
  })

  it('localizes update errors and preserves status codes without a network request', async () => {
    const service = createUpdateCheckService({
      getCurrentVersion: () => '0.7.0',
      fetchJson: async ({ url }) => ({ status: 502, finalUrl: url, bodyText: '' })
    })
    setAppLocale('en')
    expect(await service.checkForUpdate()).toMatchObject({
      status: 'offline_or_error', errorMessage: 'GitHub returned HTTP 502.'
    })
    setAppLocale('zh-CN')
    expect(await service.checkForUpdate()).toMatchObject({
      status: 'offline_or_error', errorMessage: 'GitHub 返回 HTTP 502'
    })
  })
})
