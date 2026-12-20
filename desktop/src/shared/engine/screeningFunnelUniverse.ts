// Lightweight curated 84-instrument L4 sector leader universe & lookup helpers.
// Split from screeningFunnel.ts so marketBreadthService does not pull strategyRegistry into main startup.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type { CurrencyCode, Market, UsSectorPresetId } from '../types/domain'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { normalizeUnderlyingKey } from './lookthrough'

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
