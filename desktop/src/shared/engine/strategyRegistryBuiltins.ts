// Pure deterministic Zod-validated Declarative Local Strategy Registry (22 Strategies)
// for Gildstep v1.9.5.
// Strictly filters out provisional bars first, never fabricates scores when fundamentals or
// volume are missing, and combines technical + fundamental + portfolio rebalance lenses.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { z } from 'zod'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import { detectConfirmedCandlestickPatternsPure } from './candlestickPatterns'
import { PRICE_SCALE } from './money'
import { computeTechnicalIndicators } from './technicalIndicators'
import {
  DECLARATIVE_STRATEGY_IDS,
  type ComputeStrategyConsensusOptions,
  type DeclarativeStrategyEvaluation,
  type DeclarativeStrategyId,
  type FundamentalsSnapshotRecord,
  type InstrumentStrategiesAndPatternsResult,
  type Market,
  type OhlcvBarRecord,
  type StrategyConsensusStance,
  type StrategyConsensusSummary,
  type StrategyEvaluationBias,
  type StrategyPosteriorWeightEntry,
  type StrategyPosteriorWeightsMap,
  type TechnicalBuyZoneSignal
} from '../types/domain'

export { DECLARATIVE_STRATEGY_IDS }
export type {
  ComputeStrategyConsensusOptions,
  DeclarativeStrategyEvaluation,
  DeclarativeStrategyId,
  InstrumentStrategiesAndPatternsResult,
  StrategyConsensusStance,
  StrategyConsensusSummary,
  StrategyEvaluationBias,
  StrategyPosteriorWeightEntry,
  StrategyPosteriorWeightsMap
}

export const DECLARATIVE_STRATEGY_CATEGORIES = [
  'trend',
  'mean_reversion',
  'breakout',
  'fundamental',
  'portfolio'
] as const

export type DeclarativeStrategyCategory = (typeof DECLARATIVE_STRATEGY_CATEGORIES)[number]

export const declarativeStrategyDefinitionSchema = z.object({
  strategyId: z.enum(DECLARATIVE_STRATEGY_IDS),
  nameEn: z.string().min(2).max(120),
  nameZh: z.string().min(2).max(120),
  category: z.enum(DECLARATIVE_STRATEGY_CATEGORIES),
  minBars: z.number().int().min(0).max(500),
  requiresFundamentals: z.boolean(),
  descriptionEn: z.string().min(8).max(400),
  descriptionZh: z.string().min(4).max(400),
  invalidationEn: z.string().min(8).max(300),
  invalidationZh: z.string().min(4).max(300)
})

export type DeclarativeStrategyDefinition = z.infer<typeof declarativeStrategyDefinitionSchema>

export interface EvaluateDeclarativeStrategiesInput {
  symbol: string
  market: Market
  bars: readonly OhlcvBarRecord[]
  fundamentals?: FundamentalsSnapshotRecord | null
  currentWeightBps?: number | null
  targetWeightBps?: number | null
  locale?: AppLocale
  nowIso?: string
}

export const BUILTIN_DECLARATIVE_STRATEGIES: readonly DeclarativeStrategyDefinition[] = z
  .array(declarativeStrategyDefinitionSchema)
  .length(22)
  .parse([
    {
      strategyId: 'ma_golden_cross',
      nameEn: 'MA5/MA20 Golden Cross',
      nameZh: 'MA5/MA20 均线金叉',
      category: 'trend',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Detects a fresh MA5 crossover above MA20 while medium-term trend remains constructive (MA20 >= MA60).',
      descriptionZh: '识别 MA5 上穿 MA20 且中期均线维持多头结构（MA20 >= MA60）的趋势启动信号。',
      invalidationEn: 'Invalidated if daily close falls below MA20 or MA5 crosses back below MA20.',
      invalidationZh: '若日线收盘有效跌破 MA20 或 MA5 再度死叉 MA20，则策略失效。'
    },
    {
      strategyId: 'rsi_mean_reversion',
      nameEn: 'RSI14 Mean Reversion',
      nameZh: 'RSI14 超卖企稳回归',
      category: 'mean_reversion',
      minBars: 20,
      requiresFundamentals: false,
      descriptionEn:
        'Flags oversold pullbacks (RSI14 <= 35) once price or momentum shows initial stabilization.',
      descriptionZh: '监测 RSI14 进入超卖区间（<= 35）并伴随止跌企稳迹象的均值回归窗口。',
      invalidationEn: 'Invalidated if price breaks recent swing low on expanding volume with RSI14 turning down.',
      invalidationZh: '若放量跌破近期低点且 RSI14 继续下行钝化，则企稳假设失效。'
    },
    {
      strategyId: 'volume_breakout',
      nameEn: '20-Day Volume Breakout',
      nameZh: '20日放量突破',
      category: 'breakout',
      minBars: 21,
      requiresFundamentals: false,
      descriptionEn:
        'Confirms a bullish close above the prior 20-day high backed by verified volume >= 1.5x 20-day average.',
      descriptionZh: '确认阳线收盘突破前 20 日高点，且经验证成交量达到 20 日均量的 1.5 倍及以上。',
      invalidationEn: 'Invalidated if price closes back inside the prior 20-day range within 3 sessions.',
      invalidationZh: '若 3 个交易日内收盘回落至前 20 日高点下方，则判定为假突破。'
    },
    {
      strategyId: 'shrink_pullback',
      nameEn: 'Uptrend Shrink-Volume Pullback',
      nameZh: '多头缩量回踩',
      category: 'trend',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Identifies orderly pullbacks within 3% of MA20 during an uptrend (MA20 > MA60) on volume <= 0.8x avg20.',
      descriptionZh: '在上升趋势（MA20 > MA60）中捕捉回踩 MA20 上下 3% 区间且量能萎缩至 0.8 倍均量以内的低吸窗口。',
      invalidationEn: 'Invalidated if price breaks below MA20 on heavy volume (> 1.3x avg20) or MA20 drops below MA60.',
      invalidationZh: '若放量（> 1.3 倍均量）跌破 MA20 或 MA20 拐头下穿 MA60，则回踩结构破坏。'
    },
    {
      strategyId: 'bollinger_squeeze',
      nameEn: 'Bollinger Volatility Squeeze',
      nameZh: '布林带极度收口',
      category: 'breakout',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Highlights volatility compression when 20-day Bollinger bandwidth ranks in the lowest 25% of the last 60 sessions.',
      descriptionZh: '当 20 日布林带带宽压缩至近 60 日最低 25% 分位区间时，提示变盘突破前夕。',
      invalidationEn: 'Invalidated if squeeze resolves downward with a confirmed close below the lower Bollinger band.',
      invalidationZh: '若带宽扩张方向向下并有效跌破布林带下轨，则看多突破预期失效。'
    },
    {
      strategyId: 'turtle_donchian',
      nameEn: 'Turtle 20-Day Donchian Breakout',
      nameZh: '海龟 20 日唐奇安突破',
      category: 'trend',
      minBars: 21,
      requiresFundamentals: false,
      descriptionEn:
        'Classic trend-following breakout triggered when confirmed close reaches or exceeds the prior 20-day Donchian high.',
      descriptionZh: '经典海龟趋势突破规则：确认收盘价站上前 20 日唐奇安通道上轨。',
      invalidationEn: 'Invalidated if confirmed close falls below the 10-day Donchian channel low.',
      invalidationZh: '若确认收盘价跌破 10 日唐奇安通道下轨，则触发趋势止损离场。'
    },
    {
      strategyId: 'vcp_breakout',
      nameEn: 'VCP Volatility Contraction Breakout',
      nameZh: 'VCP 波动收敛突破',
      category: 'breakout',
      minBars: 45,
      requiresFundamentals: false,
      descriptionEn:
        'Detects progressive price amplitude contraction across 3 sequential sub-windows followed by a pivot breakout close.',
      descriptionZh: '识别连续 3 个子周期振幅逐级收敛后的右侧枢轴突破走势。',
      invalidationEn: 'Invalidated if price falls back below the tightest contraction window low.',
      invalidationZh: '若收盘跌破最后一段收敛区间的最低价，则 VCP 形态失效。'
    },
    {
      strategyId: 'growth_quality',
      nameEn: 'Quality Growth (GARP)',
      nameZh: '高质量成长（GARP）',
      category: 'fundamental',
      minBars: 0,
      requiresFundamentals: true,
      descriptionEn:
        'Evaluates verified ROE, positive PE-TTM valuation discipline, and PB reasonableness without fabricating missing metrics.',
      descriptionZh: '基于真实 ROE、合理市盈率 PE-TTM 与市净率 PB 评估高质量成长性，缺失数据严格降级披露。',
      invalidationEn: 'Invalidated if ROE falls below 10%, earnings turn negative, or PE-TTM exceeds 45x.',
      invalidationZh: '若 ROE 回落至 10% 以下、盈利转负或 PE-TTM 升破 45 倍，则基本面逻辑弱化。'
    },
    {
      strategyId: 'low_vol_dividend',
      nameEn: 'Low-Volatility Dividend',
      nameZh: '低波高股息防御',
      category: 'fundamental',
      minBars: 20,
      requiresFundamentals: true,
      descriptionEn:
        'Combines verified dividend yield (>= 3.0%) with annualized daily volatility <= 25% for defensive cashflow allocation.',
      descriptionZh: '结合真实股息率（>= 3.0%）与年化波动率（<= 25%）筛选低波防御型现金流标的。',
      invalidationEn: 'Invalidated if dividend yield drops below 2.5% or annualized volatility expands above 30%.',
      invalidationZh: '若股息率降至 2.5% 以下或年化波动率扩大至 30% 以上，则低波防御属性弱化。'
    },
    {
      strategyId: 'portfolio_rebalance',
      nameEn: 'Portfolio Target Rebalance',
      nameZh: '组合目标权重再平衡',
      category: 'portfolio',
      minBars: 0,
      requiresFundamentals: false,
      descriptionEn:
        'Aligns portfolio target-weight drift (currentWeightBps - targetWeightBps) with technical buy-zone discipline.',
      descriptionZh: '结合组合当前权重与目标权重偏离度（bps）及技术面买点区间，给出纪律化再平衡信号。',
      invalidationEn: 'Invalidated once weight drift returns within +-2.00% of target or target allocation changes.',
      invalidationZh: '当权重偏离回归目标 +-2.00% 以内或组合目标配置调整时，再平衡触发解除。'
    },
    {
      strategyId: 'vcp_volatility_contraction',
      nameEn: 'VCP Volatility Contraction Breakout',
      nameZh: 'VCP 波动收缩突破',
      category: 'breakout',
      minBars: 40,
      requiresFundamentals: false,
      descriptionEn:
        'Detects contracting 10-day vs 30-day ATR/range paired with pre-pivot volume dry-up and an upward breakout close above the pivot high.',
      descriptionZh: '识别 10 日相对 30 日真实波幅与振幅收缩、突破前量能枯竭并放量站上枢轴高点的 VCP 突破结构。',
      invalidationEn: 'Invalidated if daily close falls back below the 10-day contraction base low.',
      invalidationZh: '若日线收盘跌破近 10 日收敛底座最低价，则波动收缩突破结构失效。'
    },
    {
      strategyId: 'bollinger_squeeze_release',
      nameEn: 'Bollinger Band Squeeze Release',
      nameZh: '布林带收口突破',
      category: 'breakout',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Flags directional close breakouts immediately following 20-day Bollinger bandwidth compression below its 60-day median.',
      descriptionZh: '监测 20 日布林带带宽压缩至近 60 日中位数以下后的方向性收盘突破信号。',
      invalidationEn: 'Invalidated if price reverses back inside the Bollinger middle band within 3 sessions.',
      invalidationZh: '若 3 个交易日内收盘回落至布林带中轨下方，则收口突破判定失效。'
    },
    {
      strategyId: 'turtle_donchian_breakout',
      nameEn: 'Turtle Donchian Channel Breakout',
      nameZh: '海龟唐奇安通道突破',
      category: 'breakout',
      minBars: 56,
      requiresFundamentals: false,
      descriptionEn:
        'Evaluates dual-system 20-day and 55-day Donchian channel high breakouts with strict 10-day channel low invalidation.',
      descriptionZh: '同时评估 20 日与 55 日海龟唐奇安通道上轨突破，并以 10 日通道下轨作为严格离场止损位。',
      invalidationEn: 'Invalidated if daily close breaks below the prior 10-day Donchian channel low.',
      invalidationZh: '若日线收盘跌破前 10 日唐奇安通道最低价，则海龟突破失效离场。'
    },
    {
      strategyId: 'shrink_volume_pullback',
      nameEn: 'Shrink-Volume Trend Pullback',
      nameZh: '多头缩量回踩',
      category: 'trend',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Identifies constructive pullbacks near MA10 or MA20 inside an intact uptrend (MA20 >= MA60) with volume below 70% of 20-day average.',
      descriptionZh: '在多头趋势（MA20 >= MA60）中捕捉回踩 MA10/MA20 支撑且成交量萎缩至 20 日均量 70% 以下的低吸窗口。',
      invalidationEn: 'Invalidated if price breaks below MA20 on expanding volume or MA20 crosses below MA60.',
      invalidationZh: '若放量有效跌破 MA20 或 MA20 下穿 MA60，则多头缩量回踩逻辑失效。'
    },
    {
      strategyId: 'bottom_volume_accumulation',
      nameEn: 'Bottom Volume Accumulation',
      nameZh: '底部放量吸筹',
      category: 'mean_reversion',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Detects positive-close volume thrust (>= 1.8x 20-day average) emerging inside the bottom 25% of the 60-day price range.',
      descriptionZh: '识别股价处于近 60 日区间底部 25% 分位内、出现 1.8 倍以上 20 日均量阳线放量吸筹的特征。',
      invalidationEn: 'Invalidated if price breaks below the 60-day range low on heavy selling volume.',
      invalidationZh: '若后续放量跌破近 60 日区间低点，则底部吸筹假设失效。'
    },
    {
      strategyId: 'box_range_oscillation',
      nameEn: 'Box Range Low-Buy Oscillation',
      nameZh: '箱体震荡低吸',
      category: 'mean_reversion',
      minBars: 40,
      requiresFundamentals: false,
      descriptionEn:
        'Identifies flat MA20 consolidation inside a bounded 40-day channel when price enters the lower 25% support band.',
      descriptionZh: '在 MA20 走平且近 40 日箱体振幅受控的震荡结构中，捕捉价格回落至箱体下沿 25% 支撑区的低吸时机。',
      invalidationEn: 'Invalidated if daily close breaks decisively below the 40-day box support floor.',
      invalidationZh: '若日线收盘有效跌破 40 日箱体下沿支撑位，则箱体低吸失效。'
    },
    {
      strategyId: 'one_yang_three_yin',
      nameEn: 'One-Yang Piercing Multi-MA',
      nameZh: '一阳穿多线',
      category: 'breakout',
      minBars: 21,
      requiresFundamentals: false,
      descriptionEn:
        'Detects a decisive bullish candle opening below and closing above the MA5/MA10/MA20 cluster backed by >= 1.3x 20-day average volume.',
      descriptionZh: '识别单根实体阳线开盘低于且收盘站上 MA5/MA10/MA20 均线簇，并伴随 1.3 倍及以上均量确认的启动形态。',
      invalidationEn: 'Invalidated if price closes back below the bullish breakout candle opening low.',
      invalidationZh: '若后续收盘跌破该放量阳线开盘价或最低价，则一阳穿多线形态失效。'
    },
    {
      strategyId: 'chan_divergence_pivot',
      nameEn: 'Pivot Structure MACD Divergence',
      nameZh: '缠论中枢背驰结构',
      category: 'mean_reversion',
      minBars: 45,
      requiresFundamentals: false,
      descriptionEn:
        'Detects lower price swing lows paired with higher MACD histogram troughs (bullish pivot divergence) or bearish divergence at highs.',
      descriptionZh: '识别价格创波段新低而 MACD 柱状图底背离抬升的底部中枢背驰，或高位顶背驰风险结构。',
      invalidationEn: 'Invalidated if price makes a new low with MACD histogram expanding deeper negative.',
      invalidationZh: '若价格再创新低且 MACD 绿柱同步放大创新低，则背驰反转假设失效。'
    },
    {
      strategyId: 'wave_impulse_pullback',
      nameEn: 'Impulse Wave Fib Retracement',
      nameZh: '波浪主升回撤',
      category: 'trend',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Tracks a rising 60-day impulse wave pulling back cleanly into the 38.2%-61.8% Fibonacci retracement support zone.',
      descriptionZh: '跟踪近 60 日主升浪完成后有序回撤至 38.2%-61.8% 斐波那契黄金分割支撑带的二次上车窗口。',
      invalidationEn: 'Invalidated if retracement breaks deeper than 61.8% of the prior 60-day impulse wave.',
      invalidationZh: '若回撤幅度有效击穿主升浪 61.8% 斐波那契分位，则主升回撤结构破坏。'
    },
    {
      strategyId: 'momentum_quality_rank',
      nameEn: 'Quality Momentum Composite',
      nameZh: '高质量动量复合',
      category: 'fundamental',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Combines positive 60D/120D price momentum, controlled 60D annualized volatility, and verified ROE quality when fundamentals are present.',
      descriptionZh: '综合正向 60 日/120 日动量、低 60 日年化波动率及已验证 ROE 盈利质量（缺失基本面时透明披露不臆造）。',
      invalidationEn: 'Invalidated if 60D momentum turns negative, volatility spikes above 35%, or verified ROE drops below 10%.',
      invalidationZh: '若 60 日动量转负、年化波动率升破 35% 或已验证 ROE 低于 10%，则复合因子失效。'
    },
    {
      strategyId: 'dragon_head_leader',
      nameEn: 'Leading Strength Breakout',
      nameZh: '强势领涨龙头',
      category: 'trend',
      minBars: 60,
      requiresFundamentals: false,
      descriptionEn:
        'Flags leading relative strength with strong 20-day return, price holding within 5% of the 60-day high, and rising MA5/MA10 alignment.',
      descriptionZh: '识别 20 日涨幅强劲、价格保持在近 60 日高点 5% 以内且 MA5/MA10 同步向上发散的强势领涨结构。',
      invalidationEn: 'Invalidated if price drops more than 8% from 60D high or MA5 crosses below MA10.',
      invalidationZh: '若自 60 日高点回撤超 8% 或 MA5 死叉 MA10，则强势领涨动能减弱。'
    },
    {
      strategyId: 'expectation_repricing_catalyst',
      nameEn: 'Valuation & Volume Repricing',
      nameZh: '业绩催化预期差',
      category: 'breakout',
      minBars: 21,
      requiresFundamentals: false,
      descriptionEn:
        'Detects gap-up or >= 2.0x volume expansion breaking the 20-day range paired with reasonable valuation and non-overheated RSI.',
      descriptionZh: '捕捉向上跳空或 2 倍及以上放量突破 20 日区间、同时估值处于合理带且 RSI 未过热的预期差重估信号。',
      invalidationEn: 'Invalidated if gap/breakout is fully filled downward or RSI enters extreme overbought reversal.',
      invalidationZh: '若跳空缺口被向下完全回补或放量突破回落至前 20 日区间内，则催化重估失效。'
    }
  ])

export interface NormalizedConfirmedBar {
  barDate: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

export const EPS = 1e-9

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

export function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function normalizeConfirmedBars(bars: readonly OhlcvBarRecord[]): {
  confirmedRecords: OhlcvBarRecord[]
  normalized: NormalizedConfirmedBar[]
} {
  const byDateRecord = new Map<string, OhlcvBarRecord>()
  const byDateNorm = new Map<string, NormalizedConfirmedBar>()

  for (const bar of bars) {
    if (!bar || bar.barStatus === 'provisional') continue
    if (typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
    if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue

    const close = bar.closeScaled / PRICE_SCALE
    const open =
      Number.isFinite(bar.openScaled) && bar.openScaled > 0 ? bar.openScaled / PRICE_SCALE : close
    const rawHigh =
      Number.isFinite(bar.highScaled) && bar.highScaled > 0 ? bar.highScaled / PRICE_SCALE : close
    const rawLow =
      Number.isFinite(bar.lowScaled) && bar.lowScaled > 0 ? bar.lowScaled / PRICE_SCALE : close
    const high = Math.max(rawHigh, open, close, rawLow)
    const low = Math.min(rawLow, open, close, rawHigh)
    const volume =
      bar.volume !== null &&
      bar.volume !== undefined &&
      Number.isFinite(bar.volume) &&
      bar.volume > 0
        ? bar.volume
        : null

    byDateRecord.set(bar.barDate, bar)
    byDateNorm.set(bar.barDate, { barDate: bar.barDate, open, high, low, close, volume })
  }

  const dates = Array.from(byDateNorm.keys()).sort((a, b) => a.localeCompare(b))
  return {
    confirmedRecords: dates.map((d) => byDateRecord.get(d)!),
    normalized: dates.map((d) => byDateNorm.get(d)!)
  }
}

function computePrior20AvgVolume(bars: readonly NormalizedConfirmedBar[], index: number): number | null {
  if (index < 20) return null
  let sum = 0
  let count = 0
  for (let i = index - 20; i < index; i += 1) {
    const v = bars[i].volume
    if (v !== null && v > 0) {
      sum += v
      count += 1
    }
  }
  if (count < 15 || sum <= 0) return null
  return sum / count
}

function computeWindowBounds(
  bars: readonly NormalizedConfirmedBar[],
  start: number,
  endExclusive: number
): { high: number; low: number; amplitude: number } {
  let high = -Infinity
  let low = Infinity
  for (let i = start; i < endExclusive; i += 1) {
    if (bars[i].high > high) high = bars[i].high
    if (bars[i].low < low) low = bars[i].low
  }
  const amplitude = low > EPS && Number.isFinite(high) && Number.isFinite(low) ? (high - low) / low : 0
  return { high, low, amplitude }
}

function computeAnnualizedVolatilityPct(bars: readonly NormalizedConfirmedBar[]): number | null {
  if (bars.length < 20) return null
  const window = bars.slice(-61)
  const returns: number[] = []
  for (let i = 1; i < window.length; i += 1) {
    const prev = window[i - 1].close
    const curr = window[i].close
    if (prev > EPS && curr > EPS) {
      returns.push((curr - prev) / prev)
    }
  }
  if (returns.length < 19) return null
  const mean = returns.reduce((acc, r) => acc + r, 0) / returns.length
  let varianceSum = 0
  for (const r of returns) {
    const diff = r - mean
    varianceSum += diff * diff
  }
  const stdDev = Math.sqrt(varianceSum / Math.max(1, returns.length - 1))
  return roundTo(stdDev * Math.sqrt(252) * 100, 2)
}

function computeAverageTrueRangeWindow(
  bars: readonly NormalizedConfirmedBar[],
  start: number,
  endExclusive: number
): number | null {
  const safeStart = Math.max(1, start)
  if (endExclusive <= safeStart || endExclusive > bars.length) return null
  let sum = 0
  let count = 0
  for (let i = safeStart; i < endExclusive; i += 1) {
    const prevClose = bars[i - 1].close
    const b = bars[i]
    const tr = Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose))
    if (Number.isFinite(tr) && b.close > EPS) {
      sum += tr / b.close
      count += 1
    }
  }
  return count > 0 ? sum / count : null
}

function computeAverageVolumeWindow(
  bars: readonly NormalizedConfirmedBar[],
  start: number,
  endExclusive: number,
  minValidCount: number
): number | null {
  if (start < 0 || endExclusive > bars.length || endExclusive <= start) return null
  let sum = 0
  let count = 0
  for (let i = start; i < endExclusive; i += 1) {
    const v = bars[i].volume
    if (v !== null && v > 0) {
      sum += v
      count += 1
    }
  }
  if (count < minValidCount || sum <= 0) return null
  return sum / count
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return (sorted[mid - 1] + sorted[mid]) / 2
}

const POSTERIOR_WEIGHT_MIN = 0.5
const POSTERIOR_WEIGHT_MAX = 1.5
const POSTERIOR_WEIGHT_NEUTRAL = 1.0
const POSTERIOR_MIN_SAMPLE_SUFFICIENT = 10

export interface StrategyConsensusInputItem {
  strategyId?: string
  category?: DeclarativeStrategyCategory
  triggered: boolean
  score: number
  evidence?: readonly string[]
  missingDataNotes?: readonly string[]
  status?: 'evaluated' | 'unavailable'
  bias?: StrategyEvaluationBias
}

export function classifyStrategyEvaluationBias(
  evaluation: StrategyConsensusInputItem
): StrategyEvaluationBias {
  if (evaluation.status === 'unavailable' || evaluation.bias === 'unavailable') {
    return 'unavailable'
  }
  if (
    evaluation.bias === 'bullish' ||
    evaluation.bias === 'neutral' ||
    evaluation.bias === 'bearish'
  ) {
    return evaluation.bias
  }
  const missingCount = evaluation.missingDataNotes?.length ?? 0
  const evidenceCount = evaluation.evidence?.length ?? 0
  if (!evaluation.triggered && evaluation.score <= 0 && missingCount > 0 && evidenceCount === 0) {
    return 'unavailable'
  }
  if (evaluation.triggered || evaluation.score >= 65) {
    return 'bullish'
  }
  if (evaluation.score <= 30) {
    return 'bearish'
  }
  return 'neutral'
}

/**
 * Pure consensus aggregator across built-in and custom declarative strategy evaluations.
 * Computes both backward-compatible unweighted counts/scorePct and Beta-Binomial
 * posterior-weighted consensus metrics bounded in `[0.5, 1.5]`, strictly enforcing a
 * neutral `1.00x` fallback whenever `evaluatedSamples < 10` (or uncalibrated).
 */
export function computeStrategyConsensus(
  evaluations: readonly StrategyConsensusInputItem[],
  options?: ComputeStrategyConsensusOptions
): StrategyConsensusSummary {
  const weightsMap = options?.weightsByStrategyId ?? null
  const minSampleSufficient = Math.max(
    1,
    Math.trunc(
      Number.isFinite(options?.minSampleSufficient)
        ? options!.minSampleSufficient!
        : POSTERIOR_MIN_SAMPLE_SUFFICIENT
    )
  )

  let bullishCount = 0
  let neutralCount = 0
  let bearishCount = 0
  let unavailableCount = 0

  let bullishWeight = 0
  let neutralWeight = 0
  let bearishWeight = 0
  let totalWeight = 0
  let calibratedStrategyCount = 0
  const appliedWeightsById: Record<string, number> = {}

  for (const item of evaluations) {
    const bias = classifyStrategyEvaluationBias(item)
    const rawEntry =
      item.strategyId && weightsMap ? weightsMap[item.strategyId] : undefined
    const samples =
      rawEntry && Number.isFinite(rawEntry.evaluatedSamples)
        ? Math.max(0, Math.trunc(rawEntry.evaluatedSamples))
        : 0
    const isCalibrated = Boolean(
      rawEntry && samples >= minSampleSufficient && Number.isFinite(rawEntry.weight)
    )
    const appliedWeight = isCalibrated
      ? roundTo(clamp(rawEntry!.weight, POSTERIOR_WEIGHT_MIN, POSTERIOR_WEIGHT_MAX), 4)
      : POSTERIOR_WEIGHT_NEUTRAL

    if (item.strategyId) {
      appliedWeightsById[item.strategyId] = appliedWeight
    }

    switch (bias) {
      case 'bullish':
        bullishCount += 1
        bullishWeight += appliedWeight
        totalWeight += appliedWeight
        if (isCalibrated) calibratedStrategyCount += 1
        break
      case 'bearish':
        bearishCount += 1
        bearishWeight += appliedWeight
        totalWeight += appliedWeight
        if (isCalibrated) calibratedStrategyCount += 1
        break
      case 'neutral':
        neutralCount += 1
        neutralWeight += appliedWeight
        totalWeight += appliedWeight
        if (isCalibrated) calibratedStrategyCount += 1
        break
      case 'unavailable':
      default:
        unavailableCount += 1
        break
    }
  }

  const total = evaluations.length
  const evaluated = total - unavailableCount

  if (evaluated <= 0 || totalWeight <= EPS) {
    return {
      total,
      evaluated: 0,
      bullishCount: 0,
      neutralCount: 0,
      bearishCount: 0,
      unavailableCount,
      overallStance: 'insufficient',
      scorePct: 0,
      weightedScorePct: 0,
      weightedBullishShare: 0,
      weightedBearishShare: 0,
      weightedStance: 'insufficient',
      calibratedStrategyCount: 0,
      appliedWeightsById
    }
  }

  const scorePct = clamp(
    Math.round(((bullishCount + neutralCount * 0.5) / evaluated) * 100),
    0,
    100
  )

  let overallStance: StrategyConsensusStance = 'neutral'
  if (bullishCount > bearishCount && scorePct >= 55) {
    overallStance = 'bullish'
  } else if (bearishCount > bullishCount && scorePct <= 45) {
    overallStance = 'bearish'
  }

  const weightedBullishShare = roundTo(clamp(bullishWeight / totalWeight, 0, 1), 4)
  const weightedBearishShare = roundTo(clamp(bearishWeight / totalWeight, 0, 1), 4)
  const weightedScorePct = clamp(
    Math.round(((bullishWeight + neutralWeight * 0.5) / totalWeight) * 100),
    0,
    100
  )

  let weightedStance: StrategyConsensusStance = 'neutral'
  if (bullishWeight > bearishWeight + EPS && weightedScorePct >= 55) {
    weightedStance = 'bullish'
  } else if (bearishWeight > bullishWeight + EPS && weightedScorePct <= 45) {
    weightedStance = 'bearish'
  }

  return {
    total,
    evaluated,
    bullishCount,
    neutralCount,
    bearishCount,
    unavailableCount,
    overallStance,
    scorePct,
    weightedScorePct,
    weightedBullishShare,
    weightedBearishShare,
    weightedStance,
    calibratedStrategyCount,
    appliedWeightsById
  }
}

function describeBuyZone(signal: TechnicalBuyZoneSignal, locale: AppLocale): string {
  const isEn = locale === 'en'
  switch (signal) {
    case 'oversold_pullback':
      return isEn ? 'oversold pullback' : '超卖回踩区'
    case 'trend_pullback':
      return isEn ? 'trend pullback' : '趋势低吸区'
    case 'breakout_watch':
      return isEn ? 'breakout watch' : '突破观察区'
    case 'overextended_chase_risk':
      return isEn ? 'overextended chase risk' : '高位追高风险区'
    case 'downtrend_caution':
      return isEn ? 'downtrend caution' : '下行趋势谨慎区'
    case 'neutral':
    default:
      return isEn ? 'neutral zone' : '中性观察区'
  }
}

function getStrategyMeta(
  def: DeclarativeStrategyDefinition,
  locale: AppLocale
): { name: string; invalidation: string } {
  return {
    name: locale === 'en' ? def.nameEn : def.nameZh,
    invalidation: locale === 'en' ? def.invalidationEn : def.invalidationZh
  }
}

/**
 * Evaluates all 22 built-in declarative local strategies and confirmed candlestick patterns
 * strictly over confirmed OHLCV bars (`barStatus !== 'provisional'`).
 */
export function evaluateDeclarativeStrategiesPure(
  input: EvaluateDeclarativeStrategiesInput
): InstrumentStrategiesAndPatternsResult {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const generatedAt = input.nowIso ?? new Date().toISOString()

  // Filter out provisional bars FIRST before any indicator, pattern, or strategy computation.
  const { confirmedRecords, normalized } = normalizeConfirmedBars(input.bars)
  const confirmedBarCount = normalized.length
  const asOfDate = confirmedBarCount > 0 ? normalized[confirmedBarCount - 1].barDate : null

  const { series, snapshot } = computeTechnicalIndicators({
    symbol: input.symbol,
    market: input.market,
    bars: confirmedRecords
  })

  const patterns = detectConfirmedCandlestickPatternsPure(confirmedRecords, {
    lookbackBars: 15,
    locale
  })

  const lastIdx = confirmedBarCount - 1
  const lastBar = confirmedBarCount > 0 ? normalized[lastIdx] : null
  const prevBar = confirmedBarCount >= 2 ? normalized[lastIdx - 1] : null
  const avgVol20 = lastIdx >= 20 ? computePrior20AvgVolume(normalized, lastIdx) : null
  const volRatio20 =
    lastBar !== null && lastBar.volume !== null && avgVol20 !== null && avgVol20 > EPS
      ? roundTo(lastBar.volume / avgVol20, 2)
      : null

  const fundamentals = input.fundamentals ?? null
  const fundamentalsUsed =
    fundamentals !== null &&
    (isFiniteNumber(fundamentals.peTtm) ||
      isFiniteNumber(fundamentals.pbRatio) ||
      isFiniteNumber(fundamentals.roePct) ||
      isFiniteNumber(fundamentals.dividendYieldPct))

  const defById = new Map<DeclarativeStrategyId, DeclarativeStrategyDefinition>(
    BUILTIN_DECLARATIVE_STRATEGIES.map((d) => [d.strategyId, d])
  )

  const strategies: DeclarativeStrategyEvaluation[] = []

  // 1. ma_golden_cross
  {
    const def = defById.get('ma_golden_cross')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (
      confirmedBarCount < def.minBars ||
      snapshot.ma5 === null ||
      snapshot.ma20 === null ||
      snapshot.ma60 === null
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars (currently ${confirmedBarCount}).`
          : `至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const ma5 = snapshot.ma5
      const ma20 = snapshot.ma20
      const ma60 = snapshot.ma60
      let crossedRecently = false
      const lookStart = Math.max(0, lastIdx - 3)
      for (let j = lookStart; j < lastIdx; j += 1) {
        const pt = series[j]
        if (pt.ma5 !== null && pt.ma20 !== null && pt.ma5 <= pt.ma20 + EPS) {
          crossedRecently = true
          break
        }
      }
      const ma5AboveMa20 = ma5 > ma20 + EPS
      const ma20AboveEqMa60 = ma20 >= ma60 - EPS
      const triggered = ma5AboveMa20 && crossedRecently && ma20AboveEqMa60

      if (triggered) {
        evidence.push(
          isEn
            ? `Fresh MA5 (${roundTo(ma5, 2)}) golden cross above MA20 (${roundTo(ma20, 2)}) with MA20 >= MA60 (${roundTo(ma60, 2)}).`
            : `MA5（${roundTo(ma5, 2)}）近期上穿 MA20（${roundTo(ma20, 2)}），且 MA20 >= MA60（${roundTo(ma60, 2)}）。`
        )
      } else if (ma5AboveMa20 && ma20AboveEqMa60) {
        evidence.push(
          isEn
            ? `MA5 (${roundTo(ma5, 2)}) remains above MA20 (${roundTo(ma20, 2)}) >= MA60 (${roundTo(ma60, 2)}), but no fresh crossover in the last 3 bars.`
            : `MA5（${roundTo(ma5, 2)}）延续位于 MA20（${roundTo(ma20, 2)}）及 MA60（${roundTo(ma60, 2)}）上方，近 3 日无新金叉。`
        )
      } else {
        evidence.push(
          isEn
            ? `MA alignment does not satisfy golden cross filter (MA5=${roundTo(ma5, 2)}, MA20=${roundTo(ma20, 2)}, MA60=${roundTo(ma60, 2)}).`
            : `当前均线结构未满足金叉条件（MA5=${roundTo(ma5, 2)}，MA20=${roundTo(ma20, 2)}，MA60=${roundTo(ma60, 2)}）。`
        )
      }

      if (volRatio20 === null) {
        missingDataNotes.push(
          isEn
            ? 'Verified 20-day volume baseline unavailable for crossover confirmation.'
            : '缺少经验证的 20 日量能基准，无法辅助确认金叉放量程度。'
        )
      } else {
        evidence.push(
          isEn
            ? `Latest volume ratio vs 20-day average: ${volRatio20.toFixed(2)}x.`
            : `最新成交量为 20 日均量的 ${volRatio20.toFixed(2)} 倍。`
        )
      }

      let score = 22
      if (triggered) {
        score = 76
        if (lastBar && lastBar.close > ma5) score += 8
        if (snapshot.ma10 !== null && ma5 > snapshot.ma10 && snapshot.ma10 >= ma20) score += 6
        if (volRatio20 !== null && volRatio20 >= 1.1) score += 8
      } else if (ma5AboveMa20 && ma20AboveEqMa60) {
        score = 54
      } else if (ma5AboveMa20 && crossedRecently) {
        score = 45
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? (volRatio20 !== null ? 'high' : 'medium') : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 2. rsi_mean_reversion
  {
    const def = defById.get('rsi_mean_reversion')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || snapshot.rsi14 === null || !lastBar || !prevBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for RSI14 (currently ${confirmedBarCount}).`
          : `计算 RSI14 至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const rsi14 = snapshot.rsi14
      const prevRsi14 = lastIdx >= 1 ? series[lastIdx - 1].rsi14 : null
      const inOversold =
        rsi14 <= 35 + EPS ||
        (prevRsi14 !== null && prevRsi14 <= 35 + EPS && rsi14 <= 38 + EPS && rsi14 >= prevRsi14)
      const stabilized =
        lastBar.close >= prevBar.close * 0.995 ||
        lastBar.close >= lastBar.open ||
        (prevRsi14 !== null && rsi14 >= prevRsi14)

      const triggered = inOversold && stabilized

      evidence.push(
        isEn
          ? `RSI14 is ${roundTo(rsi14, 2)}${prevRsi14 !== null ? ` (prior ${roundTo(prevRsi14, 2)})` : ''}.`
          : `当前 RSI14 为 ${roundTo(rsi14, 2)}${prevRsi14 !== null ? `（前值 ${roundTo(prevRsi14, 2)}）` : ''}。`
      )

      if (triggered) {
        evidence.push(
          isEn
            ? 'Oversold threshold (<= 35) met with price/momentum stabilization.'
            : '已进入超卖区（<= 35）并出现价格或动量止跌企稳特征。'
        )
      } else if (inOversold && !stabilized) {
        evidence.push(
          isEn
            ? 'RSI14 is oversold, but price is still declining without stabilization confirmation.'
            : 'RSI14 处于超卖区，但价格仍持续下探，尚未出现止跌企稳确认。'
        )
      } else {
        evidence.push(
          isEn
            ? 'RSI14 is outside the oversold mean-reversion zone (> 35).'
            : 'RSI14 位于超卖区上方（> 35），暂不触发均值回归信号。'
        )
      }

      let score = 28
      if (triggered) {
        score =
          74 +
          clamp(Math.round((35 - Math.min(rsi14, 35)) * 1.1), 0, 16) +
          (lastBar.close > lastBar.open ? 6 : 0)
      } else if (inOversold) {
        score = 52
      } else if (rsi14 <= 45) {
        score = 42
      } else if (rsi14 >= 70) {
        score = 15
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered && rsi14 <= 30 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 3. volume_breakout
  {
    const def = defById.get('volume_breakout')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars (currently ${confirmedBarCount}).`
          : `至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified positive daily volume and 20-day volume baseline are required for volume breakout confirmation.'
          : '缺少经验证的正成交量或 20 日均量基准，严禁在无量能数据时触发放量突破。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const { high: prior20High } = computeWindowBounds(normalized, lastIdx - 20, lastIdx)
      const breakoutPct =
        prior20High > EPS ? roundTo(((lastBar.close - prior20High) / prior20High) * 100, 2) : 0
      const brokeHigh = lastBar.close > prior20High + EPS
      const isBullBar = lastBar.close > lastBar.open
      const volConfirmed = volRatio20 >= 1.5 - EPS
      const triggered = brokeHigh && isBullBar && volConfirmed

      evidence.push(
        isEn
          ? `Close ${roundTo(lastBar.close, 2)} vs prior 20-day high ${roundTo(prior20High, 2)} (${breakoutPct >= 0 ? '+' : ''}${breakoutPct.toFixed(2)}%); volume ${volRatio20.toFixed(2)}x 20-day average.`
          : `收盘价 ${roundTo(lastBar.close, 2)} 对比前 20 日高点 ${roundTo(prior20High, 2)}（${breakoutPct >= 0 ? '+' : ''}${breakoutPct.toFixed(2)}%），量比 ${volRatio20.toFixed(2)}x。`
      )

      let score = 25
      if (triggered) {
        score =
          76 +
          clamp(Math.round((volRatio20 - 1.5) * 14), 0, 14) +
          (breakoutPct >= 1.0 ? 8 : 4)
      } else if (brokeHigh && !volConfirmed) {
        score = 50
        evidence.push(
          isEn
            ? 'Price cleared prior 20-day high, but volume remained below 1.5x threshold.'
            : '价格突破前 20 日高点，但成交量未达 1.5 倍放量门槛。'
        )
      } else if (volConfirmed) {
        score = 44
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 4. shrink_pullback
  {
    const def = defById.get('shrink_pullback')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (
      confirmedBarCount < def.minBars ||
      snapshot.ma20 === null ||
      snapshot.ma60 === null ||
      !lastBar
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars (currently ${confirmedBarCount}).`
          : `至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified positive daily volume is required to confirm volume contraction (<= 0.8x avg20).'
          : '缺少经验证的成交量数据，无法确认缩量回踩（<= 0.8 倍均量）。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const ma20 = snapshot.ma20
      const ma60 = snapshot.ma60
      const uptrend = ma20 > ma60 + EPS
      const distPct = ma20 > EPS ? roundTo((Math.abs(lastBar.close - ma20) / ma20) * 100, 2) : 999
      const nearMa20 = distPct <= 3.0 + EPS
      const volShrunk = volRatio20 <= 0.8 + EPS
      const triggered = uptrend && nearMa20 && volShrunk

      evidence.push(
        isEn
          ? `Trend MA20 (${roundTo(ma20, 2)}) ${uptrend ? '>' : '<='} MA60 (${roundTo(ma60, 2)}); distance to MA20 is ${distPct.toFixed(2)}%; volume ${volRatio20.toFixed(2)}x avg20.`
          : `趋势 MA20（${roundTo(ma20, 2)}）${uptrend ? '高于' : '未高于'} MA60（${roundTo(ma60, 2)}），距 MA20 偏离 ${distPct.toFixed(2)}%，量能 ${volRatio20.toFixed(2)}x。`
      )

      let score = 24
      if (triggered) {
        score = 76 + (volRatio20 <= 0.65 ? 10 : 5) + (distPct <= 1.5 ? 8 : 4)
      } else if (uptrend && nearMa20) {
        score = 52
      } else if (uptrend) {
        score = 40
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 5. bollinger_squeeze
  {
    const def = defById.get('bollinger_squeeze')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const bandwidths: number[] = []
    for (const pt of series) {
      if (pt.bollUpper !== null && pt.bollLower !== null && pt.bollMid !== null && pt.bollMid > EPS) {
        bandwidths.push((pt.bollUpper - pt.bollLower) / pt.bollMid)
      }
    }

    if (confirmedBarCount < def.minBars || bandwidths.length < 20) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60-day Bollinger bandwidth ranking (currently ${confirmedBarCount}).`
          : `布林带 60 日带宽分位评估至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const recentBw = bandwidths.slice(-60)
      const latestBw = recentBw[recentBw.length - 1]
      let leCount = 0
      for (const bw of recentBw) {
        if (bw <= latestBw + EPS) leCount += 1
      }
      const percentile = leCount / recentBw.length
      const percentilePct = roundTo(percentile * 100, 1)
      const bwPct = roundTo(latestBw * 100, 2)
      const triggered = percentile <= 0.25 + EPS

      evidence.push(
        isEn
          ? `20-day Bollinger bandwidth is ${bwPct.toFixed(2)}%, ranking at the ${percentilePct.toFixed(1)}th percentile of the recent ${recentBw.length} sessions.`
          : `20 日布林带带宽为 ${bwPct.toFixed(2)}%，处于近 ${recentBw.length} 个交易日的 ${percentilePct.toFixed(1)}% 低位分位。`
      )

      let score = 30
      if (triggered) {
        score =
          72 +
          clamp(Math.round((0.25 - Math.min(percentile, 0.25)) * 80), 0, 20) +
          (snapshot.bollMid !== null && lastBar && lastBar.close >= snapshot.bollMid ? 6 : 0)
      } else if (percentile <= 0.4) {
        score = 52
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: recentBw.length >= 40 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 6. turtle_donchian
  {
    const def = defById.get('turtle_donchian')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 20-day Donchian channel (currently ${confirmedBarCount}).`
          : `海龟 20 日唐奇安通道至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const { high: donchianHigh20, low: donchianLow20 } = computeWindowBounds(
        normalized,
        lastIdx - 20,
        lastIdx
      )
      const channelWidth = donchianHigh20 - donchianLow20
      const triggered = channelWidth > EPS && lastBar.close >= donchianHigh20 - EPS
      const posPct =
        channelWidth > EPS
          ? roundTo(((lastBar.close - donchianLow20) / channelWidth) * 100, 1)
          : 50

      evidence.push(
        isEn
          ? `Close ${roundTo(lastBar.close, 2)} vs 20-day Donchian channel [${roundTo(donchianLow20, 2)}, ${roundTo(donchianHigh20, 2)}] (position ${posPct.toFixed(1)}%).`
          : `收盘价 ${roundTo(lastBar.close, 2)}，20 日唐奇安通道 [${roundTo(donchianLow20, 2)}, ${roundTo(donchianHigh20, 2)}]（通道分位 ${posPct.toFixed(1)}%）。`
      )

      let score = clamp(Math.round(posPct * 0.55), 10, 58)
      if (triggered) {
        score = 78
        if (volRatio20 !== null && volRatio20 >= 1.2) score += 10
        if (snapshot.ma20 !== null && snapshot.ma60 !== null && snapshot.ma20 > snapshot.ma60) {
          score += 8
        }
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: confirmedBarCount >= 60 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 7. vcp_breakout
  {
    const def = defById.get('vcp_breakout')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 3-stage VCP contraction analysis (currently ${confirmedBarCount}).`
          : `三阶段 VCP 收敛分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const winSize = Math.min(15, Math.floor(lastIdx / 3))
      const w1 = computeWindowBounds(normalized, lastIdx - 3 * winSize, lastIdx - 2 * winSize)
      const w2 = computeWindowBounds(normalized, lastIdx - 2 * winSize, lastIdx - winSize)
      const w3 = computeWindowBounds(normalized, lastIdx - winSize, lastIdx)

      const amp1Pct = roundTo(w1.amplitude * 100, 2)
      const amp2Pct = roundTo(w2.amplitude * 100, 2)
      const amp3Pct = roundTo(w3.amplitude * 100, 2)

      const progressiveContraction =
        w1.amplitude > w2.amplitude + EPS &&
        w2.amplitude > w3.amplitude + EPS &&
        w3.amplitude <= w1.amplitude * 0.65 + EPS &&
        w3.amplitude <= 0.15 + EPS
      const breakoutClose = lastBar.close > w3.high + EPS
      const triggered = progressiveContraction && breakoutClose

      evidence.push(
        isEn
          ? `3-stage sub-window ranges (${winSize} bars each): ${amp1Pct.toFixed(2)}% -> ${amp2Pct.toFixed(2)}% -> ${amp3Pct.toFixed(2)}%; close ${roundTo(lastBar.close, 2)} vs stage-3 pivot high ${roundTo(w3.high, 2)}.`
          : `三阶段（每段 ${winSize} 根K线）振幅：${amp1Pct.toFixed(2)}% -> ${amp2Pct.toFixed(2)}% -> ${amp3Pct.toFixed(2)}%；收盘 ${roundTo(lastBar.close, 2)} 对比末段枢轴高点 ${roundTo(w3.high, 2)}。`
      )

      if (volRatio20 === null) {
        missingDataNotes.push(
          isEn
            ? 'Verified volume baseline unavailable to confirm VCP breakout expansion.'
            : '缺少经验证量能基准，无法辅助验证 VCP 突破放量。'
        )
      }

      let score = 26
      if (triggered) {
        score = 78
        if (volRatio20 !== null && volRatio20 >= 1.3) score += 12
        if (snapshot.ma20 !== null && snapshot.ma60 !== null && snapshot.ma20 >= snapshot.ma60) {
          score += 6
        }
      } else if (progressiveContraction) {
        score = 58
        evidence.push(
          isEn
            ? 'Volatility contraction is intact; awaiting confirmed breakout close above stage-3 pivot.'
            : '波动率已呈三级收敛，等待收盘有效突破末段枢轴高点。'
        )
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered && volRatio20 !== null && volRatio20 >= 1.2 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 8. growth_quality (STRICT: never fake high score when fundamentals are missing!)
  {
    const def = defById.get('growth_quality')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const peTtm = fundamentals && isFiniteNumber(fundamentals.peTtm) ? fundamentals.peTtm : null
    const roePct = fundamentals && isFiniteNumber(fundamentals.roePct) ? fundamentals.roePct : null
    const pbRatio =
      fundamentals && isFiniteNumber(fundamentals.pbRatio) ? fundamentals.pbRatio : null

    if (fundamentals === null) {
      missingDataNotes.push(
        isEn
          ? 'Fundamentals snapshot unavailable (peTtm, roePct, pbRatio missing); score withheld.'
          : '缺少基本面快照（PE-TTM、ROE、PB 均不可用），不臆造评分。'
      )
    } else {
      if (peTtm === null) {
        missingDataNotes.push(
          isEn ? 'Missing verified PE-TTM (peTtm).' : '缺少真实市盈率 PE-TTM 数据。'
        )
      }
      if (roePct === null) {
        missingDataNotes.push(
          isEn ? 'Missing verified ROE (roePct).' : '缺少真实净资产收益率 ROE 数据。'
        )
      }
      if (pbRatio === null) {
        missingDataNotes.push(
          isEn ? 'Missing verified PB ratio (pbRatio).' : '缺少真实市净率 PB 数据。'
        )
      }
      if (fundamentals.offlineFallback) {
        missingDataNotes.push(
          isEn
            ? 'Fundamentals snapshot came from offline fallback; treat confidence conservatively.'
            : '基本面快照来自离线缓存回退，置信度保守处理。'
        )
      }
    }

    if (peTtm === null || roePct === null) {
      // Strictly never trigger or fake a high score when core earnings/profitability metrics are absent
      const availableCount = [peTtm, roePct, pbRatio].filter((v) => v !== null).length
      const partialScore = availableCount === 0 ? 0 : 20
      if (peTtm !== null) {
        evidence.push(isEn ? `PE-TTM: ${roundTo(peTtm, 2)}x.` : `市盈率 PE-TTM：${roundTo(peTtm, 2)} 倍。`)
      }
      if (roePct !== null) {
        evidence.push(isEn ? `ROE: ${roundTo(roePct, 2)}%.` : `ROE：${roundTo(roePct, 2)}%。`)
      }
      if (pbRatio !== null) {
        evidence.push(isEn ? `PB: ${roundTo(pbRatio, 2)}x.` : `市净率 PB：${roundTo(pbRatio, 2)} 倍。`)
      }
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: partialScore,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      evidence.push(
        isEn
          ? `ROE ${roundTo(roePct, 2)}%, PE-TTM ${roundTo(peTtm, 2)}x${pbRatio !== null ? `, PB ${roundTo(pbRatio, 2)}x` : ''}.`
          : `ROE ${roundTo(roePct, 2)}%，PE-TTM ${roundTo(peTtm, 2)} 倍${pbRatio !== null ? `，PB ${roundTo(pbRatio, 2)} 倍` : ''}。`
      )

      const roeOk = roePct >= 12
      const peOk = peTtm > 0 && peTtm <= 35
      const pbOk = pbRatio === null || (pbRatio > 0 && pbRatio <= 8)
      const triggered = roeOk && peOk && pbOk

      const roeScore =
        roePct >= 20 ? 45 : roePct >= 15 ? 38 : roePct >= 12 ? 30 : roePct >= 8 ? 18 : 5
      const peScore =
        peTtm <= 0 ? 0 : peTtm <= 20 ? 35 : peTtm <= 30 ? 28 : peTtm <= 35 ? 22 : peTtm <= 50 ? 12 : 5
      const pbScore =
        pbRatio === null ? 0 : pbRatio > 0 && pbRatio <= 3 ? 20 : pbRatio <= 6 ? 14 : pbRatio <= 8 ? 10 : 4

      const confidence: 'high' | 'medium' | 'low' =
        fundamentals?.offlineFallback === true
          ? 'low'
          : pbRatio === null
            ? 'medium'
            : 'high'

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(roeScore + peScore + pbScore), 0, 100),
        confidence,
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 9. low_vol_dividend (STRICT: discloses missing dividendYieldPct, never fakes score!)
  {
    const def = defById.get('low_vol_dividend')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const dividendYieldPct =
      fundamentals && isFiniteNumber(fundamentals.dividendYieldPct)
        ? fundamentals.dividendYieldPct
        : null
    const annualizedVolPct = computeAnnualizedVolatilityPct(normalized)

    if (dividendYieldPct === null) {
      missingDataNotes.push(
        isEn
          ? 'Missing verified dividend yield (dividendYieldPct); cannot confirm dividend criterion.'
          : '缺少真实股息率（dividendYieldPct）数据，无法确认高股息条件。'
      )
    }
    if (annualizedVolPct === null) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars to compute annualized volatility (currently ${confirmedBarCount}).`
          : `计算年化波动率至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
    }
    if (fundamentals?.offlineFallback) {
      missingDataNotes.push(
        isEn
          ? 'Dividend metric sourced from offline fallback snapshot.'
          : '股息率来自离线缓存回退快照，置信度保守处理。'
      )
    }

    if (dividendYieldPct === null || annualizedVolPct === null) {
      if (annualizedVolPct !== null) {
        evidence.push(
          isEn
            ? `Annualized daily volatility: ${annualizedVolPct.toFixed(2)}%.`
            : `年化日波动率：${annualizedVolPct.toFixed(2)}%。`
        )
      }
      if (dividendYieldPct !== null) {
        evidence.push(
          isEn
            ? `Dividend yield: ${roundTo(dividendYieldPct, 2)}%.`
            : `股息率：${roundTo(dividendYieldPct, 2)}%。`
        )
      }
      const partialScore = dividendYieldPct === null && annualizedVolPct === null ? 0 : 20
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: partialScore,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const triggered = dividendYieldPct >= 3.0 - EPS && annualizedVolPct <= 25.0 + EPS
      evidence.push(
        isEn
          ? `Dividend yield ${roundTo(dividendYieldPct, 2)}% (target >= 3.0%), annualized volatility ${annualizedVolPct.toFixed(2)}% (limit <= 25.0%).`
          : `股息率 ${roundTo(dividendYieldPct, 2)}%（要求 >= 3.0%），年化波动率 ${annualizedVolPct.toFixed(2)}%（要求 <= 25.0%）。`
      )

      const divScore =
        dividendYieldPct >= 5
          ? 55
          : dividendYieldPct >= 4
            ? 46
            : dividendYieldPct >= 3
              ? 38
              : dividendYieldPct >= 2
                ? 22
                : 8
      const volScore =
        annualizedVolPct <= 15
          ? 45
          : annualizedVolPct <= 20
            ? 38
            : annualizedVolPct <= 25
              ? 30
              : annualizedVolPct <= 35
                ? 15
                : 5

      const confidence: 'high' | 'medium' | 'low' =
        fundamentals?.offlineFallback === true
          ? 'low'
          : confirmedBarCount >= 60
            ? 'high'
            : 'medium'

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(divScore + volScore), 0, 100),
        confidence,
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    }
  }

  // 10. portfolio_rebalance (Gildstep differentiator: target-weight drift + buy-zone alignment)
  {
    const def = defById.get('portfolio_rebalance')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const hasWeights =
      isFiniteNumber(input.currentWeightBps) && isFiniteNumber(input.targetWeightBps)

    if (!hasWeights) {
      missingDataNotes.push(
        isEn
          ? 'Current or target portfolio weight (bps) not configured for this instrument.'
          : '当前标的尚未配置组合当前权重或目标权重（bps），无法计算再平衡偏离。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes
      })
    } else {
      const currentBps = Math.round(input.currentWeightBps!)
      const targetBps = Math.round(input.targetWeightBps!)
      const driftBps = currentBps - targetBps
      const driftPct = roundTo(driftBps / 100, 2)
      const absDriftBps = Math.abs(driftBps)
      const buyZone = snapshot.buyZoneSignal
      const buyZoneText = describeBuyZone(buyZone, locale)

      if (confirmedBarCount < 20) {
        missingDataNotes.push(
          isEn
            ? 'Fewer than 20 confirmed bars available; buy-zone alignment falls back to neutral.'
            : '已确认K线不足 20 根，技术买点区间回退为中性参考。'
        )
      }

      const driftSign = driftPct > 0 ? '+' : ''
      evidence.push(
        isEn
          ? `Weight drift ${driftSign}${driftPct.toFixed(2)}% (current ${roundTo(currentBps / 100, 2)}% vs target ${roundTo(targetBps / 100, 2)}%); technical zone: ${buyZoneText}.`
          : `权重偏离 ${driftSign}${driftPct.toFixed(2)}%（当前 ${roundTo(currentBps / 100, 2)}% vs 目标 ${roundTo(targetBps / 100, 2)}%），技术区间：${buyZoneText}。`
      )

      const isUnderweight = driftBps <= -200
      const isOverweight = driftBps >= 200
      const triggered = isUnderweight || isOverweight

      let score = 35
      if (isUnderweight) {
        const driftBonus = clamp(Math.round((absDriftBps - 200) / 50), 0, 12)
        if (buyZone === 'oversold_pullback' || buyZone === 'trend_pullback') {
          score = 84 + driftBonus
          evidence.push(
            isEn
              ? 'Underweight drift aligns with constructive pullback buy zone for staggered accumulation.'
              : '低配偏离与技术面回踩低吸区间共振，适合分批再平衡补仓。'
          )
        } else if (buyZone === 'overextended_chase_risk') {
          score = 58 + Math.min(driftBonus, 6)
          evidence.push(
            isEn
              ? 'Underweight drift detected, but price is overextended above MA5; avoid chasing.'
              : '存在低配偏离，但短期乖离偏高处于追高风险区，建议等待回踩再补仓。'
          )
        } else if (buyZone === 'downtrend_caution') {
          score = 66 + Math.min(driftBonus, 6)
          evidence.push(
            isEn
              ? 'Underweight drift detected in a downtrend; use smaller tranches.'
              : '处于低配区间但均线呈空头排列，建议拉长分批定投节奏。'
          )
        } else {
          score = 76 + driftBonus
          evidence.push(
            isEn
              ? 'Underweight drift exceeds 2.00% threshold; eligible for scheduled rebalance top-up.'
              : '低配偏离超过 2.00% 阈值，满足组合再平衡增配条件。'
          )
        }
      } else if (isOverweight) {
        const driftBonus = clamp(Math.round((absDriftBps - 200) / 50), 0, 12)
        score =
          (buyZone === 'overextended_chase_risk' ? 84 : 74) + driftBonus
        evidence.push(
          isEn
            ? 'Overweight drift exceeds +2.00% threshold; review trimming back toward target weight.'
            : '超配偏离超过 +2.00% 阈值，建议评估逢高再平衡减仓至目标权重。'
        )
      } else {
        score = clamp(30 + Math.round(absDriftBps / 10), 30, 49)
        evidence.push(
          isEn
            ? 'Position weight remains within +-2.00% of target allocation.'
            : '持仓权重处于目标配置 +-2.00% 容忍区间内。'
        )
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: confirmedBarCount >= 20 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias: isUnderweight ? 'bullish' : isOverweight ? 'bearish' : 'neutral'
      })
    }
  }

  // Stamp explicit status/bias metadata on the first 10 built-ins without altering existing scores.
  for (let idx = 0; idx < strategies.length; idx += 1) {
    const item = strategies[idx]
    if (item.status !== undefined && item.bias !== undefined) continue
    const isUnavailable =
      (!item.triggered &&
        item.score === 0 &&
        item.missingDataNotes.length > 0 &&
        item.evidence.length === 0) ||
      ((item.strategyId === 'growth_quality' || item.strategyId === 'low_vol_dividend') &&
        !item.triggered &&
        item.confidence === 'low' &&
        item.missingDataNotes.length > 0 &&
        item.score <= 20)
    if (isUnavailable) {
      item.status = 'unavailable'
      item.bias = 'unavailable'
    } else {
      item.status = 'evaluated'
      item.bias = item.triggered || item.score >= 65 ? 'bullish' : item.score <= 30 ? 'bearish' : 'neutral'
    }
  }

  // 11. vcp_volatility_contraction (Contracting 10d vs 30d ATR/range + volume dry-up + pivot breakout)
  {
    const def = defById.get('vcp_volatility_contraction')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 10D/30D VCP contraction (currently ${confirmedBarCount}).`
          : `10日/30日 VCP 波动收缩分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const prePivotDryVol = computeAverageVolumeWindow(normalized, lastIdx - 5, lastIdx, 4)
      if (lastBar.volume === null || avgVol20 === null || volRatio20 === null || prePivotDryVol === null) {
        missingDataNotes.push(
          isEn
            ? 'Verified daily volume baseline is required to confirm VCP pre-breakout volume dry-up.'
            : '缺少经验证成交量基准，无法确认 VCP 突破前缩量枯竭状态。'
        )
        strategies.push({
          strategyId: def.strategyId,
          name: meta.name,
          category: def.category,
          triggered: false,
          score: 0,
          confidence: 'low',
          evidence,
          invalidation: meta.invalidation,
          missingDataNotes,
          status: 'unavailable',
          bias: 'unavailable'
        })
      } else {
        const atr30Pct = computeAverageTrueRangeWindow(normalized, lastIdx - 30, lastIdx)
        const atr10Pct = computeAverageTrueRangeWindow(normalized, lastIdx - 10, lastIdx)
        const range30 = computeWindowBounds(normalized, lastIdx - 30, lastIdx)
        const range10 = computeWindowBounds(normalized, lastIdx - 10, lastIdx)
        const dryVolRatio = roundTo(prePivotDryVol / avgVol20, 2)
        const atrRatio =
          atr30Pct !== null && atr10Pct !== null && atr30Pct > EPS
            ? roundTo(atr10Pct / atr30Pct, 2)
            : null
        const rangeRatio =
          range30.amplitude > EPS ? roundTo(range10.amplitude / range30.amplitude, 2) : null

        const atrContracted = atrRatio !== null && atrRatio <= 0.78 + EPS
        const rangeContracted = rangeRatio !== null && rangeRatio <= 0.65 + EPS
        const contracted = atrContracted || rangeContracted
        const volDriedUp = dryVolRatio <= 0.85 + EPS
        const breakoutPivot =
          lastBar.close > range10.high + EPS &&
          lastBar.close > lastBar.open &&
          volRatio20 >= 1.15 - EPS
        const brokeBaseDown = lastBar.close < range10.low - EPS
        const triggered = contracted && volDriedUp && breakoutPivot

        evidence.push(
          isEn
            ? `10D/30D range ${roundTo(range10.amplitude * 100, 2)}% vs ${roundTo(range30.amplitude * 100, 2)}%${atrRatio !== null ? ` (ATR ratio ${atrRatio.toFixed(2)}x)` : ''}; pre-pivot 5D vol ${dryVolRatio.toFixed(2)}x, breakout vol ${volRatio20.toFixed(2)}x vs pivot high ${roundTo(range10.high, 2)}.`
            : `近 10 日与 30 日振幅 ${roundTo(range10.amplitude * 100, 2)}% vs ${roundTo(range30.amplitude * 100, 2)}%${atrRatio !== null ? `（ATR 比值 ${atrRatio.toFixed(2)}x）` : ''}；前 5 日均量比 ${dryVolRatio.toFixed(2)}x，当日量比 ${volRatio20.toFixed(2)}x，枢轴高点 ${roundTo(range10.high, 2)}。`
        )

        let score = 38
        let bias: StrategyEvaluationBias = 'neutral'
        if (triggered) {
          score = 80 + (volRatio20 >= 1.5 ? 10 : 5) + (atrContracted && rangeContracted ? 6 : 0)
          bias = 'bullish'
        } else if (contracted && volDriedUp && !brokeBaseDown) {
          score = 58
          bias = 'neutral'
        } else if (brokeBaseDown) {
          score = 22
          bias = 'bearish'
        }

        strategies.push({
          strategyId: def.strategyId,
          name: meta.name,
          category: def.category,
          triggered,
          score: clamp(Math.round(score), 0, 100),
          confidence: triggered ? 'high' : 'medium',
          evidence,
          invalidation: meta.invalidation,
          missingDataNotes,
          status: 'evaluated',
          bias
        })
      }
    }
  }

  // 12. bollinger_squeeze_release (20d bandwidth compressed below 60d median + directional close breakout)
  {
    const def = defById.get('bollinger_squeeze_release')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const bwSeries: Array<{ idx: number; bw: number }> = []
    for (let i = 0; i < series.length; i += 1) {
      const pt = series[i]
      if (pt.bollUpper !== null && pt.bollLower !== null && pt.bollMid !== null && pt.bollMid > EPS) {
        bwSeries.push({ idx: i, bw: (pt.bollUpper - pt.bollLower) / pt.bollMid })
      }
    }

    const latestPt = confirmedBarCount > 0 ? series[lastIdx] : null
    if (
      confirmedBarCount < def.minBars ||
      bwSeries.length < 25 ||
      !lastBar ||
      !latestPt ||
      latestPt.bollUpper === null ||
      latestPt.bollLower === null ||
      latestPt.bollMid === null
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60-day Bollinger squeeze release (currently ${confirmedBarCount}).`
          : `布林带收口突破至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const recent60Bw = bwSeries.slice(-60).map((b) => b.bw)
      const medianBw = computeMedian(recent60Bw)!
      const priorWindow = bwSeries.slice(Math.max(0, bwSeries.length - 6), bwSeries.length - 1)
      const minPriorBw =
        priorWindow.length > 0 ? Math.min(...priorWindow.map((b) => b.bw)) : bwSeries[bwSeries.length - 1].bw
      const wasCompressed = minPriorBw < medianBw - EPS
      const brokeUpper = lastBar.close > latestPt.bollUpper + EPS
      const brokeLower = lastBar.close < latestPt.bollLower - EPS
      const triggered = wasCompressed && brokeUpper

      evidence.push(
        isEn
          ? `Prior 5D min bandwidth ${roundTo(minPriorBw * 100, 2)}% vs 60D median ${roundTo(medianBw * 100, 2)}%; close ${roundTo(lastBar.close, 2)} vs bands [${roundTo(latestPt.bollLower, 2)}, ${roundTo(latestPt.bollUpper, 2)}].`
          : `前 5 日最低布林带宽 ${roundTo(minPriorBw * 100, 2)}% 对比 60 日中位数 ${roundTo(medianBw * 100, 2)}%；收盘 ${roundTo(lastBar.close, 2)}，上下轨 [${roundTo(latestPt.bollLower, 2)}, ${roundTo(latestPt.bollUpper, 2)}]。`
      )

      let score = 40
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 80 + (volRatio20 !== null && volRatio20 >= 1.3 ? 12 : 4)
        bias = 'bullish'
      } else if (wasCompressed && brokeLower) {
        score = 18
        bias = 'bearish'
        evidence.push(
          isEn
            ? 'Squeeze resolved downward with close below lower Bollinger band.'
            : '布林带收口向下释放，收盘有效跌破下轨。'
        )
      } else if (brokeLower) {
        score = 24
        bias = 'bearish'
      } else if (wasCompressed) {
        score = 54
        bias = 'neutral'
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? (volRatio20 !== null ? 'high' : 'medium') : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 13. turtle_donchian_breakout (20D/55D high breakout with 10D low invalidation)
  {
    const def = defById.get('turtle_donchian_breakout')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 20D/55D Turtle Donchian channels (currently ${confirmedBarCount}).`
          : `海龟 20 日/55 日唐奇安通道突破至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const ch20 = computeWindowBounds(normalized, lastIdx - 20, lastIdx)
      const ch55 = computeWindowBounds(normalized, lastIdx - 55, lastIdx)
      const ch10 = computeWindowBounds(normalized, lastIdx - 10, lastIdx)
      const broke20 = lastBar.close > ch20.high + EPS
      const broke55 = lastBar.close > ch55.high + EPS
      const brokeDown10 = lastBar.close < ch10.low - EPS
      const triggered = broke20 || broke55

      evidence.push(
        isEn
          ? `Close ${roundTo(lastBar.close, 2)} vs 20D high ${roundTo(ch20.high, 2)}, 55D high ${roundTo(ch55.high, 2)}, and 10D stop low ${roundTo(ch10.low, 2)}.`
          : `收盘 ${roundTo(lastBar.close, 2)}，20 日高点 ${roundTo(ch20.high, 2)}，55 日高点 ${roundTo(ch55.high, 2)}，10 日止损低点 ${roundTo(ch10.low, 2)}。`
      )

      let score = 42
      let bias: StrategyEvaluationBias = 'neutral'
      if (broke55) {
        score = 86 + (volRatio20 !== null && volRatio20 >= 1.2 ? 8 : 0)
        bias = 'bullish'
      } else if (broke20) {
        score = 78 + (volRatio20 !== null && volRatio20 >= 1.2 ? 6 : 0)
        bias = 'bullish'
      } else if (brokeDown10) {
        score = 18
        bias = 'bearish'
      } else {
        const span55 = ch55.high - ch55.low
        const pos55 = span55 > EPS ? ((lastBar.close - ch55.low) / span55) * 100 : 50
        score = clamp(Math.round(pos55 * 0.6), 20, 58)
        bias = score <= 30 ? 'bearish' : 'neutral'
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: broke55 ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 14. shrink_volume_pullback (MA20 >= MA60 uptrend + pullback near MA10/MA20 with vol < 70% of 20D avg)
  {
    const def = defById.get('shrink_volume_pullback')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (
      confirmedBarCount < def.minBars ||
      snapshot.ma10 === null ||
      snapshot.ma20 === null ||
      snapshot.ma60 === null ||
      !lastBar
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for MA10/MA20/MA60 pullback structure (currently ${confirmedBarCount}).`
          : `多头缩量回踩至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified daily volume baseline is required to confirm volume < 70% of 20-day average.'
          : '缺少经验证成交量数据，无法确认量能萎缩至 20 日均量 70% 以下。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const ma10 = snapshot.ma10
      const ma20 = snapshot.ma20
      const ma60 = snapshot.ma60
      const uptrend = ma20 >= ma60 - EPS
      const dist10Pct = ma10 > EPS ? roundTo((Math.abs(lastBar.close - ma10) / ma10) * 100, 2) : 999
      const dist20Pct = ma20 > EPS ? roundTo((Math.abs(lastBar.close - ma20) / ma20) * 100, 2) : 999
      const minDistPct = Math.min(dist10Pct, dist20Pct)
      const nearSupport = minDistPct <= 2.5 + EPS && lastBar.close >= ma20 * 0.975
      const volShrunk = volRatio20 < 0.7 + EPS
      const triggered = uptrend && nearSupport && volShrunk

      evidence.push(
        isEn
          ? `MA20 (${roundTo(ma20, 2)}) ${uptrend ? '>=' : '<'} MA60 (${roundTo(ma60, 2)}); distance to MA10/MA20 ${dist10Pct.toFixed(2)}% / ${dist20Pct.toFixed(2)}%; volume ${volRatio20.toFixed(2)}x avg20 (target < 0.70x).`
          : `MA20（${roundTo(ma20, 2)}）${uptrend ? '>=' : '<'} MA60（${roundTo(ma60, 2)}），距 MA10/MA20 偏离 ${dist10Pct.toFixed(2)}% / ${dist20Pct.toFixed(2)}%，量比 ${volRatio20.toFixed(2)}x（目标 < 0.70x）。`
      )

      let score = 40
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 80 + (volRatio20 <= 0.55 ? 10 : 5) + (minDistPct <= 1.2 ? 6 : 0)
        bias = 'bullish'
      } else if (!uptrend && lastBar.close < ma20) {
        score = 22
        bias = 'bearish'
      } else if (uptrend && nearSupport) {
        score = 54
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 15. bottom_volume_accumulation (Bottom 25% of 60D range + >= 1.8x 20D avg volume thrust + positive close)
  {
    const def = defById.get('bottom_volume_accumulation')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60-day range bottom accumulation (currently ${confirmedBarCount}).`
          : `底部放量吸筹分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified daily volume baseline is required to confirm >= 1.8x accumulation thrust.'
          : '缺少经验证成交量基准，无法确认 >= 1.8 倍底部放量吸筹。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const range60 = computeWindowBounds(normalized, lastIdx - 59, lastIdx + 1)
      const span60 = range60.high - range60.low
      const pos60Pct =
        span60 > EPS ? roundTo(((lastBar.close - range60.low) / span60) * 100, 1) : 50
      const inBottom25 = span60 > EPS && pos60Pct <= 25 + EPS
      const volThrust = volRatio20 >= 1.8 - EPS
      const positiveClose =
        lastBar.close > lastBar.open + EPS && (prevBar ? lastBar.close >= prevBar.close - EPS : true)
      const triggered = inBottom25 && volThrust && positiveClose

      evidence.push(
        isEn
          ? `60D range position ${pos60Pct.toFixed(1)}% [${roundTo(range60.low, 2)}, ${roundTo(range60.high, 2)}]; volume ${volRatio20.toFixed(2)}x avg20; close ${roundTo(lastBar.close, 2)} vs open ${roundTo(lastBar.open, 2)}.`
          : `近 60 日区间分位 ${pos60Pct.toFixed(1)}%（[${roundTo(range60.low, 2)}, ${roundTo(range60.high, 2)}]），量比 ${volRatio20.toFixed(2)}x，收盘 ${roundTo(lastBar.close, 2)} / 开盘 ${roundTo(lastBar.open, 2)}。`
      )

      let score = 38
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 80 + clamp(Math.round((volRatio20 - 1.8) * 10), 0, 14)
        bias = 'bullish'
      } else if (inBottom25 && volThrust && lastBar.close < lastBar.open) {
        score = 18
        bias = 'bearish'
      } else if (inBottom25) {
        score = 48
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 16. box_range_oscillation (Flat MA20 slope + bounded 40D channel + price in lower 25% of channel)
  {
    const def = defById.get('box_range_oscillation')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const ma20Now = confirmedBarCount >= def.minBars ? series[lastIdx].ma20 : null
    const ma20Prev10 = confirmedBarCount >= def.minBars ? series[lastIdx - 10].ma20 : null
    if (
      confirmedBarCount < def.minBars ||
      !lastBar ||
      ma20Now === null ||
      ma20Prev10 === null ||
      ma20Prev10 <= EPS
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 40-day box range analysis (currently ${confirmedBarCount}).`
          : `40 日箱体震荡分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const slopePct = roundTo(((ma20Now - ma20Prev10) / ma20Prev10) * 100, 2)
      const absSlopePct = Math.abs(slopePct)
      const box40 = computeWindowBounds(normalized, lastIdx - 39, lastIdx + 1)
      const boxAmpPct = roundTo(box40.amplitude * 100, 2)
      const boxSpan = box40.high - box40.low
      const pos40Pct =
        boxSpan > EPS ? roundTo(((lastBar.close - box40.low) / boxSpan) * 100, 1) : 50

      const flatMa20 = absSlopePct <= 3.5 + EPS
      const boundedBox = box40.amplitude >= 0.02 - EPS && box40.amplitude <= 0.25 + EPS
      const inLower25 = boxSpan > EPS && pos40Pct <= 25 + EPS
      const triggered = flatMa20 && boundedBox && inLower25

      evidence.push(
        isEn
          ? `MA20 10D slope ${slopePct >= 0 ? '+' : ''}${slopePct.toFixed(2)}%; 40D channel [${roundTo(box40.low, 2)}, ${roundTo(box40.high, 2)}] (width ${boxAmpPct.toFixed(2)}%); price at ${pos40Pct.toFixed(1)}% of box.`
          : `MA20 近 10 日斜率 ${slopePct >= 0 ? '+' : ''}${slopePct.toFixed(2)}%，40 日箱体 [${roundTo(box40.low, 2)}, ${roundTo(box40.high, 2)}]（振幅 ${boxAmpPct.toFixed(2)}%），当前位于箱体 ${pos40Pct.toFixed(1)}% 分位。`
      )

      let score = 44
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 78 + (absSlopePct <= 1.8 ? 8 : 4) + (pos40Pct <= 15 ? 6 : 0)
        bias = 'bullish'
      } else if (flatMa20 && boundedBox && pos40Pct >= 85) {
        score = 26
        bias = 'bearish'
      } else if (slopePct < -3.5) {
        score = 24
        bias = 'bearish'
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 17. one_yang_three_yin (Bullish candle opening below & closing above MA5/MA10/MA20 cluster with >= 1.3x vol)
  {
    const def = defById.get('one_yang_three_yin')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (
      confirmedBarCount < def.minBars ||
      snapshot.ma5 === null ||
      snapshot.ma10 === null ||
      snapshot.ma20 === null ||
      !lastBar
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for MA5/MA10/MA20 piercing check (currently ${confirmedBarCount}).`
          : `一阳穿多线至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified daily volume baseline is required to confirm >= 1.3x multi-MA piercing thrust.'
          : '缺少经验证成交量基准，无法确认 >= 1.3 倍放量一阳穿多线。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const minMa = Math.min(snapshot.ma5, snapshot.ma10, snapshot.ma20)
      const maxMa = Math.max(snapshot.ma5, snapshot.ma10, snapshot.ma20)
      const isBullCandle = lastBar.close > lastBar.open + EPS
      const piercedUp = lastBar.open <= minMa + EPS && lastBar.close >= maxMa - EPS
      const volConfirmed = volRatio20 >= 1.3 - EPS
      const triggered = isBullCandle && piercedUp && volConfirmed

      const piercedDown =
        lastBar.close < lastBar.open - EPS &&
        lastBar.open >= maxMa - EPS &&
        lastBar.close <= minMa + EPS &&
        volConfirmed

      evidence.push(
        isEn
          ? `Candle open ${roundTo(lastBar.open, 2)} -> close ${roundTo(lastBar.close, 2)} vs MA5/10/20 cluster [${roundTo(minMa, 2)}, ${roundTo(maxMa, 2)}]; volume ${volRatio20.toFixed(2)}x avg20.`
          : `当日开盘 ${roundTo(lastBar.open, 2)} -> 收盘 ${roundTo(lastBar.close, 2)}，对比 MA5/10/20 均线簇 [${roundTo(minMa, 2)}, ${roundTo(maxMa, 2)}]，量比 ${volRatio20.toFixed(2)}x。`
      )

      let score = 40
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 82 + clamp(Math.round((volRatio20 - 1.3) * 10), 0, 14)
        bias = 'bullish'
      } else if (piercedDown) {
        score = 16
        bias = 'bearish'
      } else if (isBullCandle && piercedUp) {
        score = 56
      } else if (lastBar.close < minMa) {
        score = 26
        bias = 'bearish'
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 18. chan_divergence_pivot (Lower price swing low with higher MACD histogram trough, or bearish divergence at highs)
  {
    const def = defById.get('chan_divergence_pivot')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const validHistCount = series.filter((pt) => pt.macdHist !== null).length
    if (
      confirmedBarCount < def.minBars ||
      validHistCount < 20 ||
      !lastBar ||
      series[lastIdx].macdHist === null ||
      series[lastIdx - 1].macdHist === null
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars with MACD histogram history (currently ${confirmedBarCount}).`
          : `缠论中枢背驰结构至少需要 ${def.minBars} 根已确认K线及完整 MACD 柱状图序列（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const legStartA = Math.max(0, lastIdx - 29)
      const legMid = Math.max(legStartA + 1, lastIdx - 14)

      let lowA = Infinity
      let highA = -Infinity
      let histMinA = Infinity
      let histMaxA = -Infinity
      for (let i = legStartA; i < legMid; i += 1) {
        if (normalized[i].low < lowA) lowA = normalized[i].low
        if (normalized[i].high > highA) highA = normalized[i].high
        const h = series[i].macdHist
        if (h !== null) {
          if (h < histMinA) histMinA = h
          if (h > histMaxA) histMaxA = h
        }
      }

      let lowB = Infinity
      let highB = -Infinity
      let histMinB = Infinity
      let histMaxB = -Infinity
      for (let i = legMid; i <= lastIdx; i += 1) {
        if (normalized[i].low < lowB) lowB = normalized[i].low
        if (normalized[i].high > highB) highB = normalized[i].high
        const h = series[i].macdHist
        if (h !== null) {
          if (h < histMinB) histMinB = h
          if (h > histMaxB) histMaxB = h
        }
      }

      const lastHist = series[lastIdx].macdHist!
      const prevHist = series[lastIdx - 1].macdHist!
      const bullDiv =
        Number.isFinite(histMinA) &&
        Number.isFinite(histMinB) &&
        lowB < lowA - EPS &&
        histMinA < -EPS &&
        histMinB > histMinA + EPS &&
        (lastHist >= prevHist - EPS || lastBar.close >= lastBar.open)
      const bearDiv =
        Number.isFinite(histMaxA) &&
        Number.isFinite(histMaxB) &&
        highB > highA + EPS &&
        histMaxA > EPS &&
        histMaxB < histMaxA - EPS &&
        (lastHist <= prevHist + EPS || lastBar.close <= lastBar.open)
      const triggered = bullDiv

      evidence.push(
        isEn
          ? `Pivot legs low ${roundTo(lowA, 2)} -> ${roundTo(lowB, 2)} (MACD trough ${roundTo(histMinA, 3)} -> ${roundTo(histMinB, 3)}); high ${roundTo(highA, 2)} -> ${roundTo(highB, 2)} (MACD peak ${roundTo(histMaxA, 3)} -> ${roundTo(histMaxB, 3)}).`
          : `两段中枢低点 ${roundTo(lowA, 2)} -> ${roundTo(lowB, 2)}（MACD 谷值 ${roundTo(histMinA, 3)} -> ${roundTo(histMinB, 3)}）；高点 ${roundTo(highA, 2)} -> ${roundTo(highB, 2)}（MACD 峰值 ${roundTo(histMaxA, 3)} -> ${roundTo(histMaxB, 3)}）。`
      )

      let score = 44
      let bias: StrategyEvaluationBias = 'neutral'
      if (bullDiv) {
        score = 80 + (lastHist > prevHist ? 8 : 0)
        bias = 'bullish'
      } else if (bearDiv) {
        score = 18
        bias = 'bearish'
        evidence.push(
          isEn
            ? 'Bearish pivot top divergence detected: higher price high with weakening MACD histogram peak.'
            : '检测到高位顶背驰结构：价格创新高但 MACD 动能峰值减弱。'
        )
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: bullDiv || bearDiv ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 19. wave_impulse_pullback (Rising 60D impulse wave pulling back cleanly into 38.2%-61.8% Fib retracement)
  {
    const def = defById.get('wave_impulse_pullback')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60-day impulse Fibonacci retracement (currently ${confirmedBarCount}).`
          : `波浪主升回撤分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const start60 = lastIdx - 59
      let lowIdx = start60
      for (let i = start60 + 1; i <= lastIdx; i += 1) {
        if (normalized[i].low < normalized[lowIdx].low) lowIdx = i
      }
      let highIdx = lowIdx
      for (let i = lowIdx; i <= lastIdx; i += 1) {
        if (normalized[i].high > normalized[highIdx].high) highIdx = i
      }
      const waveLow = normalized[lowIdx].low
      const waveHigh = normalized[highIdx].high
      const waveSpan = waveHigh - waveLow
      const impulseGainPct = waveLow > EPS ? roundTo((waveSpan / waveLow) * 100, 2) : 0
      const hasImpulse = highIdx > lowIdx && highIdx < lastIdx && impulseGainPct >= 12 - EPS
      const retracementPct =
        waveSpan > EPS ? roundTo(((waveHigh - lastBar.close) / waveSpan) * 100, 1) : 0
      const inFibZone = retracementPct >= 38.2 - EPS && retracementPct <= 61.8 + EPS
      const triggered = hasImpulse && inFibZone

      evidence.push(
        isEn
          ? `60D impulse leg ${roundTo(waveLow, 2)} -> ${roundTo(waveHigh, 2)} (+${impulseGainPct.toFixed(2)}%); current retracement ${retracementPct.toFixed(1)}% (Fibonacci target 38.2%-61.8%).`
          : `近 60 日主升段 ${roundTo(waveLow, 2)} -> ${roundTo(waveHigh, 2)}（+${impulseGainPct.toFixed(2)}%），当前回撤 ${retracementPct.toFixed(1)}%（斐波那契目标带 38.2%-61.8%）。`
      )

      let score = 44
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        const distFrom50 = Math.abs(retracementPct - 50)
        score = 80 + (distFrom50 <= 6 ? 10 : 4)
        bias = 'bullish'
      } else if (hasImpulse && retracementPct > 65) {
        score = 22
        bias = 'bearish'
      } else if (!hasImpulse && lastBar.close < normalized[start60].close) {
        score = 24
        bias = 'bearish'
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 20. momentum_quality_rank (Positive 60D/120D momentum + low 60D volatility + solid ROE when available)
  {
    const def = defById.get('momentum_quality_rank')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const annualizedVolPct = computeAnnualizedVolatilityPct(normalized)
    if (confirmedBarCount < def.minBars || !lastBar || annualizedVolPct === null) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60D momentum and volatility composite (currently ${confirmedBarCount}).`
          : `高质量动量复合至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const base60 = normalized[lastIdx - 59].close
      const ret60Pct = base60 > EPS ? roundTo(((lastBar.close - base60) / base60) * 100, 2) : 0
      const ret120Pct =
        confirmedBarCount >= 120 && normalized[lastIdx - 119].close > EPS
          ? roundTo(((lastBar.close - normalized[lastIdx - 119].close) / normalized[lastIdx - 119].close) * 100, 2)
          : null
      const roePct =
        fundamentals && isFiniteNumber(fundamentals.roePct) ? fundamentals.roePct : null

      if (ret120Pct === null) {
        missingDataNotes.push(
          isEn
            ? '120-day lookback unavailable (< 120 confirmed bars); using verified 60-day momentum window.'
            : '已确认K线不足 120 根，暂以 60 日动量窗口评估。'
        )
      }
      if (roePct === null) {
        missingDataNotes.push(
          isEn
            ? 'Verified ROE unavailable; evaluated momentum and low-volatility factors only without fabricating ROE.'
            : '缺少真实 ROE 数据，仅基于动量与低波动评估，不臆造盈利质量得分。'
        )
      }

      const momOk = ret60Pct >= 5 - EPS && (ret120Pct === null || ret120Pct > 0)
      const lowVolOk = annualizedVolPct <= 28 + EPS
      const roeOk = roePct === null || roePct >= 12 - EPS
      const triggered = momOk && lowVolOk && roeOk

      evidence.push(
        isEn
          ? `60D return ${ret60Pct >= 0 ? '+' : ''}${ret60Pct.toFixed(2)}%${ret120Pct !== null ? `, 120D ${ret120Pct >= 0 ? '+' : ''}${ret120Pct.toFixed(2)}%` : ''}; 60D annualized vol ${annualizedVolPct.toFixed(2)}%${roePct !== null ? `; ROE ${roundTo(roePct, 2)}%` : ''}.`
          : `60 日动量 ${ret60Pct >= 0 ? '+' : ''}${ret60Pct.toFixed(2)}%${ret120Pct !== null ? `，120 日 ${ret120Pct >= 0 ? '+' : ''}${ret120Pct.toFixed(2)}%` : ''}；60 日年化波动率 ${annualizedVolPct.toFixed(2)}%${roePct !== null ? `；ROE ${roundTo(roePct, 2)}%` : ''}。`
      )

      let score = 42
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 76 + (annualizedVolPct <= 20 ? 8 : 4) + (roePct !== null && roePct >= 15 ? 10 : 0)
        bias = 'bullish'
      } else if (ret60Pct <= -5 || (roePct !== null && roePct < 5)) {
        score = 22
        bias = 'bearish'
      } else if (momOk) {
        score = 56
      }

      const confidence: 'high' | 'medium' | 'low' =
        roePct !== null && ret120Pct !== null && !fundamentals?.offlineFallback
          ? 'high'
          : 'medium'

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence,
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 21. dragon_head_leader (Strong 20D return + within 5% of 60D high + rising MA5/MA10 alignment)
  {
    const def = defById.get('dragon_head_leader')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    const prevPt = confirmedBarCount >= 2 ? series[lastIdx - 1] : null
    if (
      confirmedBarCount < def.minBars ||
      !lastBar ||
      !prevPt ||
      snapshot.ma5 === null ||
      snapshot.ma10 === null ||
      prevPt.ma5 === null ||
      prevPt.ma10 === null
    ) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars for 60D leading strength analysis (currently ${confirmedBarCount}).`
          : `强势领涨龙头分析至少需要 ${def.minBars} 根已确认K线（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const base20 = normalized[lastIdx - 20].close
      const ret20Pct = base20 > EPS ? roundTo(((lastBar.close - base20) / base20) * 100, 2) : 0
      const high60 = computeWindowBounds(normalized, lastIdx - 59, lastIdx + 1).high
      const distHigh60Pct =
        high60 > EPS ? roundTo(((high60 - lastBar.close) / high60) * 100, 2) : 100
      const nearHigh60 = distHigh60Pct <= 5.0 + EPS
      const risingMa =
        snapshot.ma5 > snapshot.ma10 + EPS &&
        snapshot.ma5 > prevPt.ma5 + EPS &&
        snapshot.ma10 > prevPt.ma10 + EPS
      const triggered = ret20Pct >= 10 - EPS && nearHigh60 && risingMa

      evidence.push(
        isEn
          ? `20D return ${ret20Pct >= 0 ? '+' : ''}${ret20Pct.toFixed(2)}%; distance below 60D high (${roundTo(high60, 2)}) is ${distHigh60Pct.toFixed(2)}%; MA5 (${roundTo(snapshot.ma5, 2)}) vs MA10 (${roundTo(snapshot.ma10, 2)}).`
          : `20 日涨幅 ${ret20Pct >= 0 ? '+' : ''}${ret20Pct.toFixed(2)}%，距 60 日高点（${roundTo(high60, 2)}）回撤 ${distHigh60Pct.toFixed(2)}%，MA5（${roundTo(snapshot.ma5, 2)}）vs MA10（${roundTo(snapshot.ma10, 2)}）。`
      )

      let score = 40
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 82 + clamp(Math.round((ret20Pct - 10) * 0.7), 0, 14)
        bias = 'bullish'
      } else if (ret20Pct <= -8 && snapshot.ma5 < snapshot.ma10) {
        score = 20
        bias = 'bearish'
      } else if (nearHigh60 && risingMa) {
        score = 58
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  // 22. expectation_repricing_catalyst (Gap-up or >= 2x volume expansion breaking 20D range + valuation/RSI guardrail)
  {
    const def = defById.get('expectation_repricing_catalyst')!
    const meta = getStrategyMeta(def, locale)
    const missingDataNotes: string[] = []
    const evidence: string[] = []

    if (confirmedBarCount < def.minBars || !lastBar || !prevBar || snapshot.rsi14 === null) {
      missingDataNotes.push(
        isEn
          ? `Requires at least ${def.minBars} confirmed bars and RSI14 for repricing catalyst detection (currently ${confirmedBarCount}).`
          : `业绩催化预期差分析至少需要 ${def.minBars} 根已确认K线与 RSI14（当前仅 ${confirmedBarCount} 根）。`
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else if (lastBar.volume === null || volRatio20 === null) {
      missingDataNotes.push(
        isEn
          ? 'Verified daily volume baseline is required to confirm repricing volume expansion.'
          : '缺少经验证成交量基准，无法确认预期差重估放量突破。'
      )
      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered: false,
        score: 0,
        confidence: 'low',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'unavailable',
        bias: 'unavailable'
      })
    } else {
      const prior20 = computeWindowBounds(normalized, lastIdx - 20, lastIdx)
      const gapPct =
        prevBar.close > EPS ? roundTo(((lastBar.open - prevBar.close) / prevBar.close) * 100, 2) : 0
      const gapUp = gapPct >= 2.0 - EPS && lastBar.close >= lastBar.open
      const volRangeBreakout =
        volRatio20 >= 2.0 - EPS &&
        lastBar.close > prior20.high + EPS &&
        lastBar.close > lastBar.open
      const catalystThrust = gapUp || volRangeBreakout

      const peTtm = fundamentals && isFiniteNumber(fundamentals.peTtm) ? fundamentals.peTtm : null
      if (peTtm === null) {
        missingDataNotes.push(
          isEn
            ? 'Verified PE-TTM unavailable; evaluated repricing gap/volume breakout and RSI guardrail only.'
            : '缺少真实 PE-TTM 估值数据，仅基于跳空/放量突破与 RSI 阈值评估。'
        )
      }
      const valuationOk = peTtm === null ? true : peTtm > 0 && peTtm <= 40 + EPS
      const rsiOk = snapshot.rsi14 <= 72 + EPS
      const triggered = catalystThrust && valuationOk && rsiOk

      const bearishRepricing =
        (gapPct <= -2.0 && lastBar.close < lastBar.open) ||
        (volRatio20 >= 2.0 && lastBar.close < prior20.low - EPS)

      evidence.push(
        isEn
          ? `Open gap ${gapPct >= 0 ? '+' : ''}${gapPct.toFixed(2)}%, volume ${volRatio20.toFixed(2)}x avg20 vs 20D high ${roundTo(prior20.high, 2)}; RSI14 ${roundTo(snapshot.rsi14, 1)}${peTtm !== null ? `, PE-TTM ${roundTo(peTtm, 1)}x` : ''}.`
          : `开盘跳空 ${gapPct >= 0 ? '+' : ''}${gapPct.toFixed(2)}%，量比 ${volRatio20.toFixed(2)}x（前 20 日高点 ${roundTo(prior20.high, 2)}），RSI14=${roundTo(snapshot.rsi14, 1)}${peTtm !== null ? `，PE-TTM=${roundTo(peTtm, 1)}x` : ''}。`
      )

      let score = 40
      let bias: StrategyEvaluationBias = 'neutral'
      if (triggered) {
        score = 80 + (gapUp && volRangeBreakout ? 10 : 5) + (peTtm !== null && peTtm <= 25 ? 6 : 0)
        bias = 'bullish'
      } else if (bearishRepricing) {
        score = 18
        bias = 'bearish'
      } else if (catalystThrust && (!valuationOk || !rsiOk)) {
        score = 48
      }

      strategies.push({
        strategyId: def.strategyId,
        name: meta.name,
        category: def.category,
        triggered,
        score: clamp(Math.round(score), 0, 100),
        confidence: triggered && peTtm !== null && !fundamentals?.offlineFallback ? 'high' : 'medium',
        evidence,
        invalidation: meta.invalidation,
        missingDataNotes,
        status: 'evaluated',
        bias
      })
    }
  }

  return {
    symbol: input.symbol,
    market: input.market,
    asOfDate,
    confirmedBarCount,
    strategies,
    patterns,
    fundamentalsUsed,
    generatedAt
  }
}
