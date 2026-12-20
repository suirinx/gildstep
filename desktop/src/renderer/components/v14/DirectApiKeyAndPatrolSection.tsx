import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  KeyRound,
  Play,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  Trash2,
  Wifi
} from 'lucide-react'
import type { AgentApiKeyProtocol, AgentDataSharingMode } from '@shared/types/domain'
import type {
  AiWeeklyBriefV1,
  WeeklyPatrolScheduleIpcConfig
} from '@shared/types/v14Contracts'
import { useAppStore, type NavViewId } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { MaskedValue } from '../common/MaskedValue'

interface EndpointPresetDef {
  id: string
  labelKey: string
  protocol: AgentApiKeyProtocol
  baseUrl: string
  defaultModel: string
}

const ENDPOINT_PRESETS: readonly EndpointPresetDef[] = [
  {
    id: 'openai',
    labelKey: 'ai.presetOpenAi',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini'
  },
  {
    id: 'deepseek',
    labelKey: 'ai.presetDeepSeek',
    protocol: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat'
  },
  {
    id: 'openrouter',
    labelKey: 'ai.presetOpenRouter',
    protocol: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4.1-mini'
  },
  {
    id: 'anthropic',
    labelKey: 'ai.presetAnthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'sonnet-latest'
  },
  {
    id: 'gemini',
    labelKey: 'ai.presetGemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash'
  },
  {
    id: 'custom',
    labelKey: 'ai.presetCustom',
    protocol: 'openai_compatible',
    baseUrl: '',
    defaultModel: ''
  }
] as const

const DAY_KEYS = [
  'ai.daySun',
  'ai.dayMon',
  'ai.dayTue',
  'ai.dayWed',
  'ai.dayThu',
  'ai.dayFri',
  'ai.daySat'
] as const

function severityTone(sev: 'ok' | 'info' | 'warn' | 'danger'): BadgeTone {
  if (sev === 'ok') return 'ok'
  if (sev === 'warn') return 'warn'
  if (sev === 'danger') return 'danger'
  return 'accent'
}

function mapTargetView(view: AiWeeklyBriefV1['actionItems'][number]['targetView']): NavViewId {
  switch (view) {
    case 'analytics':
    case 'income':
      return 'returns'
    case 'holdings':
      return 'holdings'
    case 'rebalance':
      return 'rebalance'
    case 'alerts':
      return 'alerts'
    case 'settings':
      return 'settings'
    case 'overview':
    default:
      return 'overview'
  }
}

export interface DirectApiKeyAndPatrolSectionProps {
  compact?: boolean
}

export function DirectApiKeyAndPatrolSection({ compact = false }: DirectApiKeyAndPatrolSectionProps) {
  const { t } = useTranslation('v14')
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const updateAgentConfig = useAppStore((s) => s.updateAgentConfig)
  const loadAgentWorkbenchData = useAppStore((s) => s.loadAgentWorkbenchData)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const pushToast = useAppStore((s) => s.pushToast)

  // Direct API Key form state (secret never hydrated from backend)
  const [protocol, setProtocol] = useState<AgentApiKeyProtocol>(
    agentConfig?.apiKeyProtocol ?? 'openai_compatible'
  )
  const [baseUrl, setBaseUrl] = useState(
    agentConfig?.apiKeyBaseUrl ?? 'https://api.openai.com/v1'
  )
  const [model, setModel] = useState(agentConfig?.apiKeyModel ?? 'gpt-4.1-mini')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [hasStoredKey, setHasStoredKey] = useState(Boolean(agentConfig?.hasStoredApiKey))
  const [dataSharingMode, setDataSharingMode] = useState<AgentDataSharingMode>(
    agentConfig?.dataSharingMode ?? (agentConfig?.privacyMode === 'full_amounts' ? 'full' : 'redacted')
  )
  const [savingKey, setSavingKey] = useState(false)
  const [testingKey, setTestingKey] = useState(false)
  const [clearingKey, setClearingKey] = useState(false)
  const [savingSharing, setSavingSharing] = useState(false)

  // Patrol & Weekly Brief state
  const [schedule, setSchedule] = useState<WeeklyPatrolScheduleIpcConfig | null>(null)
  const [briefs, setBriefs] = useState<AiWeeklyBriefV1[]>([])
  const [selectedBriefId, setSelectedBriefId] = useState<string | null>(null)
  const [runningPatrol, setRunningPatrol] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)

  useEffect(() => {
    if (!agentConfig) return
    if (agentConfig.apiKeyProtocol) setProtocol(agentConfig.apiKeyProtocol)
    if (agentConfig.apiKeyBaseUrl) setBaseUrl(agentConfig.apiKeyBaseUrl)
    if (agentConfig.apiKeyModel !== undefined && agentConfig.apiKeyModel !== null) {
      setModel(agentConfig.apiKeyModel)
    }
    setHasStoredKey(Boolean(agentConfig.hasStoredApiKey))
    if (agentConfig.dataSharingMode) {
      setDataSharingMode(agentConfig.dataSharingMode)
    }
  }, [agentConfig])

  const loadPatrolData = useCallback(async () => {
    const api = window.folioApi
    if (!api) return
    try {
      if (typeof api.getPatrolSchedule === 'function') {
        const schedRes = await api.getPatrolSchedule()
        if (schedRes.ok) setSchedule(schedRes.data)
      }
      if (typeof api.listWeeklyBriefs === 'function') {
        const listRes = await api.listWeeklyBriefs()
        if (listRes.ok) {
          setBriefs(listRes.data)
          if (listRes.data.length > 0) {
            setSelectedBriefId((prev) => prev ?? listRes.data[0].briefId)
          }
        }
      }
    } catch {
      // Non-fatal in headless tests
    }
  }, [])

  useEffect(() => {
    void loadPatrolData()
  }, [loadPatrolData])

  const applyPreset = (preset: EndpointPresetDef) => {
    setProtocol(preset.protocol)
    if (preset.baseUrl) setBaseUrl(preset.baseUrl)
    if (preset.defaultModel) setModel(preset.defaultModel)
  }

  const handleSaveApiKey = async () => {
    const api = window.folioApi
    if (!api || typeof api.saveDirectApiKeyConfig !== 'function' || savingKey) return
    setSavingKey(true)
    try {
      const res = await api.saveDirectApiKeyConfig({
        protocol,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
        dataSharingMode,
        setAsPreferred: true
      })
      if (res.ok) {
        setApiKeyDraft('')
        setHasStoredKey(Boolean(res.data.hasStoredApiKey))
        if (res.data.dataSharingMode) setDataSharingMode(res.data.dataSharingMode)
        pushToast({ tone: 'ok', title: t('ai.keySavedToast') })
        void loadAgentWorkbenchData()
      } else {
        pushToast({ tone: 'danger', title: t('ai.keyTestFail'), description: res.message })
      }
    } finally {
      setSavingKey(false)
    }
  }

  const handleTestApiKey = async () => {
    const api = window.folioApi
    if (!api || typeof api.testDirectApiKeyConnection !== 'function' || testingKey) return
    setTestingKey(true)
    try {
      const res = await api.testDirectApiKeyConnection()
      if (res.ok && res.data.ok) {
        pushToast({
          tone: 'ok',
          title: t('ai.keyTestPass', { latency: res.data.latencyMs })
        })
      } else {
        pushToast({
          tone: 'danger',
          title: t('ai.keyTestFail'),
          description: res.ok ? res.data.message : res.message
        })
      }
    } finally {
      setTestingKey(false)
    }
  }

  const handleClearApiKey = async () => {
    const api = window.folioApi
    if (!api || typeof api.clearDirectApiKey !== 'function' || clearingKey) return
    setClearingKey(true)
    try {
      const res = await api.clearDirectApiKey()
      if (res.ok) {
        setApiKeyDraft('')
        setHasStoredKey(false)
        pushToast({ tone: 'ok', title: t('ai.keyClearedToast') })
        void loadAgentWorkbenchData()
      } else {
        pushToast({
          tone: 'danger',
          title: t('ai.keyClearFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('ai.keyClearFailedToast') })
    } finally {
      setClearingKey(false)
    }
  }

  const handleChangeDataSharingMode = async (nextMode: AgentDataSharingMode) => {
    if (savingSharing || nextMode === dataSharingMode) return
    const previousMode = dataSharingMode
    setSavingSharing(true)
    setDataSharingMode(nextMode)
    try {
      const res = await updateAgentConfig({
        dataSharingMode: nextMode,
        includeAmounts: nextMode === 'full',
        privacyMode: nextMode === 'full' ? 'full_amounts' : 'privacy_ratio_only'
      })
      if (res && res.ok) {
        pushToast({ tone: 'ok', title: t('ai.dataSharingSavedToast') })
      } else {
        setDataSharingMode(previousMode)
        pushToast({
          tone: 'danger',
          title: t('ai.dataSharingFailedToast'),
          description: res && !res.ok ? res.message : undefined
        })
      }
    } catch {
      setDataSharingMode(previousMode)
      pushToast({ tone: 'danger', title: t('ai.dataSharingFailedToast') })
    } finally {
      setSavingSharing(false)
    }
  }

  const handleUpdateSchedule = async (patch: {
    enabled?: boolean
    dayOfWeek?: number
    hourLocal?: number
  }) => {
    const api = window.folioApi
    if (!api || typeof api.updatePatrolSchedule !== 'function' || savingSchedule) return
    setSavingSchedule(true)
    try {
      const res = await api.updatePatrolSchedule(patch)
      if (res.ok) {
        setSchedule(res.data)
        pushToast({ tone: 'ok', title: t('ai.patrolScheduleSaved') })
      } else {
        pushToast({
          tone: 'danger',
          title: t('ai.patrolScheduleFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('ai.patrolScheduleFailedToast') })
    } finally {
      setSavingSchedule(false)
    }
  }

  const handleRunPatrolNow = async () => {
    const api = window.folioApi
    if (!api || typeof api.runWeeklyPatrolNow !== 'function' || runningPatrol) return
    setRunningPatrol(true)
    try {
      const res = await api.runWeeklyPatrolNow({ locale, emitToSync: true })
      if (res.ok) {
        const created = res.data.brief
        setBriefs((prev) => [created, ...prev.filter((b) => b.briefId !== created.briefId)])
        setSelectedBriefId(created.briefId)
        pushToast({ tone: 'ok', title: t('ai.patrolRunSuccess') })
      } else {
        pushToast({
          tone: 'danger',
          title: t('ai.patrolRunFailedToast'),
          description: res.message || undefined
        })
      }
    } catch {
      pushToast({ tone: 'danger', title: t('ai.patrolRunFailedToast') })
    } finally {
      setRunningPatrol(false)
    }
  }

  const activeBrief =
    briefs.find((b) => b.briefId === selectedBriefId) ?? (briefs.length > 0 ? briefs[0] : null)

  return (
    <div
      data-testid="v14-ai-steward-depth-section"
      className={compact ? 'flex flex-col gap-3' : 'flex flex-col gap-4'}
    >
      {/* 1. Direct API Key Configuration */}
      <section
        data-testid="v14-direct-apikey-card"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <KeyRound size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('ai.directKeyTitle')}
              </h3>
              <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('ai.directKeySubtitle')}
              </p>
            </div>
          </div>
          <Badge tone={hasStoredKey ? 'ok' : 'neutral'}>
            {hasStoredKey ? t('ai.keyStoredBadge') : t('ai.keyEmptyBadge')}
          </Badge>
        </div>

        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11.5px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('ai.presetLabel')}:
            </span>
            {ENDPOINT_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                data-testid={`v14-apikey-preset-${preset.id}`}
                onClick={() => applyPreset(preset)}
                className="fv-btn !h-6 !px-2 !text-[11px]"
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('ai.protocolLabel')}</span>
              <select
                data-testid="v14-apikey-protocol-select"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as AgentApiKeyProtocol)}
                className="fv-select !h-8 !text-[12px]"
              >
                <option value="openai_compatible">{t('ai.protocolOpenAi')}</option>
                <option value="anthropic">{t('ai.protocolAnthropic')}</option>
                <option value="gemini">{t('ai.protocolGemini')}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('ai.baseUrlLabel')}</span>
              <input
                type="url"
                data-testid="v14-apikey-baseurl-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>

            <label className="flex flex-col gap-1 text-[11.5px]">
              <span style={{ color: 'var(--ink-secondary)' }}>{t('ai.modelLabel')}</span>
              <input
                type="text"
                data-testid="v14-apikey-model-input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="gpt-4.1-mini"
                className="fv-input !h-8 !text-[12px]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1 text-[11.5px]">
            <span style={{ color: 'var(--ink-secondary)' }}>{t('ai.apiKeyLabel')}</span>
            <input
              type="password"
              autoComplete="off"
              data-testid="v14-apikey-secret-input"
              value={apiKeyDraft}
              onChange={(e) => setApiKeyDraft(e.target.value)}
              placeholder={hasStoredKey ? t('ai.apiKeyPlaceholderSaved') : t('ai.apiKeyPlaceholderNew')}
              className="fv-input !h-8 !text-[12px]"
            />
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {hasStoredKey ? (
              <button
                type="button"
                data-testid="v14-apikey-clear-btn"
                disabled={clearingKey}
                onClick={() => void handleClearApiKey()}
                className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
              >
                <Trash2 size={12} strokeWidth={1.85} />
                <span>{t('ai.clearKeyBtn')}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="v14-apikey-test-btn"
              disabled={testingKey || !hasStoredKey}
              onClick={() => void handleTestApiKey()}
              className="fv-btn !h-7 !px-2.5 !text-[11.5px]"
            >
              <Wifi size={12} strokeWidth={1.85} />
              <span>{testingKey ? t('ai.testingKey') : t('ai.testKeyBtn')}</span>
            </button>
            <button
              type="button"
              data-testid="v14-apikey-save-btn"
              disabled={savingKey}
              onClick={() => void handleSaveApiKey()}
              className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
            >
              <CheckCircle2 size={12} strokeWidth={1.9} />
              <span>{t('ai.saveKeyBtn')}</span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. Data Sharing Mode Switch */}
      <section
        data-testid="v14-ai-data-sharing-card"
        className="fv-panel p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('ai.dataSharingTitle')}
            </h3>
            <p className="m-0 mt-0.5 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('ai.dataSharingDesc')}
            </p>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <button
            type="button"
            data-testid="v14-data-sharing-full-btn"
            aria-pressed={dataSharingMode === 'full'}
            disabled={savingSharing}
            onClick={() => void handleChangeDataSharingMode('full')}
            className="flex flex-col items-start gap-1 rounded-[8px] border p-3 text-left transition-colors"
            style={{
              backgroundColor: dataSharingMode === 'full' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
              borderColor: dataSharingMode === 'full' ? 'var(--accent)' : 'var(--border-hairline)'
            }}
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <ShieldCheck size={14} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
              <span>{t('ai.modeFull')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {t('ai.modeFullHint')}
            </p>
          </button>

          <button
            type="button"
            data-testid="v14-data-sharing-redacted-btn"
            aria-pressed={dataSharingMode === 'redacted'}
            disabled={savingSharing}
            onClick={() => void handleChangeDataSharingMode('redacted')}
            className="flex flex-col items-start gap-1 rounded-[8px] border p-3 text-left transition-colors"
            style={{
              backgroundColor: dataSharingMode === 'redacted' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
              borderColor: dataSharingMode === 'redacted' ? 'var(--accent)' : 'var(--border-hairline)'
            }}
          >
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              <ShieldOff size={14} strokeWidth={1.9} style={{ color: 'var(--status-ok)' }} />
              <span>{t('ai.modeRedacted')}</span>
            </div>
            <p className="m-0 text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {t('ai.modeRedactedHint')}
            </p>
          </button>
        </div>
      </section>

      {/* 3. Proactive Patrol & Weekly Brief Reader */}
      <section
        data-testid="v14-weekly-patrol-card"
        className="fv-panel overflow-hidden"
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
        >
          <div className="flex items-center gap-2">
            <CalendarClock size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <div>
              <h3 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('ai.patrolTitle')}
              </h3>
              <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {t('ai.patrolSubtitle')}
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="v14-run-patrol-now-btn"
            disabled={runningPatrol}
            onClick={() => void handleRunPatrolNow()}
            className="fv-btn fv-btn-primary !h-7 !px-3 !text-[11.5px]"
          >
            {runningPatrol ? (
              <RefreshCw size={12} strokeWidth={1.9} className="fv-spin" />
            ) : (
              <Play size={12} strokeWidth={1.9} />
            )}
            <span>{runningPatrol ? t('ai.patrolRunning') : t('ai.patrolRunNowBtn')}</span>
          </button>
        </div>

        <div className="space-y-3 p-4">
          {/* Schedule controls */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-3 py-2.5 text-[12px]"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
          >
            <label className="inline-flex cursor-pointer items-center gap-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
              <input
                type="checkbox"
                data-testid="v14-patrol-enable-toggle"
                disabled={savingSchedule}
                checked={Boolean(schedule?.enabled)}
                onChange={(e) => void handleUpdateSchedule({ enabled: e.target.checked })}
              />
              <span>{t('ai.patrolEnableLabel')}</span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label={t('ai.patrolDayLabel')}
                disabled={savingSchedule}
                value={schedule?.dayOfWeek ?? 0}
                onChange={(e) => void handleUpdateSchedule({ dayOfWeek: Number(e.target.value) })}
                className="fv-select !h-7 !text-[11.5px]"
              >
                {DAY_KEYS.map((dk, idx) => (
                  <option key={dk} value={idx}>
                    {t(dk)}
                  </option>
                ))}
              </select>

              <select
                aria-label={t('ai.patrolHourLabel')}
                disabled={savingSchedule}
                value={schedule?.hourLocal ?? 9}
                onChange={(e) => void handleUpdateSchedule({ hourLocal: Number(e.target.value) })}
                className="fv-select !h-7 !text-[11.5px]"
              >
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00
                  </option>
                ))}
              </select>
            </div>
          </div>

          {briefs.length > 0 && activeBrief ? (
            <div className="space-y-3">
              {briefs.length > 1 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
                    {t('ai.patrolHistoryLabel', { count: briefs.length })}
                  </span>
                  <select
                    value={activeBrief.briefId}
                    onChange={(e) => setSelectedBriefId(e.target.value)}
                    className="fv-select !h-7 !text-[11.5px]"
                  >
                    {briefs.map((b) => (
                      <option key={b.briefId} value={b.briefId}>
                        {b.periodLabel} ({b.sourceDevice})
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {/* Brief Reader Card (strictly plain text, zero raw HTML) */}
              <article
                data-testid="v14-weekly-brief-reader"
                className="space-y-3 rounded-[8px] border p-3.5"
                style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                    <MaskedValue value={activeBrief.headline} />
                  </span>
                  <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    {activeBrief.periodLabel} · {activeBrief.sourceDevice}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-[6px] border px-2.5 py-2 text-center" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.patrolMetricAudit')}</div>
                    <div className="font-mono text-[14px] font-semibold">{activeBrief.auditIssueCount}</div>
                  </div>
                  <div className="rounded-[6px] border px-2.5 py-2 text-center" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.patrolMetricDrift')}</div>
                    <div className="font-mono text-[14px] font-semibold">
                      {(activeBrief.rebalanceDriftMaxBps / 100).toFixed(2)}%
                    </div>
                  </div>
                  <div className="rounded-[6px] border px-2.5 py-2 text-center" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}>
                    <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>{t('ai.patrolMetricEarnings')}</div>
                    <div className="font-mono text-[14px] font-semibold">{activeBrief.upcomingEarningsCount}</div>
                  </div>
                </div>

                {activeBrief.highlights.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                      {t('ai.patrolHighlightsTitle')}
                    </div>
                    {activeBrief.highlights.map((h, idx) => (
                      <div
                        key={`${h.category}-${idx}`}
                        className="rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge tone={severityTone(h.severity)}>{h.category}</Badge>
                          <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {privacyBlur ? '••••••' : h.title}
                          </span>
                        </div>
                        <p className="m-0 mt-1 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                          {privacyBlur ? '••••••' : h.detail}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : null}

                {activeBrief.actionItems.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                      {t('ai.patrolActionsTitle')}
                    </div>
                    {activeBrief.actionItems.map((act) => (
                      <div
                        key={act.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
                        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                            {privacyBlur ? '••••••' : act.title}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {privacyBlur ? '••••••' : act.rationale}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveView(mapTargetView(act.targetView))}
                          className="fv-btn !h-6 !px-2 !text-[11px]"
                        >
                          <span>{t('ai.patrolOpenViewBtn')}</span>
                          <ArrowRight size={11} strokeWidth={2} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  {activeBrief.disclaimer}
                </div>
              </article>
            </div>
          ) : (
            <div
              className="rounded-[8px] border border-dashed px-3.5 py-4 text-center text-[12px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--ink-muted)' }}
            >
              {t('ai.patrolEmpty')}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
