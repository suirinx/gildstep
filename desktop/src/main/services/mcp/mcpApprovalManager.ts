import crypto from 'node:crypto'
import type {
  McpApprovalStatus,
  McpPendingApprovalRecord
} from '../../../shared/types/domain'
import type { ResolveMcpApprovalInput } from '../../../shared/types/ipc'
import { MCP_DEFAULT_APPROVAL_TIMEOUT_MS } from './mcpToolMetadata'
import { sanitizeAuditSummary } from './mcpPrivacyHelpers'

interface ManagedApprovalEntry {
  record: McpPendingApprovalRecord
  timer: ReturnType<typeof setTimeout> | null
  resolveWait: ((status: Exclude<McpApprovalStatus, 'pending'>) => void) | null
}

/**
 * Desktop Popup Secondary Confirmation Gate for high-risk destructive MCP tools.
 * Tracks pending approvals with automatic expiry, explicit user approve/reject,
 * and immediate cancellation on vault lock or security context revocation.
 */
export class McpApprovalManager {
  private readonly nowProvider: () => Date
  private readonly timeoutMs: number
  private readonly onApprovalRequested?: (approval: McpPendingApprovalRecord) => void
  private readonly entries = new Map<string, ManagedApprovalEntry>()
  private readonly maxRetainedEntries = 100

  constructor(options: {
    nowProvider: () => Date
    timeoutMs?: number
    onApprovalRequested?: (approval: McpPendingApprovalRecord) => void
  }) {
    this.nowProvider = options.nowProvider
    this.timeoutMs = Math.max(10, Math.trunc(options.timeoutMs ?? MCP_DEFAULT_APPROVAL_TIMEOUT_MS))
    this.onApprovalRequested = options.onApprovalRequested
  }

  private pruneOldSettledEntries(): void {
    if (this.entries.size <= this.maxRetainedEntries) return
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= this.maxRetainedEntries) break
      if (entry.record.status !== 'pending') {
        this.entries.delete(id)
      }
    }
  }

  private settle(approvalId: string, nextStatus: Exclude<McpApprovalStatus, 'pending'>): McpPendingApprovalRecord | null {
    const entry = this.entries.get(approvalId)
    if (!entry) return null
    if (entry.record.status !== 'pending') {
      return { ...entry.record }
    }
    if (entry.timer) {
      clearTimeout(entry.timer)
      entry.timer = null
    }
    entry.record = {
      ...entry.record,
      status: nextStatus
    }
    const resolver = entry.resolveWait
    entry.resolveWait = null
    resolver?.(nextStatus)
    this.pruneOldSettledEntries()
    return { ...entry.record }
  }

  public requestApproval(input: {
    toolName: string
    actionSummary: string
    impactDetail: string
    riskLevel: 'high' | 'critical'
  }): {
    record: McpPendingApprovalRecord
    promise: Promise<Exclude<McpApprovalStatus, 'pending'>>
  } {
    const approvalId = `mcp-apr-${crypto.randomUUID()}`
    const nowMs = this.nowProvider().getTime()
    const record: McpPendingApprovalRecord = {
      approvalId,
      toolName: input.toolName,
      actionSummary: sanitizeAuditSummary(input.actionSummary, 240),
      impactDetail: sanitizeAuditSummary(input.impactDetail, 400),
      riskLevel: input.riskLevel,
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + this.timeoutMs).toISOString(),
      status: 'pending'
    }

    let resolveWait!: (status: Exclude<McpApprovalStatus, 'pending'>) => void
    const promise = new Promise<Exclude<McpApprovalStatus, 'pending'>>((resolve) => {
      resolveWait = resolve
    })

    const timer = setTimeout(() => {
      this.settle(approvalId, 'expired')
    }, this.timeoutMs)
    if (typeof (timer as NodeJS.Timeout).unref === 'function') {
      ;(timer as NodeJS.Timeout).unref()
    }

    this.entries.set(approvalId, {
      record,
      timer,
      resolveWait
    })

    if (this.onApprovalRequested) {
      try {
        this.onApprovalRequested({ ...record })
      } catch {
        // Isolate UI/callback failures from approval gate state
      }
    }

    return { record: { ...record }, promise }
  }

  public listPending(): McpPendingApprovalRecord[] {
    const nowMs = this.nowProvider().getTime()
    const pending: McpPendingApprovalRecord[] = []
    for (const [id, entry] of this.entries) {
      if (entry.record.status !== 'pending') continue
      if (Date.parse(entry.record.expiresAt) <= nowMs) {
        this.settle(id, 'expired')
        continue
      }
      pending.push({ ...entry.record })
    }
    return pending
  }

  public hasPending(): boolean {
    return this.listPending().length > 0
  }

  public resolve(input: ResolveMcpApprovalInput): McpPendingApprovalRecord | null {
    const entry = this.entries.get(input.approvalId)
    if (!entry) return null
    if (entry.record.status !== 'pending') {
      return { ...entry.record }
    }
    const nowMs = this.nowProvider().getTime()
    if (Date.parse(entry.record.expiresAt) <= nowMs) {
      return this.settle(input.approvalId, 'expired')
    }
    return this.settle(input.approvalId, input.approved ? 'approved' : 'rejected')
  }

  public cancelApproval(approvalId: string): McpPendingApprovalRecord | null {
    return this.settle(approvalId, 'cancelled')
  }

  public cancelAll(): McpPendingApprovalRecord[] {
    const cancelled: McpPendingApprovalRecord[] = []
    for (const [id, entry] of this.entries) {
      if (entry.record.status === 'pending') {
        const res = this.settle(id, 'cancelled')
        if (res) cancelled.push(res)
      }
    }
    return cancelled
  }
}
