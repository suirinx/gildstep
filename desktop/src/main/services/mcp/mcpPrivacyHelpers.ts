import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type {
  AssetClass,
  BehaviorTagMatrixCell,
  CurrencyCode,
  Market,
  McpAccessMode,
  McpActionAuditRecord,
  OhlcvAdjustmentMode,
  PreTradeActionKind,
  PriceUnit,
  QuantFactorStrategyId,
  SignalHorizonEvaluation,
  SignalOutcomeHorizon,
  StrategyLensId
} from '../../../shared/types/domain'
import {
  CURRENCIES,
  MARKETS,
  OHLCV_ADJUSTMENT_MODES,
  QUANT_FACTOR_STRATEGIES,
  SIGNAL_OUTCOME_HORIZONS,
  STRATEGY_LENS_IDS
} from '../../../shared/types/domain'
import { BUILTIN_QUANT_ETF_UNIVERSE } from '../../../shared/engine/quantLabShared'
import { sanitizeTickerForRatioMode } from '../../../shared/engine/riskExposure'
import type { ListMcpActionAuditInput } from '../../../shared/types/ipc'
import {
  MCP_ALLOWED_EMOTION_TAGS,
  MCP_ALLOWED_STRATEGY_TAGS,
  MCP_FORBIDDEN_ARG_KEYS,
  MCP_FORBIDDEN_PIN_KEY_RE,
  MCP_FORBIDDEN_SECRET_EXACT_KEYS,
  MCP_FORBIDDEN_SECRET_SUBSTRING_RE,
  type McpToolCategory
} from './mcpToolMetadata'
import type { McpBackupCallbackResult, McpReposAccess } from './mcpService'

// ---------------------------------------------------------------------------
// Policy Error & Forbidden Argument / Secret / Live-Bridge Guards
// ---------------------------------------------------------------------------

export class McpPolicyError extends Error {
  public readonly code: string
  public readonly auditOutcome: McpActionAuditRecord['outcome']

  constructor(
    code: string,
    message: string,
    auditOutcome: McpActionAuditRecord['outcome'] = 'blocked'
  ) {
    super(message)
    this.name = 'McpPolicyError'
    this.code = code
    this.auditOutcome = auditOutcome
  }
}

export function findForbiddenRawArgKey(value: unknown, depth = 0): string | null {
  if (depth > 10 || !value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenRawArgKey(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const lower = key.toLowerCase()
    if (depth === 0 && MCP_FORBIDDEN_ARG_KEYS.has(lower)) {
      return key
    }
    if (depth > 0 && (lower === 'sql' || lower === 'dbpath' || lower === 'db_path')) {
      return key
    }
    const nested = findForbiddenRawArgKey(child, depth + 1)
    if (nested) return nested
  }
  return null
}

export function findForbiddenSecretKey(value: unknown, depth = 0): string | null {
  if (depth > 10 || !value || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForbiddenSecretKey(item, depth + 1)
      if (hit) return hit
    }
    return null
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const lower = key.toLowerCase()
    if (
      MCP_FORBIDDEN_SECRET_EXACT_KEYS.has(lower) ||
      MCP_FORBIDDEN_SECRET_SUBSTRING_RE.test(key) ||
      MCP_FORBIDDEN_PIN_KEY_RE.test(key)
    ) {
      return key
    }
    const nested = findForbiddenSecretKey(child, depth + 1)
    if (nested) return nested
  }
  return null
}

export function containsLiveBridgeMode(value: unknown, depth = 0): boolean {
  if (depth > 8 || !value || typeof value !== 'object') return false
  if (Array.isArray(value)) {
    return value.some((item) => containsLiveBridgeMode(item, depth + 1))
  }
  const obj = value as Record<string, unknown>
  if (obj.liveBridgeEnabled === true) return true
  if (obj.executionMode !== undefined && obj.executionMode !== null) {
    if (typeof obj.executionMode !== 'string') return true
    if (obj.executionMode.trim().toLowerCase() !== 'paper') return true
  }
  for (const child of Object.values(obj)) {
    if (containsLiveBridgeMode(child, depth + 1)) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// Privacy Fence, Redaction & Diagnostics / Audit Sanitizers
// ---------------------------------------------------------------------------

const PRIVACY_AMOUNT_KEY_RE = /(Minor|Scaled|Micros)$/i
const PRIVACY_NUMERIC_KEY_RE = /(price|quantity|amount|balance|value)/i
const PRIVACY_FORBIDDEN_KEYS = new Set(
  [
    'accountLabel',
    'accountName',
    'accountNames',
    'accountNameById',
    'institution',
    'externalAccountRef',
    'accountRef',
    'note',
    'notes',
    'thesis',
    'thesisNote',
    'thesisSummary',
    'invalidationCondition',
    'latestThesis',
    'previousThesis',
    'latestInvalidation',
    'previousInvalidation',
    'guardrailReason',
    'rawResponseText',
    'dbPath',
    'filePath',
    'executablePath',
    'quarantineDir'
  ].map((k) => k.toLowerCase())
)

export function sanitizeDiagnosticsString(text: string): string {
  return text
    .replace(/[A-Za-z]:\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/\\\\[^\s"'`,;)\]}]+/g, '[local-path]')
    .replace(/(?:\/(?:Users|home|tmp|var|etc|opt|mnt|Volumes|AppData)\/[^\s"'`,;)\]}]+)/gi, '[local-path]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|hf|tok|token|secret|apikey|api_key)[-_:=][A-Za-z0-9._~+/=-]{6,}\b/gi, '[redacted]')
    .trim()
}

export function sanitizeAuditSummary(raw: string, maxLen = 240): string {
  const cleaned = sanitizeDiagnosticsString(raw)
    .replace(/\b(?:pin|passphrase|password|passwd|secret|apikey|api_key|token)\s*[:=]\s*\S+/gi, '[redacted]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 3))}...`
}

/**
 * Deep privacy fence for `privacy_ratio_only`: removes every minor-unit amount, scaled price/quantity,
 * numeric price/amount/value field, account name and free-text note at any depth.
 */
export function stripMonetaryAndAccountFields(value: unknown, depth = 0): unknown {
  if (depth > 32) return null
  if (Array.isArray(value)) {
    return value.map((item) => stripMonetaryAndAccountFields(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVACY_AMOUNT_KEY_RE.test(key)) continue
      if (PRIVACY_FORBIDDEN_KEYS.has(key.toLowerCase())) continue
      if (PRIVACY_NUMERIC_KEY_RE.test(key) && typeof child === 'number') continue
      out[key] = stripMonetaryAndAccountFields(child, depth + 1)
    }
    return out
  }
  return value
}

export const BUILTIN_QUANT_TICKER_SET = new Set<string>(
  BUILTIN_QUANT_ETF_UNIVERSE.flatMap((d) => {
    const upper = d.symbol.trim().toUpperCase()
    return d.market === 'HK' && /^\d+$/.test(upper) ? [upper, upper.padStart(5, '0')] : [upper]
  })
)

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function collectSensitivePrivacyContext(
  repos: McpReposAccess,
  extraLabels: readonly (string | null | undefined)[] = []
): { sensitiveLabels: string[]; trustedNumericTickers: Set<string> } {
  const labelSet = new Set<string>()
  const trustedNumericTickers = new Set<string>(
    Array.from(BUILTIN_QUANT_TICKER_SET).filter((sym) => /^\d{4,6}$/.test(sym))
  )

  const addLabel = (raw: string | null | undefined): void => {
    const trimmed = (raw ?? '').trim()
    if (trimmed.length >= 2) {
      labelSet.add(trimmed)
    }
  }
  const addTicker = (raw: string | null | undefined): void => {
    const upper = (raw ?? '').trim().toUpperCase()
    if (/^\d{4,6}$/.test(upper)) {
      trustedNumericTickers.add(upper)
    }
  }

  for (const extra of extraLabels) addLabel(extra)

  try {
    if (typeof repos.portfolio.listAccounts === 'function') {
      for (const acc of repos.portfolio.listAccounts({ includeArchived: true })) {
        addLabel(acc.name)
        addLabel(acc.institution)
        addLabel(acc.notes)
      }
    }
  } catch {
    // ignore
  }
  try {
    if (typeof repos.portfolio.listPositions === 'function') {
      for (const p of repos.portfolio.listPositions({ scope: 'net_worth', groupScopeKey: 'ALL' })) {
        addLabel(p.asset?.name)
        addTicker(p.asset?.symbol)
      }
    }
  } catch {
    // ignore
  }
  try {
    if (typeof repos.portfolio.listWatchlist === 'function') {
      for (const w of repos.portfolio.listWatchlist()) {
        addLabel(w.name)
        addLabel(w.thesisNote)
        addLabel(w.strategyTag)
        addTicker(w.symbol)
      }
    }
  } catch {
    // ignore
  }

  return {
    sensitiveLabels: Array.from(labelSet).sort((a, b) => b.length - a.length),
    trustedNumericTickers
  }
}

export function redactPrivacyText(
  text: string,
  sensitiveLabels: readonly string[],
  trustedNumericTickers: ReadonlySet<string>,
  replacement = '[redacted]'
): string {
  let out = sanitizeDiagnosticsString(text)
  for (const label of sensitiveLabels) {
    if (label.length < 2) continue
    const re = new RegExp(escapeRegExpLiteral(label), 'gi')
    out = out.replace(re, replacement)
  }
  // Redact currency-prefixed amounts (e.g. "¥83,625.17", "CNY 8362517", "$12,345.67")
  out = out.replace(/(?:¥|\$|HK\$|JP¥|S\$|€|£|₩|CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\s*[\d,]+(?:\.\d+)?/gi, '[amount]')
  // Redact comma-formatted numbers (e.g. "8,362,517" or "83,625.17")
  out = out.replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, '[redacted]')
  // Redact high-precision decimal numbers (>=3 fractional digits) or long numeric sequences (>=5 digits) unless a trusted ticker
  out = out.replace(/(?<!\d)\d+\.\d{3,}(?!\d)/g, '[redacted]')
  out = out.replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, (match) =>
    trustedNumericTickers.has(match) ? match : '[redacted]'
  )
  return out.trim()
}

export function aggregateAllowlistedBehaviorTagMatrix(
  cells: readonly BehaviorTagMatrixCell[]
): {
  sanitizedCells: BehaviorTagMatrixCell[]
  unallowlistedTags: string[]
} {
  const unallowlistedTags: string[] = []
  const buckets = new Map<
    string,
    {
      emotionTag: string
      strategyTag: string
      tradeCount: number
      buyCount: number
      sellCount: number
      evaluated20dCount: number
      returnWeightedSum: number
      returnWeightTotal: number
      winWeightedSum: number
      winWeightTotal: number
    }
  >()

  for (const cell of cells) {
    const rawEmotion = (cell.emotionTag ?? '').trim()
    const rawStrategy = (cell.strategyTag ?? '').trim()
    const emotionAllowed = rawEmotion.length > 0 && MCP_ALLOWED_EMOTION_TAGS.has(rawEmotion)
    const strategyAllowed = rawStrategy.length > 0 && MCP_ALLOWED_STRATEGY_TAGS.has(rawStrategy)

    if (rawEmotion.length > 0 && !emotionAllowed) {
      unallowlistedTags.push(rawEmotion)
    }
    if (rawStrategy.length > 0 && !strategyAllowed) {
      unallowlistedTags.push(rawStrategy)
    }

    const mappedEmotion = emotionAllowed ? rawEmotion : 'other'
    const mappedStrategy = strategyAllowed ? rawStrategy : 'other'
    const key = `${mappedEmotion}||${mappedStrategy}`

    const acc = buckets.get(key) ?? {
      emotionTag: mappedEmotion,
      strategyTag: mappedStrategy,
      tradeCount: 0,
      buyCount: 0,
      sellCount: 0,
      evaluated20dCount: 0,
      returnWeightedSum: 0,
      returnWeightTotal: 0,
      winWeightedSum: 0,
      winWeightTotal: 0
    }

    acc.tradeCount += cell.tradeCount
    acc.buyCount += cell.buyCount
    acc.sellCount += cell.sellCount
    acc.evaluated20dCount += cell.evaluated20dCount

    if (cell.evaluated20dCount > 0 && cell.avg20dReturnBps !== null) {
      acc.returnWeightedSum += cell.avg20dReturnBps * cell.evaluated20dCount
      acc.returnWeightTotal += cell.evaluated20dCount
    }
    if (cell.evaluated20dCount > 0 && cell.winRate20dBps !== null) {
      acc.winWeightedSum += cell.winRate20dBps * cell.evaluated20dCount
      acc.winWeightTotal += cell.evaluated20dCount
    }

    buckets.set(key, acc)
  }

  const sanitizedCells: BehaviorTagMatrixCell[] = Array.from(buckets.values())
    .map((acc) => ({
      emotionTag: acc.emotionTag,
      strategyTag: acc.strategyTag,
      tradeCount: acc.tradeCount,
      buyCount: acc.buyCount,
      sellCount: acc.sellCount,
      evaluated20dCount: acc.evaluated20dCount,
      avg20dReturnBps:
        acc.returnWeightTotal > 0 ? Math.round(acc.returnWeightedSum / acc.returnWeightTotal) : null,
      winRate20dBps:
        acc.winWeightTotal > 0 ? Math.round(acc.winWeightedSum / acc.winWeightTotal) : null
    }))
    .sort((a, b) => b.tradeCount - a.tradeCount || a.emotionTag.localeCompare(b.emotionTag))

  return { sanitizedCells, unallowlistedTags }
}

export function redactOutcomesForPrivacy(
  outcomes: Record<SignalOutcomeHorizon, SignalHorizonEvaluation>
): Record<SignalOutcomeHorizon, Record<string, unknown>> {
  const out = {} as Record<SignalOutcomeHorizon, Record<string, unknown>>
  for (const h of SIGNAL_OUTCOME_HORIZONS) {
    const ev = outcomes?.[h]
    if (!ev) continue
    out[h] = {
      horizon: ev.horizon,
      targetDate: ev.targetDate,
      observedDate: ev.observedDate,
      returnBps: ev.returnBps,
      verdict: ev.verdict,
      evaluatedAt: ev.evaluatedAt,
      calendarMode: ev.calendarMode ?? 'trading_day',
      benchmarkCode: ev.benchmarkCode ?? null,
      benchmarkReturnBps: ev.benchmarkReturnBps ?? null,
      excessReturnBps: ev.excessReturnBps ?? null,
      mfeBps: ev.mfeBps ?? null,
      maeBps: ev.maeBps ?? null
    }
  }
  return out
}

export function buildTrustedSymbolResolver(repos: McpReposAccess) {
  const trustedAssetIdToTicker = new Map<string, string>()
  const trustedMarketSymToTicker = new Map<string, string>()
  const trustedSymCandidates = new Map<string, Set<string>>()
  const registerTrustedInstrument = (
    assetId: string | null | undefined,
    market: string | null | undefined,
    rawSym: string | null | undefined
  ): void => {
    const sym = (rawSym ?? '').trim().toUpperCase()
    if (!sym || !/^[A-Z0-9][A-Z0-9._-]{0,19}$/.test(sym)) return
    if (assetId) trustedAssetIdToTicker.set(assetId, sym)
    if (market) {
      const mKey = `${market}:${sym}`
      trustedMarketSymToTicker.set(mKey, sym)
      const set = trustedSymCandidates.get(sym) ?? new Set<string>()
      set.add(mKey)
      trustedSymCandidates.set(sym, set)
    }
  }
  try {
    if (typeof repos.portfolio.listPositions === 'function') {
      for (const p of repos.portfolio.listPositions({ scope: 'net_worth', groupScopeKey: 'ALL' })) {
        registerTrustedInstrument(p.assetId, p.asset?.market, p.asset?.symbol)
      }
    }
  } catch {
    // ignore
  }
  try {
    if (typeof repos.portfolio.listWatchlist === 'function') {
      for (const w of repos.portfolio.listWatchlist()) {
        registerTrustedInstrument(null, w.market, w.symbol)
      }
    }
  } catch {
    // ignore
  }

  return (
    assetId: string | null | undefined,
    market: string | null | undefined,
    rawSymbol: string | null | undefined,
    fallbackPrefix: string,
    idx: number,
    explicitRequestedSymbol?: string
  ): string => {
    if (assetId && trustedAssetIdToTicker.has(assetId)) {
      return trustedAssetIdToTicker.get(assetId)!
    }
    const sym = (rawSymbol ?? '').trim().toUpperCase()
    if (market && sym && trustedMarketSymToTicker.has(`${market}:${sym}`)) {
      return trustedMarketSymToTicker.get(`${market}:${sym}`)!
    }
    if (sym) {
      const candidates = trustedSymCandidates.get(sym)
      if (candidates && candidates.size === 1) {
        return sym
      }
      if (
        explicitRequestedSymbol &&
        sym === explicitRequestedSymbol &&
        sanitizeTickerForRatioMode(sym, 'ITEM', idx) === sym
      ) {
        return sym
      }
    }
    return `${fallbackPrefix}-${idx + 1}`
  }
}

// ---------------------------------------------------------------------------
// Append-Only Action Audit Log Helpers
// ---------------------------------------------------------------------------

export function appendMcpActionAuditRecord(
  options: {
    securityDir: string
    auditLogPath: string
    nowProvider: () => Date
  },
  params: {
    toolName: string
    accessMode: McpAccessMode
    category: McpToolCategory
    outcome: McpActionAuditRecord['outcome']
    summary: string
    backupPath?: string | null
  }
): McpActionAuditRecord {
  const record: McpActionAuditRecord = {
    id: `mcp-aud-${crypto.randomUUID()}`,
    toolName: params.toolName,
    accessMode: params.accessMode,
    category: params.category,
    outcome: params.outcome,
    summary: sanitizeAuditSummary(params.summary, 240),
    backupPath: params.backupPath ?? null,
    createdAt: options.nowProvider().toISOString()
  }
  try {
    fs.mkdirSync(options.securityDir, { recursive: true })
    fs.appendFileSync(options.auditLogPath, `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
  } catch {
    // Never fail tool response if audit file cannot be appended (e.g. read-only test dir)
  }
  return record
}

export function readMcpActionAuditRecords(
  auditLogPath: string,
  input?: ListMcpActionAuditInput
): McpActionAuditRecord[] {
  const limit = Math.min(500, Math.max(1, Math.trunc(input?.limit ?? 100)))
  if (!fs.existsSync(auditLogPath)) {
    return []
  }
  try {
    const MAX_READ_BYTES = 2 * 1024 * 1024
    const stat = fs.statSync(auditLogPath)
    let content = ''
    if (stat.size <= MAX_READ_BYTES) {
      content = fs.readFileSync(auditLogPath, 'utf8')
    } else {
      const fd = fs.openSync(auditLogPath, 'r')
      try {
        const buf = Buffer.alloc(MAX_READ_BYTES)
        const bytesRead = fs.readSync(fd, buf, 0, MAX_READ_BYTES, stat.size - MAX_READ_BYTES)
        content = buf.subarray(0, bytesRead).toString('utf8')
        const firstNewline = content.indexOf('\n')
        if (firstNewline >= 0) {
          content = content.slice(firstNewline + 1)
        }
      } finally {
        fs.closeSync(fd)
      }
    }

    const lines = content.split(/\r?\n/)
    const records: McpActionAuditRecord[] = []
    for (let i = lines.length - 1; i >= 0 && records.length < limit; i -= 1) {
      const line = lines[i].trim()
      if (!line) continue
      try {
        const parsed = JSON.parse(line) as Partial<McpActionAuditRecord>
        if (
          typeof parsed.id === 'string' &&
          typeof parsed.toolName === 'string' &&
          typeof parsed.accessMode === 'string' &&
          typeof parsed.category === 'string' &&
          typeof parsed.outcome === 'string' &&
          typeof parsed.summary === 'string' &&
          typeof parsed.createdAt === 'string'
        ) {
          records.push({
            id: parsed.id,
            toolName: parsed.toolName,
            accessMode: parsed.accessMode as McpAccessMode,
            category: parsed.category as McpToolCategory,
            outcome: parsed.outcome as McpActionAuditRecord['outcome'],
            summary: parsed.summary,
            backupPath: typeof parsed.backupPath === 'string' ? parsed.backupPath : null,
            createdAt: parsed.createdAt
          })
        }
      } catch {
        // Skip malformed lines defensively
      }
    }
    return records
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// Argument Parsing, Backup Path Validation & Numeric Formatting Helpers
// ---------------------------------------------------------------------------

const MCP_SYMBOL_RE = /^[A-Za-z0-9.\-_:^/]{1,32}$/
const MCP_MAX_FOCUS_SYMBOLS = 20
const ISO_DATE_ARG_RE = /^\d{4}-\d{2}-\d{2}$/
const RESTRICTED_BACKUP_BASENAME_RE =
  /(lock-config|mcp-config|mcp-action-audit|credentials|secret|\.env|\.key$|\.pem$)/i

export function extractBackupPath(res: McpBackupCallbackResult): string | null {
  if (typeof res === 'string') {
    const trimmed = res.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (res && typeof res === 'object') {
    const candidate = res.backupPath ?? res.fullPath ?? res.filePath ?? res.fileName ?? null
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate.trim()
    }
  }
  return null
}

export function parseStrategyLens(raw: unknown): StrategyLensId | undefined {
  return typeof raw === 'string' && (STRATEGY_LENS_IDS as readonly string[]).includes(raw)
    ? (raw as StrategyLensId)
    : undefined
}

export function parseFocusSymbols(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) {
    throw new TypeError('focusSymbols must be an array of ticker symbols')
  }
  if (raw.length === 0) {
    throw new TypeError('focusSymbols must not be empty when explicitly specified')
  }
  if (raw.length > MCP_MAX_FOCUS_SYMBOLS) {
    throw new TypeError(`focusSymbols supports at most ${MCP_MAX_FOCUS_SYMBOLS} ticker symbols`)
  }
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new TypeError('focusSymbols entries must be non-empty ticker strings')
    }
    const s = item.trim()
    if (!MCP_SYMBOL_RE.test(s)) {
      throw new TypeError(`Invalid ticker symbol in focusSymbols: ${s || '(empty)'}`)
    }
    if (!out.includes(s)) out.push(s)
  }
  return out
}

export function parseLimit(raw: unknown, fallback: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(1, Math.trunc(n)))
}

export function parseRequiredSymbol(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new TypeError('symbol must be a non-empty ticker string')
  }
  const trimmed = raw.trim()
  if (!MCP_SYMBOL_RE.test(trimmed)) {
    throw new TypeError(`Invalid ticker symbol: ${trimmed || '(empty)'}`)
  }
  return trimmed.toUpperCase()
}

export function parseOptionalSymbol(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  return parseRequiredSymbol(raw)
}

export function parseOptionalMarket(raw: unknown): Market | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string' && (MARKETS as readonly string[]).includes(raw)) {
    return raw as Market
  }
  throw new TypeError(`Invalid market: ${String(raw)}`)
}

export function parseRequiredMarket(raw: unknown): Market {
  const market = parseOptionalMarket(raw)
  if (!market) {
    throw new TypeError('market is required and must be a valid Market identifier')
  }
  return market
}

export function parseAdjMode(raw: unknown): OhlcvAdjustmentMode {
  if (raw === undefined || raw === null || raw === '') return 'qfq'
  if (typeof raw === 'string' && (OHLCV_ADJUSTMENT_MODES as readonly string[]).includes(raw)) {
    return raw as OhlcvAdjustmentMode
  }
  throw new TypeError(`Invalid adjMode: ${String(raw)}`)
}

export function parseOptionalIsoDate(raw: unknown, fieldName: string): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'string' && ISO_DATE_ARG_RE.test(raw.trim())) {
    return raw.trim()
  }
  throw new TypeError(`${fieldName} must be an ISO date string (YYYY-MM-DD)`)
}

export function parsePreTradeAction(raw: unknown): PreTradeActionKind {
  if (raw === 'buy' || raw === 'sell') return raw
  throw new TypeError('action is required and must be "buy" or "sell"')
}

export function parseOptionalPositiveInt(raw: unknown, fieldName: string): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw
  throw new TypeError(`${fieldName} must be a positive safe integer`)
}

export function parseOptionalBoundedInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || raw === null || raw === '') return fallback
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw, 10) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

export function parseQuantStrategyId(raw: unknown): QuantFactorStrategyId {
  if (raw === undefined || raw === null || raw === '') return 'quality_value'
  if (typeof raw === 'string' && (QUANT_FACTOR_STRATEGIES as readonly string[]).includes(raw)) {
    return raw as QuantFactorStrategyId
  }
  throw new TypeError(`Invalid strategyId: ${String(raw)}`)
}

export function isValidIsoCalendarDate(dateStr: string): boolean {
  if (!ISO_DATE_ARG_RE.test(dateStr)) return false
  const [yStr, mStr, dStr] = dateStr.split('-')
  const y = Number.parseInt(yStr, 10)
  const m = Number.parseInt(mStr, 10)
  const d = Number.parseInt(dStr, 10)
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  )
}

export function parseRequiredNonEmptyString(raw: unknown, fieldName: string, maxLen = 120): string {
  if (typeof raw !== 'string') {
    throw new McpPolicyError('INVALID_ARGUMENT', `${fieldName} must be a non-empty string`, 'error')
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > maxLen) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `${fieldName} must be between 1 and ${maxLen} characters`,
      'error'
    )
  }
  return trimmed
}

export function parseOptionalNullableString(
  raw: unknown,
  fieldName: string,
  maxLen = 500
): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== 'string') {
    throw new McpPolicyError('INVALID_ARGUMENT', `${fieldName} must be a string or null`, 'error')
  }
  const trimmed = raw.trim()
  if (trimmed.length > maxLen) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      `${fieldName} must be at most ${maxLen} characters`,
      'error'
    )
  }
  return trimmed.length === 0 ? null : trimmed
}

export function parseRequiredPositiveInt(raw: unknown, fieldName: string): number {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw
  }
  throw new McpPolicyError(
    'INVALID_ARGUMENT',
    `${fieldName} is required and must be a positive safe integer`,
    'error'
  )
}

export function parseOptionalNonNegativeInt(raw: unknown, fieldName: string): number | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
    return raw
  }
  throw new McpPolicyError(
    'INVALID_ARGUMENT',
    `${fieldName} must be a non-negative safe integer`,
    'error'
  )
}

export function parseOptionalNullablePositiveInt(
  raw: unknown,
  fieldName: string
): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw
  throw new McpPolicyError(
    'INVALID_ARGUMENT',
    `${fieldName} must be a positive safe integer or null`,
    'error'
  )
}

export function parseRequiredCurrency(raw: unknown, fieldName = 'currency'): CurrencyCode {
  if (typeof raw === 'string' && (CURRENCIES as readonly string[]).includes(raw)) {
    return raw as CurrencyCode
  }
  throw new McpPolicyError(
    'INVALID_ARGUMENT',
    `${fieldName} must be a supported currency (${CURRENCIES.join(', ')})`,
    'error'
  )
}

export function parseOptionalCurrency(raw: unknown, fieldName = 'currency'): CurrencyCode | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined
  return parseRequiredCurrency(raw, fieldName)
}

export function inferDefaultPriceUnitForMarket(market: Market): PriceUnit {
  switch (market) {
    case 'GOLD_CN':
      return 'gram'
    case 'GOLD_INTL':
      return 'oz'
    case 'CN_OTC_FUND':
      return 'unit_nav'
    case 'CRYPTO':
      return 'coin'
    case 'CASH_FI':
      return 'fiat'
    default:
      return 'share'
  }
}

export function inferDefaultAssetClassForMarket(market: Market): AssetClass {
  switch (market) {
    case 'CN_A':
      return 'equity_cn'
    case 'CN_ETF':
      return 'etf'
    case 'CN_OTC_FUND':
      return 'mutual_fund'
    case 'HK':
      return 'equity_hk'
    case 'US':
      return 'equity_us'
    case 'JP':
    case 'KR':
      return 'equity_global'
    case 'CASH_FI':
      return 'fixed_income'
    case 'GOLD_CN':
    case 'GOLD_INTL':
      return 'gold'
    case 'CRYPTO':
      return 'crypto'
    default:
      return 'other'
  }
}

export function validateBackupPathForRestore(raw: unknown): string {
  const backupPath = parseRequiredNonEmptyString(raw, 'backupPath', 500)
  if (backupPath.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(backupPath)) {
    throw new McpPolicyError(
      'FORBIDDEN_ARGUMENT',
      'backupPath contains forbidden traversal or null bytes',
      'blocked'
    )
  }
  const base = path.basename(backupPath)
  if (RESTRICTED_BACKUP_BASENAME_RE.test(base)) {
    throw new McpPolicyError(
      'FORBIDDEN_ARGUMENT',
      'backupPath cannot reference security or credential files',
      'blocked'
    )
  }
  if (!/\.(?:db|sqlite|sqlite3|gsbackup)$/i.test(base)) {
    throw new McpPolicyError(
      'INVALID_ARGUMENT',
      'backupPath must point to a verified .db or .gsbackup archive',
      'error'
    )
  }
  return backupPath
}

export function round1(val: number): number {
  return Math.round(val * 10) / 10
}

export function round2(val: number): number {
  return Math.round(val * 100) / 100
}
