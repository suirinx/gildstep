// Round 7.3 Security & Protocol Audit Remediation — Desktop Backend, Shared Engine & Release Hygiene Tests.

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  BrokerLiveAccountSummary,
  BrokerPendingTradeApproval,
  PendingIbkrReplyChallenge
} from '../../src/shared/types/domain'
import {
  computeBrokerLiveAnalytics,
  convertMinorToBaseMinor,
  resolveFxRateToBase
} from '../../src/shared/engine/brokerLiveAnalytics'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import {
  IbkrClientPortalClient,
  IbkrClientPortalError,
  parseIbkrMonetaryField
} from '../../src/main/services/broker/ibkrClientPortalClient'
import {
  SchwabFullTraderClient,
  SchwabFullTraderError
} from '../../src/main/services/broker/schwabFullTraderClient'
import {
  BROKER_LIVE_AUDIT_FILENAME,
  BrokerLiveError,
  BrokerLiveHubService,
  computeTradeApprovalDigest,
  validateTradeOrderIntentStrict
} from '../../src/main/services/broker/brokerLiveHubService'
import { registerBrokerLiveIpcHandlers } from '../../src/main/ipc/registerBrokerLiveIpc'
import { createFolioApi, type IpcRendererLike } from '../../src/preload/index'
import { parseMcpBrokerTradeIntent } from '../../src/main/services/mcp/mcpWriteToolHandlers'
import {
  parseTencentUsHeatmapBatch,
  Round5MarketFeedService
} from '../../src/main/services/quotes/round5MarketFeedService'
import {
  buildTencentKlineCandidates,
  fetchPublicKline,
  isKnownIndexSymbol,
  parseEastMoneyOtcFundNavResponse,
  parseEastMoneyPublicKlineResponse,
  parseYahooPublicKlineResponse
} from '../../src/main/services/quotes/publicKlineService'
import {
  getMarketDateIsoInTimezone,
  RealCalendarService
} from '../../src/main/services/intel/realCalendarService'
import { parseIbkrFlexXml } from '../../src/shared/engine/brokerParserIbkr'
import { SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import { createRepositories } from '../../src/main/db/repositories'
import { buildImmutableOperation } from '../../src/shared/engine/ledger'
import { META_KEYS } from '../../src/main/db/schema'
import { createGildstepSyncEngine } from '../../src/main/services/sync'
import { evaluateOperationLogState } from '../../src/main/services/sync/MergeEngine'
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
        if (req.url.includes('/portfolio/accounts')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ accountId: 'U8362517', id: 'U8362517' }])
          }
        }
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
        if (url.includes('/trader/v1/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([{ accountNumber: '11118362517', hashValue: 'SCHW_HASH_8362517' }])
          }
        }
        if (url.includes('/trader/v1/accounts?fields=positions')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                {
                  hashValue: 'SCHW_HASH_8362517',
                  securitiesAccount: {
                    accountNumber: '11118362517',
                    type: 'INDIVIDUAL',
                    currentBalances: { liquidationValue: 50000, cashBalance: 20000, buyingPower: 40000 },
                    positions: []
                  }
                }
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
                orderValidationResult: { rejects: [{ message: 'Hard reject: margin exceeded' }] }
              })
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
    })

    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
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

  // -------------------------------------------------------------------------
  // Round 7.3 Final Remediation Wave — Comprehensive 13-Item Regression Suite
  // -------------------------------------------------------------------------

  it('R7.3-Final [P0 #1 & #2 & #5]: strict fresh CANCEL/REPLACE verification + originalOrder diff, IBKR US primary exchange/currency via secdef/info, and sessionVersion revocation', async () => {
    // 1. P0 #2: IBKR resolveContract rejects sole LSE STK, SMART-only, and missing-currency contracts;
    //    confirms NASDAQ/USD via /iserver/secdef/info when search omits exchange/currency.
    const ibkr = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search?symbol=LSEONLY')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 9001, symbol: 'LSEONLY', secType: 'STK', listingExchange: 'LSE', currency: 'GBP' }
            ])
          }
        }
        if (req.url.includes('/secdef/search?symbol=SMARTONLY')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 9002, symbol: 'SMARTONLY', secType: 'STK', exchange: 'SMART', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/secdef/info?conid=9002')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ conid: 9002, exchange: 'SMART', currency: 'USD', instrument_type: 'STK' })
          }
        }
        if (req.url.includes('/secdef/search?symbol=NOCURR')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 9003, symbol: 'NOCURR', secType: 'STK', listingExchange: 'NASDAQ' }])
          }
        }
        if (req.url.includes('/secdef/info?conid=9003')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ conid: 9003, listingExchange: 'NASDAQ', instrument_type: 'STK' })
          }
        }
        if (req.url.includes('/secdef/search?symbol=INFOOK')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 265598, symbol: 'INFOOK', sections: [{ secType: 'STK' }] }])
          }
        }
        if (req.url.includes('/secdef/info?conid=265598')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              conid: 265598,
              listingExchange: 'NASDAQ',
              currency: 'USD',
              instrument_type: 'STK'
            })
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    expect(await ibkr.resolveContract('LSEONLY', 'STK')).toBeNull()
    expect(await ibkr.resolveContract('SMARTONLY', 'STK')).toBeNull()
    expect(await ibkr.resolveContract('NOCURR', 'STK')).toBeNull()
    const confirmed = await ibkr.resolveContract('INFOOK', 'STK')
    expect(confirmed).toEqual({
      conid: '265598',
      symbol: 'INFOOK',
      secType: 'STK',
      exchange: 'NASDAQ',
      currency: 'USD'
    })

    // 2. P0 #1 & P0 #5: Fresh working-order verification for CANCEL/REPLACE + originalOrder snapshot + sessionVersion revocation
    const secDir = makeTempDir('gildstep-r73-final-p0-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    let liveOrdersPayload: Array<Record<string, unknown>> = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U100', id: 'U100' }]) }
        }
        if (req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          return { status: 200, ok: true, text: JSON.stringify({ orders: liveOrdersPayload }) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '1,977.60 USD', commission: '1.00 USD', total: '1,978.60 USD' },
              initial: { change: '494.40 USD' },
              equity: { change: '-1.00 USD' }
            })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Empty working orders MUST reject CANCEL and REPLACE (never allow approval on empty cache!)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'CANCEL',
        orderId: '55001',
        symbol: 'AAPL'
      })
    ).rejects.toThrow(/no active working orders/i)

    // Populate a SELL working order on U100 for AAPL (conid 265598) and a FILLED order 55002
    liveOrdersPayload = [
      {
        orderId: '55001',
        acct: 'U100',
        ticker: 'AAPL',
        conid: 265598,
        secType: 'STK',
        side: 'SELL',
        orderType: 'LMT',
        timeInForce: 'DAY',
        totalSize: 10,
        filledQuantity: 0,
        remainingQuantity: 10,
        price: 197.76,
        status: 'Submitted'
      },
      {
        orderId: '55002',
        acct: 'U100',
        ticker: 'AAPL',
        conid: 265598,
        secType: 'STK',
        side: 'SELL',
        orderType: 'LMT',
        timeInForce: 'DAY',
        totalSize: 5,
        filledQuantity: 5,
        remainingQuantity: 0,
        price: 200,
        status: 'Filled'
      }
    ]

    // Reject FILLED order, wrong symbol, wrong conid, conflicting side
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'CANCEL',
        orderId: '55002',
        symbol: 'AAPL'
      })
    ).rejects.toThrow(/non-modifiable status/i)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'CANCEL',
        orderId: '55001',
        symbol: 'MSFT'
      })
    ).rejects.toThrow(/does not match requested symbol/i)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'CANCEL',
        orderId: '55001',
        symbol: 'AAPL',
        conid: '999999'
      })
    ).rejects.toThrow(/does not match requested conid/i)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'REPLACE',
        orderId: '55001',
        symbol: 'AAPL',
        side: 'BUY',
        quantity: 8,
        orderType: 'LMT',
        limitPrice: 198
      })
    ).rejects.toThrow(/conflicts with existing working order side/i)

    // REPLACE without explicit side adopts verified SELL side (NEVER defaults to BUY!) & attaches originalOrder snapshot
    const replaceRes = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'REPLACE',
      orderId: '55001',
      symbol: 'AAPL',
      quantity: 8,
      orderType: 'LMT',
      limitPrice: 198.5
    })
    expect(replaceRes.intent.side).toBe('SELL')
    expect(replaceRes.originalOrder).toMatchObject({
      orderId: '55001',
      accountId: 'U100',
      symbol: 'AAPL',
      conid: '265598',
      side: 'SELL',
      quantity: 10,
      limitPrice: 197.76
    })
    expect(hub.listPendingTradeApprovals()).toHaveLength(1)

    // P0 #5: updateIbkrGatewayConfig bumps sessionVersion & immediately revokes pending approvals
    const prevVersion = hub.getConnectionSessionVersion()
    hub.updateIbkrGatewayConfig({ baseUrl: 'https://127.0.0.1:5001' })
    expect(hub.getConnectionSessionVersion()).toBeGreaterThan(prevVersion)
    expect(hub.listPendingTradeApprovals()).toHaveLength(0)

    // Conflicting caller currency vs resolved contract currency ('USD') is rejected
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200,
        currency: 'EUR'
      })
    ).rejects.toThrow(/conflicts with verified IBKR contract currency/i)
  })

  it('R7.3-Final [P1 #1, #2, #4, #26]: canonical digest field sensitivity, full IBKR reply challenge lifecycle via IPC/preload, official What-If parser & honest cancel status', async () => {
    // 1. P1 #1: Mutating ANY single execution-critical field changes computeTradeApprovalDigest
    const basePayload = {
      provider: 'ibkr' as const,
      accountId: 'U100',
      action: 'BUY' as const,
      orderId: '55001',
      symbol: 'AAPL',
      conid: '265598',
      resolvedExchange: 'NASDAQ',
      resolvedCurrency: 'USD' as const,
      currency: 'USD' as const,
      side: 'BUY' as const,
      quantity: 10,
      orderType: 'LMT' as const,
      limitPrice: 197.76,
      stopPrice: null,
      tif: 'DAY' as const,
      sessionVersion: 2
    }
    const baseDigest = computeTradeApprovalDigest(basePayload)
    const mutations = [
      { ...basePayload, provider: 'schwab' as const },
      { ...basePayload, accountId: 'U200' },
      { ...basePayload, action: 'SELL' as const },
      { ...basePayload, orderId: '55002' },
      { ...basePayload, symbol: 'MSFT' },
      { ...basePayload, conid: '272093' },
      { ...basePayload, resolvedExchange: 'NYSE' },
      { ...basePayload, resolvedCurrency: 'HKD' as const },
      { ...basePayload, currency: 'HKD' as const },
      { ...basePayload, side: 'SELL' as const },
      { ...basePayload, quantity: 11 },
      { ...basePayload, orderType: 'MKT' as const },
      { ...basePayload, limitPrice: 197.77 },
      { ...basePayload, stopPrice: 195.0 },
      { ...basePayload, tif: 'GTC' as const },
      { ...basePayload, sessionVersion: 3 }
    ]
    for (const mutated of mutations) {
      expect(computeTradeApprovalDigest(mutated)).not.toBe(baseDigest)
    }

    // 2. P1 #4: Official IBKR What-If string parser & fail-closed on empty/unparseable amount
    expect(parseIbkrMonetaryField('1,977.60 USD')).toEqual({ value: 1977.6, unit: 'USD' })
    expect(parseIbkrMonetaryField('-1.00 USD')).toEqual({ value: -1, unit: 'USD' })
    expect(parseIbkrMonetaryField('100 shares')).toEqual({ value: 100, unit: 'shares' })
    expect(parseIbkrMonetaryField('unparseable garbage')).toBeNull()

    const secDir = makeTempDir('gildstep-r73-final-p1-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    let whatIfBody: Record<string, unknown> = {
      amount: { amount: '1,977.60 USD', commission: '1.00 USD', total: '1,978.60 USD' },
      equity: { change: '-1.00 USD' },
      initial: { change: '494.40 USD' },
      warn: 'Order exceeds size threshold'
    }
    let cancelResp: Record<string, unknown> = { order_id: '55001', msg: 'Request was submitted' }
    let replyStepCalls = 0

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U100', id: 'U100' }]) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return { status: 200, ok: true, text: JSON.stringify(whatIfBody) }
        }
        if (req.url.endsWith('/iserver/account/U100/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { id: 'reply-step-1', message: ['Price exceeds 3% collar', 'Confirm margin impact'] }
            ])
          }
        }
        if (req.url.includes('/iserver/reply/reply-step-1') && req.method === 'POST') {
          replyStepCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { id: 'reply-step-2', message: ['Second chained confirmation warning'] }
            ])
          }
        }
        if (req.url.includes('/iserver/reply/reply-step-2') && req.method === 'POST') {
          replyStepCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '888999', order_status: 'Submitted' }])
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
                  acct: 'U100',
                  ticker: 'AAPL',
                  conid: 265598,
                  side: 'SELL',
                  secType: 'STK',
                  orderType: 'LMT',
                  timeInForce: 'DAY',
                  totalSize: 10,
                  filledQuantity: 0,
                  remainingQuantity: 10,
                  price: 197.76,
                  status: 'Submitted'
                }
              ]
            })
          }
        }
        if (req.url.includes('/iserver/account/U100/order/55001') && req.method === 'DELETE') {
          return { status: 200, ok: true, text: JSON.stringify(cancelResp) }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Official What-If payload parses exact monetary amounts & official `warn`
    const previewOk = await hub.previewBrokerOrderWhatIf({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'SELL',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 197.76
    })
    expect(previewOk.estimatedAmountMinor).toBe(197_760)
    expect(previewOk.estimatedCommissionMinor).toBe(100)
    expect(previewOk.estimatedTotalCostMinor).toBe(197_860)
    expect(previewOk.warnings.some((w) => w.includes('Order exceeds size threshold'))).toBe(true)

    // P1 #16: Missing portfolio valuation MUST produce null weights + unassessed status (NEVER 0%!)
    expect(previewOk.currentPositionWeightPct).toBeNull()
    expect(previewOk.postTradePositionWeightPct).toBeNull()
    expect(previewOk.weightDeltaPct).toBeNull()
    expect(previewOk.weightImpactStatus).toBe('unassessed')
    expect(previewOk.weightImpactReasonCode).toBe('MISSING_PORTFOLIO_VALUATION')

    // Empty amount: {} MUST fail preview honestly (never substitute 0 or hardcoded $1)
    whatIfBody = { amount: {} }
    await expect(
      hub.previewBrokerOrderWhatIf({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'SELL',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 197.76
      })
    ).rejects.toThrow(/missing or unparseable amount/i)

    // Restore valid What-If & test full P1 #2 chained IBKR reply challenge via IPC + Preload!
    whatIfBody = {
      amount: { amount: '1,977.60 USD', commission: '1.00 USD', total: '1,978.60 USD' },
      initial: { change: '494.40 USD' }
    }
    const handlers = new Map<string, (payload: unknown) => Promise<unknown> | unknown>()
    registerBrokerLiveIpcHandlers({
      register: (ch, _opts, fn) => handlers.set(ch, (p) => fn(p, {} as never)),
      brokerLiveHubService: hub
    })
    const ipcRenderer: IpcRendererLike = {
      invoke: async (ch, p) => {
        try {
          return { ok: true, data: await handlers.get(ch)!(p) }
        } catch (err) {
          return { ok: false, error: 'ERR', message: err instanceof Error ? err.message : String(err) }
        }
      },
      on: () => {},
      removeListener: () => {}
    }
    const api = createFolioApi(ipcRenderer)
    const replyEvents: PendingIbkrReplyChallenge[][] = []
    hub.onPendingIbkrRepliesUpdated((list) => replyEvents.push(list))

    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))

    await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'SELL',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 197.76
    })
    const step0 = await hub.resolveLiveTradeApproval({
      approvalId: approvals[0].approvalId,
      nonce: approvals[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(step0.status).toBe('confirmation_required')
    expect(step0.replyId).toBe('reply-step-1')
    expect(step0.replyMessages).toEqual(['Price exceeds 3% collar', 'Confirm margin impact'])

    // List pending replies via IPC/Preload
    const listed1 = await api.listPendingIbkrReplies()
    expect(listed1.ok).toBe(true)
    const challenge1 = (listed1.ok ? listed1.data : [])[0]
    expect(challenge1.replyId).toBe('reply-step-1')
    expect(challenge1.stepNumber).toBe(1)

    // Unlinked replyId or wrong nonce MUST be rejected
    const badNonceRes = await api.resolveIbkrOrderReply({
      approvalId: challenge1.approvalId,
      replyId: challenge1.replyId,
      nonce: '0'.repeat(64),
      decision: 'confirm',
      humanConfirmedCheckbox: true
    })
    expect(badNonceRes.ok).toBe(false)

    // Confirm step 1 -> chains atomically to step 2 preserving frozen SELL order!
    const step1Res = await api.resolveIbkrOrderReply({
      approvalId: challenge1.approvalId,
      replyId: challenge1.replyId,
      nonce: challenge1.nonce,
      decision: 'confirm',
      humanConfirmedCheckbox: true
    })
    expect(step1Res.ok).toBe(true)
    if (step1Res.ok) {
      expect(step1Res.data.status).toBe('confirmation_required')
      expect(step1Res.data.replyId).toBe('reply-step-2')
      expect(step1Res.data.action).toBe('SELL') // NEVER hardcoded BUY!
    }

    const listed2 = await api.listPendingIbkrReplies()
    const challenge2 = (listed2.ok ? listed2.data : [])[0]
    expect(challenge2.replyId).toBe('reply-step-2')
    expect(challenge2.stepNumber).toBe(2)

    // Confirm step 2 -> executes with exact frozen SELL receipt!
    const step2Res = await api.resolveIbkrOrderReply({
      approvalId: challenge2.approvalId,
      replyId: challenge2.replyId,
      nonce: challenge2.nonce,
      decision: 'confirm',
      humanConfirmedCheckbox: true
    })
    expect(step2Res.ok).toBe(true)
    if (step2Res.ok) {
      expect(step2Res.data.status).toBe('approved_executed')
      expect(step2Res.data.action).toBe('SELL')
      expect(step2Res.data.symbol).toBe('AAPL')
      expect(step2Res.data.accountId).toBe('U100')
      expect(step2Res.data.brokerOrderId).toBe('888999')
      expect(step2Res.data.digest).toBe(approvals[0].digest)
    }
    expect(replyStepCalls).toBe(2)
    expect(hub.listPendingIbkrReplies()).toHaveLength(0)

    // 3. P1 #26: Honest IBKR cancel status (CANCEL_REQUESTED vs UNKNOWN vs mismatched order_id)
    const cancel1 = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'CANCEL',
      orderId: '55001',
      symbol: 'AAPL'
    })
    const cancelApproval1 = approvals[approvals.length - 1]
    const cancelReceipt1 = await hub.resolveLiveTradeApproval({
      approvalId: cancel1.approvalId,
      nonce: cancelApproval1.nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(cancelReceipt1.status).toBe('approved_cancel_requested')
    expect(cancelReceipt1.brokerStatus).toBe('CANCEL_REQUESTED')

    cancelResp = {}
    const cancel2 = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'CANCEL',
      orderId: '55001',
      symbol: 'AAPL'
    })
    const cancelReceipt2 = await hub.resolveLiveTradeApproval({
      approvalId: cancel2.approvalId,
      nonce: approvals[approvals.length - 1].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(cancelReceipt2.status).toBe('unverified_reconcile_required')
    expect(cancelReceipt2.brokerStatus).toBe('UNKNOWN')
    expect(hub.getReadOnlyLock()).toBe(true)
    for (const chk of hub.getBrokerLiveConfig().pendingOrderChecks ?? []) {
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: chk.id })
    }
    hub.setReadOnlyLock({ readOnlyLock: false })

    cancelResp = { order_id: '99999', msg: 'Cancelled' }
    const cancel3 = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'CANCEL',
      orderId: '55001',
      symbol: 'AAPL'
    })
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: cancel3.approvalId,
        nonce: approvals[approvals.length - 1].nonce,
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).resolves.toMatchObject({
      status: 'unverified_reconcile_required', brokerStatus: 'UNKNOWN', brokerOrderId: '55001'
    })
    expect(hub.getReadOnlyLock()).toBe(true)
  })

  it('R7.3-Final [P1 #5, #7, #16 & P2 #1]: Schwab empty/code-only rejects, multi-account orders, unmapped account protection, and all 6 Privacy Canary 8362517 audit vectors', async () => {
    const secDir = makeTempDir('gildstep-r73-final-schwab-')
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
      schwabAccountHash: 'HASH_PRIMARY_A'
    })

    let previewResponsePayload: unknown = {}
    const fetchedOrderHashes: string[] = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      getBaseCurrency: () => 'CNY',
      getFxRatesToBase: () => ({ CNY: 1 }), // Missing USD->CNY FX!
      schwabFetchImpl: async (url, init) => {
        if (url.includes('/trader/v1/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                { accountNumber: '11111111', hashValue: 'HASH_PRIMARY_A' },
                { accountNumber: '22222222', hashValue: 'HASH_SECOND_B' }
              ])
          }
        }
        if (url.includes('/trader/v1/accounts?fields=positions')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '11111111',
                    type: 'MARGIN',
                    currentBalances: { liquidationValue: 50000, cashBalance: 20000, buyingPower: 40000 },
                    positions: []
                  }
                },
                {
                  securitiesAccount: {
                    accountNumber: '22222222',
                    type: 'IRA',
                    currentBalances: { liquidationValue: 30000, cashBalance: 10000, buyingPower: 10000 },
                    positions: []
                  }
                },
                {
                  securitiesAccount: {
                    accountNumber: '33338362517',
                    type: 'CASH',
                    currentBalances: { liquidationValue: 15000, cashBalance: 15000, buyingPower: 15000 },
                    positions: []
                  }
                }
              ])
          }
        }
        if (url.includes('/orders') && (!init?.method || init.method === 'GET')) {
          const match = /\/accounts\/([^/]+)\/orders/.exec(url)
          if (match) fetchedOrderHashes.push(decodeURIComponent(match[1]))
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify([
                {
                  orderId: match?.[1] === 'HASH_PRIMARY_A' ? '8362517001' : '8362517002',
                  status: 'WORKING',
                  orderType: 'LIMIT',
                  orderStrategyType: 'SINGLE',
                  duration: 'DAY',
                  quantity: 5,
                  filledQuantity: 0,
                  remainingQuantity: 5,
                  price: 100,
                  orderLegCollection: [
                    { instruction: 'BUY', instrument: { assetType: 'EQUITY', symbol: 'AAPL' } }
                  ]
                }
              ])
          }
        }
        if (url.includes('/previewOrder')) {
          return { ok: true, status: 200, text: async () => JSON.stringify(previewResponsePayload) }
        }
        if (url.includes('/orders') && init?.method === 'POST') {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ error: 'Broker failure canary 8362517 raw body' })
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
    })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // P1 #7: Multi-account Schwab fetches working orders for ALL verified hashes, marks missing-hash account non-tradable
    const snap = await hub.getBrokerLiveSnapshot({ providers: ['schwab'] })
    expect(fetchedOrderHashes).toEqual(['HASH_PRIMARY_A', 'HASH_SECOND_B'])
    expect(snap.workingOrders).toHaveLength(2)
    expect(snap.workingOrders.map((o) => o.accountId)).toEqual(['HASH_PRIMARY_A', 'HASH_SECOND_B'])

    const unmapped = snap.accounts.find((a) => a.tradable === false)
    expect(unmapped).toBeDefined()
    expect(unmapped?.reasonCode).toBe('MISSING_ACCOUNT_HASH_MAPPING')
    expect(unmapped?.accountId).not.toBe('33338362517')
    expect(unmapped?.accountHash).toBe('')

    // Raw account number or unmapped account MUST be rejected on trading paths
    await expect(
      hub.previewBrokerOrderWhatIf({
        provider: 'schwab',
        accountId: '33338362517',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/verified tradable/i)

    // P1 #5: Empty HTTP 200 preview object MUST fail honestly
    previewResponsePayload = {}
    await expect(
      hub.previewBrokerOrderWhatIf({
        provider: 'schwab',
        accountId: 'HASH_PRIMARY_A',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/empty response payload/i)

    // P1 #5: Code-only & unknown-shape rejects MUST block approval creation
    previewResponsePayload = {
      orderBalance: { orderValue: 1000 },
      orderValidationResult: { rejects: [{ code: 'INSUFFICIENT_FUNDS' }, {}], warns: [{ message: 'Warn 1' }, { message: 'Warn 2' }] }
    }
    const rejectPreview = await hub.previewBrokerOrderWhatIf({
      provider: 'schwab',
      accountId: 'HASH_PRIMARY_A',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 200
    })
    expect(rejectPreview.rejects).toEqual(['INSUFFICIENT_FUNDS', 'SCHWAB_ORDER_REJECTED'])
    expect(rejectPreview.warnings.slice(0, 2)).toEqual(['Warn 1', 'Warn 2'])
    // P1 #16: Missing USD->CNY FX -> null weights + MISSING_FX_RATE
    expect(rejectPreview.currentPositionWeightPct).toBeNull()
    expect(rejectPreview.weightImpactStatus).toBe('unassessed')
    expect(rejectPreview.weightImpactReasonCode).toBe('MISSING_FX_RATE')

    await expect(
      hub.requestLiveTradeApproval({
        provider: 'schwab',
        accountId: 'HASH_PRIMARY_A',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/INSUFFICIENT_FUNDS/i)

    // P2 #1: 6-vector Privacy Canary `8362517` audit test (accountId, brokerOrderId, symbol, quantity, free text, broker error body)
    previewResponsePayload = { orderBalance: { orderValue: 8362517 } }
    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))
    const appr = await hub.requestLiveTradeApproval({
      provider: 'schwab',
      accountId: 'HASH_PRIMARY_A',
      action: 'BUY',
      symbol: 'SYM8362517',
      quantity: 8362517,
      orderType: 'LMT',
      limitPrice: 1,
      reason: 'Free text canary 8362517 note'
    })
    // Trigger failed dispatch whose HTTP 500 body contains canary `8362517`
    await expect(
      hub.resolveLiveTradeApproval({
        approvalId: appr.approvalId,
        nonce: approvals[0].nonce,
        decision: 'approve',
        humanConfirmedCheckbox: true
      })
    ).resolves.toMatchObject({ status: 'unverified_reconcile_required', brokerStatus: 'UNKNOWN' })
    expect(hub.getReadOnlyLock()).toBe(true)
    for (const chk of hub.getBrokerLiveConfig().pendingOrderChecks ?? []) {
      hub.setReadOnlyLock({ readOnlyLock: true, acknowledgePendingCheckId: chk.id })
    }
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Also test CANCEL with canary orderId `8362517001`
    await hub.requestLiveTradeApproval({
      provider: 'schwab',
      accountId: 'HASH_PRIMARY_A',
      action: 'CANCEL',
      orderId: '8362517001',
      symbol: 'AAPL',
      reason: 'Cancel canary 8362517'
    })

    const rawAudit = fs.readFileSync(path.join(secDir, BROKER_LIVE_AUDIT_FILENAME), 'utf-8')
    expect(rawAudit.length).toBeGreaterThan(0)
    expect(rawAudit).not.toContain('8362517')
    expect(rawAudit).not.toContain('8362517001')
    expect(rawAudit).not.toContain('HASH_PRIMARY_A')
    const parsedRecords = hub.listBrokerLiveAudit({ limit: 50 })
    expect(parsedRecords.some((r) => r.brokerOrderId?.startsWith('ord_'))).toBe(true)
    expect(parsedRecords.some((r) => r.accountId?.startsWith('acct_'))).toBe(true)
  })

  it('R7.3-Final [P1 #17, #21 & P2 #2]: CN_A:000001 Ping An Bank vs SSE Index, 1w/1mo summary honesty, Top50 NY timezone & DST boundaries, and Yahoo-first heatmap cap backfill', async () => {
    // 1. P1 #17: Bare CN_A:000001 MUST resolve as Ping An Bank (sz000001, NOT sh000001 SSE index!)
    expect(isKnownIndexSymbol('000001', 'CN_A')).toBe(false)
    expect(buildTencentKlineCandidates('000001', 'CN_A')).toEqual(['sz000001'])
    expect(isKnownIndexSymbol('000001', 'CN_A', { instrumentType: 'INDEX' })).toBe(true)
    expect(buildTencentKlineCandidates('000001', 'CN_A', { instrumentType: 'INDEX' })).toEqual(['sh000001'])
    expect(isKnownIndexSymbol('000001.SH', 'CN_A')).toBe(true)
    expect(buildTencentKlineCandidates('000001.SH', 'CN_A')).toEqual(['sh000001'])

    // 1w / 1mo bars with < 52W span MUST NOT fabricate daily prevClose/open or 52W high/low
    const weekly = parseEastMoneyPublicKlineResponse(
      {
        data: {
          klines: [
            '2026-12-04,10.0,11.0,11.5,9.5,1000',
            '2026-12-11,11.0,12.0,12.5,10.5,1200'
          ]
        }
      },
      '1w'
    )
    expect(weekly.quoteSummary.lastPriceScaled).toBe(12_000_000)
    expect(weekly.quoteSummary.prevCloseScaled).toBeNull()
    expect(weekly.quoteSummary.openScaled).toBeNull()
    expect(weekly.quoteSummary.week52HighScaled).toBeNull()
    expect(weekly.quoteSummary.week52LowScaled).toBeNull()

    // 2. P1 #21: America/New_York date unification across HKT/UTC midnight & DST boundaries + coverage counts
    // 2026-12-18 09:00+08:00 == 2026-12-18T01:00:00Z == 2026-12-17 20:00 EST (NY is still Dec 17!)
    expect(getMarketDateIsoInTimezone(new Date('2026-12-18T01:00:00Z'))).toBe('2026-12-17')
    // DST spring forward (2026-03-08): 2026-03-09T03:30:00Z == 2026-03-08 23:30 EDT
    expect(getMarketDateIsoInTimezone(new Date('2026-03-09T03:30:00Z'))).toBe('2026-03-08')
    // DST fall back (2026-11-01): 2026-11-02T04:30:00Z == 2026-11-01 23:30 EST
    expect(getMarketDateIsoInTimezone(new Date('2026-11-02T04:30:00Z'))).toBe('2026-11-01')

    const calSvc = new RealCalendarService({
      nowProvider: () => new Date('2026-12-18T01:00:00Z'), // NY date = 2026-12-17!
      fetchFn: async (url) => {
        if (url.includes('/analyst/AAPL/earnings-date')) {
          return new Response(
            JSON.stringify({ data: { reportDate: 'Dec 17, 2026', announcement: 'Confirmed' } }),
            { status: 200 }
          )
        }
        if (url.includes('/analyst/MSFT/earnings-date')) {
          const abortErr = new Error('timeout')
          abortErr.name = 'AbortError'
          throw abortErr
        }
        if (url.includes('/analyst/NVDA/earnings-date')) {
          return new Response('server error', { status: 500 })
        }
        return new Response(JSON.stringify({ data: {} }), { status: 200 })
      }
    })
    const top50 = await calSvc.fetchUsTop50NextEarnings({
      symbols: [
        { symbol: 'AAPL', name: 'Apple', marketCapRank: 1 },
        { symbol: 'MSFT', name: 'Microsoft', marketCapRank: 2 },
        { symbol: 'NVDA', name: 'NVIDIA', marketCapRank: 3 }
      ]
    })
    expect(top50.marketDateNy).toBe('2026-12-17')
    expect(top50.totalCount).toBe(3)
    expect(top50.coveredCount).toBe(1)
    expect(top50.within7DaysCount).toBe(1) // Dec 17 is >= NY today (Dec 17) even though UTC is already Dec 18!
    expect(top50.failedCount).toBe(1)
    expect(top50.timedOutCount).toBe(1)
    expect(top50.rows[0].nextEarningsDate).toBe('2026-12-17')
    expect(top50.rows[0].dateStatus).toBe('confirmed')

    // 3. P2 #2: Yahoo-first mode backfills missing marketCapUsd from Tencent while preserving Yahoo price/changeBps/source
    const tencentCols = Array.from({ length: 50 }, () => '')
    tencentCols[3] = '199.00'
    tencentCols[4] = '195.00'
    tencentCols[32] = '2.05'
    tencentCols[45] = '32000.00' // 3.2T USD
    const feedSvc = new Round5MarketFeedService({
      getMarketDataSourcePreference: () => 'yahoo',
      quoteFetchFn: async (url) => {
        if (url.includes('query1.finance.yahoo.com/v7/finance/quote')) {
          return new Response(
            JSON.stringify({
              quoteResponse: {
                result: [
                  {
                    symbol: 'AAPL',
                    regularMarketPrice: 225.5,
                    regularMarketChangePercent: 1.42,
                    marketCap: null
                  }
                ]
              }
            }),
            { status: 200 }
          )
        }
        if (url.includes('qt.gtimg.cn')) {
          return new Response(`v_usAAPL="${tencentCols.join('~')}";`, { status: 200 })
        }
        return new Response('{}', { status: 404 })
      }
    })
    const heatmap = await feedSvc.fetchHeatmapWithMarketCap({
      symbols: [
        { symbol: 'AAPL', name: 'Apple', groupId: 'tech', groupLabel: 'Tech', instrumentKind: 'equity' }
      ]
    })
    const aaplCell = heatmap.items.find((c) => c.symbol === 'AAPL')
    expect(aaplCell).toBeDefined()
    expect(aaplCell?.changeBps).toBe(142) // Preserved from Yahoo!
    expect(aaplCell?.marketCapUsd).toBe(3_200_000_000_000) // Backfilled from Tencent!
    expect(aaplCell?.quoteSource).toBe('yahoo_v7_quote') // Preserved Yahoo attribution!
  })

  // -------------------------------------------------------------------------
  // Final Pre-Launch Hardening (Round 3 Findings) + Broker Readable Scope Matrix
  // -------------------------------------------------------------------------

  it('PreLaunch [P0 #1, #4 & P1 #1, #5, #7]: strict working-order validation, non-borrowing resolveContract, empty/Rejected replaceOrder, strict currency/grouping parser & /iserver/account selection', async () => {
    const reqLog: Array<{ method: string; url: string; body: unknown }> = []
    const ibkr = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        reqLog.push({ method: req.method, url: req.url, body: req.body ? JSON.parse(req.body) : null })
        if (req.url.includes('/iserver/account/orders')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                { orderId: '1001', acct: 'U100', ticker: 'AAPL', conid: 265598, status: 'Submitted' }, // missing side
                { orderId: '1002', acct: 'U100', ticker: 'AAPL', conid: 265598, side: 'BUY', status: 'WeirdState' }, // unknown status
                { orderId: '1003', acct: 'U100', ticker: 'AAPL', side: 'BUY', status: 'Submitted' } // missing conid
              ]
            })
          }
        }
        if (req.url.includes('/secdef/search?symbol=AAA')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 123, symbol: 'AAA', sections: [{ secType: 'STK' }] }])
          }
        }
        if (req.url.includes('/iserver/contract/123/info')) {
          return { status: 404, ok: false, text: '{}' }
        }
        if (req.url.includes('/secdef/info?conid=123&sectype=STK')) {
          // Malicious / mismatched [0] belonging to BBB conid 555 MUST NOT be borrowed!
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 555, symbol: 'BBB', listingExchange: 'NYSE', currency: 'USD', instrument_type: 'STK' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '100.00 HKD', total: '100.00 HKD' }
            })
          }
        }
        if (req.url.includes('/iserver/account/U100/order/1001') && req.method === 'POST') {
          return { status: 200, ok: true, text: '{}' }
        }
        if (req.url.includes('/iserver/account/U100/order/1002') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '1002', order_status: 'Rejected' }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    // P1 #7: getLiveOrders('U100') MUST initialize /iserver/accounts and POST /iserver/account before /iserver/account/orders
    const orders = await ibkr.getLiveOrders('U100')
    const urlOrder = reqLog.map((r) => `${r.method} ${new URL(r.url).pathname}`)
    expect(urlOrder.indexOf('GET /v1/api/iserver/accounts')).toBeLessThan(
      urlOrder.indexOf('GET /v1/api/iserver/account/orders')
    )
    expect(urlOrder.indexOf('POST /v1/api/iserver/account')).toBeLessThan(
      urlOrder.indexOf('GET /v1/api/iserver/account/orders')
    )
    // P0 #1: Missing side -> 'UNKNOWN', unknown status -> 'UNKNOWN', missing conid -> null
    expect(orders[0].side).toBe('UNKNOWN')
    expect(orders[1].status).toBe('UNKNOWN')
    expect(orders[2].conid).toBeNull()

    // P0 #4: AAA (conid 123) MUST NOT borrow BBB (conid 555) NYSE/USD from secdef/info[0]!
    expect(await ibkr.resolveContract('AAA', 'STK')).toBeNull()

    // P1 #5: Malformed grouping `"1,97 USD"` rejected; non-USD What-If rejected EVEN WITH pre-frozen conid!
    expect(parseIbkrMonetaryField('1,97 USD')).toBeNull()
    expect(parseIbkrMonetaryField('1,977.60 USD')).toEqual({ value: 1977.6, unit: 'USD' })
    await expect(
      ibkr.previewOrder('U100', {
        provider: 'ibkr',
        accountId: 'U100',
        action: 'BUY',
        symbol: 'AAPL',
        conid: '265598',
        side: 'BUY',
        quantity: 1,
        orderType: 'LMT',
        limitPrice: 100,
        currency: 'USD'
      })
    ).rejects.toThrow(/conflicts with verified contract currency/i)

    // P1 #1: Empty HTTP 200 `{}` on replaceOrder -> UNVERIFIED_RECONCILE_REQUIRED (never REPLACED!)
    const emptyReplace = await ibkr.replaceOrder('U100', '1001', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'REPLACE',
      orderId: '1001',
      symbol: 'AAPL',
      conid: '265598',
      side: 'BUY',
      quantity: 5,
      orderType: 'LMT',
      limitPrice: 200
    })
    expect(emptyReplace.status).toBe('UNVERIFIED_RECONCILE_REQUIRED')

    // P1 #1: `order_status: "Rejected"` (no `error` field) MUST throw BROKER_API_ERROR!
    await expect(
      ibkr.replaceOrder('U100', '1002', {
        provider: 'ibkr',
        accountId: 'U100',
        action: 'REPLACE',
        orderId: '1002',
        symbol: 'AAPL',
        conid: '265598',
        side: 'BUY',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/rejected by broker/i)

    // P0 #1: Transport replaceOrder without explicit side MUST reject (no default BUY!)
    await expect(
      ibkr.replaceOrder('U100', '1001', {
        provider: 'ibkr',
        accountId: 'U100',
        action: 'REPLACE',
        orderId: '1001',
        symbol: 'AAPL',
        conid: '265598',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/explicit verified order side/i)

    // P0 #1: Schwab multi-leg / option / missing instruction orders marked UNKNOWN & unsupportedForSingleLegEquity=false
    const schwab = new SchwabFullTraderClient({
      tokenProvider: {
        getValidSchwabAccessToken: async () => ({
          accessToken: 'tok',
          expiresAt: null,
          accountHash: 'HASH_A'
        }),
        getSchwabAccountHash: () => 'HASH_A'
      },
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify([
            {
              orderId: '9001',
              status: 'WORKING',
              orderStrategyType: 'SINGLE',
              orderLegCollection: [
                { instruction: 'BUY_TO_OPEN', instrument: { symbol: 'AAPL 261218C00230000', assetType: 'OPTION' } }
              ]
            },
            {
              orderId: '9002',
              status: 'WORKING',
              orderStrategyType: 'TRIGGER',
              orderLegCollection: [
                { instruction: 'BUY', instrument: { symbol: 'AAPL', assetType: 'EQUITY' } },
                { instruction: 'SELL', instrument: { symbol: 'AAPL', assetType: 'EQUITY' } }
              ]
            }
          ])
      })
    })
    const schwabOrders = await schwab.getLiveOrders('HASH_A')
    expect(schwabOrders[0].side).toBe('UNKNOWN')
    expect(schwabOrders[0].supportedForSingleLegEquity).toBe(false)
    expect(schwabOrders[1].side).toBe('UNKNOWN')
    expect(schwabOrders[1].supportedForSingleLegEquity).toBe(false)

    // P1 #5: Unknown IBKR commission stays `null` (never fabricated as 0 or 100 minor!)
    const ibkrNoComm = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ amount: { amount: '1,977.60 USD', total: '1,977.60 USD' } })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    const noCommPreview = await ibkrNoComm.previewOrder('U100', {
      provider: 'ibkr',
      accountId: 'U100',
      action: 'BUY',
      symbol: 'AAPL',
      conid: '265598',
      side: 'BUY',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 197.76,
      currency: 'USD'
    })
    expect(noCommPreview.estimatedCommissionMinor).toBeNull()
  })

  it('PreLaunch [P0 #1 & P0 #3]: Hub rejects incomplete/missing-conid/multi-leg CANCEL/REPLACE and aborts delayed IBKR reply creation on mid-flight gateway switch or relock', async () => {
    const secDir = makeTempDir('gildstep-prelaunch-p03-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })

    let releaseOrderResponse!: () => void
    const orderInFlight = new Promise<void>((resolve) => {
      releaseOrderResponse = resolve
    })

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U100', id: 'U100' }]) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2,000.00 USD', commission: '1.00 USD', total: '2,001.00 USD' }
            })
          }
        }
        if (req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                { orderId: '7001', acct: 'U100', ticker: 'AAPL', status: 'Submitted' }, // missing side & conid
                { orderId: '7002', acct: 'U100', ticker: 'AAPL', secType: 'STK', side: 'BUY', status: 'Submitted' } // missing conid
              ]
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U100/orders') && req.method === 'POST') {
          await orderInFlight
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ id: 'delayed-reply-1', message: ['Late confirmation prompt'] }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // P0 #1: Missing side/conid working orders MUST be rejected on CANCEL/REPLACE!
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'REPLACE',
        orderId: '7001',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/unsupported|missing a verified/i)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U100',
        action: 'CANCEL',
        orderId: '7002',
        symbol: 'AAPL'
      })
    ).rejects.toThrow(/missing a verified positive numeric conid/i)

    // P0 #3: Delayed reply across mid-flight gateway switch MUST NOT create PendingIbkrReplyChallenge!
    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))
    const reqRes = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U100',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })

    const resolvePromise = hub.resolveLiveTradeApproval({
      approvalId: reqRes.approvalId,
      nonce: approvals[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })

    // While HTTP POST /orders is in-flight, user switches IBKR Gateway URL!
    await new Promise((r) => setTimeout(r, 15))
    hub.updateIbkrGatewayConfig({ baseUrl: 'https://127.0.0.1:5009' })
    releaseOrderResponse()

    const receipt = await resolvePromise
    expect(receipt.status).toBe('unverified_reconcile_required')
    expect(receipt.brokerStatus).toBe('SESSION_CHANGED_IN_FLIGHT')
    expect(hub.listPendingIbkrReplies()).toHaveLength(0)
  })

  it('PreLaunch [P1 #19, P2 #4, P1 #21]: 100-week trailing-365d 52W slice, weekly/monthly daily-metric null honesty, and Top50 future vs historical surprise coverage separation', async () => {
    // 1. P1 #19 & P2 #4: 100 weekly Yahoo bars with week-1 outlier `999` (> 365d ago!)
    const startSec = Math.floor(Date.parse('2025-01-03T00:00:00Z') / 1000)
    const timestamps: number[] = []
    const opens: number[] = []
    const highs: number[] = []
    const lows: number[] = []
    const closes: number[] = []
    const volumes: number[] = []
    for (let w = 0; w < 100; w += 1) {
      timestamps.push(startSec + w * 7 * 86_400)
      opens.push(w === 99 ? 155 : 100)
      highs.push(w === 0 ? 999 : 160) // Week 1 outlier 999 is ~693 days before Week 100!
      lows.push(w === 0 ? 10 : 95)
      closes.push(w === 98 ? 140 : 158)
      volumes.push(9_999_999)
    }
    const parsedWeekly = parseYahooPublicKlineResponse(
      {
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 158, gmtoffset: 0 },
              timestamp: timestamps,
              indicators: { quote: [{ open: opens, high: highs, low: lows, close: closes, volume: volumes }] }
            }
          ]
        }
      },
      '1w'
    )
    // Week-1 outlier 999 MUST NOT be returned as 52W High; daily prevClose/open/volume MUST be null!
    expect(parsedWeekly.quoteSummary.week52HighScaled).toBe(160_000_000)
    expect(parsedWeekly.quoteSummary.week52LowScaled).toBe(95_000_000)
    expect(parsedWeekly.quoteSummary.prevCloseScaled).toBeNull()
    expect(parsedWeekly.quoteSummary.openScaled).toBeNull()
    expect(parsedWeekly.quoteSummary.volume).toBeNull()

    // 2. P1 #21: 1 valid out-of-window future date + 2 primary failures whose historical earnings-surprise succeeds
    //    MUST report incomplete future coverage (`failedCount === 2`, `coveredCount === 1 < 3`)!
    const calSvc = new RealCalendarService({
      nowProvider: () => new Date('2026-12-17T18:00:00Z'), // NY = 2026-12-17
      fetchFn: async (url) => {
        if (url.includes('/analyst/AAPL/earnings-date')) {
          return new Response(
            JSON.stringify({ data: { reportDate: 'Jan 28, 2027', announcement: 'Confirmed' } }),
            { status: 200 }
          )
        }
        if (url.includes('/analyst/') && url.includes('/earnings-date')) {
          return new Response('upstream error', { status: 500 })
        }
        if (url.includes('/earnings-surprise')) {
          return new Response(
            JSON.stringify({
              data: { earningsSurpriseTable: { rows: [{ dateReported: '10/28/2026', fiscalQtrEnd: 'Sep 2026' }] } }
            }),
            { status: 200 }
          )
        }
        return new Response('{}', { status: 404 })
      }
    })
    const top50 = await calSvc.fetchUsTop50NextEarnings({
      symbols: [
        { symbol: 'AAPL', name: 'Apple', marketCapRank: 1 },
        { symbol: 'MSFT', name: 'Microsoft', marketCapRank: 2 },
        { symbol: 'NVDA', name: 'NVIDIA', marketCapRank: 3 }
      ]
    })
    expect(top50.totalCount).toBe(3)
    expect(top50.within7DaysCount).toBe(0)
    expect(top50.failedCount).toBe(2) // Historical surprise MUST NOT clear primaryFailed!
    expect(top50.coveredCount).toBe(1) // Only AAPL has valid future schedule coverage!
    expect(top50.rows[1].lastReportDate).toBe('2026-10-28') // Historical date still shown honestly!
  })

  it('PreLaunch [Part B]: User-Controllable Broker Readable Data Scope Matrix enforces ZERO HTTP calls when disabled, parses official Schwab/IBKR feeds when enabled, and gates IBKR Flex XML sections', async () => {
    const secDir = makeTempDir('gildstep-readable-scopes-')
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
      schwabAccountHash: 'HASH_A'
    })

    const schwabCalls: string[] = []
    const ibkrCalls: string[] = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      schwabFetchImpl: async (url) => {
        schwabCalls.push(url)
        if (url.includes('/marketdata/v1/movers/')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                screeners: [
                  { symbol: 'NVDA', description: 'NVIDIA Corp', lastPrice: 140.5, netPercentChange: 4.12, totalVolume: 50000000, direction: 'up' }
                ]
              })
          }
        }
        if (url.includes('/marketdata/v1/markets')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                equity: {
                  EQ: {
                    marketType: 'EQUITY',
                    productName: 'US Equity',
                    isOpen: true,
                    date: '2026-12-17',
                    sessionHours: { regularMarket: [{ start: '09:30', end: '16:00' }] }
                  }
                }
              })
          }
        }
        if (url.includes('/marketdata/v1/instruments')) {
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                instruments: [
                  {
                    symbol: 'AAPL',
                    description: 'Apple Inc.',
                    assetType: 'EQUITY',
                    fundamental: { peRatio: 32.1, eps: 6.95, marketCap: 3400000000000, dividendYield: 0.44, high52: 240, low52: 164, beta: 1.2 }
                  }
                ]
              })
          }
        }
        return { ok: true, status: 200, text: async () => '{}' }
      },
      ibkrTransportImpl: async (req) => {
        ibkrCalls.push(req.url)
        if (req.url.includes('/iserver/account/trades')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { execution_id: 'EX-1', order_ref: 'ORD-1', account: 'U100', symbol: 'AAPL', side: 'B', size: 10, price: 225, commission: 1.0, currency: 'USD', trade_time: '2026-12-17T15:00:00Z', exchange: 'NASDAQ' }
            ])
          }
        }
        if (req.url.includes('/fyi/unreadnumber')) {
          return { status: 200, ok: true, text: JSON.stringify({ BN: 2 }) }
        }
        if (req.url.includes('/fyi/notifications')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ ID: 'FYI-1', MS: 'Dividend Notice', MD: 'AAPL quarterly dividend', FC: 'CA', D: '2026-12-17', R: '0' }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true })

    // 1. Default scopes: Schwab movers/marketHours/fundamentals/quotes/priceHistory & IBKR FYI are OFF -> ZERO HTTP calls!
    const schwabDisabled = await hub.fetchBrokerReadableFeed({ provider: 'schwab', symbol: 'AAPL', moverIndex: '$SPX' })
    expect(schwabDisabled.unsupportedCapabilities).toEqual(['news'])
    expect(schwabDisabled.movers?.status).toBe('disabled_by_user')
    expect(schwabDisabled.marketHours?.status).toBe('disabled_by_user')
    expect(schwabDisabled.fundamentals?.status).toBe('disabled_by_user')
    expect(await hub.getBrokerLiveQuotes({ provider: 'schwab', symbols: ['AAPL'] })).toEqual([])
    expect((await hub.getPriceHistory({ provider: 'schwab', symbol: 'AAPL', interval: '1d' })).sourceNote).toBe('disabled_by_user')
    expect(schwabCalls).toHaveLength(0)

    const ibkrDefault = await hub.fetchBrokerReadableFeed({ provider: 'ibkr' })
    expect(ibkrDefault.executions?.status).toBe('ok')
    expect(ibkrDefault.executions?.data).toHaveLength(1)
    expect(ibkrDefault.fyiNotifications?.status).toBe('disabled_by_user')
    expect(ibkrCalls.some((u) => u.includes('/fyi/'))).toBe(false)

    // 2. Wire IPC + Preload: updateBrokerReadableScopes({ preset: 'all' }) enables all official readable feeds!
    const handlers = new Map<string, (payload: unknown) => Promise<unknown> | unknown>()
    registerBrokerLiveIpcHandlers({
      register: (ch, _opts, fn) => handlers.set(ch, (p) => fn(p, {} as never)),
      brokerLiveHubService: hub
    })
    const api = createFolioApi({
      invoke: async (ch, p) => ({ ok: true, data: await handlers.get(ch)!(p) }),
      on: () => {},
      removeListener: () => {}
    })

    const updatedAll = await api.updateBrokerReadableScopes({ preset: 'all' })
    expect(updatedAll.ok).toBe(true)
    const schwabEnabled = await api.fetchBrokerReadableFeed({ provider: 'schwab', symbol: 'AAPL', moverIndex: '$SPX' })
    expect(schwabEnabled.ok).toBe(true)
    if (schwabEnabled.ok) {
      expect(schwabEnabled.data.movers?.status).toBe('ok')
      expect(schwabEnabled.data.movers?.data[0].symbol).toBe('NVDA')
      expect(schwabEnabled.data.marketHours?.status).toBe('ok')
      expect(schwabEnabled.data.marketHours?.data[0].isOpen).toBe(true)
      expect(schwabEnabled.data.fundamentals?.status).toBe('ok')
      expect(schwabEnabled.data.fundamentals?.data?.peRatio).toBe(32.1)
    }

    const ibkrEnabled = await api.fetchBrokerReadableFeed({ provider: 'ibkr' })
    expect(ibkrEnabled.ok).toBe(true)
    if (ibkrEnabled.ok) {
      expect(ibkrEnabled.data.fyiNotifications?.status).toBe('ok')
      expect(ibkrEnabled.data.fyiNotifications?.data.unreadCount).toBe(2)
      expect(ibkrEnabled.data.fyiNotifications?.data.items[0].title).toBe('Dividend Notice')
    }

    // 3. IBKR Flex XML section gating skips disabled sections cleanly
    const sampleFlexXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U100">
          <OpenPositions><OpenPosition symbol="AAPL" assetCategory="STK" currency="USD" position="10" markPrice="220" positionValue="2200" levelOfDetail="SUMMARY" /></OpenPositions>
          <Trades><Trade symbol="AAPL" assetCategory="STK" currency="USD" quantity="10" tradePrice="215" buySell="BUY" tradeDate="2026-12-10" tradeID="T1" /></Trades>
          <CashTransactions><CashTransaction symbol="AAPL" currency="USD" amount="25" type="Dividends" dateTime="2026-12-12" transactionID="C1" /></CashTransactions>
          <CashReport><CashReportCurrency currency="USD" endingCash="5000" /></CashReport>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const gatedFlex = parseIbkrFlexXml(sampleFlexXml, 'flex.xml', {
      openPositions: false,
      trades: true,
      cashTransactions: false,
      corporateActions: false,
      accountSummary: false
    })
    expect(gatedFlex.positions).toHaveLength(0)
    expect(gatedFlex.transactions).toHaveLength(1) // Only Trade, CashTransaction skipped!
    expect(gatedFlex.cashBalances).toHaveLength(0)
    expect(gatedFlex.warnings.some((w) => w.includes('disabled_by_user'))).toBe(true)
  })

  it('Final Audit [P0 #1]: testIbkrGatewayConnection uses ephemeral probe client and never mutates shared trading transport', async () => {
    const secDir = makeTempDir('gildstep-final-p0-1-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })

    const requestLog: Array<{ method: string; url: string }> = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        requestLog.push({ method: req.method, url: req.url })
        if (req.url.includes('/iserver/auth/status')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ authenticated: true, connected: true, competing: false })
          }
        }
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5000', id: 'U5000' }]) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2,000.00 USD', commission: '1.00 USD', total: '2,001.00 USD' }
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U5000/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ id: 'reply-port-5000', message: ['Confirm price collar'] }])
          }
        }
        if (req.url.includes('/iserver/reply/reply-port-5000') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '905000', order_status: 'Submitted' }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))

    const reqRes = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U5000',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })
    const step0 = await hub.resolveLiveTradeApproval({
      approvalId: reqRes.approvalId,
      nonce: approvals[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(step0.status).toBe('confirmation_required')
    expect(step0.replyId).toBe('reply-port-5000')

    // Probe a DIFFERENT port (5009) while reply-port-5000 is pending on port 5000!
    const probeRes = await hub.testIbkrGatewayConnection('https://127.0.0.1:5009')
    expect(probeRes.baseUrl).toBe('https://127.0.0.1:5009')
    expect(hub.getBrokerLiveConfig().ibkrGateway.baseUrl).toBe('https://127.0.0.1:5000')

    const pending = hub.listPendingIbkrReplies()
    expect(pending).toHaveLength(1)
    const replyReceipt = await hub.resolveIbkrOrderReply({
      approvalId: pending[0].approvalId,
      replyId: pending[0].replyId,
      nonce: pending[0].nonce,
      decision: 'confirm',
      humanConfirmedCheckbox: true
    })
    expect(replyReceipt.status).toBe('approved_executed')
    expect(replyReceipt.brokerOrderId).toBe('905000')

    const replyPosts = requestLog.filter((r) => r.url.includes('/iserver/reply/reply-port-5000'))
    expect(replyPosts).toHaveLength(1)
    expect(replyPosts[0].url).toContain('https://127.0.0.1:5000/v1/api/iserver/reply/reply-port-5000')
    expect(
      requestLog.filter((r) => r.url.includes(':5009') && r.url.includes('/iserver/reply/'))
    ).toHaveLength(0)
  })

  it('Final Audit [P0 #2]: Schwab credential generation fences delayed OAuth refresh and blocks 401 retry mutation after clearSecrets', async () => {
    const secDir = makeTempDir('gildstep-final-p0-2-')
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    let refreshEntered!: () => void
    const refreshStarted = new Promise<void>((resolve) => {
      refreshEntered = resolve
    })

    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        if (url === 'https://api.schwabapi.com/v1/oauth/token') {
          refreshEntered()
          await refreshGate
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify({
                access_token: 'delayed-fresh-token',
                refresh_token: 'delayed-fresh-refresh',
                expires_in: 1800
              })
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid-1',
      schwabClientSecret: 'csec-1',
      schwabRefreshToken: 'rtok-1',
      schwabAccessToken: 'stale-tok-1',
      schwabAccountHash: 'HASH_LIVE_1'
    })

    let orderPostCount = 0
    const schwabClient = new SchwabFullTraderClient({
      tokenProvider: {
        getValidSchwabAccessToken: (opts) => syncSvc.getValidSchwabAccessToken(opts),
        getSchwabAccountHash: () => syncSvc.getSchwabAccountHash(),
        getSchwabCredentialGeneration: () => syncSvc.getSchwabCredentialGeneration()
      },
      fetchImpl: async (url, init) => {
        if (url.includes('/orders') && init.method === 'POST') {
          orderPostCount += 1
          return {
            ok: false,
            status: 401,
            headers: new Headers(),
            text: async () => JSON.stringify({ message: 'token expired' })
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' }
      }
    })

    const orderPromise = schwabClient.placeOrder('HASH_LIVE_1', {
      provider: 'schwab',
      accountId: 'HASH_LIVE_1',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 2,
      orderType: 'LMT',
      limitPrice: 200
    })

    // Wait until the 401-triggered refresh HTTP call is in flight, then clear Schwab secrets!
    await refreshStarted
    syncSvc.updateConfig({ provider: 'schwab', clearSecrets: true })
    releaseRefresh()

    await expect(orderPromise).rejects.toThrow(/cleared|modified|not configured/i)
    // Delayed refresh MUST NOT persist tokens and MUST NOT dispatch a retry order POST!
    expect(orderPostCount).toBe(1)
    const statusAfter = syncSvc.getStatus().providers.find((p) => p.provider === 'schwab')!
    expect(statusAfter.configured).toBe(false)
    expect(statusAfter.schwabTokenExpiresAt).toBeNull()
    const rawCfg = fs.readFileSync(path.join(secDir, 'broker-sync-config.json'), 'utf-8')
    expect(rawCfg).not.toContain('delayed-fresh-token')
    expect(rawCfg).not.toContain('delayed-fresh-refresh')
  })

  it('Final Audit [P0 #3]: IBKR getLivePositions never pollutes verifiedUsEquityContractCache across multi-account same-ticker listings', async () => {
    let secdefSearchCalls = 0
    const ibkr = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/portfolio/U1/positions/0')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                ticker: 'DUAL',
                conid: 100,
                assetClass: 'STK',
                listingExchange: 'NYSE',
                currency: 'USD',
                position: 10,
                mktPrice: 50,
                mktValue: 500
              }
            ])
          }
        }
        if (req.url.includes('/portfolio/U2/positions/0')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                ticker: 'DUAL',
                conid: 200,
                assetClass: 'STK',
                listingExchange: 'LSE',
                currency: 'GBP',
                position: 20,
                mktPrice: 40,
                mktValue: 800
              }
            ])
          }
        }
        if (req.url.includes('/iserver/secdef/search')) {
          secdefSearchCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 100,
                symbol: 'DUAL',
                secType: 'STK',
                listingExchange: 'NYSE',
                currency: 'USD'
              },
              {
                conid: 200,
                symbol: 'DUAL',
                secType: 'STK',
                listingExchange: 'LSE',
                currency: 'GBP'
              }
            ])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    // Load positions from Account 1 (NYSE conid=100) and Account 2 (LSE conid=200)
    await ibkr.getLivePositions('U1')
    await ibkr.getLivePositions('U2')

    // resolveContract MUST perform full US STK verification (NEVER reuse Account 2 LSE conid=200!)
    const resolved = await ibkr.resolveContract('DUAL', 'STK')
    expect(secdefSearchCalls).toBe(1)
    expect(resolved).not.toBeNull()
    expect(resolved?.conid).toBe('100')
    expect(resolved?.exchange).toBe('NYSE')
    expect(resolved?.currency).toBe('USD')
  })

  it('Final Audit [P0 #7]: Schwab sync resolves accountNumbers first, rejects unmatched 2-account hash, and prohibits calibration when scopes are disabled', async () => {
    const dir = makeTempDir('gildstep-final-p0-7-')
    const dbPath = path.join(dir, 'ledger.db')
    const engine = new SqliteEngine(dbPath)
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab Main',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })

    const fetchedUrls: string[] = []
    const syncSvc = new BrokerSyncService({
      securityDir: dir,
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        fetchedUrls.push(url)
        if (url === 'https://api.schwabapi.com/trader/v1/accounts/accountNumbers') {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                { accountNumber: '100001', hashValue: 'HASH_ACC_1' },
                { accountNumber: '200002', hashValue: 'HASH_ACC_2' }
              ])
          }
        }
        if (url.startsWith('https://api.schwabapi.com/trader/v1/accounts')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '100001',
                    currentBalances: { currency: 'USD', cashBalance: 100.0 },
                    positions: []
                  }
                },
                {
                  securitiesAccount: {
                    accountNumber: '200002',
                    currentBalances: { currency: 'USD', cashBalance: 200.0 },
                    positions: []
                  }
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })

    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. Unmatched hash on 2-account ($100 + $200) payload MUST throw BROKER_ACCOUNT_UNMATCHED (NEVER $300!)
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-valid',
      schwabAccountHash: 'HASH_DOES_NOT_EXIST'
    })
    await expect(
      syncSvc.fetchPreview(repos, engine, { provider: 'schwab', targetAccountId: acct.id }, ctx)
    ).rejects.toThrow(/BROKER_ACCOUNT_UNMATCHED/i)

    // 2. Valid hash HASH_ACC_1 with `positions: false` MUST omit `?fields=positions` AND prohibit cash calibration!
    fs.writeFileSync(
      path.join(dir, 'broker-live-config.json'),
      JSON.stringify({
        version: 1,
        readableScopes: {
          schwab: { accountsAndBalances: true, positions: false, transactions: false }
        }
      }),
      'utf-8'
    )
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-valid',
      schwabAccountHash: 'HASH_ACC_1'
    })
    fetchedUrls.length = 0
    const partialPreview = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      ctx
    )
    expect(fetchedUrls).toContain('https://api.schwabapi.com/trader/v1/accounts')
    expect(fetchedUrls.some((u) => u.includes('fields=positions'))).toBe(false)
    expect(partialPreview.cashDiffs[0].brokerBalanceMinor).toBe(10_000) // Strictly $100 (Account 1 only!)

    const partialCommit = syncSvc.commitPreview(
      repos,
      engine,
      {
        previewToken: partialPreview.previewToken,
        selectedTxIndices: [],
        applyCashCalibration: true
      },
      ctx
    )
    expect(partialCommit.calibratedCurrencies).toEqual([])
    expect(repos.portfolio.listCashBalances().filter((b) => b.accountId === acct.id)).toHaveLength(0)

    // 3. Disabled `accountsAndBalances` MUST ALSO write 0 cash calibration checkpoints!
    fs.writeFileSync(
      path.join(dir, 'broker-live-config.json'),
      JSON.stringify({
        version: 1,
        readableScopes: {
          schwab: { accountsAndBalances: false, positions: true, transactions: false }
        }
      }),
      'utf-8'
    )
    const noCashPreview = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      ctx
    )
    expect(noCashPreview.cashDiffs).toHaveLength(0)
    const noCashCommit = syncSvc.commitPreview(
      repos,
      engine,
      {
        previewToken: noCashPreview.previewToken,
        selectedTxIndices: [],
        applyCashCalibration: true
      },
      ctx
    )
    expect(noCashCommit.calibratedCurrencies).toEqual([])
    engine.close()
  })

  it('Final Audit [P0 #8]: IBKR Flex statement boundaries, ibExecID priority, canonical externalAccountRef & cross-platform MergeEngine dedup', async () => {
    const dir = makeTempDir('gildstep-final-p0-8-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR USD',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({
      securityDir: dir,
      safeStorage: makeMockSafeStorage()
    })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. Two <FlexStatement> boundaries preserve per-statement accountId & reject ambiguous multi-account import
    const multiAccountXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U111">
          <Trades><Trade symbol="AAPL" assetCategory="STK" currency="USD" quantity="5" tradePrice="100" buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-111" tradeID="TRD-111" /></Trades>
        </FlexStatement>
        <FlexStatement accountId="U222">
          <Trades><Trade symbol="MSFT" assetCategory="STK" currency="USD" quantity="3" tradePrice="400" buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-222" tradeID="TRD-222" /></Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const parsedMulti = parseIbkrFlexXml(multiAccountXml, 'multi.xml')
    expect(parsedMulti.brokerAccountIds).toEqual(['U111', 'U222'])
    expect(parsedMulti.transactions[0].brokerAccountId).toBe('U111')
    expect(parsedMulti.transactions[0].externalId).toBe('EX-111')
    expect(parsedMulti.transactions[1].brokerAccountId).toBe('U222')
    expect(parsedMulti.transactions[1].externalId).toBe('EX-222')

    await expect(
      syncSvc.fetchPreview(
        repos,
        engine,
        { provider: 'ibkr', targetAccountId: acct.id, rawContent: multiAccountXml, fileName: 'multi.xml' },
        ctx
      )
    ).rejects.toThrow(/AMBIGUOUS_MULTI_ACCOUNT_STATEMENT/i)

    // 2. Single-account Flex commit stores canonical broker accountId (`U777888`) & `ibExecID`, merging 1:1 with Android peer op!
    const singleAccountXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U777888">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="EXEC-9901" tradeID="TRD-9901" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const preview = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: singleAccountXml, fileName: 'single.xml' },
      ctx
    )
    const committed = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: preview.previewToken, selectedTxIndices: [0], applyCashCalibration: false },
      ctx
    )
    expect(committed.importedTxCount).toBe(1)

    const committedRow = engine.get<{
      id: string
      institution_code: string | null
      external_account_ref: string | null
      external_tx_id: string | null
    }>(
      `SELECT id, institution_code, external_account_ref, external_tx_id
       FROM ledger_events WHERE event_type = 'BUY' LIMIT 1`
    )
    expect(committedRow?.institution_code).toBe('ibkr')
    expect(committedRow?.external_account_ref).toBe('U777888') // Canonical IBKR accountId, NOT local UUID!
    expect(committedRow?.external_tx_id).toBe('EXEC-9901') // ibExecID prioritized over tradeID!

    // Simulate cross-platform MergeEngine merge: Desktop op (from committedRow) + Android peer op for the SAME trade!
    const sha256Hex = (input: string) => crypto.createHash('sha256').update(input, 'utf8').digest('hex')
    const createAccountOp = buildImmutableOperation({
      ledgerId: 'ledger-test-1',
      operationId: 'op-acct-1',
      actorId: 'desktop-dev-1',
      actorEpoch: 1,
      actorSequence: 1,
      hlc: '2026-12-10T09:00:00.000Z-0001-desktop-dev-1',
      businessDate: '2026-12-10',
      opType: 'ACCOUNT_CREATE',
      entityType: 'account',
      entityId: acct.id,
      recordedAtUtc: '2026-12-10T09:00:00.000Z',
      previousHash: '',
      sha256Hex,
      payload: { accountId: acct.id, name: 'IBKR USD', currency: 'USD', defaultTrackingMode: 'ledger' }
    })
    const desktopTradeOp = buildImmutableOperation({
      ledgerId: 'ledger-test-1',
      operationId: 'op-desktop-buy-1',
      actorId: 'desktop-dev-1',
      actorEpoch: 1,
      actorSequence: 2,
      hlc: '2026-12-10T10:00:00.000Z-0001-desktop-dev-1',
      businessDate: '2026-12-10',
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: committedRow!.id,
      recordedAtUtc: '2026-12-10T10:00:00.000Z',
      previousHash: createAccountOp.operationHash,
      sha256Hex,
      payload: {
        accountId: acct.id,
        instrumentId: 'US:AAPL',
        symbol: 'AAPL',
        market: 'US',
        currency: 'USD',
        quantity: '10',
        unitPrice: '100',
        grossAmount: '1000.00',
        fee: '0.00',
        tax: '0.00',
        institutionCode: committedRow!.institution_code,
        externalAccountRef: committedRow!.external_account_ref,
        externalTxId: committedRow!.external_tx_id,
        brokerOrderId: committedRow!.external_tx_id
      }
    })
    const androidTradeOp = buildImmutableOperation({
      ledgerId: 'ledger-test-1',
      operationId: 'op-android-buy-1',
      actorId: 'android-dev-1',
      actorEpoch: 1,
      actorSequence: 1,
      hlc: '2026-12-10T10:05:00.000Z-0001-android-dev-1',
      businessDate: '2026-12-10',
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'android-ev-1',
      recordedAtUtc: '2026-12-10T10:05:00.000Z',
      previousHash: '',
      sha256Hex,
      payload: {
        accountId: acct.id,
        instrumentId: 'US:AAPL',
        symbol: 'AAPL',
        market: 'US',
        currency: 'USD',
        quantity: '10',
        unitPrice: '100',
        grossAmount: '1000.00',
        fee: '0.00',
        tax: '0.00',
        institutionCode: 'ibkr',
        externalAccountRef: 'U777888',
        externalTxId: 'EXEC-9901',
        brokerOrderId: 'EXEC-9901'
      }
    })

    const merged = evaluateOperationLogState([createAccountOp, desktopTradeOp, androidTradeOp])
    expect(merged.conflicts).toHaveLength(0)
    const aaplHolding = Array.from(merged.holdingsByBucket.values()).find(
      (h) => h.accountId === acct.id && h.instrumentId === 'US:AAPL'
    )
    // Deterministic merge -> EXACTLY 10 shares & $1,000.00 (NEVER doubled to 20 shares / $2,000.00!)
    expect(aaplHolding?.quantityScaled).toBe(10n * 100_000_000n)
    expect(aaplHolding?.costBasisMinor).toBe(100_000n)
    engine.close()
  })

  it('Final Audit [P1 #1]: exact secType/conidex/status allowlists reject combo orders, missing secType & PENDING_CUSTOM_UNKNOWN with zero DELETE calls', async () => {
    const secDir = makeTempDir('gildstep-final-p1-1-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-ok',
      schwabAccountHash: 'HASH_S1'
    })

    let ibkrDeleteCalls = 0
    let schwabDeleteCalls = 0
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        if (req.method === 'DELETE') {
          ibkrDeleteCalls += 1
          return { status: 200, ok: true, text: '{}' }
        }
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U900', id: 'U900' }]) }
        }
        if (req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                {
                  orderId: '9101',
                  acct: 'U900',
                  ticker: 'AAPL',
                  conid: 265598,
                  conidex: '265598;;;265598/1',
                  secType: 'STK',
                  side: 'BUY',
                  status: 'Submitted'
                },
                {
                  orderId: '9102',
                  acct: 'U900',
                  ticker: 'AAPL',
                  conid: 265598,
                  side: 'BUY',
                  status: 'Submitted' // missing secType!
                },
                {
                  orderId: '9103',
                  acct: 'U900',
                  ticker: 'AAPL',
                  conid: 265598,
                  secType: 'STK',
                  side: 'BUY',
                  status: 'PENDING_CUSTOM_UNKNOWN'
                }
              ]
            })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      },
      schwabFetchImpl: async (url, init) => {
        if (init.method === 'DELETE') {
          schwabDeleteCalls += 1
          return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' }
        }
        if (url.includes('/trader/v1/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '7777', hashValue: 'HASH_S1' }])
          }
        }
        if (url.includes('/trader/v1/accounts?fields=positions')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '7777',
                    currentBalances: { cashBalance: 1000, liquidationValue: 1000 },
                    positions: []
                  }
                }
              ])
          }
        }
        if (url.includes('/trader/v1/accounts/HASH_S1/orders')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  orderId: 8801,
                  status: 'PENDING_CUSTOM_UNKNOWN',
                  orderType: 'LIMIT',
                  orderStrategyType: 'SINGLE',
                  duration: 'DAY',
                  quantity: 5,
                  orderLegCollection: [
                    { instruction: 'BUY', quantity: 5, instrument: { assetType: 'EQUITY', symbol: 'AAPL' } }
                  ]
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Verify all 3 IBKR orders are rejected BEFORE any approval/DELETE!
    for (const orderId of ['9101', '9102', '9103']) {
      await expect(
        hub.requestLiveTradeApproval({
          provider: 'ibkr',
          accountId: 'U900',
          action: 'CANCEL',
          orderId,
          symbol: 'AAPL'
        })
      ).rejects.toThrow(/unsupported|non-modifiable status/i)
    }

    // Verify Schwab PENDING_CUSTOM_UNKNOWN maps to UNKNOWN and rejects with 0 DELETE calls!
    const schwabSnap = await hub.getBrokerLiveSnapshot({ providers: ['schwab'] })
    expect(schwabSnap.workingOrders[0]?.status).toBe('UNKNOWN')
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'schwab',
        accountId: 'HASH_S1',
        action: 'CANCEL',
        orderId: '8801',
        symbol: 'AAPL'
      })
    ).rejects.toThrow(/non-modifiable status/i)

    expect(ibkrDeleteCalls).toBe(0)
    expect(schwabDeleteCalls).toBe(0)
  })

  it('Final Audit [P1 #5]: strict ZERO-HTTP scope gates for IBKR Gateway all-off, Schwab accounts-only, and IBKR option chains', async () => {
    const secDir = makeTempDir('gildstep-final-p1-5-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-live',
      schwabAccountHash: 'HASH_SCOPE_1'
    })

    const ibkrCalls: string[] = []
    const schwabCalls: string[] = []

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        ibkrCalls.push(`${req.method} ${req.url}`)
        return { status: 200, ok: true, text: '[]' }
      },
      schwabFetchImpl: async (url, init) => {
        schwabCalls.push(`${init.method} ${url}`)
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '1234', hashValue: 'HASH_SCOPE_1' }])
          }
        }
        if (url.endsWith('/trader/v1/accounts')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '1234',
                    currentBalances: { cashBalance: 500, liquidationValue: 500 }
                  }
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })

    // 1. All IBKR Gateway snapshot scopes OFF + Schwab accounts-only (positions: false, orders: false)
    hub.updateBrokerReadableScopes({
      ibkrGateway: {
        accountsAndBalances: false,
        positions: false,
        orders: false,
        contractInfo: false,
        quotes: true
      },
      schwab: {
        accountsAndBalances: true,
        positions: false,
        orders: false
      }
    })

    const snap = await hub.getBrokerLiveSnapshot({ providers: ['ibkr', 'schwab'] })
    // IBKR Gateway made ZERO HTTP calls (zero /portfolio/accounts, zero /iserver/accounts!)
    expect(ibkrCalls).toHaveLength(0)
    expect(snap.warnings.some((w) => w.includes('IBKR Client Portal Gateway: disabled_by_user'))).toBe(true)

    // Schwab called /trader/v1/accounts WITHOUT `?fields=positions`!
    expect(schwabCalls.some((c) => c.endsWith('/trader/v1/accounts'))).toBe(true)
    expect(schwabCalls.some((c) => c.includes('fields=positions'))).toBe(false)
    expect(snap.accounts.some((a) => a.provider === 'schwab')).toBe(true)
    expect(snap.positions).toHaveLength(0)

    // 2. IBKR option chain requires BOTH contractInfo AND quotes (0 HTTP calls if either is false!)
    const optNoContract = await hub.getBrokerOptionChain({ provider: 'ibkr', symbol: 'AAPL' })
    expect(optNoContract.calls).toHaveLength(0)
    expect(optNoContract.puts).toHaveLength(0)
    expect(ibkrCalls).toHaveLength(0)

    hub.updateBrokerReadableScopes({
      ibkrGateway: { contractInfo: true, quotes: false }
    })
    const optNoQuotes = await hub.getBrokerOptionChain({ provider: 'ibkr', symbol: 'AAPL' })
    expect(optNoQuotes.calls).toHaveLength(0)
    expect(optNoQuotes.puts).toHaveLength(0)
    expect(ibkrCalls).toHaveLength(0)
  })

  it('R2 Precision [P0 #1]: delayed tickleIbkrGateway on port 5009 is discarded after switch to port 5000, and What-If + order POST hit port 5000 only', async () => {
    const secDir = makeTempDir('gildstep-r2-p0-1-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })

    let releaseTickle!: () => void
    const tickleGate = new Promise<void>((resolve) => {
      releaseTickle = resolve
    })
    let tickleEntered!: () => void
    const tickleStarted = new Promise<void>((resolve) => {
      tickleEntered = resolve
    })

    const requestLog: Array<{ method: string; url: string }> = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        requestLog.push({ method: req.method, url: req.url })
        if (req.url.includes('/tickle')) {
          tickleEntered()
          await tickleGate
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              session: 'sess-5009',
              iserver: { authStatus: { authenticated: true, connected: true, competing: false } }
            })
          }
        }
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5000', id: 'U5000' }]) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2,000.00 USD', commission: '1.00 USD', total: '2,001.00 USD' }
            })
          }
        }
        if (req.url.endsWith('/iserver/account/U5000/orders') && req.method === 'POST') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ order_id: '705000', order_status: 'Submitted' }])
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    // Start on port 5009 and launch delayed keepalive
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5009' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    const ticklePromise = hub.tickleIbkrGateway()
    await tickleStarted

    // Switch gateway config to port 5000 while port 5009 tickle is still pending!
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    releaseTickle()
    const tickleRes = await ticklePromise
    expect(tickleRes.ok).toBe(false)
    // Persisted config MUST remain port 5000 (NEVER overwritten back to 5009!)
    expect(hub.getBrokerLiveConfig().ibkrGateway.baseUrl).toBe('https://127.0.0.1:5000')

    const approvals: BrokerPendingTradeApproval[] = []
    hub.onTradeApprovalRequested((a) => approvals.push(a))
    const reqRes = await hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U5000',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })
    const receipt = await hub.resolveLiveTradeApproval({
      approvalId: reqRes.approvalId,
      nonce: approvals[0].nonce,
      decision: 'approve',
      humanConfirmedCheckbox: true
    })
    expect(receipt.status).toBe('approved_executed')
    expect(receipt.brokerOrderId).toBe('705000')

    const whatIfCalls = requestLog.filter((r) => r.url.includes('/orders/whatif'))
    const orderPosts = requestLog.filter((r) => r.method === 'POST' && r.url.endsWith('/iserver/account/U5000/orders'))
    expect(whatIfCalls).toHaveLength(1)
    expect(whatIfCalls[0].url).toContain('https://127.0.0.1:5000/')
    expect(orderPosts).toHaveLength(1)
    expect(orderPosts[0].url).toContain('https://127.0.0.1:5000/')
    expect(requestLog.filter((r) => r.url.includes(':5009') && (r.url.includes('/whatif') || r.url.includes('/orders')))).toHaveLength(0)
  })

  it('R2 Precision [P0 #2]: fetchSchwabApiSnapshot captures generation before reading secrets and blocks delayed 401 refresh/persist after clearSecrets', async () => {
    const dir = makeTempDir('gildstep-r2-p0-2-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab Revoke Test',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })

    let releaseAccountsGet!: () => void
    const accountsGetGate = new Promise<void>((resolve) => {
      releaseAccountsGet = resolve
    })
    let accountsGetEntered!: () => void
    const accountsGetStarted = new Promise<void>((resolve) => {
      accountsGetEntered = resolve
    })
    let oauthRefreshCalls = 0
    const safeStorage = makeMockSafeStorage()

    const syncSvc = new BrokerSyncService({
      securityDir: dir,
      safeStorage,
      fetchImpl: async (url) => {
        if (url === 'https://api.schwabapi.com/v1/oauth/token') {
          oauthRefreshCalls += 1
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify({
                access_token: 'revived-zombie-token',
                refresh_token: 'revived-zombie-refresh',
                expires_in: 1800
              })
          }
        }
        if (url.includes('/trader/v1/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '1111', hashValue: 'HASH_1' }])
          }
        }
        if (url.includes('/trader/v1/accounts')) {
          accountsGetEntered()
          await accountsGetGate
          return {
            ok: false,
            status: 401,
            headers: new Headers(),
            text: async () => JSON.stringify({ message: 'expired' })
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })

    syncSvc.updateConfig({
      provider: 'schwab',
      schwabClientId: 'cid-a',
      schwabClientSecret: 'csec-a',
      schwabRefreshToken: 'rtok-a',
      schwabAccessToken: 'atok-a',
      schwabAccountHash: 'HASH_1'
    })

    const fetchPromise = syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 1 }
    )

    // Wait until /trader/v1/accounts GET is pending, then revoke Schwab secrets!
    await accountsGetStarted
    syncSvc.updateConfig({ provider: 'schwab', clearSecrets: true })
    releaseAccountsGet()

    await expect(fetchPromise).rejects.toThrow(/cleared|modified|not configured/i)
    expect(oauthRefreshCalls).toBe(0)

    // A brand-new BrokerSyncService instance reading disk MUST see empty Schwab credentials!
    const freshSvc = new BrokerSyncService({ securityDir: dir, safeStorage })
    const freshStatus = freshSvc.getStatus().providers.find((p) => p.provider === 'schwab')!
    expect(freshStatus.configured).toBe(false)
    await expect(freshSvc.getValidSchwabAccessToken()).rejects.toThrow(/requires a valid Access Token/i)
    engine.close()
  })

  it('R2 Precision [P0 #4]: distinct same-channel Flex executions E1 & E2 with identical date/qty/price commit both fills (10 shares, $1,000)', async () => {
    const dir = makeTempDir('gildstep-r2-p0-4-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR Fills',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    const twoIdenticalFillsXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U444555">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E1" tradeID="T1" />
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E2" tradeID="T2" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const preview = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: twoIdenticalFillsXml, fileName: 'fills.xml' },
      ctx
    )
    expect(preview.totalTransactionsParsed).toBe(2)
    expect(preview.newTransactionsCount).toBe(2)
    expect(preview.duplicateTransactionsCount).toBe(0)

    const committed = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: preview.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false },
      ctx
    )
    expect(committed.importedTxCount).toBe(2)

    const positions = repos.portfolio.listPositions().filter((p) => p.accountId === acct.id)
    expect(positions).toHaveLength(1)
    expect(positions[0].quantityScaled).toBe(10 * 100_000_000) // Exact 10 shares!
    const buySum = engine.get<{ total_gross: number; cnt: number }>(
      `SELECT COUNT(*) AS cnt, SUM(gross_amount_minor) AS total_gross FROM position_entries WHERE account_id = ?`,
      acct.id
    )
    expect(buySum?.cnt).toBe(2)
    expect(buySum?.total_gross).toBe(100_000) // Exact $1,000.00!

    // Re-importing E1 + a brand-new E3 (same 5 shares @ $100) deduplicates E1 and imports E3 cleanly!
    const secondBatchXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U444555">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E1" tradeID="T1" />
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E3" tradeID="T3" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const preview2 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: secondBatchXml, fileName: 'fills2.xml' },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(preview2.duplicateTransactionsCount).toBe(1) // E1 duplicated
    expect(preview2.newTransactionsCount).toBe(1) // E3 preserved!
    expect(preview2.transactions[0].duplicate).toBe(true)
    expect(preview2.transactions[1].duplicate).toBe(false)
    engine.close()
  })

  it('R2 Precision [P0 #6]: empty or whitespace ibExecID falls back to tradeID and merges deterministically with Android to 10 shares / $1,000', async () => {
    const dir = makeTempDir('gildstep-r2-p0-6-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR Empty ExecID',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    const emptyExecIdXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U888999">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="" tradeID="TRD-999" />
            <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="2" tradePrice="400.00" proceeds="-800.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="   " tradeID="TRD-998" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const parsed = parseIbkrFlexXml(emptyExecIdXml, 'empty-exec.xml')
    expect(parsed.transactions[0].externalId).toBe('TRD-999')
    expect(parsed.transactions[1].externalId).toBe('TRD-998')

    const preview = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: emptyExecIdXml, fileName: 'empty-exec.xml' },
      ctx
    )
    syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: preview.previewToken, selectedTxIndices: [0], applyCashCalibration: false },
      ctx
    )
    const row = engine.get<{
      id: string
      institution_code: string | null
      external_account_ref: string | null
      external_tx_id: string | null
    }>(`SELECT id, institution_code, external_account_ref, external_tx_id FROM ledger_events WHERE event_type = 'BUY' LIMIT 1`)
    expect(row?.external_tx_id).toBe('TRD-999')
    expect(row?.external_account_ref).toBe('U888999')

    const sha256Hex = (input: string) => crypto.createHash('sha256').update(input, 'utf8').digest('hex')
    const acctOp = buildImmutableOperation({
      ledgerId: 'ledger-r2-6',
      operationId: 'op-acct-r2-6',
      actorId: 'desktop-1',
      actorEpoch: 1,
      actorSequence: 1,
      hlc: '2026-12-10T09:00:00.000Z-0001-desktop-1',
      businessDate: '2026-12-10',
      opType: 'ACCOUNT_CREATE',
      entityType: 'account',
      entityId: acct.id,
      recordedAtUtc: '2026-12-10T09:00:00.000Z',
      previousHash: '',
      sha256Hex,
      payload: { accountId: acct.id, name: 'IBKR Empty ExecID', currency: 'USD', defaultTrackingMode: 'ledger' }
    })
    const desktopOp = buildImmutableOperation({
      ledgerId: 'ledger-r2-6',
      operationId: 'op-desk-r2-6',
      actorId: 'desktop-1',
      actorEpoch: 1,
      actorSequence: 2,
      hlc: '2026-12-10T10:00:00.000Z-0001-desktop-1',
      businessDate: '2026-12-10',
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: row!.id,
      recordedAtUtc: '2026-12-10T10:00:00.000Z',
      previousHash: acctOp.operationHash,
      sha256Hex,
      payload: {
        accountId: acct.id,
        instrumentId: 'US:AAPL',
        symbol: 'AAPL',
        market: 'US',
        currency: 'USD',
        quantity: '10',
        unitPrice: '100',
        grossAmount: '1000.00',
        fee: '0.00',
        tax: '0.00',
        institutionCode: row!.institution_code,
        externalAccountRef: row!.external_account_ref,
        externalTxId: row!.external_tx_id,
        brokerOrderId: row!.external_tx_id
      }
    })
    const androidOp = buildImmutableOperation({
      ledgerId: 'ledger-r2-6',
      operationId: 'op-and-r2-6',
      actorId: 'android-1',
      actorEpoch: 1,
      actorSequence: 1,
      hlc: '2026-12-10T10:05:00.000Z-0001-android-1',
      businessDate: '2026-12-10',
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'and-ev-r2-6',
      recordedAtUtc: '2026-12-10T10:05:00.000Z',
      previousHash: '',
      sha256Hex,
      payload: {
        accountId: acct.id,
        instrumentId: 'US:AAPL',
        symbol: 'AAPL',
        market: 'US',
        currency: 'USD',
        quantity: '10',
        unitPrice: '100',
        grossAmount: '1000.00',
        fee: '0.00',
        tax: '0.00',
        institutionCode: 'ibkr',
        externalAccountRef: 'U888999',
        externalTxId: 'TRD-999',
        brokerOrderId: 'TRD-999'
      }
    })

    const merged = evaluateOperationLogState([acctOp, desktopOp, androidOp])
    expect(merged.conflicts).toHaveLength(0)
    const aapl = Array.from(merged.holdingsByBucket.values()).find(
      (h) => h.accountId === acct.id && h.instrumentId === 'US:AAPL'
    )
    expect(aapl?.quantityScaled).toBe(10n * 100_000_000n)
    expect(aapl?.costBasisMinor).toBe(100_000n)
    engine.close()
  })

  it('R2 Precision [P1 #1 & P1 #2 Desktop]: IBKR resolveContract binds to gatewayGeneration and rejects generic exchange without explicit listingExchange', async () => {
    // 1. [P1 #1] Slow lookup on Gateway A -> configure() switches to Gateway B -> rejects BROKER_SESSION_CHANGED & leaves cache empty
    let releaseSlowLookup!: () => void
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowLookup = resolve
    })
    let slowEntered!: () => void
    const slowStarted = new Promise<void>((resolve) => {
      slowEntered = resolve
    })
    const seenUrls: string[] = []

    const ibkrGen = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        seenUrls.push(req.url)
        if (req.url.includes(':5000') && req.url.includes('/secdef/search')) {
          slowEntered()
          await slowGate
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 11111, symbol: 'SLOW', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes(':5001') && req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 22222, symbol: 'SLOW', secType: 'STK', listingExchange: 'NYSE', currency: 'USD' }
            ])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    const slowPromise = ibkrGen.resolveContract('SLOW', 'STK')
    await slowStarted
    ibkrGen.configure({ baseUrl: 'https://127.0.0.1:5001' })
    releaseSlowLookup()

    await expect(slowPromise).rejects.toThrow(/configuration changed/i)
    // Cache stayed empty -> Gateway B performs a fresh lookup on port 5001 and gets conid 22222!
    const freshResolved = await ibkrGen.resolveContract('SLOW', 'STK')
    expect(freshResolved?.conid).toBe('22222')
    expect(freshResolved?.exchange).toBe('NYSE')
    expect(seenUrls.some((u) => u.includes(':5001/v1/api/iserver/secdef/search'))).toBe(true)

    // 2. [P1 #2 Desktop] Reject generic `exchange: "NYSE"` without explicit `listingExchange`/`primaryExchange`,
    //    and fall back to `/iserver/secdef/info` when `/iserver/contract/{conid}/info` omits `listingExchange`!
    const ibkrListing = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search?symbol=AAA')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 123, symbol: 'AAA', assetClass: 'STK', exchange: 'NYSE', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/iserver/contract/123/info')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ conid: 123, symbol: 'AAA', instrument_type: 'STK', exchange: 'NYSE', currency: 'USD' })
          }
        }
        if (req.url.includes('/iserver/secdef/info') && req.url.includes('conid=123')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 123, symbol: 'AAA', assetClass: 'STK', exchange: 'NYSE', currency: 'USD' }])
          }
        }
        if (req.url.includes('/secdef/search?symbol=BBB')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 456, symbol: 'BBB', assetClass: 'STK', exchange: 'NYSE', currency: 'USD' }])
          }
        }
        if (req.url.includes('/iserver/contract/456/info')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ conid: 456, symbol: 'BBB', instrument_type: 'STK', exchange: 'NYSE', currency: 'USD' })
          }
        }
        if (req.url.includes('/iserver/secdef/info') && req.url.includes('conid=456')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 456, symbol: 'BBB', assetClass: 'STK', listingExchange: 'NYSE', currency: 'USD' }])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    // AAA has ONLY generic `exchange: "NYSE"` everywhere -> MUST REJECT!
    expect(await ibkrListing.resolveContract('AAA', 'STK')).toBeNull()
    // BBB omits `listingExchange` in `/contract/456/info` but `/secdef/info` provides explicit `listingExchange: "NYSE"` -> resolves!
    const resolvedBbb = await ibkrListing.resolveContract('BBB', 'STK')
    expect(resolvedBbb).toEqual({
      conid: '456',
      symbol: 'BBB',
      secType: 'STK',
      exchange: 'NYSE',
      currency: 'USD'
    })
  })

  it('R2 Precision [P1 #3 & P1 #4]: Schwab rejects missing assetType/orderStrategyType before DELETE, and prohibits calibration on initialBalances-only/missing positions', async () => {
    const dir = makeTempDir('gildstep-r2-p1-34-')
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-ok',
      schwabAccountHash: 'HASH_P13'
    })

    // 1. [P1 #3] Missing assetType OR missing orderStrategyType -> supportedForSingleLegEquity === false, 0 DELETEs!
    let schwabDeleteCalls = 0
    const hub = new BrokerLiveHubService({
      securityDir: dir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      schwabFetchImpl: async (url, init) => {
        if (init.method === 'DELETE') {
          schwabDeleteCalls += 1
          return { ok: true, status: 200, headers: new Headers(), text: async () => '{}' }
        }
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '3333', hashValue: 'HASH_P13' }])
          }
        }
        if (url.includes('/trader/v1/accounts?fields=positions')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '3333',
                    currentBalances: { cashBalance: 1000, liquidationValue: 1000 },
                    positions: []
                  }
                }
              ])
          }
        }
        if (url.includes('/trader/v1/accounts/HASH_P13/orders')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  orderId: 7701,
                  status: 'WORKING',
                  orderType: 'LIMIT',
                  orderStrategyType: 'SINGLE',
                  duration: 'DAY',
                  quantity: 5,
                  orderLegCollection: [{ instruction: 'BUY', quantity: 5, instrument: { symbol: 'AAPL' } }] // missing assetType!
                },
                {
                  orderId: 7702,
                  status: 'WORKING',
                  orderType: 'LIMIT',
                  duration: 'DAY', // missing orderStrategyType!
                  quantity: 5,
                  orderLegCollection: [
                    { instruction: 'BUY', quantity: 5, instrument: { assetType: 'EQUITY', symbol: 'AAPL' } }
                  ]
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    const snap = await hub.getBrokerLiveSnapshot({ providers: ['schwab'] })
    expect(snap.workingOrders).toHaveLength(2)
    expect(snap.workingOrders[0].supportedForSingleLegEquity).toBe(false)
    expect(snap.workingOrders[1].supportedForSingleLegEquity).toBe(false)

    for (const orderId of ['7701', '7702']) {
      await expect(
        hub.requestLiveTradeApproval({
          provider: 'schwab',
          accountId: 'HASH_P13',
          action: 'CANCEL',
          orderId,
          symbol: 'AAPL'
        })
      ).rejects.toThrow(/unsupported/i)
    }
    expect(schwabDeleteCalls).toBe(0)

    // 2. [P1 #4] Schwab response with ONLY initialBalances and omitted positions -> calibrationEligible === false, 0 checkpoints!
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab Partial',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const partialSyncSvc = new BrokerSyncService({
      securityDir: makeTempDir('gildstep-r2-p1-4-'),
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '4444', hashValue: 'HASH_P14' }])
          }
        }
        if (url.includes('/trader/v1/accounts')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '4444',
                    initialBalances: { currency: 'USD', cashBalance: 500.0 }
                    // currentBalances omitted AND positions omitted!
                  }
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    partialSyncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-p14',
      schwabAccountHash: 'HASH_P14'
    })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }
    const p14Preview = await partialSyncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      ctx
    )
    const p14Commit = partialSyncSvc.commitPreview(
      repos,
      engine,
      { previewToken: p14Preview.previewToken, selectedTxIndices: [], applyCashCalibration: true },
      ctx
    )
    expect(p14Commit.calibratedCurrencies).toEqual([])
    expect(repos.portfolio.listCashBalances().filter((b) => b.accountId === acct.id)).toHaveLength(0)
    engine.close()
  })

  it('R2 Precision [P1 #5]: enforces dependent readable scopes at transport boundary with ZERO HTTP calls', async () => {
    const secDir = makeTempDir('gildstep-r2-p1-5-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-s',
      schwabAccountHash: 'HASH_SCOPE_5'
    })

    const ibkrCalls: string[] = []
    const schwabCalls: string[] = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        ibkrCalls.push(`${req.method} ${req.url}`)
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5', id: 'U5' }]) }
        }
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              { conid: 265598, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
            ])
          }
        }
        if (req.url.includes('/orders/whatif')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              amount: { amount: '2,000.00 USD', commission: '1.00 USD', total: '2,001.00 USD' }
            })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      },
      schwabFetchImpl: async (url, init) => {
        schwabCalls.push(`${init.method} ${url}`)
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // 1. IBKR getBrokerLiveQuotes with quotes=true & contractInfo=false -> DISABLED_BY_USER, ZERO HTTP calls!
    hub.updateBrokerReadableScopes({
      ibkrGateway: { quotes: true, contractInfo: false }
    })
    await expect(
      hub.getBrokerLiveQuotes({ provider: 'ibkr', symbols: ['AAPL'] })
    ).rejects.toThrow(/disabled_by_user/i)
    expect(ibkrCalls).toHaveLength(0)

    // 2. All-disabled IBKR Gateway preview & approval -> DISABLED_BY_USER, ZERO HTTP calls!
    hub.updateBrokerReadableScopes({
      ibkrGateway: {
        accountsAndBalances: false,
        positions: false,
        orders: false,
        executionsAndTrades: false,
        quotes: false,
        priceHistory: false,
        contractInfo: false,
        fyiNotifications: false
      }
    })
    await expect(
      hub.previewBrokerOrderWhatIf({
        provider: 'ibkr',
        accountId: 'U5',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/disabled_by_user/i)
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U5',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/disabled_by_user/i)
    expect(ibkrCalls).toHaveLength(0)

    // 3. Schwab approval with accountsAndBalances=false -> DISABLED_BY_USER, ZERO HTTP calls!
    hub.updateBrokerReadableScopes({
      schwab: { accountsAndBalances: false, positions: false, orders: false, quotes: false }
    })
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'schwab',
        accountId: 'HASH_SCOPE_5',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 5,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/disabled_by_user/i)
    expect(schwabCalls).toHaveLength(0)

    // 4. IBKR What-If preview with accountsAndBalances=true, contractInfo=true, quotes=false -> skips marketdata/snapshot!
    hub.updateBrokerReadableScopes({
      ibkrGateway: { accountsAndBalances: true, contractInfo: true, quotes: false }
    })
    const previewNoQuotes = await hub.previewBrokerOrderWhatIf({
      provider: 'ibkr',
      accountId: 'U5',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })
    expect(previewNoQuotes.estimatedAmountMinor).toBe(200_000)
    expect(ibkrCalls.some((c) => c.includes('/marketdata/snapshot'))).toBe(false)
  })

  it('R3 Surgical [P0 #1]: freezes session/endpoint before first await and rejects stale listAccounts after gateway switch', async () => {
    const secDir = makeTempDir('gildstep-r3-p0-1-')
    const syncSvc = new BrokerSyncService({
      securityDir: secDir,
      safeStorage: makeMockSafeStorage()
    })

    let release5009Accounts!: () => void
    const accounts5009Gate = new Promise<void>((resolve) => {
      release5009Accounts = resolve
    })
    let accounts5009Entered!: () => void
    const accounts5009Started = new Promise<void>((resolve) => {
      accounts5009Entered = resolve
    })

    const requestLog: Array<{ method: string; url: string }> = []
    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        requestLog.push({ method: req.method, url: req.url })
        if (req.url.includes(':5009') && req.url.includes('/portfolio/accounts')) {
          accounts5009Entered()
          await accounts5009Gate
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5000', id: 'U5000' }]) }
        }
        if (req.url.includes(':5000') && req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U4444', id: 'U4444' }]) }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5009' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Start approval request on port 5009 -> blocks inside listAccounts()
    const staleApprovalPromise = hub.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U5000',
      action: 'BUY',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })
    await accounts5009Started

    // Switch gateway to port 5000 (whose ONLY account is U4444), then release stale port 5009 response (U5000)
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    release5009Accounts()

    await expect(staleApprovalPromise).rejects.toThrow(/session or endpoint changed/i)
    // Subsequent approval attempt for U5000 on port 5000 MUST query port 5000 and REJECT U5000!
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U5000',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/not in the current session's verified tradable IBKR accounts/i)

    expect(requestLog.filter((r) => r.method === 'POST' && r.url.includes(':5000') && r.url.includes('/orders'))).toHaveLength(0)
  })

  it('R3 Surgical [P0 #4]: secondary authoritative IDs dedup TRD-1 -> EX-1+TRD-1 (both directions) while preserving distinct fills E1/T1 + E2/T2', async () => {
    const dir = makeTempDir('gildstep-r3-p0-4-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR Alias Test',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. Import TRD-1 (no ibExecID) -> 10 shares, $1,000
    const xml1 = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-1" ibOrderID="ORD-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const p1 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: xml1, fileName: 'b1.xml' },
      ctx
    )
    expect(syncSvc.commitPreview(repos, engine, { previewToken: p1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, ctx).importedTxCount).toBe(1)

    // 2. Later Flex statement arrives with ibExecID="EX-1" + tradeID="TRD-1" -> deduplicated via secondary ID TRD-1!
    const xml2 = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" tradeID="TRD-1" ibOrderID="ORD-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const p2 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: xml2, fileName: 'b2.xml' },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(p2.duplicateTransactionsCount).toBe(1)
    expect(p2.newTransactionsCount).toBe(0)

    const aaplPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'AAPL')
    expect(aaplPos?.quantityScaled).toBe(10 * 100_000_000)

    // 3. Reverse direction: import EX-2 + TRD-2 (MSFT 5 shares), then restart service & import TRD-2 alone -> stays 5 shares!
    const xml3 = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="200.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-2" tradeID="TRD-2" ibOrderID="ORD-2" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const p3 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: xml3, fileName: 'b3.xml' },
      { ...ctx, ledgerMutationRevision: 3 }
    )
    expect(syncSvc.commitPreview(repos, engine, { previewToken: p3.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, { ...ctx, ledgerMutationRevision: 3 }).importedTxCount).toBe(1)

    const restartedSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const xml4 = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="200.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-2" ibOrderID="ORD-2" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const p4 = await restartedSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: xml4, fileName: 'b4.xml' },
      { ...ctx, ledgerMutationRevision: 4 }
    )
    expect(p4.duplicateTransactionsCount).toBe(1)
    expect(p4.newTransactionsCount).toBe(0)

    // 4. Distinct fills E1/T1 and E2/T2 sharing the same ibOrderID="ORD-SHARED" BOTH commit (10 shares NVDA)!
    const xml5 = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="NVDA" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E1" tradeID="T1" ibOrderID="ORD-SHARED" />
            <Trade symbol="NVDA" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="E2" tradeID="T2" ibOrderID="ORD-SHARED" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const p5 = await restartedSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: xml5, fileName: 'b5.xml' },
      { ...ctx, ledgerMutationRevision: 5 }
    )
    expect(p5.newTransactionsCount).toBe(2)
    expect(restartedSvc.commitPreview(repos, engine, { previewToken: p5.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false }, { ...ctx, ledgerMutationRevision: 5 }).importedTxCount).toBe(2)
    const nvdaPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'NVDA')
    expect(nvdaPos?.quantityScaled).toBe(10 * 100_000_000)
    engine.close()
  })

  it('R3 Surgical [P0 #5]: Desktop MergeEngine & SQLite materialization map superseded duplicate event IDs on REVERSAL -> 0 shares & non-null reverses_event_id', () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const sharedKey = crypto.randomBytes(32)

    const makeNode = (name: string, platform: 'windows' | 'android') => {
      const engine = new SqliteEngine(':memory:')
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'USD' })
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        '2026-12-10T09:00:00.000Z'
      )
      const bundle = createGildstepSyncEngine({
        engine,
        displayName: name,
        platform,
        initialMasterKey: sharedKey
      })
      return { engine, bundle }
    }

    const devA = makeNode('Desktop-A', 'windows')
    const devB = makeNode('Android-B', 'android')
    devA.bundle.deviceRegistry.registerTrustedDevice(
      devB.bundle.deviceRegistry.getTrustedDevice(devB.bundle.identity.deviceId)!
    )
    devB.bundle.deviceRegistry.registerTrustedDevice(
      devA.bundle.deviceRegistry.getTrustedDevice(devA.bundle.identity.deviceId)!
    )

    const acctId = 'acct-merge-rev-1'
    devA.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devA.bundle.identity.deviceId,
      actorEpoch: devA.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devA.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devA.bundle.keyManager,
      opType: 'ACCOUNT_CREATE',
      entityType: 'account',
      entityId: acctId,
      businessDate: '2026-12-10',
      payload: { accountId: acctId, name: 'IBKR Sync', currency: 'USD', defaultTrackingMode: 'ledger' }
    })

    const sharedTradePayload = {
      accountId: acctId,
      instrumentId: 'US:AAPL',
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      quantity: '10',
      unitPrice: '100',
      grossAmount: '1000.00',
      fee: '0.00',
      tax: '0.00',
      institutionCode: 'ibkr',
      externalAccountRef: 'U900',
      externalTxId: 'EXEC-55',
      brokerOrderId: 'EXEC-55'
    }

    const opBuyA = devA.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devA.bundle.identity.deviceId,
      actorEpoch: devA.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devA.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devA.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-win-or-dup-A',
      businessDate: '2026-12-10',
      payload: sharedTradePayload
    })
    const opBuyB = devB.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devB.bundle.identity.deviceId,
      actorEpoch: devB.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devB.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devB.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-win-or-dup-B',
      businessDate: '2026-12-10',
      payload: sharedTradePayload
    })

    // Determine exact winning & superseded event IDs by operationHash sort order
    const [winnerOp, dupOp] = [opBuyA, opBuyB].sort((a, b) =>
      a.operationHash.localeCompare(b.operationHash)
    )
    const revIssuer = dupOp.actorId === devA.bundle.identity.deviceId ? devA : devB
    const opRevDup = revIssuer.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: revIssuer.bundle.identity.deviceId,
      actorEpoch: revIssuer.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: revIssuer.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: revIssuer.bundle.keyManager,
      opType: 'REVERSAL',
      entityType: 'ledger_event',
      entityId: 'evt-rev-dup-1',
      businessDate: '2026-12-10',
      payload: {
        reversesEventId: dupOp.entityId,
        reason: 'Reverse superseded duplicate broker event'
      }
    })

    // Ingest all ops into Desktop node A (real MergeEngine + SQLite materialization!)
    const incomingForA = [opBuyB, ...(revIssuer === devB ? [opRevDup] : [])]
    devA.bundle.mergeEngine.ingestOperations(incomingForA, { transportId: 'lan' })
    const finalState = devA.bundle.mergeEngine.rebuildStateAndPersist()

    expect(finalState.conflicts).toHaveLength(0)
    expect(finalState.duplicateEventIdToCanonical.get(dupOp.entityId)).toBe(winnerOp.entityId)
    const holding = Array.from(finalState.holdingsByBucket.values()).find(
      (h) => h.accountId === acctId && h.instrumentId === 'US:AAPL'
    )
    expect(holding?.quantityScaled ?? 0n).toBe(0n)

    // Verify Desktop SQLite ledger_events & position_entries materialized reversal targeting winnerOp.entityId!
    const revRow = devA.engine.get<{ reverses_event_id: string | null }>(
      `SELECT reverses_event_id FROM ledger_events WHERE event_type = 'REVERSAL' LIMIT 1`
    )
    expect(revRow?.reverses_event_id).toBe(winnerOp.entityId)
    const netQtyRow = devA.engine.get<{ net_qty: number | null }>(
      `SELECT SUM(quantity_delta_scaled) AS net_qty FROM position_entries WHERE account_id = ?`,
      acctId
    )
    expect(netQtyRow?.net_qty ?? 0).toBe(0)

    devA.engine.close()
    devB.engine.close()
  })

  it('R3 Surgical [P0 #6]: unnumbered Schwab API tx preserves non-authoritative provenance across shifted ordinals, and IBKR Flex uses exact ibExecID > tradeID > transactionID', async () => {
    const dir = makeTempDir('gildstep-r3-p0-6-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab Unnumbered',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })

    const unnumberedAaplTx = {
      // activityId intentionally omitted!
      type: 'TRADE',
      tradeDate: '2026-12-10T15:00:00+0000',
      description: 'BUY AAPL',
      netAmount: -1000.0,
      currency: 'USD',
      transferItems: [
        {
          amount: 10,
          price: 100.0,
          cost: -1000.0,
          positionEffect: 'OPENING',
          instrument: { assetType: 'EQUITY', symbol: 'AAPL', description: 'APPLE INC' }
        }
      ]
    }
    const prependedMsftTx = {
      type: 'TRADE',
      tradeDate: '2026-12-09T15:00:00+0000',
      description: 'BUY MSFT',
      netAmount: -400.0,
      currency: 'USD',
      transferItems: [
        {
          amount: 1,
          price: 400.0,
          cost: -400.0,
          positionEffect: 'OPENING',
          instrument: { assetType: 'EQUITY', symbol: 'MSFT', description: 'MICROSOFT CORP' }
        }
      ]
    }

    let txPayload: unknown[] = [unnumberedAaplTx]
    const syncSvc = new BrokerSyncService({
      securityDir: dir,
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '6666', hashValue: 'HASH_UNNUM' }])
          }
        }
        if (url.includes('/trader/v1/accounts/HASH_UNNUM/transactions')) {
          return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify(txPayload) }
        }
        if (url.includes('/trader/v1/accounts')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '6666',
                    currentBalances: { currency: 'USD', cashBalance: 500.0 },
                    positions: []
                  }
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-unnum',
      schwabAccountHash: 'HASH_UNNUM'
    })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. Import unnumbered AAPL trade -> commits 10 shares with external_tx_id = NULL (non-authoritative!)
    const p1 = await syncSvc.fetchPreview(repos, engine, { provider: 'schwab', targetAccountId: acct.id }, ctx)
    expect(p1.transactions[0].tx.externalIdAuthoritative).toBe(false)
    expect(syncSvc.commitPreview(repos, engine, { previewToken: p1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, ctx).importedTxCount).toBe(1)

    const savedRow = engine.get<{ external_tx_id: string | null }>(
      `SELECT external_tx_id FROM ledger_events WHERE event_type = 'BUY' LIMIT 1`
    )
    expect(savedRow?.external_tx_id).toBeNull()

    // 2. Prepend another unnumbered row (shifting schwab-api-...-1 -> schwab-api-...-2!) -> AAPL stays 10 shares!
    txPayload = [prependedMsftTx, unnumberedAaplTx]
    const p2 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(p2.transactions[0].tx.symbol).toBe('MSFT')
    expect(p2.transactions[0].duplicate).toBe(false)
    expect(p2.transactions[1].tx.symbol).toBe('AAPL')
    expect(p2.transactions[1].duplicate).toBe(true)

    syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: p2.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    const aaplPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'AAPL')
    expect(aaplPos?.quantityScaled).toBe(10 * 100_000_000) // Strictly 10 shares (NOT 20!)

    // 3. Verify IBKR Flex trade ID precedence strictly `firstNonBlank(ibExecID, tradeID, transactionID)` (NEVER shared ibOrderID!)
    const flexPrecedenceXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U777">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" currency="USD" quantity="10" tradePrice="100" buySell="BUY" tradeDate="2026-12-10" ibExecID="" tradeID="" transactionID="TX-1" ibOrderID="ORDER-1" />
            <Trade symbol="MSFT" assetCategory="STK" currency="USD" quantity="5" tradePrice="200" buySell="BUY" tradeDate="2026-12-10" ibExecID="" tradeID="" transactionID="" ibOrderID="ORDER-ONLY" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const parsedFlex = parseIbkrFlexXml(flexPrecedenceXml, 'prec.xml')
    expect(parsedFlex.transactions[0].externalId).toBe('TX-1')
    expect(parsedFlex.transactions[0].externalIdAuthoritative).toBe(true)
    expect(parsedFlex.transactions[1].externalIdAuthoritative).toBe(false)
    expect(parsedFlex.transactions[1].externalId).not.toBe('ORDER-ONLY')
    engine.close()
  })

  it('R3 Surgical [P1 #1 & P1 #2]: IBKR previewOrder blocks /whatif after mid-prewarm configure() switch, and resolveContract rejects primary LSE/GBP even if secondary returns NYSE/USD', async () => {
    // 1. [P1 #1] Hold marketdata/snapshot prewarm on port 5000 -> configure() to port 5009 -> 0 /whatif POSTs to 5009!
    let releasePrewarm!: () => void
    const prewarmGate = new Promise<void>((resolve) => {
      releasePrewarm = resolve
    })
    let prewarmEntered!: () => void
    const prewarmStarted = new Promise<void>((resolve) => {
      prewarmEntered = resolve
    })
    const seenReqs: Array<{ method: string; url: string }> = []

    const ibkrPrewarm = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        seenReqs.push({ method: req.method, url: req.url })
        if (req.url.includes('/marketdata/snapshot')) {
          prewarmEntered()
          await prewarmGate
          return { status: 200, ok: true, text: '[]' }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    const previewPromise = ibkrPrewarm.previewOrder('U5000', {
      provider: 'ibkr',
      accountId: 'U5000',
      action: 'BUY',
      symbol: 'AAPL',
      conid: '265598',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 200
    })
    await prewarmStarted
    ibkrPrewarm.configure({ baseUrl: 'https://127.0.0.1:5009' })
    releasePrewarm()

    await expect(previewPromise).rejects.toThrow(/configuration changed/i)
    expect(seenReqs.filter((r) => r.url.includes('/whatif'))).toHaveLength(0)

    // 2. [P1 #2] Primary /contract/777/info returns explicit LSE/GBP -> MUST REJECT immediately (secondary NYSE/USD MUST NEVER override!)
    let secdefInfoCalls = 0
    const ibkrConflict = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search?symbol=CONFLICT')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 777, symbol: 'CONFLICT', sections: [{ secType: 'STK' }] }])
          }
        }
        if (req.url.includes('/iserver/contract/777/info')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              conid: 777,
              symbol: 'CONFLICT',
              instrument_type: 'STK',
              listingExchange: 'LSE',
              currency: 'GBP'
            })
          }
        }
        if (req.url.includes('/iserver/secdef/info')) {
          secdefInfoCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 777,
                symbol: 'CONFLICT',
                assetClass: 'STK',
                listingExchange: 'NYSE',
                currency: 'USD'
              }
            ])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })

    expect(await ibkrConflict.resolveContract('CONFLICT', 'STK')).toBeNull()
    expect(secdefInfoCalls).toBe(0)
  })

  it('R3 Surgical [P1 #3 & P1 #4]: Schwab calibration uses authoritative cashBalance/totalCash only (never cashAvailableForTrading), and IBKR ticker getPriceHistory blocks when contractInfo=false with 0 HTTP calls', async () => {
    const dir = makeTempDir('gildstep-r3-p1-34-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab Cash Auth',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })

    let mockBalances: Record<string, unknown> = { totalCash: 100.0, cashAvailableForTrading: 250.0 }
    const syncSvc = new BrokerSyncService({
      securityDir: dir,
      safeStorage: makeMockSafeStorage(),
      fetchImpl: async (url) => {
        if (url.includes('/accounts/accountNumbers')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => JSON.stringify([{ accountNumber: '8888', hashValue: 'HASH_CASH' }])
          }
        }
        if (url.includes('/trader/v1/accounts/HASH_CASH/transactions')) {
          return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
        }
        if (url.includes('/trader/v1/accounts')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () =>
              JSON.stringify([
                {
                  securitiesAccount: {
                    accountNumber: '8888',
                    currentBalances: { currency: 'USD', ...mockBalances },
                    positions: []
                  }
                }
              ])
          }
        }
        return { ok: true, status: 200, headers: new Headers(), text: async () => '[]' }
      }
    })
    syncSvc.updateConfig({
      provider: 'schwab',
      schwabAccessToken: 'tok-cash',
      schwabAccountHash: 'HASH_CASH'
    })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. { totalCash: 100, cashAvailableForTrading: 250 } -> calibrates strictly to $100 (NEVER $250!)
    const p1 = await syncSvc.fetchPreview(repos, engine, { provider: 'schwab', targetAccountId: acct.id }, ctx)
    expect(p1.cashDiffs[0].brokerBalanceMinor).toBe(10_000)
    const c1 = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: p1.previewToken, selectedTxIndices: [], applyCashCalibration: true },
      ctx
    )
    expect(c1.calibratedCurrencies).toEqual(['USD'])
    const usdBal = repos.portfolio.listCashBalances().find((b) => b.accountId === acct.id && b.currency === 'USD')
    expect(usdBal?.totalMinor).toBe(10_000)

    // 2. { cashAvailableForTrading: 250 } ONLY (no cashBalance / totalCash) -> calibrationEligible === false!
    mockBalances = { cashAvailableForTrading: 250.0 }
    const p2 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    const c2 = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: p2.previewToken, selectedTxIndices: [], applyCashCalibration: true },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(c2.calibratedCurrencies).toEqual([])
    const usdBalAfter = repos.portfolio.listCashBalances().find((b) => b.accountId === acct.id && b.currency === 'USD')
    expect(usdBalAfter?.totalMinor).toBe(10_000) // Unchanged at $100!

    // 3. [P1 #4] IBKR ticker-based getPriceHistory with priceHistory=true, contractInfo=false -> disabled_by_user, 0 HTTP calls!
    const ibkrCalls: string[] = []
    const hub = new BrokerLiveHubService({
      securityDir: makeTempDir('gildstep-r3-p1-4-hub-'),
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        ibkrCalls.push(`${req.method} ${req.url}`)
        return { status: 200, ok: true, text: '[]' }
      }
    })
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    hub.updateBrokerReadableScopes({
      ibkrGateway: { priceHistory: true, contractInfo: false }
    })
    const histRes = await hub.getPriceHistory({
      provider: 'ibkr',
      symbol: 'AAPL',
      interval: '1d'
    })
    expect(histRes.bars).toEqual([])
    expect(histRes.sourceNote).toBe('disabled_by_user')
    expect(ibkrCalls).toHaveLength(0)
    engine.close()
  })

  it('R4 Closure [P0 #1 & P1 #3]: delayed getBrokerLiveSnapshot never pollutes verified accounts across gateway switch, and REPLACE working-order switch blocks /whatif on new gateway', async () => {
    // 1. [P0 #1] Delayed getBrokerLiveSnapshot on gateway A (5009 -> U5000) -> switch to B (5000 -> U4444 only)
    const secDir = makeTempDir('gildstep-r4-p0-1-')
    const syncSvc = new BrokerSyncService({ securityDir: secDir, safeStorage: makeMockSafeStorage() })
    let releaseSnapA!: () => void
    const snapAGate = new Promise<void>((resolve) => {
      releaseSnapA = resolve
    })
    let snapAEntered!: () => void
    const snapAStarted = new Promise<void>((resolve) => {
      snapAEntered = resolve
    })
    const seenReqs: Array<{ method: string; url: string }> = []

    const hub = new BrokerLiveHubService({
      securityDir: secDir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        seenReqs.push({ method: req.method, url: req.url })
        if (req.url.includes(':5009') && req.url.includes('/portfolio/accounts')) {
          snapAEntered()
          await snapAGate
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5000', id: 'U5000' }]) }
        }
        if (req.url.includes(':5000') && req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U4444', id: 'U4444' }]) }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })

    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5009' })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    const snapPromise = hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    await snapAStarted

    // Switch to gateway B (5000, only U4444) while A's snapshot is pending, then release A
    hub.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    releaseSnapA()
    await snapPromise

    // U5000 MUST NOT be accepted on gateway B, and 0 /whatif requests may hit gateway B!
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U5000',
        action: 'BUY',
        symbol: 'AAPL',
        quantity: 10,
        orderType: 'LMT',
        limitPrice: 200
      })
    ).rejects.toThrow(/not in the current session's verified tradable IBKR accounts/i)
    expect(seenReqs.filter((r) => r.url.includes(':5000') && r.url.includes('/whatif'))).toHaveLength(0)

    // 2. [P1 #3] Hold REPLACE verifyWorkingOrderForMutation on gateway A (5009) -> switch to B (5000) -> 0 /whatif to B!
    let releaseOrdersA!: () => void
    const ordersAGate = new Promise<void>((resolve) => {
      releaseOrdersA = resolve
    })
    let ordersAEntered!: () => void
    const ordersAStarted = new Promise<void>((resolve) => {
      ordersAEntered = resolve
    })
    const replaceReqs: Array<{ method: string; url: string }> = []
    const hub2 = new BrokerLiveHubService({
      securityDir: makeTempDir('gildstep-r4-p1-3-'),
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        replaceReqs.push({ method: req.method, url: req.url })
        if (req.url.includes('/portfolio/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify([{ accountId: 'U5000', id: 'U5000' }]) }
        }
        if (req.url.includes(':5009') && req.url.includes('/iserver/account/orders') && req.method === 'GET') {
          ordersAEntered()
          await ordersAGate
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              orders: [
                {
                  orderId: '55001',
                  acct: 'U5000',
                  ticker: 'AAPL',
                  conid: 265598,
                  secType: 'STK',
                  side: 'BUY',
                  orderType: 'LMT',
                  timeInForce: 'DAY',
                  totalSize: 10,
                  filledQuantity: 0,
                  remainingQuantity: 10,
                  price: 200,
                  status: 'Submitted'
                }
              ]
            })
          }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub2.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5009' })
    hub2.setLiveTradingBetaEnabled(true)
    hub2.setReadOnlyLock({ readOnlyLock: false })

    const replacePromise = hub2.requestLiveTradeApproval({
      provider: 'ibkr',
      accountId: 'U5000',
      action: 'REPLACE',
      orderId: '55001',
      symbol: 'AAPL',
      quantity: 10,
      orderType: 'LMT',
      limitPrice: 205
    })
    await ordersAStarted
    hub2.updateIbkrGatewayConfig({ enabled: true, baseUrl: 'https://127.0.0.1:5000' })
    releaseOrdersA()

    await expect(replacePromise).rejects.toThrow(/session or endpoint changed|gateway configuration changed/i)
    expect(replaceReqs.filter((r) => r.url.includes(':5000') && r.url.includes('/whatif'))).toHaveLength(0)
  })

  it('R4 Closure [P0 #2, P0 #3 & P0 #4]: namespaced aliases prevent actionID/tx-vs-trade collisions, persist transitive TRD-1 -> EX-1+TRD-1 -> EX-1, and preserve IBKR CSV AccountId across XML+CSV', async () => {
    const dir = makeTempDir('gildstep-r4-p0-234-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR Unified',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    // 1. [P0 #3a] $100 dividend (transactionID=D1, actionID=ACT-1) + -$30 withholding (transactionID=W1, actionID=ACT-1) -> net $70 cash!
    const divAndTaxXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <CashTransactions>
            <CashTransaction symbol="AAPL" currency="USD" amount="100.00" type="Dividends" dateTime="2026-12-10" transactionID="D1" actionID="ACT-1" description="AAPL CASH DIV" />
            <CashTransaction symbol="AAPL" currency="USD" amount="-30.00" type="Withholding Tax" dateTime="2026-12-10" transactionID="W1" actionID="ACT-1" description="AAPL US TAX" />
          </CashTransactions>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const pDiv = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: divAndTaxXml, fileName: 'div.xml' },
      ctx
    )
    expect(pDiv.newTransactionsCount).toBe(2)
    expect(pDiv.duplicateTransactionsCount).toBe(0)
    expect(
      syncSvc.commitPreview(repos, engine, { previewToken: pDiv.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false }, ctx).importedTxCount
    ).toBe(2)
    const usdCashAfterDiv = repos.portfolio.listCashBalances().find((b) => b.accountId === acct.id && b.currency === 'USD')
    expect(usdCashAfterDiv?.totalMinor).toBe(7_000) // Exact $70.00 ($100 - $30)!

    // 2. [P0 #3b] Distinct executions where one's transactionID ("900") equals another's tradeID ("900") -> BOTH preserved!
    const namespaceXml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" tradeID="900" />
            <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="5" tradePrice="100.00" proceeds="-500.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" tradeID="901" transactionID="900" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const pNs = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: namespaceXml, fileName: 'ns.xml' },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(pNs.newTransactionsCount).toBe(2)
    expect(pNs.duplicateTransactionsCount).toBe(0)
    expect(
      syncSvc.commitPreview(
        repos,
        engine,
        { previewToken: pNs.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false },
        { ...ctx, ledgerMutationRevision: 2 }
      ).importedTxCount
    ).toBe(2)
    const msftPosAfterNs = repos.portfolio
      .listPositions()
      .find((p) => p.accountId === acct.id && p.asset.symbol === 'MSFT')
    expect(msftPosAfterNs?.quantityScaled).toBe(10 * 1e8)
    // Re-previewing the exact same XML must now detect BOTH as duplicates via their separate `trade:900` & `tx:900` aliases!
    const pNsRe = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: namespaceXml, fileName: 'ns-re.xml' },
      { ...ctx, ledgerMutationRevision: 3 }
    )
    expect(pNsRe.newTransactionsCount).toBe(0)
    expect(pNsRe.duplicateTransactionsCount).toBe(2)

    // Adding an execution ID preserves trade identity. Removing the trade ID is forbidden.
    const step1Xml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const pS1 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: step1Xml, fileName: 's1.xml' },
      { ...ctx, ledgerMutationRevision: 3 }
    )
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pS1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, { ...ctx, ledgerMutationRevision: 3 }).importedTxCount).toBe(1)

    const step2Xml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" tradeID="TRD-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    const pS2 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: step2Xml, fileName: 's2.xml' },
      { ...ctx, ledgerMutationRevision: 4 }
    )
    expect(pS2.duplicateTransactionsCount).toBe(1)
    // Commit even with 0 newly selected rows -> atomically persists discovered alias `exec:EX-1` onto TRD-1!
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pS2.previewToken, selectedTxIndices: [], applyCashCalibration: false }, { ...ctx, ledgerMutationRevision: 4 }).importedTxCount).toBe(0)

    const freshSyncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const step3Xml = `
      <FlexQueryResponse>
        <FlexStatement accountId="U700">
          <Trades>
            <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
                   quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
                   buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" />
          </Trades>
        </FlexStatement>
      </FlexQueryResponse>
    `
    await expect(freshSyncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: step3Xml, fileName: 's3.xml' },
      { ...ctx, ledgerMutationRevision: 5 }
    )).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })

    // 4. [P0 #4] IBKR CSV for U700 with TRD-1 into same local account -> preserves brokerAccountId="U700", matches canonical aliases -> stays 10 AAPL shares & $1,000 debit!
    const ibkrCsv = [
      'ClientAccountID,AssetClass,Currency,Date/Time,Symbol,Buy/Sell,Quantity,T. Price,Proceeds,IBCommission,TradeID',
      'U700,STK,USD,2026-12-10,AAPL,BUY,10,100.00,-1000.00,0,TRD-1'
    ].join('\n')
    const pCsv = await freshSyncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: ibkrCsv, fileName: 'u700.csv' },
      { ...ctx, ledgerMutationRevision: 6 }
    )
    expect(pCsv.transactions[0].tx.brokerAccountId).toBe('U700')
    expect(pCsv.duplicateTransactionsCount).toBe(1)
    expect(pCsv.newTransactionsCount).toBe(0)

    const aaplPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'AAPL')
    expect(aaplPos?.quantityScaled).toBe(10 * 100_000_000)
    const aaplBuyGrossSum = engine.get<{ gross: number }>(
      `SELECT SUM(pe.gross_amount_minor) AS gross
       FROM position_entries pe
       JOIN ledger_events le ON le.id = pe.event_id
       JOIN assets a ON a.id = pe.asset_id
       WHERE pe.account_id = ? AND a.symbol = 'AAPL' AND le.event_type = 'BUY'`,
      acct.id
    )
    expect(aaplBuyGrossSum?.gross).toBe(100_000) // Strictly $1,000 BUY (NOT $2,000!)

    // Multi-account IBKR CSV MUST reject with AMBIGUOUS_MULTI_ACCOUNT_STATEMENT!
    const multiAcctCsv = [
      'ClientAccountID,AssetClass,Currency,Date/Time,Symbol,Buy/Sell,Quantity,T. Price,Proceeds,IBCommission,TradeID',
      'U700,STK,USD,2026-12-10,NVDA,BUY,5,100.00,-500.00,0,T-700',
      'U800,STK,USD,2026-12-10,NVDA,BUY,5,100.00,-500.00,0,T-800'
    ].join('\n')
    await expect(
      freshSyncSvc.fetchPreview(
        repos,
        engine,
        { provider: 'ibkr', targetAccountId: acct.id, rawContent: multiAcctCsv, fileName: 'multi.csv' },
        { ...ctx, ledgerMutationRevision: 7 }
      )
    ).rejects.toThrow(/AMBIGUOUS_MULTI_ACCOUNT_STATEMENT/i)
    engine.close()
  })

  it('R4 Closure [P1 #2]: Desktop MergeEngine materializes EDIT_ECONOMIC (12 shares) & EDIT_NON_ECONOMIC (note) targeting a superseded duplicate broker op identically to evaluated state', () => {
    const ledgerId = crypto.randomBytes(32).toString('hex')
    const sharedKey = crypto.randomBytes(32)

    const makeNode = (name: string, platform: 'windows' | 'android') => {
      const engine = new SqliteEngine(':memory:')
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'USD' })
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        '2026-12-10T09:00:00.000Z'
      )
      const bundle = createGildstepSyncEngine({
        engine,
        displayName: name,
        platform,
        initialMasterKey: sharedKey
      })
      return { engine, bundle }
    }

    const devA = makeNode('Desktop-A', 'windows')
    const devB = makeNode('Android-B', 'android')
    devA.bundle.deviceRegistry.registerTrustedDevice(
      devB.bundle.deviceRegistry.getTrustedDevice(devB.bundle.identity.deviceId)!
    )
    devB.bundle.deviceRegistry.registerTrustedDevice(
      devA.bundle.deviceRegistry.getTrustedDevice(devA.bundle.identity.deviceId)!
    )

    const acctId = 'acct-merge-edit-1'
    devA.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devA.bundle.identity.deviceId,
      actorEpoch: devA.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devA.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devA.bundle.keyManager,
      opType: 'ACCOUNT_CREATE',
      entityType: 'account',
      entityId: acctId,
      businessDate: '2026-12-10',
      payload: { accountId: acctId, name: 'IBKR Edit Sync', currency: 'USD', defaultTrackingMode: 'ledger' }
    })

    const sharedPayload = {
      accountId: acctId,
      instrumentId: 'US:AAPL',
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      quantity: '10',
      unitPrice: '100',
      grossAmount: '1000.00',
      fee: '0.00',
      tax: '0.00',
      institutionCode: 'ibkr',
      externalAccountRef: 'U901',
      externalTxId: 'EXEC-88',
      brokerOrderId: 'EXEC-88'
    }
    const opBuyA = devA.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devA.bundle.identity.deviceId,
      actorEpoch: devA.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devA.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devA.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-edit-A',
      businessDate: '2026-12-10',
      payload: sharedPayload
    })
    const opBuyB = devB.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: devB.bundle.identity.deviceId,
      actorEpoch: devB.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: devB.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: devB.bundle.keyManager,
      opType: 'BUY',
      entityType: 'ledger_event',
      entityId: 'evt-edit-B',
      businessDate: '2026-12-10',
      payload: sharedPayload
    })

    const [winnerOp, dupOp] = [opBuyA, opBuyB].sort((a, b) =>
      a.operationHash.localeCompare(b.operationHash)
    )
    const editIssuer = dupOp.actorId === devA.bundle.identity.deviceId ? devA : devB
    const opEditEcon = editIssuer.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: editIssuer.bundle.identity.deviceId,
      actorEpoch: editIssuer.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: editIssuer.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: editIssuer.bundle.keyManager,
      opType: 'EDIT_ECONOMIC',
      entityType: 'ledger_event',
      entityId: dupOp.entityId,
      businessDate: '2026-12-10',
      payload: {
        targetEntityId: dupOp.entityId,
        quantity: '12',
        unitPrice: '100',
        grossAmount: '1200.00'
      }
    })
    const opEditNote = editIssuer.bundle.operationStore.createSignedLocalOperation({
      ledgerId,
      actorId: editIssuer.bundle.identity.deviceId,
      actorEpoch: editIssuer.bundle.identity.actorEpoch,
      ed25519PrivateKeyRaw: editIssuer.bundle.identity.keys.ed25519PrivateKeyRaw,
      keyManager: editIssuer.bundle.keyManager,
      opType: 'EDIT_NON_ECONOMIC',
      entityType: 'ledger_event',
      entityId: dupOp.entityId,
      businessDate: '2026-12-10',
      payload: {
        targetEntityId: dupOp.entityId,
        note: 'edited-via-superseded-dup'
      }
    })

    const incomingForA = [
      opBuyB,
      ...(editIssuer === devB ? [opEditEcon, opEditNote] : [])
    ]
    devA.bundle.mergeEngine.ingestOperations(incomingForA, { transportId: 'lan' })
    const state = devA.bundle.mergeEngine.rebuildStateAndPersist()

    expect(state.conflicts).toHaveLength(0)
    const evalHolding = Array.from(state.holdingsByBucket.values()).find(
      (h) => h.accountId === acctId && h.instrumentId === 'US:AAPL'
    )
    expect(evalHolding?.quantityScaled).toBe(12n * 100_000_000n)

    // Persisted Desktop SQLite state MUST match evaluated state 1:1 (12 shares + updated note)!
    const sqlPos = devA.engine.get<{ qty: number; gross: number }>(
      `SELECT SUM(quantity_delta_scaled) AS qty, SUM(gross_amount_minor) AS gross FROM position_entries WHERE account_id = ?`,
      acctId
    )
    expect(sqlPos?.qty).toBe(12 * 100_000_000)
    expect(sqlPos?.gross).toBe(120_000)
    const sqlEv = devA.engine.get<{ note: string | null }>(
      `SELECT note FROM ledger_events WHERE id = ?`,
      winnerOp.entityId
    )
    expect(sqlEv?.note).toBe('edited-via-superseded-dup')

    devA.engine.close()
    devB.engine.close()
  })

  it('R4 Closure [P1 #5 & P1 #6]: IBKR matches primary contract/info by conid first (rejecting symbol/blank-alias OPT/LSE/GBP conflicts), and Schwab JSON file import rejects non-authoritative or conflicting cash fields', async () => {
    // 1. [P1 #5] Primary /contract/777/info has same conid=777 with symbol="OTHER", assetClass="", secType="OPT", listingExchange="LSE", currency="GBP"
    let secdefInfoCalls = 0
    const ibkr = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search?symbol=CONFLICT')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([{ conid: 777, symbol: 'CONFLICT', sections: [{ secType: 'STK' }] }])
          }
        }
        if (req.url.includes('/iserver/contract/777/info')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              conid: 777,
              symbol: 'OTHER',
              assetClass: '',
              secType: 'OPT',
              listingExchange: 'LSE',
              currency: 'GBP'
            })
          }
        }
        if (req.url.includes('/iserver/secdef/info')) {
          secdefInfoCalls += 1
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                conid: 777,
                symbol: 'CONFLICT',
                assetClass: 'STK',
                listingExchange: 'NYSE',
                currency: 'USD'
              }
            ])
          }
        }
        return { status: 200, ok: true, text: '[]' }
      }
    })
    expect(await ibkr.resolveContract('CONFLICT', 'STK')).toBeNull()
    expect(secdefInfoCalls).toBe(0)

    // 2. [P1 #6] Schwab JSON file imports: (a) cashAvailableForTrading=9999 only -> 0 calibration; (b) conflicting cashBalance=210 & totalCash=100 -> 0 calibration!
    const dir = makeTempDir('gildstep-r4-p1-6-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real',
      baseCurrency: 'USD',
      nowIso: '2026-12-14T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ??
      repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'Schwab File Import',
      institution: 'Charles Schwab',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }

    const availOnlyJson = JSON.stringify({
      securitiesAccount: {
        accountNumber: '1234',
        currentBalances: { currency: 'USD', cashAvailableForTrading: 9999.0 },
        positions: []
      }
    })
    const pAvail = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id, rawContent: availOnlyJson, fileName: 'avail.json' },
      ctx
    )
    expect(pAvail.cashDiffs).toHaveLength(0)
    const cAvail = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: pAvail.previewToken, selectedTxIndices: [], applyCashCalibration: true },
      ctx
    )
    expect(cAvail.calibratedCurrencies).toEqual([])
    expect(repos.portfolio.listCashBalances().filter((b) => b.accountId === acct.id)).toHaveLength(0)

    const conflictCashJson = JSON.stringify({
      securitiesAccount: {
        accountNumber: '1234',
        currentBalances: { currency: 'USD', cashBalance: 210.0, totalCash: 100.0 },
        positions: []
      }
    })
    const pConflict = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: acct.id, rawContent: conflictCashJson, fileName: 'conflict.json' },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(pConflict.cashDiffs).toHaveLength(0)
    const cConflict = syncSvc.commitPreview(
      repos,
      engine,
      { previewToken: pConflict.previewToken, selectedTxIndices: [], applyCashCalibration: true },
      { ...ctx, ledgerMutationRevision: 2 }
    )
    expect(cConflict.calibratedCurrencies).toEqual([])
    expect(repos.portfolio.listCashBalances().filter((b) => b.accountId === acct.id)).toHaveLength(0)
    engine.close()
  })

  it('R5 Closure [P0 #1]: IBKR verified accounts update immediately after /accounts even if /orders returns 503, and empty /accounts never promotes saved defaultAccountId', async () => {
    const dir = makeTempDir('gildstep-r5-p0-1-')
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    let ibkrAccounts: string[] = ['U5000']
    let ordersStatus = 200
    let whatIfCount = 0

    const hub = new BrokerLiveHubService({
      securityDir: dir,
      brokerSyncService: syncSvc,
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async (req) => {
        if (req.url.includes('/portfolio/accounts')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify(ibkrAccounts.map((id) => ({ id, accountId: id })))
          }
        }
        if (req.url.includes('/summary')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ netliquidation: { amount: 50000, currency: 'USD' } })
          }
        }
        if (req.url.includes('/positions/')) {
          return { status: 200, ok: true, text: '[]' }
        }
        if (req.url.includes('/iserver/account/orders')) {
          if (ordersStatus !== 200) {
            return { status: ordersStatus, ok: false, text: 'Service Unavailable' }
          }
          return { status: 200, ok: true, text: JSON.stringify({ orders: [] }) }
        }
        if (req.url.includes('/iserver/accounts')) {
          return { status: 200, ok: true, text: JSON.stringify({ accounts: ibkrAccounts }) }
        }
        if (req.url.includes('/iserver/account') && req.method === 'POST') {
          return { status: 200, ok: true, text: JSON.stringify({ set: true }) }
        }
        if (req.url.includes('/whatif')) {
          whatIfCount += 1
          return { status: 200, ok: true, text: JSON.stringify({ amount: { total: '100' } }) }
        }
        return { status: 200, ok: true, text: '{}' }
      }
    })
    hub.updateIbkrGatewayConfig({
      enabled: true,
      baseUrl: 'https://127.0.0.1:5000',
      allowSelfSignedLoopbackTls: true,
      defaultAccountId: 'U5000'
    })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })

    // Step 1: Initial snapshot verifies U5000
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })

    // Step 2: Refresh returns ONLY U4444 from /accounts while /orders fails with HTTP 503!
    ibkrAccounts = ['U4444']
    ordersStatus = 503
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })

    // Approval for obsolete U5000 MUST be rejected with 0 /whatif requests!
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U5000',
        action: 'BUY',
        symbol: 'AAPL',
        orderType: 'LMT',
        quantity: 1,
        limitPrice: 100
      })
    ).rejects.toThrow(/not in the current session's verified tradable/i)
    expect(whatIfCount).toBe(0)

    // Step 3: Empty /accounts=[] with saved defaultAccountId='U5000' MUST NOT promote defaultAccountId!
    ibkrAccounts = []
    ordersStatus = 200
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    await expect(
      hub.requestLiveTradeApproval({
        provider: 'ibkr',
        accountId: 'U5000',
        action: 'BUY',
        symbol: 'AAPL',
        orderType: 'LMT',
        quantity: 1,
        limitPrice: 100
      })
    ).rejects.toThrow(/not in the current session's verified tradable/i)
    expect(whatIfCount).toBe(0)
  })

  it('R5 Closure [P0 #2/#3, P0 #4, P0 #5, P1 #1 & P2 #1]: intra-batch alias persistence, alias-only commit, conflict quarantine, reversal reimport ownership, account-less CSV mapping & 1-cent Schwab cash conflict', async () => {
    const dir = makeTempDir('gildstep-r5-broker-sync-')
    const engine = new SqliteEngine(path.join(dir, 'ledger.db'))
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'USD', nowIso: '2026-12-10T10:00:00.000Z' })
    const repos = createRepositories(engine)
    const defaultGroup =
      repos.portfolio.listGroups().find((g) => g.scope === 'investment') ?? repos.portfolio.listGroups()[0]
    const acct = repos.portfolio.upsertAccount({
      name: 'IBKR R5',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: defaultGroup.id
    })
    const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
    let rev = 1
    const nextCtx = () => ({ profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: rev++ })

    // 1. [P0 #3] Intra-batch alias persistence: fresh statement containing BOTH TRD-1 and EX-1+TRD-1!
    const intraBatchXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-1" />
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" tradeID="TRD-1" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const c1 = nextCtx()
    const p1 = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: intraBatchXml, fileName: 'intra.xml' },
      c1
    )
    expect(p1.newTransactionsCount).toBe(1)
    expect(p1.duplicateTransactionsCount).toBe(1)
    expect(
      syncSvc.commitPreview(repos, engine, { previewToken: p1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, c1).importedTxCount
    ).toBe(1)

    // An execution-only file cannot replace a trade-ID template.
    const ex1OnlyXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    await expect(syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: ex1OnlyXml, fileName: 'ex1.xml' },
      nextCtx()
    )).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })

    // 2. [P1 #1] Account-less CSV with TRD-1 resolves unambiguous U700 mapping -> stays 10 shares!
    const acctLessCsv = [
      'AssetClass,Currency,Date/Time,Symbol,Buy/Sell,Quantity,T. Price,Proceeds,IBCommission,TradeID',
      'STK,USD,2026-12-10,AAPL,BUY,10,100.00,-1000.00,0,TRD-1'
    ].join('\n')
    const pCsvNoAcct = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'ibkr', targetAccountId: acct.id, rawContent: acctLessCsv, fileName: 'no-acct.csv' },
      nextCtx()
    )
    expect(pCsvNoAcct.newTransactionsCount).toBe(0)
    expect(pCsvNoAcct.duplicateTransactionsCount).toBe(1)

    // 3. [P0 #2] Duplicate-only preview discovering a new alias sets `newAliasCount = 1` & allows empty commit!
    const trdXXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="NVDA" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="2" tradePrice="100.00" proceeds="-200.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-X" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cX1 = nextCtx()
    const pX1 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: trdXXml, fileName: 'x1.xml' }, cX1)
    syncSvc.commitPreview(repos, engine, { previewToken: pX1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, cX1)

    const exTrdXXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="NVDA" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="2" tradePrice="100.00" proceeds="-200.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-X" tradeID="TRD-X" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cX2 = nextCtx()
    const pX2 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: exTrdXXml, fileName: 'x2.xml' }, cX2)
    expect(pX2.newTransactionsCount).toBe(0)
    expect(pX2.newAliasCount).toBe(1)
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pX2.previewToken, selectedTxIndices: [], applyCashCalibration: false }, cX2).importedTxCount).toBe(0)

    const exXOnlyXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="NVDA" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="2" tradePrice="100.00" proceeds="-200.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-X" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    await expect(syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: exXOnlyXml, fileName: 'x3.xml' }, nextCtx())).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })

    // 4. [P0 #4] Authoritative ID with contradictory economics (missing $1 commission) -> quarantined as conflict!
    const withCommXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="-1.00"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-C" tradeID="TRD-C" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cC1 = nextCtx()
    const pC1 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: withCommXml, fileName: 'c1.xml' }, cC1)
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pC1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, cC1).importedTxCount).toBe(1)

    const missingCommXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-C" tradeID="TRD-C" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cC2 = nextCtx()
    const pC2 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: missingCommXml, fileName: 'c2.xml' }, cC2)
    expect(pC2.newTransactionsCount).toBe(0)
    expect(pC2.conflictTransactionsCount).toBe(1)
    expect(pC2.transactions[0].status).toBe('conflict')
    expect(pC2.transactions[0].reconcileRequired).toBe(true)
    expect(pC2.transactions[0].selectedByDefault).toBe(false)
    // Even if a caller forces index 0 into commitPreview, conflict quarantine blocks double-booking!
    expect(() => syncSvc.commitPreview(repos, engine, {
      previewToken: pC2.previewToken, selectedTxIndices: [0], applyCashCalibration: false
    }, cC2)).toThrow('BROKER_BATCH_CONFLICT')
    const msftPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'MSFT')
    expect(msftPos?.quantityScaled).toBe(10 * 1e8)

    // 5. [P0 #5] Reversal -> reimport EX-R/TRD-R -> active event owns external_tx_id & aliases -> distinct EX-R2/TRD-R2 commits!
    const revTradeXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="GOOG" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-R" tradeID="TRD-R" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cR1 = nextCtx()
    const pR1 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: revTradeXml, fileName: 'r1.xml' }, cR1)
    syncSvc.commitPreview(repos, engine, { previewToken: pR1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, cR1)
    const origGoogEv = engine.get<{ id: string }>(
      `SELECT id FROM ledger_events WHERE external_tx_id = 'EX-R' LIMIT 1`
    )
    expect(origGoogEv?.id).toBeTruthy()
    repos.portfolio.reverseEvent(origGoogEv!.id, 'test reversal')

    // Re-import EX-R/TRD-R -> must reassign aliases & external_tx_id cleanly to new active event!
    const cR2 = nextCtx()
    const pR2 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: revTradeXml, fileName: 'r2.xml' }, cR2)
    expect(pR2.newTransactionsCount).toBe(1)
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pR2.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, cR2).importedTxCount).toBe(1)

    const reimportedGoog = engine.get<{ id: string; external_tx_id: string | null }>(
      `SELECT id, external_tx_id FROM ledger_events WHERE external_tx_id = 'EX-R' AND id != ? LIMIT 1`,
      origGoogEv!.id
    )
    expect(reimportedGoog?.external_tx_id).toBe('EX-R')
    const aliasOwners = engine.all<{ alias_key: string; event_id: string }>(
      `SELECT alias_key, event_id FROM broker_sync_id_aliases WHERE alias_key IN ('exec:EX-R', 'trade:TRD-R')`
    )
    expect(aliasOwners).toHaveLength(2)
    expect(aliasOwners.every((r) => r.event_id === reimportedGoog!.id)).toBe(true)

    // Now import distinct EX-R2/TRD-R2 with IDENTICAL economics -> must NOT be suppressed!
    const distinctGoogXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="GOOG" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-R2" tradeID="TRD-R2" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const cR3 = nextCtx()
    const pR3 = await syncSvc.fetchPreview(repos, engine, { provider: 'ibkr', targetAccountId: acct.id, rawContent: distinctGoogXml, fileName: 'r3.xml' }, cR3)
    expect(pR3.newTransactionsCount).toBe(1)
    expect(syncSvc.commitPreview(repos, engine, { previewToken: pR3.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, cR3).importedTxCount).toBe(1)
    const googPos = repos.portfolio.listPositions().find((p) => p.accountId === acct.id && p.asset.symbol === 'GOOG')
    expect(googPos?.quantityScaled).toBe(20 * 1e8)

    // 6. [P2 #1] Schwab 1-cent discrepancy (100.01 vs 100.00) rejects cash calibration in JSON import!
    const schwabOneCentJson = JSON.stringify({
      securitiesAccount: {
        accountNumber: '1234',
        currentBalances: { currency: 'USD', cashBalance: 100.01, totalCash: 100.0 },
        positions: []
      }
    })
    const cSch = nextCtx()
    await expect(syncSvc.fetchPreview(repos, engine, {
      provider: 'schwab', targetAccountId: acct.id, rawContent: schwabOneCentJson
    }, cSch)).rejects.toMatchObject({ code: 'BROKER_IMPORT_CHANNEL_LOCKED' })
    const schwab = repos.portfolio.upsertAccount({
      name: 'Separate account', institution: 'Schwab', accountType: 'broker', defaultCurrency: 'USD',
      isLiquidCash: true, includeInInvestment: true, groupId: acct.groupId
    })
    const pSch = await syncSvc.fetchPreview(
      repos,
      engine,
      { provider: 'schwab', targetAccountId: schwab.id, rawContent: schwabOneCentJson, fileName: 'one-cent.json' },
      cSch
    )
    expect(pSch.warnings.some((w) => w.includes('conflicting cashBalance and totalCash'))).toBe(true)
    expect(
      syncSvc.commitPreview(repos, engine, { previewToken: pSch.previewToken, selectedTxIndices: [], applyCashCalibration: true }, cSch).calibratedCurrencies
    ).toEqual([])

    engine.close()
  })

  function pairedBrokerLedgers(baseCurrency: 'USD' | 'CNY' = 'USD') {
    const dirA = makeTempDir('gildstep-r5-sync-A-')
    const dirB = makeTempDir('gildstep-r5-sync-B-')
    const ledgerId = 'a'.repeat(64)
    const sharedKey = crypto.randomBytes(32)

    const makePeer = (dir: string, name: string) => {
      const engine = new SqliteEngine(':memory:')
      initializeFreshDatabase(engine, { profile: 'real', baseCurrency, nowIso: '2026-12-10T09:00:00.000Z' })
      engine.run(
        `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
        META_KEYS.LEDGER_ID,
        JSON.stringify(ledgerId),
        '2026-12-10T09:00:00.000Z'
      )
      const repos = createRepositories(engine)
      const bundle = createGildstepSyncEngine({ engine, displayName: name, platform: 'windows', initialMasterKey: sharedKey })
      repos.portfolio.setSyncOutboxWriter(bundle.outboxWriter)
      const syncSvc = new BrokerSyncService({ securityDir: dir, safeStorage: makeMockSafeStorage() })
      const emit = (opType: string, entityId: string, payload: Record<string, unknown>) =>
        bundle.operationStore.createSignedLocalOperation({
          ledgerId,
          actorId: bundle.identity.deviceId,
          actorEpoch: bundle.identity.actorEpoch,
          ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
          keyManager: bundle.keyManager,
          opType,
          entityType: 'ledger_event',
          entityId,
          businessDate: '2026-12-10',
          payload
        })
      return { engine, repos, bundle, syncSvc, emit }
    }

    const peerA = makePeer(dirA, 'Desktop-A')
    const peerB = makePeer(dirB, 'Desktop-B')
    peerA.bundle.deviceRegistry.registerTrustedDevice(peerB.bundle.deviceRegistry.getTrustedDevice(peerB.bundle.identity.deviceId)!)
    peerB.bundle.deviceRegistry.registerTrustedDevice(peerA.bundle.deviceRegistry.getTrustedDevice(peerA.bundle.identity.deviceId)!)

    const grpA = peerA.repos.portfolio.listGroups().find((g) => g.scope === 'investment') ?? peerA.repos.portfolio.listGroups()[0]
    const acctA = peerA.repos.portfolio.upsertAccount({
      name: 'IBKR Shared',
      institution: 'Interactive Brokers',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: grpA.id
    })

    // Sync account creation from A -> B
    const syncAtoB = () => peerB.bundle.mergeEngine.ingestOperations(peerA.bundle.operationStore.listAllOperations(), { transportId: 'lan' })
    const syncBtoA = () => peerA.bundle.mergeEngine.ingestOperations(peerB.bundle.operationStore.listAllOperations(), { transportId: 'lan' })
    syncAtoB()
    const trade = {
      accountId: acctA.id, symbol: 'AAPL', market: 'US', instrumentId: 'US:AAPL',
      currency: 'USD', quantity: '10', unitPrice: '100', grossAmount: '1000.00',
      fee: '0.00', tax: '0.00', institutionCode: 'ibkr', externalAccountRef: 'U700'
    }
    return { peerA, peerB, acctA, trade, syncAtoB, syncBtoA }
  }

  it('preserves a real statement reimport after reversal, including the previous alias on both peers', async () => {
    const { peerA, peerB, acctA, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    const book = async (ids: string, revision: number) => {
      const rawContent = `<FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
          quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
          buySell="BUY" tradeDate="2026-12-10" ${ids} />
        </Trades></FlexStatement></FlexQueryResponse>`
      const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: revision }
      const preview = await peerA.syncSvc.fetchPreview(peerA.repos, peerA.engine, {
        provider: 'ibkr', targetAccountId: acctA.id, rawContent, fileName: 'trade.xml'
      }, ctx)
      const result = peerA.syncSvc.commitPreview(peerA.repos, peerA.engine, {
        previewToken: preview.previewToken, selectedTxIndices: [0], applyCashCalibration: false
      }, ctx)
      expect(result.importedTxCount).toBe(1)
    }
    await book('ibExecID="EX-1" tradeID="TRD-1"', 1)
    const original = peerA.bundle.operationStore.listAllOperations().find((o) => o.opType === 'BUY')!
    syncAtoB()
    peerA.repos.portfolio.reverseEvent(original.entityId, 'reconcile statement')
    await expect(book('ibExecID="EX-1"', 3)).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })
    await book('tradeID="TRD-1"', 3)
    const buys = peerA.bundle.operationStore.listAllOperations().filter((o) => o.opType === 'BUY')
    const replacement = buys.find((o) => o.entityId !== original.entityId)!
    expect(syncAtoB().quarantinedConflictIds).toEqual([])
    syncBtoA()
    for (const peer of [peerA, peerB]) {
      const state = peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(state.transactionsByEntity.get(original.entityId)?.reversed).toBe(true)
      expect(state.transactionsByEntity.get(replacement.entityId)?.reversed).toBe(false)
      expect(peer.repos.portfolio.listPositions()[0]?.quantityScaled).toBe(10 * 1e8)
      expect(peer.repos.portfolio.listCashBalances()[0]?.totalMinor).toBe(-100_000)
      expect(peer.engine.all('SELECT alias_key, event_id FROM broker_sync_id_aliases ORDER BY alias_key')).toEqual([
        { alias_key: 'exec:EX-1', event_id: replacement.entityId },
        { alias_key: 'trade:TRD-1', event_id: replacement.entityId }
      ])
      peer.engine.close()
    }
  })

  it('coalesces concurrent replacements of a reversed lifetime even when each peer reversed it independently', () => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    const details = { ...trade, brokerOrderId: 'EX-2', brokerAliases: ['exec:EX-2'] }
    peerA.emit('BUY', 'first', details)
    syncAtoB()
    for (const [index, peer] of [peerA, peerB].entries()) {
      peer.emit('REVERSAL', `rev-${index}`, { reversesEventId: 'first' })
      peer.emit('BUY', `next-${index}`, details)
    }
    syncBtoA()
    syncAtoB()
    for (const peer of [peerA, peerB]) {
      const state = peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(state.duplicateEventIdToCanonical.size).toBe(1)
      expect(state.transactionsByEntity.get('first')?.reversed).toBe(true)
      expect(peer.repos.portfolio.listPositions()[0]?.quantityScaled).toBe(10 * 1e8)
      expect(peer.repos.portfolio.listCashBalances()[0]?.totalMinor).toBe(-100_000)
      peer.engine.close()
    }
  })

  it('persists same bare ID in distinct broker namespaces on both peers, including a replay', () => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    peerA.emit('BUY', 'trade-9991', { ...trade, brokerOrderId: '9991', brokerAliases: ['trade:9991'] })
    peerB.emit('DEPOSIT', 'deposit-9991', {
      accountId: trade.accountId, institutionCode: 'ibkr', externalAccountRef: 'U700',
      currency: 'USD', grossAmount: '100', brokerOrderId: '9991', brokerAliases: ['tx:9991']
    })
    for (const peer of [peerA, peerB]) peer.bundle.mergeEngine.rebuildStateAndPersist()
    expect(syncAtoB().quarantinedConflictIds).toEqual([])
    expect(syncBtoA().quarantinedConflictIds).toEqual([])
    for (const peer of [peerA, peerB]) {
      peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(peer.engine.get('SELECT count(DISTINCT external_tx_id) AS ids FROM ledger_events')).toEqual({ ids: 2 })
      expect(peer.repos.portfolio.listPositions()[0]?.quantityScaled).toBe(10 * 1e8)
      expect(peer.repos.portfolio.listCashBalances()[0]?.totalMinor).toBe(-90_000)
      peer.engine.close()
    }
  })

  it('applies offline reversals of concurrent copies just once before the next statement lifetime', () => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    const details = { ...trade, brokerOrderId: 'EX-3', brokerAliases: ['exec:EX-3'] }
    for (const [index, peer] of [peerA, peerB].entries()) {
      const original = `first-${index}`
      peer.emit('BUY', original, { ...details, brokerAliases: ['exec:EX-3', 'trade:TRD-3'] })
      peer.emit('REVERSAL', `cancel-${index}`, { reversesEventId: original })
      peer.emit('BUY', `replacement-${index}`, details)
      peer.bundle.mergeEngine.rebuildStateAndPersist()
    }
    expect(syncBtoA().quarantinedConflictIds).toEqual([])
    expect(syncAtoB().quarantinedConflictIds).toEqual([])
    for (const peer of [peerA, peerB]) {
      const state = peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(state.duplicateEventIdToCanonical.size).toBe(2)
      expect(peer.engine.get("SELECT count(*) AS n FROM ledger_events WHERE event_type = 'REVERSAL'")).toEqual({ n: 1 })
      expect(peer.engine.get('SELECT count(*) AS n FROM broker_sync_id_aliases')).toEqual({ n: 2 })
      expect(peer.repos.portfolio.listPositions()[0]?.quantityScaled).toBe(10 * 1e8)
      expect(peer.repos.portfolio.listCashBalances()[0]?.totalMinor).toBe(-100_000)
      peer.engine.close()
    }
  })

  it('keeps separately charged fees and trades with the same execution ID distinct on replay', () => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    const shared = {
      accountId: trade.accountId, institutionCode: 'ibkr', externalAccountRef: 'U700',
      currency: 'USD', brokerOrderId: 'EX-COMPAT-1', brokerAliases: ['exec:EX-COMPAT-1']
    }
    peerA.emit('BUY', 'trade-with-fee', { ...trade, ...shared })
    peerA.emit('FEE', 'fee-a', { ...shared, grossAmount: '5.00' })
    peerB.emit('FEE', 'fee-b', { ...shared, grossAmount: '5' })
    expect(syncAtoB().quarantinedConflictIds).toEqual([])
    expect(syncBtoA().quarantinedConflictIds).toEqual([])
    for (const peer of [peerA, peerB]) {
      peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(peer.engine.get('SELECT count(*) AS n FROM broker_sync_id_aliases')).toEqual({ n: 2 })
      expect(peer.repos.portfolio.listPositions()[0]?.quantityScaled).toBe(10 * 1e8)
      expect(peer.repos.portfolio.listCashBalances()[0]?.totalMinor).toBe(-100_500)
      peer.engine.close()
    }
  })

  it('relinks a tax adjustment referencing the superseded dividend on both peers', () => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers()
    peerA.emit('BUY', 'purchase', trade)
    syncAtoB()
    const dividend = {
      ...trade, quantity: '0', unitPrice: '0', grossAmount: '100.00',
      brokerOrderId: 'D-1', brokerAliases: ['tx:D-1']
    }
    const [winner, loser] = [
      peerA.emit('DIVIDEND', 'dividend-a', dividend),
      peerB.emit('DIVIDEND', 'dividend-b', dividend)
    ].sort((a, b) => a.operationHash.localeCompare(b.operationHash))
    const issuer = loser.actorId === peerA.bundle.identity.deviceId ? peerA : peerB
    issuer.emit('DIVIDEND_TAX_ADJUSTMENT', 'withholding', {
      accountId: trade.accountId, currency: 'USD', grossAmount: '0', tax: '30',
      relatedEventId: loser.entityId
    })
    issuer.bundle.mergeEngine.rebuildStateAndPersist()
    expect(issuer.engine.get("SELECT related_event_id FROM ledger_events WHERE id = 'withholding'"))
      .toEqual({ related_event_id: loser.entityId })
    syncAtoB()
    syncBtoA()
    for (const peer of [peerA, peerB]) {
      peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(peer.engine.get("SELECT related_event_id FROM ledger_events WHERE id = 'withholding'"))
        .toEqual({ related_event_id: winner.entityId })
      expect(peer.engine.all('PRAGMA foreign_key_check')).toEqual([])
      const calendar = peer.repos.portfolio.getIncomeCalendar({ asOfDate: '2026-12-11' })
      expect(calendar.yocSummaries.find((s) => s.symbol === 'AAPL')).toMatchObject({
        ttmRegularNetMinor: 7_000, yocNetBps: 700
      })
      peer.engine.close()
    }
  })

  it.each([{ fxRate: '7.20' }, { fxRateMicros: 7_200_000 }])('replaces the original txFxRate using %o on both peers', (edit) => {
    const { peerA, peerB, trade, syncAtoB, syncBtoA } = pairedBrokerLedgers('CNY')
    peerA.emit('BUY', 'rate-buy', { ...trade, txFxRate: '7.00' })
    syncAtoB()
    peerB.emit('EDIT_ECONOMIC', 'rate-buy', { targetEntityId: 'rate-buy', ...edit })
    syncBtoA()
    for (const peer of [peerA, peerB]) {
      peer.bundle.mergeEngine.rebuildStateAndPersist()
      expect(peer.engine.get("SELECT tx_fx_rate_micros, base_amount_minor FROM position_entries WHERE event_id = 'rate-buy'"))
        .toEqual({ tx_fx_rate_micros: 7_200_000, base_amount_minor: 720_000 })
      expect(peer.engine.get("SELECT tx_fx_rate_micros, base_amount_minor FROM cash_entries WHERE event_id = 'rate-buy'"))
        .toEqual({ tx_fx_rate_micros: 7_200_000, base_amount_minor: -720_000 })
      peer.engine.close()
    }
  })

  it('R5 Closure [P0 #6 & P0 #7]: paired Desktop ledgers propagate brokerAliases (10 shares, NOT 20) and linked DIVIDEND_TAX_ADJUSTMENT ($70 net cash, 0 conflicts)', async () => {
    const { peerA, peerB, acctA, syncAtoB, syncBtoA } = pairedBrokerLedgers()

    // 1. [P0 #6] Device A imports EX-1 + TRD-1 -> syncs to B -> Device B imports TRD-1 alone -> syncs back -> BOTH hold 10 AAPL & -$1,000!
    const xmlExTrd = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-1" tradeID="TRD-1" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const ctxA1 = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }
    const pA1 = await peerA.syncSvc.fetchPreview(peerA.repos, peerA.engine, { provider: 'ibkr', targetAccountId: acctA.id, rawContent: xmlExTrd, fileName: 'a1.xml' }, ctxA1)
    expect(peerA.syncSvc.commitPreview(peerA.repos, peerA.engine, { previewToken: pA1.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, ctxA1).importedTxCount).toBe(1)

    // Verify signed op carries camelCase `brokerAliases`!
    const aBuyOp = peerA.bundle.operationStore.listAllOperations().find((o) => o.opType === 'BUY')
    expect(aBuyOp?.payload.brokerAliases).toEqual(['exec:EX-1', 'trade:TRD-1'])

    syncAtoB()

    // The receiver cannot reimport even a known trade.
    const xmlTrdOnly = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-1" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    await expect(peerB.syncSvc.fetchPreview(peerB.repos, peerB.engine, { provider: 'ibkr', targetAccountId: acctA.id, rawContent: xmlTrdOnly, fileName: 'b1.xml' }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 1 })).rejects.toMatchObject({ code: 'BROKER_IMPORT_OWNER_LOCKED' })

    // Only A may import new transactions after B received the first posting.
    const xmlMsftA = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" ibExecID="EX-9" tradeID="TRD-9" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const xmlMsftB = `
      <FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        <Trade symbol="MSFT" assetCategory="STK" listingExchange="NASDAQ" currency="USD"
               quantity="10" tradePrice="100.00" proceeds="-1000.00" ibCommission="0"
               buySell="BUY" tradeDate="2026-12-10" tradeID="TRD-9" />
      </Trades></FlexStatement></FlexQueryResponse>
    `
    const pMsA = await peerA.syncSvc.fetchPreview(peerA.repos, peerA.engine, { provider: 'ibkr', targetAccountId: acctA.id, rawContent: xmlMsftA, fileName: 'ma.xml' }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 2 })
    peerA.syncSvc.commitPreview(peerA.repos, peerA.engine, { previewToken: pMsA.previewToken, selectedTxIndices: [0], applyCashCalibration: false }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 2 })
    await expect(peerB.syncSvc.fetchPreview(peerB.repos, peerB.engine, { provider: 'ibkr', targetAccountId: acctA.id, rawContent: xmlMsftB, fileName: 'mb.xml' }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 2 })).rejects.toMatchObject({ code: 'BROKER_IMPORT_OWNER_LOCKED' })

    syncAtoB()
    syncBtoA()

    expect(peerA.repos.portfolio.listPositions().find((p) => p.accountId === acctA.id && p.asset.symbol === 'MSFT')?.quantityScaled).toBe(10 * 1e8)
    expect(peerB.repos.portfolio.listPositions().find((p) => p.accountId === acctA.id && p.asset.symbol === 'MSFT')?.quantityScaled).toBe(10 * 1e8)

    // 2. [P0 #7] Device A imports $100 dividend + -$30 withholding -> signed DIVIDEND_TAX_ADJUSTMENT -> BOTH peers show exact $70 net dividend cash with 0 conflicts!
    const cashBeforeA = peerA.repos.portfolio.listCashBalances().find((b) => b.accountId === acctA.id && b.currency === 'USD')?.totalMinor ?? 0
    const cashBeforeB = peerB.repos.portfolio.listCashBalances().find((b) => b.accountId === acctA.id && b.currency === 'USD')?.totalMinor ?? 0
    expect(cashBeforeA).toBe(cashBeforeB)

    const divTaxXml = `
      <FlexQueryResponse><FlexStatement accountId="U700"><CashTransactions>
        <CashTransaction symbol="AAPL" currency="USD" amount="100.00" type="Dividends" dateTime="2026-12-10" transactionID="DIV-1" actionID="ACT-9" description="AAPL DIV" />
        <CashTransaction symbol="AAPL" currency="USD" amount="-30.00" type="Withholding Tax" dateTime="2026-12-10" transactionID="WHT-1" actionID="ACT-9" description="AAPL TAX" />
      </CashTransactions></FlexStatement></FlexQueryResponse>
    `
    const pDiv = await peerA.syncSvc.fetchPreview(peerA.repos, peerA.engine, { provider: 'ibkr', targetAccountId: acctA.id, rawContent: divTaxXml, fileName: 'divtax.xml' }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 3 })
    expect(peerA.syncSvc.commitPreview(peerA.repos, peerA.engine, { previewToken: pDiv.previewToken, selectedTxIndices: [0, 1], applyCashCalibration: false }, { profile: 'real', ledgerGeneration: 1, ledgerMutationRevision: 3 }).importedTxCount).toBe(2)

    // Linked DIVIDEND_TAX_ADJUSTMENT MUST have non-null source_operation_id!
    const taxRowA = peerA.engine.get<{ source_operation_id: string | null }>(
      `SELECT source_operation_id FROM ledger_events WHERE event_type = 'DIVIDEND_TAX_ADJUSTMENT' LIMIT 1`
    )
    expect(taxRowA?.source_operation_id).toBeTruthy()

    const outcomeB = syncAtoB()
    expect(outcomeB.quarantinedConflictIds).toHaveLength(0)

    const cashAfterA = peerA.repos.portfolio.listCashBalances().find((b) => b.accountId === acctA.id && b.currency === 'USD')?.totalMinor ?? 0
    const cashAfterB = peerB.repos.portfolio.listCashBalances().find((b) => b.accountId === acctA.id && b.currency === 'USD')?.totalMinor ?? 0
    expect(cashAfterA - cashBeforeA).toBe(7_000) // Exact +$70.00
    expect(cashAfterB - cashBeforeB).toBe(7_000) // Exact +$70.00 on receiving peer too!
    for (const peer of [peerA, peerB]) {
      const calendar = peer.repos.portfolio.getIncomeCalendar({ asOfDate: '2026-12-11' })
      expect(calendar.yocSummaries.find((s) => s.symbol === 'AAPL')).toMatchObject({
        ttmRegularNetMinor: 7_000, yocNetBps: 700
      })
    }

    peerA.engine.close()
    peerB.engine.close()
  })

  it('R5 Closure [P0 #8 & P1 #2]: MergeEngine EDIT_ECONOMIC preserves 0 base on missing FX, honors edited FX, includes BUY fee in cost basis, and deletes cash_entries when linkCashAccount=false', () => {
    const ledgerId = 'ledger-r5-edit-fx-cost'
    const sharedKey = crypto.randomBytes(32)
    const engine = new SqliteEngine(':memory:')
    initializeFreshDatabase(engine, { profile: 'real', baseCurrency: 'CNY', nowIso: '2026-12-10T09:00:00.000Z' })
    engine.run(
      `INSERT INTO app_meta (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      META_KEYS.LEDGER_ID,
      JSON.stringify(ledgerId),
      '2026-12-10T09:00:00.000Z'
    )
    const bundle = createGildstepSyncEngine({ engine, displayName: 'CNY-Node', platform: 'windows', initialMasterKey: sharedKey })
    const emit = (opType: string, entityType: string, entityId: string, payload: Record<string, unknown>) =>
      bundle.operationStore.createSignedLocalOperation({
        ledgerId,
        actorId: bundle.identity.deviceId,
        actorEpoch: bundle.identity.actorEpoch,
        ed25519PrivateKeyRaw: bundle.identity.keys.ed25519PrivateKeyRaw,
        keyManager: bundle.keyManager,
        opType,
        entityType,
        entityId,
        businessDate: '2026-12-10',
        payload
      })

    const acctId = 'acct-cny-fx-1'
    const opAcc = emit('ACCOUNT_CREATE', 'account', acctId, { accountId: acctId, name: 'USD in CNY', currency: 'USD', defaultTrackingMode: 'ledger' })
    const opBuy = emit('BUY', 'ledger_event', 'evt-fx-1', {
      accountId: acctId,
      instrumentId: 'US:AAPL',
      symbol: 'AAPL',
      market: 'US',
      currency: 'USD',
      quantity: '10',
      unitPrice: '100',
      grossAmount: '1000.00',
      fee: '0.00',
      tax: '0.00',
      linkCashAccount: true
    })
    bundle.mergeEngine.ingestOperations([opAcc, opBuy], { transportId: 'lan' })

    // Missing FX initially -> base_amount_minor === 0 (never 1:1!)
    const pos0 = engine.get<{ base_amount_minor: number }>('SELECT base_amount_minor FROM position_entries WHERE event_id = ?', 'evt-fx-1')
    const cash0 = engine.get<{ base_amount_minor: number }>('SELECT base_amount_minor FROM cash_entries WHERE event_id = ?', 'evt-fx-1')
    expect(pos0?.base_amount_minor).toBe(0)
    expect(cash0?.base_amount_minor).toBe(0)

    // 1. Edit to $1,200 + $5 fee STILL lacking FX -> MUST remain base_amount_minor = 0 (NOT 120000!)
    const opEditNoFx = emit('EDIT_ECONOMIC', 'ledger_event', 'evt-fx-1', {
      targetEntityId: 'evt-fx-1',
      quantity: '12',
      unitPrice: '100',
      grossAmount: '1200.00',
      fee: '5.00'
    })
    bundle.mergeEngine.ingestOperations([opEditNoFx], { transportId: 'lan' })
    const pos1 = engine.get<{ base_amount_minor: number; fee_minor: number }>('SELECT base_amount_minor, fee_minor FROM position_entries WHERE event_id = ?', 'evt-fx-1')
    const cash1 = engine.get<{ amount_delta_minor: number; base_amount_minor: number }>('SELECT amount_delta_minor, base_amount_minor FROM cash_entries WHERE event_id = ?', 'evt-fx-1')
    expect(pos1?.base_amount_minor).toBe(0)
    expect(pos1?.fee_minor).toBe(500)
    expect(cash1?.amount_delta_minor).toBe(-120_500) // -$1,205 ($1,200 + $5 fee)
    expect(cash1?.base_amount_minor).toBe(0)

    // 2. Edit with explicit edited FX rate `7.20` -> BOTH position_entries ($1,205 * 7.20 = 8676.00 CNY) & cash_entries (-8676.00 CNY) update consistently!
    const opEditWithFx = emit('EDIT_ECONOMIC', 'ledger_event', 'evt-fx-1', {
      targetEntityId: 'evt-fx-1',
      quantity: '12',
      unitPrice: '100',
      grossAmount: '1200.00',
      fee: '5.00',
      txFxRate: '7.20'
    })
    bundle.mergeEngine.ingestOperations([opEditWithFx], { transportId: 'lan' })
    const pos2 = engine.get<{ tx_fx_rate_micros: number; base_amount_minor: number }>('SELECT tx_fx_rate_micros, base_amount_minor FROM position_entries WHERE event_id = ?', 'evt-fx-1')
    const cash2 = engine.get<{ tx_fx_rate_micros: number; base_amount_minor: number }>('SELECT tx_fx_rate_micros, base_amount_minor FROM cash_entries WHERE event_id = ?', 'evt-fx-1')
    expect(pos2?.tx_fx_rate_micros).toBe(7_200_000)
    expect(pos2?.base_amount_minor).toBe(867_600) // $1,205 * 7.20 = ¥8,676.00!
    expect(cash2?.tx_fx_rate_micros).toBe(7_200_000)
    expect(cash2?.base_amount_minor).toBe(-867_600)

    // 3. Edit with `linkCashAccount: false` -> obsolete cash_entries row REMOVED from SQLite!
    const opEditNoCash = emit('EDIT_ECONOMIC', 'ledger_event', 'evt-fx-1', {
      targetEntityId: 'evt-fx-1',
      quantity: '12',
      unitPrice: '100',
      grossAmount: '1200.00',
      fee: '5.00',
      txFxRate: '7.20',
      linkCashAccount: false
    })
    bundle.mergeEngine.ingestOperations([opEditNoCash], { transportId: 'lan' })
    const cash3 = engine.get<{ id: string }>('SELECT id FROM cash_entries WHERE event_id = ?', 'evt-fx-1')
    expect(cash3).toBeUndefined()

    engine.close()
  })

  it('R5 Closure [P1 #4 & P1 #5]: IBKR resolveContract rejects blank-conid/con_id conflicts & multi-alias secType conflicts, and account-selection pins gateway generation + transport', async () => {
    // 1. [P1 #4a] Blank `conid: ""` must NOT mask `con_id: 777` carrying OTHER/OPT/LSE/GBP!
    let secdefCallsA = 0
    const clientA = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      allowSelfSignedLoopbackTls: true,
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify([{ conid: '777', symbol: 'AAPL', secType: 'STK' }])
          }
        }
        if (req.url.includes('/iserver/contract/777/info')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              conid: '',
              con_id: 777,
              symbol: 'OTHER',
              secType: 'OPT',
              listingExchange: 'LSE',
              currency: 'GBP'
            })
          }
        }
        if (req.url.includes('/secdef/info')) {
          secdefCallsA += 1
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify([{ conid: 777, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
          }
        }
        return { status: 404, ok: false, headers: {}, text: '{}' }
      }
    })
    expect(await clientA.resolveContract('AAPL')).toBeNull()
    expect(secdefCallsA).toBe(0)

    // 2. [P1 #4b] Conflicting security-type aliases (`instrument_type: "STK"` AND `secType: "OPT"`) immediately rejected!
    let secdefCallsB = 0
    const clientB = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      allowSelfSignedLoopbackTls: true,
      transportImpl: async (req) => {
        if (req.url.includes('/secdef/search')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify([{ conid: '778', symbol: 'AAPL', secType: 'STK' }])
          }
        }
        if (req.url.includes('/iserver/contract/778/info')) {
          return {
            status: 200,
            ok: true,
            headers: {},
            text: JSON.stringify({
              conid: 778,
              symbol: 'AAPL',
              instrument_type: 'STK',
              secType: 'OPT',
              listingExchange: 'NASDAQ',
              currency: 'USD'
            })
          }
        }
        if (req.url.includes('/secdef/info')) {
          secdefCallsB += 1
          return { status: 200, ok: true, headers: {}, text: '[]' }
        }
        return { status: 404, ok: false, headers: {}, text: '{}' }
      }
    })
    expect(await clientB.resolveContract('AAPL')).toBeNull()
    expect(secdefCallsB).toBe(0)

    // 3. [P1 #5] Gateway switch while GET /iserver/accounts is pending MUST send 0 POST /iserver/account & 0 GET /orders to new gateway!
    const newGatewayHits: string[] = []
    let releaseAccounts!: () => void
    const accountsGate = new Promise<void>((r) => {
      releaseAccounts = r
    })
    const clientC = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      allowSelfSignedLoopbackTls: true,
      transportImpl: async (req) => {
        if (req.url.includes(':5001')) {
          newGatewayHits.push(`${req.method} ${req.url}`)
        }
        if (req.url.includes('/iserver/accounts')) {
          await accountsGate
          return { status: 200, ok: true, headers: {}, text: JSON.stringify({ accounts: ['U5000'] }) }
        }
        return { status: 200, ok: true, headers: {}, text: '{}' }
      }
    })
    const ordersPromise = clientC.getLiveOrders('U5000')
    await new Promise((r) => setTimeout(r, 15))
    // Switch gateway while /iserver/accounts is still pending!
    clientC.configure({ baseUrl: 'https://127.0.0.1:5001', allowSelfSignedLoopbackTls: true })
    releaseAccounts()
    await expect(ordersPromise).rejects.toThrow(/gateway configuration changed/i)
    expect(newGatewayHits).toEqual([])
  })
})

describe('Broker statement alias components', () => {
  const tradeOnly = 'tradeID="TRD-1"'
  const execOnly = 'ibExecID="EX-1"'
  const bridge = `${execOnly} ${tradeOnly}`

  function fixture() {
    const securityDir = makeTempDir()
    const engine = new SqliteEngine(path.join(securityDir, 'ledger.db'))
    initializeFreshDatabase(engine, {
      profile: 'real', baseCurrency: 'USD', nowIso: '2026-12-10T10:00:00.000Z'
    })
    const repos = createRepositories(engine)
    const account = repos.portfolio.upsertAccount({
      name: 'Statement account',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: repos.portfolio.listGroups()[0].id
    })
    const svc = new BrokerSyncService({ securityDir, safeStorage: makeMockSafeStorage() })
    const ctx = { profile: 'real' as const, ledgerGeneration: 1, ledgerMutationRevision: 1 }
    const preview = (...rows: string[]) => svc.fetchPreview(repos, engine, {
      provider: 'ibkr',
      targetAccountId: account.id,
      fileName: 'statement.xml',
      rawContent: `<FlexQueryResponse><FlexStatement accountId="U700"><Trades>
        ${rows.map((attrs) => `<Trade symbol="AAPL" assetCategory="STK" listingExchange="NASDAQ"
          currency="USD" quantity="10" tradePrice="100" proceeds="-1000"
          buySell="BUY" tradeDate="2026-12-10" ${attrs} />`).join('')}
      </Trades></FlexStatement></FlexQueryResponse>`
    }, ctx)
    const previewFee = () => svc.fetchPreview(repos, engine, {
      provider: 'ibkr',
      targetAccountId: account.id,
      fileName: 'fee.xml',
      rawContent: `<FlexQueryResponse><FlexStatement accountId="U700"><CashTransactions>
        <CashTransaction currency="USD" amount="-5" type="Fees"
          dateTime="2026-12-10" transactionID="EX-COMPAT-1" />
      </CashTransactions></FlexStatement></FlexQueryResponse>`
    }, ctx)
    const commit = (p: Awaited<ReturnType<typeof preview>>, selectedTxIndices = [0]) =>
      svc.commitPreview(repos, engine, {
        previewToken: p.previewToken, selectedTxIndices, applyCashCalibration: false
      }, ctx).importedTxCount
    const checkBalance = (cashMinor: number) => {
      expect(repos.portfolio.listPositions().filter((p) => p.accountId === account.id))
        .toMatchObject([{ quantityScaled: 10 * 1e8 }])
      expect(repos.portfolio.listCashBalances().find(
        (row) => row.accountId === account.id && row.currency === 'USD'
      )?.totalMinor).toBe(cashMinor)
    }
    const owners = () => engine.all<{ alias_key: string; event_id: string }>(
      'SELECT alias_key, event_id FROM broker_sync_id_aliases ORDER BY alias_key'
    )
    return { engine, repos, preview, previewFee, commit, checkBalance, owners }
  }

  it.each([
    { rows: [execOnly, bridge], cost: 'ibCommission="-1"' },
    { rows: [bridge, execOnly], cost: 'ibCommission="-1"' },
    { rows: [execOnly, bridge, `${tradeOnly} taxes="-1"`], cost: 'taxes="-1"' },
    { rows: ['transactionID="X"', `${execOnly} transactionID="X"`, bridge], cost: 'ibCommission="-1"' }
  ])('rejects mixed identifier formats before processing any candidate ($rows)', async ({ rows, cost }) => {
    const { engine, preview, commit, checkBalance, owners } = fixture()
    try {
      expect(commit(await preview(`${tradeOnly} ${cost}`))).toBe(1)
      await expect(preview(...rows)).rejects.toMatchObject({ code: 'BROKER_IMPORT_FORMAT_MISMATCH' })
      expect(owners().map((row) => row.alias_key)).toEqual(['trade:TRD-1'])
      checkBalance(-100_100)
    } finally {
      engine.close()
    }
  })

  it('rechecks a new live owner at commit even when the bridge is unselected', async () => {
    const { engine, preview, commit, checkBalance, owners } = fixture()
    try {
      const early = await preview(tradeOnly, bridge)
      expect(early.newTransactionsCount).toBe(1)
      expect(commit(await preview(`${tradeOnly} ibCommission="-1"`))).toBe(1)
      expect(() => commit(early)).toThrow('BROKER_BATCH_CONFLICT')
      expect(owners().map((row) => row.alias_key)).toEqual(['trade:TRD-1'])
      checkBalance(-100_100)
    } finally {
      engine.close()
    }
  })

  it('keeps a legacy standalone fee replay-safe when its ID also belongs to a buy', async () => {
    const { engine, preview, previewFee, commit, checkBalance, owners } = fixture()
    try {
      expect(commit(await previewFee())).toBe(1)
      engine.run("UPDATE broker_sync_id_aliases SET alias_key = 'tx:EX-COMPAT-1'")
      expect((await previewFee()).transactions[0].status).toBe('duplicate')
      const buy = 'transactionID="EX-COMPAT-1"'
      expect(commit(await preview(buy))).toBe(1)
      expect(owners().map((row) => row.alias_key)).toEqual(['FEE|tx:EX-COMPAT-1', 'tx:EX-COMPAT-1'])
      for (const replay of [await previewFee(), await preview(buy)]) {
        expect(replay.transactions[0].status).toBe('duplicate')
        expect(commit(replay)).toBe(0)
      }
      checkBalance(-100_500)
    } finally {
      engine.close()
    }
  })

  it('merges a late bridge before selecting the first new transaction', async () => {
    const { engine, preview, commit, checkBalance, owners } = fixture()
    try {
      await expect(preview(execOnly, tradeOnly, bridge)).rejects.toThrow('BROKER_IMPORT_FORMAT_MISMATCH')
      const p = await preview(tradeOnly, tradeOnly, bridge)
      expect(p.newTransactionsCount).toBe(1)
      expect(commit(p, [0, 1, 2])).toBe(1)
      expect(owners().map((row) => row.alias_key)).toEqual(['exec:EX-1', 'trade:TRD-1'])
      checkBalance(-100_000)
    } finally {
      engine.close()
    }
  })

  it.each([tradeOnly, bridge])(
    'transfers complete ownership when a reversed execution is replaced by %s alone',
    async (partial) => {
      const { engine, repos, preview, commit, checkBalance, owners } = fixture()
      try {
        expect(commit(await preview(bridge))).toBe(1)
        const original = owners()[0].event_id
        repos.portfolio.reverseEvent(original, 'Replace statement entry')
        expect(commit(await preview(partial))).toBe(1)
        const replacements = owners()
        expect(replacements.map((row) => row.alias_key)).toEqual(['exec:EX-1', 'trade:TRD-1'])
        expect(new Set(replacements.map((row) => row.event_id)).size).toBe(1)
        expect(replacements[0].event_id).not.toBe(original)
        await expect(preview(execOnly)).rejects.toThrow('BROKER_IMPORT_FORMAT_MISMATCH')
        const replay = await preview(tradeOnly)
        expect(replay.transactions[0].status).toBe('duplicate')
        expect(commit(replay)).toBe(0)
        checkBalance(-100_000)
      } finally {
        engine.close()
      }
    }
  )
})

describe('Verified live broker identity', () => {
  it.each([
    { assetClass: 'OPT' },
    { instrument_type: 'OPT' },
    { secType: 'OPT', sections: [{ secType: 'STK' }] },
    { sections: [{ secType: 'STK', assetClass: 'OPT' }] },
    { primaryExchange: 'LSE' },
    { primaryExchange: 'SMART' },
    { primary_exchange: 'NYSE' },
    { ticker: 'OTHER' },
    { local_symbol: 'OTHER' },
    { currency_code: 'GBP' },
    { ccy: 'CAD' },
    { listingExchange: '', assetClass: 'OPT' }
  ])('rejects contradictory search aliases immediately (%j)', async (aliases) => {
    let requests = 0
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async () => {
        requests++
        return {
          status: 200,
          ok: true,
          text: JSON.stringify([{
            conid: 777, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD',
            ...aliases
          }])
        }
      }
    })
    expect(await client.resolveContract('AAPL')).toBeNull()
    expect(requests).toBe(1)
  })

  it.each(['search', 'detail'])('rejects contradictory records for the same contract in %s', async (stage) => {
    const complete = { conid: 777, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }
    const conflicting = [complete, { ...complete, primaryExchange: 'LSE' }]
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async ({ url }) => ({
        status: 200,
        ok: true,
        text: JSON.stringify(stage === 'detail' && url.includes('/secdef/search')
          ? [{ conid: 777, symbol: 'AAPL', secType: 'STK' }]
          : conflicting)
      })
    })
    expect(await client.resolveContract('AAPL')).toBeNull()
  })

  it('accepts equivalent and blank search aliases without requiring detail', async () => {
    const client = new IbkrClientPortalClient({
      baseUrl: 'https://127.0.0.1:5000',
      transportImpl: async () => ({
        status: 200,
        ok: true,
        text: JSON.stringify([{
          conid: 777, symbol: ' ', ticker: 'aapl', secType: '', instrument_type: 'stk',
          assetClass: 'STK', listingExchange: ' ', primaryExchange: 'nasdaq', currency: '', ccy: 'usd'
        }])
      })
    })
    expect(await client.resolveContract('AAPL')).toMatchObject({
      conid: '777', symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ', currency: 'USD'
    })
  })

  it('revokes outstanding tickets when verified accounts change and checks membership again at dispatch', async () => {
    const securityDir = makeTempDir()
    let accounts = ['U5000']
    let posts = 0
    const hub = new BrokerLiveHubService({
      securityDir,
      brokerSyncService: new BrokerSyncService({ securityDir, safeStorage: makeMockSafeStorage() }),
      getActiveProfile: () => 'real',
      ibkrTransportImpl: async ({ url, method }) => {
        const ok = (data: unknown) => ({ status: 200, ok: true, text: JSON.stringify(data) })
        if (url.includes('/portfolio/accounts')) return ok(accounts.map((id) => ({ id, accountId: id })))
        if (url.includes('/iserver/accounts')) return ok({ accounts })
        if (url.includes('/secdef/search')) {
          return ok([{ conid: 777, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
        }
        if (url.includes('/orders/whatif')) return ok({ amount: { amount: '100', commission: '1', total: '101' } })
        if (url.includes('/summary')) return ok({ netliquidation: { amount: 50000, currency: 'USD' } })
        if (url.includes('/iserver/account/orders')) return { status: 503, ok: false, text: '{}' }
        if (url.endsWith('/orders') && method === 'POST') {
          posts++
          return ok([{ order_id: '1', order_status: 'Submitted' }])
        }
        return ok([])
      }
    })
    hub.updateIbkrGatewayConfig({
      enabled: true, baseUrl: 'https://127.0.0.1:5000', allowSelfSignedLoopbackTls: true
    })
    hub.setLiveTradingBetaEnabled(true)
    hub.setReadOnlyLock({ readOnlyLock: false })
    const request = (accountId: string, quantity = 1) => hub.requestLiveTradeApproval({
      provider: 'ibkr', accountId, symbol: 'AAPL', action: 'BUY', quantity, orderType: 'LMT', limitPrice: 100
    })
    const approve = ({ approvalId, nonce }: BrokerPendingTradeApproval) =>
      hub.resolveLiveTradeApproval({ approvalId, nonce, decision: 'approve', humanConfirmedCheckbox: true })

    await request('U5000')
    await expect(request('U5000')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await request('U5000', 2)
    const pending = hub.listPendingTradeApprovals()
    expect(pending).toHaveLength(2)
    accounts = ['U4444']
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    expect(hub.listPendingTradeApprovals()).toEqual([])
    for (const ticket of pending) {
      await expect(approve(ticket)).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_USED' })
    }

    await request('U4444')
    await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    const current = hub.listPendingTradeApprovals()
    expect(current).toHaveLength(1)
    // Exercise the independent dispatch guard even when revocation has not run.
    hub['verifiedTradableAccountsByProvider'].delete('ibkr')
    await expect(approve(current[0])).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' })
    expect(posts).toBe(0)
    hub.dispose()
  })
})
