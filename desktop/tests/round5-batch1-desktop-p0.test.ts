import { describe, expect, it } from 'vitest'
import {
  ALLOWED_INTEL_HOSTS,
  ALLOWED_QUOTE_HOSTS,
  QuoteSessionClient,
  validateAllowedIntelUrl,
  validateAllowedQuoteUrl
} from '../src/main/services/quotes/sessionClient'
import {
  MarketRadarPublicService
} from '../src/main/services/quotes/marketRadarPublicService'
import {
  CURATED_QDII_QUOTA_CATALOG,
  fetchQdiiQuotaBoard,
  parseQuotaFromEastMoneyHtml
} from '../src/main/services/quotes/wavecPublicMarketService'
import {
  fetchPublicMarketCalendar,
  parseFederalReserveFomcHtml,
  parseNasdaqEarningsJson
} from '../src/main/services/quotes/marketCalendarPublicService'
import {
  fetchRealDcaHistoricalSeries,
  parseYahooHistoricalCloseBars,
  REAL_DCA_PRESET_SPECS
} from '../src/main/services/quotes/dcaHistoricalSeriesService'

function createMockSessionClient(
  handler: (url: string) => Promise<Response>,
  policyId: 'MarketQuotePolicy' | 'MarketIntelPolicy' = 'MarketQuotePolicy'
): QuoteSessionClient {
  return new QuoteSessionClient({
    policyId,
    session: {
      fetch: handler,
      setProxy: async () => {},
      closeAllConnections: async () => {}
    }
  })
}

describe('Round 5 Batch 1 — Desktop P0 Truthfulness, NetworkPolicy Split & Public Feeds', () => {
  it('1. enforces strict MarketQuotePolicy vs MarketIntelPolicy host separation (zero cross-host leak)', async () => {
    expect(ALLOWED_QUOTE_HOSTS.has('production.dataviz.cnn.io')).toBe(false)
    expect(ALLOWED_QUOTE_HOSTS.has('fundf10.eastmoney.com')).toBe(false)
    expect(ALLOWED_QUOTE_HOSTS.has('www.federalreserve.gov')).toBe(false)
    expect(ALLOWED_QUOTE_HOSTS.has('api.nasdaq.com')).toBe(false)
    expect(ALLOWED_QUOTE_HOSTS.has('gamma-api.polymarket.com')).toBe(false)

    expect(ALLOWED_INTEL_HOSTS.has('production.dataviz.cnn.io')).toBe(true)
    expect(ALLOWED_INTEL_HOSTS.has('fundf10.eastmoney.com')).toBe(true)
    expect(ALLOWED_INTEL_HOSTS.has('www.federalreserve.gov')).toBe(true)
    expect(ALLOWED_INTEL_HOSTS.has('api.nasdaq.com')).toBe(true)
    expect(ALLOWED_INTEL_HOSTS.has('data.sec.gov')).toBe(true)
    expect(ALLOWED_INTEL_HOSTS.has('gamma-api.polymarket.com')).toBe(true)

    // Blocked intraday estimation host is strictly absent from BOTH policies
    expect(ALLOWED_QUOTE_HOSTS.has('fundgz.1234567.com.cn')).toBe(false)
    expect(ALLOWED_INTEL_HOSTS.has('fundgz.1234567.com.cn')).toBe(false)

    expect(() => validateAllowedQuoteUrl('https://production.dataviz.cnn.io/index/fearandgreed/graphdata')).toThrow()
    expect(() => validateAllowedIntelUrl('https://production.dataviz.cnn.io/index/fearandgreed/graphdata')).not.toThrow()
    expect(() => validateAllowedIntelUrl('https://fundgz.1234567.com.cn/js/006479.js')).toThrow()

    const quoteClient = createMockSessionClient(async () => new Response('{}', { status: 200 }), 'MarketQuotePolicy')
    await expect(
      quoteClient.fetch('https://production.dataviz.cnn.io/index/fearandgreed/graphdata')
    ).rejects.toThrow(/market-quote/i)

    const intelClient = quoteClient.createIntelPolicyClient()
    expect(intelClient.getPolicyId()).toBe('MarketIntelPolicy')
    const okResp = await intelClient.fetch('https://production.dataviz.cnn.io/index/fearandgreed/graphdata')
    expect(okResp.status).toBe(200)
  })

  it('2. P0-05: probes QDII quotas via MarketIntelPolicy prioritizing held funds and never fakes Unlimited for unstated limits', async () => {
    const requestedCodes: string[] = []
    const intelClient = createMockSessionClient(async (url) => {
      const m = /jjfl_(\d{6})\.html/.exec(url)
      const code = m?.[1] ?? ''
      requestedCodes.push(code)
      if (code === '006479') {
        // Open subscription WITHOUT explicit unlimited wording -> limitVerified MUST stay false!
        return new Response(
          '<div>基金状态：开放申购 开放赎回，请查看基金公告以确认最新单日申购规则。</div>',
          { status: 200 }
        )
      }
      if (code === '161125') {
        return new Response(
          '<div>基金状态：限制大额申购 单日累计申购上限 500元 — 官方公开申购规则。</div>',
          { status: 200 }
        )
      }
      if (code === '270042') {
        return new Response(
          '<div>基金状态：开放申购 不限额，单日累计申购上限无限制 — 公开申购规则。</div>',
          { status: 200 }
        )
      }
      return new Response('Service Unavailable', { status: 503 })
    }, 'MarketIntelPolicy')

    const rows = await fetchQdiiQuotaBoard({
      intelSessionClient: intelClient,
      priorityFundCodes: ['006479', '161125'],
      nowProvider: () => new Date('2026-12-17T02:00:00Z')
    })

    expect(rows).toHaveLength(52)
    // Priority held funds were probed first
    expect(requestedCodes.slice(0, 2)).toEqual(['006479', '161125'])

    const row006479 = rows.find((r) => r.fundCode === '006479')!
    expect(row006479.isLive).toBe(true)
    expect(row006479.status).toBe('open')
    expect(row006479.dailyLimitMinor).toBeNull()
    expect(row006479.limitVerified).toBe(false)
    expect(row006479.sourceQuality).toBe('PARTIAL')
    expect(row006479.verifiedAt).toBe('2026-12-17T02:00:00.000Z')

    const row161125 = rows.find((r) => r.fundCode === '161125')!
    expect(row161125.isLive).toBe(true)
    expect(row161125.status).toBe('limited')
    expect(row161125.dailyLimitMinor).toBe(50_000)
    expect(row161125.limitVerified).toBe(true)
    expect(row161125.sourceQuality).toBe('CONFIRMED')

    const row270042 = rows.find((r) => r.fundCode === '270042')!
    expect(row270042.isLive).toBe(true)
    expect(row270042.status).toBe('open')
    expect(row270042.limitVerified).toBe(true)
    expect(row270042.sourceQuality).toBe('CONFIRMED')

    // Failed probes stay honestly UNAVAILABLE with verifiedAt=null & limitVerified=false (no fabricated defaults)
    const failedRow = rows.find((r) => r.fundCode !== '006479' && r.fundCode !== '161125' && r.fundCode !== '270042')!
    expect(failedRow.isLive).toBe(false)
    expect(failedRow.verifiedAt).toBeNull()
    expect(failedRow.sourceQuality).toBe('UNAVAILABLE')

    // Never invokes global fetch when neither intelSessionClient nor fetcher is passed
    const noClientRows = await fetchQdiiQuotaBoard({})
    expect(noClientRows).toHaveLength(CURATED_QDII_QUOTA_CATALOG.length)
    expect(noClientRows.every((r) => r.isLive === false && r.verifiedAt === null)).toBe(true)

    // Parser unit check: limited status without numeric amount does not fabricate fallback limit
    const limitedNoNum = parseQuotaFromEastMoneyHtml(
      '<div>基金状态：限制大额申购 详情请查阅基金管理人最新公告说明页面内容。</div>',
      CURATED_QDII_QUOTA_CATALOG[0],
      '2026-12-17T02:00:00Z'
    )
    expect(limitedNoNum?.status).toBe('limited')
    expect(limitedNoNum?.dailyLimitMinor).toBeNull()
    expect(limitedNoNum?.limitVerified).toBe(false)
  })

  it('3. P0-03: parses real FOMC & Nasdaq earnings calendars and degrades to UNAVAILABLE (never today+N) when offline', async () => {
    const sampleFedHtml = `
      <div class="panel"><h4>2027 FOMC Meetings</h4>
        <div class="fomc-meeting__month"><strong>January</strong></div>
        <div class="fomc-meeting__date">26-27</div>
        <div class="fomc-meeting__month"><strong>March</strong></div>
        <div class="fomc-meeting__date">16-17*</div>
      </div>
    `
    const fomcEvents = parseFederalReserveFomcHtml(sampleFedHtml, '2026-12-17', '2027-06-30')
    expect(fomcEvents).toHaveLength(2)
    expect(fomcEvents[0].date).toBe('2027-01-27')
    expect(fomcEvents[0].verified).toBe(true)
    expect(fomcEvents[0].dataQuality).toBe('CONFIRMED')
    expect(fomcEvents[0].startTimeUtc).toBe('19:00')

    const earningsEvents = parseNasdaqEarningsJson(
      {
        data: {
          rows: [
            { symbol: 'NVDA', name: 'NVIDIA Corporation', time: 'time-after-hours', fiscalQuarterEnding: 'Oct/2026', epsForecast: '$0.85' },
            { symbol: 'ACME', name: 'Acme Corp', time: 'time-not-supplied' }
          ]
        }
      },
      '2026-12-18'
    )
    expect(earningsEvents).toHaveLength(2)
    // Round 6 (R6-27): AMC/BMO earnings never fabricate exact confirmed clock times (startTimeUtc omitted, verified = false)
    expect(earningsEvents[0].verified).toBe(false)
    expect(earningsEvents[0].startTimeUtc).toBeUndefined()
    expect(earningsEvents[1].verified).toBe(false)
    expect(earningsEvents[1].dataQuality).toBe('PARTIAL')

    // Offline calendar returns UNAVAILABLE + 0 events (NEVER synthetic today + N!)
    const offlineClient = createMockSessionClient(async () => {
      throw new Error('NETWORK_OFFLINE')
    }, 'MarketIntelPolicy')
    const offlineRes = await fetchPublicMarketCalendar({
      intelSessionClient: offlineClient,
      nowProvider: () => new Date('2026-12-17T02:00:00Z')
    })
    expect(offlineRes.events).toHaveLength(0)
    expect(offlineRes.dataQuality).toBe('UNAVAILABLE')
    expect(offlineRes.unavailableReason).toBe('PUBLIC_CALENDAR_FETCH_UNAVAILABLE')
  })

  it('4. P0-04: loads real historical DCA price + FX bars (spot GLD, no futures) and rejects missing historical FX honestly', async () => {
    // Gold preset uses spot ETF GLD, never futures
    expect(REAL_DCA_PRESET_SPECS.gold.yahooSymbol).toBe('GLD')
    expect(REAL_DCA_PRESET_SPECS.gold.yahooSymbol).not.toContain('=F')

    const parsed = parseYahooHistoricalCloseBars({
      chart: {
        result: [
          {
            timestamp: [Date.UTC(2025, 0, 2) / 1000, Date.UTC(2025, 0, 3) / 1000],
            indicators: {
              adjclose: [{ adjclose: [21000, 21250] }],
              quote: [{ close: [21000, 21250] }]
            }
          }
        ]
      }
    })
    expect(parsed).toEqual([
      { date: '2025-01-02', close: 21000 },
      { date: '2025-01-03', close: 21250 }
    ])

    // Cross-currency USD benchmark into CNY base fails honestly when historical FX fetch fails (ZERO 1:1 fallback!)
    const noFxClient = createMockSessionClient(async (url) => {
      if (url.includes('CNY%3DX') || url.includes('CNYUSD')) {
        return new Response('Not Found', { status: 404 })
      }
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp: [Date.UTC(2025, 0, 2) / 1000, Date.UTC(2025, 0, 3) / 1000],
                indicators: { quote: [{ close: [20000, 20400] }] }
              }
            ]
          }
        }),
        { status: 200 }
      )
    }, 'MarketQuotePolicy')

    const missingFxRes = await fetchRealDcaHistoricalSeries({
      sessionClient: noFxClient,
      presetId: 'nasdaq100',
      years: 1,
      frequency: 'daily_trading_day',
      baseCurrency: 'CNY',
      nowProvider: () => new Date('2026-12-17T02:00:00Z')
    })
    expect(missingFxRes.ok).toBe(false)
    expect(missingFxRes.dataQuality).toBe('UNAVAILABLE')
    expect(missingFxRes.unavailableReason).toContain('MISSING_HISTORICAL_FX')
    expect(missingFxRes.bars).toHaveLength(0)

    // With real historical FX bars, returns CONFIRMED price + FX bars
    const fullClient = createMockSessionClient(async (url) => {
      if (url.includes('CNY%3DX')) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  timestamp: [Date.UTC(2025, 0, 2) / 1000, Date.UTC(2025, 0, 3) / 1000],
                  indicators: { quote: [{ close: [7.24, 7.26] }] }
                }
              ]
            }
          }),
          { status: 200 }
        )
      }
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp: [Date.UTC(2025, 0, 2) / 1000, Date.UTC(2025, 0, 3) / 1000],
                indicators: { quote: [{ close: [20000, 20400] }] }
              }
            ]
          }
        }),
        { status: 200 }
      )
    }, 'MarketQuotePolicy')

    const okRes = await fetchRealDcaHistoricalSeries({
      sessionClient: fullClient,
      presetId: 'nasdaq100',
      years: 1,
      frequency: 'daily_trading_day',
      baseCurrency: 'CNY',
      nowProvider: () => new Date('2026-12-17T02:00:00Z')
    })
    expect(okRes.ok).toBe(true)
    expect(okRes.dataQuality).toBe('CONFIRMED')
    expect(okRes.bars).toHaveLength(2)
    expect(okRes.fxBars).toHaveLength(2)
    expect(okRes.fxPair).toBe('USD/CNY')
  })

  it('5. P0-01: MarketRadarPublicService marks hot QDII UNAVAILABLE when live quotes or USD/CNY FX are missing (never fake 1.5 NAV or 0% move)', async () => {
    const offlineQuoteClient = createMockSessionClient(async () => {
      throw new Error('OFFLINE')
    }, 'MarketQuotePolicy')
    const svc = new MarketRadarPublicService({
      sessionClient: offlineQuoteClient,
      nowProvider: () => new Date('2026-12-17T02:00:00Z')
    })
    const snap = await svc.getSnapshot({ forceRefresh: true })
    expect(snap.usdCnyFx.rate).toBeNull()
    expect(snap.usdCnyFx.changeBps).toBeNull()
    expect(snap.hotQdiiEstimates.length).toBeGreaterThanOrEqual(20)
    expect(snap.hotQdiiEstimates.every((q) => q.dataQuality === 'UNAVAILABLE')).toBe(true)
    expect(snap.hotQdiiEstimates.every((q) => q.prevOfficialNavScaled === 0)).toBe(true)
  })
})
