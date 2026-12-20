import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  DEFAULT_MCP_DOMAIN_PERMISSIONS,
  type AccountRecord,
  type LedgerActivityItem,
  type ListLedgerActivitiesResult,
  type LocalAgentConfigRecord,
  type McpSettingsRecord,
  type McpStatusSnapshot,
  type SecurityStatus
} from '../../src/shared/types/domain'
import { toScaledPrice, toScaledQty } from '../../src/shared/engine/money'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { AiCopilotDrawer } from '../../src/renderer/components/layout/AiCopilotDrawer'
import { V5SettingsSections } from '../../src/renderer/components/settings/V5SettingsSections'
import {
  ActivitiesExplorerPanel,
  type ActivitiesExplorerPanelProps
} from '../../src/renderer/components/v19/ActivitiesExplorerPanel'
import { ToastStack } from '../../src/renderer/components/common/ToastStack'

const originalStoreInitial = { ...useAppStore.getInitialState() }
const HAN_RE = /\p{Script=Han}/u
const EMOJI_RE = /\p{Extended_Pictographic}/u
const UNRESOLVED_SLOT_RE = /\{\{[^}]*\}\}/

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

function makeAccount(): AccountRecord {
  return {
    id: 'acc-schwab',
    name: 'Schwab Brokerage',
    institution: 'Schwab',
    accountType: 'broker',
    defaultCurrency: 'USD',
    isLiquidCash: true,
    includeInInvestment: true,
    groupId: 'grp-core',
    notes: null,
    archived: false
  }
}

function makeAgentConfigFixture(): LocalAgentConfigRecord {
  return {
    preferredProvider: 'ollama',
    includeAmounts: false,
    privacyMode: 'privacy_ratio_only',
    defaultStrategyLens: 'rebalance_value',
    customCliLabel: null,
    customCliConfigured: false,
    customCliArgsPreset: 'stdin_json',
    marketCloseReminderEnabled: false,
    ollamaBaseUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'qwen2.5:14b',
    defaultModelOverride: null,
    autoPostMarketReview: false,
    timeoutSeconds: 90,
    maxIntelHeadlines: 20,
    updatedAt: '2026-12-14T00:00:00Z'
  }
}

function makeMcpSettingsFixture(overrides?: Partial<McpSettingsRecord>): McpSettingsRecord {
  return {
    enabled: true,
    accessMode: 'privacy_ratio_only',
    httpEnabled: false,
    httpPort: 19450,
    hasHttpToken: true,
    permissionEpoch: 3,
    stdioBridgeCommand: 'node mcp-stdio-bridge.mjs',
    stdioBridgeAvailable: true,
    offlineBoundaryNote: 'Local loopback only.',
    domainPermissions: { ...DEFAULT_MCP_DOMAIN_PERMISSIONS },
    killSwitchActive: false,
    ...overrides
  }
}

function makeMcpStatusFixture(overrides?: Partial<McpStatusSnapshot>): McpStatusSnapshot {
  return {
    enabled: true,
    runningHttp: false,
    httpUrl: null,
    accessMode: 'privacy_ratio_only',
    permissionEpoch: 3,
    activeRequests: 0,
    lastRequestAt: null,
    blockedByLockCount: 0,
    killSwitchActive: false,
    ...overrides
  }
}

function makeEditableActivity(): LedgerActivityItem {
  return {
    eventId: 'evt-v194-buy',
    eventType: 'BUY',
    eventDate: '2026-12-10',
    seqInDay: 1,
    accountId: 'acc-schwab',
    accountName: 'Schwab Brokerage',
    assetId: 'ast-aapl',
    symbol: 'AAPL',
    assetName: 'Apple Inc.',
    market: 'US',
    quantityDeltaScaled: toScaledQty('100'),
    unitPriceScaled: toScaledPrice('240.00'),
    grossAmountMinor: 8362517, // $83,625.17 canary
    feeMinor: 1250,
    taxMinor: 0,
    netCashDeltaMinor: -8363767,
    baseAmountMinor: 8362517,
    currency: 'USD',
    source: 'manual',
    note: 'Core position build',
    tags: ['core'],
    reversesEventId: null,
    isReversed: false,
    canReverse: true,
    createdAt: '2026-12-10T10:00:00Z'
  }
}

function makeNonEditableSplitActivity(): LedgerActivityItem {
  return {
    ...makeEditableActivity(),
    eventId: 'evt-v194-split',
    eventType: 'SPLIT',
    grossAmountMinor: 0,
    netCashDeltaMinor: null,
    baseAmountMinor: 0,
    note: '2-for-1 split'
  }
}

function makeReversedActivity(): LedgerActivityItem {
  return {
    ...makeEditableActivity(),
    eventId: 'evt-v194-reversed',
    isReversed: true,
    canReverse: false
  }
}

function makeActivitiesResult(): ListLedgerActivitiesResult {
  return {
    items: [makeEditableActivity(), makeNonEditableSplitActivity(), makeReversedActivity()],
    totalCount: 3,
    allTags: ['core'],
    limit: 50,
    offset: 0
  }
}

function findElementByTestId(
  node: React.ReactNode,
  testId: string
): React.ReactElement<Record<string, unknown>> | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElementByTestId(child, testId)
      if (found) return found
    }
    return null
  }
  if (React.isValidElement(node)) {
    const props = node.props as Record<string, unknown>
    if (props['data-testid'] === testId) {
      return node as React.ReactElement<Record<string, unknown>>
    }
    if (props.children !== undefined) {
      return findElementByTestId(props.children as React.ReactNode, testId)
    }
  }
  return null
}

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
})

describe('Gildstep v1.9.4 AI Drawer, Clean Settings MCP, Inline Activity Edit & Undo Toast UI', () => {
  for (const locale of ['en', 'zh-CN'] as const) {
    it(`1. AiCopilotDrawer renders unified Send CTA, paste-image OCR button, and 3 empty-thread starter cards (${locale})`, () => {
      setLocale(locale)
      applyStoreState({
        activeView: 'overview',
        aiDrawerOpen: true,
        settings: DEFAULT_APP_SETTINGS,
        agentConfig: makeAgentConfigFixture(),
        agentConfigLoaded: true,
        mcpSettings: makeMcpSettingsFixture(),
        mcpStatus: makeMcpStatusFixture(),
        copilotThreads: [],
        activeCopilotThreadId: null,
        copilotMessages: [],
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const html = renderToStaticMarkup(React.createElement(AiCopilotDrawer))
      expect(html).toContain('data-testid="ai-copilot-drawer"')
      expect(html).toContain('data-testid="ai-drawer-send-btn"')
      expect(html).toContain('data-testid="ai-drawer-run-brief-btn"')
      expect(html).toContain('data-testid="ai-drawer-paste-image-btn"')
      expect(html).toContain('data-testid="ai-drawer-image-file-input"')
      expect(html).toContain('data-testid="ai-starter-card-trade"')
      expect(html).toContain('data-testid="ai-starter-card-holdings"')
      expect(html).toContain('data-testid="ai-starter-card-screenshot"')

      // Unified Send CTA text (never "生成简报" on primary send button)
      const sendMatch = html.match(/data-testid="ai-drawer-send-btn"[^>]*>([\s\S]*?)<\/button>/)
      expect(sendMatch).not.toBeNull()
      const sendLabel = sendMatch ? sendMatch[1].replace(/<[^>]+>/g, '').trim() : ''
      expect(sendLabel).toBe(locale === 'zh-CN' ? '发送' : 'Send')

      expect(html).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(html).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(html).not.toMatch(HAN_RE)
      }
    })

    it(`2. V5SettingsSections renders collapsible mcp-dev-advanced-toggle and accurate 38/64 tool count with zero stale 21 (${locale})`, () => {
      setLocale(locale)
      applyStoreState({
        settings: DEFAULT_APP_SETTINGS,
        agentConfig: makeAgentConfigFixture(),
        mcpSettings: makeMcpSettingsFixture({ accessMode: 'privacy_ratio_only' }),
        mcpStatus: makeMcpStatusFixture({ accessMode: 'privacy_ratio_only' }),
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const collapsedHtml = renderToStaticMarkup(
        React.createElement(V5SettingsSections, {
          sections: ['mcp'],
          initialMcpDevOpen: false
        })
      )
      expect(collapsedHtml).toContain('data-testid="mcp-dev-advanced-toggle"')
      expect(collapsedHtml).toContain('aria-expanded="false"')
      expect(collapsedHtml).toContain('38')
      expect(collapsedHtml).toContain('64')
      expect(collapsedHtml).not.toContain('mcp-stdio-bridge.mjs')
      expect(collapsedHtml).not.toMatch(/\b21\b/)

      const expandedHtml = renderToStaticMarkup(
        React.createElement(V5SettingsSections, {
          sections: ['mcp'],
          initialMcpDevOpen: true
        })
      )
      expect(expandedHtml).toContain('data-testid="mcp-dev-advanced-toggle"')
      expect(expandedHtml).toContain('aria-expanded="true"')
      expect(expandedHtml).toContain('mcp-stdio-bridge.mjs')
      expect(expandedHtml).toContain('38')
      expect(expandedHtml).toContain('64')
      expect(expandedHtml).not.toMatch(/\b21\b/)
      expect(expandedHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(expandedHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(expandedHtml).not.toMatch(HAN_RE)
      }

      // Full-control mode also reflects accurate 38 / 64 counts
      applyStoreState({
        mcpSettings: makeMcpSettingsFixture({ accessMode: 'full_control' }),
        mcpStatus: makeMcpStatusFixture({ accessMode: 'full_control' })
      })
      const fullControlHtml = renderToStaticMarkup(
        React.createElement(V5SettingsSections, {
          sections: ['mcp'],
          initialMcpDevOpen: true
        })
      )
      expect(fullControlHtml).toContain('38')
      expect(fullControlHtml).toContain('64')
      expect(fullControlHtml).not.toMatch(/\b21\b/)
    })

    it(`3. ActivitiesExplorerPanel renders inline edit button on editable rows and activity-edit-dialog with audit note and privacy masking (${locale})`, () => {
      setLocale(locale)
      const editable = makeEditableActivity()
      applyStoreState({
        accounts: [makeAccount()],
        ledgerActivities: makeActivitiesResult(),
        loadingActivities: false,
        security: { ...UNLOCKED_SEC, privacyBlur: false }
      })

      const listHtml = renderToStaticMarkup(React.createElement(ActivitiesExplorerPanel))
      expect(listHtml).toContain('data-testid="activity-edit-btn-evt-v194-buy"')
      expect(listHtml).not.toContain('data-testid="activity-edit-btn-evt-v194-split"')
      expect(listHtml).not.toContain('data-testid="activity-edit-btn-evt-v194-reversed"')

      const dialogHtml = renderToStaticMarkup(
        React.createElement<ActivitiesExplorerPanelProps>(ActivitiesExplorerPanel, {
          initialEditTarget: editable
        })
      )
      expect(dialogHtml).toContain('data-testid="activity-edit-dialog"')
      expect(dialogHtml).toContain('data-testid="activity-edit-date-input"')
      expect(dialogHtml).toContain('data-testid="activity-edit-note-input"')
      expect(dialogHtml).toContain('data-testid="activity-edit-audit-note"')
      expect(dialogHtml).toContain('data-testid="activity-edit-save-btn"')
      expect(dialogHtml).toContain('83625.17')
      expect(dialogHtml).not.toMatch(UNRESOLVED_SLOT_RE)
      expect(dialogHtml).not.toMatch(EMOJI_RE)
      if (locale === 'en') {
        expect(dialogHtml).not.toMatch(HAN_RE)
      }

      // Privacy blur ON: masks input fields and hides canary in dialog
      applyStoreState({
        security: { ...UNLOCKED_SEC, privacyBlur: true }
      })
      const maskedDialogHtml = renderToStaticMarkup(
        React.createElement<ActivitiesExplorerPanelProps>(ActivitiesExplorerPanel, {
          initialEditTarget: editable
        })
      )
      expect(maskedDialogHtml).toContain('data-testid="activity-edit-dialog"')
      expect(maskedDialogHtml).toContain('type="password"')
      expect(maskedDialogHtml).not.toContain('83,625.17')
    })
  }

  it('4. ToastStack renders Undo button (toast-action-btn), invokes onAction, and dismisses the toast', () => {
    setLocale('en')
    const onUndo = vi.fn()

    useAppStore.getState().pushToast({
      tone: 'ok',
      title: 'Activity updated',
      description: '100% double-entry audit trail preserved.',
      actionLabel: 'Undo',
      onAction: onUndo
    })
    // Mirror live store toasts into Zustand's SSR server snapshot
    applyStoreState({ toasts: useAppStore.getState().toasts })

    const html = renderToStaticMarkup(React.createElement(ToastStack))
    expect(html).toContain('data-testid="toast-action-btn"')
    expect(html).toContain('Undo')
    expect(html).not.toMatch(HAN_RE)
    expect(html).not.toMatch(EMOJI_RE)

    let capturedElement: React.ReactElement | null = null
    function CaptureHost() {
      capturedElement = ToastStack()
      return capturedElement
    }
    renderToStaticMarkup(React.createElement(CaptureHost))

    const actionBtn = findElementByTestId(capturedElement, 'toast-action-btn')
    expect(actionBtn).not.toBeNull()
    expect(typeof actionBtn?.props.onClick).toBe('function')

    ;(actionBtn?.props.onClick as () => void)()
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().toasts).toHaveLength(0)
  })
})
