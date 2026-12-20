// Privacy-Safe Runtime Telemetry & Self-Healing Hub for Gildstep.
// Bounded FIFO ring buffer (cap = 200) + real-time pub/sub listener registry.
// Strictly strips filesystem paths, URLs with query strings, emails, tokens,
// currency amounts, and >=4-digit numbers so zero sensitive financial data or canaries leak.

import crypto from 'node:crypto'
import {
  MARKETS,
  RUNTIME_HEALTH_EVENT_KINDS,
  RUNTIME_HEALTH_SEVERITIES,
  type Market,
  type RuntimeHealthEvent,
  type RuntimeHealthEventKind,
  type RuntimeHealthFeedResult,
  type RuntimeHealthSeverity
} from '../../../shared/types/domain'

export const RUNTIME_TELEMETRY_MAX_EVENTS = 200

const ALLOWED_VIEWS = new Set([
  'overview',
  'holdings',
  'journal',
  'returns',
  'plan',
  'market',
  'tools',
  'rebalance',
  'obligations',
  'alerts',
  'intel',
  'short_term',
  'settings'
])

const MARKET_SET = new Set<string>(MARKETS)
const KIND_SET = new Set<string>(RUNTIME_HEALTH_EVENT_KINDS)
const SEVERITY_SET = new Set<string>(RUNTIME_HEALTH_SEVERITIES)

export interface EmitRuntimeHealthEventInput {
  kind: RuntimeHealthEventKind
  severity?: RuntimeHealthSeverity
  code: string
  source: string
  view?: string | null
  symbol?: string | null
  market?: Market | string | null
  message?: string | null
  count?: number
}

export interface ListRuntimeEventsFilter {
  limit?: number
  severity?: RuntimeHealthSeverity
  kind?: RuntimeHealthEventKind
  since?: string
}

/**
 * Aggressively sanitizes free text for runtime telemetry:
 * strips local paths, URLs with query strings, emails, tokens/secrets, currency amounts,
 * comma-formatted numbers, and ANY standalone >=4-digit number (preventing amount/PIN/canary leaks).
 */
export function sanitizeTelemetryText(raw: string, maxLen = 200): string {
  const cleaned = raw
    // Strip Windows / UNC / POSIX local paths
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/\\\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(
      /(?:\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|AppData|ProgramData)\/[^\s"'`,;)\]}]+)/gi,
      '[local-path]'
    )
    // Strip URLs with query strings or credentials
    .replace(/https?:\/\/[^\s"'`<>]*[?@][^\s"'`<>]*/gi, '[url]')
    .replace(/https?:\/\/[^\s"'`<>]+/gi, '[url]')
    // Strip email addresses
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email]')
    // Strip Bearer / API tokens / secret assignments
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(
      /\b(?:pin|passphrase|password|passwd|secret|apikey|api_key|token|cookie|session)\s*[:=]\s*\S+/gi,
      '[redacted]'
    )
    .replace(/\b(?:sk|ghp|hf|tok|token|secret|apikey)[-_:=][A-Za-z0-9._~+/=-]{6,}\b/gi, '[redacted]')
    // Strip currency-prefixed amounts
    .replace(
      /(?:¥|\$|HK\$|JP¥|S\$|€|£|₩|CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[\d,]+(?:\.\d+)?/gi,
      '[amount]'
    )
    // Strip comma-formatted numbers
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '[num]')
    // Strip ALL standalone >=4-digit numbers (prevents canary / balance / account / PIN leakage)
    .replace(/(?<!\d)\d{4,}(?:\.\d+)?(?!\d)/g, '[num]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()

  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 3))}...`
}

export function sanitizeTelemetryCode(raw: string): string {
  const cleaned = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_:-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 48)
  return cleaned || 'UNKNOWN_EVENT'
}

export function sanitizeTelemetrySource(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._:-]/g, '_')
    .slice(0, 48)
  return cleaned || 'runtime'
}

export function sanitizeTelemetrySymbol(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim().toUpperCase()
  if (!/^[A-Z0-9.^_-]{1,20}$/.test(trimmed)) return undefined
  return trimmed
}

export function sanitizeTelemetryView(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const lower = raw.trim().toLowerCase()
  return ALLOWED_VIEWS.has(lower) ? lower : undefined
}

function defaultSeverityForKind(kind: RuntimeHealthEventKind): RuntimeHealthSeverity {
  switch (kind) {
    case 'uncaught_exception':
    case 'renderer_process_gone':
    case 'db_health_changed':
      return 'critical'
    case 'unhandled_rejection':
    case 'child_process_gone':
    case 'renderer_console_error':
    case 'renderer_ui_error':
    case 'ipc_error':
    case 'sync_error':
      return 'error'
    case 'quote_degraded':
    case 'broker_pending_check':
      return 'warn'
    case 'self_heal_action':
    default:
      return 'info'
  }
}

function defaultMessageForEvent(kind: RuntimeHealthEventKind, code: string, source: string): string {
  switch (kind) {
    case 'uncaught_exception':
      return `Main process uncaught exception (${code})`
    case 'unhandled_rejection':
      return `Main process unhandled rejection (${code})`
    case 'child_process_gone':
      return `Electron child process exited unexpectedly (${code})`
    case 'renderer_process_gone':
      return `Renderer process terminated (${code})`
    case 'renderer_console_error':
      return `Renderer console error captured (${code})`
    case 'renderer_ui_error':
      return `Renderer UI error captured (${code})`
    case 'ipc_error':
      return `IPC handler error on ${source} (${code})`
    case 'quote_degraded':
      return `Quote provider degraded or fell back (${code})`
    case 'sync_error':
      return `Sync transport reported an error or open conflict (${code})`
    case 'broker_pending_check':
      return `Broker live order entered uncertain pending-check state (${code})`
    case 'db_health_changed':
      return `Database health state changed (${code})`
    case 'self_heal_action':
      return `Self-healing action executed (${code})`
  }
}

export interface RuntimeTelemetryHubOptions {
  maxEvents?: number
  nowProvider?: () => Date
}

export class RuntimeTelemetryHub {
  private readonly maxEvents: number
  private readonly nowProvider: () => Date
  private readonly buffer: RuntimeHealthEvent[] = []
  private readonly listeners = new Set<(event: RuntimeHealthEvent) => void>()

  constructor(options: RuntimeTelemetryHubOptions = {}) {
    this.maxEvents = Math.max(10, Math.min(1000, Math.trunc(options.maxEvents ?? RUNTIME_TELEMETRY_MAX_EVENTS)))
    this.nowProvider = options.nowProvider ?? (() => new Date())
  }

  public emit(input: EmitRuntimeHealthEventInput): RuntimeHealthEvent {
    const kind: RuntimeHealthEventKind = KIND_SET.has(input.kind)
      ? input.kind
      : 'self_heal_action'
    const severity: RuntimeHealthSeverity =
      input.severity && SEVERITY_SET.has(input.severity)
        ? input.severity
        : defaultSeverityForKind(kind)
    const code = sanitizeTelemetryCode(input.code)
    const source = sanitizeTelemetrySource(input.source)
    const view = sanitizeTelemetryView(input.view)
    const symbol = sanitizeTelemetrySymbol(input.symbol)
    const market =
      typeof input.market === 'string' && MARKET_SET.has(input.market)
        ? (input.market as Market)
        : undefined
    const message =
      input.message && input.message.trim().length > 0
        ? sanitizeTelemetryText(input.message)
        : defaultMessageForEvent(kind, code, source)
    const count =
      typeof input.count === 'number' && Number.isFinite(input.count) && input.count >= 0
        ? Math.min(999, Math.trunc(input.count))
        : undefined

    const event: RuntimeHealthEvent = {
      id: crypto.randomUUID(),
      timestamp: this.nowProvider().toISOString(),
      kind,
      severity,
      code,
      source,
      ...(view ? { view } : {}),
      ...(symbol ? { symbol } : {}),
      ...(market ? { market } : {}),
      message,
      ...(count !== undefined ? { count } : {})
    }

    this.buffer.push(event)
    while (this.buffer.length > this.maxEvents) {
      this.buffer.shift()
    }

    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber failures
      }
    }

    return event
  }

  public listEvents(filter: ListRuntimeEventsFilter = {}): RuntimeHealthEvent[] {
    let items = [...this.buffer].reverse() // newest first
    if (filter.severity) {
      items = items.filter((e) => e.severity === filter.severity)
    }
    if (filter.kind) {
      items = items.filter((e) => e.kind === filter.kind)
    }
    if (filter.since) {
      items = items.filter((e) => e.timestamp >= filter.since!)
    }
    const limit =
      typeof filter.limit === 'number' && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(this.maxEvents, filter.limit)
        : 50
    return items.slice(0, limit)
  }

  public getFeed(filter: ListRuntimeEventsFilter = {}): RuntimeHealthFeedResult {
    const countsByKind: Record<string, number> = {}
    let errorCount = 0
    let warnCount = 0
    let criticalCount = 0

    for (const ev of this.buffer) {
      countsByKind[ev.kind] = (countsByKind[ev.kind] ?? 0) + 1
      if (ev.severity === 'critical') criticalCount += 1
      else if (ev.severity === 'error') errorCount += 1
      else if (ev.severity === 'warn') warnCount += 1
    }

    return {
      events: this.listEvents(filter),
      summary: {
        totalBuffered: this.buffer.length,
        errorCount,
        warnCount,
        criticalCount,
        latestTimestamp: this.buffer.length > 0 ? this.buffer[this.buffer.length - 1].timestamp : null,
        countsByKind
      }
    }
  }

  public subscribe(listener: (event: RuntimeHealthEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  public clear(): void {
    this.buffer.length = 0
  }
}
