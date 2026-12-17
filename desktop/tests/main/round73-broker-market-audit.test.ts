// Round 7.3 Security & Protocol Audit Remediation — Desktop Backend, Shared Engine & Release Hygiene Tests.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BrokerLiveAccountSummary, BrokerPendingTradeApproval } from '../../src/shared/types/domain'
import {
  computeBrokerLiveAnalytics,
  convertMinorToBaseMinor,
  resolveFxRateToBase
} from '../../src/shared/engine/brokerLiveAnalytics'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import {
  IbkrClientPortalClient,
  IbkrClientPortalError
} from '../../src/main/services/broker/ibkrClientPortalClient'
import {
  SchwabFullTraderClient,
  SchwabFullTraderError
} from '../../src/main/services/broker/schwabFullTraderClient'
import {
  BROKER_LIVE_AUDIT_FILENAME,
  BrokerLiveError,
  BrokerLiveHubService,
  validateTradeOrderIntentStrict
} from '../../src/main/services/broker/brokerLiveHubService'
import { parseMcpBrokerTradeIntent } from '../../src/main/services/mcp/mcpWriteToolHandlers'
import { parseTencentUsHeatmapBatch } from '../../src/main/services/quotes/round5MarketFeedService'
import {
  fetchPublicKline,
  parseEastMoneyOtcFundNavResponse,
  parseEastMoneyPublicKlineResponse,
  parseYahooPublicKlineResponse
} from '../../src/main/services/quotes/publicKlineService'
import type { SafeStorageLike } from '../../src/main/services/ocr/ocrService'

const tempDirs: string[] = []

function makeTempDir(prefix = 'gildstep-r73-audit-'): string {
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
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore Windows cleanup race
    }
  }
})

describe('Round 7.3 Desktop Backend & Shared Engine Security/Protocol Audit Remediation', () => {
  it('P0-1: rejects conflicting action vs side in BrokerLiveHubService and MCP trade parser', () => {
    expect(() =>
      validateTradeOrderIntentStrict({
        provider: 'ibkr',
        accountId: 'U123456',
        action: 'BUY',
        side: 'SELL',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).toThrow(BrokerLiveError)

    expect(() =>
      validateTradeOrderIntentStrict({
        provider: 'schwab',
        accountId: 'HASH_A',
        action: 'SELL',
        side: 'BUY',
        symbol: 'NVDA',
        quantity: 5,
        orderType: 'MKT'
      })
    ).toThrow(/Conflicting order action/i)

    expect(() =>
      parseMcpBrokerTradeIntent('request_broker_live_order', {
        provider: 'ibkr',
        accountId: 'U123456',
        action: 'BUY',
        side: 'SELL',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).toThrow(/Conflicting order action/i)
  })

  it('P0-2 & P0-10: IBKR never auto-confirms replyId and enforces readOnlyLock on confirmOrderReply & mutations', async () => {
    const replyCalls: string[] = []
    let locked = false
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      getReadOnlyLock: () => locked,
      transportImpl: async (req) => {
        if (req.url.includes('/iserver/reply/')) {
          replyCalls.push(req.url)
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '888001', order_status: 'Submitted' }])
          }
        }
        if (req.url.endsWith('/iserver/account/U100/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                id: 'reply-abc-123',
                message: ['Price exceeds 3% price cap.', 'Confirm order?']
              }
            ])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    const placed = await client.placeOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'BUY',
      symbol: 'AAPL',
      conid: '265598',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 225
    })
    expect(placed.status).toBe('CONFIRMATION_REQUIRED')
    expect(placed.replyId).toBe('reply-abc-123')
    expect(placed.replyMessage).toContain('Price exceeds 3%')
    expect(placed.orderId).toBe('')
    // MUST NOT have auto-confirmed!
    expect(replyCalls).toHaveLength(0)

    // Re-engaging readOnlyLock blocks explicit confirmOrderReply at transport gate
    locked = true
    await expect(client.confirmOrderReply('reply-abc-123')).rejects.toMatchObject({
      code: 'ORDER_LIMIT_ZERO_LOCKED'
    })
    expect(replyCalls).toHaveLength(0)

    // Unlocking allows explicit human-driven confirmation
    locked = false
    const confirmed = await client.confirmOrderReply('reply-abc-123')
    expect(confirmed.orderId).toBe('888001')
    expect(confirmed.status).toBe('Submitted')
    expect(replyCalls).toHaveLength(1)
  })

  it('P0-3: rejects IBKR cancel-all sentinel "-1", "0", and non-numeric orderIds', async () => {
    const deleteSpy: string[] = []
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        deleteSpy.push(req.url)
        return { status: 200, ok: true, text: JSON.stringify({ msg: 'Cancelled' }) }
      }
    })

    for (const badId of ['-1', '0', 'IB-99', '123abc', '']) {
      await expect(client.cancelOrder('U100', badId)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR'
      })
      expect(() =>
        validateTradeOrderIntentStrict({
          provider: 'ibkr',
          accountId: 'U100',
          action: 'CANCEL',
          orderId: badId,
          symbol: 'AAPL'
        })
      ).toThrow(BrokerLiveError)
    }
    expect(deleteSpy).toHaveLength(0)

    const ok = await client.cancelOrder('U100', '987654321')
    expect(ok.status).toBe('CANCELLED')
    expect(deleteSpy).toHaveLength(1)
  })

  it('P0-4 & P1 IBKR: strict resolveContract, frozen conid on submit, pre-whatif snapshot, STP/STP LMT encoding & HTTP 200 error check', async () => {
    const reqLog: Array<{ method: string; url: string; body: unknown }> = []
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        reqLog.push({
          method: req.method,
          url: req.url,
          body: req.body ? JSON.parse(req.body) : null
        })
        if (req.url.includes('/secdef/search?symbol=AMBIG')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 111, symbol: 'AMBIG', secType: 'STK', listingExchange: 'NYSE', currency: 'USD' },
              { conid: 222, symbol: 'AMBIG', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/secdef/search?symbol=MISMATCH')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 999, symbol: 'OTHER', secType: 'STK', listingExchange: 'NYSE', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/secdef/search?symbol=NVDA')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 4815747, symbol: 'NVDA', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/iserver/marketdata/snapshot')) {
          return { status: 200, ok: true, text: JSON.stringify([{ conid: 4815747, '31': '140.00' }]) }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '1400', commission: '1.00', total: '1401' },
              initial: { change: '350' }
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U100/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '42001', order_status: 'Submitted' }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    // Ambiguous tie and symbol mismatch MUST fail closed (null — zero arbitrary first-conid fallback!)
    expect(await client.resolveConid('AMBIG')).toBeNull()
    expect(await client.resolveConid('MISMATCH')).toBeNull()
    expect(await client.resolveConid('NVDA')).toBe('4815747')

    // Preview must warm marketdata/snapshot BEFORE calling orders/whatif, and encode STP with `price = stopPrice`
    reqLog.length = 0
    await client.previewOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'SELL',
      symbol: 'NVDA',
      quantity: 10,
      orderType: 'STP',
      stopPrice: 130
    })
    const snapIdx = reqLog.findIndex((r) => r.url.includes('/iserver/marketdata/snapshot?conids=4815747&fields=31'))
    const whatIfIdx = reqLog.findIndex((r) => r.url.includes('/orders/whatif'))
    expect(snapIdx).toBeGreaterThanOrEqual(0)
    expect(whatIfIdx).toBeGreaterThan(snapIdx)
    const stpPayload = (reqLog[whatIfIdx].body as { orders: Array<Record<string, unknown>> }).orders[0]
    expect(stpPayload.orderType).toBe('STP')
    expect(stpPayload.price).toBe(130)
    expect(stpPayload.auxPrice).toBeUndefined()

    // STP_LMT must encode `orderType: 'STP LMT'`, `price = limitPrice`, `auxPrice = stopPrice`
    reqLog.length = 0
    await client.placeOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'SELL',
      symbol: 'NVDA',
      conid: '4815747',
      quantity: 10,
      orderType: 'STP_LMT',
      limitPrice: 129.5,
      stopPrice: 130
    })
    const stpLmtPayload = (reqLog[0].body as { orders: Array<Record<string, unknown>> }).orders[0]
    expect(stpLmtPayload.orderType).toBe('STP LMT')
    expect(stpLmtPayload.price).toBe(129.5)
    expect(stpLmtPayload.auxPrice).toBe(130)

    // HTTP 200 business error or empty payload MUST throw (never fake 'IBKR-SUBMITTED'!)
    const errClient = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async () => ({
        status: 200,
        ok: true,
        text: JSON.stringify({ error: 'Insufficient buying power' })
      })
    })
    await expect(
      errClient.placeOrder('U100', {
        provider: 'ibkr',
        accountId: 'U100',
        action: 'BUY',
        symbol: 'NVDA',
        conid: '4815747',
        quantity: 10,
        orderType: 'MKT'
      })
    ).rejects.toThrow(IbkrClientPortalError)
  })

  it('P0-6, P0-10 & P1 Schwab: isolates multi-account hashes, blocks hard rejects, validates Location URI & re-checks lock on 401 retry', async () => {
    let locked = false
    let fetchCalls = 0
    const schwab = new SchwabFullTraderClient({
      getReadOnlyLock: () => locked,
      tokenProvider: {
        getValidSchwabAccessToken: async () => ({
          accessToken: 'tok-valid',
          expiresAt: null,
          accountHash: 'GLOBAL_SINGLE_HASH_SHOULD_NOT_FALLBACK'
        }),
        getSchwabAccountHash: () => 'GLOBAL_SINGLE_HASH_SHOULD_NOT_FALLBACK'
      },
      fetchImpl: async (url, init) => {
        fetchCalls += 1
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify([{ accountNumber: '11110001', hashValue: 'HASH_ACC_1' }])
          }
        }
        if (url.includes('/accounts?fields=positions')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { securitiesAccount: { accountNumber: '11110001', type: 'MARGIN', currentBalances: { liquidationValue: 50000 } } },
                { securitiesAccount: { accountNumber: '22220002', type: 'CASH', currentBalances: { liquidationValue: 30000 } } }
              ])
          }
        }
        if (url.includes('/previewOrder')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                orderBalance: { orderValue: 1000 },
                orderValidationResult: {
                  warns: [{ message: 'Advisory notice' }],
                  rejects: [{ message: 'Insufficient settled cash' }]
                }
              })
          }
        }
        if (url.includes('/orders') && init.method === 'POST') {
          if (fetchCalls === 1) {
            // Simulate 401 followed by user re-enabling readOnlyLock before retry!
            locked = true
            return { ok: false, status: 401, text: async () => '{"error":"expired"}' }
          }
          // Return 201 with NO Location header to verify UNVERIFIED_RECONCILE_REQUIRED
          return {
            ok: true,
            status: 201,
            headers: { get: () => null },
            text: async () => ''
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
    })

    // P0-6: Account 2 lacks verified hash -> MUST be marked non-tradable (`accountHash: ''`, `tradable: false`), NOT given Account 1's or global hash!
    const acctRes = await schwab.getAccountsAndPositions()
    expect(acctRes.accounts).toHaveLength(2)
    expect(acctRes.accounts[0].accountHash).toBe('HASH_ACC_1')
    expect(acctRes.accounts[0].tradable).toBe(true)
    expect(acctRes.accounts[1].accountHash).toBe('')
    expect(acctRes.accounts[1].tradable).toBe(false)
    expect(acctRes.resolvedAccountHashes).toEqual(['HASH_ACC_1'])

    // P1: Preview separates hard `rejects` from advisory `warnings`
    const preview = await schwab.previewOrder('HASH_ACC_1', {
      provider: 'schwab',
      accountId: 'HASH_ACC_1',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 200
    })
    expect(preview.warnings).toEqual(['Advisory notice'])
    expect(preview.rejects).toEqual(['Insufficient settled cash'])

    // P0-10: Lock flipped ON during 401 retry MUST block the retry before dispatch!
    fetchCalls = 0
    locked = false
    await expect(
      schwab.placeOrder('HASH_ACC_1', {
        provider: 'schwab',
        accountId: 'HASH_ACC_1',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(SchwabFullTraderError)
    expect(fetchCalls).toBe(1)

    // P1: Missing Location header MUST return UNVERIFIED_RECONCILE_REQUIRED (never fake 'SCHWAB-SUBMITTED')
    locked = false
    fetchCalls = 10
    const unverified = await schwab.placeOrder('HASH_ACC_1', {
      provider: 'schwab',
      accountId: 'HASH_ACC_1',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 200
    })
    expect(unverified.status).toBe('UNVERIFIED_RECONCILE_REQUIRED')
    expect(unverified.orderId).toBe('')
  })

  it('P0-4, P1 Rejects, P1 Audit Canary Redaction & P1 Live FX Zero-1:1 in BrokerLiveHubService', async () => {
    const secDir = makeTempDir()
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid',
      schwabClientSecret: 'csec',
      schwabAccessToken: 'atok',
      schwabRefreshToken: 'rtok',
      schwabAccountHash: 'SCHW_HASH_8362517'
    })

    let secdefCalls = 0
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      getBaseCurrency: () => 'USD',
      getFxRatesToBase: () => ({ USD: 1 }), // Intentionally omit EUR!
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/secdef/search')) {
          secdefCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/iserver/marketdata/snapshot')) {
          return { status: 200, ok: true, text: JSON.stringify([{ conid: 265598, '31': '220' }]) }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ amount: { amount: '8362517', commission: '1', total: '8362518' } })
          }
        }
        if (req.url.endsWith('/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '555123', order_status: 'Submitted' }])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      },
      schwabFetchImpl: async (url) => {
        if (url.includes('/previewOrder')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                orderBalance: { orderValue: 1000 },
                orderValidationResult: { rejects: [{ message: 'Hard reject: margin exceeded' }] }
              })
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
    })

    hub.setReadOnlyLock({ readOnlyLock: false })

    // P0-4: Conflicting external conid MUST be rejected
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U8362517',
        action: 'BUY',
        symbol: 'AAPL',
        conid: '999999',
        quantity: 8362517,
        orderType: 'LMT',
        limitPrice: 220
      })
    ).rejects.toThrow(/conflicts with resolved IBKR STK contract/i)

    // P1: Hard Schwab preview reject MUST refuse to create an approvable ticket
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'schwab',
        accountId: 'SCHW_HASH_8362517',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 220
      })
    ).rejects.toThrow(/Hard reject/i)

    // P0-4: Frozen conid reused on submit WITHOUT re-resolving secdef/search
    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))
    secdefCalls = 0
    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U8362517',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 8362517,
      orderType: 'LMT',
      limitPrice: 220
    })
    expect(approvals).toHaveLength(1)
    expect(approvals[0].intent.conid).toBe('265598')
    expect(approvals[0].preview.resolvedConid).toBe('265598')
    expect(approvals[0].preview.resolvedExchange).toBe('NASDAQ')
    const callsBeforeSubmit = secdefCalls
    await hub.resolveLiveTradeApproval({
      approvalId: approvals[0].approvalId,
      nonce: approvals[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(secdefCalls).toBe(callsBeforeSubmit)

    // P1 Audit Redaction: broker-live-audit.jsonl MUST NOT contain Privacy Canary `8362517` or full account ID!
    const rawAudit = fs.readFileSync(path.join(secDir, BROKER_LIVE_AUDIT_FILENAME), 'utf-8')
    expect(rawAudit).not.toContain('8362517')
    expect(rawAudit).not.toContain('U8362517')
    expect(rawAudit).not.toContain('SCHW_HASH_8362517')

    // P1 Live FX: zero silent 1:1 fallback & live mode NEVER seeds DEFAULT_DEMO_FX_TO_USD
    expect(resolveFxRateToBase('EUR', 'USD', { USD: 1 })).toBeNull()
    expect(convertMinorToBaseMinor(10_000, 'EUR', 'USD', { USD: 1 })).toBeNull()
    const eurAcct: BrokerLiveAccountSummary = {
      provider: 'ibkr',
      accountId: 'U_EUR',
      accountAlias: 'IBKR EUR',
      accountType: 'MARGIN',
      currency: 'EUR',
      netLiquidationMinor: 100_000,
      cashBalanceMinor: 50_000,
      buyingPowerMinor: 100_000,
      equityWithLoanMinor: 100_000,
      maintenanceMarginMinor: 0,
      initialMarginMinor: 0,
      excessLiquidityMinor: 100_000,
      unrealizedPnlMinor: 0,
      realizedPnlMinor: 0,
      marginUtilizationPct: 0,
      updatedAt: '2026-12-17T00:00:00Z'
    }
    const analytics = computeBrokerLiveAnalytics({
      accounts: [eurAcct],
      positions: [],
      optionPositions: [],
      baseCurrency: 'USD',
      fxRatesToBase: { USD: 1 }
    })
    expect(analytics.combinedNetLiquidationBaseMinor).toBe(0)
    expect(analytics.missingFxCurrencies).toEqual(['EUR'])

    const liveSnap = await hub.getBrokerLiveSnapshot({ providers: [] })
    expect(liveSnap.fxRatesUsed).toEqual({ USD: 1 })
  })

  it('P1/P2 Market Data & Release Hygiene: fields[45]=0 -> fields[44], intraday summary honesty, CN_OTC_FUND minute rejection & sensitive-file guards', async () => {
    // 1. Tencent fields[45] === 0 MUST fall back to fields[44] (> 0)
    const cols = Array.from({ length: 50 }, () => '')
    cols[3] = '150.00'
    cols[4] = '148.00'
    cols[32] = '1.35'
    cols[44] = '25000.00' // 2.5T float cap in 亿 USD
    cols[45] = '0.00' // zero total cap -> must fall back to fields[44]!
    const parsedMap = parseTencentUsHeatmapBatch(`v_usNVDA="${cols.join('~')}";`)
    expect(parsedMap.get('NVDA')?.marketCapUsd).toBe(2_500_000_000_000)

    // 2. Intraday minute bars MUST NOT fabricate daily open/high/low/52W or prevClose from minute bars
    const emIntraday = parseEastMoneyPublicKlineResponse(
      {
        data: {
          klines: [
            '2026-12-17 09:35,100,101,102,99,1000',
            '2026-12-17 09:40,101,103,104,100,1200'
          ]
        }
      },
      '5m'
    )
    expect(emIntraday.quoteSummary.lastPriceScaled).toBe(103_000_000)
    expect(emIntraday.quoteSummary.prevCloseScaled).toBeNull()
    expect(emIntraday.quoteSummary.openScaled).toBeNull()
    expect(emIntraday.quoteSummary.week52HighScaled).toBeNull()
    expect(emIntraday.quoteSummary.week52LowScaled).toBeNull()

    const yahooIntraday = parseYahooPublicKlineResponse(
      {
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 103, gmtoffset: 0 },
              timestamp: [1797499800, 1797500100],
              indicators: {
                quote: [{ open: [100, 101], high: [102, 104], low: [99, 100], close: [101, 103], volume: [1000, 1200] }]
              }
            }
          ]
        }
      },
      '5m'
    )
    expect(yahooIntraday.quoteSummary.openScaled).toBeNull()
    expect(yahooIntraday.quoteSummary.week52HighScaled).toBeNull()

    // 3. CN_OTC_FUND rejects unsupported minute intervals (5m/15m/30m)
    expect(() =>
      parseEastMoneyOtcFundNavResponse({ Data: { LSJZList: [{ FSRQ: '2026-12-17', DWJZ: '1.25' }] } }, '5m')
    ).toThrow(/Unsupported intraday interval/i)

    await expect(
      fetchPublicKline(
        { symbol: '110011', market: 'CN_OTC_FUND', interval: '15m' },
        { sessionClient: { fetch: async () => { throw new Error('should not fetch') } } as never }
      )
    ).rejects.toThrow(/Unsupported intraday interval/i)

    // 4. Release hygiene: .gitignore & guard-sensitive-files.ps1 cover broker runtime files & portfolioRepo.ts frozen at 3,965 lines
    const repoRoot = path.resolve(__dirname, '../../..')
    const gitignore = fs.readFileSync(path.join(repoRoot, '.gitignore'), 'utf-8')
    const guardPs1 = fs.readFileSync(path.join(repoRoot, 'desktop/scripts/guard-sensitive-files.ps1'), 'utf-8')
    for (const fname of ['broker-live-config.json', 'broker-live-audit.jsonl', 'broker-sync-config.json']) {
      expect(gitignore).toContain(fname)
    }
    expect(guardPs1).toContain('broker-live-config')
    expect(guardPs1).toContain('broker-sync-config')
    expect(guardPs1).toContain('broker-live-audit')

    const portfolioRepoPath = path.resolve(__dirname, '../../src/main/db/repositories/portfolioRepo.ts')
    expect(
      fs.readFileSync(portfolioRepoPath, 'utf-8').replace(/\r?\n$/, '').split(/\r?\n/).length
    ).toBe(3965)
  })
})
