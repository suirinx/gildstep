import { describe, expect, it, vi } from 'vitest'
import { PRICE_SCALE, toScaledPrice } from '../../src/shared/engine/money'
import {
  fetchPublicKline,
  parseEastMoneyOtcFundNavResponse,
  parseEastMoneyPublicKlineResponse,
  parseYahooPublicKlineResponse
} from '../../src/main/services/quotes/publicKlineService'
import { QuoteService } from '../../src/main/services/quotes/quoteService'
import type { QuoteHttpResponse, QuoteSessionClient } from '../../src/main/services/quotes/sessionClient'

function makeMockResponse(
  payload: unknown,
  finalUrl = 'https://query1.finance.yahoo.com/test'
): QuoteHttpResponse {
  const jsonText = JSON.stringify(payload)
  const bytes = new TextEncoder().encode(jsonText)
  return {
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    finalUrl,
    bytes,
    text: () => jsonText,
    json: <T = unknown>() => payload as T
  }
}

function makeMockSessionClient(
  handler: (url: string) => Promise<QuoteHttpResponse>
): QuoteSessionClient {
  return {
    fetch: (url: string) => handler(url),
    applyProxyConfig: async () => undefined,
    getProxyConfig: () => ({ mode: 'direct', protocol: 'http', host: '', port: 0 }),
    testProxy: async () => ({ ok: true, latencyMs: 5, message: 'ok' })
  } as unknown as QuoteSessionClient
}

describe('Round 3 Main Services — Single Quote (+ Live FX) & Free Public K-Line Parsers', () => {
  it('1. QuoteService.fetchSingleQuote resolves live price + live FX and NEVER fabricates 1:1 FX when offline', async () => {
    const mockClient = makeMockSessionClient(async () => {
      throw new Error('OFFLINE')
    })

    const mockAdapter = {
      id: 'mock_us',
      supportedMarkets: ['US' as const],
      fetchAssetQuote: async () => ({
        source: 'yahoo_v8',
        market: 'US' as const,
        canonicalSymbol: 'NVDA',
        currency: 'USD' as const,
        priceUnit: 'share' as const,
        priceType: 'spot' as const,
        officialPriceScaled: toScaledPrice('138.45'),
        prevCloseScaled: toScaledPrice('135.00'),
        changeBps: 256,
        observedAt: '2026-12-16T15:00:00Z',
        quoteAt: '2026-12-16T15:00:00Z',
        fetchedAt: '2026-12-16T15:00:01Z',
        navDate: null
      })
    }

    const mockFxOnline = {
      id: 'mock_fx',
      fetchFxRate: async () => ({
        source: 'frankfurter',
        pair: 'USD/CNY',
        rateMicros: 7_245_000,
        quoteAt: '2026-12-16T15:00:00Z',
        fetchedAt: '2026-12-16T15:00:01Z'
      })
    }

    const svcOnline = new QuoteService({
      sessionClient: mockClient,
      adapters: [mockAdapter],
      fxAdapters: [mockFxOnline]
    })
    const onlineRes = await svcOnline.fetchSingleQuote({
      symbol: 'NVDA',
      market: 'US',
      currency: 'USD',
      baseCurrency: 'CNY'
    })
    expect(onlineRes.priceScaled).toBe(toScaledPrice('138.45'))
    expect(onlineRes.fxToBaseMicros).toBe(7_245_000)
    expect(onlineRes.isOfficialBroker).toBe(false)

    // Offline FX adapter -> returns null (NEVER 1_000_000 / 1:1!)
    const svcOfflineFx = new QuoteService({
      sessionClient: mockClient,
      adapters: [mockAdapter],
      fxAdapters: [
        {
          id: 'offline_fx',
          fetchFxRate: async () => null
        }
      ]
    })
    const offlineFxRes = await svcOfflineFx.fetchSingleQuote({
      symbol: 'NVDA',
      market: 'US',
      currency: 'USD',
      baseCurrency: 'CNY'
    })
    expect(offlineFxRes.fxToBaseMicros).toBeNull()
  })

  it('2. parses EastMoney intraday/daily K-lines, Yahoo v8 chart + metadata, and EastMoney OTC NAV cleanly', () => {
    const emParsed = parseEastMoneyPublicKlineResponse(
      {
        data: {
          code: '600519',
          market: 1,
          preKPrice: 1450.0,
          klines: [
            '2026-12-15 14:55,1452.00,1458.50,1460.00,1451.00,12400',
            '2026-12-15 15:00,1458.50,1465.00,1468.00,1457.50,18900'
          ]
        }
      },
      '5m',
      120
    )
    expect(emParsed.bars).toHaveLength(2)
    expect(emParsed.bars[1].dateLabel).toBe('12-15 15:00')
    expect(emParsed.bars[1].close).toBe(1465)
    expect(emParsed.quoteSummary.lastPriceScaled).toBe(1465 * PRICE_SCALE)
    expect(emParsed.quoteSummary.volume).toBe(18900)

    const yahooParsed = parseYahooPublicKlineResponse(
      {
        chart: {
          result: [
            {
              meta: {
                symbol: 'NVDA',
                currency: 'USD',
                gmtoffset: -18000,
                regularMarketPrice: 138.5,
                chartPreviousClose: 135.0,
                regularMarketOpen: 136.2,
                regularMarketDayHigh: 139.4,
                regularMarketDayLow: 135.8,
                regularMarketVolume: 42_100_000,
                fiftyTwoWeekHigh: 152.89,
                fiftyTwoWeekLow: 75.6,
                regularMarketTime: 1765915200
              },
              timestamp: [1765828800, 1765915200],
              indicators: {
                quote: [
                  {
                    open: [133.5, 136.2],
                    high: [135.6, 139.4],
                    low: [132.9, 135.8],
                    close: [135.0, 138.5],
                    volume: [38_000_000, 42_100_000]
                  }
                ]
              }
            }
          ]
        }
      },
      '1d',
      120
    )
    expect(yahooParsed.bars).toHaveLength(2)
    expect(yahooParsed.quoteSummary.lastPriceScaled).toBe(toScaledPrice('138.5'))
    expect(yahooParsed.quoteSummary.week52HighScaled).toBe(toScaledPrice('152.89'))
    expect(yahooParsed.quoteSummary.week52LowScaled).toBe(toScaledPrice('75.6'))
    expect(yahooParsed.quoteSummary.volume).toBe(42_100_000)

    const navParsed = parseEastMoneyOtcFundNavResponse(
      {
        Data: {
          LSJZList: [
            { FSRQ: '2026-12-15', DWJZ: '1.8420' },
            { FSRQ: '2026-12-14', DWJZ: '1.8150' }
          ]
        }
      },
      '1d',
      120
    )
    expect(navParsed.bars).toHaveLength(2)
    expect(navParsed.bars[0].dateLabel).toBe('2026-12-14')
    expect(navParsed.bars[1].close).toBe(1.842)
  })

  it('3. fetchPublicKline routes CN_A -> EastMoney and US -> Yahoo by default (zero broker calls) and falls back cleanly on broker error', async () => {
    const requestedUrls: string[] = []
    const brokerFetcher = vi.fn(async () => {
      throw new Error('BROKER_DISCONNECTED')
    })

    const mockClient = makeMockSessionClient(async (url) => {
      requestedUrls.push(url)
      if (url.includes('push2his.eastmoney.com')) {
        return makeMockResponse(
          {
            data: {
              preKPrice: 3800,
              klines: ['2026-12-15,3810,3845,3855,3805,210000']
            }
          },
          url
        )
      }
      if (url.includes('finance.yahoo.com')) {
        return makeMockResponse(
          {
            chart: {
              result: [
                {
                  meta: {
                    symbol: 'NVDA',
                    currency: 'USD',
                    regularMarketPrice: 138.5,
                    chartPreviousClose: 135.0
                  },
                  timestamp: [1765915200],
                  indicators: {
                    quote: [{ open: [136], high: [139], low: [135.5], close: [138.5], volume: [41000000] }]
                  }
                }
              ]
            }
          },
          url
        )
      }
      throw new Error(`Unexpected URL: ${url}`)
    })

    const cnRes = await fetchPublicKline(
      { symbol: 'CSI300', market: 'CN_A', interval: '1d' },
      { sessionClient: mockClient, usMarketDataSource: 'public', brokerPriceHistoryFetcher: brokerFetcher }
    )
    expect(cnRes.source).toBe('eastmoney_push2')
    expect(cnRes.isOfficialBroker).toBe(false)
    expect(cnRes.bars).toHaveLength(1)
    expect(brokerFetcher).not.toHaveBeenCalled()

    // Opt-in Schwab disconnected -> gracefully falls back to Yahoo public source!
    const usFallbackRes = await fetchPublicKline(
      { symbol: 'NVDA', market: 'US', interval: '1d' },
      { sessionClient: mockClient, usMarketDataSource: 'schwab', brokerPriceHistoryFetcher: brokerFetcher }
    )
    expect(brokerFetcher).toHaveBeenCalledTimes(1)
    expect(usFallbackRes.source).toBe('yahoo_v8')
    expect(usFallbackRes.isOfficialBroker).toBe(false)
    expect(usFallbackRes.bars).toHaveLength(1)
    expect(requestedUrls.some((u) => u.includes('push2his.eastmoney.com'))).toBe(true)
    expect(requestedUrls.some((u) => u.includes('finance.yahoo.com'))).toBe(true)
  })

  it('4. Yahoo parser ignores range-start chartPreviousClose (6mo/1y ago) and avoids mixing prior-day Open with today High/Low', () => {
    // Case A: Same-day bar present — prevClose MUST be bars[last-1].close (1525.00), NOT range-start chartPreviousClose (1255.67)!
    const sameDay = parseYahooPublicKlineResponse(
      {
        chart: {
          result: [
            {
              meta: {
                symbol: '600519.SS',
                currency: 'CNY',
                gmtoffset: 28800,
                regularMarketPrice: 1514.02,
                chartPreviousClose: 1255.67,
                regularMarketDayHigh: 1528.85,
                regularMarketDayLow: 1503.88,
                regularMarketTime: 1797404400
              },
              timestamp: [1797318000, 1797404400],
              indicators: {
                quote: [
                  {
                    open: [1520.0, 1521.11],
                    high: [1530.0, 1528.85],
                    low: [1518.0, 1503.88],
                    close: [1525.0, 1514.02],
                    volume: [25000, 28200]
                  }
                ]
              }
            }
          ]
        }
      },
      '1d',
      120
    )
    expect(sameDay.quoteSummary.prevCloseScaled).toBe(toScaledPrice('1525.00'))
    expect(sameDay.quoteSummary.changePct).toBeCloseTo(-0.72, 1)
    expect(sameDay.quoteSummary.openScaled).toBe(toScaledPrice('1521.11'))

    // Case B: Live intraday quote on a newer trading day than last daily bar, with regularMarketOpen missing:
    // prevClose MUST be bars[last].close (123.62), NOT 1y-ago chartPreviousClose (176.29), and Open MUST NOT exceed High!
    const newerSession = parseYahooPublicKlineResponse(
      {
        chart: {
          result: [
            {
              meta: {
                symbol: 'NVDA',
                currency: 'USD',
                gmtoffset: -18000,
                regularMarketPrice: 119.22,
                chartPreviousClose: 176.29,
                regularMarketDayHigh: 123.57,
                regularMarketDayLow: 119.11,
                regularMarketTime: 1797436800
              },
              timestamp: [1797177600, 1797264000],
              indicators: {
                quote: [
                  {
                    open: [128.0, 127.31],
                    high: [130.0, 129.67],
                    low: [125.0, 123.54],
                    close: [126.5, 123.62],
                    volume: [200_000_000, 213_260_000]
                  }
                ]
              }
            }
          ]
        }
      },
      '1d',
      120
    )
    expect(newerSession.quoteSummary.prevCloseScaled).toBe(toScaledPrice('123.62'))
    expect(newerSession.quoteSummary.changePct).toBeCloseTo(-3.56, 1)
    expect(newerSession.quoteSummary.openScaled).toBeNull()
  })
})
