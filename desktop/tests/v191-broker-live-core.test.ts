import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type BrokerLiveAccountSummary,
  type BrokerLiveOptionPosition,
  type BrokerLivePosition,
  type BrokerPendingTradeApproval
} from '../src/shared/types/domain'
import {
  classifyOptionDteBucket,
  computeBrokerLiveAnalytics,
  computePostTradeWeightImpact
} from '../src/shared/engine/brokerLiveAnalytics'
import { QTY_SCALE } from '../src/shared/engine/money'
import {
  BrokerSyncService,
  generateEphemeralLoopbackTlsCredentials
} from '../src/main/services/broker/brokerSyncService'
import {
  IbkrClientPortalClient,
  IbkrClientPortalError,
  validateIbkrGatewayBaseUrl
} from '../src/main/services/broker/ibkrClientPortalClient'
import {
  SchwabFullTraderClient,
  SchwabFullTraderError,
  validateSchwabOfficialApiUrl
} from '../src/main/services/broker/schwabFullTraderClient'
import {
  BROKER_LIVE_AUDIT_FILENAME,
  BROKER_TRADE_APPROVAL_TTL_MS,
  BrokerLiveError,
  BrokerLiveHubService,
  computeTradeApprovalDigest,
  validateTradeOrderIntentStrict
} from '../src/main/services/broker/brokerLiveHubService'
import { createFolioApi, type IpcRendererLike } from '../src/preload/index'
import { IPC_CHANNELS, IPC_EVENTS } from '../src/shared/types/ipc'
import { registerBrokerLiveIpcHandlers } from '../src/main/ipc/registerBrokerLiveIpc'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'

const tempDirs: string[] = []

function makeTempDir(prefix = 'hf-v191-broker-live-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeMockSafeStorage(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`dpapi:${plain}`, 'utf-8'),
    decryptString: (enc: Buffer) => {
      const s = enc.toString('utf-8')
      if (!s.startsWith('dpapi:')) throw new Error('Invalid cipher')
      return s.slice('dpapi:'.length)
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore Windows cleanup race
    }
  }
})

// ---------------------------------------------------------------------------
// 1. IBKR Client Portal Loopback SSRF Guard & Scoped Self-Signed Loopback TLS
// ---------------------------------------------------------------------------

describe('v1.9.1 IBKR Client Portal Gateway Client — Loopback SSRF & Scoped TLS', () => {
  it('blocks non-loopback hosts, embedded credentials, query strings, invalid protocols, and 3xx redirects', async () => {
    const forbiddenUrls = [
      '',
      'https://evil.com:5000',
      'https://api.interactivebrokers.com',
      'http://192.168.1.10:5000',
      'https://0.0.0.0:5000',
      'https://[::1]:5000',
      'https://127.0.0.1.evil.com:5000',
      'https://user:pass@127.0.0.1:5000',
      'https://127.0.0.1:5000?token=abc',
      'https://127.0.0.1:5000#frag',
      'ftp://127.0.0.1:5000'
    ]
    for (const bad of forbiddenUrls) {
      expect(() => validateIbkrGatewayBaseUrl(bad), `Expected SSRF_BLOCKED for ${bad}`).toThrow(
        IbkrClientPortalError
      )
      try {
        validateIbkrGatewayBaseUrl(bad)
      } catch (err) {
        expect((err as IbkrClientPortalError).code).toBe('SSRF_BLOCKED')
      }
    }

    expect(validateIbkrGatewayBaseUrl('https://127.0.0.1:5000/').host).toBe('127.0.0.1:5000')
    expect(validateIbkrGatewayBaseUrl('https://localhost:5000').hostname).toBe('localhost')

    // Reject HTTP 302 redirect from gateway with SSRF_BLOCKED
    const redirectClient = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async () => ({
        status: 302,
        ok: false,
        headers: { location: 'https://evil.example/steal' },
        text: ''
      })
    })
    await expect(redirectClient.checkAuthStatus()).rejects.toMatchObject({
      code: 'SSRF_BLOCKED'
    })
  })

  it('connects over scoped self-signed loopback HTTPS without mutating global NODE_TLS_REJECT_UNAUTHORIZED', async () => {
    const originalTlsEnv = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    const tlsCreds = generateEphemeralLoopbackTlsCredentials()

    const server = https.createServer(
      { key: tlsCreds.key, cert: tlsCreds.cert },
      (req, res) => {
        res.setHeader('Content-Type', 'application/json')
        if (req.url === '/v1/api/iserver/auth/status') {
          res.end(
            JSON.stringify({
              authenticated: true,
              competing: false,
              connected: true,
              serverInfo: { serverName: 'TestGW', serverVersion: '1.0' }
            })
          )
          return
        }
        if (req.url === '/v1/api/tickle') {
          res.end(
            JSON.stringify({
              session: 'sess-1',
              iserver: { authStatus: { authenticated: true, connected: true, competing: false } }
            })
          )
          return
        }
        if (req.url === '/v1/api/portfolio/accounts') {
          res.end(JSON.stringify([{ accountId: 'U9001001' }]))
          return
        }
        res.statusCode = 404
        res.end(JSON.stringify({ error: 'not found' }))
      }
    )

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    try {
      const client = new IbkrClientPortalClient({
        baseUrl: `https://127.0.0.1:${addr.port}`,
        allowSelfSignedLoopbackTls: true
      })
      const status = await client.checkAuthStatus()
      expect(status.reachable).toBe(true)
      expect(status.authenticated).toBe(true)
      expect(status.accounts).toEqual(['U9001001'])

      const tickle = await client.tickle()
      expect(tickle.ok).toBe(true)
      expect(tickle.authenticated).toBe(true)

      // Global Node TLS setting MUST remain completely untouched!
      expect(process.env.NODE_TLS_REJECT_UNAUTHORIZED).toBe(originalTlsEnv)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('supports summary, positions, orders, quotes, What-If preview, place, replace, and cancel via transport', async () => {
    const calls: Array<{ method: string; url: string }> = []
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        calls.push({ method: req.method, url: req.url })
        if (req.url.includes('/portfolio/U100/summary')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              netliquidation: { amount: 100000, currency: 'USD' },
              totalcashvalue: { amount: 20000, currency: 'USD' },
              buyingpower: { amount: 150000, currency: 'USD' },
              maintmarginreq: { amount: 15000, currency: 'USD' }
            })
          }
        }
        if (req.url.includes('/portfolio/U100/ledger')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ BASE: { unrealizedpnl: 5000, realizedpnl: 1200, currency: 'USD' } })
          }
        }
        if (req.url.includes('/portfolio/U100/positions/0')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 265598,
                ticker: 'AAPL',
                name: 'Apple Inc.',
                assetClass: 'STK',
                currency: 'USD',
                position: 50,
                mktPrice: 230,
                mktValue: 11500,
                avgCost: 190,
                unrealizedPnl: 2000
              }
            ])
          }
        }
        if (req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                {
                  orderId: '99001',
                  acct: 'U100',
                  ticker: 'AAPL',
                  secType: 'STK',
                  side: 'BUY',
                  orderType: 'LMT',
                  timeInForce: 'DAY',
                  totalSize: 10,
                  remainingQuantity: 10,
                  price: 220,
                  status: 'Submitted'
                }
              ]
            })
          }
        }
        if (req.url.includes('/iserver/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 265598,
                symbol: 'AAPL',
                secType: 'STK',
                listingExchange: 'NASDAQ',
                currency: 'USD'
              }
            ])
          }
        }
        if (req.url.includes('/iserver/marketdata/snapshot')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 265598, '31': '230.50', '84': '230.40', '86': '230.60' }])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2200.00', commission: '1.00', total: '2201.00' },
              initial: { change: '550.00' }
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U100/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '777001', order_status: 'Submitted' }])
          }
        }
        if (req.url.includes('/iserver/account/U100/order/99001') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '99001', order_status: 'Submitted' }])
          }
        }
        if (req.url.includes('/iserver/account/U100/order/99001') && req.method === 'DELETE') {
          return { status: 200, ok: true, text: JSON.stringify({ msg: 'Cancelled' }) }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    const summary = await client.getAccountSummary('U100')
    expect(summary.netLiquidationMinor).toBe(10_000_000)
    const { positions } = await client.getLivePositions('U100')
    expect(positions).toHaveLength(1)
    expect(positions[0].symbol).toBe('AAPL')
    const orders = await client.getLiveOrders()
    expect(orders[0].orderId).toBe('99001')
    const quotes = await client.getLiveQuote(['AAPL'])
    expect(quotes[0].lastPrice).toBe(230.5)
    const whatIf = await client.previewOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 220
    })
    expect(whatIf.estimatedCommissionMinor).toBe(100)
    const placed = await client.placeOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 220
    })
    expect(placed.orderId).toBe('777001')
    const replaced = await client.replaceOrder('U100', '99001', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'REPLACE',
      orderId: '99001',
      symbol: 'AAPL',
      side: 'BUY',
      quantity: 12,
      orderType: 'LMT',
      limitPrice: 221
    })
    expect(replaced.status).toBe('Submitted')
    const cancelled = await client.cancelOrder('U100', '99001')
    expect(cancelled.status).toBe('CANCELLED')
    expect(calls.length).toBeGreaterThanOrEqual(8)
  })
})

// ---------------------------------------------------------------------------
// 2. Charles Schwab Official Host Allowlist & DPAPI OAuth Token Reuse
// ---------------------------------------------------------------------------

describe('v1.9.1 Charles Schwab Full Trader/Market Data Client — Allowlist & Token Reuse', () => {
  it('enforces strict https://api.schwabapi.com allowlist and rejects redirects/non-official hosts', async () => {
    const blockedUrls = [
      '',
      'http://api.schwabapi.com/trader/v1/accounts',
      'https://api.schwabapi.com:8443/trader/v1/accounts',
      'https://user:pass@api.schwabapi.com/trader/v1/accounts',
      'https://api.schwabapi.com.attacker.test/trader/v1/accounts',
      'https://127.0.0.1/trader/v1/accounts'
    ]
    for (const bad of blockedUrls) {
      expect(() => validateSchwabOfficialApiUrl(bad)).toThrow(SchwabFullTraderError)
      try {
        validateSchwabOfficialApiUrl(bad)
      } catch (err) {
        expect((err as SchwabFullTraderError).code).toBe('SSRF_BLOCKED')
      }
    }

    expect(
      validateSchwabOfficialApiUrl('https://api.schwabapi.com/trader/v1/accounts').hostname
    ).toBe('api.schwabapi.com')

    const client = new SchwabFullTraderClient({
      tokenProvider: {
        getValidSchwabAccessToken: async () => ({
          accessToken: 'secret-tok',
          expiresAt: null,
          accountHash: 'HASH1'
        }),
        getSchwabAccountHash: () => 'HASH1'
      },
      fetchImpl: async () => ({
        ok: false,
        status: 302,
        headers: { get: () => 'https://evil.example/steal' },
        text: async () => ''
      })
    })
    await expect(client.getLiveQuotes(['AAPL'])).rejects.toMatchObject({
      code: 'SSRF_BLOCKED'
    })
  })

  it('reuses DPAPI OAuth tokens from BrokerSyncService, refreshes on 401, and never leaks secrets', async () => {
    const secDir = makeTempDir()
    let refreshedCount = 0
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        if (url.includes('/v1/oauth/token')) {
          refreshedCount += 1
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                access_token: 'rotated-access-token-xyz',
                refresh_token: 'rotated-refresh-token-xyz',
                expires_in: 1800
              })
          }
        }
        return { ok: false, status: 404, text: async () => '' }
      }
    })

    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid-secret',
      schwabClientSecret: 'csec-secret',
      schwabRefreshToken: 'rtok-initial',
      schwabAccessToken: 'atok-initial',
      schwabAccountHash: 'SCHW-HASH-01'
    })
    expect(syncSvc.getSchwabAccountHash()).toBe('SCHW-HASH-01')

    let quoteAttempt = 0
    const seenAuthHeaders: string[] = []
    const client = new SchwabFullTraderClient({
      tokenProvider: syncSvc,
      fetchImpl: async (url, init) => {
        seenAuthHeaders.push(init.headers?.Authorization ?? '')
        if (url.includes('/marketdata/v1/quotes')) {
          quoteAttempt += 1
          if (quoteAttempt === 1) {
            return { ok: false, status: 401, text: async () => '{"error":"expired"}' }
          }
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                AAPL: { quote: { lastPrice: 229.1, bidPrice: 229.0, askPrice: 229.2 } }
              })
          }
        }
        if (url.includes('/marketdata/v1/chains')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                underlyingPrice: 229.1,
                callExpDateMap: {
                  '2026-12-25:10': {
                    '230.0': [
                      {
                        symbol: 'AAPL  261225C00230000',
                        strikePrice: 230,
                        daysToExpiration: 10,
                        bid: 3.1,
                        ask: 3.3,
                        delta: 0.48,
                        theta: -0.15,
                        volatility: 26.5,
                        inTheMoney: false
                      }
                    ]
                  }
                },
                putExpDateMap: {}
              })
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
    })

    const quotes = await client.getLiveQuotes(['AAPL'])
    expect(quotes).toHaveLength(1)
    expect(quotes[0].lastPrice).toBe(229.1)
    expect(refreshedCount).toBe(1)
    expect(seenAuthHeaders).toEqual([
      'Bearer atok-initial',
      'Bearer rotated-access-token-xyz'
    ])

    const chain = await client.getOptionChain({ provider: 'schwab', symbol: 'AAPL' })
    expect(chain.calls).toHaveLength(1)
    expect(chain.calls[0].impliedVolatility).toBeCloseTo(0.265, 3)

    // Verify BrokerLiveHubService config snapshot NEVER leaks any secret/token
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real'
    })
    const cfgJson = JSON.stringify(hub.getBrokerLiveConfig())
    expect(cfgJson).not.toContain('rotated-access-token-xyz')
    expect(cfgJson).not.toContain('rotated-refresh-token-xyz')
    expect(cfgJson).not.toContain('csec-secret')
    expect(cfgJson).not.toContain('cid-secret')
  })
})

// ---------------------------------------------------------------------------
// 3. Pure Dual-Broker Analytics Engine (Overlap, DTE Buckets, Local Diff)
// ---------------------------------------------------------------------------

describe('v1.9.1 computeBrokerLiveAnalytics — Overlap, Options DTE Buckets & Local Ledger Diff', () => {
  it('merges cross-broker duplicates, classifies DTE risk buckets, and diffs against local ledger', () => {
    const accounts: BrokerLiveAccountSummary[] = [
      {
        provider: 'ibkr',
        accountId: 'U1',
        accountAlias: 'IBKR',
        accountType: 'MARGIN',
        currency: 'USD',
        netLiquidationMinor: 10_000_000,
        cashBalanceMinor: 2_000_000,
        buyingPowerMinor: 15_000_000,
        equityWithLoanMinor: 10_000_000,
        maintenanceMarginMinor: 2_000_000,
        initialMarginMinor: 2_500_000,
        excessLiquidityMinor: 8_000_000,
        unrealizedPnlMinor: 1_500_000,
        realizedPnlMinor: 200_000,
        marginUtilizationPct: 20,
        updatedAt: '2026-12-15T00:00:00.000Z'
      },
      {
        provider: 'schwab',
        accountId: 'S1',
        accountAlias: 'Schwab',
        accountType: 'INDIVIDUAL',
        currency: 'USD',
        netLiquidationMinor: 5_000_000,
        cashBalanceMinor: 1_000_000,
        buyingPowerMinor: 5_000_000,
        equityWithLoanMinor: 5_000_000,
        maintenanceMarginMinor: 500_000,
        initialMarginMinor: 500_000,
        excessLiquidityMinor: 4_500_000,
        unrealizedPnlMinor: 500_000,
        realizedPnlMinor: 100_000,
        marginUtilizationPct: 10,
        updatedAt: '2026-12-15T00:00:00.000Z'
      }
    ]

    const positions: BrokerLivePosition[] = [
      {
        id: 'ibkr:U1:AAPL',
        provider: 'ibkr',
        accountId: 'U1',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Technology',
        currency: 'USD',
        quantity: 100,
        quantityScaled: 100 * QTY_SCALE,
        avgCostPrice: 180,
        marketPrice: 220,
        marketValueMinor: 2_200_000,
        marketValueBaseMinor: 2_200_000,
        costBasisMinor: 1_800_000,
        costBasisBaseMinor: 1_800_000,
        unrealizedPnlMinor: 400_000,
        unrealizedPnlBaseMinor: 400_000,
        unrealizedPnlPct: 22.22,
        dayPnlMinor: 10_000,
        weightPct: 0,
        isOption: false
      },
      {
        id: 'schwab:S1:AAPL',
        provider: 'schwab',
        accountId: 'S1',
        symbol: 'AAPL',
        name: 'Apple Inc.',
        market: 'US',
        assetClass: 'equity_us',
        sector: 'Technology',
        currency: 'USD',
        quantity: 50,
        quantityScaled: 50 * QTY_SCALE,
        avgCostPrice: 200,
        marketPrice: 220,
        marketValueMinor: 1_100_000,
        marketValueBaseMinor: 1_100_000,
        costBasisMinor: 1_000_000,
        costBasisBaseMinor: 1_000_000,
        unrealizedPnlMinor: 100_000,
        unrealizedPnlBaseMinor: 100_000,
        unrealizedPnlPct: 10,
        dayPnlMinor: 5_000,
        weightPct: 0,
        isOption: false
      },
      {
        id: 'ibkr:U1:TLT',
        provider: 'ibkr',
        accountId: 'U1',
        symbol: 'TLT',
        name: 'iShares 20+ Year Treasury ETF',
        market: 'US',
        assetClass: 'fixed_income',
        sector: 'Fixed Income',
        currency: 'USD',
        quantity: 100,
        quantityScaled: 100 * QTY_SCALE,
        avgCostPrice: 100,
        marketPrice: 90,
        marketValueMinor: 900_000,
        marketValueBaseMinor: 900_000,
        costBasisMinor: 1_000_000,
        costBasisBaseMinor: 1_000_000,
        unrealizedPnlMinor: -100_000,
        unrealizedPnlBaseMinor: -100_000,
        unrealizedPnlPct: -10,
        dayPnlMinor: -2_000,
        weightPct: 0,
        isOption: false
      }
    ]

    const optionPositions: BrokerLiveOptionPosition[] = [
      {
        id: 'opt-1',
        provider: 'ibkr',
        accountId: 'U1',
        brokerSymbol: 'AAPL 240C',
        underlyingSymbol: 'AAPL',
        putCall: 'CALL',
        side: 'SHORT',
        strike: 240,
        strikeMinor: 24_000,
        expirationDate: '2026-12-20',
        dteDays: 5,
        dteBucket: classifyOptionDteBucket(5),
        contracts: 2,
        currency: 'USD',
        marketPrice: 1.5,
        marketValueMinor: -30_000,
        marketValueBaseMinor: -30_000,
        costBasisMinor: 40_000,
        unrealizedPnlMinor: 10_000,
        unrealizedPnlBaseMinor: 10_000,
        delta: -0.25,
        gamma: -0.02,
        theta: 0.12,
        vega: -0.08,
        impliedVolatility: 0.3
      },
      {
        id: 'opt-2',
        provider: 'schwab',
        accountId: 'S1',
        brokerSymbol: 'MSFT 400P',
        underlyingSymbol: 'MSFT',
        putCall: 'PUT',
        side: 'LONG',
        strike: 400,
        strikeMinor: 40_000,
        expirationDate: '2027-05-20',
        dteDays: 156,
        dteBucket: classifyOptionDteBucket(156),
        contracts: 1,
        currency: 'USD',
        marketPrice: 12.0,
        marketValueMinor: 120_000,
        marketValueBaseMinor: 120_000,
        costBasisMinor: 110_000,
        unrealizedPnlMinor: 10_000,
        unrealizedPnlBaseMinor: 10_000,
        delta: -0.35,
        gamma: 0.01,
        theta: -0.05,
        vega: 0.2,
        impliedVolatility: 0.24
      }
    ]

    const analytics = computeBrokerLiveAnalytics({
      accounts,
      positions,
      optionPositions,
      localPositions: [
        // AAPL differs (broker=150, local=120 -> qty_diff)
        {
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          currency: 'USD',
          quantityScaled: 120 * QTY_SCALE,
          marketValueBaseMinor: 2_640_000
        },
        // TLT matches (broker=100, local=100 -> matched)
        {
          symbol: 'TLT',
          name: 'Treasury ETF',
          market: 'US',
          currency: 'USD',
          quantityScaled: 100 * QTY_SCALE,
          marketValueBaseMinor: 900_000
        },
        // QQQ only in local -> missing_in_broker
        {
          symbol: 'QQQ',
          name: 'Invesco QQQ',
          market: 'US',
          currency: 'USD',
          quantityScaled: 25 * QTY_SCALE,
          marketValueBaseMinor: 1_250_000
        }
      ],
      baseCurrency: 'USD',
      fxRatesToBase: { USD: 1 }
    })

    expect(analytics.combinedNetLiquidationBaseMinor).toBe(15_000_000)
    expect(analytics.combinedCashBaseMinor).toBe(3_000_000)
    expect(analytics.combinedBuyingPowerBaseMinor).toBe(20_000_000)
    expect(analytics.byBroker).toHaveLength(2)

    // Overlap: AAPL held across both IBKR (100) + Schwab (50) = 150 shares = $33,000 / $150,000 = 22% (high risk)
    expect(analytics.overlaps).toHaveLength(1)
    expect(analytics.overlaps[0].symbol).toBe('AAPL')
    expect(analytics.overlaps[0].mergedQuantity).toBe(150)
    expect(analytics.overlaps[0].mergedMarketValueBaseMinor).toBe(3_300_000)
    expect(analytics.overlaps[0].combinedWeightPct).toBe(22)
    expect(analytics.overlaps[0].concentrationRisk).toBe('high')

    // PnL gainers & losers
    expect(analytics.topPnlGainers[0].symbol).toBe('AAPL')
    expect(analytics.topPnlLosers[0].symbol).toBe('TLT')

    // Options DTE buckets
    const bucket07 = analytics.optionsDteBuckets.find((b) => b.bucket === '0_7d')!
    const bucketGt90 = analytics.optionsDteBuckets.find((b) => b.bucket === 'gt_90d')!
    expect(bucket07.contractCount).toBe(2)
    expect(bucket07.riskLevel).toBe('high')
    expect(bucket07.netDelta).toBe(-50)
    expect(bucketGt90.contractCount).toBe(1)
    expect(bucketGt90.riskLevel).toBe('low')

    // Local ledger diff
    expect(analytics.ledgerDiffSummary).toEqual({
      matchedCount: 1,
      qtyDiffCount: 1,
      missingInLocalCount: 0,
      missingInBrokerCount: 1
    })
    const aaplDiff = analytics.ledgerDiff.find((d) => d.symbol === 'AAPL')!
    expect(aaplDiff.status).toBe('qty_diff')
    expect(aaplDiff.deltaQuantity).toBe(30)

    // Post-trade weight impact helper
    const weightImpact = computePostTradeWeightImpact({
      symbol: 'AAPL',
      action: 'BUY',
      side: 'BUY',
      estimatedOrderValueBaseMinor: 300_000,
      positions,
      combinedNetLiquidationBaseMinor: 15_000_000
    })
    expect(weightImpact.currentPositionWeightPct).toBe(22)
    expect(weightImpact.postTradePositionWeightPct).toBe(24)
    expect(weightImpact.weightDeltaPct).toBe(2)
  })
})

// ---------------------------------------------------------------------------
// 4. Plan A Mandatory 2-Step Trade Approval Gate & Demo Zero-Network Isolation
// ---------------------------------------------------------------------------

describe('v1.9.1 Plan A Trade Approval Gate — TTL, Digest, Replay, Checkbox & Demo Isolation', () => {
  it('blocks fund transfers, ACH, wire, withdrawals, and forbidden keys with FORBIDDEN_OPERATION', () => {
    const forbiddenIntents = [
      { provider: 'ibkr', accountId: 'U1', action: 'TRANSFER', symbol: 'USD', quantity: 100 },
      { provider: 'ibkr', accountId: 'U1', action: 'ACH', symbol: 'USD', quantity: 100 },
      { provider: 'schwab', accountId: 'S1', action: 'WIRE', symbol: 'USD', quantity: 100 },
      { provider: 'schwab', accountId: 'S1', action: 'WITHDRAW', symbol: 'USD', quantity: 100 },
      {
        provider: 'ibkr',
        accountId: 'U1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 1,
        limitPrice: 200,
        wireRouting: '021000021'
      },
      {
        provider: 'ibkr',
        accountId: 'U1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 1,
        limitPrice: 200,
        nonce: 'forged-nonce'
      }
    ]
    for (const bad of forbiddenIntents) {
      expect(() => validateTradeOrderIntentStrict(bad)).toThrow(BrokerLiveError)
      try {
        validateTradeOrderIntentStrict(bad)
      } catch (err) {
        expect((err as BrokerLiveError).code).toBe('FORBIDDEN_OPERATION')
      }
    }
  })

  it('enforces Plan A 90s TTL, nonce, digest, checkbox, single-use replay prevention, and real dispatch', async () => {
    const secDir = makeTempDir()
    let nowMs = Date.parse('2026-12-15T12:00:00.000Z')
    let livePlaceOrderCalls = 0
    let liveCancelOrderCalls = 0

    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(),
      nowProvider: () => new Date(nowMs)
    })

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      nowProvider: () => new Date(nowMs),
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ accountId: 'U1', id: 'U1' }])
          }
        }
        if (req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                {
                  orderId: '55001',
                  acct: 'U1',
                  ticker: 'AAPL',
                  conid: 265598,
                  secType: 'STK',
                  side: 'BUY',
                  orderType: 'LMT',
                  timeInForce: 'DAY',
                  totalSize: 10,
                  filledQuantity: 0,
                  remainingQuantity: 10,
                  price: 220,
                  status: 'Submitted'
                }
              ]
            })
          }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 265598,
                symbol: 'AAPL',
                secType: 'STK',
                listingExchange: 'NASDAQ',
                currency: 'USD'
              }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2200', commission: '1.00', total: '2201' },
              initial: { change: '550' }
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U1/orders') && req.method === 'POST') {
          livePlaceOrderCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '777002', order_status: 'Submitted' }])
          }
        }
        if (req.url.includes('/iserver/account/U1/order/55001') && req.method === 'DELETE') {
          liveCancelOrderCalls += 1
          return { status: 200, ok: true, text: JSON.stringify({ msg: 'Cancelled' }) }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    const broadcasted: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => broadcasted.push(a))

    // Default Order Limit = 0 read-only lock MUST hard-block order mutations before explicit unlock
    expect(hub.getBrokerLiveConfig().readOnlyLock).toBe(true)
    await expect(
      hub.requestLiveTradeApproval(
        {
          provider: 'ibkr',
          accountId: 'U1',
          action: 'BUY',
          symbol: 'AAPL',
          quantity: 10,
          orderType: 'LMT',
          limitPrice: 220,
          tif: 'DAY'
        },
        'mcp'
      )
    ).rejects.toThrow(/Order Limit = 0|ORDER_LIMIT_ZERO_LOCKED/i)

    // Explicitly unlock Order Limit = 0 -> Plan A 90s 2-step confirmation remains strictly enforced
    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    expect(hub.getBrokerLiveConfig().readOnlyLock).toBe(false)

    // Step 1: Request approval (MUST NEVER execute order AND MUST NEVER expose nonce in return value)
    const reqRes = await hub.requestLiveTradeApproval(
      {
        provider: 'ibkr',
        accountId: 'U1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 220,
        tif: 'DAY'
      },
      'mcp'
    )
    expect(reqRes.status).toBe('pending_human_confirmation')
    expect('nonce' in reqRes).toBe(false)
    expect(livePlaceOrderCalls).toBe(0)
    expect(broadcasted).toHaveLength(1)
    const modalApproval = broadcasted[0]
    expect(modalApproval.nonce).toMatch(/^[0-9a-f]{64}$/)
    expect(modalApproval.digest).toBe(
      computeTradeApprovalDigest({
        provider: 'ibkr',
        accountId: 'U1',
        action: 'BUY',
        orderId: null,
        symbol: 'AAPL',
        conid: '265598',
        resolvedExchange: 'NASDAQ',
        resolvedCurrency: 'USD',
        currency: 'USD',
        side: 'BUY',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 220,
        stopPrice: null,
        tif: 'DAY',
        sessionVersion: modalApproval.sessionVersion
      })
    )

    // Checkbox enforcement: false MUST fail without executing
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: modalApproval.approvalId,
        nonce: modalApproval.nonce,
        decision: 'approve',
        humanConfirmedCheckbox: false
      })
    ).rejects.toMatchObject({ code: 'HUMAN_CONFIRMATION_REQUIRED' })
    expect(livePlaceOrderCalls).toBe(0)

    // Wrong nonce MUST fail
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: modalApproval.approvalId,
        nonce: '0'.repeat(64),
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).rejects.toMatchObject({ code: 'APPROVAL_NONCE_MISMATCH' })
    expect(livePlaceOrderCalls).toBe(0)

    // Wrong digest MUST fail
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: modalApproval.approvalId,
        nonce: modalApproval.nonce,
        expectedDigest: 'f'.repeat(64),
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).rejects.toMatchObject({ code: 'APPROVAL_DIGEST_MISMATCH' })
    expect(livePlaceOrderCalls).toBe(0)

    // Valid approval -> executes ONCE
    const receipt = await hub.resolveLiveTradeApproval({
      approvalId: modalApproval.approvalId,
      nonce: modalApproval.nonce,
      expectedDigest: modalApproval.digest,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(receipt.status).toBe('approved_executed')
    expect(receipt.brokerOrderId).toBe('777002')
    expect(receipt.demoSimulated).toBe(false)
    expect(livePlaceOrderCalls).toBe(1)

    // Replay with exact same approvalId + nonce + checkbox MUST fail with APPROVAL_ALREADY_USED
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: modalApproval.approvalId,
        nonce: modalApproval.nonce,
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_USED' })
    expect(livePlaceOrderCalls).toBe(1)

    // 90-second TTL expiration enforcement (for CANCEL too!)
    await hub.requestLiveTradeApproval(
      {
        provider: 'ibkr',
        accountId: 'U1',
        action: 'CANCEL',
        orderId: '55001',
        symbol: 'AAPL'
      },
      'mcp'
    )
    const cancelApproval = broadcasted[1]
    expect(liveCancelOrderCalls).toBe(0)
    nowMs += BROKER_TRADE_APPROVAL_TTL_MS + 1_000 // +91 seconds
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: cancelApproval.approvalId,
        nonce: cancelApproval.nonce,
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' })
    expect(liveCancelOrderCalls).toBe(0)

    // Verify immutable broker-live-audit.jsonl exists and contains ZERO nonces
    const auditFile = path.join(secDir, BROKER_LIVE_AUDIT_FILENAME)
    expect(fs.existsSync(auditFile)).toBe(true)
    const rawAudit = fs.readFileSync(auditFile, 'utf-8')
    expect(rawAudit).not.toContain(modalApproval.nonce)
    expect(rawAudit).not.toContain(cancelApproval.nonce)
    const auditEntries = hub.listBrokerLiveAudit({ limit: 50 })
    expect(auditEntries.some((e) => e.eventType === 'order_executed')).toBe(true)
    expect(auditEntries.some((e) => e.eventType === 'approval_expired')).toBe(true)
  })

  it('guarantees Demo profile realistic dual-broker snapshot & ZERO outbound broker network calls', async () => {
    const secDir = makeTempDir()
    const ibkrTransportSpy = vi.fn(async () => {
      throw new Error('IBKR network MUST NEVER be called in demo profile!')
    })
    const schwabFetchSpy = vi.fn(async () => {
      throw new Error('Schwab network MUST NEVER be called in demo profile!')
    })

    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'demo',
      getBaseCurrency: () => 'USD',
      getLocalPositions: () => [
        {
          symbol: 'AAPL',
          name: 'Apple Inc.',
          market: 'US',
          currency: 'USD',
          quantityScaled: 150 * QTY_SCALE,
          marketValueBaseMinor: 3_427_500
        }
      ],
      ibkrTransportImpl: ibkrTransportSpy,
      schwabFetchImpl: schwabFetchSpy
    })

    const snap = await hub.getBrokerLiveSnapshot()
    expect(snap.mode).toBe('demo')
    expect(snap.accounts).toHaveLength(2)
    expect(snap.positions).toHaveLength(10)
    expect(snap.optionPositions).toHaveLength(2)
    expect(snap.workingOrders).toHaveLength(2)
    expect(snap.overlap.map((o) => o.symbol).sort()).toEqual(['AAPL', 'VOO'])
    expect(snap.optionsDte.find((b) => b.bucket === '0_7d')?.contractCount).toBe(2)
    expect(snap.optionsDte.find((b) => b.bucket === '8_30d')?.contractCount).toBe(1)
    expect(snap.ledgerDiff.find((d) => d.symbol === 'AAPL')?.status).toBe('qty_diff')

    // Sync cached snapshot also works cleanly in Demo mode
    const cached = hub.getCachedBrokerLiveSnapshot()
    expect(cached?.mode).toBe('demo')
    expect(cached?.positions).toHaveLength(10)

    const quotes = await hub.getBrokerLiveQuotes({ provider: 'schwab', symbols: ['AAPL', 'VOO'] })
    expect(quotes).toHaveLength(2)

    const chain = await hub.getBrokerOptionChain({ provider: 'schwab', symbol: 'AAPL' })
    expect(chain.mode).toBe('demo')
    expect(chain.calls.length).toBeGreaterThan(0)

    const broadcasted: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => broadcasted.push(a))

    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    const reqRes = await hub.requestLiveTradeApproval(
      {
        provider: 'schwab',
        accountId: 'SCHW-8841',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 225,
        tif: 'DAY'
      },
      'ui'
    )
    expect(reqRes.mode).toBe('demo')
    expect('nonce' in reqRes).toBe(false)

    const receipt = await hub.resolveLiveTradeApproval({
      approvalId: broadcasted[0].approvalId,
      nonce: broadcasted[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(receipt.status).toBe('approved_demo_simulated')
    expect(receipt.demoSimulated).toBe(true)

    expect(ibkrTransportSpy).not.toHaveBeenCalled()
    expect(schwabFetchSpy).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// 5. Modular IPC Registrar (Zod Validation) + Preload Bridge End-to-End Parity
// ---------------------------------------------------------------------------

describe('v1.9.1 Modular Broker Live IPC Registrar & Preload Bridge Parity', () => {
  it('registers all 12 brokerLive IPC channels, validates schemas, and bridges approval push events', async () => {
    const secDir = makeTempDir()
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'demo'
    })

    const handlers = new Map<string, (payload: unknown) => Promise<unknown> | unknown>()
    registerBrokerLiveIpcHandlers({
      register: (channel, _opts, handler) => {
        handlers.set(channel, (payload) => handler(payload, {} as never))
      },
      brokerLiveHubService: hub
    })

    const expectedBrokerLiveChannels = [
      IPC_CHANNELS.BROKER_LIVE_GET_CONFIG,
      IPC_CHANNELS.BROKER_LIVE_UPDATE_IBKR_GATEWAY,
      IPC_CHANNELS.BROKER_LIVE_TEST_IBKR_GATEWAY,
      IPC_CHANNELS.BROKER_LIVE_TICKLE_IBKR_GATEWAY,
      IPC_CHANNELS.BROKER_LIVE_GET_SNAPSHOT,
      IPC_CHANNELS.BROKER_LIVE_GET_QUOTES,
      IPC_CHANNELS.BROKER_LIVE_GET_OPTION_CHAIN,
      IPC_CHANNELS.BROKER_LIVE_PREVIEW_WHATIF,
      IPC_CHANNELS.BROKER_LIVE_REQUEST_TRADE_APPROVAL,
      IPC_CHANNELS.BROKER_LIVE_RESOLVE_TRADE_APPROVAL,
      IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_APPROVALS,
      IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_REPLIES,
      IPC_CHANNELS.BROKER_LIVE_RESOLVE_IBKR_REPLY,
      IPC_CHANNELS.BROKER_LIVE_GET_READABLE_SCOPES,
      IPC_CHANNELS.BROKER_LIVE_UPDATE_READABLE_SCOPES,
      IPC_CHANNELS.BROKER_LIVE_FETCH_READABLE_FEED,
      IPC_CHANNELS.BROKER_LIVE_LIST_AUDIT
    ]
    for (const ch of expectedBrokerLiveChannels) {
      expect(handlers.has(ch), `Missing handler for ${ch}`).toBe(true)
    }

    const eventListeners = new Map<string, Array<(ev: unknown, payload: unknown) => void>>()
    const mockIpcRenderer: IpcRendererLike = {
      invoke: async (channel, payload) => {
        const fn = handlers.get(channel)
        if (!fn) throw new Error(`Missing handler for ${channel}`)
        try {
          const data = await fn(payload)
          return { ok: true, data, epoch: 2 }
        } catch (err) {
          return {
            ok: false,
            error: 'VALIDATION_ERROR',
            message: err instanceof Error ? err.message : String(err)
          }
        }
      },
      on: (ch, listener) => {
        const arr = eventListeners.get(ch) ?? []
        arr.push(listener)
        eventListeners.set(ch, arr)
      },
      removeListener: (ch, listener) => {
        const arr = eventListeners.get(ch) ?? []
        eventListeners.set(
          ch,
          arr.filter((fn) => fn !== listener)
        )
      }
    }

    const api = createFolioApi(mockIpcRenderer)
    const receivedEvents: BrokerPendingTradeApproval[] = []
    const unsub = api.onBrokerTradeApprovalRequested((approval) => {
      receivedEvents.push(approval)
    })
    hub.onTradeApprovalRequested((approval) => {
      for (const fn of eventListeners.get(IPC_EVENTS.BROKER_TRADE_APPROVAL_REQUESTED) ?? []) {
        fn({}, approval)
      }
    })

    const cfgRes = await api.getBrokerLiveConfig()
    expect(cfgRes.ok).toBe(true)
    if (cfgRes.ok) expect(cfgRes.data.mode).toBe('demo')

    const snapRes = await api.getBrokerLiveSnapshot()
    expect(snapRes.ok).toBe(true)
    if (snapRes.ok) {
      expect(snapRes.data.positions).toHaveLength(10)
      expect(snapRes.data.overlap.map((o) => o.symbol).sort()).toEqual(['AAPL', 'VOO'])
    }

    // Reject non-loopback IBKR gateway update through IPC + Zod
    const ssrfRes = await api.updateIbkrGatewayConfig({
      enabled: true,
      baseUrl: 'https://evil.example:5000'
    })
    expect(ssrfRes.ok).toBe(false)

    // Default read-only lock blocks trade approval via IPC until explicitly unlocked
    const lockedRes = await api.requestLiveTradeApproval({
      intent: {
        provider: 'ibkr',
        accountId: 'U1849201',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 3,
        orderType: 'LMT',
        limitPrice: 225
      },
      source: 'ui'
    })
    expect(lockedRes.ok).toBe(false)

    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Request Plan A trade approval via preload bridge
    const reqRes = await api.requestLiveTradeApproval({
      intent: {
        provider: 'ibkr',
        accountId: 'U1849201',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 3,
        orderType: 'LMT',
        limitPrice: 225
      },
      source: 'ui'
    })
    expect(reqRes.ok).toBe(true)
    if (reqRes.ok) {
      expect(reqRes.data.status).toBe('pending_human_confirmation')
      expect('nonce' in reqRes.data).toBe(false)
    }
    expect(receivedEvents).toHaveLength(1)

    // Approve with human checkbox checked -> Demo simulated receipt
    const resolvedRes = await api.resolveLiveTradeApproval({
      approvalId: receivedEvents[0].approvalId,
      nonce: receivedEvents[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(resolvedRes.ok).toBe(true)
    if (resolvedRes.ok) {
      expect(resolvedRes.data.status).toBe('approved_demo_simulated')
      expect(resolvedRes.data.demoSimulated).toBe(true)
    }

    // Revoking pending approvals clears state cleanly
    await api.requestLiveTradeApproval({
      intent: {
        provider: 'schwab',
        accountId: 'SCHW-8841',
        action: 'SELL',
        symbol: 'VOO',
        quantity: 2,
        orderType: 'LMT',
        limitPrice: 545
      },
      source: 'ui'
    })
    expect(hub.listPendingTradeApprovals()).toHaveLength(1)
    hub.revokeAllPendingApprovals('app_locked')
    expect(hub.listPendingTradeApprovals()).toHaveLength(0)

    unsub()
  })
})
