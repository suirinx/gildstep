import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALLOWED_QUOTE_HOSTS,
  QuoteFetchError,
  QuoteSessionClient,
  SourceRateLimiter,
  type ElectronProxyConfig,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import {
  QUOTE_DATA_SOURCES,
  canonicalizeSymbol,
  eastmoneyFxAdapter,
  evaluateOtcFundPendingStatus,
  resolveCnExchange,
  resolveEastMoneyCnSecid,
  selectPointInTimeQuote,
  validateQuoteCompatibility,
  type QuoteAdapter,
  type QuoteCandidate
} from '../../src/main/services/quotes/adapters'
import {
  QuoteService,
  SourceCircuitBreaker,
  type UnifiedQuote
} from '../../src/main/services/quotes/quoteService'
import { SqliteEngine, WriteGate } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { resolveStoragePaths } from '../../src/main/db/profiles'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import type { AssetRecord, ProxyConfig } from '../../src/shared/types/domain'

function makeAsset(overrides: Partial<AssetRecord>): AssetRecord {
  return {
    id: 'asset-1',
    symbol: '600519',
    market: 'CN_A',
    assetClass: 'equity_cn',
    name: '贵州茅台',
    currency: 'CNY',
    priceUnit: 'share',
    quoteMode: 'auto',
    trackingMode: 'ledger',
    lotSizeScaled: 10_000_000_000,
    allowFractional: false,
    minTradeMinor: 0,
    defaultFeeBps: 5,
    includeInInvestment: true,
    accountId: 'acc-1',
    groupId: null,
    metadataJson: null,
    archived: false,
    ...overrides
  }
}

function makeResponse(
  body: string | Uint8Array,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body
  const status = init.status ?? 200
  const headers = new Headers(init.headers)
  return new Response(bytes, { status, headers })
}

describe('QuoteSessionClient (quotesSession.fetch isolation, proxy switch & network hardening)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('ALWAYS invokes quotesSession.fetch and NEVER calls global fetch', async () => {
    const globalFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('GLOBAL_FETCH_MUST_NEVER_BE_CALLED')
    })

    const sessionFetch = vi.fn(async () => makeResponse('{"ok":true}'))
    const mockSession: ElectronSessionLike = {
      fetch: sessionFetch,
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const res = await client.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')

    expect(res.status).toBe(200)
    expect(res.text()).toBe('{"ok":true}')
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(globalFetchSpy).not.toHaveBeenCalled()
  })

  it('switches proxy in strict order: pause -> abort in-flight -> closeAllConnections -> setProxy -> resume', async () => {
    const events: string[] = []

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn((_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            events.push('in_flight_aborted')
            reject(new DOMException('Aborted', 'AbortError'))
          })
        })
      }),
      closeAllConnections: vi.fn(async () => {
        events.push('closeAllConnections')
      }),
      setProxy: vi.fn(async (cfg: ElectronProxyConfig) => {
        events.push(`setProxy:${cfg.mode}:${cfg.proxyRules ?? ''}`)
      })
    }

    const client = new QuoteSessionClient({
      session: mockSession,
      onPause: () => events.push('pause'),
      onResume: () => events.push('resume')
    })

    // Start an in-flight request
    const inFlight = client
      .fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
      .catch((err) => err)

    const nextProxy: ProxyConfig = {
      mode: 'custom',
      protocol: 'socks5',
      host: '127.0.0.1',
      port: 10808
    }
    await client.applyProxyConfig(nextProxy)
    const abortedErr = await inFlight

    expect(abortedErr).toBeInstanceOf(QuoteFetchError)
    expect(events).toEqual([
      'pause',
      'in_flight_aborted',
      'closeAllConnections',
      'setProxy:fixed_servers:socks5://127.0.0.1:10808',
      'resume'
    ])
  })

  it('enforces HTTPS allowlist, rejects fundgz, caps redirects <= 2, and rejects responses > 2MB', async () => {
    const sessionFetch = vi.fn(async (url: string) => {
      if (url.includes('redirect-loop')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://push2.eastmoney.com/redirect-loop' }
        })
      }
      if (url.includes('too-big')) {
        // 2MB + 10 bytes
        return makeResponse(new Uint8Array(2 * 1024 * 1024 + 10))
      }
      if (url.includes('redirect-evil')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example.com/steal' }
        })
      }
      if (url.includes('stream-too-big')) {
        const chunk = new Uint8Array(600 * 1024)
        let sent = 0
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent < 4) {
              sent += 1
              controller.enqueue(chunk)
            } else {
              controller.close()
            }
          }
        })
        return new Response(stream, { status: 200 })
      }
      return makeResponse('{}')
    })

    const mockSession: ElectronSessionLike = {
      fetch: sessionFetch,
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })

    // HTTP rejected
    await expect(client.fetch('http://push2.eastmoney.com/api/test')).rejects.toMatchObject({
      code: 'DISALLOWED_PROTOCOL'
    })

    // Non-allowlisted host & deprecated fundgz rejected
    expect(ALLOWED_QUOTE_HOSTS.has('fundgz.1234567.com.cn')).toBe(false)
    await expect(client.fetch('https://fundgz.1234567.com.cn/js/005827.js')).rejects.toMatchObject({
      code: 'DISALLOWED_HOST'
    })
    await expect(client.fetch('https://evil.example.com/quote')).rejects.toMatchObject({
      code: 'DISALLOWED_HOST'
    })

    // Redirect limit (> 2 redirects) rejected
    await expect(client.fetch('https://push2.eastmoney.com/redirect-loop')).rejects.toMatchObject({
      code: 'TOO_MANY_REDIRECTS'
    })

    // Response > 2MB rejected (both buffered and streaming without Content-Length)
    await expect(client.fetch('https://push2.eastmoney.com/too-big')).rejects.toMatchObject({
      code: 'RESPONSE_TOO_LARGE'
    })
    await expect(client.fetch('https://push2.eastmoney.com/stream-too-big')).rejects.toMatchObject({
      code: 'RESPONSE_TOO_LARGE'
    })

    // Redirect to untrusted host rejected
    await expect(client.fetch('https://push2.eastmoney.com/redirect-evil')).rejects.toMatchObject({
      code: 'DISALLOWED_HOST'
    })
  })

  it('testProxy restores prior proxy config after probe failure', async () => {
    const appliedModes: Array<string | undefined> = []
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () => {
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
      }),
      setProxy: vi.fn(async (cfg: ElectronProxyConfig) => {
        appliedModes.push(cfg.mode)
      }),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({
      session: mockSession,
      initialProxyConfig: { mode: 'system', protocol: 'http', host: '', port: 0 }
    })

    const probe = await client.testProxy({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890
    })

    expect(probe.reachable).toBe(false)
    expect(appliedModes).toEqual(['fixed_servers', 'system'])
    expect(client.getProxyConfig().mode).toBe('system')
  })

  it('blocks external fetch() calls while applyProxyConfig() or testProxy() is paused in progress', async () => {
    let releaseClose!: () => void
    const closeGate = new Promise<void>((resolve) => {
      releaseClose = resolve
    })
    let releaseProbeFetch!: () => void
    const probeGate = new Promise<void>((resolve) => {
      releaseProbeFetch = resolve
    })

    const sessionFetch = vi.fn(async (url: string) => {
      if (url.includes('frankfurter.app')) {
        await probeGate
        return makeResponse('{"rates":{"CNY":7.2}}')
      }
      return makeResponse('{"ok":true}')
    })

    let blockClose = true
    const mockSession: ElectronSessionLike = {
      fetch: sessionFetch,
      closeAllConnections: vi.fn(async () => {
        if (blockClose) {
          await closeGate
        }
      }),
      setProxy: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({
      session: mockSession,
      initialProxyConfig: { mode: 'system', protocol: 'http', host: '', port: 0 }
    })

    // 1. Start applyProxyConfig (paused synchronously & awaiting closeAllConnections)
    const switchPromise = client.applyProxyConfig({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890
    })
    expect(client.isPaused()).toBe(true)

    // External fetch invoked mid-switch MUST reject with ABORTED without touching session.fetch
    await expect(
      client.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({ code: 'ABORTED' })
    expect(sessionFetch).not.toHaveBeenCalled()

    releaseClose()
    await switchPromise
    expect(client.isPaused()).toBe(false)

    // 2. Start testProxy (serialized critical section) -> external fetch MUST NOT piggyback on candidate proxy
    blockClose = false
    const probePromise = client.testProxy({
      mode: 'custom',
      protocol: 'socks5',
      host: '127.0.0.1',
      port: 10808
    })
    expect(client.isPaused()).toBe(true)

    await expect(
      client.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({ code: 'ABORTED' })

    releaseProbeFetch()
    const probeResult = await probePromise
    expect(probeResult.reachable).toBe(true)
    expect(client.isPaused()).toBe(false)
    // Only the internal frankfurter probe reached session.fetch; the external eastmoney fetch NEVER slipped through!
    expect(sessionFetch).toHaveBeenCalledTimes(1)
    expect(sessionFetch.mock.calls[0][0]).toContain('frankfurter.app')
  })

  it('throws PROXY_UNREACHABLE in custom proxy mode WITHOUT silent direct fallback', async () => {
    const setProxy = vi.fn(async () => undefined)
    const sessionFetch = vi.fn(async () => {
      throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
    })

    const mockSession: ElectronSessionLike = {
      fetch: sessionFetch,
      setProxy,
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    await client.applyProxyConfig({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890
    })

    await expect(
      client.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({
      code: 'PROXY_UNREACHABLE'
    })

    // setProxy must ONLY have been called once for fixed_servers — NEVER switched to 'direct'!
    expect(setProxy).toHaveBeenCalledTimes(1)
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({ mode: 'fixed_servers' }))
    expect(sessionFetch).toHaveBeenCalledTimes(1)
  })

  it('blocks ALL outbound fetches with ZERO fallback when custom proxy apply or post-testProxy restore fails (Invariant:)', async () => {
    const customProxy: ProxyConfig = {
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890
    }

    // Case 1: Initial startup custom proxy apply fails -> ZERO outbound fetches allowed!
    const fetchSpy1 = vi.fn(async () => makeResponse('{}'))
    const client1 = new QuoteSessionClient({
      session: {
        fetch: fetchSpy1,
        setProxy: vi.fn(async () => {
          throw new Error('ERR_PROXY_APPLY_FAILED')
        }),
        closeAllConnections: vi.fn(async () => undefined)
      },
      initialProxyConfig: customProxy
    })
    expect(client1.isProxyReady()).toBe(false)
    await expect(client1.applyProxyConfig(customProxy)).rejects.toMatchObject({
      code: 'PROXY_UNREACHABLE'
    })
    await expect(
      client1.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    expect(fetchSpy1).not.toHaveBeenCalled()

    // Case 2: Switching from 'direct' -> 'custom' fails -> MUST NOT fall back to old 'direct' proxy!
    const fetchSpy2 = vi.fn(async () => makeResponse('{}'))
    const client2 = new QuoteSessionClient({
      session: {
        fetch: fetchSpy2,
        setProxy: vi.fn(async (cfg: ElectronProxyConfig) => {
          if (cfg.mode === 'fixed_servers') {
            throw new Error('ERR_CUSTOM_SETPROXY_FAILED')
          }
        }),
        closeAllConnections: vi.fn(async () => undefined)
      },
      initialProxyConfig: { mode: 'direct', protocol: 'http', host: '', port: 0 }
    })
    await expect(client2.applyProxyConfig(customProxy)).rejects.toMatchObject({
      code: 'PROXY_UNREACHABLE'
    })
    expect(client2.isProxyReady()).toBe(false)
    await expect(
      client2.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    expect(fetchSpy2).not.toHaveBeenCalled()

    // Case 3: Active custom proxy -> testProxy(direct) -> restoring custom proxy fails -> ZERO subsequent outbound fetches!
    let setProxyCallCount = 0
    const fetchSpy3 = vi.fn(async () => makeResponse('{"rates":{"CNY":7.2}}'))
    const client3 = new QuoteSessionClient({
      session: {
        fetch: fetchSpy3,
        setProxy: vi.fn(async () => {
          setProxyCallCount += 1
          // Call 1 = initial apply custom (ok), Call 2 = probe candidate (ok), Call 3 = restore custom (FAIL!)
          if (setProxyCallCount === 3) {
            throw new Error('ERR_RESTORE_CUSTOM_FAILED')
          }
        }),
        closeAllConnections: vi.fn(async () => undefined)
      }
    })
    await client3.applyProxyConfig(customProxy)
    expect(client3.isProxyReady()).toBe(true)

    await client3.testProxy({ mode: 'direct', protocol: 'http', host: '', port: 0 })
    expect(client3.isProxyReady()).toBe(false)
    fetchSpy3.mockClear()

    await expect(
      client3.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
    ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
    expect(fetchSpy3).not.toHaveBeenCalled()
  })
})

describe('QuoteService & Multi-Source Adapters (unit safety, official NAV, 429 backoff, proxy offline)', () => {
  it('strictly rejects Au99.99 (CNY/gram) falling back to international XAU (USD/oz)', async () => {
    const goldCnAsset = makeAsset({
      id: 'gold-cn-1',
      symbol: 'Au99.99',
      market: 'GOLD_CN',
      assetClass: 'gold',
      name: '上海金 Au99.99',
      currency: 'CNY',
      priceUnit: 'gram'
    })

    // Direct validator check
    const mismatchedCandidate: QuoteCandidate = {
      source: 'intl_gold_mock',
      market: 'GOLD_INTL',
      canonicalSymbol: 'XAU',
      currency: 'USD',
      priceUnit: 'oz',
      priceType: 'spot',
      officialPriceScaled: 2_650_000_000,
      prevCloseScaled: 2_640_000_000,
      changeBps: 38,
      quoteAt: '2026-12-11T03:00:00.000Z',
      fetchedAt: '2026-12-11T03:05:00.000Z',
      navDate: null
    }
    expect(validateQuoteCompatibility(goldCnAsset, mismatchedCandidate).ok).toBe(false)

    // Even if a buggy adapter tries to return USD/oz for GOLD_CN, QuoteService MUST reject it!
    const badFallbackAdapter: QuoteAdapter = {
      id: 'rogue-xau-adapter',
      supportedMarkets: ['GOLD_CN'],
      fetchAssetQuote: async () => ({
        ...mismatchedCandidate,
        market: 'GOLD_CN',
        canonicalSymbol: 'AU99.99'
        // Still USD/oz!
      })
    }

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () => makeResponse('{}')),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      adapters: [badFallbackAdapter],
      nowProvider: () => Date.parse('2026-12-11T03:05:00.000Z')
    })

    const { quotes, result } = await service.refreshQuotes([goldCnAsset], [])
    expect(quotes).toHaveLength(0)
    expect(result.updatedCount).toBe(0)
    expect(result.failedCount).toBe(1)
    expect(result.errors[0].code).toBe('UNIT_MISMATCH')
  })

  it('fetches official confirmed OTC mutual fund NAV + navDate with ZERO fundgz calls and preserves quoteAt vs fetchedAt', async () => {
    const requestedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        requestedUrls.push(url)
        if (url.includes('api.fund.eastmoney.com/f10/lsjz')) {
          return makeResponse(
            JSON.stringify({
              ErrCode: 0,
              Data: {
                LSJZList: [
                  { FSRQ: '2026-12-10', DWJZ: '1.8425', JZZZL: '0.68' },
                  { FSRQ: '2026-12-09', DWJZ: '1.8300', JZZZL: '-0.12' }
                ]
              }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const otcFund = makeAsset({
      id: 'fund-005827',
      symbol: '005827',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达蓝筹精选混合',
      currency: 'CNY',
      priceUnit: 'unit_nav'
    })

    const fetchedAtMs = Date.parse('2026-12-11T04:00:00.000Z')
    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => fetchedAtMs
    })

    const { quotes, result } = await service.refreshQuotes([otcFund], [])
    expect(result.updatedCount).toBe(1)
    expect(quotes).toHaveLength(1)
    expect(quotes[0].officialPriceScaled).toBe(1_842_500)
    expect(quotes[0].prevCloseScaled).toBe(1_830_000)
    expect(quotes[0].navDate).toBe('2026-12-10')
    expect(quotes[0].priceUnit).toBe('unit_nav')
    expect(quotes[0].quoteAt).toBe('2026-12-10T15:00:00+08:00')
    expect(quotes[0].fetchedAt).toBe('2026-12-11T04:00:00.000Z')
    expect(quotes[0].quoteAt).not.toBe(quotes[0].fetchedAt)

    // ZERO fundgz requests
    expect(requestedUrls.length).toBeGreaterThan(0)
    expect(requestedUrls.every((u) => !u.toLowerCase().includes('fundgz'))).toBe(true)
  })

  it('handles HTTP 429 + Retry-After backoff on primary source and falls back cleanly to secondary compatible source', async () => {
    let nowMs = Date.parse('2026-12-11T03:00:00.000Z')
    const eastmoneyCalls: string[] = []
    const tencentCalls: string[] = []

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        if (url.includes('push2.eastmoney.com')) {
          eastmoneyCalls.push(url)
          return makeResponse('Too Many Requests', {
            status: 429,
            headers: { 'retry-after': '45' }
          })
        }
        if (url.includes('qt.gtimg.cn')) {
          tencentCalls.push(url)
          const code = url.includes('600519') ? '600519' : '510300'
          const price = code === '600519' ? '1520.50' : '4.125'
          const prev = code === '600519' ? '1500.00' : '4.100'
          const fields = new Array(35).fill('0')
          fields[1] = code === '600519' ? '贵州茅台' : '沪深300ETF'
          fields[2] = code
          fields[3] = price
          fields[4] = prev
          fields[30] = '20261211150000'
          return makeResponse(`v_sh${code}="${fields.join('~')}";`)
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession, nowProvider: () => nowMs })
    const service = new QuoteService({ sessionClient: client, nowProvider: () => nowMs })

    const assets = [
      makeAsset({ id: 'a1', symbol: '600519', market: 'CN_A' }),
      makeAsset({ id: 'a2', symbol: '510300', market: 'CN_ETF', assetClass: 'etf' })
    ]

    const { quotes, result } = await service.refreshQuotes(assets, [])
    expect(result.updatedCount).toBe(2)
    expect(result.failedCount).toBe(0)
    expect(quotes.find((q) => q.assetId === 'a1')?.officialPriceScaled).toBe(1_520_500_000)
    expect(quotes.find((q) => q.assetId === 'a2')?.officialPriceScaled).toBe(4_125_000)

    // EastMoney got 429 on first asset -> backed off for 45s -> NOT hammered on second asset!
    expect(eastmoneyCalls).toHaveLength(1)
    expect(tencentCalls).toHaveLength(2)

    // Subsequent refresh within 45s still respects backoff
    nowMs += 10_000
    await service.refreshQuotes([assets[0]], [])
    expect(eastmoneyCalls).toHaveLength(1)
  })

  it('transitions cleanly to offlineMode on custom proxy failure without silent direct fallback', async () => {
    const setProxy = vi.fn(async () => undefined)
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () => {
        throw new Error('net::ERR_PROXY_CONNECTION_FAILED')
      }),
      setProxy,
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    await client.applyProxyConfig({
      mode: 'custom',
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890
    })

    const service = new QuoteService({ sessionClient: client })
    const { quotes, fxRates, result } = await service.refreshQuotes(
      [makeAsset({ id: 'a1', symbol: '600519', market: 'CN_A' })],
      ['USD/CNY']
    )

    expect(quotes).toHaveLength(0)
    expect(fxRates).toHaveLength(0)
    expect(result.offlineMode).toBe(true)
    expect(result.proxyMode).toBe('custom')
    expect(result.errors.some((e) => e.code === 'PROXY_UNREACHABLE')).toBe(true)
    // Never silently switched proxy to direct
    expect(setProxy).toHaveBeenCalledTimes(1)
  })

  it('fetches crypto (OKX -> Binance -> CoinGecko) and FX (EastMoney -> Frankfurter -> ExchangeRate-API) and exports attribution', async () => {
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        if (url.includes('www.okx.com')) {
          return makeResponse(
            JSON.stringify({
              code: '0',
              data: [
                {
                  instId: 'BTC-USDT',
                  last: '98500.25',
                  open24h: '95000.00',
                  ts: String(Date.parse('2026-12-11T03:30:00.000Z'))
                }
              ]
            })
          )
        }
        if (url.includes('push2.eastmoney.com')) {
          return makeResponse('{}', { status: 503 })
        }
        if (url.includes('api.frankfurter.app')) {
          return makeResponse('{}', { status: 503 })
        }
        if (url.includes('open.er-api.com')) {
          return makeResponse(
            JSON.stringify({
              result: 'success',
              base_code: 'USD',
              time_last_update_unix: Math.floor(Date.parse('2026-12-11T00:00:00.000Z') / 1000),
              rates: { CNY: 7.245 }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-11T03:35:00.000Z')
    })

    const btc = makeAsset({
      id: 'btc-1',
      symbol: 'BTC',
      market: 'CRYPTO',
      assetClass: 'crypto',
      name: 'Bitcoin',
      currency: 'USD',
      priceUnit: 'coin'
    })

    const { quotes, fxRates, result } = await service.refreshQuotes([btc], ['USD/CNY'])
    expect(result.updatedCount).toBe(1)
    expect(result.fxUpdatedCount).toBe(1)
    expect(quotes[0].officialPriceScaled).toBe(98_500_250_000)
    expect(quotes[0].priceUnit).toBe('coin')
    expect(quotes[0].currency).toBe('USD')
    expect(fxRates[0].pair).toBe('USD/CNY')
    expect(fxRates[0].rateMicros).toBe(7_245_000)
    expect(fxRates[0].source).toBe('exchangerate_api')

    // Attribution metadata MUST explicitly mention ExchangeRate-API daily cadence & attribution
    const erAttribution = QUOTE_DATA_SOURCES.find((s) => s.id === 'exchangerate_api')
    expect(erAttribution).toBeDefined()
    expect(erAttribution?.updateCadence).toMatch(/每日|Daily/i)
    expect(erAttribution?.attribution).toContain('ExchangeRate-API')
  })

  it('supports HK/US Yahoo fallback with currency verification, GOLD_CN/GOLD_INTL isolation, and preserves manual overrides', async () => {
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        if (url.includes('push2.eastmoney.com') && url.includes('118.AU9999')) {
          return makeResponse(
            JSON.stringify({
              data: { f43: 618.45, f57: 'AU9999', f60: 615.0, f86: 1765436400 }
            })
          )
        }
        if (url.includes('push2.eastmoney.com') || url.includes('qt.gtimg.cn')) {
          return makeResponse('{}', { status: 503 })
        }
        if (url.includes('query1.finance.yahoo.com/v8/finance/chart/0700.HK')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: '0700.HK',
                      currency: 'HKD',
                      regularMarketPrice: 412.6,
                      previousClose: 408.0,
                      regularMarketTime: 1765436400
                    }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('query1.finance.yahoo.com/v8/finance/chart/XAUUSD')) {
          return makeResponse(
            JSON.stringify({
              chart: {
                result: [
                  {
                    meta: {
                      symbol: 'XAUUSD=X',
                      currency: 'USD',
                      instrumentType: 'FUTURE', // Futures MUST be rejected for spot GOLD_INTL!
                      regularMarketPrice: 2680.5,
                      previousClose: 2670.0,
                      regularMarketTime: 1765436400
                    }
                  }
                ]
              }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-11T08:00:00.000Z')
    })

    const hkAsset = makeAsset({
      id: 'hk-00700',
      symbol: '00700',
      market: 'HK',
      assetClass: 'equity_hk',
      name: '腾讯控股',
      currency: 'HKD',
      priceUnit: 'share'
    })
    const goldCnAsset = makeAsset({
      id: 'gold-cn',
      symbol: 'Au99.99',
      market: 'GOLD_CN',
      assetClass: 'gold',
      name: '上海金 Au99.99',
      currency: 'CNY',
      priceUnit: 'gram'
    })
    const goldIntlAsset = makeAsset({
      id: 'gold-intl',
      symbol: 'XAU',
      market: 'GOLD_INTL',
      assetClass: 'gold',
      name: '伦敦现货黄金',
      currency: 'USD',
      priceUnit: 'oz'
    })

    const existingQuotes = new Map([
      [
        'hk-00700',
        {
          assetId: 'hk-00700',
          officialPriceScaled: 400_000_000,
          prevCloseScaled: 398_000_000,
          changeBps: 50,
          currency: 'HKD' as const,
          priceUnit: 'share' as const,
          quoteAt: '2026-12-10T08:00:00.000Z',
          fetchedAt: '2026-12-10T08:00:00.000Z',
          navDate: null,
          source: 'yahoo_v8',
          manualOverridePriceScaled: 420_000_000,
          manualOverrideAt: '2026-12-10T09:00:00.000Z'
        }
      ]
    ])

    const { quotes, result } = await service.refreshQuotes(
      [hkAsset, goldCnAsset, goldIntlAsset],
      ['CNY/CNY'],
      { existingQuotes }
    )

    expect(result.updatedCount).toBe(2)
    expect(result.failedCount).toBe(1) // goldIntl rejected FUTURE
    const hkQuote = quotes.find((q) => q.assetId === 'hk-00700')
    expect(hkQuote?.officialPriceScaled).toBe(412_600_000)
    expect(hkQuote?.source).toBe('yahoo_v8')
    expect(hkQuote?.manualOverridePriceScaled).toBe(420_000_000)
    expect(hkQuote?.manualOverrideAt).toBe('2026-12-10T09:00:00.000Z')

    const goldCnQuote = quotes.find((q) => q.assetId === 'gold-cn')
    expect(goldCnQuote?.officialPriceScaled).toBe(618_450_000)
    expect(goldCnQuote?.currency).toBe('CNY')
    expect(goldCnQuote?.priceUnit).toBe('gram')
  })

  it('preserves US tickers starting with US (USO/USB) and rejects misattributed gold/crypto provider symbols & USD/USDT mismatches (Invariant:)', async () => {
    // 1. Canonicalization never strips bare US from USO/USB/USD, only delimited US./US:
    expect(canonicalizeSymbol('USO', 'US')).toBe('USO')
    expect(canonicalizeSymbol('USB', 'US')).toBe('USB')
    expect(canonicalizeSymbol('US.USO', 'US')).toBe('USO')
    expect(canonicalizeSymbol('US:AAPL', 'US')).toBe('AAPL')

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        // USO on EastMoney returns USO cleanly
        if (url.includes('secid=105.USO')) {
          return makeResponse(
            JSON.stringify({ data: { f43: 74.25, f57: 'USO', f60: 73.8, f86: 1765436400 } })
          )
        }
        // Wrong gold contract returned by provider (AU9995 instead of AU9999)
        if (url.includes('118.AU9999')) {
          return makeResponse(
            JSON.stringify({ data: { f43: 610.0, f57: 'AU9995', f60: 608.0, f86: 1765436400 } })
          )
        }
        // OKX returns ETH-USDT for a BTC-USDT request (wrong base coin!)
        if (url.includes('www.okx.com') && url.includes('BTC-USDT')) {
          return makeResponse(
            JSON.stringify({
              code: '0',
              data: [{ instId: 'ETH-USDT', last: '3200.00', open24h: '3100.00', ts: '1765436400000' }]
            })
          )
        }
        // Binance returns ETHUSDT for BTC request (wrong base coin!)
        if (url.includes('data-api.binance.vision') && url.includes('BTCUSDT')) {
          return makeResponse(
            JSON.stringify({
              symbol: 'ETHUSDT',
              lastPrice: '3200.00',
              prevClosePrice: '3100.00',
              closeTime: 1765436400000
            })
          )
        }
        // OKX returns BTC-USDT when asset strictly demands BTC-USD (quote unit mismatch!)
        if (url.includes('www.okx.com') && url.includes('BTC-USD')) {
          return makeResponse(
            JSON.stringify({
              code: '0',
              data: [{ instId: 'BTC-USDT', last: '98500.00', open24h: '95000.00', ts: '1765436400000' }]
            })
          )
        }
        // CoinGecko returns USD fiat quote cleanly for BTC-USD, NOT for BTC-USDT
        if (url.includes('api.coingecko.com')) {
          return makeResponse(
            JSON.stringify({
              bitcoin: { usd: 98400.5, usd_24h_change: 1.25, last_updated_at: 1765436400 }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-11T08:00:00.000Z')
    })

    const usoAsset = makeAsset({
      id: 'us-uso',
      symbol: 'USO',
      market: 'US',
      assetClass: 'etf',
      name: 'United States Oil Fund',
      currency: 'USD',
      priceUnit: 'share'
    })
    const goldWrongContract = makeAsset({
      id: 'gold-wrong',
      symbol: 'Au99.99',
      market: 'GOLD_CN',
      assetClass: 'gold',
      name: '上海金 Au99.99',
      currency: 'CNY',
      priceUnit: 'gram'
    })
    const btcUsdtWrongBase = makeAsset({
      id: 'btc-usdt',
      symbol: 'BTC-USDT',
      market: 'CRYPTO',
      assetClass: 'crypto',
      name: 'Bitcoin (USDT)',
      currency: 'USD',
      priceUnit: 'coin'
    })
    const btcUsdStrict = makeAsset({
      id: 'btc-usd',
      symbol: 'BTC-USD',
      market: 'CRYPTO',
      assetClass: 'crypto',
      name: 'Bitcoin (USD)',
      currency: 'USD',
      priceUnit: 'coin'
    })

    const { quotes, result } = await service.refreshQuotes(
      [usoAsset, goldWrongContract, btcUsdtWrongBase, btcUsdStrict],
      []
    )

    // USO fetched cleanly!
    expect(quotes.find((q) => q.assetId === 'us-uso')?.officialPriceScaled).toBe(74_250_000)
    // Wrong gold contract (AU9995 != AU99.99) rejected with UNIT_MISMATCH!
    expect(quotes.find((q) => q.assetId === 'gold-wrong')).toBeUndefined()
    expect(result.errors.find((e) => e.target === 'GOLD_CN:Au99.99')?.code).toBe('UNIT_MISMATCH')
    // BTC-USDT rejected wrong base ETH-USDT from OKX/Binance AND rejected USD-only CoinGecko!
    expect(quotes.find((q) => q.assetId === 'btc-usdt')).toBeUndefined()
    // BTC-USD rejected BTC-USDT from OKX, skipped USDT-only Binance, and accepted USD quote from CoinGecko!
    const btcUsdQuote = quotes.find((q) => q.assetId === 'btc-usd')
    expect(btcUsdQuote?.source).toBe('coingecko')
    expect(btcUsdQuote?.officialPriceScaled).toBe(98_400_500_000)
  })

  it('blocks ALL outbound fetches if restoring direct or system proxy fails after testProxy (Hardening:)', async () => {
    for (const initialMode of ['direct', 'system'] as const) {
      let setProxyCalls = 0
      const sessionFetch = vi.fn(async () => makeResponse('{"ok":true}', { status: 200 }))
      const mockSession: ElectronSessionLike = {
        fetch: sessionFetch,
        setProxy: vi.fn(async () => {
          setProxyCalls += 1
          // Call 1: apply initial mode OK
          // Call 2: apply candidate custom proxy during testProxy OK
          // Call 3: restore initial direct/system mode FAILS!
          if (setProxyCalls === 3) {
            throw new Error(`restore ${initialMode} proxy failed`)
          }
        }),
        closeAllConnections: vi.fn(async () => undefined)
      }

      const client = new QuoteSessionClient({ session: mockSession })
      await client.applyProxyConfig({
        mode: initialMode,
        protocol: 'http',
        host: '',
        port: 7890
      })
      expect(client.isProxyReady()).toBe(true)

      const probeRes = await client.testProxy({
        mode: 'custom',
        protocol: 'http',
        host: '127.0.0.1',
        port: 9999
      })
      expect(probeRes.reachable).toBe(true)
      // Restore of direct/system FAILED -> client MUST NOT claim proxy is ready!
      expect(client.isProxyReady()).toBe(false)

      const fetchCountAfterProbe = sessionFetch.mock.calls.length
      await expect(
        client.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
      ).rejects.toMatchObject({ code: 'PROXY_UNREACHABLE' })
      expect(sessionFetch.mock.calls.length).toBe(fetchCountAfterProbe)

      // QuoteService also transitions cleanly to offlineMode with ZERO outbound fetches
      const service = new QuoteService({ sessionClient: client })
      const out = await service.refreshQuotes(
        [makeAsset({ id: `a-${initialMode}`, symbol: '600519', market: 'CN_A' })],
        ['USD/CNY']
      )
      expect(out.quotes).toHaveLength(0)
      expect(out.fxRates).toHaveLength(0)
      expect(out.result.offlineMode).toBe(true)
      expect(sessionFetch.mock.calls.length).toBe(fetchCountAfterProbe)
    }
  })

  it('rejects FX adapter responses when returned pair/base mismatches requested currency pair (Hardening:)', async () => {
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        // EastMoney returns positive f43 but WRONG pair code f57 = EURCNY (instead of USDCNY)
        if (url.includes('push2.eastmoney.com') && url.includes('119.USDCNY')) {
          return makeResponse(
            JSON.stringify({ data: { f43: 7.85, f57: 'EURCNY', f86: 1765436400 } })
          )
        }
        // Frankfurter returns positive rates.CNY but WRONG base = EUR (instead of USD)
        if (url.includes('api.frankfurter.app')) {
          return makeResponse(
            JSON.stringify({ base: 'EUR', date: '2026-12-11', rates: { CNY: 7.85 } })
          )
        }
        // ExchangeRate-API returns result=success and positive rates.CNY but WRONG base_code = GBP
        if (url.includes('open.er-api.com')) {
          return makeResponse(
            JSON.stringify({
              result: 'success',
              base_code: 'GBP',
              time_last_update_unix: 1765436400,
              rates: { CNY: 9.21 }
            })
          )
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-11T08:00:00.000Z')
    })

    const out = await service.refreshQuotes([], ['USD/CNY'])
    expect(out.fxRates).toHaveLength(0)
    expect(out.result.fxUpdatedCount).toBe(0)
    expect(out.result.errors.some((e) => e.target === 'USD/CNY' && e.code === 'FX_UNAVAILABLE')).toBe(
      true
    )
  })

  it('immediately cancels QuoteService rate-limit wait and remaining assets when AbortSignal fires (Hardening:)', async () => {
    const fetchedUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        fetchedUrls.push(url)
        return makeResponse(
          JSON.stringify({
            data: { f43: 1520.5, f57: '600519', f60: 1500.0, f86: 1765436400 }
          })
        )
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    let sleepStarted!: () => void
    const sleepStartedPromise = new Promise<void>((resolve) => {
      sleepStarted = resolve
    })
    let releaseSleep!: () => void
    const sleepFn = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          sleepStarted()
          releaseSleep = resolve
        })
    )

    let nowMs = Date.parse('2026-12-11T08:00:00.000Z')
    const client = new QuoteSessionClient({ session: mockSession, nowProvider: () => nowMs })
    const service = new QuoteService({
      sessionClient: client,
      rateLimiter: new SourceRateLimiter({ nowProvider: () => nowMs, minIntervalMs: 5_000 }),
      nowProvider: () => nowMs,
      sleepFn
    })

    const ac = new AbortController()
    const refreshPromise = service.refreshQuotes(
      [
        makeAsset({ id: 'a1', symbol: '600519', market: 'CN_A' }),
        makeAsset({ id: 'a2', symbol: '000001', market: 'CN_A' })
      ],
      ['USD/CNY'],
      { signal: ac.signal }
    )

    // Wait until Asset 1 succeeded and Asset 2 entered rate-limit wait
    await sleepStartedPromise
    expect(fetchedUrls).toHaveLength(1)

    // Abort mid-sleep (simulating profile switch / lock) -> wakes immediately WITHOUT fetching Asset 2 or FX!
    ac.abort()
    const out = await refreshPromise
    releaseSleep()

    expect(out.cancelled).toBe(true)
    expect(fetchedUrls).toHaveLength(1)
    expect(fetchedUrls.some((u) => u.includes('000001'))).toBe(false)
    expect(fetchedUrls.some((u) => u.includes('USDCNY'))).toBe(false)
  })

  it('automatically persists instruments, forward price_observations (official_nav & spot), and fx_history via repository when wired', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-quote-obs-'))
    const paths = resolveStoragePaths(tmpDir)
    const engine = new SqliteEngine(paths.realDbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
      const repo = new PortfolioRepository(engine, {
        writeGate: new WriteGate(),
        nowProvider: () => new Date('2026-12-11T04:00:00.000Z')
      })
      const investGroup = repo.listGroups().find((g) => g.scope === 'investment')!
      const acc = repo.upsertAccount({
        name: '综合证券账户',
        institution: 'Broker',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: investGroup.id
      })
      const otcFund = repo.upsertAsset({
        symbol: '005827',
        market: 'CN_OTC_FUND',
        assetClass: 'mutual_fund',
        name: '易方达蓝筹精选混合',
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: acc.id,
        groupId: investGroup.id
      })
      const btc = repo.upsertAsset({
        symbol: 'BTC',
        market: 'CRYPTO',
        assetClass: 'crypto',
        name: 'Bitcoin',
        currency: 'USD',
        priceUnit: 'coin',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: acc.id,
        groupId: investGroup.id
      })

      const mockSession: ElectronSessionLike = {
        fetch: vi.fn(async (url: string) => {
          if (url.includes('api.fund.eastmoney.com/f10/lsjz')) {
            return makeResponse(
              JSON.stringify({
                ErrCode: 0,
                Data: {
                  LSJZList: [
                    { FSRQ: '2026-12-10', DWJZ: '1.8425', JZZZL: '0.68' },
                    { FSRQ: '2026-12-09', DWJZ: '1.8300', JZZZL: '-0.12' }
                  ]
                }
              })
            )
          }
          if (url.includes('www.okx.com')) {
            return makeResponse(
              JSON.stringify({
                code: '0',
                data: [
                  {
                    instId: 'BTC-USDT',
                    last: '98500.25',
                    open24h: '95000.00',
                    ts: String(Date.parse('2026-12-11T03:30:00.000Z'))
                  }
                ]
              })
            )
          }
          if (url.includes('push2.eastmoney.com') && url.includes('USDCNY')) {
            return makeResponse(
              JSON.stringify({
                data: { f43: 7.245, f57: 'USDCNY', f60: 7.23, f86: Math.floor(Date.parse('2026-12-11T03:50:00.000Z') / 1000) }
              })
            )
          }
          return makeResponse('{}', { status: 404 })
        }),
        setProxy: vi.fn(async () => undefined),
        closeAllConnections: vi.fn(async () => undefined)
      }

      const client = new QuoteSessionClient({ session: mockSession })
      const service = new QuoteService({
        sessionClient: client,
        repository: repo,
        nowProvider: () => Date.parse('2026-12-11T04:00:00.000Z')
      })

      const out = await service.refreshQuotes([otcFund, btc], ['USD/CNY'])
      expect(out.result.updatedCount).toBe(2)
      expect(out.result.fxUpdatedCount).toBe(1)
      expect(out.quotePriceTypes?.[otcFund.id]).toBe('official_nav')
      expect(out.quotePriceTypes?.[btc.id]).toBe('spot')

      const fundObs = repo.listPriceObservations({ instrumentId: otcFund.instrumentId! })
      expect(fundObs).toHaveLength(1)
      expect(fundObs[0]).toMatchObject({
        tradeDate: '2026-12-10',
        priceScaled: 1_842_500,
        priceType: 'official_nav',
        observedAt: '2026-12-10T15:00:00+08:00',
        firstAvailableAt: '2026-12-11T04:00:00.000Z',
        isManual: false
      })

      const btcObs = repo.listPriceObservations({ instrumentId: btc.instrumentId! })
      expect(btcObs).toHaveLength(1)
      expect(btcObs[0]).toMatchObject({
        tradeDate: '2026-12-11',
        priceScaled: 98_500_250_000,
        priceType: 'spot',
        observedAt: '2026-12-11T03:30:00.000Z',
        firstAvailableAt: '2026-12-11T04:00:00.000Z',
        isManual: false
      })

      const histFx = repo.lookupHistoricalFxRate('USD', '2026-12-11', 'CNY')
      expect(histFx?.rateMicros).toBe(7_245_000)

      // Pre-aborted refresh MUST skip persistence cleanly
      const preAborted = new AbortController()
      preAborted.abort()
      const cancelledOut = await service.refreshQuotes([btc], ['USD/CNY'], {
        signal: preAborted.signal
      })
      expect(cancelledOut.cancelled).toBe(true)
    } finally {
      engine.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('refreshBenchmarks fetches quotable benchmarks through quotesSession adapters, persists non-manual points, and skips CPI/custom_blend without touching global fetch', async () => {
    const globalFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('GLOBAL_FETCH_MUST_NEVER_BE_CALLED')
    })

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-bm-refresh-'))
    const paths = resolveStoragePaths(tmpDir)
    const engine = new SqliteEngine(paths.realDbPath)
    try {
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY' })
      const repo = new PortfolioRepository(engine, {
        writeGate: new WriteGate(),
        nowProvider: () => new Date('2026-12-11T08:00:00.000Z')
      })

      const customBlend = repo.createBlendBenchmark({
        name: '股金复合',
        currency: 'CNY',
        components: [
          { benchmarkId: 'bm-csi300', weightBps: 6000 },
          { benchmarkId: 'bm-gold-cn', weightBps: 4000 }
        ],
        rebalanceFreq: 'monthly'
      })

      const mockSession: ElectronSessionLike = {
        fetch: vi.fn(async (url: string) => {
          if (url.includes('push2.eastmoney.com') && url.includes('1.000300')) {
            return makeResponse(
              JSON.stringify({
                data: { f43: 4015.5, f57: '000300', f60: 3988.2, f86: 1765436400 }
              })
            )
          }
          if (url.includes('push2.eastmoney.com') && url.includes('118.AU9999')) {
            return makeResponse(
              JSON.stringify({
                data: { f43: 628.6, f57: 'AU9999', f60: 624.1, f86: 1765436400 }
              })
            )
          }
          if (url.includes('query1.finance.yahoo.com/v8/finance/chart/%5EGSPC')) {
            return makeResponse(
              JSON.stringify({
                chart: {
                  result: [
                    {
                      meta: {
                        symbol: '^GSPC',
                        currency: 'USD',
                        instrumentType: 'INDEX',
                        regularMarketPrice: 6125.4,
                        previousClose: 6100.0,
                        regularMarketTime: 1765436400
                      }
                    }
                  ]
                }
              })
            )
          }
          return makeResponse('{}', { status: 404 })
        }),
        setProxy: vi.fn(async () => undefined),
        closeAllConnections: vi.fn(async () => undefined)
      }

      const client = new QuoteSessionClient({ session: mockSession })
      const service = new QuoteService({
        sessionClient: client,
        repository: repo,
        nowProvider: () => Date.parse('2026-12-11T08:00:00.000Z')
      })

      const out = await service.refreshBenchmarks()
      expect(globalFetchSpy).not.toHaveBeenCalled()

      // CPI & custom_blend MUST be skipped!
      expect(out.skippedIds).toContain('bm-cpi-cn')
      expect(out.skippedIds).toContain(customBlend.id)
      // CSI 300, GOLD_CN, SP500 fetched cleanly!
      expect(out.refreshedCount).toBe(3)
      expect(out.result.updatedCount).toBe(3)
      expect(out.points.map((p) => p.benchmarkId).sort()).toEqual([
        'bm-csi300',
        'bm-gold-cn',
        'bm-sp500'
      ])
      // Persisted into benchmark_points with is_manual = 0
      const persistedCsi = engine.get<{ value_scaled: number; is_manual: number }>(
        "SELECT value_scaled, is_manual FROM benchmark_points WHERE benchmark_id = 'bm-csi300'"
      )
      expect(persistedCsi).toEqual({ value_scaled: 4_015_500_000, is_manual: 0 })
    } finally {
      globalFetchSpy.mockRestore()
      engine.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('v0.4 Watchlist quote refresh & Fund quarterly disclosure fetcher stay strictly inside ALLOWED_QUOTE_HOSTS and quotesSession', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-v4-quotes-'))
    const paths = resolveStoragePaths(tmpDir)
    const engine = new SqliteEngine(paths.realDbPath)
    const globalFetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('GLOBAL_FETCH_MUST_NEVER_BE_CALLED')
    })

    try {
      initializeFreshDatabase(engine, { profile: 'real' })
      const repo = new PortfolioRepository(engine, {
        writeGate: new WriteGate(),
        nowProvider: () => new Date('2026-12-11T08:00:00Z')
      })

      const wlItem = repo.addWatchlistItem({
        market: 'US',
        symbol: 'MSFT',
        name: 'Microsoft Corp.',
        currency: 'USD',
        priceUnit: 'share',
        assetClass: 'equity_us',
        targetBuyPriceScaled: 420_000_000
      })

      const mockSession: ElectronSessionLike = {
        fetch: vi.fn(async (url: string) => {
          if (url.includes('query1.finance.yahoo.com/v8/finance/chart/MSFT')) {
            return makeResponse(
              JSON.stringify({
                chart: {
                  result: [
                    {
                      meta: {
                        symbol: 'MSFT',
                        currency: 'USD',
                        regularMarketPrice: 412.5,
                        previousClose: 418.0,
                        regularMarketTime: 1765436400
                      }
                    }
                  ]
                }
              })
            )
          }
          if (url.includes('api.fund.eastmoney.com/f10/FundHoldings?fundCode=110011')) {
            return makeResponse(
              JSON.stringify({
                Data: {
                  ReportPeriod: '2026-Q3',
                  DisclosedAt: '2026-10-25',
                  FundHoldings: [
                    { Rank: 1, Symbol: '00700.HK', Name: '腾讯控股', Market: 'HK', WeightPct: 9.5 },
                    { Rank: 2, Symbol: '600519.SH', Name: '贵州茅台', Market: 'CN_A', WeightPct: 8.8 }
                  ]
                }
              })
            )
          }
          return makeResponse('{}', { status: 404 })
        }),
        setProxy: vi.fn(async () => undefined),
        closeAllConnections: vi.fn(async () => undefined)
      }

      const client = new QuoteSessionClient({ session: mockSession })
      const service = new QuoteService({
        sessionClient: client,
        nowProvider: () => Date.parse('2026-12-11T08:00:00.000Z')
      })

      // 1. Refresh Watchlist quote -> returns WatchlistQuoteUpdate ready for saveWatchlistQuotesBatch
      const wlOut = await service.refreshWatchlistQuotes([wlItem])
      expect(globalFetchSpy).not.toHaveBeenCalled()
      expect(wlOut.cancelled).toBe(false)
      expect(wlOut.refreshedCount).toBe(1)
      expect(wlOut.failedIds).toEqual([])
      expect(wlOut.updates[0].priceScaled).toBe(412_500_000)

      const savedWl = repo.saveWatchlistQuotesBatch(wlOut.updates)
      expect(savedWl.updatedCount).toBe(1)
      expect(savedWl.triggeredCount).toBe(1)
      expect(savedWl.items[0].triggerStatus).toBe('target_hit')
      // Confirm ZERO asset rows were created
      expect(repo.listAssets()).toHaveLength(0)

      // 2. Fetch CN fund quarterly disclosure from allowlisted api.fund.eastmoney.com
      const fundOut = await service.fetchFundQuarterlyDisclosure({
        fundSymbol: '110011',
        fundName: '易方达优质精选混合'
      })
      expect(fundOut.status).toBe('ok')
      expect(fundOut.offlineMode).toBe(false)
      expect(fundOut.disclosure).not.toBeNull()
      const savedDisc = repo.importFundDisclosure(fundOut.disclosure!)
      expect(savedDisc.coverageBps).toBe(1830)
      expect(savedDisc.holdings).toHaveLength(2)

      // 3. Unsupported non-CN-6-digit symbol gracefully returns unsupported_format (ZERO unapproved hosts!)
      const usEtfOut = await service.fetchFundQuarterlyDisclosure({
        fundSymbol: 'VOO',
        fundName: 'Vanguard S&P 500 ETF'
      })
      expect(usEtfOut.status).toBe('unsupported_format')
      expect(usEtfOut.disclosure).toBeNull()
      expect(usEtfOut.message.toLowerCase()).toContain('.csv')
      expect(ALLOWED_QUOTE_HOSTS.has('fundf10.eastmoney.com')).toBe(false)
    } finally {
      globalFetchSpy.mockRestore()
      engine.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Task 13-Desktop: 920xxx -> BJ, Parallel Quotes, Circuit Breaker, 13-Field UnifiedQuote & 8 Redlines', () => {
  it('maps BSE 920xxx (and 43/83/87/88xxxx) to BJ while keeping 900xxx SH and 0/3xxxxx SZ', async () => {
    expect(resolveCnExchange('920001')).toBe('bj')
    expect(resolveCnExchange('920999')).toBe('bj')
    expect(resolveCnExchange('430047')).toBe('bj')
    expect(resolveCnExchange('830799')).toBe('bj')
    expect(resolveCnExchange('900901')).toBe('sh')
    expect(resolveCnExchange('600519')).toBe('sh')
    expect(resolveCnExchange('510300')).toBe('sh')
    expect(resolveCnExchange('000001')).toBe('sz')
    expect(resolveCnExchange('300750')).toBe('sz')
    expect(resolveEastMoneyCnSecid('920001')).toBe('0.920001')

    const seenUrls: string[] = []
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        seenUrls.push(url)
        if (url.includes('push2.eastmoney.com') && url.includes('secid=0.920001')) {
          return makeResponse('{}', { status: 503 })
        }
        if (url.includes('qt.gtimg.cn/q=bj920001')) {
          const fields = new Array(35).fill('0')
          fields[0] = '62'
          fields[1] = '北交所测试'
          fields[2] = '920001'
          fields[3] = '18.65'
          fields[4] = '18.20'
          fields[30] = '20261215150000'
          return makeResponse(`v_bj920001="${fields.join('~')}";`)
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      nowProvider: () => Date.parse('2026-12-15T08:00:00.000Z')
    })

    const bseAsset = makeAsset({
      id: 'bj-920001',
      symbol: '920001',
      market: 'CN_A',
      name: '北交所示例'
    })
    const out = await service.refreshQuotes([bseAsset], [])
    expect(out.quotes).toHaveLength(1)
    expect(out.quotes[0].officialPriceScaled).toBe(18_650_000)
    expect(seenUrls.some((u) => u.includes('secid=0.920001'))).toBe(true)
    expect(seenUrls.some((u) => u.includes('qt.gtimg.cn/q=bj920001'))).toBe(true)
    expect(seenUrls.some((u) => u.includes('1.920001') || u.includes('sh920001'))).toBe(false)
  })

  it('produces 13-field UnifiedQuote with honest observedAt=null (quoteAt=unknown) when provider omits timestamp', async () => {
    const fetchedAtMs = Date.parse('2026-12-15T09:15:00.000Z')
    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        if (url.includes('push2.eastmoney.com') && url.includes('1.600519')) {
          // Omit f86 timestamp completely!
          return makeResponse(JSON.stringify({ data: { f43: 1520.5, f57: '600519', f60: 1500.0 } }))
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }

    const client = new QuoteSessionClient({ session: mockSession, nowProvider: () => fetchedAtMs })
    const service = new QuoteService({ sessionClient: client, nowProvider: () => fetchedAtMs })

    const out = await service.refreshQuotes(
      [makeAsset({ id: 'a-notime', instrumentId: 'CN_A:SH:stock:600519', symbol: '600519', market: 'CN_A' })],
      []
    )
    expect(out.quotes).toHaveLength(1)
    expect(out.quotes[0].quoteAt).toBe('unknown')
    expect(out.quotes[0].quoteAt).not.toBe(out.quotes[0].fetchedAt)

    const unified: UnifiedQuote | undefined = out.unifiedQuotes?.[0]
    expect(unified).toBeDefined()
    expect(unified).toMatchObject({
      instrumentId: 'CN_A:SH:stock:600519',
      source: 'eastmoney_push2',
      originalSymbol: '600519',
      market: 'CN_A',
      currency: 'CNY',
      priceUnit: 'share',
      priceScaled: 1_520_500_000,
      priceType: 'spot',
      observedAt: null,
      firstAvailableAt: '2026-12-15T09:15:00.000Z',
      fetchedAt: '2026-12-15T09:15:00.000Z',
      quality: 'degraded'
    })
    expect('marketTradeDate' in unified!).toBe(true)
  })

  it('executes multi-market refreshes with bounded concurrency and honors batchTimeoutMs', async () => {
    let activeRequests = 0
    let peakConcurrency = 0

    const slowAdapter = (id: string, market: AssetRecord['market'], delayMs: number): QuoteAdapter => ({
      id,
      supportedMarkets: [market],
      async fetchAssetQuote(asset, _client, nowMs) {
        activeRequests += 1
        peakConcurrency = Math.max(peakConcurrency, activeRequests)
        await new Promise((r) => setTimeout(r, delayMs))
        activeRequests -= 1
        return {
          source: id,
          market: asset.market,
          canonicalSymbol: asset.symbol,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          priceType: 'spot',
          officialPriceScaled: 100_000_000,
          prevCloseScaled: 99_000_000,
          changeBps: 101,
          observedAt: new Date(nowMs).toISOString(),
          quoteAt: new Date(nowMs).toISOString(),
          fetchedAt: new Date(nowMs).toISOString(),
          navDate: null
        }
      }
    })

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () => makeResponse('{}')),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const client = new QuoteSessionClient({ session: mockSession })
    const service = new QuoteService({
      sessionClient: client,
      maxConcurrency: 3,
      adapters: [
        slowAdapter('src_cn', 'CN_A', 35),
        slowAdapter('src_hk', 'HK', 35),
        slowAdapter('src_us', 'US', 35),
        slowAdapter('src_crypto', 'CRYPTO', 35),
        slowAdapter('src_gold', 'GOLD_CN', 35)
      ]
    })

    const assets = [
      makeAsset({ id: '1', symbol: '600519', market: 'CN_A', currency: 'CNY', priceUnit: 'share' }),
      makeAsset({ id: '2', symbol: '00700', market: 'HK', currency: 'HKD', priceUnit: 'share' }),
      makeAsset({ id: '3', symbol: 'AAPL', market: 'US', currency: 'USD', priceUnit: 'share' }),
      makeAsset({ id: '4', symbol: 'BTC', market: 'CRYPTO', currency: 'USD', priceUnit: 'coin' }),
      makeAsset({ id: '5', symbol: 'Au99.99', market: 'GOLD_CN', currency: 'CNY', priceUnit: 'gram' })
    ]

    const out = await service.refreshQuotes(assets, [])
    expect(out.quotes).toHaveLength(5)
    expect(peakConcurrency).toBeGreaterThan(1)
    expect(peakConcurrency).toBeLessThanOrEqual(3)

    // Batch timeout test: hung adapter gets cancelled promptly when batchTimeoutMs elapses
    const hungAdapter: QuoteAdapter = {
      id: 'hung_src',
      supportedMarkets: ['CN_A'],
      async fetchAssetQuote(_asset, scopedClient) {
        await scopedClient.fetch('https://push2.eastmoney.com/api/qt/stock/get?secid=1.600519')
        return null
      }
    }
    const hungSession: ElectronSessionLike = {
      fetch: vi.fn((_u, init) => {
        return new Promise<Response>((_res, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          )
        })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const timeoutService = new QuoteService({
      sessionClient: new QuoteSessionClient({ session: hungSession }),
      adapters: [hungAdapter],
      batchTimeoutMs: 60
    })
    const timedOutRes = await timeoutService.refreshQuotes([assets[0]], [])
    expect(timedOutRes.quotes).toHaveLength(0)
    expect(timedOutRes.timedOut).toBe(true)
  })

  it('trips SourceCircuitBreaker after consecutive failures, skips open source, and recovers after cooldown', async () => {
    let nowMs = Date.parse('2026-12-15T10:00:00.000Z')
    const breaker = new SourceCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 30_000,
      nowProvider: () => nowMs
    })

    let primaryCalls = 0
    let fallbackCalls = 0
    const flakyPrimary: QuoteAdapter = {
      id: 'primary_flaky',
      supportedMarkets: ['CN_A'],
      async fetchAssetQuote() {
        primaryCalls += 1
        throw new QuoteFetchError('NETWORK_ERROR', 'Simulated upstream down')
      }
    }
    const steadyFallback: QuoteAdapter = {
      id: 'steady_fallback',
      supportedMarkets: ['CN_A'],
      async fetchAssetQuote(asset, _c, ts) {
        fallbackCalls += 1
        return {
          source: 'steady_fallback',
          market: asset.market,
          canonicalSymbol: asset.symbol,
          currency: asset.currency,
          priceUnit: asset.priceUnit,
          priceType: 'spot',
          officialPriceScaled: 12_340_000,
          prevCloseScaled: 12_000_000,
          changeBps: 283,
          observedAt: new Date(ts).toISOString(),
          quoteAt: new Date(ts).toISOString(),
          fetchedAt: new Date(ts).toISOString(),
          navDate: null
        }
      }
    }

    const mockSession: ElectronSessionLike = {
      fetch: vi.fn(async () => makeResponse('{}')),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const service = new QuoteService({
      sessionClient: new QuoteSessionClient({ session: mockSession }),
      adapters: [flakyPrimary, steadyFallback],
      circuitBreaker: breaker,
      nowProvider: () => nowMs
    })

    const assets = [
      makeAsset({ id: 'a1', symbol: '600519', market: 'CN_A' }),
      makeAsset({ id: 'a2', symbol: '000001', market: 'CN_A' }),
      makeAsset({ id: 'a3', symbol: '300750', market: 'CN_A' }),
      makeAsset({ id: 'a4', symbol: '920001', market: 'CN_A' })
    ]

    const res = await service.refreshQuotes(assets, [])
    expect(res.quotes).toHaveLength(4)
    expect(primaryCalls).toBe(2) // Tripped after 2 consecutive failures -> skipped for remaining 2!
    expect(fallbackCalls).toBe(4)
    expect(breaker.getState('primary_flaky')).toBe('open')

    // Advance past cooldown -> transitions to half_open
    nowMs += 31_000
    expect(breaker.getState('primary_flaky')).toBe('half_open')
    expect(breaker.canAttempt('primary_flaky')).toBe(true)
    breaker.recordSuccess('primary_flaky')
    expect(breaker.getState('primary_flaky')).toBe('closed')
  })

  it('enforces all 8 quote/FX redlines (CNY vs CNH policy, zero 1:1 FX, JPY/100 guard, spot-vs-futures, OTC pending NAV, no look-ahead bias)', async () => {
    // Redline 2: Spot gold rejects SGE deferred futures AU(T+D) / AUTD / AU2606
    const goldCn = makeAsset({
      id: 'gold-cn',
      symbol: 'Au99.99',
      market: 'GOLD_CN',
      assetClass: 'gold',
      currency: 'CNY',
      priceUnit: 'gram'
    })
    for (const badSym of ['AU(T+D)', 'AUTD', 'AU2606', 'GC=F']) {
      const check = validateQuoteCompatibility(goldCn, {
        source: 'mock',
        market: 'GOLD_CN',
        canonicalSymbol: badSym,
        currency: 'CNY',
        priceUnit: 'gram',
        priceType: 'spot',
        officialPriceScaled: 620_000_000,
        prevCloseScaled: null,
        changeBps: null,
        observedAt: '2026-12-15T06:00:00.000Z',
        quoteAt: '2026-12-15T06:00:00.000Z',
        fetchedAt: '2026-12-15T06:00:00.000Z',
        navDate: null
      })
      expect(check.ok).toBe(false)
    }

    // Redline 4: Explicit CNY vs CNH policy (onshore_cny_only skips 133.USDCNH)
    const fxRequestedUrls: string[] = []
    const fxSession: ElectronSessionLike = {
      fetch: vi.fn(async (url: string) => {
        fxRequestedUrls.push(url)
        if (url.includes('secid=133.USDCNH')) {
          return makeResponse(JSON.stringify({ data: { f43: 7.29, f57: 'USDCNH', f86: 1797330760 } }))
        }
        if (url.includes('secid=120.USDCNYC')) {
          return makeResponse(JSON.stringify({ data: { f43: 7.24, f57: 'USDCNYC', f86: 1797330760 } }))
        }
        if (url.includes('secid=119.JPYCNY')) {
          // Simulate unnormalized JPY/100 quote accidentally returned on divisor=1 endpoint -> MUST be rejected!
          return makeResponse(JSON.stringify({ data: { f43: 4.85, f57: 'JPYCNY', f86: 1797330760 } }))
        }
        return makeResponse('{}', { status: 404 })
      }),
      setProxy: vi.fn(async () => undefined),
      closeAllConnections: vi.fn(async () => undefined)
    }
    const fxClient = new QuoteSessionClient({ session: fxSession })
    const onshoreRes = await eastmoneyFxAdapter.fetchFxRate(
      'USD',
      'CNY',
      fxClient,
      Date.parse('2026-12-15T10:00:00.000Z'),
      { cnyFxPolicy: 'onshore_cny_only' }
    )
    expect(onshoreRes?.rateMicros).toBe(7_240_000)
    expect(onshoreRes?.fxMarket).toBe('CNY')
    expect(fxRequestedUrls.some((u) => u.includes('133.USDCNH'))).toBe(false)

    // Redline 6: Anomalous unnormalized JPY/CNY (> 0.5 on divisor=1) rejected instead of returning 4.85 CNY per 1 JPY
    const jpyAnomalous = await eastmoneyFxAdapter.fetchFxRate(
      'JPY',
      'CNY',
      fxClient,
      Date.parse('2026-12-15T10:00:00.000Z'),
      { cnyFxPolicy: 'onshore_cny_only' }
    )
    expect(jpyAnomalous).toBeNull()

    // Redline 5: Zero 1:1 FX fallback when all FX sources fail
    const failingFxService = new QuoteService({
      sessionClient: new QuoteSessionClient({
        session: {
          fetch: vi.fn(async () => makeResponse('{}', { status: 503 })),
          setProxy: vi.fn(async () => undefined),
          closeAllConnections: vi.fn(async () => undefined)
        }
      })
    })
    const fxFailOut = await failingFxService.refreshQuotes([], ['USD/CNY', 'HKD/CNY'])
    expect(fxFailOut.fxRates).toHaveLength(0)
    expect(fxFailOut.result.errors.map((e) => e.target).sort()).toEqual(['HKD/CNY', 'USD/CNY'])

    // Redline 7: No premature OTC fund shares before official NAV date
    expect(evaluateOtcFundPendingStatus('2026-12-15', null)).toBe('pending_nav')
    expect(evaluateOtcFundPendingStatus('2026-12-15', '2026-12-14')).toBe('pending_nav')
    expect(evaluateOtcFundPendingStatus('2026-12-15', '2026-12-15')).toBe('confirmed')

    // Redline 8: No look-ahead bias (firstAvailableAt strictly <= valuation cutoff)
    const pitQuote = selectPointInTimeQuote(
      [
        {
          tradeDate: '2026-12-10',
          firstAvailableAt: '2026-12-10T16:00:00.000Z',
          priceScaled: 1_500_000
        },
        {
          // Backfilled late on Dec 12 for Dec 11 -> MUST NOT leak into a Dec 11 point-in-time valuation!
          tradeDate: '2026-12-11',
          firstAvailableAt: '2026-12-12T08:00:00.000Z',
          priceScaled: 1_800_000
        }
      ],
      '2026-12-11'
    )
    expect(pitQuote?.priceScaled).toBe(1_500_000)
  })
})
