import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles } from 'lucide-react'
import type { AgentFeatureToggleKey } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import {
  AGENT_FEATURE_TOGGLE_META,
  privacyTierBadgeInfo
} from '../modals/AgentEnhancementOnboardingModal'

export function AgentFeatureSettingsSection() {
  const { t } = useTranslation('v1')
  const agentFeatureConfig = useAppStore((s) => s.agentFeatureConfig)
  const agentFeatureConfigLoaded = useAppStore((s) => s.agentFeatureConfigLoaded)
  const loadAgentFeatureConfig = useAppStore((s) => s.loadAgentFeatureConfig)
  const setAgentFeatureConfig = useAppStore((s) => s.setAgentFeatureConfig)
  const pushToast = useAppStore((s) => s.pushToast)
  const [savingKey, setSavingKey] = useState<string | null>(null)

  useEffect(() => {
    if (!agentFeatureConfigLoaded) {
      void loadAgentFeatureConfig()
    }
  }, [agentFeatureConfigLoaded, loadAgentFeatureConfig])

  const handleToggleMaster = async () => {
    if (savingKey) return
    setSavingKey('master')
    try {
      const res = await setAgentFeatureConfig({
        enhancementsEnabled: !agentFeatureConfig.enhancementsEnabled,
        onboardingPrompted: true
      })
      if (res && res.ok) {
        pushToast({ tone: 'ok', title: t('r7.agentEnhancements.savedToast') })
      }
    } finally {
      setSavingKey(null)
    }
  }

  const handleToggleFeature = async (key: AgentFeatureToggleKey) => {
    if (savingKey) return
    setSavingKey(key)
    try {
      const res = await setAgentFeatureConfig({
        onboardingPrompted: true,
        toggles: {
          [key]: !agentFeatureConfig.toggles[key]
        }
      })
      if (res && res.ok) {
        pushToast({ tone: 'ok', title: t('r7.agentEnhancements.savedToast') })
      }
    } finally {
      setSavingKey(null)
    }
  }

  return (
    <section
      data-testid="agent-feature-settings-section"
      className="fv-panel overflow-hidden"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3"
        style={{ borderColor: 'var(--border-hairline)', backgroundColor: 'var(--bg-chrome)' }}
      >
        <div className="flex items-center gap-2">
          <Sparkles size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
          <div>
            <h2 className="m-0 text-[13.5px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
              {t('r7.agentEnhancements.settingsTitle')}
            </h2>
            <p className="m-0 mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              {t('r7.agentEnhancements.settingsSubtitle')}
            </p>
          </div>
        </div>
        <Badge tone={agentFeatureConfig.enhancementsEnabled ? 'accent' : 'neutral'}>
          {agentFeatureConfig.enhancementsEnabled
            ? t('r7.agentEnhancements.statusOn')
            : t('r7.agentEnhancements.statusOff')}
        </Badge>
      </div>

      <div className="flex flex-col gap-3 p-4">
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
            data-testid="agent-settings-master-toggle"
            disabled={savingKey === 'master'}
            checked={agentFeatureConfig.enhancementsEnabled}
            onChange={() => void handleToggleMaster()}
          />
        </label>

        <div className="grid grid-cols-1 gap-1.5">
          {AGENT_FEATURE_TOGGLE_META.map((meta) => {
            const tier = privacyTierBadgeInfo(meta.privacyTier)
            const checked = agentFeatureConfig.toggles[meta.key]
            return (
              <label
                key={meta.key}
                data-testid={`agent-settings-row-${meta.key}`}
                data-privacy-tier={meta.privacyTier}
                className="flex cursor-pointer items-start justify-between gap-3 rounded-[8px] border px-3 py-2 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  opacity: agentFeatureConfig.enhancementsEnabled ? 1 : 0.6
                }}
              >
                <div className="flex min-w-0 items-start gap-2.5">
                  <input
                    type="checkbox"
                    data-testid={`agent-settings-toggle-${meta.key}`}
                    disabled={!agentFeatureConfig.enhancementsEnabled || savingKey === meta.key}
                    checked={checked}
                    onChange={() => void handleToggleFeature(meta.key)}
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
    </section>
  )
}
