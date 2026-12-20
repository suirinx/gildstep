// Pure schema validation, sanitization, and deterministic builder for `ai_weekly_brief_v1`
// (docs/V1_4_CONTRACT.md Section B.3). Carried inside E2E-encrypted GSOP1 sync (`AI_WEEKLY_BRIEF_UPSERT`).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

export const AI_WEEKLY_BRIEF_SCHEMA_VERSION = 'ai_weekly_brief_v1' as const
export const AI_WEEKLY_BRIEF_MAX_BYTES = 65_536 // 64 KiB canonical UTF-8 limit
export const AI_WEEKLY_BRIEF_MAX_HIGHLIGHTS = 12
export const AI_WEEKLY_BRIEF_MAX_ACTION_ITEMS = 10
export const AI_WEEKLY_BRIEF_MAX_HEADLINE_CHARS = 280
export const AI_WEEKLY_BRIEF_MAX_SOURCE_DEVICE_CHARS = 64

export const AI_WEEKLY_BRIEF_CATEGORIES = [
  'performance',
  'attribution',
  'risk',
  'dividend',
  'rebalance',
  'audit'
] as const
export type AiWeeklyBriefCategory = (typeof AI_WEEKLY_BRIEF_CATEGORIES)[number]

export const AI_WEEKLY_BRIEF_SEVERITIES = ['ok', 'info', 'warn', 'danger'] as const
export type AiWeeklyBriefSeverity = (typeof AI_WEEKLY_BRIEF_SEVERITIES)[number]

export const AI_WEEKLY_BRIEF_PRIORITIES = ['high', 'medium', 'low'] as const
export type AiWeeklyBriefPriority = (typeof AI_WEEKLY_BRIEF_PRIORITIES)[number]

export const AI_WEEKLY_BRIEF_TARGET_VIEWS = [
  'overview',
  'analytics',
  'holdings',
  'rebalance',
  'income',
  'alerts',
  'settings'
] as const
export type AiWeeklyBriefTargetView = (typeof AI_WEEKLY_BRIEF_TARGET_VIEWS)[number]

export interface AiWeeklyBriefHighlight {
  category: AiWeeklyBriefCategory
  severity: AiWeeklyBriefSeverity
  title: string
  detail: string
}

export interface AiWeeklyBriefActionItem {
  id: string
  priority: AiWeeklyBriefPriority
  title: string
  rationale: string
  targetView: AiWeeklyBriefTargetView
  symbol?: string | null
}

export interface AiWeeklyBriefV1 {
  schemaVersion: typeof AI_WEEKLY_BRIEF_SCHEMA_VERSION
  briefId: string
  generatedAt: string
  locale: 'zh-CN' | 'en'
  sourceDevice: string
  periodLabel: string
  auditIssueCount: number
  rebalanceDriftMaxBps: number
  upcomingEarningsCount: number
  headline: string
  highlights: AiWeeklyBriefHighlight[]
  actionItems: AiWeeklyBriefActionItem[]
  disclaimer: string
}

const CATEGORY_SET = new Set<string>(AI_WEEKLY_BRIEF_CATEGORIES)
const SEVERITY_SET = new Set<string>(AI_WEEKLY_BRIEF_SEVERITIES)
const PRIORITY_SET = new Set<string>(AI_WEEKLY_BRIEF_PRIORITIES)
const TARGET_VIEW_SET = new Set<string>(AI_WEEKLY_BRIEF_TARGET_VIEWS)

const FORBIDDEN_MARKUP_RE =
  /<\s*(?:script|iframe|object|embed|style|svg|img|link|meta)\b|javascript\s*:|data\s*:|!\[[^\]]*\]\(\s*https?:\/\//i

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/**
 * Strips raw HTML tags, dangerous URI schemes (`javascript:`, `data:`), remote Markdown images,
 * and control characters so weekly briefs always render safely as plain text.
 */
export function sanitizeWeeklyBriefText(raw: string, maxLen: number): string {
  const cleaned = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, '')
    .replace(/<\s*iframe\b[^>]*>[\s\S]*?<\s*\/\s*iframe\s*>/gi, '')
    .replace(/!\[[^\]]*\]\(\s*https?:\/\/[^)]*\)/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/(?:javascript|data)\s*:/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return cleaned.slice(0, maxLen).trimEnd()
}

export function sanitizeSourceDeviceLabel(raw: string | null | undefined): string {
  const safe = sanitizeWeeklyBriefText(raw ?? 'Desktop', AI_WEEKLY_BRIEF_MAX_SOURCE_DEVICE_CHARS)
  // Never leak IP literals or MAC addresses in synced brief labels
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(safe) || /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i.test(safe)) {
    return 'Desktop'
  }
  return safe || 'Desktop'
}

export interface ValidateWeeklyBriefResult {
  ok: boolean
  brief?: AiWeeklyBriefV1
  errorCode?: string
  error?: string
}

/**
 * Strict fail-closed validator & sanitizer for incoming/outgoing `ai_weekly_brief_v1` payloads.
 */
export function validateAndSanitizeWeeklyBriefV1(
  raw: unknown,
  options?: { rejectUnsafeMarkup?: boolean }
): ValidateWeeklyBriefResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errorCode: 'INVALID_BRIEF_SCHEMA', error: 'Brief payload must be an object' }
  }

  let serializedBytes: number
  try {
    serializedBytes = utf8ByteLength(JSON.stringify(raw))
  } catch {
    return { ok: false, errorCode: 'INVALID_BRIEF_SCHEMA', error: 'Brief payload is not serializable' }
  }
  if (serializedBytes > AI_WEEKLY_BRIEF_MAX_BYTES) {
    return {
      ok: false,
      errorCode: 'BRIEF_PAYLOAD_TOO_LARGE',
      error: `Weekly brief exceeds ${AI_WEEKLY_BRIEF_MAX_BYTES} byte limit`
    }
  }

  const obj = raw as Record<string, unknown>
  if (obj.schemaVersion !== AI_WEEKLY_BRIEF_SCHEMA_VERSION) {
    return { ok: false, errorCode: 'INVALID_SCHEMA_VERSION', error: 'Expected ai_weekly_brief_v1' }
  }
  if (typeof obj.briefId !== 'string' || obj.briefId.trim().length === 0 || obj.briefId.length > 128) {
    return { ok: false, errorCode: 'INVALID_BRIEF_ID', error: 'briefId must be a non-empty string <= 128 chars' }
  }
  if (typeof obj.generatedAt !== 'string' || Number.isNaN(Date.parse(obj.generatedAt))) {
    return { ok: false, errorCode: 'INVALID_GENERATED_AT', error: 'generatedAt must be a valid ISO timestamp' }
  }
  const locale = obj.locale === 'en' ? 'en' : obj.locale === 'zh-CN' ? 'zh-CN' : null
  if (!locale) {
    return { ok: false, errorCode: 'INVALID_LOCALE', error: 'locale must be zh-CN or en' }
  }

  const checkNonNegInt = (v: unknown): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null

  const auditIssueCount = checkNonNegInt(obj.auditIssueCount)
  const rebalanceDriftMaxBps = checkNonNegInt(obj.rebalanceDriftMaxBps)
  const upcomingEarningsCount = checkNonNegInt(obj.upcomingEarningsCount)
  if (auditIssueCount === null || rebalanceDriftMaxBps === null || upcomingEarningsCount === null) {
    return {
      ok: false,
      errorCode: 'INVALID_COUNTERS',
      error: 'auditIssueCount, rebalanceDriftMaxBps, and upcomingEarningsCount must be non-negative safe integers'
    }
  }

  if (typeof obj.headline !== 'string' || obj.headline.trim().length === 0) {
    return { ok: false, errorCode: 'INVALID_HEADLINE', error: 'headline is required' }
  }
  if (!Array.isArray(obj.highlights) || obj.highlights.length > AI_WEEKLY_BRIEF_MAX_HIGHLIGHTS) {
    return {
      ok: false,
      errorCode: 'INVALID_HIGHLIGHTS',
      error: `highlights must be an array with <= ${AI_WEEKLY_BRIEF_MAX_HIGHLIGHTS} items`
    }
  }
  if (!Array.isArray(obj.actionItems) || obj.actionItems.length > AI_WEEKLY_BRIEF_MAX_ACTION_ITEMS) {
    return {
      ok: false,
      errorCode: 'INVALID_ACTION_ITEMS',
      error: `actionItems must be an array with <= ${AI_WEEKLY_BRIEF_MAX_ACTION_ITEMS} items`
    }
  }

  const rejectUnsafe = options?.rejectUnsafeMarkup === true
  const checkMarkup = (s: unknown): boolean =>
    typeof s === 'string' && FORBIDDEN_MARKUP_RE.test(s)

  if (rejectUnsafe && (checkMarkup(obj.headline) || checkMarkup(obj.disclaimer) || checkMarkup(obj.periodLabel))) {
    return { ok: false, errorCode: 'UNSAFE_MARKUP', error: 'Brief contains forbidden HTML/script/remote-image markup' }
  }

  const highlights: AiWeeklyBriefHighlight[] = []
  for (const item of obj.highlights) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, errorCode: 'INVALID_HIGHLIGHTS', error: 'Highlight entry must be an object' }
    }
    const h = item as Record<string, unknown>
    if (typeof h.category !== 'string' || !CATEGORY_SET.has(h.category)) {
      return { ok: false, errorCode: 'INVALID_HIGHLIGHTS', error: `Unknown highlight category: ${String(h.category)}` }
    }
    if (typeof h.severity !== 'string' || !SEVERITY_SET.has(h.severity)) {
      return { ok: false, errorCode: 'INVALID_HIGHLIGHTS', error: `Unknown highlight severity: ${String(h.severity)}` }
    }
    if (rejectUnsafe && (checkMarkup(h.title) || checkMarkup(h.detail))) {
      return { ok: false, errorCode: 'UNSAFE_MARKUP', error: 'Highlight contains forbidden markup' }
    }
    highlights.push({
      category: h.category as AiWeeklyBriefCategory,
      severity: h.severity as AiWeeklyBriefSeverity,
      title: sanitizeWeeklyBriefText(String(h.title ?? ''), 120),
      detail: sanitizeWeeklyBriefText(String(h.detail ?? ''), 500)
    })
  }

  const actionItems: AiWeeklyBriefActionItem[] = []
  for (const item of obj.actionItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, errorCode: 'INVALID_ACTION_ITEMS', error: 'Action item must be an object' }
    }
    const a = item as Record<string, unknown>
    if (typeof a.priority !== 'string' || !PRIORITY_SET.has(a.priority)) {
      return { ok: false, errorCode: 'INVALID_ACTION_ITEMS', error: `Unknown action priority: ${String(a.priority)}` }
    }
    if (typeof a.targetView !== 'string' || !TARGET_VIEW_SET.has(a.targetView)) {
      return { ok: false, errorCode: 'INVALID_ACTION_ITEMS', error: `Unknown targetView: ${String(a.targetView)}` }
    }
    if (rejectUnsafe && (checkMarkup(a.title) || checkMarkup(a.rationale))) {
      return { ok: false, errorCode: 'UNSAFE_MARKUP', error: 'Action item contains forbidden markup' }
    }
    actionItems.push({
      id: sanitizeWeeklyBriefText(String(a.id ?? `act-${actionItems.length + 1}`), 48) || `act-${actionItems.length + 1}`,
      priority: a.priority as AiWeeklyBriefPriority,
      title: sanitizeWeeklyBriefText(String(a.title ?? ''), 120),
      rationale: sanitizeWeeklyBriefText(String(a.rationale ?? ''), 400),
      targetView: a.targetView as AiWeeklyBriefTargetView,
      ...(typeof a.symbol === 'string' && a.symbol.trim().length > 0
        ? { symbol: sanitizeWeeklyBriefText(a.symbol, 24) }
        : {})
    })
  }

  const brief: AiWeeklyBriefV1 = {
    schemaVersion: AI_WEEKLY_BRIEF_SCHEMA_VERSION,
    briefId: sanitizeWeeklyBriefText(obj.briefId, 128),
    generatedAt: new Date(Date.parse(obj.generatedAt)).toISOString(),
    locale,
    sourceDevice: sanitizeSourceDeviceLabel(typeof obj.sourceDevice === 'string' ? obj.sourceDevice : 'Desktop'),
    periodLabel: sanitizeWeeklyBriefText(String(obj.periodLabel ?? ''), 64),
    auditIssueCount,
    rebalanceDriftMaxBps,
    upcomingEarningsCount,
    headline: sanitizeWeeklyBriefText(obj.headline, AI_WEEKLY_BRIEF_MAX_HEADLINE_CHARS),
    highlights,
    actionItems,
    disclaimer:
      sanitizeWeeklyBriefText(String(obj.disclaimer ?? ''), 240) ||
      (locale === 'en'
        ? 'Informational only — not investment, tax, or legal advice.'
        : '仅供参考，不构成投资、税务或法律建议。')
  }

  if (utf8ByteLength(JSON.stringify(brief)) > AI_WEEKLY_BRIEF_MAX_BYTES) {
    return {
      ok: false,
      errorCode: 'BRIEF_PAYLOAD_TOO_LARGE',
      error: `Sanitized weekly brief exceeds ${AI_WEEKLY_BRIEF_MAX_BYTES} byte limit`
    }
  }

  return { ok: true, brief }
}

export interface BuildDeterministicWeeklyBriefInput {
  nowIso: string
  locale: 'zh-CN' | 'en'
  sourceDevice?: string
  auditIssues: ReadonlyArray<{ code: string; severity: 'critical' | 'warn' | 'info'; summary: string }>
  rebalanceDriftMaxBps: number
  topDriftedBucketLabel?: string | null
  upcomingEarnings: ReadonlyArray<{ symbol: string; reportDate: string; companyName?: string }>
  cumulativeTwrBps?: number | null
  hasCashShortfall?: boolean
}

function isoWeekKey(date: Date): string {
  const tmp = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const dayNum = tmp.getUTCDay() || 7
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum)
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1))
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7)
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`
}

export function buildDeterministicWeeklyBrief(
  input: BuildDeterministicWeeklyBriefInput
): AiWeeklyBriefV1 {
  const dt = new Date(input.nowIso)
  const endDate = dt.toISOString().slice(0, 10)
  const startDt = new Date(dt.getTime() - 6 * 86_400_000)
  const startDate = startDt.toISOString().slice(0, 10)
  const periodLabel = `${startDate} ~ ${endDate}`
  const weekTag = isoWeekKey(dt)
  const briefId = `brief-${weekTag}-${input.locale}`
  const isEn = input.locale === 'en'

  const auditCount = input.auditIssues.length
  const driftBps = Math.max(0, Math.trunc(input.rebalanceDriftMaxBps))
  const earningsCount = input.upcomingEarnings.length

  const highlights: AiWeeklyBriefHighlight[] = []
  const actionItems: AiWeeklyBriefActionItem[] = []

  // 1. Audit contradiction summary
  if (auditCount > 0) {
    const hasCritical = input.auditIssues.some((i) => i.severity === 'critical')
    highlights.push({
      category: 'audit',
      severity: hasCritical ? 'danger' : 'warn',
      title: isEn
        ? `Ledger Audit: ${auditCount} consistency item(s) detected`
        : `账本巡检发现 ${auditCount} 项一致性待核对`,
      detail: sanitizeWeeklyBriefText(
        input.auditIssues
          .slice(0, 3)
          .map((i) => `[${i.code}] ${i.summary}`)
          .join(' · '),
        500
      )
    })
    actionItems.push({
      id: 'act-audit-review',
      priority: hasCritical ? 'high' : 'medium',
      title: isEn ? 'Review Ledger Contradiction Audit' : '核对账本 11 项一致性检查',
      rationale: isEn
        ? `${auditCount} potential ledger discrepancy item(s) require verification.`
        : `巡检发现 ${auditCount} 项待核对记录，建议前往健康中心逐项确认。`,
      targetView: 'settings'
    })
  } else {
    highlights.push({
      category: 'audit',
      severity: 'ok',
      title: isEn ? 'Ledger Consistency Healthy (0 issues)' : '账本 11 项一致性巡检全部通过',
      detail: isEn
        ? 'No oversells, missing FX, orphan settlements, or reconciliation conflicts detected.'
        : '未发现超卖、缺失汇率、异常资金扣款或对账锁冲突。'
    })
  }

  // 2. Rebalance drift summary
  if (driftBps >= 200) {
    const driftPct = (driftBps / 100).toFixed(2)
    const bucketText = input.topDriftedBucketLabel ? ` (${input.topDriftedBucketLabel})` : ''
    highlights.push({
      category: 'rebalance',
      severity: driftBps >= 500 ? 'warn' : 'info',
      title: isEn
        ? `Allocation Drift: max ${driftPct}%${bucketText}`
        : `配置偏离提醒：最大偏离 ${driftPct}%${bucketText}`,
      detail: isEn
        ? 'Portfolio weight drifted beyond standard rebalance band; consider incremental buy-only rebalancing.'
        : '资产配置权重超出目标区间，可优先通过增量资金定投温和收敛偏离。'
    })
    actionItems.push({
      id: 'act-rebalance-check',
      priority: driftBps >= 500 ? 'high' : 'medium',
      title: isEn ? 'Simulate Rebalance Convergence' : '前往再平衡实验室测算增量收敛',
      rationale: isEn
        ? `Max bucket drift reached ${driftPct}%${bucketText}.`
        : `当前最大偏离达 ${driftPct}%${bucketText}，可对比一次性与分期定投方案。`,
      targetView: 'rebalance'
    })
  } else {
    highlights.push({
      category: 'rebalance',
      severity: 'ok',
      title: isEn ? 'Portfolio Allocation On Target' : '资产配置保持在目标偏离区间内',
      detail: isEn
        ? `Maximum target weight drift is ${(driftBps / 100).toFixed(2)}%.`
        : `当前最大目标权重偏离为 ${(driftBps / 100).toFixed(2)}%，无需急于调仓。`
    })
  }

  // 3. Upcoming 7-day earnings catalysts
  if (earningsCount > 0) {
    const symbolsList = input.upcomingEarnings
      .slice(0, 4)
      .map((e) => `${e.symbol} (${e.reportDate})`)
      .join(', ')
    highlights.push({
      category: 'risk',
      severity: 'info',
      title: isEn
        ? `Upcoming 7-Day Earnings: ${earningsCount} holding(s)`
        : `未来 7 天财报窗口：${earningsCount} 只相关标的`,
      detail: sanitizeWeeklyBriefText(symbolsList, 500)
    })
    const first = input.upcomingEarnings[0]
    if (first) {
      actionItems.push({
        id: `act-earnings-${first.symbol.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
        priority: 'medium',
        title: isEn ? `Review ${first.symbol} Earnings Window` : `关注 ${first.symbol} 财报窗口与仓位风险`,
        rationale: isEn
          ? `${first.symbol} reports on ${first.reportDate}. Verify thesis and position sizing.`
          : `${first.symbol} 将于 ${first.reportDate} 披露财报，建议提前复核持仓逻辑与止损线。`,
        targetView: 'holdings',
        symbol: first.symbol
      })
    }
  }

  // 4. Cash reserve shortfall check (never exposes raw monetary amounts!)
  if (input.hasCashShortfall) {
    highlights.push({
      category: 'risk',
      severity: 'danger',
      title: isEn ? 'Cash Reserve Coverage Alert' : '刚性现金预留缺口提醒',
      detail: isEn
        ? 'Available cash buffer falls below upcoming mandatory obligations; review Liquidity Reserve.'
        : '当前可用现金低于近期刚性待付义务预留需求，请优先核查现金流安全垫。'
    })
    actionItems.push({
      id: 'act-cash-shortfall',
      priority: 'high',
      title: isEn ? 'Inspect Cash Reserve Coverage' : '核查近期刚性现金流预留',
      rationale: isEn
        ? 'Mandatory reserve coverage triggered a liquidity warning.'
        : '可用现金缓冲不足以覆盖近期刚性待付义务。',
      targetView: 'overview'
    })
  }

  // 5. Performance summary (ratio-only, privacy-safe)
  if (typeof input.cumulativeTwrBps === 'number' && Number.isFinite(input.cumulativeTwrBps)) {
    const pct = (input.cumulativeTwrBps / 100).toFixed(2)
    const sign = input.cumulativeTwrBps > 0 ? '+' : ''
    highlights.push({
      category: 'performance',
      severity: input.cumulativeTwrBps >= 0 ? 'ok' : 'info',
      title: isEn ? `Cumulative TWRR: ${sign}${pct}%` : `组合累计时间加权收益 (TWRR)：${sign}${pct}%`,
      detail: isEn
        ? 'Compare TWRR, MWRR (XIRR), and 3-factor attribution inside Deep Analytics.'
        : '可在深度分析面板对比基准超额收益、XIRR 择时差与三因子归因。'
    })
  }

  const headline = isEn
    ? auditCount > 0 || driftBps >= 300 || input.hasCashShortfall
      ? `Weekly Patrol: ${auditCount} audit item(s), max drift ${(driftBps / 100).toFixed(2)}%, ${earningsCount} upcoming earnings.`
      : `Portfolio steady this week: 0 audit issues, allocation on target, ${earningsCount} upcoming earnings.`
    : auditCount > 0 || driftBps >= 300 || input.hasCashShortfall
      ? `本周管家巡检：${auditCount} 项待核对、最大偏离 ${(driftBps / 100).toFixed(2)}%、未来 7 天 ${earningsCount} 只标的财报窗口。`
      : `组合本周运行平稳：账本巡检零异常，配置保持在目标区间内，未来 7 天关注 ${earningsCount} 只标的财报窗口。`

  return {
    schemaVersion: AI_WEEKLY_BRIEF_SCHEMA_VERSION,
    briefId,
    generatedAt: dt.toISOString(),
    locale: input.locale,
    sourceDevice: sanitizeSourceDeviceLabel(input.sourceDevice ?? 'Desktop'),
    periodLabel,
    auditIssueCount: auditCount,
    rebalanceDriftMaxBps: driftBps,
    upcomingEarningsCount: earningsCount,
    headline: sanitizeWeeklyBriefText(headline, AI_WEEKLY_BRIEF_MAX_HEADLINE_CHARS),
    highlights: highlights.slice(0, AI_WEEKLY_BRIEF_MAX_HIGHLIGHTS),
    actionItems: actionItems.slice(0, AI_WEEKLY_BRIEF_MAX_ACTION_ITEMS),
    disclaimer: isEn
      ? 'Informational only — not investment, tax, or legal advice.'
      : '仅供参考，不构成投资、税务或法律建议。'
  }
}
