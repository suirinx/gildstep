import { describe, expect, it, vi } from 'vitest'
import {
  resolveCnExchangeFromSymbol,
  searchLocalSymbolCatalog,
  searchSymbolsUnified
} from '../../src/main/services/quotes/symbolSearchService'
import {
  BackgroundScheduler,
  InMemoryReminderDedupeStore,
  isAnyTrackedMarketOpen
} from '../../src/main/services/scheduler'
import { formatTraySummaryLine } from '../../src/main/window/desktopShell'

const CANARY = '8362517'

describe('Wave A+B Main Services: Live Symbol Search, Adaptive Market-Hours Polling & Tray Privacy', () => {
  it('A06: SymbolSearch resolves 920xxx -> BJ, matches pinyin/initials <50ms locally, respects allowOnline=false, and merges mocked online results', async () => {
    expect(resolveCnExchangeFromSymbol('920002')).toBe('BJ')
    expect(resolveCnExchangeFromSymbol('600519')).toBe('SH')
    expect(resolveCnExchangeFromSymbol('002594')).toBe('SZ')

    const start = performance.now()
    const localBse = searchLocalSymbolCatalog('920002', [])
    const localPinyin = searchLocalSymbolCatalog('gzmt', [])
    const localQdii = searchLocalSymbolCatalog('270042', [])
    expect(performance.now() - start).toBeLessThan(50)

    expect(localBse[0]?.exchange).toBe('BJ')
    expect(localPinyin.some((r) => r.symbol === '600519')).toBe(true)
    expect(localQdii.some((r) => r.market === 'CN_OTC_FUND')).toBe(true)

    const mockFetch = vi.fn()
    const offlineRes = await searchSymbolsUnified({
      query: 'AAPL',
      localAssets: [],
      allowOnline: false,
      fetcher: mockFetch as unknown as typeof fetch
    })
    expect(offlineRes.onlineAttempted).toBe(false)
    expect(mockFetch).not.toHaveBeenCalled()

    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        QuotationCodeTable: {
          Data: [
            {
              Code: '920999',
              Name: '北交新股测试',
              MktNum: '0',
              SecurityTypeName: '京A',
              PinYin: 'BJXG'
            }
          ]
        }
      })
    })
    const onlineRes = await searchSymbolsUnified({
      query: '920999',
      localAssets: [],
      allowOnline: true,
      fetcher: mockFetch as unknown as typeof fetch
    })
    expect(onlineRes.onlineAttempted).toBe(true)
    expect(onlineRes.merged.some((m) => m.symbol === '920999' && m.exchange === 'BJ')).toBe(true)
  })

  it('A16 & C13: BackgroundScheduler pauses on hidden window or closed markets, and Windows Tray Summary masks canary 8362517 strictly', async () => {
    // Saturday noon UTC -> markets closed
    expect(isAnyTrackedMarketOpen(new Date('2026-12-19T12:00:00Z'))).toBe(false)
    // Wednesday 02:30 UTC = 10:30 Asia/Shanghai -> CN/HK/JP open
    expect(isAnyTrackedMarketOpen(new Date('2026-12-16T02:30:00Z'))).toBe(true)

    const onRefresh = vi.fn().mockResolvedValue(undefined)
    let windowVisible = false
    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => 'healthy',
        getWriteGate: () => 'open',
        isLocked: () => false
      },
      notifier: { notify: () => ({ dispatched: false }) } as never,
      dedupeStore: new InMemoryReminderDedupeStore(),
      onRefreshQuotes: onRefresh,
      onScanDueReminders: async () => [],
      quoteIntervalSeconds: 30,
      isWindowVisible: () => windowVisible,
      isAnyMarketOpen: () => true
    })

    const hiddenRes = await scheduler.runQuoteRefreshTick()
    expect(hiddenRes).toEqual({ skipped: true, reason: 'window_hidden' })
    expect(onRefresh).not.toHaveBeenCalled()

    windowVisible = true
    const visibleRes = await scheduler.runQuoteRefreshTick()
    expect(visibleRes.skipped).toBe(false)
    expect(onRefresh).toHaveBeenCalledTimes(1)

    // C13 Tray Privacy Mask Canary 8362517 zero leak
    const maskedLine = formatTraySummaryLine(
      { totalText: `¥${CANARY}`, todayPnlText: `+¥${CANARY}`, privacyBlur: false },
      { isLocked: false, privacyBlur: true },
      'zh-CN'
    )
    expect(maskedLine).not.toContain(CANARY)
    expect(maskedLine).toContain('金额已隐藏')

    const lockedLine = formatTraySummaryLine(
      { totalText: `¥${CANARY}`, todayPnlText: `+¥${CANARY}`, privacyBlur: false },
      { isLocked: true, privacyBlur: false },
      'en'
    )
    expect(lockedLine).not.toContain(CANARY)
    expect(lockedLine).toContain('Amounts Hidden')
  })
})
