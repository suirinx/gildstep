import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Download,
  RefreshCw,
  ShieldCheck,
  Sparkles
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { formatDate, formatNumber, formatPercent, tShared, type AppLocale } from '@shared/i18n/core'
import { localizeBenchmark } from '@shared/engine/analytics'
import { useLedgerText } from '../../i18n'
import { ipcErrorText } from '../../i18n/ipcErrorText'
import type { ColorConvention, ShareCardWhitelistPayload } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'
import { Badge } from '../common/Badge'
import { Dialog } from '../common/Dialog'

export interface ShareCardModalProps {
  open?: boolean
  onClose?: () => void
}

type CardTheme = 'light' | 'dark'
type RangeOption = '30' | '90' | '180' | '365' | 'ALL'

const RANGE_OPTIONS: Array<{ value: RangeOption; days: number | null }> = [
  { value: '30', days: 30 },
  { value: '90', days: 90 },
  { value: '180', days: 180 },
  { value: '365', days: 365 },
  { value: 'ALL', days: null }
]

const CANVAS_WIDTH = 720
const CANVAS_HEIGHT = 920

function formatSignedPct(locale: AppLocale, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '--'
  const prefix = value > 0 ? '+' : ''
  return prefix + formatPercent(locale, value / 100)
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  // Prefer word boundaries in English. Long unspaced notes still fit a line.
  const parts = text.match(/[A-Za-z0-9.,%'-]+|[\s\S]/gu) ?? []
  const tokens = parts.flatMap((part) =>
    part.length > 1 && ctx.measureText(part).width > maxWidth ? Array.from(part) : [part]
  )
  const lines: string[] = []
  let current = ''
  for (const ch of tokens) {
    if (ch === '\n') {
      lines.push(current)
      current = ''
      if (lines.length >= maxLines) break
      continue
    }
    const next = current + ch
    if (ctx.measureText(next).width > maxWidth && current.length > 0) {
      lines.push(current)
      current = ch.trimStart()
      if (lines.length >= maxLines) break
    } else {
      current = next
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current)
  }
  return lines
}

export function renderShareCardToCanvas(
  canvas: HTMLCanvasElement,
  payload: ShareCardWhitelistPayload,
  cardTheme: CardTheme,
  colorConvention: ColorConvention,
  locale: AppLocale
) {
  const dpr = 2
  canvas.width = CANVAS_WIDTH * dpr
  canvas.height = CANVAS_HEIGHT * dpr
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.save()
  ctx.scale(dpr, dpr)

  const isDark = cardTheme === 'dark'
  const palette = isDark
    ? {
        bg: '#0f0f10',
        surface: '#1a1a1c',
        subtle: '#202022',
        border: '#262629',
        inkPrimary: '#f4f4f5',
        inkSecondary: '#b4b4ba',
        inkMuted: '#9898a0',
        accent: '#d4b66a',
        benchmark: '#8a867e',
        up: colorConvention === 'intl_green_up' ? '#86c09c' : '#f08a7e',
        down:
          colorConvention === 'kr_red_blue'
            ? '#60a5fa'
            : colorConvention === 'cn_red_up'
              ? '#86c09c'
              : '#f08a7e',
        grid: '#242428'
      }
    : {
        bg: '#f8f8f8',
        surface: '#fdfdfd',
        subtle: '#f3f3f4',
        border: '#e6e6e8',
        inkPrimary: '#121212',
        inkSecondary: '#4a4a50',
        inkMuted: '#5c5c63',
        accent: '#85681f',
        benchmark: '#77777c',
        up: colorConvention === 'intl_green_up' ? '#2b7a4b' : '#b3261e',
        down:
          colorConvention === 'kr_red_blue'
            ? '#1d4ed8'
            : colorConvention === 'cn_red_up'
              ? '#2b7a4b'
              : '#b3261e',
        grid: '#ececee'
      }

  const sansFont = "'IBM Plex Sans', 'Inter', 'Noto Sans SC', 'Microsoft YaHei UI', sans-serif"
  const monoFont = "'IBM Plex Mono', 'JetBrains Mono', ui-monospace, monospace"

  // Background
  ctx.fillStyle = palette.bg
  ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT)

  // Outer frame
  const pad = 28
  const cardX = pad
  const cardY = pad
  const cardW = CANVAS_WIDTH - pad * 2
  const cardH = CANVAS_HEIGHT - pad * 2

  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 10)
  ctx.fillStyle = palette.surface
  ctx.fill()
  ctx.lineWidth = 1
  ctx.strokeStyle = palette.border
  ctx.stroke()

  // Top N1 Signature Brass hairline accent bar
  ctx.fillStyle = palette.accent
  ctx.fillRect(cardX + 1, cardY + 1, cardW - 2, 3)

  const innerX = cardX + 28
  const innerW = cardW - 56
  let cursorY = cardY + 34

  // Brand eyebrow + date
  ctx.font = `600 11px ${monoFont}`
  ctx.fillStyle = palette.accent
  ctx.fillText(tShared(locale, 'shareCard:canvas.brand'), innerX, cursorY)

  ctx.font = `500 11px ${monoFont}`
  ctx.fillStyle = palette.inkMuted
  const dateText = `${payload.scopeLabel} · ${formatDate(locale, payload.generatedDate)}`
  const dateW = Math.min(innerW - 205, ctx.measureText(dateText).width)
  ctx.fillText(dateText, innerX + innerW - dateW, cursorY, dateW)

  cursorY += 28
  ctx.font = `600 22px ${sansFont}`
  ctx.fillStyle = palette.inkPrimary
  ctx.fillText(payload.title || tShared(locale, 'backend:shareTitle'), innerX, cursorY, innerW)

  cursorY += 22
  ctx.font = `400 13px ${sansFont}`
  ctx.fillStyle = palette.inkSecondary
  ctx.fillText(payload.subtitle || tShared(locale, 'backend:shareSubtitle'), innerX, cursorY, innerW)

  // 4-column KPI hairline strip
  cursorY += 22
  const kpiH = 82
  drawRoundedRect(ctx, innerX, cursorY, innerW, kpiH, 6)
  ctx.fillStyle = palette.subtle
  ctx.fill()
  ctx.strokeStyle = palette.border
  ctx.lineWidth = 1
  ctx.stroke()

  const kpis: Array<{ label: string; value: string; color: string }> = [
    {
      label: tShared(locale, 'shareCard:canvas.return'),
      value: formatSignedPct(locale, payload.portfolioReturnPct),
      color:
        payload.portfolioReturnPct == null || payload.portfolioReturnPct === 0
          ? palette.inkMuted
          : payload.portfolioReturnPct > 0
            ? palette.up
            : palette.down
    },
    {
      label: tShared(locale, 'shareCard:canvas.xirr'),
      value: formatSignedPct(locale, payload.xirrPct),
      color:
        payload.xirrPct == null || payload.xirrPct === 0
          ? palette.inkMuted
          : payload.xirrPct > 0
            ? palette.up
            : palette.down
    },
    {
      label: tShared(locale, 'shareCard:canvas.drawdown'),
      value:
        payload.maxDrawdownPct != null && Number.isFinite(payload.maxDrawdownPct)
          ? formatPercent(locale, payload.maxDrawdownPct / 100)
          : '--',
      color: payload.maxDrawdownPct != null && payload.maxDrawdownPct < 0 ? palette.down : palette.inkMuted
    },
    {
      label: payload.benchmarkName ? tShared(locale, 'shareCard:canvas.alpha') : tShared(locale, 'shareCard:canvas.benchmark'),
      value: payload.benchmarkName ? formatSignedPct(locale, payload.alphaPct) : tShared(locale, 'shareCard:canvas.none'),
      color:
        payload.alphaPct == null || payload.alphaPct === 0
          ? palette.inkMuted
          : payload.alphaPct > 0
            ? palette.up
            : palette.down
    }
  ]

  const colW = innerW / 4
  kpis.forEach((kpi, idx) => {
    const cx = innerX + idx * colW
    if (idx > 0) {
      ctx.beginPath()
      ctx.moveTo(cx, cursorY + 12)
      ctx.lineTo(cx, cursorY + kpiH - 12)
      ctx.strokeStyle = palette.border
      ctx.stroke()
    }
    ctx.font = `500 11px ${sansFont}`
    ctx.fillStyle = palette.inkMuted
    ctx.fillText(kpi.label, cx + 14, cursorY + 28)

    ctx.font = `600 19px ${monoFont}`
    ctx.fillStyle = kpi.color
    ctx.fillText(kpi.value, cx + 14, cursorY + 58, colW - 28)
  })

  // Normalized 1.000 NAV Curve Panel
  cursorY += kpiH + 22
  const chartBoxH = 260
  drawRoundedRect(ctx, innerX, cursorY, innerW, chartBoxH, 6)
  ctx.fillStyle = palette.surface
  ctx.fill()
  ctx.strokeStyle = palette.border
  ctx.stroke()

  ctx.font = `600 12.5px ${sansFont}`
  ctx.fillStyle = palette.inkPrimary
  ctx.fillText(tShared(locale, 'shareCard:canvas.nav'), innerX + 16, cursorY + 26)

  // Legend
  const legendY = cursorY + 25
  let legendRight = innerX + innerW - 16
  if (payload.benchmarkName) {
    const bmLabel = `${payload.benchmarkName} (${formatSignedPct(locale, payload.benchmarkReturnPct)})`
    ctx.font = `500 11px ${sansFont}`
    const bmW = Math.min(240, ctx.measureText(bmLabel).width)
    legendRight -= bmW
    ctx.fillStyle = palette.inkSecondary
    ctx.fillText(bmLabel, legendRight, legendY, bmW)
    legendRight -= 16
    ctx.beginPath()
    ctx.setLineDash([4, 3])
    ctx.moveTo(legendRight - 14, legendY - 4)
    ctx.lineTo(legendRight, legendY - 4)
    ctx.strokeStyle = palette.benchmark
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.setLineDash([])
    legendRight -= 24
  }
  const pfLabel = tShared(locale, 'shareCard:canvas.portfolio')
  ctx.font = `500 11px ${sansFont}`
  const pfW = ctx.measureText(pfLabel).width
  legendRight -= pfW
  ctx.fillStyle = palette.inkPrimary
  ctx.fillText(pfLabel, legendRight, legendY)
  legendRight -= 16
  ctx.beginPath()
  ctx.moveTo(legendRight - 14, legendY - 4)
  ctx.lineTo(legendRight, legendY - 4)
  ctx.strokeStyle = palette.accent
  ctx.lineWidth = 2.2
  ctx.stroke()

  const plotX = innerX + 54
  const plotY = cursorY + 46
  const plotW = innerW - 72
  const plotH = chartBoxH - 80

  const pts = payload.normalizedNavCurve
  if (pts.length >= 2) {
    const allVals: number[] = [1]
    for (const p of pts) {
      allVals.push(p.portfolioNav)
      if (typeof p.benchmarkNav === 'number' && Number.isFinite(p.benchmarkNav)) {
        allVals.push(p.benchmarkNav)
      }
    }
    const rawMin = Math.min(...allVals)
    const rawMax = Math.max(...allVals)
    const span = Math.max(0.02, rawMax - rawMin)
    const minVal = rawMin - span * 0.1
    const maxVal = rawMax + span * 0.1

    const toX = (idx: number) => plotX + (idx / (pts.length - 1)) * plotW
    const toY = (val: number) => plotY + plotH - ((val - minVal) / (maxVal - minVal)) * plotH

    // Horizontal grid lines
    const ticks = 4
    ctx.font = `500 10.5px ${monoFont}`
    for (let i = 0; i <= ticks; i++) {
      const ratio = i / ticks
      const y = plotY + plotH - ratio * plotH
      const v = minVal + ratio * (maxVal - minVal)
      ctx.beginPath()
      ctx.moveTo(plotX, y)
      ctx.lineTo(plotX + plotW, y)
      ctx.strokeStyle = palette.grid
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = palette.inkMuted
      ctx.fillText(formatNumber(locale, v, { minimumFractionDigits: 3, maximumFractionDigits: 3 }), innerX + 12, y + 3, 38)
    }

    // 1.000 baseline
    const baseY = toY(1)
    if (baseY >= plotY && baseY <= plotY + plotH) {
      ctx.beginPath()
      ctx.setLineDash([3, 3])
      ctx.moveTo(plotX, baseY)
      ctx.lineTo(plotX + plotW, baseY)
      ctx.strokeStyle = palette.border
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.setLineDash([])
    }

    // Benchmark curve
    const hasBm = pts.some((p) => typeof p.benchmarkNav === 'number' && Number.isFinite(p.benchmarkNav))
    if (hasBm) {
      ctx.beginPath()
      ctx.setLineDash([5, 4])
      let started = false
      pts.forEach((p, idx) => {
        if (typeof p.benchmarkNav !== 'number' || !Number.isFinite(p.benchmarkNav)) return
        const x = toX(idx)
        const y = toY(p.benchmarkNav)
        if (!started) {
          ctx.moveTo(x, y)
          started = true
        } else {
          ctx.lineTo(x, y)
        }
      })
      ctx.strokeStyle = palette.benchmark
      ctx.lineWidth = 1.6
      ctx.stroke()
      ctx.setLineDash([])
    }

    // Portfolio curve
    ctx.beginPath()
    pts.forEach((p, idx) => {
      const x = toX(idx)
      const y = toY(p.portfolioNav)
      if (idx === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.strokeStyle = palette.accent
    ctx.lineWidth = 2.4
    ctx.stroke()

    // Start & end date labels
    ctx.font = `500 10.5px ${monoFont}`
    ctx.fillStyle = palette.inkMuted
    ctx.fillText(formatDate(locale, pts[0].date), plotX, plotY + plotH + 18)
    const endDate = formatDate(locale, pts[pts.length - 1].date)
    const endW = ctx.measureText(endDate).width
    ctx.fillText(endDate, plotX + plotW - endW, plotY + plotH + 18)
  } else {
    ctx.font = `400 12.5px ${sansFont}`
    ctx.fillStyle = palette.inkMuted
    const msg = tShared(locale, 'shareCard:canvas.noData')
    const msgW = ctx.measureText(msg).width
    ctx.fillText(msg, innerX + (innerW - msgW) / 2, plotY + plotH / 2)
  }

  // Asset Allocation Percentage Bars
  cursorY += chartBoxH + 22
  const allocBoxH = 190
  drawRoundedRect(ctx, innerX, cursorY, innerW, allocBoxH, 6)
  ctx.fillStyle = palette.surface
  ctx.fill()
  ctx.strokeStyle = palette.border
  ctx.stroke()

  ctx.font = `600 12.5px ${sansFont}`
  ctx.fillStyle = palette.inkPrimary
  ctx.fillText(tShared(locale, 'shareCard:canvas.allocation'), innerX + 16, cursorY + 26)

  const slices = payload.allocationSlices.slice(0, 8)
  if (slices.length > 0) {
    const barX = innerX + 16
    const barY = cursorY + 42
    const barW = innerW - 32
    const barH = 14
    const totalPct = Math.max(
      1,
      slices.reduce((sum, s) => sum + Math.max(0, s.weightPct), 0)
    )
    let curBarX = barX
    slices.forEach((s) => {
      const segW = (Math.max(0, s.weightPct) / totalPct) * barW
      ctx.fillStyle = s.color || palette.accent
      ctx.fillRect(curBarX, barY, Math.max(2, segW - 1), barH)
      curBarX += segW
    })

    // 2-column allocation legend
    const colWidth = (innerW - 32) / 2
    slices.forEach((s, idx) => {
      const col = idx % 2
      const row = Math.floor(idx / 2)
      const lx = barX + col * colWidth
      const ly = barY + 34 + row * 24
      ctx.fillStyle = s.color || palette.accent
      ctx.fillRect(lx, ly - 8, 9, 9)
      ctx.font = `500 12px ${sansFont}`
      ctx.fillStyle = palette.inkPrimary
      ctx.fillText(s.label, lx + 16, ly, colWidth - 88)
      ctx.font = `600 12px ${monoFont}`
      ctx.fillStyle = palette.inkSecondary
      const pctText = formatPercent(locale, s.weightPct / 100, 1)
      const pctW = ctx.measureText(pctText).width
      ctx.fillText(pctText, lx + colWidth - 16 - pctW, ly)
    })
  } else {
    ctx.font = `400 12px ${sansFont}`
    ctx.fillStyle = palette.inkMuted
    ctx.fillText(tShared(locale, 'shareCard:canvas.noAllocation'), innerX + 16, cursorY + 62)
  }

  // Optional Custom Note
  cursorY += allocBoxH + 18
  if (payload.customNote && payload.customNote.trim().length > 0) {
    const noteH = 68
    drawRoundedRect(ctx, innerX, cursorY, innerW, noteH, 6)
    ctx.fillStyle = palette.subtle
    ctx.fill()
    ctx.strokeStyle = palette.border
    ctx.stroke()

    ctx.font = `500 11px ${sansFont}`
    ctx.fillStyle = palette.inkMuted
    ctx.fillText(tShared(locale, 'shareCard:canvas.note'), innerX + 14, cursorY + 20)

    ctx.font = `400 12px ${sansFont}`
    ctx.fillStyle = palette.inkPrimary
    const noteLines = wrapTextLines(ctx, payload.customNote.trim(), innerW - 28, 2)
    noteLines.forEach((line, idx) => {
      ctx.fillText(line, innerX + 14, cursorY + 40 + idx * 17)
    })
    cursorY += noteH + 16
  }

  // Footer Disclaimer & Whitelist Guarantee
  const footerY = cardY + cardH - 80
  ctx.beginPath()
  ctx.moveTo(innerX, footerY)
  ctx.lineTo(innerX + innerW, footerY)
  ctx.strokeStyle = palette.border
  ctx.stroke()

  ctx.font = `400 10.5px ${sansFont}`
  ctx.fillStyle = palette.inkMuted
  const discLines = wrapTextLines(ctx, payload.disclaimer, innerW, 3)
  discLines.forEach((line, idx) => {
    ctx.fillText(line, innerX, footerY + 18 + idx * 15)
  })

  ctx.font = `500 10px ${monoFont}`
  ctx.fillStyle = palette.accent
  const stamp = tShared(locale, 'shareCard:canvas.stamp')
  const stampW = ctx.measureText(stamp).width
  ctx.fillText(stamp, innerX + innerW - stampW, cardY + cardH - 14)

  ctx.restore()
}

export function ShareCardModal({
  open: controlledOpen,
  onClose: controlledClose
}: ShareCardModalProps) {
  const { t, i18n } = useTranslation('shareCard')
  const locale = i18n.language === 'en' ? 'en' : 'zh-CN'
  const ledgerText = useLedgerText()
  const activeModal = useAppStore((s) => s.activeModal)
  const closeStoreModal = useAppStore((s) => s.closeModal)
  const shareCardPayload = useAppStore((s) => s.shareCardPayload)
  const loadingShareCard = useAppStore((s) => s.loadingShareCard)
  const loadShareCardPayload = useAppStore((s) => s.loadShareCardPayload)
  const benchmarks = useAppStore((s) => s.benchmarks)
  const loadBenchmarks = useAppStore((s) => s.loadBenchmarks)
  const resolvedTheme = useAppStore((s) => s.resolvedTheme)
  const colorConvention = useAppStore((s) => s.colorConvention)
  const pushToast = useAppStore((s) => s.pushToast)

  const open = controlledOpen ?? activeModal === 'share_card'
  const handleClose = controlledClose ?? closeStoreModal

  const [customTitle, setTitle] = useState<string | null>(null)
  const [customSubtitle, setSubtitle] = useState<string | null>(null)
  const title = customTitle ?? t('backend:shareTitle')
  const subtitle = customSubtitle ?? t('backend:shareSubtitle')
  const [benchmarkId, setBenchmarkId] = useState<string>('')
  const [rangeOption, setRangeOption] = useState<RangeOption>('90')
  const [customNote, setCustomNote] = useState('')
  const [cardTheme, setCardTheme] = useState<CardTheme>(resolvedTheme)
  const [error, setError] = useState<string | null>(null)

  const canvasRef = useRef<HTMLCanvasElement>(null)

  const fetchPayload = useCallback(async () => {
    setError(null)
    const rangeDef = RANGE_OPTIONS.find((r) => r.value === rangeOption)
    const res = await loadShareCardPayload({
      title: title.trim() || undefined,
      subtitle: subtitle.trim() || undefined,
      customNote: customNote.trim() || undefined,
      benchmarkId: benchmarkId || null,
      rangeDays: rangeDef?.days ?? null
    })
    if (res && !res.ok) {
      setError(res.error === 'VALIDATION_ERROR' ? t('auditFailed') : ipcErrorText(res.error, locale))
    }
  }, [benchmarkId, customNote, loadShareCardPayload, locale, rangeOption, subtitle, t, title])

  useEffect(() => {
    if (!open) return
    setCardTheme(resolvedTheme)
    if (benchmarks.length === 0) {
      void loadBenchmarks()
    }
    void fetchPayload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, locale])

  useEffect(() => {
    if (!open || !shareCardPayload || !canvasRef.current) return
    renderShareCardToCanvas(canvasRef.current, shareCardPayload, cardTheme, colorConvention, locale)
  }, [cardTheme, colorConvention, open, shareCardPayload, locale])

  const handleExportPng = () => {
    const canvas = canvasRef.current
    if (!canvas || !shareCardPayload) return
    try {
      const dataUrl = canvas.toDataURL('image/png')
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = `gildstep-share-card-${shareCardPayload.generatedDate || 'export'}.png`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      pushToast({
        tone: 'ok',
        title: t('exported'),
        description: t('exportHint')
      })
    } catch {
      setError(t('exportFailed'))
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t('title')}
      description={t('description')}
      widthClass="max-w-[920px]"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: 'var(--status-ok)' }}>
            <ShieldCheck size={14} strokeWidth={1.85} />
            <span>{t('privacy')}</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={handleClose} className="fv-btn fv-btn-ghost">
              {t('shell:window.close')}
            </button>
            <button
              type="button"
              disabled={loadingShareCard}
              onClick={() => void fetchPayload()}
              className="fv-btn"
            >
              <RefreshCw size={13} strokeWidth={1.85} className={loadingShareCard ? 'fv-spin' : ''} />
              <span>{t('refresh')}</span>
            </button>
            <button
              type="button"
              disabled={!shareCardPayload || loadingShareCard}
              onClick={handleExportPng}
              className="fv-btn fv-btn-primary"
            >
              <Download size={13.5} strokeWidth={1.9} />
              <span>{t('export')}</span>
            </button>
          </div>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Controls */}
        <div className="space-y-3.5 lg:col-span-5">
          {error ? (
            <div
              role="alert"
              className="rounded-[6px] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--status-danger-soft)',
                borderColor: 'var(--status-danger-border)',
                color: 'var(--status-danger)'
              }}
            >
              {error}
            </div>
          ) : null}

          <div className="flex flex-col gap-1">
            <label htmlFor="share-title" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('cardTitle')}
            </label>
            <input
              id="share-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={60}
              className="fv-input"
              placeholder={t('backend:shareTitle')}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="share-subtitle" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('subtitle')}
            </label>
            <input
              id="share-subtitle"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              maxLength={80}
              className="fv-input"
              placeholder={t('backend:shareSubtitle')}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <label htmlFor="share-range" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('period')}
              </label>
              <select
                id="share-range"
                value={rangeOption}
                onChange={(e) => setRangeOption(e.target.value as RangeOption)}
                className="fv-select"
              >
                {RANGE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {t(`range.${opt.value}`)}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="share-benchmark" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {t('benchmark')}
              </label>
              <select
                id="share-benchmark"
                value={benchmarkId}
                onChange={(e) => setBenchmarkId(e.target.value)}
                className="fv-select"
              >
                <option value="">{t('noBenchmark')}</option>
                {benchmarks
                  .filter((b) => b.active)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {ledgerText(localizeBenchmark(b, locale).name)} ({b.code})
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('theme')}
            </span>
            <div className="fv-segmented w-fit">
              <button
                type="button"
                aria-pressed={cardTheme === 'light'}
                onClick={() => setCardTheme('light')}
                className="fv-segmented-btn"
              >
                {t('light')}
              </button>
              <button
                type="button"
                aria-pressed={cardTheme === 'dark'}
                onClick={() => setCardTheme('dark')}
                className="fv-segmented-btn"
              >
                {t('dark')}
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor="share-note" className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
              {t('note')}
            </label>
            <textarea
              id="share-note"
              rows={3}
              maxLength={140}
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder={t('noteHint')}
              className="w-full rounded-[6px] border p-2 text-[12.5px] leading-[1.45] outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-primary)'
              }}
            />
            <div
              className="flex items-start gap-1.5 rounded-[6px] border px-2.5 py-2 text-[11.5px]"
              style={{
                backgroundColor: 'var(--status-warn-soft)',
                borderColor: 'var(--status-warn-border)',
                color: 'var(--ink-primary)'
              }}
            >
              <AlertTriangle size={13.5} strokeWidth={1.85} className="mt-0.5 shrink-0" style={{ color: 'var(--status-warn)' }} />
              <span>
                <strong>{t('warning')}</strong>{' '}{t('warningDetail')}
              </span>
            </div>
          </div>

          <button
            type="button"
            disabled={loadingShareCard}
            onClick={() => void fetchPayload()}
            className="fv-btn w-full"
          >
            <Sparkles size={13.5} strokeWidth={1.8} />
            <span>{loadingShareCard ? t('generating') : t('apply')}</span>
          </button>

          {shareCardPayload ? (
            <div
              className="rounded-[6px] border p-3 text-[11.5px] space-y-1.5"
              style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
            >
              <div className="flex items-center justify-between">
                <span style={{ color: 'var(--ink-muted)' }}>{t('audit')}</span>
                <Badge tone="ok">{t('noAmounts')}</Badge>
              </div>
              <div className="flex items-center justify-between font-mono-num">
                <span style={{ color: 'var(--ink-muted)' }}>{t('days')}</span>
                <span style={{ color: 'var(--ink-primary)' }}>
                  {formatNumber(locale, shareCardPayload.normalizedNavCurve.length)}
                </span>
              </div>
              <div className="flex items-center justify-between font-mono-num">
                <span style={{ color: 'var(--ink-muted)' }}>{t('categories')}</span>
                <span style={{ color: 'var(--ink-primary)' }}>
                  {formatNumber(locale, shareCardPayload.allocationSlices.length)}
                </span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Right: High-DPI Canvas Preview */}
        <div
          className="flex flex-col items-center justify-center rounded-[8px] border p-3 lg:col-span-7"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-hairline)' }}
        >
          {loadingShareCard && !shareCardPayload ? (
            <div className="py-20 text-[12.5px]" style={{ color: 'var(--ink-muted)' }}>
              {t('loading')}
            </div>
          ) : (
            <canvas
              ref={canvasRef}
              aria-label={t('preview')}
              className="h-auto max-h-[540px] w-full max-w-[420px] rounded-[6px] border"
              style={{ borderColor: 'var(--border-strong)' }}
            />
          )}
        </div>
      </div>
    </Dialog>
  )
}
