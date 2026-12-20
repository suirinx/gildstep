// Pure display, privacy-redaction, and safe-repair extraction helpers
// for Gildstep's Unified Agent HUD, Beginner Checkup, Contradiction Audit,
// Runtime Monitor, and Undo Rollback UI. Zero DOM or Electron dependencies.

import type {
  AgentTakeoverState,
  AgentUndoEntry,
  BeginnerCreditCardBillItem,
  BeginnerMoverItem,
  BeginnerPortfolioBrief,
  BeginnerQuoteWarningItem,
  BeginnerRecommendedAction,
  BeginnerRiskItem,
  BeginnerUpcomingEarningsItem,
  ContradictionFinding,
  ContradictionRepairAction,
  RuntimeHealthEvent,
  SafeRepairOperationInput
} from '@shared/types/domain'
import type { AppLocale } from '@shared/i18n/types'

export const MASKED_PLACEHOLDER = '••••••'
export const MASKED_SHORT = '••••'
export const MASKED_DATE = '••••-••-••'

const EXECUTABLE_SAFE_REPAIR_ACTIONS: ReadonlySet<string> = new Set<
  SafeRepairOperationInput['action']
>([
  'edit_ledger_event',
  'reverse_ledger_event',
  'link_transfer_pairs',
  'apply_stock_split',
  'confirm_pending_fund',
  'set_manual_fx'
])

export function isExecutableRepairAction(
  action: ContradictionRepairAction | string | undefined
): action is SafeRepairOperationInput['action'] {
  return typeof action === 'string' && EXECUTABLE_SAFE_REPAIR_ACTIONS.has(action)
}

const REDACTED_SENTINEL_RE = /\[(?:redacted|amount|local-path)\]/i

function containsRedactedSentinelValue(value: unknown): boolean {
  if (typeof value === 'string') return REDACTED_SENTINEL_RE.test(value)
  if (Array.isArray(value)) return value.some((item) => containsRedactedSentinelValue(item))
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some((v) =>
      containsRedactedSentinelValue(v)
    )
  }
  return false
}

export function extractRepairableOperations(
  findings: readonly ContradictionFinding[],
  reportRedacted = false
): Array<{ findingId: string; operation: SafeRepairOperationInput }> {
  if (reportRedacted) return []
  const out: Array<{ findingId: string; operation: SafeRepairOperationInput }> = []
  for (const finding of findings) {
    const suggestion = finding.repairSuggestion
    if (!suggestion) continue
    if (suggestion.dryRunSupported === false) continue
    if (!isExecutableRepairAction(suggestion.action)) continue
    const params = { ...(suggestion.params ?? {}) }
    if (containsRedactedSentinelValue(params)) continue
    out.push({
      findingId: finding.id,
      operation: {
        action: suggestion.action,
        params
      }
    })
  }
  return out
}

export function resolveAutoAuditTriggerKey(opts: {
  autoRunOnMount: boolean
  report: { auditedAt: string; redacted: boolean } | null
  privacyBlur: boolean
}): string | null {
  if (!opts.report) {
    return opts.autoRunOnMount ? `mount:${opts.privacyBlur}` : null
  }
  if (opts.report.redacted !== opts.privacyBlur) {
    return `redacted:${opts.privacyBlur}`
  }
  return null
}

export function resolveAutoCoachTriggerKey(opts: {
  autoRunOnMount: boolean
  brief: { generatedAt: string; privacyRatioOnly: boolean } | null
  privacyBlur: boolean
}): string | null {
  if (!opts.brief) {
    return opts.autoRunOnMount ? `mount:${opts.privacyBlur}` : null
  }
  if (opts.brief.privacyRatioOnly !== opts.privacyBlur) {
    return `privacy:${opts.privacyBlur}`
  }
  return null
}

export type NormalizedActorKind = 'mcp' | 'copilot' | 'default'

export function classifyAgentActorKind(actorLabel: string | null | undefined): NormalizedActorKind {
  const lower = (actorLabel ?? '').trim().toLowerCase()
  if (lower.includes('mcp')) return 'mcp'
  if (lower.includes('copilot') || lower.includes('steward') || lower.includes('repair')) {
    return 'copilot'
  }
  return 'default'
}

export function isUndoEntryAlreadyUndone(
  undoEntryId: string | null | undefined,
  journal: readonly AgentUndoEntry[]
): boolean {
  if (!undoEntryId) return true
  const found = journal.find((entry) => entry.entryId === undoEntryId)
  return found ? found.undone : false
}

export type TakeoverHudDisplayMode = 'hidden' | 'active' | 'paused' | 'undo_ready'

export function resolveTakeoverHudMode(
  state: AgentTakeoverState | null,
  dismissedUndoId: string | null,
  journal: readonly AgentUndoEntry[] = []
): TakeoverHudDisplayMode {
  if (!state) return 'hidden'
  if (state.active) return 'active'
  if (state.paused) return 'paused'
  if (
    state.lastUndoEntryId &&
    state.lastUndoEntryId !== dismissedUndoId &&
    !isUndoEntryAlreadyUndone(state.lastUndoEntryId, journal)
  ) {
    return 'undo_ready'
  }
  return 'hidden'
}

export interface TakeoverHudViewModel {
  mode: TakeoverHudDisplayMode
  actorKind: NormalizedActorKind
  taskText: string | null
  undoSummaryText: string | null
  autonomyMode: AgentTakeoverState['autonomyMode']
  lastUndoEntryId: string | null
  isPrivacyRedacted: boolean
}

/**
 * Produces strictly privacy-safe HUD display strings.
 * When `privacyBlur` is true, raw task/undo strings from IPC are NEVER surfaced
 * so arbitrary amounts, account names, or canary numbers (e.g. 8362517) can never leak.
 */
export function buildTakeoverHudViewModel(
  state: AgentTakeoverState | null,
  locale: AppLocale,
  privacyBlur: boolean,
  dismissedUndoId: string | null,
  journal: readonly AgentUndoEntry[] = []
): TakeoverHudViewModel | null {
  const mode = resolveTakeoverHudMode(state, dismissedUndoId, journal)
  if (!state || mode === 'hidden') return null

  const isZh = locale === 'zh-CN'
  const rawTask = isZh
    ? (state.currentTaskZh ?? state.currentTaskEn ?? null)
    : (state.currentTaskEn ?? state.currentTaskZh ?? null)
  const rawUndoSummary = isZh
    ? (state.lastUndoSummaryZh ?? state.lastUndoSummaryEn ?? null)
    : (state.lastUndoSummaryEn ?? state.lastUndoSummaryZh ?? null)

  return {
    mode,
    actorKind: classifyAgentActorKind(state.actorLabel),
    taskText: privacyBlur ? null : rawTask,
    undoSummaryText: privacyBlur ? null : rawUndoSummary,
    autonomyMode: state.autonomyMode,
    lastUndoEntryId: state.lastUndoEntryId,
    isPrivacyRedacted: privacyBlur
  }
}

export interface UndoEntryDisplayModel {
  entryId: string
  actorKind: NormalizedActorKind
  toolName: string
  summaryText: string
  timestampText: string
  sizeText: string
  undone: boolean
  privacyRedacted: boolean
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatIsoShort(iso: string | null | undefined): string {
  if (!iso) return '--'
  return iso.replace('T', ' ').slice(0, 16)
}

export function buildUndoEntryDisplay(
  entry: AgentUndoEntry,
  locale: AppLocale,
  privacyBlur: boolean
): UndoEntryDisplayModel {
  const isZh = locale === 'zh-CN'
  const rawSummary = isZh
    ? (entry.summaryZh || entry.summaryEn || entry.toolName)
    : (entry.summaryEn || entry.summaryZh || entry.toolName)

  return {
    entryId: entry.entryId,
    actorKind: classifyAgentActorKind(entry.actorLabel),
    toolName: entry.toolName,
    summaryText: privacyBlur ? MASKED_PLACEHOLDER : rawSummary,
    timestampText: privacyBlur ? MASKED_DATE : formatIsoShort(entry.createdAt),
    sizeText: privacyBlur ? MASKED_SHORT : formatBytesCompact(entry.sizeBytes),
    undone: entry.undone,
    privacyRedacted: privacyBlur || entry.privacyRedacted
  }
}

export interface AuditFindingDisplayModel {
  id: string
  ruleCode: ContradictionFinding['ruleCode']
  severity: ContradictionFinding['severity']
  titleText: string | null
  explanationText: string | null
  symbolText: string | null
  dateText: string | null
  eventIds: string[]
  assetId?: string
  market?: ContradictionFinding['market']
  canAutoRepair: boolean
  repairOperation: SafeRepairOperationInput | null
}

/**
 * Formats a contradiction audit finding for UI rendering.
 * Under `privacyBlur`, dynamic titles/explanations/symbols/dates are withheld (returned null / masked)
 * so the caller renders static i18n rule titles & masked notices with zero numeric or account leakage.
 */
export function buildAuditFindingDisplay(
  finding: ContradictionFinding,
  locale: AppLocale,
  privacyBlur: boolean
): AuditFindingDisplayModel {
  const isZh = locale === 'zh-CN'
  const suggestion = finding.repairSuggestion
  const canAutoRepair = Boolean(
    suggestion &&
      suggestion.dryRunSupported !== false &&
      isExecutableRepairAction(suggestion.action)
  )
  const repairOperation: SafeRepairOperationInput | null =
    canAutoRepair && suggestion && isExecutableRepairAction(suggestion.action)
      ? { action: suggestion.action, params: { ...(suggestion.params ?? {}) } }
      : null

  if (privacyBlur) {
    return {
      id: finding.id,
      ruleCode: finding.ruleCode,
      severity: finding.severity,
      titleText: null,
      explanationText: null,
      symbolText: finding.symbol ? MASKED_SHORT : null,
      dateText: finding.eventDate ? MASKED_DATE : null,
      eventIds: finding.eventIds,
      assetId: finding.assetId,
      market: finding.market,
      canAutoRepair,
      repairOperation
    }
  }

  return {
    id: finding.id,
    ruleCode: finding.ruleCode,
    severity: finding.severity,
    titleText: isZh ? finding.titleZh : finding.titleEn,
    explanationText: isZh ? finding.plainExplanationZh : finding.plainExplanationEn,
    symbolText: finding.symbol ?? null,
    dateText: finding.eventDate ?? null,
    eventIds: finding.eventIds,
    assetId: finding.assetId,
    market: finding.market,
    canAutoRepair,
    repairOperation
  }
}

export interface BeginnerBriefDisplayModel {
  healthScoreText: string
  holdingCountText: string
  healthGrade: BeginnerPortfolioBrief['healthGrade']
  headlineText: string | null
  summaryBullets: string[]
  topRisks: Array<{
    code: BeginnerRiskItem['code']
    severity: BeginnerRiskItem['severity']
    titleText: string | null
    detailText: string | null
    metricPctText: string | null
    affectedSymbols: string[]
  }>
  topMovers: Array<{
    symbolText: string
    nameText: string | null
    rawSymbol: string
    market: BeginnerMoverItem['market']
    weightPctText: string
    dailyChangePctText: string | null
    returnPctText: string | null
    direction: BeginnerMoverItem['direction']
  }>
  quoteWarnings: Array<{
    symbolText: string
    rawSymbol: string
    market: BeginnerQuoteWarningItem['market']
    reason: BeginnerQuoteWarningItem['reason']
    messageText: string | null
  }>
  upcomingEarnings: Array<{
    symbolText: string
    rawSymbol: string
    earningsDateText: string
    daysUntil: number | null
    weightPctText: string
    noteText: string | null
  }>
  creditCardBills: Array<{
    cardId: string
    statementId: string
    cardLabelText: string
    dueDateText: string
    daysUntilDue: number | null
    isOverdue: boolean
    currency: BeginnerCreditCardBillItem['currency']
    remainingMinor: number | null
    noteText: string | null
  }>
  recommendedActions: Array<{
    priority: BeginnerRecommendedAction['priority']
    actionCode: string
    titleText: string | null
    detailText: string | null
    suggestedView?: string
    suggestedTool?: string
  }>
  disclaimerText: string
}

/**
 * Formats BeginnerPortfolioBrief for rendering with strict Privacy Mode isolation.
 * When `privacyBlur` is true, every numeric figure, amount, account/card name,
 * symbol, and dynamic narrative bullet is redacted so `8362517` or any personal data
 * can never appear in the rendered tree.
 */
export function buildBeginnerBriefDisplay(
  brief: BeginnerPortfolioBrief,
  locale: AppLocale,
  privacyBlur: boolean
): BeginnerBriefDisplayModel {
  const isZh = locale === 'zh-CN'
  const disclaimerText = isZh ? brief.disclaimerZh : brief.disclaimerEn

  if (privacyBlur) {
    return {
      healthScoreText: '•••',
      holdingCountText: '••',
      healthGrade: brief.healthGrade,
      headlineText: null,
      summaryBullets: brief.summaryBulletsZh.length > 0 ? [MASKED_PLACEHOLDER] : [],
      topRisks: brief.topRisks.map((r) => ({
        code: r.code,
        severity: r.severity,
        titleText: null,
        detailText: null,
        metricPctText: r.metricPct !== undefined && r.metricPct !== null ? '••%' : null,
        affectedSymbols: (r.affectedSymbols ?? []).slice(0, 3).map(() => MASKED_SHORT)
      })),
      topMovers: brief.topMovers.map((m) => ({
        symbolText: MASKED_SHORT,
        nameText: null,
        rawSymbol: m.symbol,
        market: m.market,
        weightPctText: '••%',
        dailyChangePctText: m.dailyChangePct !== null ? '••%' : null,
        returnPctText: m.returnPct !== null ? '••%' : null,
        direction: m.direction
      })),
      quoteWarnings: brief.quoteFreshnessWarnings.map((w) => ({
        symbolText: MASKED_SHORT,
        rawSymbol: w.symbol,
        market: w.market,
        reason: w.reason,
        messageText: null
      })),
      upcomingEarnings: brief.upcomingEarnings7d.map((e: BeginnerUpcomingEarningsItem) => ({
        symbolText: MASKED_SHORT,
        rawSymbol: e.symbol,
        earningsDateText: MASKED_DATE,
        daysUntil: null,
        weightPctText: '••%',
        noteText: null
      })),
      creditCardBills: brief.creditCardBillsDueSoon.map((b) => ({
        cardId: b.cardId,
        statementId: b.statementId,
        cardLabelText: MASKED_PLACEHOLDER,
        dueDateText: MASKED_DATE,
        daysUntilDue: null,
        isOverdue: b.isOverdue,
        currency: b.currency,
        remainingMinor: null,
        noteText: null
      })),
      recommendedActions: brief.nextRecommendedActions.map((a) => ({
        priority: a.priority,
        actionCode: a.actionCode,
        titleText: null,
        detailText: null,
        suggestedView: a.suggestedView,
        suggestedTool: a.suggestedTool
      })),
      disclaimerText
    }
  }

  return {
    healthScoreText: String(brief.healthScore),
    holdingCountText: String(brief.holdingCount),
    healthGrade: brief.healthGrade,
    headlineText: isZh ? brief.headlineZh : brief.headlineEn,
    summaryBullets: isZh ? brief.summaryBulletsZh : brief.summaryBulletsEn,
    topRisks: brief.topRisks.map((r) => ({
      code: r.code,
      severity: r.severity,
      titleText: isZh ? r.titleZh : r.titleEn,
      detailText: isZh ? r.detailZh : r.detailEn,
      metricPctText:
        r.metricPct !== undefined && r.metricPct !== null ? `${r.metricPct.toFixed(1)}%` : null,
      affectedSymbols: r.affectedSymbols ?? []
    })),
    topMovers: brief.topMovers.map((m) => ({
      symbolText: m.symbol,
      nameText: m.name ?? null,
      rawSymbol: m.symbol,
      market: m.market,
      weightPctText: `${(m.weightBps / 100).toFixed(1)}%`,
      dailyChangePctText:
        m.dailyChangePct !== null
          ? `${m.dailyChangePct >= 0 ? '+' : ''}${m.dailyChangePct.toFixed(2)}%`
          : null,
      returnPctText:
        m.returnPct !== null ? `${m.returnPct >= 0 ? '+' : ''}${m.returnPct.toFixed(1)}%` : null,
      direction: m.direction
    })),
    quoteWarnings: brief.quoteFreshnessWarnings.map((w) => ({
      symbolText: w.symbol,
      rawSymbol: w.symbol,
      market: w.market,
      reason: w.reason,
      messageText: isZh ? w.messageZh : w.messageEn
    })),
    upcomingEarnings: brief.upcomingEarnings7d.map((e) => ({
      symbolText: e.symbol,
      rawSymbol: e.symbol,
      earningsDateText: e.earningsDate,
      daysUntil: e.daysUntil,
      weightPctText: `${(e.heldWeightBps / 100).toFixed(1)}%`,
      noteText: isZh ? e.noteZh : e.noteEn
    })),
    creditCardBills: brief.creditCardBillsDueSoon.map((b) => ({
      cardId: b.cardId,
      statementId: b.statementId,
      cardLabelText: b.cardLabel,
      dueDateText: b.dueDate,
      daysUntilDue: b.daysUntilDue,
      isOverdue: b.isOverdue,
      currency: b.currency,
      remainingMinor: b.remainingMinor ?? null,
      noteText: isZh ? b.noteZh : b.noteEn
    })),
    recommendedActions: brief.nextRecommendedActions.map((a) => ({
      priority: a.priority,
      actionCode: a.actionCode,
      titleText: isZh ? a.titleZh : a.titleEn,
      detailText: isZh ? a.detailZh : a.detailEn,
      suggestedView: a.suggestedView,
      suggestedTool: a.suggestedTool
    })),
    disclaimerText
  }
}

export function buildRuntimeHealthEventDisplay(
  ev: RuntimeHealthEvent,
  privacyBlur: boolean
): {
  id: string
  severity: RuntimeHealthEvent['severity']
  kind: RuntimeHealthEvent['kind']
  code: string
  symbolText: string | null
  messageText: string
  timestampText: string
} {
  return {
    id: ev.id,
    severity: ev.severity,
    kind: ev.kind,
    code: ev.code,
    symbolText: ev.symbol ? (privacyBlur ? MASKED_SHORT : ev.symbol) : null,
    messageText: privacyBlur ? MASKED_PLACEHOLDER : ev.message,
    timestampText: privacyBlur ? MASKED_DATE : formatIsoShort(ev.timestamp)
  }
}
