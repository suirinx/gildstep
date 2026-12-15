import { createElement, Fragment, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { auditUi } from './uiAudit'
import { formatMoney, formatPrice, formatQuantity, resources, type AppLocale } from '../../src/shared/i18n'
import {
  ALERT_RULE_KINDS, CARD_STATEMENT_STATUSES, IMPORT_PRESET_IDS, INCOME_CALENDAR_STATUSES,
  LEDGER_EVENT_TYPES, OBLIGATION_INSTANCE_STATUSES, OCR_ENGINE_MODES, RECURRING_OBLIGATION_KINDS
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { guessCsvColumns } from '../../src/shared/engine/csvHeaders'
import { detectImportPreset, IMPORT_PRESETS, normalizePresetTable } from '../../src/shared/engine/importPresets'
import { computeIncomeCalendar, getIncomeForecastDisclaimer } from '../../src/shared/engine/income'
import { assertShareCardHasNoMonetaryAmounts, buildShareCardWhitelistPayload } from '../../src/shared/engine/shareCard'
import type { ViewSlotProps } from '../../src/renderer/App'
import { setRendererLocale } from '../../src/renderer/i18n'
import { ipcErrorText } from '../../src/renderer/i18n/ipcErrorText'
import { createAppStore, useAppStore } from '../../src/renderer/stores/useAppStore'
import { ObligationsView } from '../../src/renderer/views/ObligationsView'
import { RebalanceView } from '../../src/renderer/views/RebalanceView'
import { AlertsView } from '../../src/renderer/views/AlertsView'
import { JournalView } from '../../src/renderer/views/JournalView'
import { IncomeCalendarPanel } from '../../src/renderer/components/income/IncomeCalendarPanel'
import { CsvImportModal } from '../../src/renderer/components/modals/CsvImportModal'
import { TransactionModal } from '../../src/renderer/components/modals/TransactionModal'
import { QuickCheckinModal } from '../../src/renderer/components/modals/QuickCheckinModal'
import { CreditCardModal } from '../../src/renderer/components/modals/CreditCardModal'
import { CalibrationModal } from '../../src/renderer/components/modals/CalibrationModal'
import { RepaymentModal } from '../../src/renderer/components/modals/RepaymentModal'
import { AssetReviewDrawer } from '../../src/renderer/components/modals/AssetReviewDrawer'
import { ShareCardModal, renderShareCardToCanvas } from '../../src/renderer/components/modals/ShareCardModal'
import { BackupModal } from '../../src/renderer/components/modals/BackupModal'

const han = /\p{Script=Han}/u
const props: ViewSlotProps = { viewScope: 'net_worth', groupScopeKey: 'ALL', displayCurrency: 'CNY' }
const initial = useAppStore.getInitialState()
const original = { ...initial }

function language(locale: AppLocale) {
  // React's server snapshot uses Zustand's initial state.
  initial.localeState = { preference: locale, resolvedLocale: locale, systemLocale: 'en' }
  setRendererLocale(locale)
}

afterEach(() => {
  Object.assign(initial, original)
  setRendererLocale(original.localeState.resolvedLocale)
})

describe('Full renderer and offline catalog', () => {
  it('scans every renderer .ts and .tsx, both catalogs and all static translation calls in src', () => {
    const result = auditUi()
    expect(result.namespaces).toBe(Object.keys(resources.en).length)
    expect(result.namespaces).toBe(Object.keys(resources['zh-CN']).length)
  })

  it('resolves domain values used as dynamic translation keys', () => {
    for (const catalog of Object.values(resources)) {
      for (const kind of ALERT_RULE_KINDS) expect(catalog.alertRules.kind[kind]).toBeTruthy()
      for (const kind of RECURRING_OBLIGATION_KINDS) expect(catalog.obligations.kind[kind]).toBeTruthy()
      for (const status of CARD_STATEMENT_STATUSES) expect(catalog.obligations.statementStatus[status]).toBeTruthy()
      for (const status of OBLIGATION_INSTANCE_STATUSES) expect(catalog.obligations.instanceStatus[status]).toBeTruthy()
      for (const status of INCOME_CALENDAR_STATUSES) expect(catalog.income.status[status]).toBeTruthy()
      for (const mode of OCR_ENGINE_MODES) expect(catalog.csvImport.ocr.mode[mode]).toBeTruthy()
      for (const event of LEDGER_EVENT_TYPES) expect(catalog.holdings.event[event]).toBeTruthy()
    }
  })

  it.each(['en', 'zh-CN'] as const)('renders all 14 surfaces in %s without missing interpolation', (locale) => {
    language(locale)
    const c = resources[locale]
    function check(element: ReactElement, expected: string) {
      const html = renderToStaticMarkup(element)
      expect(html, expected).toContain(renderToStaticMarkup(createElement(Fragment, null, expected)))
      expect(html, expected).not.toMatch(/\{\{[^}]*\}\}/)
      if (locale === 'en') expect(html, expected).not.toMatch(han)
    }
    check(createElement(ObligationsView, props), c.obligations.statement.empty)
    check(createElement(RebalanceView, props), c.rebalance.empty.title)
    check(createElement(AlertsView, props), c.alertRules.rules.empty)
    check(createElement(JournalView, { ...props, initialSubView: 'journals' }), c.journal.empty.title)
    check(createElement(IncomeCalendarPanel), getIncomeForecastDisclaimer(locale))
    check(createElement(CsvImportModal, { open: true }), c.csvImport.title)
    check(createElement(TransactionModal, { open: true }), c.entryDialogs.trade.title)
    check(createElement(QuickCheckinModal, { open: true }), c.checkin.title)
    check(createElement(CreditCardModal, { open: true }), c.cardDialogs.card.title)
    check(createElement(CalibrationModal, { open: true }), c.cardDialogs.calibration.title)
    check(createElement(RepaymentModal, { open: true }), c.cardDialogs.payment.title)
    initial.assetReviewAssetId = 'sample'
    check(createElement(AssetReviewDrawer), c.entryDialogs.review.title)
    check(createElement(ShareCardModal, { open: true }), c.backend.shareTitle)
    check(createElement(BackupModal, { open: true }), c.entryDialogs.backup.title)
  })

  it('keeps currency codes and sub-cent prices precise in both languages', () => {
    for (const locale of ['en', 'zh-CN'] as const) {
      expect(formatMoney(locale, -1, 'HKD')).toBe('-HKD 0.01')
      expect(formatMoney(locale, 100, 'CNY')).toBe('CNY 1.00')
      expect(formatPrice(locale, 1, 'USD')).toBe('USD 0.000001')
      expect(formatPrice(locale, 1_500_000_000, 'HKD', 2)).toBe('HKD 1,500.00')
      expect(formatQuantity(locale, Number.MAX_SAFE_INTEGER)).toBe('90,071,992.54740991')
      expect(ipcErrorText('OVERPAYMENT_ERROR', locale)).toBe(resources[locale].errors.ipc.OVERPAYMENT_ERROR)
    }
  })
})

describe('Chinese broker input is data, independent of presentation', () => {
  it('recognizes reordered headers, preset IDs and status keywords with English UI messages', () => {
    language('en')
    expect(guessCsvColumns([
      '证券代码', '印花税', '成交数量', '业务名称', '佣金', '币种',
      '发生日期', '成交价格', '发生金额', '汇率', '合同编号', '备注'
    ])).toEqual({
      symbolCol: 0, taxCol: 1, quantityCol: 2, eventTypeCol: 3, feeCol: 4, currencyCol: 5,
      eventDateCol: 6, unitPriceCol: 7, grossAmountCol: 8, txFxRateCol: 9, externalTxIdCol: 10, noteCol: 11
    })
    for (const id of IMPORT_PRESET_IDS) {
      const { name, description, notes, sampleHeaders } = IMPORT_PRESETS[id]
      const match = detectImportPreset(sampleHeaders)
      expect(match.presetId).toBe(id)
      expect(name + description + notes + match.reason).not.toMatch(han)
    }
    const headers = IMPORT_PRESETS.alipay_fund.sampleHeaders
    const pending = ['待确认', '确认中', '在途', '已扣款', '受理']
    const confirmed = ['已确认', '确认成功', '交易成功']
    const cancelled = ['失败', '撤单', '取消', '作废']
    const rows = [...pending, ...confirmed, ...cancelled].map((status) =>
      ['2026-12-01', '000001', 'Example', '申购', status, '10', '5', '2', '0', ''])
    const result = normalizePresetTable('alipay_fund', headers, rows, { targetAccountId: 'test' })
    expect(result.normalizedRows.map((row) => row.eventType)).toEqual([
      ...pending.map(() => 'FUND_SUBSCRIBE_PENDING'),
      ...confirmed.map(() => 'FUND_SUBSCRIBE_CONFIRM')
    ])
    expect(result.rejectedRows.map((row) => row.error)).toEqual(cancelled.map(() => resources.en.ledger.fundCancelled))
    initial.security = { ...original.security, privacyBlur: true }
    const html = renderToStaticMarkup(createElement(CsvImportModal, {
      open: true, initialInputMode: 'paste', initialPasteText: headers.join('\t') + '\n' + rows[0].join('\t')
    }))
    expect(html).toContain(resources.en.csvImport.paste.reveal)
    expect(html).not.toMatch(han)
  })
})

function shareCard(locale: AppLocale) {
  return buildShareCardWhitelistPayload({
    generatedDate: '2026-12-01', scopeLabel: resources[locale].backend.shareScope,
    portfolioReturnPct: 8.5, xirrPct: 9, maxDrawdownPct: -3,
    benchmarkName: 'Index', benchmarkReturnPct: 2,
    rawNavPoints: [
      { date: '2026-11-01', portfolioValue: 100000 },
      { date: '2026-12-01', portfolioValue: 108500 }
    ],
    rawAllocations: [{ label: resources[locale].backend.shareCash, valueBaseMinor: 98765432, color: '#ffffff' }]
  }, locale)
}

describe('Localized IPC projections and export', () => {
  it.each(['en', 'zh-CN'] as const)('draws only localized, amount-free labels on the %s canvas', (locale) => {
    const payload = shareCard(locale)
    assertShareCardHasNoMonetaryAmounts(payload, [98765432])
    const labels: string[] = []
    const context = new Proxy({
      fillText: (label: string) => labels.push(label),
      measureText: (text: string) => ({ width: text.length * 7 })
    }, { get: (obj, prop) => Reflect.get(obj, prop) ?? (() => {}) })
    const canvas = { getContext: () => context } as unknown as HTMLCanvasElement
    renderShareCardToCanvas(canvas, payload, 'light', 'intl_green_up', locale)
    const { backend, shareCard: { canvas: copy } } = resources[locale]
    expect(labels).toEqual(expect.arrayContaining([
      backend.shareTitle, backend.shareSubtitle, copy.return, copy.xirr, copy.drawdown,
      copy.alpha, copy.nav, copy.allocation, '+8.50%', '100.0%'
    ]))
    expect(labels.join(' ')).not.toMatch(/98765432|987,?654\.32|CNY|HKD|USD|\{\{/)
    if (locale === 'en') expect(labels.join(' ')).not.toMatch(han)
  })

  it('drops cached income and cards and ignores old replies after a locale change', async () => {
    language('zh-CN')
    const card = shareCard('zh-CN')
    const calendar = computeIncomeCalendar({
      asOfDate: '2026-12-01', baseCurrency: 'CNY', fxMap: {}, assets: [], positions: [], events: [],
      cashEntries: [], positionEntries: [], announcements: []
    })
    let finish!: () => void
    const pending = new Promise<void>((resolve) => { finish = resolve })
    const api = {
      getShareCardPayload: async () => { await pending; return { ok: true, data: card } },
      getIncomeCalendar: async () => { await pending; return { ok: true, data: calendar } },
      setLocale: async () => ({ ok: true, data: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' } })
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    store.setState({ incomeCalendar: calendar, shareCardPayload: card })
    const replies = [store.getState().loadShareCardPayload(), store.getState().loadIncomeCalendar()]
    expect(await store.getState().setLocale('en')).toBe(true)
    expect(store.getState()).toMatchObject({ incomeCalendar: null, shareCardPayload: null })
    finish()
    await Promise.all(replies)
    expect(store.getState()).toMatchObject({
      incomeCalendar: null, shareCardPayload: null, loadingIncomeCalendar: false, loadingShareCard: false
    })
  })
})
