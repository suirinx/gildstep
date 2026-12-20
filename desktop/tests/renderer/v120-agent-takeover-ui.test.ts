import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resources } from '../../src/shared/i18n'
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_MCP_DOMAIN_PERMISSIONS,
  type AgentTakeoverState,
  type AgentUndoEntry,
  type BeginnerPortfolioBrief,
  type ContradictionAuditReport,
  type LedgerMutatedEvent,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type RuntimeHealthEvent,
  type SecurityStatus
} from '../../src/shared/types/domain'
import type { FolioApi } from '../../src/shared/types/ipc'
import { setRendererLocale } from '../../src/renderer/i18n'
import {
  createAppStore,
  EMPTY_SENSITIVE_SLICE,
  RESET_ASYNC_BUSY_FLAGS,
  useAppStore
} from '../../src/renderer/stores/useAppStore'
import { AgentTakeoverHudBanner } from '../../src/renderer/components/agent/AgentTakeoverHudBanner'
import { AgentBeginnerWorkbenchPanel } from '../../src/renderer/components/agent/AgentBeginnerWorkbenchPanel'
import { AiCopilotDrawer } from '../../src/renderer/components/layout/AiCopilotDrawer'
import { V5SettingsSections } from '../../src/renderer/components/settings/V5SettingsSections'
import {
  buildAuditFindingDisplay,
  buildBeginnerBriefDisplay,
  buildRuntimeHealthEventDisplay,
  buildTakeoverHudViewModel,
  buildUndoEntryDisplay,
  resolveAutoAuditTriggerKey,
  resolveAutoCoachTriggerKey,
  extractRepairableOperations
} from '../../src/renderer/components/agent/agentUiHelpers'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/
const PRIVACY_CANARY = '8362517'
const PRIVACY_CANARY_FORMATTED = '83,625.17'
const PRIVACY_ACCOUNT_CANARY = 'PrivateVault8362517'

const UNLOCKED_SEC: SecurityStatus = {
  lockConfigState: 'active',
  isLockEnabled: true,
  isLocked: false,
  privacyBlur: false,
  sessionEpoch: 2,
  failedAttempts: 0,
  lockedUntilIso: null
}

function applyStoreState(
  patch: Partial<ReturnType<typeof useAppStore.getInitialState>>
): void {
  Object.assign(useAppStore.getInitialState(), patch)
  useAppStore.setState(patch)
}

function setLocale(locale: 'zh-CN' | 'en'): void {
  applyStoreState({
    localeState: { preference: locale, resolvedLocale: locale, systemLocale: locale }
  })
  setRendererLocale(locale)
}

function compareLocaleTrees(enNode: unknown, zhNode: unknown, keyPath: string): void {
  if (typeof enNode === 'string' && typeof zhNode === 'string') {
    expect(enNode.trim(), keyPath).not.toBe('')
    expect(zhNode.trim(), keyPath).not.toBe('')
    expect(enNode, `${keyPath} must not contain Han characters`).not.toMatch(HAN_RE)
    expect(enNode, `${keyPath} must not contain emoji`).not.toMatch(EMOJI_RE)
    expect(zhNode, `${keyPath} must not contain emoji`).not.toMatch(EMOJI_RE)
    expect(zhNode, `${keyPath} must not contain forbidden jargon`).not.toContain('免费数据源')
    expect(enNode.toLowerCase(), `${keyPath} must not contain forbidden jargon`).not.toContain(
      'free data source'
    )
    const slots = (s: string) => (s.match(/\{\{[^{}]+\}\}/g) ?? []).sort()
    expect(slots(enNode), `interpolation mismatch at ${keyPath}`).toEqual(slots(zhNode))
    return
  }
  expect(enNode && typeof enNode === 'object', keyPath).toBe(true)
  expect(zhNode && typeof zhNode === 'object', keyPath).toBe(true)
  const enObj = enNode as Record<string, unknown>
  const zhObj = zhNode as Record<string, unknown>
  expect(Object.keys(enObj).sort(), `keys mismatch at ${keyPath}`).toEqual(
    Object.keys(zhObj).sort()
  )
  for (const key of Object.keys(enObj)) {
    compareLocaleTrees(enObj[key], zhObj[key], `${keyPath}.${key}`)
  }
}

function makeTakeoverState(overrides?: Partial<AgentTakeoverState>): AgentTakeoverState {
  return {
    active: false,
    actorLabel: 'Copilot Repair',
    autonomyMode: 'full_delegation_with_undo',
    currentTaskZh: `正在修复 ${PRIVACY_ACCOUNT_CANARY} 金额 ¥${PRIVACY_CANARY_FORMATTED}`,
    currentTaskEn: `Repairing ${PRIVACY_ACCOUNT_CANARY} amount $${PRIVACY_CANARY_FORMATTED}`,
    lastUndoEntryId: 'undo-entry-1',
    lastUndoSummaryZh: `已修复 ${PRIVACY_ACCOUNT_CANARY} 异常金额 ${PRIVACY_CANARY}`,
    lastUndoSummaryEn: `Repaired ${PRIVACY_ACCOUNT_CANARY} amount ${PRIVACY_CANARY}`,
    paused: false,
    updatedAt: '2026-12-20T08:00:00.000Z',
    ...overrides
  }
}

function makeUndoEntry(overrides?: Partial<AgentUndoEntry>): AgentUndoEntry {
  return {
    entryId: 'undo-entry-1',
    toolName: 'batch_repair_ledger',
    actorLabel: 'MCP Agent',
    summaryZh: `批量修复 ${PRIVACY_ACCOUNT_CANARY} 金额 ${PRIVACY_CANARY}`,
    summaryEn: `Batch repair on ${PRIVACY_ACCOUNT_CANARY} for ${PRIVACY_CANARY}`,
    profile: 'real',
    createdAt: '2026-12-20T08:00:00.000Z',
    snapshotFileName: 'undo-entry-1.db',
    sizeBytes: 524288,
    undone: false,
    undoneAt: null,
    privacyRedacted: false,
    ...overrides
  }
}

function makeAuditReport(): ContradictionAuditReport {
  return {
    auditedAt: '2026-12-20T08:01:00.000Z',
    asOfDate: '2026-12-20',
    totalEventsScanned: 42,
    rulesEvaluated: ['amount_formula_mismatch', 'broad_and_near_duplicates'],
    summary: {
      totalFindings: 2,
      errorCount: 1,
      warnCount: 1,
      infoCount: 0,
      byRule: {
        amount_formula_mismatch: 1,
        price_vs_ohlcv_outlier: 0,
        split_unadjusted_ledger_jump: 0,
        broad_and_near_duplicates: 1,
        chronological_oversell_or_same_day_order: 0,
        intermediate_negative_cash: 0,
        orphan_or_dangling_records: 0,
        missing_or_stale_tx_fx: 0,
        abnormal_fee_or_tax_ratio: 0,
        credit_card_statement_drift: 0,
        snapshot_vs_replay_drift: 0,
        reconciliation_lock_breach: 0
      },
      healthScore: 82
    },
    findings: [
      {
        id: 'finding-dup-1',
        ruleCode: 'broad_and_near_duplicates',
        severity: 'error',
        titleZh: `发现 ${PRIVACY_ACCOUNT_CANARY} 重复买入 ¥${PRIVACY_CANARY_FORMATTED}`,
        titleEn: `Duplicate buy in ${PRIVACY_ACCOUNT_CANARY} for $${PRIVACY_CANARY_FORMATTED}`,
        plainExplanationZh: `同一天重复记入了 ${PRIVACY_CANARY} 金额，建议安全冲正。`,
        plainExplanationEn: `Recorded ${PRIVACY_CANARY} twice on the same date; safe reversal recommended.`,
        eventIds: ['evt-dup-101'],
        symbol: 'AAPL',
        market: 'US',
        eventDate: '2026-12-18',
        evidence: { amountMinor: 8362517 },
        repairSuggestion: {
          action: 'reverse_ledger_event',
          dryRunSupported: true,
          params: { eventId: 'evt-dup-101', reason: 'Duplicate entry cleanup' }
        }
      },
      {
        id: 'finding-manual-2',
        ruleCode: 'amount_formula_mismatch',
        severity: 'warn',
        titleZh: `金额公式偏差 ${PRIVACY_CANARY}`,
        titleEn: `Formula mismatch ${PRIVACY_CANARY}`,
        plainExplanationZh: `单价乘以数量与总金额 ${PRIVACY_CANARY_FORMATTED} 不一致。`,
        plainExplanationEn: `Qty times price differs from gross amount ${PRIVACY_CANARY_FORMATTED}.`,
        eventIds: ['evt-mm-102'],
        symbol: 'MSFT',
        market: 'US',
        eventDate: '2026-12-19',
        evidence: { deltaMinor: 8362517 },
        repairSuggestion: {
          action: 'review_manually',
          dryRunSupported: false,
          params: {}
        }
      }
    ],
    redacted: false
  }
}

function makeBeginnerBrief(): BeginnerPortfolioBrief {
  return {
    generatedAt: '2026-12-20T08:02:00.000Z',
    asOfDate: '2026-12-20',
    baseCurrency: 'CNY',
    privacyRatioOnly: false,
    holdingCount: 6,
    healthScore: 76,
    healthGrade: 'attention',
    headlineZh: `${PRIVACY_ACCOUNT_CANARY} 当前持仓总额 ${PRIVACY_CANARY_FORMATTED}，建议关注集中度`,
    headlineEn: `${PRIVACY_ACCOUNT_CANARY} portfolio total ${PRIVACY_CANARY_FORMATTED}: review concentration`,
    summaryBulletsZh: [`账户 ${PRIVACY_ACCOUNT_CANARY} 金额 ${PRIVACY_CANARY} 偏集中`],
    summaryBulletsEn: [`Account ${PRIVACY_ACCOUNT_CANARY} balance ${PRIVACY_CANARY} is concentrated`],
    topRisks: [
      {
        code: 'single_concentration',
        severity: 'high',
        titleZh: `单只标的占比过高 (${PRIVACY_CANARY})`,
        titleEn: `High single-stock concentration (${PRIVACY_CANARY})`,
        detailZh: `${PRIVACY_ACCOUNT_CANARY} 持仓涉及 ${PRIVACY_CANARY_FORMATTED}`,
        detailEn: `${PRIVACY_ACCOUNT_CANARY} exposure of ${PRIVACY_CANARY_FORMATTED}`,
        metricPct: 48.5,
        affectedSymbols: ['NVDA']
      }
    ],
    topMovers: [
      {
        symbol: 'NVDA',
        market: 'US',
        name: `NVIDIA ${PRIVACY_CANARY}`,
        weightBps: 4850,
        returnPct: 24.5,
        dailyChangePct: 3.4,
        direction: 'up',
        unrealizedPnlBaseMinor: 8362517
      }
    ],
    quoteFreshnessWarnings: [
      {
        symbol: '510300.SH',
        market: 'CN_A',
        reason: 'stale_quote',
        messageZh: `行情过期 (${PRIVACY_CANARY})`,
        messageEn: `Quote is stale (${PRIVACY_CANARY})`
      }
    ],
    upcomingEarnings7d: [
      {
        symbol: 'NVDA',
        earningsDate: '2026-12-24',
        daysUntil: 4,
        heldWeightBps: 4850,
        timing: 'AMC',
        noteZh: `重仓财报 ${PRIVACY_CANARY}`,
        noteEn: `Held earnings ${PRIVACY_CANARY}`
      }
    ],
    creditCardBillsDueSoon: [
      {
        cardId: 'card-1',
        cardLabel: `${PRIVACY_ACCOUNT_CANARY} Gold Card`,
        statementId: 'stmt-1',
        dueDate: '2026-12-22',
        daysUntilDue: 2,
        isOverdue: false,
        currency: 'CNY',
        remainingMinor: 8362517,
        noteZh: `待还 ¥${PRIVACY_CANARY_FORMATTED}`,
        noteEn: `Due CNY ${PRIVACY_CANARY_FORMATTED}`
      }
    ],
    contradictionSummary: {
      totalFindings: 2,
      errorCount: 1,
      warnCount: 1
    },
    nextRecommendedActions: [
      {
        priority: 1,
        actionCode: 'audit_ledger_contradictions',
        titleZh: `修复 ${PRIVACY_ACCOUNT_CANARY} 异常记录 (${PRIVACY_CANARY})`,
        titleEn: `Fix ${PRIVACY_ACCOUNT_CANARY} ledger anomaly (${PRIVACY_CANARY})`,
        detailZh: `建议立即排查 ${PRIVACY_CANARY_FORMATTED}`,
        detailEn: `Review ${PRIVACY_CANARY_FORMATTED} immediately`,
        suggestedView: 'journal'
      }
    ],
    disclaimerZh: '本报告基于本地真实账本数据生成，仅供参考，不构成投资建议。',
    disclaimerEn: 'Generated locally from your ledger data for reference only; not investment advice.'
  }
}

function makeRuntimeHealthEvent(): RuntimeHealthEvent {
  return {
    id: 'rt-ev-1',
    timestamp: '2026-12-20T08:03:00.000Z',
    kind: 'quote_degraded',
    severity: 'warn',
    code: 'QUOTE_SOURCE_TIMEOUT',
    source: 'quoteService',
    symbol: 'NVDA',
    message: `Degraded quote for ${PRIVACY_ACCOUNT_CANARY} ${PRIVACY_CANARY}`
  }
}

function makeMcpSettings(overrides?: Partial<McpSettingsRecord>): McpSettingsRecord {
  return {
    enabled: true,
    accessMode: 'full_control',
    httpEnabled: false,
    httpPort: 19450,
    hasHttpToken: true,
    permissionEpoch: 4,
    stdioBridgeCommand: 'node mcp-stdio-bridge.mjs',
    stdioBridgeAvailable: true,
    offlineBoundaryNote: 'Local loopback only.',
    domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS },
    killSwitchActive: false,
    ...overrides
  }
}

function makeMcpStatus(overrides?: Partial<McpStatusSnapshot>): McpStatusSnapshot {
  return {
    enabled: true,
    runningHttp: false,
    httpUrl: null,
    accessMode: 'full_control',
    permissionEpoch: 4,
    activeRequests: 0,
    lastRequestAt: null,
    blockedByLockCount: 0,
    killSwitchActive: false,
    ...overrides
  }
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
  vi.restoreAllMocks()
})

describe('Batch 2 — Bilingual i18n Parity & Clean C-End Copy (agent.json)', () => {
  it('enforces 100% recursive key/slot parity, zero Han in en, zero emoji, and zero forbidden jargon', () => {
    compareLocaleTrees(resources.en.agent, resources['zh-CN'].agent, 'agent')
  })
})

describe('Batch 2 — Store & HUD State Transitions, Live UI Commands & Undo Rollback', () => {
  it('handles all 4 push events (agentTakeoverState, ledgerMutated, runtimeHealthEvent, agentUiCommand) and Undo rollback', async () => {
    const getOverview = vi.fn(async () => ({ ok: true as const, data: null }))
    const listPositions = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listAccounts = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listAssets = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listGroups = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listCashBalances = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listQuotes = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listFxRates = vi.fn(async () => ({ ok: true as const, data: [] }))
    const listPendingFundSubscriptions = vi.fn(async () => ({ ok: true as const, data: [] }))
    let isEntry2Undone = false
    const getAgentTakeoverState = vi.fn(async () => ({
      ok: true as const,
      data: makeTakeoverState({
        active: false,
        lastUndoEntryId: isEntry2Undone ? null : 'undo-entry-2'
      })
    }))
    const listAgentUndoJournal = vi.fn(async () => ({
      ok: true as const,
      data: [
        makeUndoEntry({
          entryId: 'undo-entry-2',
          undone: isEntry2Undone,
          undoneAt: isEntry2Undone ? '2026-12-20T08:05:00Z' : null
        })
      ]
    }))
    const undoAgentAction = vi.fn(async () => {
      isEntry2Undone = true
      return {
        ok: true as const,
        data: {
          undone: true,
          entry: makeUndoEntry({
            entryId: 'undo-entry-2',
            undone: true,
            undoneAt: '2026-12-20T08:05:00Z'
          }),
          ledgerGeneration: 5
        }
      }
    })
    const setClientContext = vi.fn()
    const getInstrumentDossier = vi.fn(async () => ({
      ok: true as const,
      data: { assetId: 'ast-nvda', assetReview: null }
    }))

    const mockApi = {
      setClientContext,
      getOverview,
      listPositions,
      listAccounts,
      listAssets,
      listGroups,
      listCashBalances,
      listQuotes,
      listFxRates,
      listPendingFundSubscriptions,
      getAgentTakeoverState,
      listAgentUndoJournal,
      undoAgentAction,
      getInstrumentDossier
    } as unknown as FolioApi

    const store = createAppStore(() => mockApi)
    store.setState({
      security: UNLOCKED_SEC,
      activeProfile: 'real',
      activeView: 'holdings',
      ledgerGeneration: 3
    })

    // 1. event:agentTakeoverState
    store.getState().handleAgentTakeoverState(
      makeTakeoverState({ active: true, lastUndoEntryId: 'undo-entry-1' })
    )
    expect(store.getState().agentTakeoverState?.active).toBe(true)
    store.getState().dismissTakeoverUndoBanner('undo-entry-1')
    expect(store.getState().dismissedTakeoverUndoId).toBe('undo-entry-1')

    // New undo entry automatically resets dismissed state
    store.getState().handleAgentTakeoverState(
      makeTakeoverState({ active: false, lastUndoEntryId: 'undo-entry-2' })
    )
    expect(store.getState().dismissedTakeoverUndoId).toBeNull()

    // 2. event:ledgerMutated preserves current view & bumps revisions silently
    const prevRev = store.getState().ledgerRevision
    const mutated: LedgerMutatedEvent = {
      reason: 'safe_repair_batch',
      source: 'copilot',
      ledgerGeneration: 4,
      undoEntryId: 'undo-entry-2',
      affectedEventIds: ['evt-1', 'evt-2'],
      mutatedAt: '2026-12-20T08:04:00.000Z'
    }
    await store.getState().handleLedgerMutated(mutated)
    expect(store.getState().activeView).toBe('holdings')
    expect(store.getState().ledgerGeneration).toBe(4)
    expect(store.getState().ledgerRevision).toBe(prevRev + 1)
    expect(store.getState().highlightedEventIds).toEqual(['evt-1', 'evt-2'])
    expect(setClientContext).toHaveBeenCalledWith({ expectedProfile: 'real', expectedGeneration: 4 })
    expect(getOverview).toHaveBeenCalled()

    // 3. event:runtimeHealthEvent deduplicates and prepends
    const ev1 = makeRuntimeHealthEvent()
    store.getState().handleRuntimeHealthEvent(ev1)
    store.getState().handleRuntimeHealthEvent(ev1)
    expect(store.getState().runtimeHealthEvents).toHaveLength(1)

    // 4. event:agentUiCommand handles navigate, open_modal, focus_symbol, highlight_events, refresh_data
    store.getState().handleAgentUiCommand({
      commandId: 'c1',
      action: 'navigate',
      view: 'rebalance',
      issuedAt: '2026-12-20T08:04:10.000Z'
    })
    expect(store.getState().activeView).toBe('rebalance')

    // Rejects unknown view safely
    store.getState().handleAgentUiCommand({
      commandId: 'c1b',
      action: 'navigate',
      view: 'nonexistent_view',
      issuedAt: '2026-12-20T08:04:11.000Z'
    })
    expect(store.getState().activeView).toBe('rebalance')

    store.getState().handleAgentUiCommand({
      commandId: 'c2',
      action: 'open_modal',
      modal: 'health_center',
      issuedAt: '2026-12-20T08:04:12.000Z'
    })
    expect(store.getState().activeModal).toBe('health_center')

    store.getState().handleAgentUiCommand({
      commandId: 'c3',
      action: 'highlight_events',
      eventIds: ['evt-99'],
      issuedAt: '2026-12-20T08:04:13.000Z'
    })
    expect(store.getState().activeView).toBe('journal')
    expect(store.getState().highlightedEventIds).toEqual(['evt-99'])

    store.getState().handleAgentUiCommand({
      commandId: 'c4',
      action: 'focus_symbol',
      symbol: 'nvda',
      market: 'US',
      issuedAt: '2026-12-20T08:04:14.000Z'
    })
    expect(store.getState().instrumentDossierRequest?.symbol).toBe('NVDA')

    // 5. Undo action adopts new ledgerGeneration and clears active undo banner
    const undoRes = await store.getState().undoAgentAction('undo-entry-2')
    expect(undoRes?.ok).toBe(true)
    expect(undoAgentAction).toHaveBeenCalledWith({ entryId: 'undo-entry-2' })
    expect(store.getState().ledgerGeneration).toBe(5)
    expect(store.getState().agentUndoJournal[0]?.undone).toBe(true)

    // 6. Verify new sensitive fields exist in EMPTY_SENSITIVE_SLICE and busy flags in RESET_ASYNC_BUSY_FLAGS
    expect(EMPTY_SENSITIVE_SLICE.latestContradictionAudit).toBeNull()
    expect(EMPTY_SENSITIVE_SLICE.latestBeginnerBrief).toBeNull()
    expect(EMPTY_SENSITIVE_SLICE.dismissedTakeoverUndoId).toBeNull()
    expect(RESET_ASYNC_BUSY_FLAGS.auditingLedgerContradictions).toBe(false)
    expect(RESET_ASYNC_BUSY_FLAGS.undoingAgentAction).toBe(false)
  })
})

describe('Batch 2 — Privacy-Blur Redaction (Zero 8362517 Leakage) & Bilingual SSR Rendering', () => {
  it('redacts 8362517 and account names in all pure display helpers when privacyBlur is true', () => {
    const hudVm = buildTakeoverHudViewModel(
      makeTakeoverState({ active: true }),
      'zh-CN',
      true,
      null,
      [makeUndoEntry()]
    )
    expect(hudVm?.mode).toBe('active')
    expect(hudVm?.taskText).toBeNull()
    expect(hudVm?.undoSummaryText).toBeNull()
    expect(JSON.stringify(hudVm)).not.toContain(PRIVACY_CANARY)
    expect(JSON.stringify(hudVm)).not.toContain(PRIVACY_ACCOUNT_CANARY)

    const undoDisplay = buildUndoEntryDisplay(makeUndoEntry(), 'en', true)
    expect(JSON.stringify(undoDisplay)).not.toContain(PRIVACY_CANARY)
    expect(JSON.stringify(undoDisplay)).not.toContain(PRIVACY_ACCOUNT_CANARY)

    const auditReport = makeAuditReport()
    const repairOps = extractRepairableOperations(auditReport.findings)
    expect(repairOps).toHaveLength(1)
    expect(repairOps[0]?.operation.action).toBe('reverse_ledger_event')

    for (const finding of auditReport.findings) {
      const display = buildAuditFindingDisplay(finding, 'zh-CN', true)
      expect(JSON.stringify(display)).not.toContain(PRIVACY_CANARY)
      expect(JSON.stringify(display)).not.toContain(PRIVACY_ACCOUNT_CANARY)
    }

    const briefDisplay = buildBeginnerBriefDisplay(makeBeginnerBrief(), 'zh-CN', true)
    expect(JSON.stringify(briefDisplay)).not.toContain(PRIVACY_CANARY)
    expect(JSON.stringify(briefDisplay)).not.toContain(PRIVACY_CANARY_FORMATTED)
    expect(JSON.stringify(briefDisplay)).not.toContain(PRIVACY_ACCOUNT_CANARY)

    const rtDisplay = buildRuntimeHealthEventDisplay(makeRuntimeHealthEvent(), true)
    expect(JSON.stringify(rtDisplay)).not.toContain(PRIVACY_CANARY)
    expect(JSON.stringify(rtDisplay)).not.toContain(PRIVACY_ACCOUNT_CANARY)
  })

  for (const locale of ['en', 'zh-CN'] as const) {
    it(`renders AgentTakeoverHudBanner in active, paused, and post-mutation undo modes with zero 8362517 leak under privacyBlur (${locale})`, () => {
      setLocale(locale)

      // Active state (unmasked)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: false },
        agentTakeoverState: makeTakeoverState({ active: true, paused: false }),
        agentUndoJournal: [makeUndoEntry()],
        dismissedTakeoverUndoId: null
      })
      const activeHtml = renderToStaticMarkup(React.createElement(AgentTakeoverHudBanner))
      expect(activeHtml).toContain('data-testid="agent-takeover-hud-banner"')
      expect(activeHtml).toContain('data-hud-mode="active"')
      expect(activeHtml).toContain('data-testid="agent-hud-pause-btn"')
      expect(activeHtml).toContain('data-testid="agent-hud-stop-btn"')
      expect(activeHtml).not.toMatch(EMOJI_RE)
      expect(activeHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      if (locale === 'en') expect(activeHtml).not.toMatch(HAN_RE)

      // Post-mutation undo state (privacyBlur ON -> zero 8362517)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: true },
        agentTakeoverState: makeTakeoverState({ active: false, paused: false }),
        agentUndoJournal: [makeUndoEntry()],
        dismissedTakeoverUndoId: null
      })
      const undoMaskedHtml = renderToStaticMarkup(React.createElement(AgentTakeoverHudBanner))
      expect(undoMaskedHtml).toContain('data-hud-mode="undo_ready"')
      expect(undoMaskedHtml).toContain('data-testid="agent-hud-undo-btn"')
      expect(undoMaskedHtml).toContain('data-testid="agent-hud-dismiss-btn"')
      expect(undoMaskedHtml).not.toContain(PRIVACY_CANARY)
      expect(undoMaskedHtml).not.toContain(PRIVACY_CANARY_FORMATTED)
      expect(undoMaskedHtml).not.toContain(PRIVACY_ACCOUNT_CANARY)
      if (locale === 'en') expect(undoMaskedHtml).not.toMatch(HAN_RE)
    })

    it(`renders AgentBeginnerWorkbenchPanel across Audit, Coach, and Monitor tabs with autonomy branching and privacy redaction (${locale})`, () => {
      setLocale(locale)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: false },
        agentTakeoverState: makeTakeoverState({
          active: false,
          autonomyMode: 'full_delegation_with_undo'
        }),
        latestContradictionAudit: makeAuditReport(),
        latestBeginnerBrief: makeBeginnerBrief(),
        runtimeHealthEvents: [makeRuntimeHealthEvent()],
        agentUndoJournal: [makeUndoEntry()]
      })

      // 1. Audit tab in full_delegation_with_undo mode -> 1-click Auto-Repair All button
      const auditFullHtml = renderToStaticMarkup(
        React.createElement(AgentBeginnerWorkbenchPanel, { initialTab: 'audit' })
      )
      expect(auditFullHtml).toContain('data-testid="agent-audit-repair-all-btn"')
      expect(auditFullHtml).not.toMatch(EMOJI_RE)
      expect(auditFullHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      if (locale === 'en') expect(auditFullHtml).not.toMatch(HAN_RE)

      // 2. Audit tab in confirm_each_batch mode -> Dry-Run preview buttons
      applyStoreState({
        agentTakeoverState: makeTakeoverState({
          active: false,
          autonomyMode: 'confirm_each_batch'
        })
      })
      const auditConfirmHtml = renderToStaticMarkup(
        React.createElement(AgentBeginnerWorkbenchPanel, { initialTab: 'audit' })
      )
      expect(auditConfirmHtml).toContain('data-testid="agent-audit-preview-all-btn"')
      expect(auditConfirmHtml).toContain('data-testid="agent-audit-preview-single-finding-dup-1"')

      // 3. Privacy Blur ON across ALL 3 Steward tabs -> ZERO 8362517 / account name leak!
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: true }
      })
      for (const tab of ['audit', 'coach', 'monitor'] as const) {
        const maskedHtml = renderToStaticMarkup(
          React.createElement(AgentBeginnerWorkbenchPanel, { initialTab: tab })
        )
        expect(maskedHtml, `tab=${tab} leaked canary`).not.toContain(PRIVACY_CANARY)
        expect(maskedHtml, `tab=${tab} leaked formatted canary`).not.toContain(
          PRIVACY_CANARY_FORMATTED
        )
        expect(maskedHtml, `tab=${tab} leaked account name`).not.toContain(PRIVACY_ACCOUNT_CANARY)
        expect(maskedHtml).not.toMatch(EMOJI_RE)
        expect(maskedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
        if (locale === 'en') expect(maskedHtml, `tab=${tab} has Han in en`).not.toMatch(HAN_RE)
      }

      // 4. AiCopilotDrawer wires Chat + Smart Steward tabs & quick chips cleanly
      const drawerHtml = renderToStaticMarkup(
        React.createElement(AiCopilotDrawer, { initialDrawerMode: 'chat' })
      )
      expect(drawerHtml).toContain('data-testid="ai-drawer-mode-tabs"')
      expect(drawerHtml).toContain('data-testid="ai-drawer-mode-steward"')
      expect(drawerHtml).toContain('data-testid="ai-chip-audit-repair"')
      expect(drawerHtml).toContain('data-testid="ai-chip-beginner-checkup"')

      // 5. V5SettingsSections exposes MCP autonomy parity, 64 tools/Resources/SSE, pause/resume & undo journal (masked)
      applyStoreState({
        settings: DEFAULT_APP_SETTINGS,
        mcpSettings: makeMcpSettings(),
        mcpStatus: makeMcpStatus()
      })
      const settingsHtml = renderToStaticMarkup(
        React.createElement(V5SettingsSections, { sections: ['mcp'], initialMcpDevOpen: true })
      )
      expect(settingsHtml).toContain('data-testid="mcp-autonomy-parity-panel"')
      expect(settingsHtml).toContain('data-testid="mcp-v2-capabilities-strip"')
      expect(settingsHtml).toContain('data-testid="mcp-autonomy-full-btn"')
      expect(settingsHtml).toContain('data-testid="mcp-autonomy-confirm-btn"')
      expect(settingsHtml).toContain('data-testid="mcp-takeover-pause-resume-btn"')
      expect(settingsHtml).toContain('data-testid="mcp-settings-undo-journal"')
      expect(settingsHtml).toContain('64')
      expect(settingsHtml).toContain('SSE')
      expect(settingsHtml).not.toContain(PRIVACY_CANARY)
      expect(settingsHtml).not.toContain(PRIVACY_ACCOUNT_CANARY)
      expect(settingsHtml).not.toMatch(EMOJI_RE)
      expect(settingsHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      if (locale === 'en') expect(settingsHtml).not.toMatch(HAN_RE)
    })
  }

  it('[P1-4] skips dryRunSupported=false findings in extractRepairableOperations & buildAuditFindingDisplay and disables auto-repair buttons with bilingual hint under privacyBlur', () => {
    const baseReport = makeAuditReport()
    const reportWithManualActions: ContradictionAuditReport = {
      ...baseReport,
      findings: [
        ...baseReport.findings,
        {
          id: 'finding-pending-fund-manual',
          ruleCode: 'orphan_or_dangling_records',
          severity: 'warn',
          titleZh: '在途基金长期未确认',
          titleEn: 'Pending fund stuck',
          plainExplanationZh: '请手动填报官方净值确认。',
          plainExplanationEn: 'Enter official NAV manually.',
          eventIds: ['evt-pending-1'],
          evidence: { kind: 'stuck_pending_fund' },
          repairSuggestion: {
            action: 'confirm_pending_fund',
            dryRunSupported: false,
            params: { pendingEventId: 'evt-pending-1' }
          }
        },
        {
          id: 'finding-fx-missing-ref',
          ruleCode: 'missing_or_stale_tx_fx',
          severity: 'error',
          titleZh: '缺少参考汇率',
          titleEn: 'Missing reference FX',
          plainExplanationZh: '需要手动输入汇率。',
          plainExplanationEn: 'Manual FX input required.',
          eventIds: ['evt-fx-1'],
          evidence: { kind: 'missing_tx_fx' },
          repairSuggestion: {
            action: 'set_manual_fx',
            dryRunSupported: false,
            params: { pair: 'EUR/CNY' }
          }
        }
      ]
    }

    // extractRepairableOperations MUST skip dryRunSupported === false even for executable action names!
    const repairable = extractRepairableOperations(reportWithManualActions.findings)
    expect(repairable.map((r) => r.findingId)).toEqual(['finding-dup-1'])

    const pendingDisplay = buildAuditFindingDisplay(
      reportWithManualActions.findings[2],
      'zh-CN',
      false
    )
    expect(pendingDisplay.canAutoRepair).toBe(false)
    expect(pendingDisplay.repairOperation).toBeNull()

    // Under privacyBlur === true, one-click auto-repair buttons MUST be disabled with bilingual C-end hint
    for (const locale of ['zh-CN', 'en'] as const) {
      setLocale(locale)
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: true },
        agentTakeoverState: makeTakeoverState({
          active: false,
          paused: false,
          autonomyMode: 'full_delegation_with_undo'
        }),
        latestContradictionAudit: reportWithManualActions
      })
      const html = renderToStaticMarkup(
        React.createElement(AgentBeginnerWorkbenchPanel, { initialTab: 'audit' })
      )
      expect(html).toContain('data-testid="agent-audit-privacy-repair-paused"')
      expect(html).toContain(
        locale === 'zh-CN'
          ? '隐私模式开启时已暂停自动修复，请先关闭隐私遮罩'
          : 'Auto-repair is paused while Privacy Mode is on; disable Privacy Blur first'
      )
      expect(html).toMatch(/data-testid="agent-audit-repair-all-btn"[^>]*disabled=""/)
      expect(html).toMatch(/data-testid="agent-audit-apply-single-finding-dup-1"[^>]*disabled=""/)
      expect(html).not.toContain(PRIVACY_CANARY)
      if (locale === 'en') expect(html).not.toMatch(HAN_RE)
    }
  })

  it('[R3-2] deduplicates auto-audit and auto-coach trigger keys so failing IPCs fire at most once per mount or privacy toggle', () => {
    // 1. Failing mount auto-audit: same triggerKey prevents tight retry loop when auditing flips true -> false
    const kMountFalse = resolveAutoAuditTriggerKey({
      autoRunOnMount: true,
      report: null,
      privacyBlur: false
    })
    expect(kMountFalse).toBe('mount:false')
    expect(
      resolveAutoAuditTriggerKey({ autoRunOnMount: true, report: null, privacyBlur: false })
    ).toBe(kMountFalse)
    // Toggling privacyBlur changes the trigger key so it runs once for the new privacy state
    const kMountTrue = resolveAutoAuditTriggerKey({
      autoRunOnMount: true,
      report: null,
      privacyBlur: true
    })
    expect(kMountTrue).toBe('mount:true')
    expect(kMountTrue).not.toBe(kMountFalse)

    // 2. Cached redacted report -> privacyBlur toggled OFF -> timestamp-independent key prevents infinite loop under desync
    const kUnmask1 = resolveAutoAuditTriggerKey({
      autoRunOnMount: false,
      report: { auditedAt: '2026-12-20T09:00:00Z', redacted: true },
      privacyBlur: false
    })
    const kUnmask2 = resolveAutoAuditTriggerKey({
      autoRunOnMount: false,
      report: { auditedAt: '2026-12-20T09:00:02Z', redacted: true },
      privacyBlur: false
    })
    expect(kUnmask1).toBe('redacted:false')
    expect(kUnmask2).toBe(kUnmask1)
    expect(
      resolveAutoAuditTriggerKey({
        autoRunOnMount: false,
        report: { auditedAt: '2026-12-20T09:00:05Z', redacted: false },
        privacyBlur: false
      })
    ).toBeNull()

    // 3. Same guarantee for Beginner Coach brief auto-run & privacy toggle under fresh timestamps
    const cMount = resolveAutoCoachTriggerKey({
      autoRunOnMount: true,
      brief: null,
      privacyBlur: false
    })
    expect(cMount).toBe('mount:false')
    const cUnmask1 = resolveAutoCoachTriggerKey({
      autoRunOnMount: false,
      brief: { generatedAt: '2026-12-20T09:00:00Z', privacyRatioOnly: true },
      privacyBlur: false
    })
    const cUnmask2 = resolveAutoCoachTriggerKey({
      autoRunOnMount: false,
      brief: { generatedAt: '2026-12-20T09:00:03Z', privacyRatioOnly: true },
      privacyBlur: false
    })
    expect(cUnmask1).toBe('privacy:false')
    expect(cUnmask2).toBe(cUnmask1)
    expect(
      resolveAutoCoachTriggerKey({
        autoRunOnMount: false,
        brief: { generatedAt: '2026-12-20T09:00:05Z', privacyRatioOnly: false },
        privacyBlur: false
      })
    ).toBeNull()
  })
})
