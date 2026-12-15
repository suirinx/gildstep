// Persistent Multi-Turn Research Sessions & Messages Repository (Schema v10, v1.2.0).
// Enforces unified instrument identity matching (e.g. 7203.T === 7203), atomic multi-turn
// persistence, CASCADE deletion, and fail-closed privacy_ratio_only history digest redaction.

import crypto from 'node:crypto'
import type {
  AgentPrivacyMode,
  AgentProviderId,
  Market,
  ResearchSessionDetail,
  ResearchSessionMessageRecord,
  ResearchSessionRecord,
  StrategyLensId
} from '../../../shared/types/domain'
import { normalizeInstrumentIdentity } from '../../../shared/engine/instrumentIdentity'
import type { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryOptions, type RepositoryWriteGate } from './settingsAlertsRepo'

export interface ListResearchSessionsFilter {
  symbol?: string
  market?: Market
  limit?: number
}

export interface CreateResearchSessionInput {
  symbol: string
  market: Market
  title?: string
  strategyLens?: StrategyLensId
  privacyMode: AgentPrivacyMode
}

export interface AppendResearchTurnInput {
  sessionId?: string | null
  symbol: string
  market: Market
  title?: string
  strategyLens?: StrategyLensId
  privacyMode: AgentPrivacyMode
  question: string
  answerText: string | null
  promptHash?: string | null
  provider: AgentProviderId | 'copy_only'
  warnings?: string[]
}

interface SessionRow {
  id: string
  identity_key: string
  symbol: string
  market: Market
  title: string
  strategy_lens: StrategyLensId
  privacy_mode: AgentPrivacyMode
  created_at: string
  updated_at: string
  message_count?: number
}

interface MessageRow {
  id: string
  session_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  prompt_hash: string | null
  provider: AgentProviderId | 'copy_only' | null
  warnings_json: string
  created_at: string
}

interface TurnGroup {
  user: ResearchSessionMessageRecord | null
  assistant: ResearchSessionMessageRecord | null
  system: ResearchSessionMessageRecord[]
}

const DEFAULT_SESSION_LIST_LIMIT = 50
const MAX_SESSION_LIST_LIMIT = 200
const MAX_SESSION_TITLE_CHARS = 120
const MAX_AUTO_TITLE_CHARS = 64
const MAX_DIGEST_MESSAGE_CHARS = 800

function safeParseWarnings(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string')
    }
  } catch {
    // ignore malformed json
  }
  return []
}

function clampText(text: string, maxChars: number): string {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function buildTrustedNumericTickers(symbol: string, market: Market): Set<string> {
  const identity = normalizeInstrumentIdentity({ symbol, market })
  const trusted = new Set<string>()
  if (/^\d{5,6}$/.test(identity.canonicalSymbol)) {
    trusted.add(identity.canonicalSymbol)
  }
  return trusted
}

/**
 * Redacts currency symbols, monetary amounts, comma-grouped numbers, high-precision decimals,
 * credential tokens, and 5+ digit numbers (except the session's own 5-6 digit stock ticker)
 * so multi-turn memory digests never leak amounts under `privacy_ratio_only`.
 */
export function redactResearchDigestText(
  text: string,
  trustedNumericTickers: ReadonlySet<string> = new Set()
): string {
  let out = text
    // 1. Credentials / bearer tokens (defense-in-depth)
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(
      /\b(?:sk|hf|tok|token|secret|apikey|api_key)[-_:=][A-Za-z0-9._~+/=-]{6,}\b/gi,
      '[redacted]'
    )

  // 2. Currency-prefixed amounts (e.g. "¥8,362,517", "$12,345.67", "HK$450,000", "CNY 8362517", "RMB 500万")
  out = out.replace(
    /(?:(?:HK|US|NT|AU|CA|S)\$|JP¥|CN¥|(?<![A-Za-z])(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW|RMB)(?![A-Za-z])|[¥￥$€£₩])\s*[-+]?\d[\d,]*(?:\.\d+)?(?:\s*(?:[kKmMbB](?![A-Za-z])|[万亿元块]+))?/gi,
    '[amount]'
  )

  // 3. Currency- or unit-suffixed amounts (e.g. "8362517元", "836万元", "500 USD", "1200股")
  out = out.replace(
    /(?<![A-Za-z0-9])[-+]?\d[\d,]*(?:\.\d+)?\s*(?:(?:CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW|RMB)(?![A-Za-z])|万元|亿元|美元|港元|港币|日元|韩元|欧元|英镑|人民币|块钱|元|块|万|亿|股|份|手)/gi,
    '[amount]'
  )

  // 4. Comma-separated numbers (e.g. "8,362,517" or "83,625.17" or "1,200")
  out = out.replace(/(?<!\d)\d{1,3}(?:,\d{3})+(?:\.\d+)?(?!\d)/g, '[amount]')

  // 5. High-precision decimals (>= 3 fractional digits)
  out = out.replace(/(?<!\d)\d+\.\d{3,}(?!\d)/g, '[redacted]')

  // 6. Any 5+ digit numbers (e.g. "8362517", "50000", "12345.67") unless an exact trusted 5-6 digit ticker
  out = out.replace(/(?<!\d)\d{5,}(?:\.\d+)?(?!\d)/g, (match) =>
    trustedNumericTickers.has(match) ? match : '[redacted]'
  )

  // 7. Strip any remaining standalone currency symbols
  out = out.replace(/[¥￥$€£₩]/g, '[redacted]')

  return out
}

function mapSessionRow(row: SessionRow, explicitMessageCount?: number): ResearchSessionRecord {
  return {
    id: row.id,
    identityKey: row.identity_key,
    symbol: row.symbol,
    market: row.market,
    title: row.title,
    strategyLens: row.strategy_lens,
    privacyMode: row.privacy_mode,
    messageCount:
      explicitMessageCount !== undefined ? explicitMessageCount : Number(row.message_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function mapMessageRow(row: MessageRow): ResearchSessionMessageRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    promptHash: row.prompt_hash,
    provider: row.provider,
    warnings: safeParseWarnings(row.warnings_json),
    createdAt: row.created_at
  }
}

function deriveSessionTitle(
  explicitTitle: string | undefined,
  question: string,
  displaySymbol: string,
  market: Market,
  privacyMode: AgentPrivacyMode,
  trustedTickers: ReadonlySet<string>
): string {
  if (explicitTitle && explicitTitle.trim().length > 0) {
    const cleaned = explicitTitle.replace(/\s+/g, ' ').trim()
    return clampText(
      privacyMode === 'privacy_ratio_only'
        ? redactResearchDigestText(cleaned, trustedTickers)
        : cleaned,
      MAX_SESSION_TITLE_CHARS
    )
  }
  const singleLineQuestion = question.replace(/\s+/g, ' ').trim()
  if (singleLineQuestion.length > 0) {
    const safeQuestion =
      privacyMode === 'privacy_ratio_only'
        ? redactResearchDigestText(singleLineQuestion, trustedTickers)
        : singleLineQuestion
    return clampText(safeQuestion, MAX_AUTO_TITLE_CHARS)
  }
  return `${displaySymbol} (${market})`
}

function isWriteGate(value: unknown): value is RepositoryWriteGate {
  return (
    value !== null &&
    typeof value === 'object' &&
    'getState' in value &&
    typeof (value as RepositoryWriteGate).getState === 'function'
  )
}

export class ResearchSessionsRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date
  private readonly idGenerator: () => string

  constructor(engine: SqliteEngine, options?: RepositoryOptions)
  constructor(
    engine: SqliteEngine,
    writeGate?: RepositoryWriteGate,
    nowProvider?: () => Date,
    idGenerator?: () => string
  )
  constructor(
    engine: SqliteEngine,
    writeGateOrOptions?: RepositoryWriteGate | RepositoryOptions,
    nowProvider?: () => Date,
    idGenerator?: () => string
  ) {
    this.engine = engine
    if (isWriteGate(writeGateOrOptions)) {
      this.writeGate = writeGateOrOptions
      this.nowProvider = nowProvider ?? (() => new Date())
      this.idGenerator = idGenerator ?? (() => crypto.randomUUID())
    } else {
      const opts = writeGateOrOptions ?? {}
      this.writeGate = opts.writeGate
      this.nowProvider = nowProvider ?? opts.nowProvider ?? (() => new Date())
      this.idGenerator = idGenerator ?? opts.idGenerator ?? (() => crypto.randomUUID())
    }
  }

  public listSessions(filter: ListResearchSessionsFilter = {}): ResearchSessionRecord[] {
    const rawLimit = filter.limit ?? DEFAULT_SESSION_LIST_LIMIT
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_SESSION_LIST_LIMIT)
      : DEFAULT_SESSION_LIST_LIMIT

    const trimmedSymbol = filter.symbol?.trim() ?? ''
    const whereClauses: string[] = []
    const params: (string | number)[] = []

    if (trimmedSymbol.length > 0 && filter.market) {
      const identity = normalizeInstrumentIdentity({
        symbol: trimmedSymbol,
        market: filter.market
      })
      whereClauses.push('s.identity_key = ?')
      params.push(identity.identityKey)
    } else if (filter.market) {
      whereClauses.push('s.market = ?')
      params.push(filter.market)
    } else if (trimmedSymbol.length > 0) {
      const upper = trimmedSymbol.toUpperCase()
      whereClauses.push('(UPPER(s.symbol) = ? OR UPPER(s.identity_key) LIKE ?)')
      params.push(upper, `%:${upper}`)
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''
    params.push(limit)

    const rows = this.engine.all<SessionRow>(
      `SELECT
         s.id,
         s.identity_key,
         s.symbol,
         s.market,
         s.title,
         s.strategy_lens,
         s.privacy_mode,
         s.created_at,
         s.updated_at,
         COUNT(m.id) AS message_count
       FROM research_sessions s
       LEFT JOIN research_messages m ON m.session_id = s.id
       ${whereSql}
       GROUP BY s.id
       ORDER BY s.updated_at DESC, s.created_at DESC, s.id DESC
       LIMIT ?`,
      ...params
    )

    return rows.map((row) => mapSessionRow(row))
  }

  public getSession(sessionId: string): ResearchSessionDetail | null {
    const trimmedId = sessionId.trim()
    if (trimmedId.length === 0) return null
    return this.readSessionDetail(trimmedId)
  }

  public createSession(input: CreateResearchSessionInput): ResearchSessionRecord {
    const identity = normalizeInstrumentIdentity({
      symbol: input.symbol,
      market: input.market
    })
    const displaySymbol = identity.displaySymbol || input.symbol.trim().toUpperCase()
    const strategyLens: StrategyLensId = input.strategyLens ?? 'rebalance_value'
    const trustedTickers = buildTrustedNumericTickers(displaySymbol, input.market)
    const title = deriveSessionTitle(
      input.title,
      '',
      displaySymbol,
      input.market,
      input.privacyMode,
      trustedTickers
    )

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const id = this.idGenerator()
      const nowIso = this.nowProvider().toISOString()

      this.engine.run(
        `INSERT INTO research_sessions (
          id, identity_key, symbol, market, title, strategy_lens, privacy_mode, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        identity.identityKey,
        displaySymbol,
        input.market,
        title,
        strategyLens,
        input.privacyMode,
        nowIso,
        nowIso
      )

      return {
        id,
        identityKey: identity.identityKey,
        symbol: displaySymbol,
        market: input.market,
        title,
        strategyLens,
        privacyMode: input.privacyMode,
        messageCount: 0,
        createdAt: nowIso,
        updatedAt: nowIso
      }
    })
  }

  public appendTurn(input: AppendResearchTurnInput): ResearchSessionDetail {
    const identity = normalizeInstrumentIdentity({
      symbol: input.symbol,
      market: input.market
    })
    const displaySymbol = identity.displaySymbol || input.symbol.trim().toUpperCase()
    const strategyLens: StrategyLensId = input.strategyLens ?? 'rebalance_value'
    const trustedTickers = buildTrustedNumericTickers(displaySymbol, input.market)
    const question = input.question.trim() || input.question
    const hasAnswer = typeof input.answerText === 'string' && input.answerText.trim().length > 0
    const normalizedWarnings = Array.isArray(input.warnings)
      ? input.warnings.filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
      : []

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const requestedId = input.sessionId?.trim() ?? ''

      let existingSession: { id: string; identity_key: string } | undefined
      if (requestedId.length > 0) {
        existingSession = this.engine.get<{ id: string; identity_key: string }>(
          'SELECT id, identity_key FROM research_sessions WHERE id = ?',
          requestedId
        )
      }

      let resolvedSessionId: string
      if (existingSession && existingSession.identity_key === identity.identityKey) {
        resolvedSessionId = existingSession.id
        this.engine.run(
          `UPDATE research_sessions
           SET updated_at = ?, privacy_mode = ?
           WHERE id = ?`,
          nowIso,
          input.privacyMode,
          resolvedSessionId
        )
      } else {
        resolvedSessionId = this.idGenerator()
        const title = deriveSessionTitle(
          input.title,
          question,
          displaySymbol,
          input.market,
          input.privacyMode,
          trustedTickers
        )
        this.engine.run(
          `INSERT INTO research_sessions (
            id, identity_key, symbol, market, title, strategy_lens, privacy_mode, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          resolvedSessionId,
          identity.identityKey,
          displaySymbol,
          input.market,
          title,
          strategyLens,
          input.privacyMode,
          nowIso,
          nowIso
        )
      }

      const userMessageId = this.idGenerator()
      this.engine.run(
        `INSERT INTO research_messages (
          id, session_id, role, content, prompt_hash, provider, warnings_json, created_at
        ) VALUES (?, ?, 'user', ?, ?, ?, ?, ?)`,
        userMessageId,
        resolvedSessionId,
        question,
        input.promptHash ?? null,
        input.provider,
        hasAnswer ? '[]' : JSON.stringify(normalizedWarnings),
        nowIso
      )

      if (hasAnswer) {
        const assistantMessageId = this.idGenerator()
        this.engine.run(
          `INSERT INTO research_messages (
            id, session_id, role, content, prompt_hash, provider, warnings_json, created_at
          ) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`,
          assistantMessageId,
          resolvedSessionId,
          input.answerText!,
          input.promptHash ?? null,
          input.provider,
          JSON.stringify(normalizedWarnings),
          nowIso
        )
      }

      return this.readSessionDetail(resolvedSessionId)!
    })
  }

  public deleteSession(sessionId: string): { deleted: boolean } {
    const trimmedId = sessionId.trim()
    if (trimmedId.length === 0) return { deleted: false }

    return runAtomicWrite(this.engine, this.writeGate, () => {
      const result = this.engine.run('DELETE FROM research_sessions WHERE id = ?', trimmedId)
      return { deleted: Number(result.changes) > 0 }
    })
  }

  public buildRedactedHistoryDigest(
    sessionId: string,
    maxTurns = 4,
    privacyRatioOnly = true
  ): string {
    const detail = this.getSession(sessionId)
    if (!detail || detail.messages.length === 0) return ''

    const clampedMaxTurns = Number.isFinite(maxTurns)
      ? Math.max(0, Math.min(20, Math.trunc(maxTurns)))
      : 4
    if (clampedMaxTurns === 0) return ''

    const turns: TurnGroup[] = []
    for (const msg of detail.messages) {
      if (msg.role === 'user') {
        turns.push({ user: msg, assistant: null, system: [] })
      } else if (msg.role === 'assistant') {
        const current = turns[turns.length - 1]
        if (current && current.assistant === null) {
          current.assistant = msg
        } else {
          turns.push({ user: null, assistant: msg, system: [] })
        }
      } else {
        const current = turns[turns.length - 1]
        if (current) {
          current.system.push(msg)
        } else {
          turns.push({ user: null, assistant: null, system: [msg] })
        }
      }
    }

    const recentTurns = turns.slice(-clampedMaxTurns)
    if (recentTurns.length === 0) return ''

    const trustedTickers = buildTrustedNumericTickers(detail.session.symbol, detail.session.market)
    const sanitize = (raw: string): string => {
      const cleaned = privacyRatioOnly ? redactResearchDigestText(raw, trustedTickers) : raw
      return clampText(cleaned, MAX_DIGEST_MESSAGE_CHARS)
    }

    const lines: string[] = [
      privacyRatioOnly
        ? `Prior Research Session Context (${recentTurns.length} recent turn(s), ${detail.session.symbol}, privacy_ratio_only redacted):`
        : `Prior Research Session Context (${recentTurns.length} recent turn(s), ${detail.session.symbol}):`
    ]

    recentTurns.forEach((turn, idx) => {
      const turnTs =
        turn.user?.createdAt ?? turn.assistant?.createdAt ?? turn.system[0]?.createdAt ?? ''
      const dateLabel = turnTs.length >= 10 ? turnTs.slice(0, 10) : ''
      lines.push(dateLabel ? `[Turn ${idx + 1} | ${dateLabel}]` : `[Turn ${idx + 1}]`)
      if (turn.user) {
        lines.push(`Q: ${sanitize(turn.user.content)}`)
      }
      if (turn.assistant) {
        lines.push(`A: ${sanitize(turn.assistant.content)}`)
      }
      for (const sysMsg of turn.system) {
        lines.push(`Note: ${sanitize(sysMsg.content)}`)
      }
    })

    return lines.join('\n')
  }

  private readSessionDetail(sessionId: string): ResearchSessionDetail | null {
    const sessionRow = this.engine.get<SessionRow>(
      `SELECT
         id,
         identity_key,
         symbol,
         market,
         title,
         strategy_lens,
         privacy_mode,
         created_at,
         updated_at
       FROM research_sessions
       WHERE id = ?`,
      sessionId
    )
    if (!sessionRow) return null

    const messageRows = this.engine.all<MessageRow>(
      `SELECT
         id,
         session_id,
         role,
         content,
         prompt_hash,
         provider,
         warnings_json,
         created_at
       FROM research_messages
       WHERE session_id = ?
       ORDER BY created_at ASC, rowid ASC`,
      sessionId
    )

    const messages = messageRows.map(mapMessageRow)
    return {
      session: mapSessionRow(sessionRow, messages.length),
      messages
    }
  }
}
