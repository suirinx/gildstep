import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Landmark, Plus } from 'lucide-react'
import { EXPANDED_QDII_FUND_CATALOG } from '@shared/engine/marketIntelligencePack'
import type { ViewSlotProps } from '../App'
import { useAppStore } from '../stores/useAppStore'
import {
  QdiiQuotaBoardPanel,
  type QdiiQuotaItem
} from '../components/wavec/QdiiQuotaBoardPanel'

const QDII_QUOTA_ALERT_STORAGE_KEY = 'gildstep.qdiiQuotaAlertCodes.v1'

function loadAlertFundCodes(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(QDII_QUOTA_ALERT_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function buildFallbackCatalogQuotaItems(): QdiiQuotaItem[] {
  return EXPANDED_QDII_FUND_CATALOG.map((item) => ({
    fundCode: item.fundCode,
    fundName: item.fundNameZh,
    fundNameZh: item.fundNameZh,
    fundNameEn: item.fundNameEn,
    fundCompanyZh: item.fundCompanyZh,
    fundCompanyEn: item.fundCompanyEn,
    category: item.category,
    status: item.defaultStatus,
    dailyLimitMinor: item.defaultDailyLimitMinor,
    limitVerified: false,
    currency: item.currency,
    ytdReturnBps: item.defaultYtdReturnBps,
    oneYearReturnBps: item.defaultOneYearReturnBps,
    limitChangedNoticeKey: null,
    updatedDate: '2026-09-30',
    verifiedAt: null,
    sourceQuality: 'CACHED',
    probeErrorReason: null,
    isLive: false
  }))
}

export function FundQuotaView(_props: ViewSlotProps) {
  const { t } = useTranslation('v1')
  const positions = useAppStore((s) => s.positions)
  const privacyBlur = useAppStore((s) => s.security.privacyBlur)
  const openInstrumentDossier = useAppStore((s) => s.openInstrumentDossier)
  const openModal = useAppStore((s) => s.openModal)

  const [quotaItems, setQuotaItems] = useState<QdiiQuotaItem[]>(() =>
    buildFallbackCatalogQuotaItems()
  )
  const [loading, setLoading] = useState(false)
  const [alertFundCodes, setAlertFundCodes] = useState<string[]>(() => loadAlertFundCodes())

  const heldFundCodes = useMemo(
    () => positions.map((p) => p.asset.symbol.trim().toUpperCase()),
    [positions]
  )

  const loadQuotas = useCallback(async () => {
    const bridge = typeof window !== 'undefined' ? window.gildstepMarket : undefined
    if (!bridge || typeof bridge.fetchQdiiQuotaBoard !== 'function') return
    setLoading(true)
    try {
      const res = await bridge.fetchQdiiQuotaBoard()
      if (res && res.ok && Array.isArray(res.data) && res.data.length > 0) {
        setQuotaItems(res.data as QdiiQuotaItem[])
      }
    } catch {
      // Keep honest cached fallback items
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadQuotas()
  }, [loadQuotas])

  const handleToggleAlert = (fundCode: string) => {
    setAlertFundCodes((prev) => {
      const next = prev.includes(fundCode)
        ? prev.filter((c) => c !== fundCode)
        : [...prev, fundCode]
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(QDII_QUOTA_ALERT_STORAGE_KEY, JSON.stringify(next))
        }
      } catch {
        // Ignore storage write errors
      }
      return next
    })
  }

  const handleSelectFund = (item: QdiiQuotaItem) => {
    openInstrumentDossier({
      symbol: item.fundCode,
      market: 'CN_OTC_FUND',
      currency: item.currency
    })
  }

  return (
    <div
      data-testid="fund-quota-view"
      className="fv-page-container flex flex-col gap-4 px-4 py-4 lg:px-6 2xl:px-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1
            className="m-0 flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em]"
            style={{ color: 'var(--ink-primary)' }}
          >
            <Landmark size={18} strokeWidth={1.9} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b23.fundQuota.title')}</span>
          </h1>
          <p className="mt-0.5 mb-0 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.fundQuota.subtitle')}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b23.fundQuota.alertCount', { count: alertFundCodes.length })}
          </span>
          <button
            type="button"
            data-testid="fund-quota-find-btn"
            onClick={() => openModal('find_fund', { initialTab: 'direction' })}
            className="fv-btn fv-btn-primary !h-8 !text-[12px]"
          >
            <Plus size={13.5} strokeWidth={2} />
            <span>{t('r5b23.overviewR5.quickFindFund')}</span>
          </button>
        </div>
      </div>

      <p className="m-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
        {t('r5b23.fundQuota.openDetailHint')}
      </p>

      <QdiiQuotaBoardPanel
        items={quotaItems}
        heldFundCodes={heldFundCodes}
        alertFundCodes={alertFundCodes}
        loading={loading}
        privacyBlur={privacyBlur}
        onRefresh={() => void loadQuotas()}
        onToggleQuotaAlert={handleToggleAlert}
        onSelectFund={handleSelectFund}
      />
    </div>
  )
}
