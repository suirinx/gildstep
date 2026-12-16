// Pure deterministic 5-Tier Controlled Screening Funnel Engine for Gildstep v1.3.0.
// Combines tiered universe screening (L1 Holdings -> L2 Watchlist -> L3 Core ETFs -> L4 CN/US Sectors),
// US sector presets, strict confirmed-bar strategy evaluation, transparent bar coverage disclosure,
// and Gildstep personal constraints (direct holdings weight, ETF/fund look-through overlap, and
// bill-reserve investable cash safety).
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import { getAppLocale, type AppLocale } from '../i18n'
import {
  SCREENING_FUNNEL_TIERS,
  US_SECTOR_PRESETS,
  type CurrencyCode,
  type DeclarativeStrategyId,
  type FundamentalsSnapshotRecord,
  type LookthroughResult,
  type Market,
  type OhlcvBarRecord,
  type ScreeningEvidenceItem,
  type ScreeningFunnelCandidate,
  type ScreeningFunnelRequest,
  type ScreeningFunnelResult,
  type ScreeningFunnelTier,
  type TechnicalBuyZoneSignal,
  type UsSectorPresetId
} from '../types/domain'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { normalizeUnderlyingKey } from './lookthrough'
import { detectSplitLikeDailyJumps } from './marketCalendar'
import { PRICE_SCALE } from './money'
import { BUILTIN_QUANT_ETF_UNIVERSE, getLocalizedBuiltinQuantEtfName } from './quantLab'
import { buildWhyNowEvidence } from './quantLabScreener'
import { computeLookbackReturnBps, normalizeCleanBars } from './quantLabShared'
import { evaluateDeclarativeStrategiesPure } from './strategyRegistry'
import { computeTechnicalIndicators } from './technicalIndicators'

export type L4ConcreteUsSector = Exclude<UsSectorPresetId, 'all'>

export interface BuiltinL4SectorDefinition {
  symbol: string
  market: Market
  currency: CurrencyCode
  name: string
  nameZh: string
  nameEn: string
  sector: string
  sectorTag: string
  usSector: L4ConcreteUsSector
}

function defineL4Sector(raw: {
  symbol: string
  market: Market
  currency: CurrencyCode
  nameZh: string
  nameEn: string
  sectorTag: string
  usSector: L4ConcreteUsSector
}): BuiltinL4SectorDefinition {
  const canonicalNameZh = raw.market === 'US' ? raw.nameEn : raw.nameZh
  return {
    ...raw,
    nameZh: canonicalNameZh,
    name: canonicalNameZh,
    sector: raw.sectorTag
  }
}

/**
 * Curated 84-instrument liquid multi-market L4 sector leader universe spanning
 * CN_A (22), HK (10), US (40), JP (6), and KR (6) across all 6 sector presets:
 * `tech_semi`, `healthcare`, `financials`, `consumer`, `energy_industrial`, `dividend_defensive`.
 */
export const BUILTIN_L4_SECTOR_UNIVERSE: readonly BuiltinL4SectorDefinition[] = [
  // 1. Tech, AI & Semiconductors (23: 12 US, 4 CN_A, 3 HK, 2 JP, 2 KR)
  defineL4Sector({
    symbol: 'NVDA',
    market: 'US',
    currency: 'USD',
    nameZh: 'NVIDIA (NVDA)',
    nameEn: 'NVIDIA (NVDA)',
    sectorTag: 'Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'AAPL',
    market: 'US',
    currency: 'USD',
    nameZh: 'Apple (AAPL)',
    nameEn: 'Apple (AAPL)',
    sectorTag: 'Consumer Tech',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'MSFT',
    market: 'US',
    currency: 'USD',
    nameZh: 'Microsoft (MSFT)',
    nameEn: 'Microsoft (MSFT)',
    sectorTag: 'Cloud & Software',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'AVGO',
    market: 'US',
    currency: 'USD',
    nameZh: 'Broadcom (AVGO)',
    nameEn: 'Broadcom (AVGO)',
    sectorTag: 'Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'TSM',
    market: 'US',
    currency: 'USD',
    nameZh: 'TSMC ADR (TSM)',
    nameEn: 'TSMC ADR (TSM)',
    sectorTag: 'Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'XLK',
    market: 'US',
    currency: 'USD',
    nameZh: 'Technology Select Sector SPDR (XLK)',
    nameEn: 'Technology Select Sector SPDR (XLK)',
    sectorTag: 'Tech Sector ETF',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'SMH',
    market: 'US',
    currency: 'USD',
    nameZh: 'VanEck Semiconductor ETF (SMH)',
    nameEn: 'VanEck Semiconductor ETF (SMH)',
    sectorTag: 'Semiconductor ETF',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'META',
    market: 'US',
    currency: 'USD',
    nameZh: 'Meta Platforms (META)',
    nameEn: 'Meta Platforms (META)',
    sectorTag: 'Internet & AI',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'GOOGL',
    market: 'US',
    currency: 'USD',
    nameZh: 'Alphabet (GOOGL)',
    nameEn: 'Alphabet (GOOGL)',
    sectorTag: 'Internet & AI',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'AMD',
    market: 'US',
    currency: 'USD',
    nameZh: 'Advanced Micro Devices (AMD)',
    nameEn: 'Advanced Micro Devices (AMD)',
    sectorTag: 'Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'ORCL',
    market: 'US',
    currency: 'USD',
    nameZh: 'Oracle (ORCL)',
    nameEn: 'Oracle (ORCL)',
    sectorTag: 'Enterprise Cloud & AI',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: 'ASML',
    market: 'US',
    currency: 'USD',
    nameZh: 'ASML Holding (ASML)',
    nameEn: 'ASML Holding (ASML)',
    sectorTag: 'Semiconductor Lithography',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '300750',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '宁德时代',
    nameEn: 'CATL (300750)',
    sectorTag: 'New Energy & Battery',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '688981',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中芯国际',
    nameEn: 'SMIC (688981)',
    sectorTag: 'CN Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '002371',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '北方华创',
    nameEn: 'NAURA Technology (002371)',
    sectorTag: 'CN Semiconductor Equipment',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '601138',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '工业富联',
    nameEn: 'Foxconn Industrial Internet (601138)',
    sectorTag: 'CN AI Server & Hardware',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '00700',
    market: 'HK',
    currency: 'HKD',
    nameZh: '腾讯控股 (00700.HK)',
    nameEn: 'Tencent Holdings (00700.HK)',
    sectorTag: 'HK Internet & AI',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '01810',
    market: 'HK',
    currency: 'HKD',
    nameZh: '小米集团-W (01810.HK)',
    nameEn: 'Xiaomi Corp (01810.HK)',
    sectorTag: 'HK Consumer Tech & EV',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '00981',
    market: 'HK',
    currency: 'HKD',
    nameZh: '中芯国际 (00981.HK)',
    nameEn: 'SMIC HK (00981.HK)',
    sectorTag: 'HK Semiconductors',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '6758.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '索尼集团 (6758.T)',
    nameEn: 'Sony Group (6758.T)',
    sectorTag: 'JP Tech & Entertainment',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '8035.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '东京电子 (8035.T)',
    nameEn: 'Tokyo Electron (8035.T)',
    sectorTag: 'JP Semiconductor Equipment',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '005930.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: '三星电子 (005930.KS)',
    nameEn: 'Samsung Electronics (005930.KS)',
    sectorTag: 'KR Semiconductors & Tech',
    usSector: 'tech_semi'
  }),
  defineL4Sector({
    symbol: '000660.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: 'SK海力士 (000660.KS)',
    nameEn: 'SK Hynix (000660.KS)',
    sectorTag: 'KR Memory Semiconductors',
    usSector: 'tech_semi'
  }),

  // 2. Healthcare (10: 6 US, 3 CN_A, 1 KR)
  defineL4Sector({
    symbol: 'LLY',
    market: 'US',
    currency: 'USD',
    nameZh: 'Eli Lilly (LLY)',
    nameEn: 'Eli Lilly (LLY)',
    sectorTag: 'Pharma & Biotech',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: 'UNH',
    market: 'US',
    currency: 'USD',
    nameZh: 'UnitedHealth Group (UNH)',
    nameEn: 'UnitedHealth Group (UNH)',
    sectorTag: 'Managed Healthcare',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: 'JNJ',
    market: 'US',
    currency: 'USD',
    nameZh: 'Johnson & Johnson (JNJ)',
    nameEn: 'Johnson & Johnson (JNJ)',
    sectorTag: 'Diversified Healthcare',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: 'XLV',
    market: 'US',
    currency: 'USD',
    nameZh: 'Health Care Select Sector SPDR (XLV)',
    nameEn: 'Health Care Select Sector SPDR (XLV)',
    sectorTag: 'Healthcare Sector ETF',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: 'ABBV',
    market: 'US',
    currency: 'USD',
    nameZh: 'AbbVie (ABBV)',
    nameEn: 'AbbVie (ABBV)',
    sectorTag: 'Biopharma',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: 'TMO',
    market: 'US',
    currency: 'USD',
    nameZh: 'Thermo Fisher Scientific (TMO)',
    nameEn: 'Thermo Fisher Scientific (TMO)',
    sectorTag: 'Life Sciences & Diagnostics',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: '600276',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '恒瑞医药',
    nameEn: 'Hengrui Pharma (600276)',
    sectorTag: 'CN Innovative Pharma',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: '300760',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '迈瑞医疗',
    nameEn: 'Mindray Medical (300760)',
    sectorTag: 'CN Medical Devices',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: '603259',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '药明康德',
    nameEn: 'WuXi AppTec (603259)',
    sectorTag: 'CN Biopharma CXO',
    usSector: 'healthcare'
  }),
  defineL4Sector({
    symbol: '207940.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: '三星生物制剂 (207940.KS)',
    nameEn: 'Samsung Biologics (207940.KS)',
    sectorTag: 'KR Biologics CDMO',
    usSector: 'healthcare'
  }),

  // 3. Financials (15: 6 US, 4 CN_A, 3 HK, 1 JP, 1 KR)
  defineL4Sector({
    symbol: 'JPM',
    market: 'US',
    currency: 'USD',
    nameZh: 'JPMorgan Chase (JPM)',
    nameEn: 'JPMorgan Chase (JPM)',
    sectorTag: 'Money Center Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: 'BRK.B',
    market: 'US',
    currency: 'USD',
    nameZh: 'Berkshire Hathaway B (BRK.B)',
    nameEn: 'Berkshire Hathaway B (BRK.B)',
    sectorTag: 'Diversified Financials',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: 'V',
    market: 'US',
    currency: 'USD',
    nameZh: 'Visa (V)',
    nameEn: 'Visa (V)',
    sectorTag: 'Payments Network',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: 'XLF',
    market: 'US',
    currency: 'USD',
    nameZh: 'Financial Select Sector SPDR (XLF)',
    nameEn: 'Financial Select Sector SPDR (XLF)',
    sectorTag: 'Financials Sector ETF',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: 'MA',
    market: 'US',
    currency: 'USD',
    nameZh: 'Mastercard (MA)',
    nameEn: 'Mastercard (MA)',
    sectorTag: 'Payments Network',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: 'GS',
    market: 'US',
    currency: 'USD',
    nameZh: 'Goldman Sachs (GS)',
    nameEn: 'Goldman Sachs (GS)',
    sectorTag: 'Investment Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '600036',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '招商银行',
    nameEn: 'China Merchants Bank (600036)',
    sectorTag: 'CN Retail Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '601318',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中国平安',
    nameEn: 'Ping An Insurance (601318)',
    sectorTag: 'CN Insurance',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '601398',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '工商银行',
    nameEn: 'ICBC (601398)',
    sectorTag: 'CN State Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '600030',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中信证券',
    nameEn: 'CITIC Securities (600030)',
    sectorTag: 'CN Investment Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '00005',
    market: 'HK',
    currency: 'HKD',
    nameZh: '汇丰控股 (00005.HK)',
    nameEn: 'HSBC Holdings (00005.HK)',
    sectorTag: 'HK Global Banking',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '00388',
    market: 'HK',
    currency: 'HKD',
    nameZh: '香港交易所 (00388.HK)',
    nameEn: 'HKEX (00388.HK)',
    sectorTag: 'HK Financial Infrastructure',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '01299',
    market: 'HK',
    currency: 'HKD',
    nameZh: '友邦保险 (01299.HK)',
    nameEn: 'AIA Group (01299.HK)',
    sectorTag: 'HK Pan-Asian Insurance',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '8306.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '三菱日联金融 (8306.T)',
    nameEn: 'Mitsubishi UFJ Financial (8306.T)',
    sectorTag: 'JP Megabank',
    usSector: 'financials'
  }),
  defineL4Sector({
    symbol: '105560.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: 'KB金融集团 (105560.KS)',
    nameEn: 'KB Financial Group (105560.KS)',
    sectorTag: 'KR Banking & Finance',
    usSector: 'financials'
  }),

  // 4. Consumer (14: 5 US, 4 CN_A, 2 HK, 2 JP, 1 KR)
  defineL4Sector({
    symbol: 'AMZN',
    market: 'US',
    currency: 'USD',
    nameZh: 'Amazon (AMZN)',
    nameEn: 'Amazon (AMZN)',
    sectorTag: 'E-Commerce & Cloud',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: 'COST',
    market: 'US',
    currency: 'USD',
    nameZh: 'Costco Wholesale (COST)',
    nameEn: 'Costco Wholesale (COST)',
    sectorTag: 'Warehouse Retail',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: 'WMT',
    market: 'US',
    currency: 'USD',
    nameZh: 'Walmart (WMT)',
    nameEn: 'Walmart (WMT)',
    sectorTag: 'Broadline Retail',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: 'XLY',
    market: 'US',
    currency: 'USD',
    nameZh: 'Consumer Discretionary SPDR (XLY)',
    nameEn: 'Consumer Discretionary SPDR (XLY)',
    sectorTag: 'Consumer Sector ETF',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: 'KO',
    market: 'US',
    currency: 'USD',
    nameZh: 'Coca-Cola (KO)',
    nameEn: 'Coca-Cola (KO)',
    sectorTag: 'Beverages',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '600519',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '贵州茅台',
    nameEn: 'Kweichow Moutai (600519)',
    sectorTag: 'CN Baijiu & Consumer',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '000858',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '五粮液',
    nameEn: 'Wuliangye (000858)',
    sectorTag: 'CN Baijiu & Consumer',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '000333',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '美的集团',
    nameEn: 'Midea Group (000333)',
    sectorTag: 'CN Home Appliances',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '002594',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '比亚迪',
    nameEn: 'BYD (002594)',
    sectorTag: 'CN EV & Auto Leader',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '09988',
    market: 'HK',
    currency: 'HKD',
    nameZh: '阿里巴巴-W (09988.HK)',
    nameEn: 'Alibaba Group (09988.HK)',
    sectorTag: 'HK E-Commerce & Cloud',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '03690',
    market: 'HK',
    currency: 'HKD',
    nameZh: '美团-W (03690.HK)',
    nameEn: 'Meituan (03690.HK)',
    sectorTag: 'HK Local Services',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '7203.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '丰田汽车 (7203.T)',
    nameEn: 'Toyota Motor (7203.T)',
    sectorTag: 'JP Automotive Leader',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '9983.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '迅销优衣库 (9983.T)',
    nameEn: 'Fast Retailing (9983.T)',
    sectorTag: 'JP Apparel Retail',
    usSector: 'consumer'
  }),
  defineL4Sector({
    symbol: '005380.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: '现代汽车 (005380.KS)',
    nameEn: 'Hyundai Motor (005380.KS)',
    sectorTag: 'KR Automotive',
    usSector: 'consumer'
  }),

  // 5. Energy & Industrial (11: 6 US, 3 CN_A, 1 JP, 1 KR)
  defineL4Sector({
    symbol: 'XOM',
    market: 'US',
    currency: 'USD',
    nameZh: 'Exxon Mobil (XOM)',
    nameEn: 'Exxon Mobil (XOM)',
    sectorTag: 'Integrated Energy',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: 'CAT',
    market: 'US',
    currency: 'USD',
    nameZh: 'Caterpillar (CAT)',
    nameEn: 'Caterpillar (CAT)',
    sectorTag: 'Heavy Machinery',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: 'XLE',
    market: 'US',
    currency: 'USD',
    nameZh: 'Energy Select Sector SPDR (XLE)',
    nameEn: 'Energy Select Sector SPDR (XLE)',
    sectorTag: 'Energy Sector ETF',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: 'XLI',
    market: 'US',
    currency: 'USD',
    nameZh: 'Industrial Select Sector SPDR (XLI)',
    nameEn: 'Industrial Select Sector SPDR (XLI)',
    sectorTag: 'Industrial Sector ETF',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: 'CVX',
    market: 'US',
    currency: 'USD',
    nameZh: 'Chevron (CVX)',
    nameEn: 'Chevron (CVX)',
    sectorTag: 'Integrated Energy',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: 'GE',
    market: 'US',
    currency: 'USD',
    nameZh: 'GE Aerospace (GE)',
    nameEn: 'GE Aerospace (GE)',
    sectorTag: 'Aerospace & Industrial',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: '601899',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '紫金矿业',
    nameEn: 'Zijin Mining (601899)',
    sectorTag: 'CN Metals & Mining',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: '601857',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中国石油',
    nameEn: 'PetroChina (601857)',
    sectorTag: 'CN Energy',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: '600309',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '万华化学',
    nameEn: 'Wanhua Chemical (600309)',
    sectorTag: 'CN Specialty Chemicals',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: '6861.T',
    market: 'JP',
    currency: 'JPY',
    nameZh: '基恩士 (6861.T)',
    nameEn: 'Keyence (6861.T)',
    sectorTag: 'JP Factory Automation',
    usSector: 'energy_industrial'
  }),
  defineL4Sector({
    symbol: '373220.KS',
    market: 'KR',
    currency: 'KRW',
    nameZh: 'LG新能源 (373220.KS)',
    nameEn: 'LG Energy Solution (373220.KS)',
    sectorTag: 'KR EV Battery',
    usSector: 'energy_industrial'
  }),

  // 6. Dividend & Defensive (11: 5 US, 4 CN_A, 2 HK)
  defineL4Sector({
    symbol: 'SCHD',
    market: 'US',
    currency: 'USD',
    nameZh: 'Schwab U.S. Dividend Equity ETF (SCHD)',
    nameEn: 'Schwab U.S. Dividend Equity ETF (SCHD)',
    sectorTag: 'US Dividend ETF',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: 'XLP',
    market: 'US',
    currency: 'USD',
    nameZh: 'Consumer Staples SPDR (XLP)',
    nameEn: 'Consumer Staples SPDR (XLP)',
    sectorTag: 'Consumer Staples ETF',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: 'XLU',
    market: 'US',
    currency: 'USD',
    nameZh: 'Utilities Select Sector SPDR (XLU)',
    nameEn: 'Utilities Select Sector SPDR (XLU)',
    sectorTag: 'Utilities ETF',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: 'VYM',
    market: 'US',
    currency: 'USD',
    nameZh: 'Vanguard High Dividend Yield ETF (VYM)',
    nameEn: 'Vanguard High Dividend Yield ETF (VYM)',
    sectorTag: 'US High Yield ETF',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: 'PG',
    market: 'US',
    currency: 'USD',
    nameZh: 'Procter & Gamble (PG)',
    nameEn: 'Procter & Gamble (PG)',
    sectorTag: 'US Consumer Staples Leader',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '600900',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '长江电力',
    nameEn: 'China Yangtze Power (600900)',
    sectorTag: 'CN Utilities & Hydro',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '601088',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中国神华',
    nameEn: 'China Shenhua Energy (601088)',
    sectorTag: 'CN High Dividend Coal',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '600941',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '中国移动',
    nameEn: 'China Mobile (600941)',
    sectorTag: 'CN Telecom Dividend',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '601939',
    market: 'CN_A',
    currency: 'CNY',
    nameZh: '建设银行',
    nameEn: 'China Construction Bank (601939)',
    sectorTag: 'CN High Dividend Banking',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '00941',
    market: 'HK',
    currency: 'HKD',
    nameZh: '中国移动 (00941.HK)',
    nameEn: 'China Mobile HK (00941.HK)',
    sectorTag: 'HK Telecom Dividend',
    usSector: 'dividend_defensive'
  }),
  defineL4Sector({
    symbol: '00883',
    market: 'HK',
    currency: 'HKD',
    nameZh: '中国海洋石油 (00883.HK)',
    nameEn: 'CNOOC (00883.HK)',
    sectorTag: 'HK Offshore Energy Dividend',
    usSector: 'dividend_defensive'
  })
] as const

const L4_BY_MARKET_SYMBOL = new Map<string, BuiltinL4SectorDefinition>()
const L4_BY_NORM_SYMBOL = new Map<string, BuiltinL4SectorDefinition>()
for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
  const norm = normalizeUnderlyingKey(def.symbol, def.market)
  const identity = normalizeInstrumentIdentity({ symbol: def.symbol, market: def.market })
  L4_BY_MARKET_SYMBOL.set(`${def.market}:${norm}`, def)
  if (identity.canonicalSymbol) {
    L4_BY_MARKET_SYMBOL.set(`${def.market}:${identity.canonicalSymbol}`, def)
  }
  if (identity.displaySymbol) {
    L4_BY_MARKET_SYMBOL.set(`${def.market}:${identity.displaySymbol}`, def)
  }
  if (!L4_BY_NORM_SYMBOL.has(norm)) {
    L4_BY_NORM_SYMBOL.set(norm, def)
  }
  if (identity.displaySymbol && !L4_BY_NORM_SYMBOL.has(identity.displaySymbol)) {
    L4_BY_NORM_SYMBOL.set(identity.displaySymbol, def)
  }
}

export function getLocalizedL4SectorName(
  def: BuiltinL4SectorDefinition,
  locale: AppLocale = getAppLocale()
): string {
  if (def.market === 'US' || locale === 'en') return def.nameEn
  return def.nameZh
}

export function findBuiltinL4SectorDefinition(
  symbol: string,
  market?: Market | null
): BuiltinL4SectorDefinition | null {
  const norm = normalizeUnderlyingKey(symbol, market)
  if (!norm) return null
  if (market) {
    const exact = L4_BY_MARKET_SYMBOL.get(`${market}:${norm}`)
    if (exact) return exact
    const identity = normalizeInstrumentIdentity({ symbol, market })
    const byCanonical = L4_BY_MARKET_SYMBOL.get(`${market}:${identity.canonicalSymbol}`)
    if (byCanonical) return byCanonical
    const byDisplay = L4_BY_MARKET_SYMBOL.get(`${market}:${identity.displaySymbol}`)
    if (byDisplay) return byDisplay
  }
  return L4_BY_NORM_SYMBOL.get(norm) ?? null
}

// ---------------------------------------------------------------------------
// Prewarm Target Builder (One-Click Incremental OHLCV Prewarm)
// ---------------------------------------------------------------------------

export interface ScreeningUniversePrewarmTarget {
  market: Market
  symbol: string
  name: string
  currency?: CurrencyCode
  tier?: ScreeningFunnelTier
  usSector?: L4ConcreteUsSector
}

export interface GetScreeningUniversePrewarmTargetsInput {
  tiers?: readonly ScreeningFunnelTier[]
  markets?: readonly Market[]
  usSector?: UsSectorPresetId
  includeBuiltinEtfs?: boolean
  includeL4Universe?: boolean
  extraTargets?: readonly {
    market: Market
    symbol: string
    name: string
    currency?: CurrencyCode
    tier?: ScreeningFunnelTier
  }[]
  locale?: AppLocale
  limit?: number
}

/**
 * Returns deduplicated `{ market, symbol, name }[]` targets across requested screening tiers
 * (extra user holdings/watchlist -> L3 Core ETFs -> L4 84-symbol multi-market leaders) for
 * one-click incremental OHLCV prewarm.
 */
export function getScreeningUniversePrewarmTargets(
  input: GetScreeningUniversePrewarmTargetsInput = {}
): ScreeningUniversePrewarmTarget[] {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const tierSet =
    input.tiers && input.tiers.length > 0 ? new Set<ScreeningFunnelTier>(input.tiers) : null
  const marketSet =
    input.markets && input.markets.length > 0 ? new Set<Market>(input.markets) : null
  const usSector: UsSectorPresetId =
    input.usSector && VALID_US_SECTOR_SET.has(input.usSector) ? input.usSector : 'all'

  const includeBuiltinEtfs =
    input.includeBuiltinEtfs ?? (tierSet ? tierSet.has('L3_core_etfs') : true)
  const includeL4Universe =
    input.includeL4Universe ?? (tierSet ? tierSet.has('L4_cn_us_sectors') : true)

  const seen = new Set<string>()
  const targets: ScreeningUniversePrewarmTarget[] = []

  const tryPush = (candidate: ScreeningUniversePrewarmTarget): void => {
    const cleanSymbol = candidate.symbol.trim()
    if (!cleanSymbol) return
    if (marketSet && !marketSet.has(candidate.market)) return
    const identity = normalizeInstrumentIdentity({
      symbol: cleanSymbol,
      market: candidate.market
    })
    const dedupeKey =
      identity.canonicalSymbol.length > 0
        ? `${candidate.market}:${identity.canonicalSymbol}`
        : `${candidate.market}:${cleanSymbol.toUpperCase()}`
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    targets.push({
      ...candidate,
      symbol: cleanSymbol,
      name: candidate.name.trim() || cleanSymbol
    })
  }

  if (input.extraTargets) {
    for (const extra of input.extraTargets) {
      if (!extra) continue
      if (tierSet && extra.tier && !tierSet.has(extra.tier)) continue
      tryPush({
        market: extra.market,
        symbol: extra.symbol,
        name: extra.name,
        currency: extra.currency,
        tier: extra.tier
      })
    }
  }

  if (includeBuiltinEtfs) {
    for (const etf of BUILTIN_QUANT_ETF_UNIVERSE) {
      tryPush({
        market: etf.market,
        symbol: etf.symbol,
        name: getLocalizedBuiltinQuantEtfName(etf, locale),
        currency: etf.currency,
        tier: 'L3_core_etfs'
      })
    }
  }

  if (includeL4Universe) {
    for (const def of BUILTIN_L4_SECTOR_UNIVERSE) {
      if (usSector !== 'all' && def.usSector !== usSector) continue
      tryPush({
        market: def.market,
        symbol: def.symbol,
        name: getLocalizedL4SectorName(def, locale),
        currency: def.currency,
        tier: 'L4_cn_us_sectors',
        usSector: def.usSector
      })
    }
  }

  if (typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit > 0) {
    return targets.slice(0, Math.trunc(input.limit))
  }
  return targets
}

// ---------------------------------------------------------------------------
// Input Interfaces
// ---------------------------------------------------------------------------

export interface ScreeningFunnelEntryInput {
  symbol: string
  market: Market
  name: string
  tier: ScreeningFunnelTier
  sectorTag?: string | null
  usSector?: L4ConcreteUsSector | null
  bars: readonly OhlcvBarRecord[]
  fundamentals?: FundamentalsSnapshotRecord | null
  currentWeightBps?: number | null
  targetWeightBps?: number | null
}

export interface ScreeningFunnelPersonalHoldingsOverlay {
  directWeightBpsByKey?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookThroughWeightBpsByKey?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  heldKeys?: ReadonlySet<string> | readonly string[]
}

export interface RunControlledScreeningFunnelInput {
  request?: ScreeningFunnelRequest
  entries: readonly ScreeningFunnelEntryInput[]
  personalOverlay?: ScreeningFunnelPersonalHoldingsOverlay
  directWeightBpsBySymbol?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookThroughOverlapBpsBySymbol?: ReadonlyMap<string, number> | Readonly<Record<string, number>>
  lookthrough?: LookthroughResult | null
  personalRealInvestableBaseMinor?: number | null
  reserveWindowDays?: number
  locale?: AppLocale
  nowIso?: string
}

// ---------------------------------------------------------------------------
// Pure Helpers
// ---------------------------------------------------------------------------

const MIN_CONFIRMED_BARS = 20
const VALID_TIER_SET = new Set<string>(SCREENING_FUNNEL_TIERS)
const VALID_US_SECTOR_SET = new Set<string>(US_SECTOR_PRESETS)

const TIER_PRIORITY: Readonly<Record<ScreeningFunnelTier, number>> = {
  L1_holdings: 0,
  L2_watchlist: 1,
  L3_core_etfs: 2,
  L4_cn_us_sectors: 3
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.trunc(value)))
}

function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** decimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function addWeightEntriesToMap(
  target: Map<string, number>,
  source: ReadonlyMap<string, number> | Readonly<Record<string, number>> | undefined
): void {
  if (!source) return
  const pairs: Iterable<[string, number]> =
    source instanceof Map ? source.entries() : Object.entries(source)

  for (const [rawKey, rawVal] of pairs) {
    if (!Number.isFinite(rawVal) || rawVal < 0) continue
    const val = Math.round(rawVal)
    const trimmed = rawKey.trim().toUpperCase()
    if (!trimmed) continue
    target.set(trimmed, val)
    const colonIdx = trimmed.indexOf(':')
    if (colonIdx > 0 && colonIdx < trimmed.length - 1) {
      const mkt = trimmed.slice(0, colonIdx) as Market
      const sym = trimmed.slice(colonIdx + 1)
      const norm = normalizeUnderlyingKey(sym, mkt)
      if (norm) {
        target.set(`${mkt}:${norm}`, val)
        if (!target.has(norm)) {
          target.set(norm, val)
        }
      }
    } else {
      const norm = normalizeUnderlyingKey(trimmed)
      if (norm) {
        target.set(norm, val)
      }
    }
  }
}

function lookupWeightBps(
  map: ReadonlyMap<string, number>,
  symbol: string,
  market: Market
): number {
  const upper = symbol.trim().toUpperCase()
  const norm = normalizeUnderlyingKey(symbol, market)
  const marketNorm = `${market}:${norm}`
  const marketUpper = `${market}:${upper}`
  if (map.has(marketNorm)) return map.get(marketNorm)!
  if (map.has(marketUpper)) return map.get(marketUpper)!
  if (norm && map.has(norm)) return map.get(norm)!
  if (map.has(upper)) return map.get(upper)!
  return 0
}

function inferUsSectorFromMeta(
  symbol: string,
  market: Market,
  sectorTag?: string | null,
  name?: string | null
): L4ConcreteUsSector | null {
  const builtin = findBuiltinL4SectorDefinition(symbol, market)
  if (builtin) return builtin.usSector
  const text = `${sectorTag ?? ''} ${name ?? ''}`.toLowerCase()
  if (/semi|chip|tech|software|cloud|ai|半导体|芯片|科技|软件|人工智能|算力/.test(text)) {
    return 'tech_semi'
  }
  if (/health|pharma|biotech|medical|医药|医疗|生物|健康/.test(text)) {
    return 'healthcare'
  }
  if (/bank|financ|insur|payment|broker|银行|金融|保险|证券/.test(text)) {
    return 'financials'
  }
  if (/consumer|retail|baijiu|food|beverage|appliance|消费|白酒|零售|食品|家电/.test(text)) {
    return 'consumer'
  }
  if (/energy|oil|industrial|machin|mining|metal|能源|石油|工业|制造|矿业|机械/.test(text)) {
    return 'energy_industrial'
  }
  if (/dividend|utilit|staple|defensive|yield|power|红利|股息|公用|电力|必选|防守/.test(text)) {
    return 'dividend_defensive'
  }
  return null
}

function resolveDefaultSectorTag(
  entry: ScreeningFunnelEntryInput,
  builtin: BuiltinL4SectorDefinition | null,
  locale: AppLocale
): string {
  if (entry.sectorTag && entry.sectorTag.trim().length > 0) {
    return entry.sectorTag.trim()
  }
  if (builtin) {
    return builtin.sectorTag
  }
  const isEn = locale === 'en'
  if (entry.tier === 'L3_core_etfs' || entry.market === 'CN_ETF') {
    return isEn ? 'Core ETF' : '核心 ETF'
  }
  if (entry.market === 'US') return isEn ? 'US Equity' : '美股标的'
  if (entry.market === 'HK') return isEn ? 'HK Equity' : '港股标的'
  if (entry.market === 'CN_A') return isEn ? 'CN A-Share' : 'A 股标的'
  if (entry.market === 'JP') return isEn ? 'JP Equity' : '日股标的'
  if (entry.market === 'KR') return isEn ? 'KR Equity' : '韩股标的'
  return isEn ? 'Multi-Asset' : '综合资产'
}

/**
 * Evaluates personal bill-reserve safety for a candidate's planned allocation against
 * real investable cash after deducting upcoming mandatory credit-card & recurring obligations.
 */
export function evaluateReserveSafetyStatus(
  plannedAmountBaseMinor: number | null | undefined,
  personalRealInvestableBaseMinor: number | null | undefined
): ScreeningFunnelCandidate['reserveSafetyStatus'] {
  if (
    personalRealInvestableBaseMinor === null ||
    personalRealInvestableBaseMinor === undefined ||
    !Number.isFinite(personalRealInvestableBaseMinor)
  ) {
    return 'unknown'
  }
  if (personalRealInvestableBaseMinor <= 0) {
    return 'shortfall'
  }
  const planned =
    plannedAmountBaseMinor !== null &&
    plannedAmountBaseMinor !== undefined &&
    Number.isFinite(plannedAmountBaseMinor) &&
    plannedAmountBaseMinor > 0
      ? plannedAmountBaseMinor
      : 0

  if (planned > personalRealInvestableBaseMinor) {
    return 'shortfall'
  }
  // Caution when planned allocation exceeds 60% of real investable cash
  if (planned > 0 && planned * 100 > personalRealInvestableBaseMinor * 60) {
    return 'caution'
  }
  return 'safe'
}

function filterConfirmedUniqueBars(bars: readonly OhlcvBarRecord[]): {
  confirmedBars: OhlcvBarRecord[]
  provisionalSkipped: number
} {
  const byDate = new Map<string, OhlcvBarRecord>()
  let provisionalSkipped = 0
  for (const bar of bars) {
    if (!bar) continue
    if (bar.barStatus === 'provisional') {
      provisionalSkipped += 1
      continue
    }
    if (typeof bar.barDate !== 'string' || bar.barDate.trim().length === 0) continue
    if (!Number.isFinite(bar.closeScaled) || bar.closeScaled <= 0) continue
    byDate.set(bar.barDate.trim(), bar)
  }
  const confirmedBars = Array.from(byDate.values()).sort((a, b) =>
    a.barDate.localeCompare(b.barDate)
  )
  return { confirmedBars, provisionalSkipped }
}

function formatBuyZoneLabel(signal: TechnicalBuyZoneSignal, locale: AppLocale): string {
  const isEn = locale === 'en'
  switch (signal) {
    case 'oversold_pullback':
      return isEn ? 'Oversold Pullback' : '超卖回踩区'
    case 'trend_pullback':
      return isEn ? 'Trend Pullback' : '趋势低吸区'
    case 'breakout_watch':
      return isEn ? 'Breakout Watch' : '突破观察区'
    case 'overextended_chase_risk':
      return isEn ? 'Overextended Chase Risk' : '追高风险区'
    case 'downtrend_caution':
      return isEn ? 'Downtrend Caution' : '下行谨慎区'
    case 'neutral':
    default:
      return isEn ? 'Neutral' : '中性观察区'
  }
}

// ---------------------------------------------------------------------------
// Main Pure Engine: Controlled 5-Tier Screening Funnel
// ---------------------------------------------------------------------------

export function runControlledScreeningFunnelPure(
  input: RunControlledScreeningFunnelInput
): ScreeningFunnelResult {
  const locale: AppLocale = input.locale ?? getAppLocale()
  const isEn = locale === 'en'
  const executedAt = input.nowIso ?? new Date().toISOString()
  const request = input.request ?? {}

  const requestedTiers =
    request.tiers && request.tiers.length > 0
      ? request.tiers.filter((t): t is ScreeningFunnelTier => VALID_TIER_SET.has(t))
      : [...SCREENING_FUNNEL_TIERS]
  const tiersIncluded: ScreeningFunnelTier[] = Array.from(new Set(requestedTiers)).sort(
    (a, b) => TIER_PRIORITY[a] - TIER_PRIORITY[b]
  )
  const tierSet = new Set<ScreeningFunnelTier>(tiersIncluded)

  const usSector: UsSectorPresetId =
    request.usSector && VALID_US_SECTOR_SET.has(request.usSector) ? request.usSector : 'all'
  const strategyFilter: DeclarativeStrategyId | 'all' = request.strategyFilter ?? 'all'
  const maxResults = clampInt(request.maxResults ?? 25, 1, 100)
  const plannedAmountBaseMinor = request.plannedAmountBaseMinor
  const reserveWindowDays = clampInt(input.reserveWindowDays ?? 30, 1, 365)
  const personalRealInvestableBaseMinor =
    input.personalRealInvestableBaseMinor !== undefined &&
    input.personalRealInvestableBaseMinor !== null &&
    Number.isFinite(input.personalRealInvestableBaseMinor)
      ? Math.round(input.personalRealInvestableBaseMinor)
      : null

  // Build unified personal direct & look-through overlap maps
  const directWeightMap = new Map<string, number>()
  const lookThroughWeightMap = new Map<string, number>()
  const heldKeySet = new Set<string>()

  if (input.lookthrough) {
    for (const item of input.lookthrough.items) {
      const key = item.underlyingKey.trim().toUpperCase()
      if (!key) continue
      if (item.directWeightBps > 0) {
        directWeightMap.set(key, Math.round(item.directWeightBps))
        heldKeySet.add(key)
      }
      if (item.indirectWeightBps > 0) {
        lookThroughWeightMap.set(key, Math.round(item.indirectWeightBps))
      }
    }
  }

  addWeightEntriesToMap(directWeightMap, input.personalOverlay?.directWeightBpsByKey)
  addWeightEntriesToMap(directWeightMap, input.directWeightBpsBySymbol)
  addWeightEntriesToMap(lookThroughWeightMap, input.personalOverlay?.lookThroughWeightBpsByKey)
  addWeightEntriesToMap(lookThroughWeightMap, input.lookThroughOverlapBpsBySymbol)

  if (input.personalOverlay?.heldKeys) {
    for (const k of input.personalOverlay.heldKeys) {
      const upper = k.trim().toUpperCase()
      if (!upper) continue
      heldKeySet.add(upper)
      const norm = normalizeUnderlyingKey(upper)
      if (norm) heldKeySet.add(norm)
    }
  }

  // Deduplicate entries by (market:normalizedSymbol), keeping highest-priority tier (L1 > L2 > L3 > L4)
  // while inheriting sector metadata from L4 if an earlier tier omitted it.
  const dedupedByKey = new Map<string, ScreeningFunnelEntryInput>()
  for (const entry of input.entries) {
    if (!entry || !tierSet.has(entry.tier)) continue
    const identity = normalizeInstrumentIdentity({ symbol: entry.symbol, market: entry.market })
    const normSym = identity.canonicalSymbol || normalizeUnderlyingKey(entry.symbol, entry.market)
    if (!normSym) continue
    const dedupeKey = `${entry.market}:${normSym}`
    const existing = dedupedByKey.get(dedupeKey)
    if (!existing) {
      dedupedByKey.set(dedupeKey, { ...entry })
    } else if (TIER_PRIORITY[entry.tier] < TIER_PRIORITY[existing.tier]) {
      dedupedByKey.set(dedupeKey, {
        ...entry,
        sectorTag: entry.sectorTag ?? existing.sectorTag,
        usSector: entry.usSector ?? existing.usSector,
        fundamentals: entry.fundamentals ?? existing.fundamentals,
        bars: entry.bars.length >= existing.bars.length ? entry.bars : existing.bars
      })
    } else {
      dedupedByKey.set(dedupeKey, {
        ...existing,
        sectorTag: existing.sectorTag ?? entry.sectorTag,
        usSector: existing.usSector ?? entry.usSector,
        fundamentals: existing.fundamentals ?? entry.fundamentals,
        bars: existing.bars.length >= entry.bars.length ? existing.bars : entry.bars
      })
    }
  }

  // Apply US / L4 sector preset filter
  const filteredEntries: ScreeningFunnelEntryInput[] = []
  for (const entry of dedupedByKey.values()) {
    if (usSector !== 'all' && (entry.tier === 'L4_cn_us_sectors' || entry.market === 'US')) {
      const resolvedSector =
        entry.usSector ??
        inferUsSectorFromMeta(entry.symbol, entry.market, entry.sectorTag, entry.name)
      if (resolvedSector !== usSector) {
        continue
      }
    }
    filteredEntries.push(entry)
  }

  const totalUniverseCount = filteredEntries.length
  let coveredWithBarsCount = 0
  let skippedInsufficientCount = 0
  let l4TotalCount = 0
  let l4InsufficientCount = 0
  const reserveSafetyStatus = evaluateReserveSafetyStatus(
    plannedAmountBaseMinor,
    personalRealInvestableBaseMinor
  )

  const candidates: ScreeningFunnelCandidate[] = []

  for (const entry of filteredEntries) {
    if (entry.tier === 'L4_cn_us_sectors') {
      l4TotalCount += 1
    }

    const { confirmedBars, provisionalSkipped } = filterConfirmedUniqueBars(entry.bars)
    if (confirmedBars.length < MIN_CONFIRMED_BARS) {
      skippedInsufficientCount += 1
      if (entry.tier === 'L4_cn_us_sectors') {
        l4InsufficientCount += 1
      }
      continue
    }

    coveredWithBarsCount += 1

    const normSym = normalizeUnderlyingKey(entry.symbol, entry.market)
    const upperSym = entry.symbol.trim().toUpperCase()
    const overlayDirectBps = lookupWeightBps(directWeightMap, entry.symbol, entry.market)
    const entryDirectBps =
      typeof entry.currentWeightBps === 'number' &&
      Number.isFinite(entry.currentWeightBps) &&
      entry.currentWeightBps > 0
        ? Math.round(entry.currentWeightBps)
        : 0
    const userWeightBps = Math.max(overlayDirectBps, entryDirectBps)
    const userAlreadyHeld =
      entry.tier === 'L1_holdings' ||
      userWeightBps > 0 ||
      heldKeySet.has(`${entry.market}:${normSym}`) ||
      heldKeySet.has(`${entry.market}:${upperSym}`) ||
      heldKeySet.has(normSym) ||
      heldKeySet.has(upperSym)

    const lookThroughOverlapBps = lookupWeightBps(lookThroughWeightMap, entry.symbol, entry.market)

    const strategyResult = evaluateDeclarativeStrategiesPure({
      symbol: entry.symbol,
      market: entry.market,
      bars: confirmedBars,
      fundamentals: entry.fundamentals ?? null,
      currentWeightBps: userWeightBps > 0 ? userWeightBps : entry.currentWeightBps,
      targetWeightBps: entry.targetWeightBps,
      locale,
      nowIso: executedAt
    })

    const { snapshot } = computeTechnicalIndicators({
      symbol: entry.symbol,
      market: entry.market,
      bars: confirmedBars
    })

    const triggeredEvals = strategyResult.strategies
      .filter((s) => s.triggered)
      .sort((a, b) => b.score - a.score || a.strategyId.localeCompare(b.strategyId))
    const matchedStrategies: DeclarativeStrategyId[] = triggeredEvals.map((s) => s.strategyId)

    let strategyScore = 0
    if (strategyFilter !== 'all') {
      const targetEval = strategyResult.strategies.find((s) => s.strategyId === strategyFilter)
      if (!targetEval || !targetEval.triggered) {
        continue
      }
      strategyScore = clamp(Math.round(targetEval.score), 0, 100)
    } else if (triggeredEvals.length > 0) {
      const topScore = triggeredEvals[0].score
      const confluenceBonus = Math.min(10, (triggeredEvals.length - 1) * 4)
      strategyScore = clamp(Math.round(topScore + confluenceBonus), 0, 100)
    } else {
      const nonZeroScores = strategyResult.strategies
        .map((s) => s.score)
        .filter((s) => s > 0)
        .sort((a, b) => b - a)
      const avgTop =
        nonZeroScores.length > 0
          ? nonZeroScores.slice(0, 2).reduce((acc, v) => acc + v, 0) /
            Math.min(2, nonZeroScores.length)
          : 25
      let zoneAdj = 0
      if (
        snapshot.buyZoneSignal === 'trend_pullback' ||
        snapshot.buyZoneSignal === 'oversold_pullback'
      ) {
        zoneAdj = 5
      } else if (snapshot.buyZoneSignal === 'overextended_chase_risk') {
        zoneAdj = -8
      } else if (snapshot.buyZoneSignal === 'downtrend_caution') {
        zoneAdj = -5
      }
      strategyScore = clamp(Math.round(avgTop + zoneAdj), 0, 100)
    }

    const builtin = findBuiltinL4SectorDefinition(entry.symbol, entry.market)
    const sectorTag = resolveDefaultSectorTag(entry, builtin, locale)

    // Transparent bilingual reasons & cautions (zero Emoji, zero Han in EN) with provenance
    const whySelectedEvidence: ScreeningEvidenceItem[] = []
    const cautions: string[] = []

    const selectedReasonsSource =
      strategyFilter !== 'all'
        ? triggeredEvals.filter((s) => s.strategyId === strategyFilter)
        : triggeredEvals.slice(0, 2)

    for (const ev of selectedReasonsSource) {
      const firstEvidence = ev.evidence[0]
      whySelectedEvidence.push({
        code: `strategy_${ev.strategyId}`,
        text: firstEvidence
          ? `${ev.name} (${ev.score}): ${firstEvidence}`
          : `${ev.name} (${ev.score})`,
        source:
          ev.category === 'fundamental' ? 'fundamentals_strategy' : 'declarative_strategy_engine',
        evidenceKind: 'observed'
      })
    }

    if (
      snapshot.buyZoneSignal === 'trend_pullback' ||
      snapshot.buyZoneSignal === 'oversold_pullback' ||
      snapshot.buyZoneSignal === 'breakout_watch'
    ) {
      whySelectedEvidence.push({
        code: `technical_buy_zone_${snapshot.buyZoneSignal}`,
        text: isEn
          ? `Technical zone: ${formatBuyZoneLabel(snapshot.buyZoneSignal, locale)}`
          : `技术区间：${formatBuyZoneLabel(snapshot.buyZoneSignal, locale)}`,
        source: 'technical_buy_zone_model',
        evidenceKind: 'inferred'
      })
    }

    if (whySelectedEvidence.length === 0) {
      whySelectedEvidence.push({
        code: 'funnel_composite_evaluation',
        text: isEn
          ? `Evaluated on ${confirmedBars.length} confirmed daily bars (composite score ${strategyScore})`
          : `基于 ${confirmedBars.length} 根已确认日线评估（策略综合分 ${strategyScore}）`,
        source: 'funnel_strategy_composite',
        evidenceKind: 'inferred'
      })
    }

    const cappedWhySelectedEvidence = whySelectedEvidence.slice(0, 4)
    const reasons = cappedWhySelectedEvidence.map((ev) => ev.text)
    const cleanBars = normalizeCleanBars(confirmedBars)
    const return20dBps = computeLookbackReturnBps(
      cleanBars.map((b) => b.close),
      20
    )
    const whyNowEvidence = buildWhyNowEvidence({
      cleanBars,
      snapshot,
      return20dBps,
      locale
    })

    if (snapshot.overextendedAboveMa5 || snapshot.buyZoneSignal === 'overextended_chase_risk') {
      const biasText =
        snapshot.biasMa5Pct !== null ? `+${snapshot.biasMa5Pct.toFixed(1)}%` : '>5%'
      cautions.push(
        isEn
          ? `Overextended ${biasText} above MA5; avoid chasing highs`
          : `高于 MA5 偏离 ${biasText}，注意追高回撤风险`
      )
    } else if (snapshot.buyZoneSignal === 'downtrend_caution') {
      cautions.push(
        isEn
          ? 'Bearish MA structure; wait for stabilization before sizing up'
          : '均线呈空头下行结构，建议等待企稳信号'
      )
    }

    if (userAlreadyHeld) {
      const wtPct = roundTo(userWeightBps / 100, 2)
      cautions.push(
        isEn
          ? `Already held directly in portfolio${userWeightBps > 0 ? ` (${wtPct.toFixed(2)}% weight)` : ''}`
          : `组合已直接持有该标的${userWeightBps > 0 ? `（当前占比 ${wtPct.toFixed(2)}%）` : ''}`
      )
    }

    if (lookThroughOverlapBps > 0) {
      const overlapPct = roundTo(lookThroughOverlapBps / 100, 2)
      cautions.push(
        isEn
          ? `Indirect ETF/fund look-through overlap detected (${overlapPct.toFixed(2)}% of portfolio)`
          : `穿透持仓重叠提醒：已通过基金/ETF 间接持有约 ${overlapPct.toFixed(2)}% 敞口`
      )
    }

    if (reserveSafetyStatus === 'shortfall') {
      cautions.push(
        isEn
          ? `Planned order exceeds post-reserve investable cash (${reserveWindowDays}d bill reserve protected)`
          : `计划投入超过扣减近 ${reserveWindowDays} 日刚性账单预留后的真实可投现金`
      )
    } else if (reserveSafetyStatus === 'caution') {
      cautions.push(
        isEn
          ? `Planned order uses >60% of post-reserve investable cash (${reserveWindowDays}d buffer)`
          : `计划投入超过真实可投现金的 60%（近 ${reserveWindowDays} 日账单预留后），建议分批`
      )
    }

    const splitJumps = detectSplitLikeDailyJumps(
      confirmedBars.map((b) => ({
        barDate: b.barDate,
        close: b.closeScaled / PRICE_SCALE
      }))
    )
    if (splitJumps.length > 0) {
      cautions.push(
        isEn
          ? `Detected ${splitJumps.length} split-like daily price jump(s); verify QFQ adjustment`
          : `检测到 ${splitJumps.length} 处疑似未复权除权跳变，请核验前复权数据`
      )
    }

    if (provisionalSkipped > 0) {
      cautions.push(
        isEn
          ? `Excluded ${provisionalSkipped} unconfirmed intraday bar(s) from signal evaluation`
          : `已自动过滤 ${provisionalSkipped} 根盘中未收盘临时 K 线`
      )
    }

    candidates.push({
      symbol: entry.symbol,
      market: entry.market,
      name: entry.name,
      sectorTag,
      tier: entry.tier,
      strategyScore,
      matchedStrategies,
      buyZoneSignal: snapshot.buyZoneSignal,
      latestClose: snapshot.latestClose,
      rsi14: snapshot.rsi14,
      userAlreadyHeld,
      userWeightBps,
      lookThroughOverlapBps,
      reserveSafetyStatus,
      dataDate: strategyResult.asOfDate,
      reasons,
      whySelectedEvidence: cappedWhySelectedEvidence,
      whyNowEvidence,
      cautions: cautions.slice(0, 5)
    })
  }

  candidates.sort((a, b) => {
    if (b.strategyScore !== a.strategyScore) return b.strategyScore - a.strategyScore
    if (b.matchedStrategies.length !== a.matchedStrategies.length) {
      return b.matchedStrategies.length - a.matchedStrategies.length
    }
    if (TIER_PRIORITY[a.tier] !== TIER_PRIORITY[b.tier]) {
      return TIER_PRIORITY[a.tier] - TIER_PRIORITY[b.tier]
    }
    const symCmp = a.symbol.localeCompare(b.symbol)
    return symCmp !== 0 ? symCmp : a.market.localeCompare(b.market)
  })

  const coveragePct =
    totalUniverseCount > 0 ? Math.round((coveredWithBarsCount / totalUniverseCount) * 100) : 0

  const degradedNotes: string[] = []
  if (totalUniverseCount === 0) {
    degradedNotes.push(
      isEn
        ? 'No candidate instruments matched the selected tiers and sector filters.'
        : '当前所选分层与板块筛选条件下暂无候选标的。'
    )
  } else if (coveragePct < 50) {
    degradedNotes.push(
      isEn
        ? `Low OHLCV coverage: ${coveredWithBarsCount}/${totalUniverseCount} (${coveragePct}%) symbols have >= ${MIN_CONFIRMED_BARS} confirmed daily bars; ${skippedInsufficientCount} skipped.`
        : `本地 K 线覆盖率偏低：仅 ${coveredWithBarsCount}/${totalUniverseCount}（${coveragePct}%）只标的具备 >= ${MIN_CONFIRMED_BARS} 根已确认日线，已跳过 ${skippedInsufficientCount} 只。`
    )
  }

  if (tiersIncluded.includes('L4_cn_us_sectors') && l4InsufficientCount > 0) {
    degradedNotes.push(
      isEn
        ? `L4 sector pool sync incomplete: ${l4InsufficientCount}/${l4TotalCount} L4 sector symbols lack >= ${MIN_CONFIRMED_BARS} synced daily bars. Run Batch K-Line Sync to expand coverage.`
        : `L4 核心板块池尚未完成同步：${l4InsufficientCount}/${l4TotalCount} 只板块标的不足 ${MIN_CONFIRMED_BARS} 根已确认日线，请先执行批量 K 线同步。`
    )
  }

  if (personalRealInvestableBaseMinor === null) {
    degradedNotes.push(
      isEn
        ? 'Personal investable cash after obligation reserves is unavailable; reserve safety status marked unknown.'
        : '暂未获取扣减账单预留后的真实可投现金，预留安全状态标记为未知（unknown）。'
    )
  } else if (personalRealInvestableBaseMinor <= 0) {
    degradedNotes.push(
      isEn
        ? `Post-reserve investable cash is depleted over the next ${reserveWindowDays} days; new buys carry reserve shortfall risk.`
        : `扣减未来 ${reserveWindowDays} 日刚性账单预留后真实可投现金已不足，新增买入存在现金流缺口风险。`
    )
  }

  return {
    executedAt,
    tiersIncluded,
    usSector,
    strategyFilter,
    totalUniverseCount,
    coveredWithBarsCount,
    coveragePct,
    skippedInsufficientCount,
    candidates: candidates.slice(0, maxResults),
    reserveWindowDays,
    personalRealInvestableBaseMinor,
    degradedNotes
  }
}
