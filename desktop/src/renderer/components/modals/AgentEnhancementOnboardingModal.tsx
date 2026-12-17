import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ShieldCheck, Sparkles } from 'lucide-react'
import type { AgentFeatureToggleKey, AgentFeatureToggleMap } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge, type BadgeTone } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export type AgentPrivacyTier = 'public_only' | 'ratio_only' | 'local_amounts'

export interface AgentFeatureToggleMeta {
  key: AgentFeatureToggleKey
  privacyTier: AgentPrivacyTier
  titleKey: string
  descKey: string
  defaultCheckedInOnboarding: boolean
}

/**
 * Exact 9-item EXE Agent feature metadata:
 * - 6 low-risk features pre-checked during 1-time onboarding
 * - 3 amount-sensitive features UNCHECKED by default AND manually checkable
 */
export const AGENT_FEATURE_TOGGLE_META: readonly AgentFeatureToggleMeta[] = [
  {
    key: 'newsDigestAndTranslate',
    privacyTier: 'public_only',
    titleKey: 'r7.agentEnhancements.toggles.newsDigestAndTranslateTitle',
    descKey: 'r7.agentEnhancements.toggles.newsDigestAndTranslateDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'disclosuresSynthesis',
    privacyTier: 'public_only',
    titleKey: 'r7.agentEnhancements.toggles.disclosuresSynthesisTitle',
    descKey: 'r7.agentEnhancements.toggles.disclosuresSynthesisDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'top50EarningsBrief',
    privacyTier: 'public_only',
    titleKey: 'r7.agentEnhancements.toggles.top50EarningsBriefTitle',
    descKey: 'r7.agentEnhancements.toggles.top50EarningsBriefDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'rebalanceAndXrayCoach',
    privacyTier: 'ratio_only',
    titleKey: 'r7.agentEnhancements.toggles.rebalanceAndXrayCoachTitle',
    descKey: 'r7.agentEnhancements.toggles.rebalanceAndXrayCoachDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'customStrategyDslGenerator',
    privacyTier: 'public_only',
    titleKey: 'r7.agentEnhancements.toggles.customStrategyDslGeneratorTitle',
    descKey: 'r7.agentEnhancements.toggles.customStrategyDslGeneratorDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'dossierAndDecisionWorkbench',
    privacyTier: 'ratio_only',
    titleKey: 'r7.agentEnhancements.toggles.dossierAndDecisionWorkbenchTitle',
    descKey: 'r7.agentEnhancements.toggles.dossierAndDecisionWorkbenchDesc',
    defaultCheckedInOnboarding: true
  },
  {
    key: 'nlBookkeepingAndStatementFallback',
    privacyTier: 'local_amounts',
    titleKey: 'r7.agentEnhancements.toggles.nlBookkeepingAndStatementFallbackTitle',
    descKey: 'r7.agentEnhancements.toggles.nlBookkeepingAndStatementFallbackDesc',
    defaultCheckedInOnboarding: false
  },
  {
    key: 'dataHealthRootCauseDiagnosis',
    privacyTier: 'local_amounts',
    titleKey: 'r7.agentEnhancements.toggles.dataHealthRootCauseDiagnosisTitle',
    descKey: 'r7.agentEnhancements.toggles.dataHealthRootCauseDiagnosisDesc',
    defaultCheckedInOnboarding: false
  },
  {
    key: 'morningBriefSynthesis',
    privacyTier: 'local_amounts',
    titleKey: 'r7.agentEnhancements.toggles.morningBriefSynthesisTitle',
    descKey: 'r7.agentEnhancements.toggles.morningBriefSynthesisDesc',
    defaultCheckedInOnboarding: false
  }
] as const

export const DEFAULT_ONBOARDING_CHECKED_TOGGLES: Readonly<AgentFeatureToggleMap> = {
  newsDigestAndTranslate: true,
  disclosuresSynthesis: true,
  top50EarningsBrief: true,
  rebalanceAndXrayCoach: true,
  customStrategyDslGenerator: true,
  dossierAndDecisionWorkbench: true,
  nlBookkeepingAndStatementFallback: false,
  dataHealthRootCauseDiagnosis: false,
  morningBriefSynthesis: false
}

export function privacyTierBadgeInfo(tier: AgentPrivacyTier): {
  tone: BadgeTone
  labelKey: string
} {
  switch (tier) {
    case 'public_only':
      return { tone: 'ok', labelKey: 'r7.agentEnhancements.tierPublicOnly' }
    case 'ratio_only':
      return { tone: 'accent', labelKey: 'r7.agentEnhancements.tierRatioOnly' }
    case 'local_amounts':
      return { tone: 'warn', labelKey: 'r7.agentEnhancements.tierLocalAmounts' }
  }
}

export interface AgentEnhancementOnboardingModalProps {
  /** Optional explicit open override for deterministic unit/SSR testing */
  open?: boolean
  onClose?: () => void
}

export function AgentEnhancementOnboardingModal({
  open: openProp,
  onClose
}: AgentEnhancementOnboardingModalProps) {
  const { t } = useTranslation('v1')
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const agentFeatureConfigLoaded = useAppStore((s) => s.agentFeatureConfigLoaded)
  const detectedAgentProviders = useAppStore((s) => s.detectedAgentProviders)
  const agentConfig = useAppStore((s) => s.agentConfig)
  const setAgentFeatureConfig = useAppStore((s) => s.setAgentFeatureConfig)
  const markAgentOnboardingPrompted = useAppStore((s) => s.markAgentOnboardingPrompted)
  const pushToast = useAppStore((s) => s.pushToast)

  const [enhancementsEnabled, setEnhancementsEnabled] = useState(true)
  const [toggles, setToggles] = useState<AgentFeatureToggleMap>(() => ({
    ...DEFAULT_ONBOARDING_CHECKED_TOGGLES
  }))
  const [saving, setSaving] = useState(false)
  const [dismissedLocal, setDismissedLocal] = useState(false)

  const hasConnectedAgent = Boolean(
    detectedAgentProviders.some((p) => p.available) ||
      (agentConfig &&
        (agentConfig.preferredProvider === 'ollama' ||
          agentConfig.customCliConfigured ||
          agentConfig.preferredProvider !== 'manual_paste'))
  )

  const autoOpen =
    !dismissedLocal &&
    agentFeatureConfigLoaded &&
    !agentFeatureConfig.onboardingPrompted &&
    hasConnectedAgent

  const isOpen = openProp ?? autoOpen

  useEffect(() => {
    if (!isOpen) return
    setEnhancementsEnabled(true)
    setToggles({ ...DEFAULT_ONBOARDING_CHECKED_TOGGLES })
  }, [isOpen])

  const handleToggleItem = (key: AgentFeatureToggleKey) => {
    setToggles((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const handleSkip = async () => {
    if (saving) return
    setSaving(true)
    try {
      await markAgentOnboardingPrompted()
      setDismissedLocal(true)
      onClose?.()
    } finally {
      setSaving(false)
    }
  }

  const handleConfirm = async () => {
    if (saving) return
    setSaving(true)
    try {
      const res = await setAgentFeatureConfig({
        enhancementsEnabled,
        onboardingPrompted: true,
        toggles
      })
      if (res && res.ok) {
        pushToast({ tone: 'ok', title: t('r7.agentEnhancements.savedToast') })
      }
      setDismissedLocal(true)
      onClose?.()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={isOpen}
      onClose={() => void handleSkip()}
      title={t('r7.agentEnhancements.onboardingTitle')}
      description={t('r7.agentEnhancements.onboardingSubtitle')}
      widthClass="max-w-[640px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            data-testid="agent-onboarding-skip-btn"
            disabled={saving}
            onClick={() => void handleSkip()}
            className="fv-btn"
          >
            {t('r7.agentEnhancements.skipBtn')}
          </button>
          <button
            type="button"
            data-testid="agent-onboarding-confirm-btn"
            disabled={saving}
            onClick={() => void handleConfirm()}
            className="fv-btn fv-btn-primary"
          >
            <Sparkles size={13} strokeWidth={1.9} />
            <span>{t('r7.agentEnhancements.confirmBtn')}</span>
          </button>
        </div>
      }
    >
      <div data-testid="agent-enhancement-onboarding-modal" className="flex flex-col gap-3">
        <div
          className="flex items-start gap-2 rounded-[8px] border px-3 py-2 text-[11.5px]"
          style={{
            backgroundColor: 'var(--accent-soft)',
            borderColor: 'var(--accent-border)',
            color: 'var(--ink-primary)'
          }}
        >
          <ShieldCheck size={14} strokeWidth={1.9} className="mt-0.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span>{t('r7.agentEnhancements.oneTimeNote')}</span>
        </div>

        {/* Master Switch */}
        <label
          className="flex cursor-pointer items-center justify-between gap-3 rounded-[8px] border px-3.5 py-2.5"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <div>
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r7.agentEnhancements.masterLabel')}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r7.agentEnhancements.masterDesc')}
            </div>
          </div>
          <input
            type="checkbox"
            data-testid="agent-onboarding-master-toggle"
            checked={enhancementsEnabled}
            onChange={(e) => setEnhancementsEnabled(e.target.checked)}
          />
        </label>

        {/* 9 Granular Per-Feature Checkboxes */}
        <div className="grid max-h-[46vh] grid-cols-1 gap-1.5 overflow-y-auto pr-1">
          {AGENT_FEATURE_TOGGLE_META.map((meta) => {
            const tier = privacyTierBadgeInfo(meta.privacyTier)
            const checked = toggles[meta.key]
            return (
              <label
                key={meta.key}
                data-testid={`agent-onboarding-row-${meta.key}`}
                data-privacy-tier={meta.privacyTier}
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: checked && enhancementsEnabled ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                  borderColor: 'var(--border-hairline)',
                  opacity: enhancementsEnabled ? 1 : 0.65
                }}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <input
                    type="checkbox"
                    data-testid={`agent-onboarding-toggle-${meta.key}`}
                    disabled={!enhancementsEnabled}
                    checked={checked}
                    onChange={() => handleToggleItem(meta.key)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                        {t(meta.titleKey)}
                      </span>
                      <Badge tone={tier.tone}>{t(tier.labelKey)}</Badge>
                    </div>
                    <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t(meta.descKey)}
                    </p>
                  </div>
                </div>
              </label>
            )
          })}
        </div>
      </div>
    </Dialog>
  )
}
