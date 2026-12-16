import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  ArrowLeft,
  Bell,
  Briefcase,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Cloud,
  Compass,
  CreditCard,
  FileSpreadsheet,
  FolderArchive,
  Grid2x2,
  HeartPulse,
  Info,
  Layers,
  LayoutGrid,
  Palette,
  PieChart,
  PlusCircle,
  Scale,
  ScanText,
  Search,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp
} from 'lucide-react'
import type { ViewSlotProps } from '../App'
import { useAppStore } from '../stores/useAppStore'
import { Badge } from '../components/common/Badge'
import { RecurringSipManagerPanel } from '../components/pro/RecurringSipManagerPanel'
import { PortfolioRiskBacktestPanel } from '../components/pro/PortfolioRiskBacktestPanel'
import { ValuationCalibrationPanel } from '../components/pro/ValuationCalibrationPanel'
import { ProAlertsAndBriefPanels, type ProAlertsTabId } from '../components/pro/ProAlertsAndBriefPanels'

interface ToolCardItem {
  id: string
  icon: typeof Palette
  titleKey: string
  descKey: string
  badge?: string
  onClick: () => void
}

export type MoreToolsActivePanel =
  | null
  | 'auto_sip'
  | 'risk_backtest'
  | 'calibration'
  | 'pro_alerts'
  | 'daily_brief'

export function MoreToolsHubView({
  initialPanel = null
}: ViewSlotProps & { initialPanel?: MoreToolsActivePanel }) {
  const { t } = useTranslation('v1')
  const setActiveView = useAppStore((s) => s.setActiveView)
  const navigateToViewTab = useAppStore((s) => s.navigateToViewTab)
  const openSettingsSection = useAppStore((s) => s.openSettingsSection)
  const openModal = useAppStore((s) => s.openModal)
  const uiExperienceMode = useAppStore((s) => s.uiExperienceMode)
  const setUiExperienceMode = useAppStore((s) => s.setUiExperienceMode)

  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [activePanel, setActivePanel] = useState<MoreToolsActivePanel>(initialPanel)

  const renderGroupCard = (groupId: string, titleKey: string, items: readonly ToolCardItem[]) => (
    <section
      key={groupId}
      data-testid={`more-tools-group-${groupId}`}
      className="fv-panel flex flex-col gap-2 p-4"
    >
      <h2
        className="m-0 text-[13px] font-semibold tracking-[-0.01em]"
        style={{ color: 'var(--ink-primary)' }}
      >
        {t(titleKey)}
      </h2>
      <div className="flex flex-col gap-1.5">
        {items.map((item) => {
          const Icon = item.icon
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`more-tool-item-${item.id}`}
              onClick={item.onClick}
              className="flex items-start gap-3 rounded-[8px] border px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <span
                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--accent)'
                }}
              >
                <Icon size={14} strokeWidth={1.85} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {t(item.titleKey)}
                  </span>
                  {item.badge ? <Badge tone="accent">{item.badge}</Badge> : null}
                </div>
                <div className="mt-0.5 text-[11px] leading-[1.4]" style={{ color: 'var(--ink-muted)' }}>
                  {t(item.descKey)}
                </div>
              </div>
            </button>
          )
        })}
      </div>
    </section>
  )

  const settingsItems: ToolCardItem[] = [
    {
      id: 'appearance',
      icon: Palette,
      titleKey: 'r5b23.moreTools.itemAppearance',
      descKey: 'r5b23.moreTools.itemAppearanceDesc',
      onClick: () => openSettingsSection('appearance')
    },
    {
      id: 'layout',
      icon: LayoutGrid,
      titleKey: 'r5b23.moreTools.itemLayout',
      descKey: 'r5b23.moreTools.itemLayoutDesc',
      onClick: () => openSettingsSection('appearance')
    },
    {
      id: 'pro-mode',
      icon: SlidersHorizontal,
      titleKey: 'r5b23.moreTools.itemProMode',
      descKey: 'r5b23.moreTools.itemProModeDesc',
      badge: uiExperienceMode === 'pro' ? 'ON' : 'OFF',
      onClick: () => setUiExperienceMode(uiExperienceMode === 'pro' ? 'simple' : 'pro')
    }
  ]

  const importItems: ToolCardItem[] = [
    {
      id: 'find-fund',
      icon: Search,
      titleKey: 'r5b23.moreTools.itemFindFund',
      descKey: 'r5b23.moreTools.itemFindFundDesc',
      onClick: () => openModal('find_fund', { initialTab: 'direction' })
    },
    {
      id: 'quick-record',
      icon: PlusCircle,
      titleKey: 'r5b23.moreTools.itemQuickRecord',
      descKey: 'r5b23.moreTools.itemQuickRecordDesc',
      onClick: () => openModal('quick_transaction')
    },
    {
      id: 'csv-import',
      icon: FileSpreadsheet,
      titleKey: 'r5b23.moreTools.itemCsvImport',
      descKey: 'r5b23.moreTools.itemCsvImportDesc',
      onClick: () => openModal('csv_import')
    },
    {
      id: 'ocr-import',
      icon: ScanText,
      titleKey: 'r5b23.moreTools.itemOcrImport',
      descKey: 'r5b23.moreTools.itemOcrImportDesc',
      onClick: () => openModal('find_fund', { initialTab: 'ocr' })
    }
  ]

  const investItems: ToolCardItem[] = [
    {
      id: 'composition',
      icon: PieChart,
      titleKey: 'r5b23.moreTools.itemComposition',
      descKey: 'r5b23.moreTools.itemCompositionDesc',
      onClick: () => navigateToViewTab('holdings', 'composition')
    },
    {
      id: 'fund-overlap',
      icon: Layers,
      titleKey: 'r5b23.moreTools.itemFundOverlap',
      descKey: 'r5b23.moreTools.itemFundOverlapDesc',
      onClick: () => navigateToViewTab('holdings', 'lookthrough')
    },
    {
      id: 'dca-backtest',
      icon: TrendingUp,
      titleKey: 'r5b23.moreTools.itemDcaBacktest',
      descKey: 'r5b23.moreTools.itemDcaBacktestDesc',
      onClick: () => navigateToViewTab('plan', 'dca_backtest')
    },
    {
      id: 'official-returns',
      icon: CalendarDays,
      titleKey: 'r5b23.moreTools.itemOfficialReturns',
      descKey: 'r5b23.moreTools.itemOfficialReturnsDesc',
      onClick: () => navigateToViewTab('returns', 'calendar')
    },
    {
      id: 'rebalance',
      icon: Scale,
      titleKey: 'r5b23.moreTools.itemRebalance',
      descKey: 'r5b23.moreTools.itemRebalanceDesc',
      onClick: () => setActiveView('rebalance')
    },
    {
      id: 'auto-sip',
      icon: Target,
      titleKey: 'r5b45.sip.title',
      descKey: 'r5b45.sip.subtitle',
      onClick: () => setActivePanel('auto_sip')
    },
    {
      id: 'risk-backtest',
      icon: Activity,
      titleKey: 'r5b45.riskBacktest.title',
      descKey: 'r5b45.riskBacktest.emptyHint',
      onClick: () => setActivePanel('risk_backtest')
    },
    {
      id: 'valuation-calibration',
      icon: HeartPulse,
      titleKey: 'r5b45.calibration.title',
      descKey: 'r5b45.calibration.subtitle',
      onClick: () => setActivePanel('calibration')
    }
  ]

  const alertItems: ToolCardItem[] = [
    {
      id: 'quota-alerts',
      icon: Bell,
      titleKey: 'r5b23.moreTools.itemQuotaAlerts',
      descKey: 'r5b23.moreTools.itemQuotaAlertsDesc',
      onClick: () => setActiveView('quota')
    },
    {
      id: 'pro-alerts-inbox',
      icon: Bell,
      titleKey: 'r5b45.proAlerts.title',
      descKey: 'r5b45.proAlerts.tabDrawdown',
      onClick: () => setActivePanel('pro_alerts')
    },
    {
      id: 'daily-brief',
      icon: Sparkles,
      titleKey: 'r5b45.proAlerts.tabDailyBrief',
      descKey: 'r5b45.proAlerts.briefEmpty',
      onClick: () => setActivePanel('daily_brief')
    },
    {
      id: 'share-card',
      icon: Share2,
      titleKey: 'r5b23.moreTools.itemShareCard',
      descKey: 'r5b23.moreTools.itemShareCardDesc',
      onClick: () => openModal('share_card')
    }
  ]

  const wealthItems: ToolCardItem[] = [
    {
      id: 'goals',
      icon: Target,
      titleKey: 'r5b23.moreTools.itemGoals',
      descKey: 'r5b23.moreTools.itemGoalsDesc',
      onClick: () => navigateToViewTab('plan', 'goals')
    },
    {
      id: 'obligations',
      icon: CreditCard,
      titleKey: 'r5b23.moreTools.itemObligations',
      descKey: 'r5b23.moreTools.itemObligationsDesc',
      onClick: () => navigateToViewTab('plan', 'obligations')
    }
  ]

  const syncItems: ToolCardItem[] = [
    {
      id: 'backup',
      icon: FolderArchive,
      titleKey: 'r5b23.moreTools.itemBackup',
      descKey: 'r5b23.moreTools.itemBackupDesc',
      onClick: () => openModal('backup')
    },
    {
      id: 'sync',
      icon: Cloud,
      titleKey: 'r5b23.moreTools.itemSync',
      descKey: 'r5b23.moreTools.itemSyncDesc',
      onClick: () => openSettingsSection('sync')
    }
  ]

  return (
    <div
      data-testid="more-tools-hub-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1
            className="m-0 flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Grid2x2 size={18} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.moreTools.title')}</span>
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.moreTools.subtitle')}
          </p>
        </div>
        {activePanel ? (
          <button
            type="button"
            data-testid="more-tools-back-btn"
            onClick={() => setActivePanel(null)}
            className="fv-btn !h-8 !text-[12px]"
          >
            <ArrowLeft size={13.5} />
            <span>{t('r5b23.moreTools.title')}</span>
          </button>
        ) : null}
      </div>

      {activePanel === 'auto_sip' ? (
        <RecurringSipManagerPanel />
      ) : activePanel === 'risk_backtest' ? (
        <PortfolioRiskBacktestPanel />
      ) : activePanel === 'calibration' ? (
        <ValuationCalibrationPanel defaultAccordionOpen />
      ) : activePanel === 'pro_alerts' || activePanel === 'daily_brief' ? (
        <ProAlertsAndBriefPanels
          initialTab={(activePanel === 'daily_brief' ? 'brief' : 'drawdown') as ProAlertsTabId}
        />
      ) : (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {renderGroupCard('settings', 'r5b23.moreTools.groupSettings', settingsItems)}
        {renderGroupCard('import', 'r5b23.moreTools.groupImport', importItems)}

        {/* Group 3: Investment Tools + Portfolio & Calibration Diagnostic Accordion */}
        <section
          data-testid="more-tools-group-invest"
          className="fv-panel flex flex-col gap-2 p-4"
        >
          <h2
            className="m-0 text-[13px] font-semibold tracking-[-0.01em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            {t('r5b23.moreTools.groupInvest')}
          </h2>
          <div className="flex flex-col gap-1.5">
            {investItems.map((item) => {
              const Icon = item.icon
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`more-tool-item-${item.id}`}
                  onClick={item.onClick}
                  className="flex items-start gap-3 rounded-[8px] border px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-hairline)'
                  }}
                >
                  <span
                    className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] border"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--accent)'
                    }}
                  >
                    <Icon size={14} strokeWidth={1.85} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t(item.titleKey)}
                    </div>
                    <div className="mt-0.5 text-[11px] leading-[1.4]" style={{ color: 'var(--ink-muted)' }}>
                      {t(item.descKey)}
                    </div>
                  </div>
                </button>
              )
            })}

            {/* Expandable Portfolio & Calibration Diagnostic Accordion */}
            <div
              data-testid="more-tools-calibration-accordion"
              className="rounded-[8px] border"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)'
              }}
            >
              <button
                type="button"
                data-testid="more-tools-calibration-toggle"
                aria-expanded={calibrationOpen}
                onClick={() => setCalibrationOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left"
              >
                <div className="flex items-center gap-2.5">
                  <HeartPulse size={14} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
                  <div>
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {t('r5b23.moreTools.itemCalibrationAccordion')}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {t('r5b23.moreTools.itemCalibrationDesc')}
                    </div>
                  </div>
                </div>
                {calibrationOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>

              {calibrationOpen ? (
                <div
                  data-testid="more-tools-calibration-body"
                  className="flex flex-wrap gap-2 border-t px-3 py-2.5"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <button
                    type="button"
                    data-testid="more-tool-health-center"
                    onClick={() => openModal('health_center')}
                    className="fv-btn !h-7 !text-[11.5px]"
                  >
                    <Sparkles size={12.5} />
                    <span>{t('r5b23.moreTools.itemHealthCenter')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="more-tool-calibration"
                    onClick={() => openModal('calibration')}
                    className="fv-btn !h-7 !text-[11.5px]"
                  >
                    <Briefcase size={12.5} />
                    <span>{t('r5b23.moreTools.itemOverlapCalibration')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="more-tool-transfer-review"
                    onClick={() => openModal('transfer_review')}
                    className="fv-btn !h-7 !text-[11.5px]"
                  >
                    <Compass size={12.5} />
                    <span>{t('r5b23.moreTools.itemTransferReview')}</span>
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {renderGroupCard('alerts', 'r5b23.moreTools.groupAlerts', alertItems)}
        {renderGroupCard('wealth', 'r5b23.moreTools.groupWealth', wealthItems)}
        {renderGroupCard('sync', 'r5b23.moreTools.groupSync', syncItems)}

        {/* Group 7: About */}
        <section
          data-testid="more-tools-group-about"
          className="fv-panel flex flex-col gap-2 p-4 lg:col-span-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Info size={15} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
              <h2 className="m-0 text-[13px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
                {t('r5b23.moreTools.groupAbout')}
              </h2>
            </div>
            <Badge tone="neutral">{t('r5b23.moreTools.itemAboutVersion')}</Badge>
          </div>
          <div className="text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
            {t('r5b23.moreTools.itemAboutBrand')}
          </div>
          <p className="m-0 text-[12px] leading-[1.5]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.moreTools.itemAboutDesc')}
          </p>
        </section>
      </div>
      )}
    </div>
  )
}
