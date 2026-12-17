// Modular IPC registration for v1.9.1 Dual-Broker Live API (IBKR Client Portal Local Gateway +
// Charles Schwab Full Trader/Market Data API) & Plan A Mandatory 2-Step Trade Approval Gate.

import type {
  BrokerLiveAuditRecord,
  BrokerLiveConfigSnapshot,
  BrokerLiveExecutionReceipt,
  BrokerLiveQuote,
  BrokerLiveSnapshot,
  BrokerOptionChainSnapshot,
  BrokerOrderIntentInput,
  BrokerOrderWhatIfPreview,
  BrokerPendingTradeApproval,
  BrokerReadableFeedSnapshot,
  BrokerReadableScopesConfig,
  IbkrGatewayTestResult,
  IbkrGatewayTickleResult,
  PendingIbkrReplyChallenge,
  RequestLiveTradeApprovalResult
} from '../../shared/types/domain'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import {
  brokerOrderIntentSchema,
  fetchBrokerReadableFeedSchema,
  getBrokerLiveQuotesSchema,
  getBrokerLiveSnapshotSchema,
  getBrokerOptionChainSchema,
  listBrokerLiveAuditSchema,
  requestLiveTradeApprovalSchema,
  resolveIbkrOrderReplySchema,
  resolveLiveTradeApprovalSchema,
  testIbkrGatewayConnectionSchema,
  updateBrokerReadableScopesSchema,
  updateIbkrGatewayConfigSchema
} from '../../shared/schemas/ipc'
import type { GuardedIpcContext } from '../security/guard'
import type { BrokerLiveHubService } from '../services/broker/brokerLiveHubService'

export interface BrokerLiveIpcRegisterFn {
  <T>(
    channel: string,
    opts: {
      allowWhileLocked?: boolean
      mutatesDb?: boolean
      allowWhenDbUnhealthy?: boolean
      sensitive?: boolean
      allowLedgerGenerationChange?: boolean
      isLifecycleOp?: boolean
      allowStaleContext?: boolean
    },
    handler: (payload: unknown, ctx: GuardedIpcContext) => Promise<T> | T
  ): void
}

export interface RegisterBrokerLiveIpcDeps {
  register: BrokerLiveIpcRegisterFn
  brokerLiveHubService: BrokerLiveHubService
  onSafeLog?: (event: string, code?: string) => void
}

export function registerBrokerLiveIpcHandlers(deps: RegisterBrokerLiveIpcDeps): void {
  const { register, brokerLiveHubService, onSafeLog } = deps

  register(
    IPC_CHANNELS.BROKER_LIVE_GET_CONFIG,
    { allowWhenDbUnhealthy: true },
    (): BrokerLiveConfigSnapshot => brokerLiveHubService.getBrokerLiveConfig()
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_UPDATE_IBKR_GATEWAY,
    { allowWhenDbUnhealthy: true },
    (payload): BrokerLiveConfigSnapshot => {
      const parsed = updateIbkrGatewayConfigSchema.parse(payload)
      const updated = brokerLiveHubService.updateIbkrGatewayConfig(parsed)
      onSafeLog?.(
        'broker_live_ibkr_config_updated',
        updated.ibkrGateway.enabled ? 'enabled' : 'disabled'
      )
      return updated
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_TEST_IBKR_GATEWAY,
    { allowWhenDbUnhealthy: true },
    async (payload): Promise<IbkrGatewayTestResult> => {
      const parsed = testIbkrGatewayConnectionSchema.parse(payload)
      const res = await brokerLiveHubService.testIbkrGatewayConnection(parsed?.baseUrl)
      onSafeLog?.('broker_live_ibkr_test', res.authenticated ? 'authenticated' : res.reachable ? 'unauthenticated' : 'unreachable')
      return res
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_TICKLE_IBKR_GATEWAY,
    { allowWhenDbUnhealthy: true },
    async (): Promise<IbkrGatewayTickleResult> => {
      const res = await brokerLiveHubService.tickleIbkrGateway()
      onSafeLog?.('broker_live_ibkr_tickle', res.ok ? 'ok' : 'unauthenticated')
      return res
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_GET_SNAPSHOT,
    {},
    async (payload): Promise<BrokerLiveSnapshot> => {
      const parsed = getBrokerLiveSnapshotSchema.parse(payload)
      return brokerLiveHubService.getBrokerLiveSnapshot(parsed)
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_GET_QUOTES,
    {},
    async (payload): Promise<BrokerLiveQuote[]> => {
      const parsed = getBrokerLiveQuotesSchema.parse(payload)
      return brokerLiveHubService.getBrokerLiveQuotes(parsed)
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_GET_OPTION_CHAIN,
    {},
    async (payload): Promise<BrokerOptionChainSnapshot> => {
      const parsed = getBrokerOptionChainSchema.parse(payload)
      return brokerLiveHubService.getBrokerOptionChain(parsed)
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_PREVIEW_WHATIF,
    {},
    async (payload): Promise<BrokerOrderWhatIfPreview> => {
      const parsed = brokerOrderIntentSchema.parse(payload)
      return brokerLiveHubService.previewBrokerOrderWhatIf(
        parsed as unknown as BrokerOrderIntentInput,
        'ui'
      )
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_REQUEST_TRADE_APPROVAL,
    {},
    async (payload): Promise<RequestLiveTradeApprovalResult> => {
      const parsed = requestLiveTradeApprovalSchema.parse(payload)
      const res = await brokerLiveHubService.requestLiveTradeApproval(
        parsed.intent as unknown as BrokerOrderIntentInput,
        parsed.source ?? 'ui'
      )
      onSafeLog?.('broker_live_trade_approval_requested', `${res.intent.provider}_${res.intent.action}`)
      return res
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_RESOLVE_TRADE_APPROVAL,
    {},
    async (payload): Promise<BrokerLiveExecutionReceipt> => {
      const parsed = resolveLiveTradeApprovalSchema.parse(payload)
      const res = await brokerLiveHubService.resolveLiveTradeApproval(parsed)
      onSafeLog?.('broker_live_trade_approval_resolved', `${res.provider}_${res.status}`)
      return res
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_APPROVALS,
    { allowWhenDbUnhealthy: true },
    (): BrokerPendingTradeApproval[] => brokerLiveHubService.listPendingTradeApprovals()
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_LIST_PENDING_REPLIES,
    { allowWhenDbUnhealthy: true },
    (): PendingIbkrReplyChallenge[] => brokerLiveHubService.listPendingIbkrReplies()
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_RESOLVE_IBKR_REPLY,
    {},
    async (payload): Promise<BrokerLiveExecutionReceipt> => {
      const parsed = resolveIbkrOrderReplySchema.parse(payload)
      const res = await brokerLiveHubService.resolveIbkrOrderReply(parsed)
      onSafeLog?.('broker_live_ibkr_reply_resolved', `${res.provider}_${res.status}`)
      return res
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_GET_READABLE_SCOPES,
    { allowWhenDbUnhealthy: true },
    (): BrokerReadableScopesConfig => brokerLiveHubService.getBrokerReadableScopes()
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_UPDATE_READABLE_SCOPES,
    { allowWhenDbUnhealthy: true },
    (payload): BrokerReadableScopesConfig => {
      const parsed = updateBrokerReadableScopesSchema.parse(payload)
      const updated = brokerLiveHubService.updateBrokerReadableScopes(parsed)
      onSafeLog?.('broker_live_readable_scopes_updated', parsed.preset ?? 'custom')
      return updated
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_FETCH_READABLE_FEED,
    {},
    async (payload): Promise<BrokerReadableFeedSnapshot> => {
      const parsed = fetchBrokerReadableFeedSchema.parse(payload)
      return brokerLiveHubService.fetchBrokerReadableFeed(parsed)
    }
  )

  register(
    IPC_CHANNELS.BROKER_LIVE_LIST_AUDIT,
    { allowWhenDbUnhealthy: true },
    (payload): BrokerLiveAuditRecord[] => {
      const parsed = listBrokerLiveAuditSchema.parse(payload)
      return brokerLiveHubService.listBrokerLiveAudit(parsed)
    }
  )
}
