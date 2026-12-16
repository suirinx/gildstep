import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, HeartPulse, RefreshCw } from 'lucide-react'
import type { CalibrationDiagnosticsResult } from '@shared/schemas/round5PreloadTypes'
import { Badge } from '../common/Badge'

export interface ValuationCalibrationPanelProps {
  initialDiagnostics?: readonly CalibrationDiagnosticsResult[]
  defaultAccordionOpen?: boolean
}

export function ValuationCalibrationPanel({
  initialDiagnostics,
  defaultAccordionOpen = false
}: ValuationCalibrationPanelProps) {
  const { t } = useTranslation('v1')
  const [diagnostics, setDiagnostics] = useState<CalibrationDiagnosticsResult[]>(() =>
    initialDiagnostics ? [...initialDiagnostics] : []
  )
  const [loading, setLoading] = useState(false)
  const [accordionOpen, setAccordionOpen] = useState(defaultAccordionOpen)

  const loadDiagnostics = useCallback(async () => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.getCalibrationDiagnostics) return
    setLoading(true)
    try {
      const res = await r5.getCalibrationDiagnostics()
      if (res && res.ok && Array.isArray(res.data)) {
        setDiagnostics(res.data)
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialDiagnostics) {
      void loadDiagnostics()
    }
  }, [initialDiagnostics, loadDiagnostics])

  const handleToggleCalibration = async (item: CalibrationDiagnosticsResult, enabled: boolean) => {
    const r5 = typeof window !== 'undefined' ? window.gildstepRound5 : undefined
    if (!r5?.toggleFundCalibration) return
    const res = await r5.toggleFundCalibration({
      fundCode: item.fundCode,
      shareClass: item.shareClass,
      enabled
    })
    if (res && res.ok && res.data) {
      setDiagnostics((prev) =>
        prev.map((d) =>
          d.fundCode === item.fundCode && d.shareClass === item.shareClass
            ? { ...d, calibrationEnabledByUser: res.data.enabled }
            : d
        )
      )
    }
  }

  return (
    <section data-testid="valuation-calibration-panel" className="fv-panel flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 flex items-center gap-2 text-[14px] font-semibold" style={{ color: 'var(--ink-primary)' }}>
            <HeartPulse size={16} strokeWidth={1.85} style={{ color: 'var(--accent)' }} />
            <span>{t('r5b45.calibration.title')}</span>
          </h2>
          <p className="mt-0.5 mb-0 text-[11.5px]" style={{ color: 'var(--ink-muted)' }}>
            {t('r5b45.calibration.subtitle')}
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadDiagnostics()}
          className="fv-icon-btn !h-7 !w-7"
        >
          <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>

      <button
        type="button"
        data-testid="calibration-accordion-toggle"
        aria-expanded={accordionOpen}
        onClick={() => setAccordionOpen((v) => !v)}
        className="flex items-center justify-between rounded-[7px] border px-3 py-2 text-[12px] font-medium"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--ink-primary)'
        }}
      >
        <span>{t('r5b45.calibration.accordionTitle')}</span>
        {accordionOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
      </button>

      {accordionOpen ? (
        diagnostics.length === 0 ? (
          <div data-testid="calibration-empty" className="rounded-[8px] border border-dashed px-4 py-6 text-center text-[12px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--ink-muted)' }}>
            {t('r5b45.calibration.noSnapshots')}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {diagnostics.map((item) => {
              const sampleCount = item.evaluation.sampleCount
              const eligible = item.evaluation.eligibleForCalibration
              return (
                <div
                  key={`${item.fundCode}-${item.shareClass}`}
                  data-testid={`calibration-fund-card-${item.fundCode}`}
                  className="flex flex-col gap-2 rounded-[8px] border p-3"
                  style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold" style={{ color: 'var(--accent)' }}>
                        {item.fundCode}
                      </span>
                      <Badge tone="neutral">{item.shareClass}</Badge>
                      <Badge tone={eligible ? 'ok' : 'warn'}>
                        {eligible
                          ? t('r5b45.calibration.gateReady', { count: sampleCount })
                          : t('r5b45.calibration.gateBlocked', { count: sampleCount })}
                      </Badge>
                    </div>

                    <label className="inline-flex cursor-pointer items-center gap-2 text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                      <input
                        type="checkbox"
                        data-testid={`calibration-toggle-${item.fundCode}`}
                        disabled={!eligible}
                        checked={item.calibrationEnabledByUser && eligible}
                        onChange={(e) => void handleToggleCalibration(item, e.target.checked)}
                        className="h-3.5 w-3.5 accent-[var(--accent)]"
                      />
                      <span>{t('r5b45.calibration.toggleLabel')}</span>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--ink-secondary)' }}>
                    <span>
                      {t('r5b45.calibration.maeLabel')}:{' '}
                      {item.evaluation.maeBps !== null
                        ? `${(item.evaluation.maeBps / 100).toFixed(2)}%`
                        : '--'}
                    </span>
                    <span>
                      {t('r5b45.calibration.biasLabel')}:{' '}
                      {item.evaluation.signedBiasBps !== null
                        ? `${item.evaluation.signedBiasBps > 0 ? '+' : ''}${(item.evaluation.signedBiasBps / 100).toFixed(2)}%`
                        : '--'}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        )
      ) : null}
    </section>
  )
}
