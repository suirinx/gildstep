import { Check, Layers, ReceiptText, Wallet } from 'lucide-react'
import type { AccountTrackingMode, AccountType } from '@shared/types/domain'
import { useAppStore } from '../../stores/useAppStore'

export interface TrackingModeOptionDef {
  id: AccountTrackingMode
  titleZh: string
  titleEn: string
  subtitleZh: string
  subtitleEn: string
  effortZh: string
  effortEn: string
  metricsZh: string
  metricsEn: string
  xirrNoteZh: string | null
  xirrNoteEn: string | null
  icon: typeof Wallet
}

export const TRACKING_MODE_OPTIONS: readonly TrackingModeOptionDef[] = [
  {
    id: 'balance_only',
    titleZh: '按余额记录',
    titleEn: 'Balance Only',
    subtitleZh: '适合银行储蓄卡、活期现金、理财余额',
    subtitleEn: 'Best for bank accounts, cash wallets, and savings balances',
    effortZh: '极低维护 · 只需定期更新最新余额',
    effortEn: 'Minimal effort · Update total balance anytime',
    metricsZh: '总资产、现金储备、余额变动趋势',
    metricsEn: 'Total assets, cash reserve, balance history',
    xirrNoteZh: '不完整现金流下将自动隐藏 XIRR 年化收益率',
    xirrNoteEn: 'XIRR is automatically hidden without full cash-flow history',
    icon: Wallet
  },
  {
    id: 'holdings_snapshot',
    titleZh: '按持仓记录',
    titleEn: 'Holdings Snapshot',
    subtitleZh: '适合场外公募基金或快速录入当前持仓',
    subtitleEn: 'Best for mutual funds or quick current-holdings tracking',
    effortZh: '轻量维护 · 录入基准日持仓数量与成本',
    effortEn: 'Light effort · Record current holdings with a baseline date',
    metricsZh: '持仓市值、资产分布、当日盈亏、持仓收益',
    metricsEn: 'Market value, allocation, daily P&L, holding gain',
    xirrNoteZh: '仅凭持仓快照时将隐藏 XIRR 并给出白话说明，避免误导',
    xirrNoteEn: 'XIRR stays hidden with a plain explanation when cash flows are incomplete',
    icon: Layers
  },
  {
    id: 'transactions_full',
    titleZh: '按交易记录',
    titleEn: 'Full Transactions',
    subtitleZh: '适合股票、ETF、港美股及加密资产券商账户',
    subtitleEn: 'Best for stock, ETF, global equity, and crypto brokerages',
    effortZh: '精细完整 · 支持手工记一笔、券商 CSV 与截图识别',
    effortEn: 'Complete · Supports quick entry, broker CSV, and OCR import',
    metricsZh: '精准移动加权成本、已实现盈亏、TWR、XIRR 与完整收益归因',
    metricsEn: 'Exact cost basis, realized P&L, TWR, XIRR & full return attribution',
    xirrNoteZh: null,
    xirrNoteEn: null,
    icon: ReceiptText
  }
] as const

export function recommendTrackingModeForAccountType(accountType: AccountType): AccountTrackingMode {
  switch (accountType) {
    case 'bank':
    case 'cash_wallet':
    case 'credit_card':
      return 'balance_only'
    case 'fund_platform':
      return 'holdings_snapshot'
    case 'broker':
    case 'crypto_exchange':
    case 'other':
    default:
      return 'transactions_full'
  }
}

export interface TrackingModeCardsProps {
  selectedMode: AccountTrackingMode
  onSelectMode: (mode: AccountTrackingMode) => void
  compact?: boolean
}

export function TrackingModeCards({
  selectedMode,
  onSelectMode,
  compact = false
}: TrackingModeCardsProps) {
  const locale = useAppStore((s) => s.localeState.resolvedLocale)
  const isZh = locale === 'zh-CN'

  return (
    <div
      data-testid="tracking-mode-cards"
      role="radiogroup"
      aria-label={isZh ? '账户记账方式' : 'Account tracking mode'}
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
          {isZh ? '默认记账方式' : 'Default Tracking Mode'}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          {isZh ? '单个标的后续可独立覆盖' : 'Can be overridden per holding later'}
        </span>
      </div>

      <div className={compact ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-1 gap-2 sm:grid-cols-3'}>
        {TRACKING_MODE_OPTIONS.map((opt) => {
          const Icon = opt.icon
          const selected = selectedMode === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`tracking-mode-card-${opt.id}`}
              data-selected={selected ? 'true' : 'false'}
              onClick={() => onSelectMode(opt.id)}
              className="flex flex-col items-start gap-1.5 rounded-[var(--radius-md)] border p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: selected ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: selected ? 'var(--accent-border)' : 'var(--border-hairline)',
                color: 'var(--ink-primary)'
              }}
            >
              <div className="flex w-full items-center justify-between gap-1.5">
                <span className="flex items-center gap-1.5">
                  <Icon
                    size={14}
                    strokeWidth={1.85}
                    style={{ color: selected ? 'var(--accent)' : 'var(--ink-muted)' }}
                  />
                  <span className="text-[12.5px] font-semibold">
                    {isZh ? opt.titleZh : opt.titleEn}
                  </span>
                </span>
                {selected ? (
                  <Check size={13} strokeWidth={2.2} style={{ color: 'var(--accent)' }} />
                ) : null}
              </div>

              <p className="text-[11px] leading-[1.45]" style={{ color: 'var(--ink-secondary)' }}>
                {isZh ? opt.subtitleZh : opt.subtitleEn}
              </p>

              {!compact ? (
                <div className="mt-0.5 flex flex-col gap-1 text-[10.5px]" style={{ color: 'var(--ink-muted)' }}>
                  <span>{isZh ? opt.effortZh : opt.effortEn}</span>
                  <span>
                    {isZh ? '可用指标：' : 'Metrics: '}
                    {isZh ? opt.metricsZh : opt.metricsEn}
                  </span>
                </div>
              ) : null}
            </button>
          )
        })}
      </div>

      {(() => {
        const current = TRACKING_MODE_OPTIONS.find((o) => o.id === selectedMode)
        const note = current ? (isZh ? current.xirrNoteZh : current.xirrNoteEn) : null
        if (!note) return null
        return (
          <div
            data-testid="tracking-mode-xirr-notice"
            className="rounded-[var(--radius-sm)] border px-2.5 py-1.5 text-[11px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--ink-secondary)'
            }}
          >
            {note}
          </div>
        )
      })()}
    </div>
  )
}
