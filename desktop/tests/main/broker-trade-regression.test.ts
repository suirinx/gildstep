import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BrokerSyncService } from '../../src/main/services/broker/brokerSyncService'
import { BrokerLiveHubService } from '../../src/main/services/broker/brokerLiveHubService'
import type { IbkrGatewayTransportRequest } from '../../src/main/services/broker/ibkrClientPortalClient'
import { parseOrderDecimal } from '../../src/shared/engine/brokerOrderInput'
import { IbkrClientPortalClient } from '../../src/main/services/broker/ibkrClientPortalClient'
import { SchwabFullTraderClient } from '../../src/main/services/broker/schwabFullTraderClient'
import { validateTradeOrderIntentStrict } from '../../src/main/services/broker/brokerLiveHubService'

const buy = {
  provider: 'ibkr',
  accountId: 'U101',
  action: 'BUY',
  symbol: 'AAPL',
  quantity: 1,
  orderType: 'LMT',
  limitPrice: 10,
  conid: '42'
} as const

function ibkrReturning(body: unknown) {
  return new IbkrClientPortalClient({
    baseUrl: 'https://127.0.0.1:5000',
    transportImpl: async () => ({ ok: true, status: 200, text: JSON.stringify(body) })
  })
}

function schwabReturning(body: unknown, location: string | null = null) {
  return new SchwabFullTraderClient({
    tokenProvider: {
      getValidSchwabAccessToken: async () => ({ accessToken: 'mock', expiresAt: null, accountHash: 'HASH' }),
      getSchwabAccountHash: () => 'HASH'
    },
    fetchImpl: async () => ({
      ok: true, status: 200, headers: { get: () => location }, text: async () => JSON.stringify(body)
    })
  })
}

describe('Broker order values and acknowledgements', () => {
  it('rejects partial parses and preserves the smallest displayable quantity', () => {
    for (const input of ['1,5', '1a', '1.2.3', '0x40', '1e3', '-1', '0.000000001']) {
      expect(parseOrderDecimal(input, 'quantity')).toBeNull()
    }
    expect(parseOrderDecimal('0.00000001', 'quantity')).toBe(1e-8)
  })
  it.each([
    { quantity: 1e200 }, { quantity: 1e-9 }, { limitPrice: 10.00001 },
    { limitPrice: true }, { limitPrice: '10' }, { orderType: 'MKT' },
    { stopPrice: 15 }, { quantity: 1e6, limitPrice: 1e9 }
  ])('rejects values that would be rounded or discarded: %o', (patch) => {
    expect(() => validateTradeOrderIntentStrict({ ...buy, ...patch })).toThrow()
  })

  it('allows an exact fractional order with a four-decimal price', () => {
    expect(validateTradeOrderIntentStrict({ ...buy, quantity: 0.00001234, limitPrice: 1.1234 }))
      .toMatchObject({ quantity: 0.00001234, limitPrice: 1.1234 })
  })

  it.each([
    [{ order_id: '123', order_status: 'StatusNotRecognized' }],
    [{ order_id: -1, order_status: 'Submitted' }],
    [{ order_id: '123', order_status: 'PendingCancel' }]
  ])('requires reconciliation for an ambiguous IBKR receipt %o', async (body) => {
    expect((await ibkrReturning([body]).placeOrder('U101', buy)).status)
      .toBe('UNVERIFIED_RECONCILE_REQUIRED')
  })

  it('does not read pending cancellation or replacement as terminal', async () => {
    const orders = await ibkrReturning({ orders: [{ ticker: 'AAPL', orderId: 3, status: 'PendingCancel' }] }).getLiveOrders()
    expect(orders[0]?.status).toBe('PENDING_CANCEL')
    const schwab = await schwabReturning(['PENDING_CANCEL', 'PENDING_REPLACE', 'REPLACED'].map((status, idx) => ({
      orderId: idx + 1, status, orderLegCollection: [{ instrument: { symbol: 'AAPL' } }]
    }))).getLiveOrders('HASH')
    expect(schwab.map((o) => o.status)).toEqual(['PENDING_CANCEL', 'PENDING_REPLACE', 'REPLACED'])
  })

  it('rejects a quantity disguised as a preview value', async () => {
    await expect(ibkrReturning({ amount: { amount: '100 shares' } }).previewOrder('U101', buy))
      .rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
  })

  it('requires explicit Schwab cancellation, and consistent account and order IDs', async () => {
    expect((await schwabReturning({}).cancelOrder('HASH', '2')).status).toBe('CANCEL_REQUESTED')
    expect((await schwabReturning({ orderId: 2, status: 'CANCELED' }).cancelOrder('HASH', '2')).status).toBe('CANCELLED')
    expect((await schwabReturning({ orderId: 5, status: 'CANCELED' }).cancelOrder('HASH', '2')).status).toBe('UNVERIFIED_RECONCILE_REQUIRED')
    const wrongAccount = schwabReturning({ orderId: 7 }, '/trader/v1/accounts/OTHER/orders/7')
    expect((await wrongAccount.placeOrder('HASH', { ...buy, provider: 'schwab', accountId: 'HASH' })).status)
      .toBe('UNVERIFIED_RECONCILE_REQUIRED')
  })

  it('keeps missing fees unknown, avoids double-counting commission and deducts fees on a sale', async () => {
    const sell = { ...buy, action: 'SELL' as const, provider: 'schwab' as const, accountId: 'HASH' }
    const bare = await schwabReturning({ orderBalance: { orderValue: 10 } }).previewOrder('HASH', sell)
    expect(bare.estimatedCommissionMinor).toBeNull()
    const detailed = await schwabReturning({
      orderBalance: { orderValue: 10, projectedCommission: 1 },
      commissionAndFee: { commission: { commissionLegs: 1 }, fee: { feeLegs: 0.1 } }
    }).previewOrder('HASH', sell)
    expect(detailed.estimatedCommissionMinor).toBe(110)
    expect(detailed.estimatedTotalCostMinor).toBe(890)
    const ib = await ibkrReturning({ amount: { amount: 10, commission: 1 } })
      .previewOrder('U101', { ...buy, action: 'SELL' })
    expect(ib.estimatedTotalCostMinor).toBe(900)
  })
})

function ok(data: unknown) { return { ok: true, status: 200, text: JSON.stringify(data) } }

const activeOrder = {
  acct: buy.accountId, ticker: 'AAPL', orderId: '123', conid: 42,
  side: 'BUY', orderType: 'LMT', price: 10, secType: 'STK', status: 'Submitted',
  totalSize: 10, remainingQuantity: 10, filledQuantity: 0
}

const cleanup: Array<() => void> = []
afterEach(() => {
  while (cleanup.length) cleanup.pop()!()
})

function setupHub() {
  const securityDir = mkdtempSync(join(tmpdir(), 'gildstep-trade-lab-'))
  const sync = new BrokerSyncService({ securityDir })
  const state = {
    now: 1_800_000_000_000,
    order: { ...activeOrder },
    writes: [] as string[],
    response: async (_req: IbkrGatewayTransportRequest) => ok([{ order_id: '11', order_status: 'Submitted' }]),
    accounts: async () => ok([{ id: buy.accountId }]),
    orders: async () => ok({ orders: [state.order] })
  }
  const hub = new BrokerLiveHubService({
    securityDir,
    brokerSyncService: sync,
    nowProvider: () => new Date(state.now),
    ibkrTransportImpl: async (req) => {
      const { url, method } = req
      if (url.endsWith('/portfolio/accounts')) return state.accounts()
      if (url.includes('/secdef/search')) {
        return ok([{ conid: 42, symbol: 'AAPL', secType: 'STK', listingExchange: 'NASDAQ', currency: 'USD' }])
      }
      if (url.includes('/orders/whatif')) return ok({ amount: { amount: '10 USD' } })
      if (url.endsWith('/iserver/account/orders')) return state.orders()
      if (url.endsWith('/summary')) return ok({ netliquidation: { amount: 20, currency: 'USD' } })
      if (method !== 'GET' && !url.endsWith('/iserver/account')) {
        state.writes.push(url)
        return state.response(req)
      }
      return ok([])
    }
  })
  cleanup.push(() => {
    hub.dispose()
    sync.dispose()
    rmSync(securityDir, { recursive: true, force: true })
  })
  hub.updateIbkrGatewayConfig({ enabled: true })
  hub.setLiveTradingBetaEnabled(true)
  hub.setReadOnlyLock({ readOnlyLock: false })
  const approve = () => {
    const { approvalId, nonce } = hub.listPendingTradeApprovals()[0]
    return hub.resolveLiveTradeApproval({ approvalId, nonce, decision: 'approve', humanConfirmedCheckbox: true })
  }
  return { state, hub, approve }
}

describe('Approval lifetime and duplicate prevention', () => {
  it('never touches a disabled IBKR gateway for a new order', async () => {
    const { state, hub } = setupHub()
    hub.updateIbkrGatewayConfig({ enabled: false })
    let reads = 0
    state.accounts = async () => { reads++; return ok([]) }
    await expect(hub.requestLiveTradeApproval(buy)).rejects.toMatchObject({ code: 'BROKER_NOT_CONFIGURED' })
    expect(reads).toBe(0)
  })

  it('does not trust the first of multiple conflicting responses to a single order', async () => {
    const { state, hub, approve } = setupHub()
    state.response = async () => ok([{ order_id: '1', order_status: 'Submitted' }, { order_id: '2', order_status: 'Rejected' }])
    await hub.requestLiveTradeApproval(buy)
    expect((await approve()).status).toBe('unverified_reconcile_required')
    expect(hub.getReadOnlyLock()).toBe(true)
  })
  it('only permits one simultaneous identical ticket, and one post', async () => {
    const { hub, approve, state } = setupHub()
    const requests = await Promise.allSettled([hub.requestLiveTradeApproval(buy), hub.requestLiveTradeApproval(buy)])
    expect(requests.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const dispatch = approve()
    await dispatch
    expect(state.writes).toHaveLength(1)
  })

  it('invalidates the approval at the exact deadline and when required read access changes', async () => {
    const { hub, state } = setupHub()
    await hub.requestLiveTradeApproval(buy)
    state.now += 90_000
    expect(hub.listPendingTradeApprovals()).toHaveLength(0)
    await hub.requestLiveTradeApproval(buy)
    hub.updateBrokerReadableScopes({ ibkrGateway: { accountsAndBalances: false } })
    expect(hub.listPendingTradeApprovals()).toHaveLength(0)
    expect(state.writes).toHaveLength(0)
  })

  it('stops a replacement if there was a partial fill during review', async () => {
    const { hub, approve, state } = setupHub()
    const replace = { ...buy, action: 'REPLACE' as const, orderId: '123', quantity: 6 }
    await hub.requestLiveTradeApproval(replace)
    state.order.filledQuantity = 7
    state.order.remainingQuantity = 3
    await expect(approve()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    await expect(hub.requestLiveTradeApproval(replace)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(state.writes).toHaveLength(0)
  })

  it('blocks a duplicate during dispatch, then requires reconciliation after a lost response', async () => {
    const { hub, approve, state } = setupHub()
    let release!: () => void
    const waiting = new Promise<void>((res) => { release = res })
    state.response = async () => { await waiting; throw new Error('lost response') }
    await hub.requestLiveTradeApproval(buy)
    const active = approve()
    await expect(hub.requestLiveTradeApproval(buy)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    release()
    expect((await active).status).toBe('unverified_reconcile_required')
    expect(hub.getReadOnlyLock()).toBe(true)
    await expect(hub.requestLiveTradeApproval(buy)).rejects.toMatchObject({ code: 'ORDER_LIMIT_ZERO_LOCKED' })
    expect(state.writes).toHaveLength(1)
  })

  it('does not re-send a Schwab order after refreshing a 401 response', async () => {
    let attempts = 0
    const client = new SchwabFullTraderClient({
      tokenProvider: {
        getValidSchwabAccessToken: async () => ({ accessToken: 'mock', expiresAt: null, accountHash: 'HASH' }),
        getSchwabAccountHash: () => 'HASH'
      },
      fetchImpl: async () => { attempts++; return { ok: false, status: 401, text: async () => '{}' } }
    })
    await expect(client.placeOrder('HASH', { ...buy, provider: 'schwab', accountId: 'HASH' })).rejects.toThrow()
    expect(attempts).toBe(1)
  })

  it('never loops on a repeated IBKR challenge and does not permit parallel duplicate orders', async () => {
    const { hub, approve, state } = setupHub()
    state.response = async () => ok([{ id: 'repeat', message: ['Review'] }])
    await hub.requestLiveTradeApproval(buy)
    expect((await approve()).status).toBe('confirmation_required')
    await expect(hub.requestLiveTradeApproval(buy)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    const challenge = hub.listPendingIbkrReplies()[0]
    const result = await hub.resolveIbkrOrderReply({ ...challenge, decision: 'confirm', humanConfirmedCheckbox: true })
    expect(result.status).toBe('unverified_reconcile_required')
    expect(hub.listPendingIbkrReplies()).toHaveLength(0)
    expect(state.writes).toHaveLength(2)
  })
})

describe('Live provider synchronization', () => {
  it('blocks cancellation when the same ID has conflicting working order rows', async () => {
    const { state, hub } = setupHub()
    state.orders = async () => ok({ orders: [activeOrder, { ...activeOrder, side: 'SELL' }] })
    await expect(hub.requestLiveTradeApproval({
      provider: 'ibkr', accountId: 'U101', action: 'CANCEL', symbol: 'AAPL', orderId: '123'
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(state.writes).toHaveLength(0)
  })
  it('queries each distinct verified IBKR account once and ignores rows for other accounts', async () => {
    const { state, hub } = setupHub()
    state.accounts = async () => ok([{ id: 'U101' }, { id: 'U202' }, { id: 'U101' }])
    let calls = 0
    state.orders = async () => {
      const acct = ++calls === 1 ? 'U101' : 'U202'
      return ok({ orders: [{ ...activeOrder, acct }, { ...activeOrder, acct: 'UNRELATED' }] })
    }
    const snap = await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    expect(calls).toBe(2)
    expect(snap.accounts.map((a) => a.accountId)).toEqual(['U101', 'U202'])
    expect(snap.workingOrders.map((o) => o.accountId)).toEqual(['U101', 'U202'])
    expect(snap.analytics.combinedNetLiquidationBaseMinor).toBe(4000)
  })

  it('does not roll back account membership when an older refresh finishes late', async () => {
    const { state, hub } = setupHub()
    let release!: () => void
    const waiting = new Promise<void>((res) => { release = res })
    let index = 0
    state.accounts = async () => {
      if (++index > 1) return ok([{ id: 'U202' }])
      await waiting
      return ok([{ id: 'U101' }])
    }
    const older = hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    const fresh = await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    release()
    await older
    expect(fresh.accounts[0]?.accountId).toBe('U202')
    expect(hub.getCachedBrokerLiveSnapshot()?.accounts[0]?.accountId).toBe('U202')
    await expect(hub.requestLiveTradeApproval(buy)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('does not discard balances on an optional order feed failure', async () => {
    const { state, hub } = setupHub()
    state.orders = async () => ({ ok: false, status: 503, text: '' })
    const snap = await hub.getBrokerLiveSnapshot({ providers: ['ibkr'] })
    expect(snap.accounts).toHaveLength(1)
    expect(snap.workingOrders).toEqual([])
    expect(snap.warnings.length).toBeGreaterThan(0)
  })

  it('serializes account selection and its order read as one operation', async () => {
    let selected = ''
    const client = new IbkrClientPortalClient({
      transportImpl: async ({ url, body }) => {
        if (url.endsWith('/iserver/account')) selected = JSON.parse(body!).acctId
        if (url.endsWith('/iserver/account/orders')) {
          await new Promise((res) => setTimeout(res, 3))
          return ok({ orders: [{ ...activeOrder, acct: selected }] })
        }
        return ok({})
      }
    })
    const [a, b] = await Promise.all([client.getLiveOrders('U101'), client.getLiveOrders('U202')])
    expect([a[0]?.accountId, b[0]?.accountId]).toEqual(['U101', 'U202'])
  })

  it('never reports an incomplete page of positions or merges a different account into this one', async () => {
    const page = { acctId: 'U101', ticker: 'AAPL', position: 1, currency: 'USD', mktPrice: 10 }
    const client = new IbkrClientPortalClient({
      transportImpl: async ({ url }) => url.endsWith('/0')
        ? ok(Array.from({ length: 30 }, (_, i) => ({ ...page, ticker: 'T' + i })))
        : { ok: false, status: 503, text: '' }
    })
    await expect(client.getLivePositions('U101')).rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
    const crossed = ibkrReturning([{ ...page, acctId: 'U202' }])
    await expect(crossed.getLivePositions('U101')).rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
  })

  it('collapses duplicate execution rows and rejects inconsistent fills with the same account and execution ID', async () => {
    const execution = { execution_id: 'EX1', account: 'U101', symbol: 'AAPL', side: 'B', size: 1, price: 4, currency: 'USD' }
    const rows = await ibkrReturning([execution, execution, { ...execution, account: 'U202' }]).getRecentExecutions()
    expect(rows.map((row) => row.accountId)).toEqual(['U101', 'U202'])
    await expect(ibkrReturning([execution, { ...execution, price: 3 }]).getRecentExecutions())
      .rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
  })
})
