import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase, seedBuiltinIntelFeeds } from '../../src/main/db/migrations'
import {
  FX_FETCH_TIMEOUT_MS,
  eastmoneyFxAdapter
} from '../../src/main/services/quotes/adapters'
import {
  QuoteSessionClient,
  createLazyElectronSession,
  type ElectronProxyConfig,
  type ElectronSessionLike
} from '../../src/main/services/quotes/sessionClient'
import {
  IntelService,
  isPrivateOrReservedIp,
  isTunFakeIpAddress,
  validateSafeCustomFeedUrl
} from '../../src/main/services/intel/intelService'
import { FundamentalsMacroService } from '../../src/main/services/fundamentals/fundamentalsMacroService'
import { createLocalAgentService } from '../../src/main/services/agent/localAgentService'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import { BrokerLiveHubService } from '../../src/main/services/broker/brokerLiveHubService'
import { setAppLocale } from '../../src/shared/i18n'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTempDir(prefix = 'hf-v193-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setAppLocale('zh-CN')
  while (openEngines.length > 0) {
    const eng = openEngines.pop()!
    if (eng.isOpen()) eng.close()
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
  }
})

describe('v1.9.3 network, backend fixes & lazy Chromium session slimming', () => {
  it('resolves EastMoney 133.* live FX secids (including 100-JPY divisor & KRW inverse) with 3500ms timeout', async () => {
    const seenTimeouts: Array<number | undefined> = []
    const mockClient = {
      fetch: vi.fn(async (url: string, opts?: { timeoutMs?: number }) => {
        seenTimeouts.push(opts?.timeoutMs)
        let payload: unknown = { data: null }
        if (url.includes('secid=133.USDCNH')) {
          payload = { data: { f43: 6.7026, f57: 'USDCNH', f86: 1797330760 } }
        } else if (url.includes('secid=133.HKDCNH')) {
          payload = { data: { f43: 0.8557, f57: 'HKDCNH', f86: 1797330760 } }
        } else if (url.includes('secid=133.JPYCNH')) {
          // EastMoney quotes 100 JPY -> CNH!
          payload = { data: { f43: 4.1404, f57: 'JPYCNH', f86: 1797330760 } }
        } else if (url.includes('secid=120.CNYKRWC')) {
          payload = { data: { f43: 197.98, f57: 'CNYKRWC', f86: 1797297310 } }
        }
        const bytes = new TextEncoder().encode(JSON.stringify(payload))
        return {
          status: 200,
          headers: new Headers(),
          finalUrl: url,
          bytes,
          text: () => JSON.stringify(payload),
          json: <T>() => payload as T
        }
      })
    } as unknown as QuoteSessionClient

    const nowMs = Date.parse('2026-12-15T10:00:00.000Z')
    const usd = await eastmoneyFxAdapter.fetchFxRate('USD', 'CNY', mockClient, nowMs)
    const hkd = await eastmoneyFxAdapter.fetchFxRate('HKD', 'CNY', mockClient, nowMs)
    const jpy = await eastmoneyFxAdapter.fetchFxRate('JPY', 'CNY', mockClient, nowMs)
    const krw = await eastmoneyFxAdapter.fetchFxRate('KRW', 'CNY', mockClient, nowMs)

    expect(usd?.rateMicros).toBe(6_702_600)
    expect(hkd?.rateMicros).toBe(855_700)
    expect(jpy?.rateMicros).toBe(41_404)
    expect(krw?.rateMicros).toBe(5_051)
    expect(seenTimeouts).toEqual([
      FX_FETCH_TIMEOUT_MS,
      FX_FETCH_TIMEOUT_MS,
      FX_FETCH_TIMEOUT_MS,
      FX_FETCH_TIMEOUT_MS
    ])
  })

  it('allows 198.18.0.0/15 TUN Fake-IP resolution ONLY for public FQDNs under non-direct proxy while blocking raw IP literals & real private ranges', async () => {
    const fakeIpDns = async () => [{ address: '198.18.0.108', family: 4 }]
    const fakeIpV6MappedDns = async () => [{ address: '::ffff:198.19.1.42', family: 6 }]
    const privateDns = async () => [{ address: '10.0.0.5', family: 4 }]
    const metadataDns = async () => [{ address: '169.254.169.254', family: 4 }]

    expect(isPrivateOrReservedIp('198.18.0.1')).toBe(true)
    expect(isTunFakeIpAddress('198.18.0.1')).toBe(true)
    expect(isTunFakeIpAddress('10.0.0.1')).toBe(false)
    expect(isTunFakeIpAddress('127.0.0.1')).toBe(false)

    // System proxy + explicit public HTTPS hostname resolving to TUN Fake-IP -> ALLOWED
    const ok1 = await validateSafeCustomFeedUrl('https://www.bls.gov/feed/cpi.rss', {
      proxyMode: 'system',
      dnsLookup: fakeIpDns
    })
    expect(ok1.resolvedAddresses).toEqual(['198.18.0.108'])

    const ok2 = await validateSafeCustomFeedUrl('https://finance.yahoo.com/news/rssindex', {
      proxyMode: 'system',
      dnsLookup: fakeIpV6MappedDns
    })
    expect(ok2.resolvedAddresses).toEqual(['::ffff:198.19.1.42'])

    // Direct mode (or omitted proxyMode) resolving to 198.18.0.0/15 -> STILL BLOCKED
    await expect(
      validateSafeCustomFeedUrl('https://www.bls.gov/feed/cpi.rss', {
        proxyMode: 'direct',
        dnsLookup: fakeIpDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    // Raw 198.18.0.1 IP literal -> ALWAYS BLOCKED even under system proxy
    await expect(
      validateSafeCustomFeedUrl('https://198.18.0.1/feed.xml', {
        proxyMode: 'system',
        dnsLookup: fakeIpDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    // Local/internal hostname or real private/metadata DNS rebinding -> ALWAYS BLOCKED even under system proxy
    await expect(
      validateSafeCustomFeedUrl('https://intranet.local/feed.xml', {
        proxyMode: 'system',
        dnsLookup: fakeIpDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    await expect(
      validateSafeCustomFeedUrl('https://evil.example/feed.xml', {
        proxyMode: 'system',
        dnsLookup: privateDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })

    await expect(
      validateSafeCustomFeedUrl('https://evil-meta.example/feed.xml', {
        proxyMode: 'system',
        dnsLookup: metadataDns
      })
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' })
  })

  it('replaces dead feed-nbs-cn 404 URL on seed/migration and upgrades retired built-in URLs cleanly in IntelService', async () => {
    const dir = makeTempDir()
    const eng = new SqliteEngine(path.join(dir, 'intel.db'))
    openEngines.push(eng)
    initializeFreshDatabase(eng, { profile: 'real', baseCurrency: 'CNY' })

    const nbsRow = eng.get<{ url: string }>(
      "SELECT url FROM intel_feeds WHERE id = 'feed-nbs-cn'"
    )
    expect(nbsRow?.url).toBe('https://www.chinanews.com.cn/rss/finance.xml')

    // Simulate legacy DB still holding retired dead NBS URL -> seedBuiltinIntelFeeds migrates it cleanly
    eng.run(
      "UPDATE intel_feeds SET url = 'https://www.stats.gov.cn/wzgl/rss/tjsj/zxfb/index.xml' WHERE id = 'feed-nbs-cn'"
    )
    seedBuiltinIntelFeeds(eng)
    const migratedRow = eng.get<{ url: string }>(
      "SELECT url FROM intel_feeds WHERE id = 'feed-nbs-cn'"
    )
    expect(migratedRow?.url).toBe('https://www.chinanews.com.cn/rss/finance.xml')

    // Even if a caller passes the legacy retired URL directly to IntelService, refreshFeeds upgrades it
    const fetchedUrls: string[] = []
    const mockSes: ElectronSessionLike = {
      fetch: async (url) => {
        fetchedUrls.push(url)
        return new Response(
          '<rss version="2.0"><channel><item><title>国内宏观简报</title><link>https://www.chinanews.com.cn/cj/2026/12-15/1.shtml</link><pubDate>Tue, 15 Dec 2026 10:00:00 +0800</pubDate></item></channel></rss>',
          { status: 200 }
        )
      },
      setProxy: async () => undefined,
      closeAllConnections: async () => undefined
    }
    const intelSvc = new IntelService({
      session: mockSes,
      dnsLookup: async () => [{ address: '211.95.52.245', family: 4 }]
    })
    const outcome = await intelSvc.refreshFeeds(
      [
        {
          id: 'feed-nbs-cn',
          name: '国家统计局',
          url: 'https://www.stats.gov.cn/wzgl/rss/tjsj/zxfb/index.xml',
          kind: 'official_rss',
          region: 'cn',
          licenseNote: 'public',
          isBuiltin: true,
          enabled: true,
          etag: null,
          lastModified: null,
          lastSuccessAt: null,
          pausedUntil: null,
          lastError: null,
          createdAt: '2026-12-15T00:00:00.000Z'
        }
      ],
      { force: true }
    )
    expect(outcome.refreshedCount).toBe(1)
    expect(outcome.newItemCount).toBe(1)
    expect(fetchedUrls).toEqual(['https://www.chinanews.com.cn/rss/finance.xml'])
  })

  it('returns clean null degradedReason for NON_STANDARD fundamentals, available:true for manual_paste, and 00700.HK + localized warnings in Demo Broker Hub', async () => {
    const dir = makeTempDir()
    const dummyFetch = vi.fn(async () => {
      throw new Error('Should not fetch upstream for NON_STANDARD')
    })
    const fundSvc = new FundamentalsMacroService({
      sessionClient: { fetch: dummyFetch }
    })
    const nonStd = await fundSvc.getFundamentalsSnapshot({
      symbol: 'CMB-R2-Q',
      market: 'NON_STANDARD'
    })
    expect(nonStd.degradedReason).toBeNull()
    expect(nonStd.offlineFallback).toBe(false)
    expect(nonStd.dataQuality?.warnings).toEqual([])
    expect(nonStd.dataQuality?.failureReason).toBeNull()
    expect(dummyFetch).not.toHaveBeenCalled()

    const agentSvc = createLocalAgentService({
      securityDir: path.join(dir, 'agent'),
      buildPrompt: async () => {
        throw new Error('unused')
      },
      persistResult: () => {
        throw new Error('unused')
      }
    })
    const providers = await agentSvc.detectProviders()
    const manual = providers.find((p) => p.provider === 'manual_paste')
    expect(manual?.available).toBe(true)

    const syncSvc = new BrokerSyncService({ securityDir: path.join(dir, 'broker') })
    const hub = new BrokerLiveHubService({
      securityDir: path.join(dir, 'broker'),
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'demo'
    })
    const snap = await hub.getBrokerLiveSnapshot()
    expect(snap.positions.some((p) => p.symbol === '00700.HK')).toBe(true)
    expect(snap.positions.some((p) => p.symbol === '0700.HK')).toBe(false)

    setAppLocale('zh-CN')
    const zhPreview = await hub.previewBrokerOrderWhatIf({
      provider: 'ibkr',
      accountId: 'U1849201',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 225,
      tif: 'DAY'
    })
    expect((zhPreview as { warningCode?: string | null }).warningCode).toBe('demo_simulated')
    expect(zhPreview.warnings[0]).toContain('演示预览模式')

    setAppLocale('en')
    const enPreview = await hub.previewBrokerOrderWhatIf({
      provider: 'ibkr',
      accountId: 'U1849201',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 225,
      tif: 'DAY'
    })
    expect((enPreview as { warningCode?: string | null }).warningCode).toBe('demo_simulated')
    expect(enPreview.warnings[0]).toContain('Demo Preview Mode')
  })

  it('lazily instantiates Electron session partitions only on first fetch and applies stored ProxyConfig fail-closed beforehand', async () => {
    let factoryCalls = 0
    const callOrder: string[] = []
    const appliedProxies: ElectronProxyConfig[] = []
    let failProxyApply = false

    const lazySes = createLazyElectronSession('persist:sync-webdav', () => {
      factoryCalls += 1
      callOrder.push('materialize')
      return {
        async setProxy(cfg: ElectronProxyConfig) {
          callOrder.push(`setProxy:${cfg.mode}`)
          if (failProxyApply) {
            throw new Error('Proxy apply rejected')
          }
          appliedProxies.push(cfg)
        },
        async closeAllConnections() {
          callOrder.push('closeAllConnections')
        },
        async fetch(url: string) {
          callOrder.push(`fetch:${url}`)
          return new Response('ok', { status: 200 })
        }
      }
    })

    // Boot proxy configuration & closeAllConnections MUST NOT materialize Chromium partition!
    await lazySes.closeAllConnections()
    await lazySes.setProxy({ mode: 'system' })
    await lazySes.setProxy({
      mode: 'fixed_servers',
      proxyRules: 'http=127.0.0.1:7890;https=127.0.0.1:7890',
      proxyBypassRules: ''
    })
    expect(lazySes.isMaterialized()).toBe(false)
    expect(factoryCalls).toBe(0)
    expect(callOrder).toEqual([])

    // Fail-closed: if setProxy fails during lazy materialization, fetch MUST NOT execute!
    failProxyApply = true
    await expect(lazySes.fetch('https://example.com/1')).rejects.toThrow('Proxy apply rejected')
    expect(factoryCalls).toBe(1)
    expect(callOrder).toEqual(['materialize', 'setProxy:fixed_servers'])

    // Once setProxy succeeds, concurrent fetches apply proxy ONCE and then dispatch fetch
    failProxyApply = false
    const [r1, r2] = await Promise.all([
      lazySes.fetch('https://example.com/a'),
      lazySes.fetch('https://example.com/b')
    ])
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    expect(factoryCalls).toBe(1)
    expect(appliedProxies).toEqual([
      {
        mode: 'fixed_servers',
        proxyRules: 'http=127.0.0.1:7890;https=127.0.0.1:7890',
        proxyBypassRules: ''
      }
    ])
    expect(callOrder.filter((c) => c.startsWith('fetch:'))).toHaveLength(2)
  })
})
