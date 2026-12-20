// UI Inspection & Control Bus for Gildstep Unified Bi-Directional Agent Runtime.
// Tracks sanitized renderer UI snapshot and live AgentTakeoverState, validates
// allowlisted UI commands, and broadcasts typed push events (`event:agentUiCommand`,
// `event:agentTakeoverState`, `event:ledgerMutated`) strictly while unlocked.

import crypto from 'node:crypto'
import {
  AGENT_AUTONOMY_MODES,
  AGENT_UI_COMMAND_ACTIONS,
  DISPLAY_CURRENCIES,
  MARKETS,
  type AgentAutonomyMode,
  type AgentTakeoverState,
  type AgentUiCommand,
  type AgentUiCommandAction,
  type LedgerMutatedEvent,
  type Market,
  type RendererUiStateSnapshot,
  type ViewScope
} from '../../../shared/types/domain'
import { sanitizeTelemetryCode, sanitizeTelemetrySymbol, sanitizeTelemetryText } from './runtimeTelemetryHub'

export const ALLOWED_AGENT_NAV_VIEWS = [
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
] as const

export const ALLOWED_AGENT_UI_MODALS = [
  'command_palette',
  'quick_transaction',
  'calibration',
  'quick_checkin',
  'recurring_obligation',
  'repayment',
  'csv_import',
  'backup',
  'share_card',
  'transfer_review',
  'health_center',
  'conflict_center',
  'find_fund'
] as const

const NAV_VIEW_SET = new Set<string>(ALLOWED_AGENT_NAV_VIEWS)
const MODAL_SET = new Set<string>(ALLOWED_AGENT_UI_MODALS)
const ACTION_SET = new Set<string>(AGENT_UI_COMMAND_ACTIONS)
const AUTONOMY_MODE_SET = new Set<string>(AGENT_AUTONOMY_MODES)
const MARKET_SET = new Set<string>(MARKETS)
const DISPLAY_CURRENCY_SET = new Set<string>(DISPLAY_CURRENCIES)

export interface ReportUiStateInput {
  activeView?: string
  activeModal?: string | null
  aiDrawerOpen?: boolean
  selectedSymbol?: string | null
  viewScope?: ViewScope
  displayCurrency?: string
  hasBootstrapError?: boolean
  recentToastCodes?: string[]
}

export interface DispatchUiCommandInput {
  action: AgentUiCommandAction
  view?: string
  modal?: string
  symbol?: string
  market?: Market
  eventIds?: string[]
  reasonZh?: string
  reasonEn?: string
}

export interface UiControlBridgeOptions {
  nowProvider?: () => Date
  defaultAutonomyMode?: AgentAutonomyMode
}

export class AgentTakeoverPausedError extends Error {
  public readonly code = 'AGENT_TAKEOVER_PAUSED' as const

  constructor(message = 'Agent takeover is paused; resume takeover before executing UI or write commands') {
    super(message)
    this.name = 'AgentTakeoverPausedError'
  }
}

export class UiControlBridge {
  private readonly nowProvider: () => Date
  private uiState: RendererUiStateSnapshot
  private takeoverState: AgentTakeoverState

  private readonly uiStateListeners = new Set<(state: RendererUiStateSnapshot) => void>()
  private readonly takeoverListeners = new Set<(state: AgentTakeoverState) => void>()
  private readonly uiCommandListeners = new Set<(cmd: AgentUiCommand) => void>()
  private readonly ledgerMutatedListeners = new Set<(ev: LedgerMutatedEvent) => void>()

  constructor(options: UiControlBridgeOptions = {}) {
    this.nowProvider = options.nowProvider ?? (() => new Date())
    const nowIso = this.nowProvider().toISOString()
    this.uiState = {
      activeView: 'overview',
      activeModal: null,
      aiDrawerOpen: false,
      selectedSymbol: null,
      viewScope: 'net_worth',
      displayCurrency: 'CNY',
      hasBootstrapError: false,
      recentToastCodes: [],
      updatedAt: nowIso
    }
    this.takeoverState = {
      active: false,
      actorLabel: 'Gildstep Agent',
      autonomyMode: options.defaultAutonomyMode ?? 'full_delegation_with_undo',
      currentTaskZh: null,
      currentTaskEn: null,
      lastUndoEntryId: null,
      lastUndoSummaryZh: null,
      lastUndoSummaryEn: null,
      paused: false,
      updatedAt: nowIso
    }
  }

  public reportUiState(input: ReportUiStateInput): RendererUiStateSnapshot {
    const activeView =
      typeof input.activeView === 'string' && NAV_VIEW_SET.has(input.activeView.trim())
        ? input.activeView.trim()
        : this.uiState.activeView
    const activeModal =
      input.activeModal === null
        ? null
        : typeof input.activeModal === 'string' && MODAL_SET.has(input.activeModal.trim())
          ? input.activeModal.trim()
          : input.activeModal === undefined
            ? this.uiState.activeModal
            : null
    const aiDrawerOpen =
      typeof input.aiDrawerOpen === 'boolean' ? input.aiDrawerOpen : this.uiState.aiDrawerOpen
    const selectedSymbol =
      input.selectedSymbol === null
        ? null
        : input.selectedSymbol !== undefined
          ? (sanitizeTelemetrySymbol(input.selectedSymbol) ?? null)
          : this.uiState.selectedSymbol
    const viewScope: ViewScope =
      input.viewScope === 'investment' || input.viewScope === 'net_worth'
        ? input.viewScope
        : this.uiState.viewScope
    const displayCurrency =
      typeof input.displayCurrency === 'string' && DISPLAY_CURRENCY_SET.has(input.displayCurrency)
        ? input.displayCurrency
        : this.uiState.displayCurrency
    const hasBootstrapError =
      typeof input.hasBootstrapError === 'boolean'
        ? input.hasBootstrapError
        : this.uiState.hasBootstrapError
    const recentToastCodes = Array.isArray(input.recentToastCodes)
      ? input.recentToastCodes
          .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          .slice(-10)
          .map((c) => sanitizeTelemetryCode(c))
      : this.uiState.recentToastCodes

    this.uiState = {
      activeView,
      activeModal,
      aiDrawerOpen,
      selectedSymbol,
      viewScope,
      displayCurrency,
      hasBootstrapError,
      recentToastCodes,
      updatedAt: this.nowProvider().toISOString()
    }

    for (const cb of this.uiStateListeners) {
      try {
        cb(this.getUiState())
      } catch {
        // isolate listener error
      }
    }
    return this.getUiState()
  }

  public getUiState(): RendererUiStateSnapshot {
    return {
      ...this.uiState,
      recentToastCodes: [...this.uiState.recentToastCodes]
    }
  }

  public getTakeoverState(options?: { privacyRatioOnly?: boolean }): AgentTakeoverState {
    if (!options?.privacyRatioOnly) {
      return { ...this.takeoverState }
    }
    return {
      ...this.takeoverState,
      currentTaskZh: this.takeoverState.currentTaskZh
        ? sanitizeTelemetryText(this.takeoverState.currentTaskZh, 140)
        : null,
      currentTaskEn: this.takeoverState.currentTaskEn
        ? sanitizeTelemetryText(this.takeoverState.currentTaskEn, 140)
        : null,
      lastUndoSummaryZh: this.takeoverState.lastUndoSummaryZh
        ? sanitizeTelemetryText(this.takeoverState.lastUndoSummaryZh, 140)
        : null,
      lastUndoSummaryEn: this.takeoverState.lastUndoSummaryEn
        ? sanitizeTelemetryText(this.takeoverState.lastUndoSummaryEn, 140)
        : null
    }
  }

  private emitTakeoverState(): void {
    const snap = this.getTakeoverState()
    for (const cb of this.takeoverListeners) {
      try {
        cb(snap)
      } catch {
        // isolate listener error
      }
    }
  }

  public setAutonomyMode(mode: AgentAutonomyMode): AgentTakeoverState {
    if (!AUTONOMY_MODE_SET.has(mode)) {
      throw new Error(`Unsupported agent autonomyMode: ${String(mode)}`)
    }
    this.takeoverState = {
      ...this.takeoverState,
      autonomyMode: mode,
      updatedAt: this.nowProvider().toISOString()
    }
    this.emitTakeoverState()
    return this.getTakeoverState()
  }

  public pauseTakeover(): AgentTakeoverState {
    this.takeoverState = {
      ...this.takeoverState,
      paused: true,
      active: false,
      currentTaskZh: null,
      currentTaskEn: null,
      updatedAt: this.nowProvider().toISOString()
    }
    this.emitTakeoverState()
    return this.getTakeoverState()
  }

  public resumeTakeover(): AgentTakeoverState {
    this.takeoverState = {
      ...this.takeoverState,
      paused: false,
      updatedAt: this.nowProvider().toISOString()
    }
    this.emitTakeoverState()
    return this.getTakeoverState()
  }

  public isTakeoverPaused(): boolean {
    return this.takeoverState.paused
  }

  public beginTask(params: {
    actorLabel?: string
    taskZh: string
    taskEn: string
  }): AgentTakeoverState {
    if (this.takeoverState.paused) {
      return this.getTakeoverState()
    }
    this.takeoverState = {
      ...this.takeoverState,
      active: true,
      actorLabel: (params.actorLabel?.trim() || this.takeoverState.actorLabel).slice(0, 64),
      currentTaskZh: sanitizeTelemetryText(params.taskZh, 160),
      currentTaskEn: sanitizeTelemetryText(params.taskEn, 160),
      updatedAt: this.nowProvider().toISOString()
    }
    this.emitTakeoverState()
    return this.getTakeoverState()
  }

  public completeTask(params?: {
    lastUndoEntryId?: string | null
    lastUndoSummaryZh?: string | null
    lastUndoSummaryEn?: string | null
  }): AgentTakeoverState {
    this.takeoverState = {
      ...this.takeoverState,
      active: false,
      currentTaskZh: null,
      currentTaskEn: null,
      ...(params?.lastUndoEntryId !== undefined ? { lastUndoEntryId: params.lastUndoEntryId } : {}),
      ...(params?.lastUndoSummaryZh !== undefined
        ? {
            lastUndoSummaryZh: params.lastUndoSummaryZh
              ? sanitizeTelemetryText(params.lastUndoSummaryZh, 160)
              : null
          }
        : {}),
      ...(params?.lastUndoSummaryEn !== undefined
        ? {
            lastUndoSummaryEn: params.lastUndoSummaryEn
              ? sanitizeTelemetryText(params.lastUndoSummaryEn, 160)
              : null
          }
        : {}),
      updatedAt: this.nowProvider().toISOString()
    }
    this.emitTakeoverState()
    return this.getTakeoverState()
  }

  public dispatchUiCommand(input: DispatchUiCommandInput): AgentUiCommand {
    if (this.takeoverState.paused) {
      throw new AgentTakeoverPausedError()
    }
    if (!ACTION_SET.has(input.action)) {
      throw new Error(`Unsupported UI command action: ${String(input.action)}`)
    }

    const cmd: AgentUiCommand = {
      commandId: crypto.randomUUID(),
      action: input.action,
      issuedAt: this.nowProvider().toISOString()
    }

    if (input.action === 'navigate') {
      const view = typeof input.view === 'string' ? input.view.trim() : ''
      if (!NAV_VIEW_SET.has(view)) {
        throw new Error(`Unsupported navigation view "${view}"`)
      }
      cmd.view = view
    } else if (input.action === 'open_modal') {
      const modal = typeof input.modal === 'string' ? input.modal.trim() : ''
      if (!MODAL_SET.has(modal)) {
        throw new Error(`Unsupported modal "${modal}"`)
      }
      cmd.modal = modal
    } else if (input.action === 'focus_symbol') {
      const sym = sanitizeTelemetrySymbol(input.symbol)
      if (!sym) {
        throw new Error('focus_symbol requires a valid ticker symbol')
      }
      cmd.symbol = sym
      if (input.market && MARKET_SET.has(input.market)) {
        cmd.market = input.market
      }
    } else if (input.action === 'highlight_events') {
      const ids = Array.isArray(input.eventIds)
        ? input.eventIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim().slice(0, 120))
            .slice(0, 50)
        : []
      if (ids.length === 0) {
        throw new Error('highlight_events requires at least one eventId')
      }
      cmd.eventIds = ids
      cmd.view = 'journal'
    }

    if (input.reasonZh) {
      cmd.reasonZh = sanitizeTelemetryText(input.reasonZh, 140)
    }
    if (input.reasonEn) {
      cmd.reasonEn = sanitizeTelemetryText(input.reasonEn, 140)
    }

    for (const cb of this.uiCommandListeners) {
      try {
        cb(cmd)
      } catch {
        // isolate listener error
      }
    }

    return cmd
  }

  public notifyLedgerMutated(params: {
    reason: string
    source: LedgerMutatedEvent['source']
    ledgerGeneration: number
    undoEntryId?: string | null
    affectedEventIds?: string[]
  }): LedgerMutatedEvent {
    const event: LedgerMutatedEvent = {
      reason: sanitizeTelemetryText(params.reason, 120),
      source: params.source,
      ledgerGeneration: params.ledgerGeneration,
      ...(params.undoEntryId !== undefined ? { undoEntryId: params.undoEntryId } : {}),
      ...(params.affectedEventIds && params.affectedEventIds.length > 0
        ? { affectedEventIds: params.affectedEventIds.slice(0, 50) }
        : {}),
      mutatedAt: this.nowProvider().toISOString()
    }
    for (const cb of this.ledgerMutatedListeners) {
      try {
        cb(event)
      } catch {
        // isolate listener error
      }
    }
    return event
  }

  public resetOnLock(): void {
    const nowIso = this.nowProvider().toISOString()
    this.uiState = {
      ...this.uiState,
      activeModal: null,
      selectedSymbol: null,
      updatedAt: nowIso
    }
    this.takeoverState = {
      ...this.takeoverState,
      active: false,
      currentTaskZh: null,
      currentTaskEn: null,
      updatedAt: nowIso
    }
    this.emitTakeoverState()
  }

  public onUiStateChanged(cb: (state: RendererUiStateSnapshot) => void): () => void {
    this.uiStateListeners.add(cb)
    return () => {
      this.uiStateListeners.delete(cb)
    }
  }

  public onTakeoverStateChanged(cb: (state: AgentTakeoverState) => void): () => void {
    this.takeoverListeners.add(cb)
    return () => {
      this.takeoverListeners.delete(cb)
    }
  }

  public onUiCommand(cb: (cmd: AgentUiCommand) => void): () => void {
    this.uiCommandListeners.add(cb)
    return () => {
      this.uiCommandListeners.delete(cb)
    }
  }

  public onLedgerMutated(cb: (ev: LedgerMutatedEvent) => void): () => void {
    this.ledgerMutatedListeners.add(cb)
    return () => {
      this.ledgerMutatedListeners.delete(cb)
    }
  }
}
