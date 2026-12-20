// Pure deterministic Bilingual Name-to-Code Instrument Resolver for Gildstep v1.1.0.
// Offline-first curated catalog (~135 major global instruments across CN_A, CN_ETF, HK, US, JP,
// KR, Gold, and Crypto) plus local assets & watchlist matching, deduped by unified `identityKey`.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import type {
  AssetClass,
  CurrencyCode,
  InstrumentType,
  Market,
  PriceUnit,
  ResolvedInstrumentMatch
} from '../types/domain'
import { getAppLocale, type AppLocale } from '../i18n/core'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { resolveCanonicalDisplayName } from './usStockNamePolicy'

export type { ResolvedInstrumentMatch }

export interface LocalInstrumentResolverItem {
  symbol: string
  market: Market
  name: string
  nameEn?: string
  currency?: CurrencyCode
  priceUnit?: PriceUnit
  assetClass?: AssetClass
  instrumentType?: InstrumentType
  isIndex?: boolean
}

export interface ResolveInstrumentQueryInput {
  query: string
  market?: Market
  limit?: number
  locale?: AppLocale
  localAssets?: readonly LocalInstrumentResolverItem[]
  localWatchlist?: readonly LocalInstrumentResolverItem[]
}

export interface BuiltinCatalogInstrument {
  symbol: string
  market: Market
  instrumentType?: InstrumentType
  isIndex?: boolean
  name: string
  nameEn: string
  aliases?: readonly string[]
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
}

function inferDefaultsForMarket(market: Market, instrumentType?: InstrumentType): {
  currency: CurrencyCode
  priceUnit: PriceUnit
  assetClass: AssetClass
} {
  switch (market) {
    case 'CN_A':
      return { currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' }
    case 'CN_ETF':
      return { currency: 'CNY', priceUnit: 'share', assetClass: 'etf' }
    case 'CN_OTC_FUND':
      return { currency: 'CNY', priceUnit: 'unit_nav', assetClass: 'mutual_fund' }
    case 'HK':
      return {
        currency: 'HKD',
        priceUnit: 'share',
        assetClass: instrumentType === 'etf' ? 'etf' : 'equity_hk'
      }
    case 'US':
      return {
        currency: 'USD',
        priceUnit: 'share',
        assetClass: instrumentType === 'etf' ? 'etf' : 'equity_us'
      }
    case 'JP':
      return {
        currency: 'JPY',
        priceUnit: 'share',
        assetClass: instrumentType === 'etf' ? 'etf' : 'equity_global'
      }
    case 'KR':
      return {
        currency: 'KRW',
        priceUnit: 'share',
        assetClass: instrumentType === 'etf' ? 'etf' : 'equity_global'
      }
    case 'GOLD_CN':
      return { currency: 'CNY', priceUnit: 'gram', assetClass: 'gold' }
    case 'GOLD_INTL':
      return { currency: 'USD', priceUnit: 'oz', assetClass: 'gold' }
    case 'CRYPTO':
      return { currency: 'USD', priceUnit: 'coin', assetClass: 'crypto' }
    case 'CASH_FI':
      return { currency: 'CNY', priceUnit: 'fiat', assetClass: 'fixed_income' }
    case 'NON_STANDARD':
    default:
      return { currency: 'CNY', priceUnit: 'share', assetClass: 'other' }
  }
}

export const BUILTIN_INSTRUMENT_CATALOG: readonly BuiltinCatalogInstrument[] = [
  // -------------------------------------------------------------------------
  // CN_A Stocks (40)
  // -------------------------------------------------------------------------
  { symbol: '600519', market: 'CN_A', name: '贵州茅台', nameEn: 'Kweichow Moutai', aliases: ['茅台', 'Moutai', 'Maotai'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '300750', market: 'CN_A', name: '宁德时代', nameEn: 'CATL', aliases: ['宁王', 'Contemporary Amperex', 'Ningde'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601318', market: 'CN_A', name: '中国平安', nameEn: 'Ping An Insurance', aliases: ['平安', 'PingAn'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600036', market: 'CN_A', name: '招商银行', nameEn: 'China Merchants Bank', aliases: ['招行', 'CMB'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000858', market: 'CN_A', name: '五粮液', nameEn: 'Wuliangye', aliases: ['WLY'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '002594', market: 'CN_A', name: '比亚迪', nameEn: 'BYD', aliases: ['BYD Auto'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600900', market: 'CN_A', name: '长江电力', nameEn: 'China Yangtze Power', aliases: ['长电', 'Yangtze Power'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601398', market: 'CN_A', name: '工商银行', nameEn: 'ICBC', aliases: ['工行', '宇宙行'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601939', market: 'CN_A', name: '建设银行', nameEn: 'China Construction Bank', aliases: ['建行', 'CCB'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601288', market: 'CN_A', name: '农业银行', nameEn: 'Agricultural Bank of China', aliases: ['农行', 'ABC'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601988', market: 'CN_A', name: '中国银行', nameEn: 'Bank of China', aliases: ['中行', 'BOC'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600000', market: 'CN_A', name: '浦发银行', nameEn: 'Shanghai Pudong Development Bank', aliases: ['浦发', 'SPDB'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000001', market: 'CN_A', name: '平安银行', nameEn: 'Ping An Bank', aliases: ['深发展'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601899', market: 'CN_A', name: '紫金矿业', nameEn: 'Zijin Mining', aliases: ['紫金'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600276', market: 'CN_A', name: '恒瑞医药', nameEn: 'Jiangsu Hengrui Pharmaceuticals', aliases: ['恒瑞', 'Hengrui'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '603259', market: 'CN_A', name: '药明康德', nameEn: 'WuXi AppTec', aliases: ['药明', 'WuXi'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000333', market: 'CN_A', name: '美的集团', nameEn: 'Midea Group', aliases: ['美的', 'Midea'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000651', market: 'CN_A', name: '格力电器', nameEn: 'Gree Electric', aliases: ['格力', 'Gree'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600887', market: 'CN_A', name: '伊利股份', nameEn: 'Inner Mongolia Yili', aliases: ['伊利', 'Yili'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600309', market: 'CN_A', name: '万华化学', nameEn: 'Wanhua Chemical', aliases: ['万华', 'Wanhua'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601012', market: 'CN_A', name: '隆基绿能', nameEn: 'LONGi Green Energy', aliases: ['隆基', 'LONGi'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '002475', market: 'CN_A', name: '立讯精密', nameEn: 'Luxshare Precision', aliases: ['立讯', 'Luxshare'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601138', market: 'CN_A', name: '工业富联', nameEn: 'Foxconn Industrial Internet', aliases: ['富联', 'FII', 'Foxconn'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '688981', market: 'CN_A', name: '中芯国际', nameEn: 'SMIC', aliases: ['中芯', 'Semiconductor Manufacturing'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '688256', market: 'CN_A', name: '寒武纪', nameEn: 'Cambricon Technologies', aliases: ['寒武纪-U', 'Cambricon'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '300059', market: 'CN_A', name: '东方财富', nameEn: 'East Money Information', aliases: ['东财', 'EastMoney'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600030', market: 'CN_A', name: '中信证券', nameEn: 'CITIC Securities', aliases: ['中信', 'CITIC'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601857', market: 'CN_A', name: '中国石油', nameEn: 'PetroChina', aliases: ['中石油'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600028', market: 'CN_A', name: '中国石化', nameEn: 'Sinopec', aliases: ['中石化'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600941', market: 'CN_A', name: '中国移动', nameEn: 'China Mobile', aliases: ['中移动'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601088', market: 'CN_A', name: '中国神华', nameEn: 'China Shenhua Energy', aliases: ['神华', 'Shenhua'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '002230', market: 'CN_A', name: '科大讯飞', nameEn: 'iFLYTEK', aliases: ['讯飞'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '002371', market: 'CN_A', name: '北方华创', nameEn: 'NAURA Technology', aliases: ['华创', 'NAURA'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '300760', market: 'CN_A', name: '迈瑞医疗', nameEn: 'Mindray Bio-Medical', aliases: ['迈瑞', 'Mindray'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '603288', market: 'CN_A', name: '海天味业', nameEn: 'Foshan Haitian Flavouring', aliases: ['海天', 'Haitian'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000568', market: 'CN_A', name: '泸州老窖', nameEn: 'Luzhou Laojiao', aliases: ['老窖'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '600809', market: 'CN_A', name: '山西汾酒', nameEn: 'Shanxi Xinghuacun Fen Wine', aliases: ['汾酒', 'Fenjiu'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '002415', market: 'CN_A', name: '海康威视', nameEn: 'Hikvision', aliases: ['海康'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601888', market: 'CN_A', name: '中国中免', nameEn: 'China Tourism Group Duty Free', aliases: ['中免', 'CTG Duty Free'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '601668', market: 'CN_A', name: '中国建筑', nameEn: 'China State Construction', aliases: ['中建', 'CSCEC'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },

  // -------------------------------------------------------------------------
  // CN_A Major Indices (6)
  // -------------------------------------------------------------------------
  { symbol: '000001', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '上证指数', nameEn: 'SSE Composite Index', aliases: ['上证综指', '大盘', 'SSEC', 'SHCOMP'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000300', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '沪深300', nameEn: 'CSI 300 Index', aliases: ['沪深300指数', 'CSI300'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000905', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '中证500', nameEn: 'CSI 500 Index', aliases: ['CSI500'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000922', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '中证红利', nameEn: 'CSI Dividend Index', aliases: ['中证红利指数', 'CSIDIV'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '399006', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '创业板指', nameEn: 'ChiNext Index', aliases: ['创业板', 'CHINEXT'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },
  { symbol: '000688', market: 'CN_A', instrumentType: 'index', isIndex: true, name: '科创50', nameEn: 'STAR 50 Index', aliases: ['科创板50', 'STAR50'], currency: 'CNY', priceUnit: 'share', assetClass: 'equity_cn' },

  // -------------------------------------------------------------------------
  // CN_ETF (24)
  // -------------------------------------------------------------------------
  { symbol: '510300', market: 'CN_ETF', instrumentType: 'etf', name: '沪深300ETF', nameEn: 'Huatai-PineBridge CSI 300 ETF', aliases: ['300ETF', 'CSI 300 ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '510050', market: 'CN_ETF', instrumentType: 'etf', name: '上证50ETF', nameEn: 'ChinaAMC SSE 50 ETF', aliases: ['50ETF', 'SSE 50 ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '510500', market: 'CN_ETF', instrumentType: 'etf', name: '中证500ETF', nameEn: 'Southern CSI 500 ETF', aliases: ['500ETF', 'CSI 500 ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '512100', market: 'CN_ETF', instrumentType: 'etf', name: '中证1000ETF', nameEn: 'Southern CSI 1000 ETF', aliases: ['1000ETF', 'CSI 1000 ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '159915', market: 'CN_ETF', instrumentType: 'etf', name: '创业板ETF', nameEn: 'E Fund ChiNext ETF', aliases: ['ChiNext ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '588000', market: 'CN_ETF', instrumentType: 'etf', name: '科创50ETF', nameEn: 'ChinaAMC STAR 50 ETF', aliases: ['STAR 50 ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '510880', market: 'CN_ETF', instrumentType: 'etf', name: '红利ETF', nameEn: 'Huatai-PineBridge Dividend ETF', aliases: ['上证红利ETF', 'Dividend ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '515080', market: 'CN_ETF', instrumentType: 'etf', name: '中证红利ETF', nameEn: 'CSI Dividend ETF', aliases: ['红利指数ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '518880', market: 'CN_ETF', instrumentType: 'etf', name: '黄金ETF', nameEn: 'HuaAn Gold ETF', aliases: ['华安黄金ETF', 'Gold ETF CN'], currency: 'CNY', priceUnit: 'share', assetClass: 'gold' },
  { symbol: '159934', market: 'CN_ETF', instrumentType: 'etf', name: '易方达黄金ETF', nameEn: 'E Fund Gold ETF', aliases: ['黄金ETF易方达'], currency: 'CNY', priceUnit: 'share', assetClass: 'gold' },
  { symbol: '513100', market: 'CN_ETF', instrumentType: 'etf', name: '纳指ETF', nameEn: 'Guotai Nasdaq 100 ETF', aliases: ['纳斯达克ETF', '国泰纳指100'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '513500', market: 'CN_ETF', instrumentType: 'etf', name: '标普500ETF', nameEn: 'Bosera S&P 500 ETF', aliases: ['博时标普500'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '513180', market: 'CN_ETF', instrumentType: 'etf', name: '恒生科技指数ETF', nameEn: 'ChinaAMC Hang Seng Tech ETF', aliases: ['恒生科技ETF', 'HSTECH ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '513050', market: 'CN_ETF', instrumentType: 'etf', name: '中概互联ETF', nameEn: 'E Fund China Internet ETF', aliases: ['中概互联网ETF', 'KWEB CN'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '513330', market: 'CN_ETF', instrumentType: 'etf', name: '恒生互联网ETF', nameEn: 'ChinaAMC Hang Seng Internet ETF', aliases: ['恒生互联ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '511010', market: 'CN_ETF', instrumentType: 'etf', name: '国债ETF', nameEn: 'Guotai 5Y Treasury Bond ETF', aliases: ['5年国债ETF', 'Treasury ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'fixed_income' },
  { symbol: '511260', market: 'CN_ETF', instrumentType: 'etf', name: '十年国债ETF', nameEn: '10Y Treasury Bond ETF', aliases: ['10年国债ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'fixed_income' },
  { symbol: '511090', market: 'CN_ETF', instrumentType: 'etf', name: '30年国债ETF', nameEn: '30Y Treasury Bond ETF', aliases: ['三十年国债ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'fixed_income' },
  { symbol: '512480', market: 'CN_ETF', instrumentType: 'etf', name: '半导体ETF', nameEn: 'Semiconductor ETF', aliases: ['芯片ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '512010', market: 'CN_ETF', instrumentType: 'etf', name: '医药ETF', nameEn: 'E Fund CSI 300 Healthcare ETF', aliases: ['Healthcare ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '512880', market: 'CN_ETF', instrumentType: 'etf', name: '证券ETF', nameEn: 'Guotai Securities ETF', aliases: ['券商ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '512690', market: 'CN_ETF', instrumentType: 'etf', name: '酒ETF', nameEn: 'Penghua CSI Liquor ETF', aliases: ['白酒ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '159949', market: 'CN_ETF', instrumentType: 'etf', name: '创业板50ETF', nameEn: 'HuaAn ChiNext 50 ETF', aliases: ['创50ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '513520', market: 'CN_ETF', instrumentType: 'etf', name: '日经ETF', nameEn: 'ChinaAMC Nikkei 225 ETF', aliases: ['日经225ETF'], currency: 'CNY', priceUnit: 'share', assetClass: 'etf' },

  // -------------------------------------------------------------------------
  // HK Stocks & ETFs (20)
  // -------------------------------------------------------------------------
  { symbol: '00700', market: 'HK', name: '腾讯控股', nameEn: 'Tencent Holdings', aliases: ['腾讯', 'Tencent'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09988', market: 'HK', name: '阿里巴巴-W', nameEn: 'Alibaba Group', aliases: ['阿里', '阿里巴巴', 'Alibaba'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '03690', market: 'HK', name: '美团-W', nameEn: 'Meituan', aliases: ['美团'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '01810', market: 'HK', name: '小米集团-W', nameEn: 'Xiaomi Corp', aliases: ['小米', 'Xiaomi'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09618', market: 'HK', name: '京东集团-SW', nameEn: 'JD.com', aliases: ['京东', 'JD'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09999', market: 'HK', name: '网易-S', nameEn: 'NetEase', aliases: ['网易'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09888', market: 'HK', name: '百度集团-SW', nameEn: 'Baidu', aliases: ['百度'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '01024', market: 'HK', name: '快手-W', nameEn: 'Kuaishou Technology', aliases: ['快手', 'Kuaishou'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09866', market: 'HK', name: '蔚来-SW', nameEn: 'NIO', aliases: ['蔚来'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '02015', market: 'HK', name: '理想汽车-W', nameEn: 'Li Auto', aliases: ['理想', 'LiAuto'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '09868', market: 'HK', name: '小鹏汽车-W', nameEn: 'XPeng', aliases: ['小鹏'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '01211', market: 'HK', name: '比亚迪股份', nameEn: 'BYD Company HK', aliases: ['比亚迪港股'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '00941', market: 'HK', name: '中国移动', nameEn: 'China Mobile HK', aliases: ['中移动港股'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '00883', market: 'HK', name: '中国海洋石油', nameEn: 'CNOOC', aliases: ['中海油'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '00005', market: 'HK', name: '汇丰控股', nameEn: 'HSBC Holdings', aliases: ['汇丰', 'HSBC'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '00388', market: 'HK', name: '香港交易所', nameEn: 'HKEX', aliases: ['港交所'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '01299', market: 'HK', name: '友邦保险', nameEn: 'AIA Group', aliases: ['友邦', 'AIA'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '00981', market: 'HK', name: '中芯国际', nameEn: 'SMIC HK', aliases: ['中芯港股'], currency: 'HKD', priceUnit: 'share', assetClass: 'equity_hk' },
  { symbol: '02800', market: 'HK', instrumentType: 'etf', name: '盈富基金', nameEn: 'Tracker Fund of Hong Kong', aliases: ['恒指ETF', 'TraHK'], currency: 'HKD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: '03033', market: 'HK', instrumentType: 'etf', name: '南方恒生科技', nameEn: 'CSOP Hang Seng Tech Index ETF', aliases: ['南方恒科'], currency: 'HKD', priceUnit: 'share', assetClass: 'etf' },

  // -------------------------------------------------------------------------
  // US Stocks & ETFs (35) — Rule #2: authentic official English display names;
  // Chinese names retained strictly inside aliases for bilingual search matching.
  // -------------------------------------------------------------------------
  { symbol: 'NVDA', market: 'US', name: 'NVIDIA Corp.', nameEn: 'NVIDIA Corp.', aliases: ['英伟达', '英伟达公司', 'NVIDIA', 'Nvidia'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'AAPL', market: 'US', name: 'Apple Inc.', nameEn: 'Apple Inc.', aliases: ['苹果', '苹果公司', 'Apple', 'Apple Inc'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'MSFT', market: 'US', name: 'Microsoft Corp.', nameEn: 'Microsoft Corp.', aliases: ['微软', 'Microsoft', 'Microsoft Corp'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'GOOGL', market: 'US', name: 'Alphabet Inc.', nameEn: 'Alphabet Inc.', aliases: ['谷歌', 'Google', 'Alphabet', 'Alphabet (Google)'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'AMZN', market: 'US', name: 'Amazon.com Inc.', nameEn: 'Amazon.com Inc.', aliases: ['亚马逊', 'Amazon', 'Amazon.com'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'META', market: 'US', name: 'Meta Platforms', nameEn: 'Meta Platforms', aliases: ['Meta', 'Facebook', '脸书', 'Meta平台'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'TSLA', market: 'US', name: 'Tesla Inc.', nameEn: 'Tesla Inc.', aliases: ['特斯拉', 'Tesla', 'Tesla Inc'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'BRK.B', market: 'US', name: 'Berkshire Hathaway B', nameEn: 'Berkshire Hathaway B', aliases: ['伯克希尔哈撒韦B', '伯克希尔', 'Berkshire', 'Berkshire Hathaway Class B', 'BRK-B'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'TSM', market: 'US', name: 'Taiwan Semiconductor (TSM)', nameEn: 'Taiwan Semiconductor (TSM)', aliases: ['台积电', 'TSMC', 'Taiwan Semiconductor'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'AVGO', market: 'US', name: 'Broadcom Inc.', nameEn: 'Broadcom Inc.', aliases: ['博通', 'Broadcom', 'Broadcom Inc'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'AMD', market: 'US', name: 'Advanced Micro Devices', nameEn: 'Advanced Micro Devices', aliases: ['超威半导体', 'AMD'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'INTC', market: 'US', name: 'Intel Corp.', nameEn: 'Intel Corp.', aliases: ['英特尔', 'Intel', 'Intel Corp'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'NFLX', market: 'US', name: 'Netflix Inc.', nameEn: 'Netflix Inc.', aliases: ['奈飞', '网飞', 'Netflix'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'ORCL', market: 'US', name: 'Oracle Corp.', nameEn: 'Oracle Corp.', aliases: ['甲骨文', 'Oracle', 'Oracle Corp'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'CRM', market: 'US', name: 'Salesforce Inc.', nameEn: 'Salesforce Inc.', aliases: ['赛富时', 'Salesforce'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'PLTR', market: 'US', name: 'Palantir Technologies', nameEn: 'Palantir Technologies', aliases: ['Palantir'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'ASML', market: 'US', name: 'ASML Holding', nameEn: 'ASML Holding', aliases: ['阿斯麦', 'ASML'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'JPM', market: 'US', name: 'JPMorgan Chase', nameEn: 'JPMorgan Chase', aliases: ['摩根大通', '小摩', 'JP Morgan'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'V', market: 'US', name: 'Visa Inc.', nameEn: 'Visa Inc.', aliases: ['维萨', 'Visa'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'MA', market: 'US', name: 'Mastercard Inc.', nameEn: 'Mastercard Inc.', aliases: ['万事达', 'Mastercard'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'UNH', market: 'US', name: 'UnitedHealth Group', nameEn: 'UnitedHealth Group', aliases: ['联合健康'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'LLY', market: 'US', name: 'Eli Lilly', nameEn: 'Eli Lilly', aliases: ['礼来'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'JNJ', market: 'US', name: 'Johnson & Johnson', nameEn: 'Johnson & Johnson', aliases: ['强生'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'KO', market: 'US', name: 'Coca-Cola Co.', nameEn: 'Coca-Cola Co.', aliases: ['可口可乐', 'Coca-Cola', 'Coca Cola'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'COST', market: 'US', name: 'Costco Wholesale', nameEn: 'Costco Wholesale', aliases: ['开市客', '好市多', 'Costco'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'BABA', market: 'US', name: 'Alibaba Group ADR', nameEn: 'Alibaba Group ADR', aliases: ['阿里巴巴(美股)', 'Alibaba US ADR', 'Alibaba ADR', '阿里美股'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'PDD', market: 'US', name: 'PDD Holdings', nameEn: 'PDD Holdings', aliases: ['拼多多', 'Pinduoduo', 'Temu'], currency: 'USD', priceUnit: 'share', assetClass: 'equity_us' },
  { symbol: 'SPY', market: 'US', instrumentType: 'etf', name: 'SPDR S&P 500 ETF', nameEn: 'SPDR S&P 500 ETF', aliases: ['标普500ETF', '标普500', 'S&P 500', 'SP500'], currency: 'USD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: 'QQQ', market: 'US', instrumentType: 'etf', name: 'Invesco QQQ Trust', nameEn: 'Invesco QQQ Trust', aliases: ['纳指100ETF', '纳指100', '纳斯达克100', 'Nasdaq 100'], currency: 'USD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: 'VOO', market: 'US', instrumentType: 'etf', name: 'Vanguard S&P 500 ETF', nameEn: 'Vanguard S&P 500 ETF', aliases: ['先锋标普500ETF', 'Vanguard SP500'], currency: 'USD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: 'VTI', market: 'US', instrumentType: 'etf', name: 'Vanguard Total Stock Market ETF', nameEn: 'Vanguard Total Stock Market ETF', aliases: ['先锋全美股市ETF'], currency: 'USD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: 'SCHD', market: 'US', instrumentType: 'etf', name: 'Schwab US Dividend Equity ETF', nameEn: 'Schwab US Dividend Equity ETF', aliases: ['嘉信红利ETF', '美股红利'], currency: 'USD', priceUnit: 'share', assetClass: 'etf' },
  { symbol: 'TLT', market: 'US', instrumentType: 'etf', name: 'iShares 20+ Year Treasury ETF', nameEn: 'iShares 20+ Year Treasury ETF', aliases: ['20年美债ETF', '长债ETF', 'iShares 20+ Year Treasury Bond ETF'], currency: 'USD', priceUnit: 'share', assetClass: 'fixed_income' },
  { symbol: 'GLD', market: 'US', instrumentType: 'etf', name: 'SPDR Gold Shares', nameEn: 'SPDR Gold Shares', aliases: ['黄金ETF(美股)', 'SPDR Gold'], currency: 'USD', priceUnit: 'share', assetClass: 'gold' },
  { symbol: 'SGOV', market: 'US', instrumentType: 'etf', name: 'iShares 0-3 Month Treasury Bond ETF', nameEn: 'iShares 0-3 Month Treasury Bond ETF', aliases: ['超短美债ETF'], currency: 'USD', priceUnit: 'share', assetClass: 'fixed_income' },

  // -------------------------------------------------------------------------
  // JP Stocks (10)
  // -------------------------------------------------------------------------
  { symbol: '7203.T', market: 'JP', name: '丰田汽车', nameEn: 'Toyota Motor', aliases: ['丰田', 'Toyota'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '6758.T', market: 'JP', name: '索尼集团', nameEn: 'Sony Group', aliases: ['索尼', 'Sony'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '9984.T', market: 'JP', name: '软银集团', nameEn: 'SoftBank Group', aliases: ['软银', 'SoftBank'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '6861.T', market: 'JP', name: '基恩士', nameEn: 'Keyence', currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '8035.T', market: 'JP', name: '东京电子', nameEn: 'Tokyo Electron', aliases: ['TEL'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '8306.T', market: 'JP', name: '三菱日联金融', nameEn: 'MUFG', aliases: ['三菱UFJ', 'Mitsubishi UFJ'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '7974.T', market: 'JP', name: '任天堂', nameEn: 'Nintendo', currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '9983.T', market: 'JP', name: '迅销(优衣库)', nameEn: 'Fast Retailing (Uniqlo)', aliases: ['优衣库', 'Uniqlo', '迅销'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '6501.T', market: 'JP', name: '日立制作所', nameEn: 'Hitachi', aliases: ['日立'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '4063.T', market: 'JP', name: '信越化学', nameEn: 'Shin-Etsu Chemical', aliases: ['信越'], currency: 'JPY', priceUnit: 'share', assetClass: 'equity_global' },

  // -------------------------------------------------------------------------
  // KR Stocks (8)
  // -------------------------------------------------------------------------
  { symbol: '005930.KS', market: 'KR', name: '三星电子', nameEn: 'Samsung Electronics', aliases: ['三星', 'Samsung'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '000660.KS', market: 'KR', name: 'SK海力士', nameEn: 'SK Hynix', aliases: ['海力士', 'Hynix'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '005380.KS', market: 'KR', name: '现代汽车', nameEn: 'Hyundai Motor', aliases: ['现代', 'Hyundai'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '035420.KS', market: 'KR', name: 'NAVER', nameEn: 'NAVER Corp', currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '035720.KS', market: 'KR', name: 'Kakao', nameEn: 'Kakao Corp', currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '373220.KS', market: 'KR', name: 'LG新能源', nameEn: 'LG Energy Solution', aliases: ['LGES'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '000270.KS', market: 'KR', name: '起亚汽车', nameEn: 'Kia Corp', aliases: ['起亚', 'Kia'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },
  { symbol: '247540.KQ', market: 'KR', name: 'EcoPro BM', nameEn: 'EcoPro BM', aliases: ['EcoPro'], currency: 'KRW', priceUnit: 'share', assetClass: 'equity_global' },

  // -------------------------------------------------------------------------
  // Gold & Crypto (5)
  // -------------------------------------------------------------------------
  { symbol: 'AU99.99', market: 'GOLD_CN', instrumentType: 'gold', name: '上海现货黄金 Au99.99', nameEn: 'Shanghai Spot Gold Au99.99', aliases: ['现货黄金', '沪金', '黄金9999', 'AU9999'], currency: 'CNY', priceUnit: 'gram', assetClass: 'gold' },
  { symbol: 'XAU', market: 'GOLD_INTL', instrumentType: 'gold', name: '国际现货黄金', nameEn: 'Spot Gold (XAU/USD)', aliases: ['伦敦金', '国际黄金', 'XAUUSD', 'Gold Spot'], currency: 'USD', priceUnit: 'oz', assetClass: 'gold' },
  { symbol: 'BTC', market: 'CRYPTO', instrumentType: 'crypto', name: '比特币', nameEn: 'Bitcoin', aliases: ['BTC-USD', 'BTC-USDT'], currency: 'USD', priceUnit: 'coin', assetClass: 'crypto' },
  { symbol: 'ETH', market: 'CRYPTO', instrumentType: 'crypto', name: '以太坊', nameEn: 'Ethereum', aliases: ['ETH-USD', 'ETH-USDT'], currency: 'USD', priceUnit: 'coin', assetClass: 'crypto' },
  { symbol: 'SOL', market: 'CRYPTO', instrumentType: 'crypto', name: 'Solana', nameEn: 'Solana', aliases: ['SOL-USD', 'SOL-USDT'], currency: 'USD', priceUnit: 'coin', assetClass: 'crypto' }
]

interface ScoredMatch {
  identityKey: string
  tier: number
  score: number
  match: ResolvedInstrumentMatch
}

function compactNormalize(value: string): string {
  return value.trim().toLowerCase().replace(/[\s\-_./()（）]+/g, '')
}

function evaluateTextMatch(
  queryLower: string,
  queryCompact: string,
  candidates: readonly (string | undefined)[]
): { score: number; confidence: 'exact' | 'high' | 'medium' } | null {
  let bestScore = 0
  let bestConfidence: 'exact' | 'high' | 'medium' = 'medium'

  for (const raw of candidates) {
    if (!raw) continue
    const lower = raw.trim().toLowerCase()
    if (lower.length === 0) continue
    const compact = compactNormalize(raw)

    if (lower === queryLower || (queryCompact.length > 0 && compact === queryCompact)) {
      if (100 > bestScore) {
        bestScore = 100
        bestConfidence = 'high'
      }
      continue
    }
    if (lower.startsWith(queryLower) || (queryCompact.length > 0 && compact.startsWith(queryCompact))) {
      if (80 > bestScore) {
        bestScore = 80
        bestConfidence = 'high'
      }
      continue
    }
    if (lower.includes(queryLower) || (queryCompact.length >= 2 && compact.includes(queryCompact))) {
      if (55 > bestScore) {
        bestScore = 55
        bestConfidence = 'medium'
      }
    }
  }

  return bestScore > 0 ? { score: bestScore, confidence: bestConfidence } : null
}

function isExactSymbolQueryMatch(
  rawQuery: string,
  itemMarket: Market,
  itemCanonical: string,
  itemDisplay: string,
  itemRawSymbol: string,
  isIndex?: boolean,
  instrumentType?: InstrumentType
): boolean {
  const upperQuery = rawQuery.trim().toUpperCase()
  if (upperQuery.length === 0) return false
  if (
    upperQuery === itemCanonical ||
    upperQuery === itemDisplay ||
    upperQuery === itemRawSymbol.trim().toUpperCase()
  ) {
    return true
  }
  const normalizedQuery = normalizeInstrumentIdentity({
    symbol: upperQuery,
    market: itemMarket,
    isIndex,
    instrumentType
  })
  return (
    normalizedQuery.canonicalSymbol.length > 0 &&
    normalizedQuery.canonicalSymbol === itemCanonical &&
    normalizedQuery.exchange ===
      normalizeInstrumentIdentity({
        symbol: itemRawSymbol,
        market: itemMarket,
        isIndex,
        instrumentType
      }).exchange
  )
}

/**
 * Resolves a user-typed ticker, Chinese name, English name, or alias to ranked
 * `ResolvedInstrumentMatch[]`:
 * 1. Exact symbol match first (`matchedBy: 'symbol'`, `confidence: 'exact'`)
 * 2. Local assets (`matchedBy: 'local_asset'`)
 * 3. Local watchlist (`matchedBy: 'local_watchlist'`)
 * 4. Curated bilingual catalog (`matchedBy: 'builtin_catalog'`)
 * Deduplicated strictly by `identityKey` and capped at `limit` (default 10).
 */
export function resolveInstrumentQueryPure(
  input: ResolveInstrumentQueryInput
): ResolvedInstrumentMatch[] {
  const query = input.query.trim()
  if (query.length === 0) return []

  const marketFilter = input.market
  const effectiveLocale: AppLocale = input.locale ?? getAppLocale()
  const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? 10)))
  const queryLower = query.toLowerCase()
  const queryCompact = compactNormalize(query)

  const byIdentityKey = new Map<string, ScoredMatch>()

  const consider = (candidate: ScoredMatch): void => {
    const existing = byIdentityKey.get(candidate.identityKey)
    if (!existing) {
      byIdentityKey.set(candidate.identityKey, candidate)
      return
    }
    // Lower tier wins (0 = exact symbol, 1 = local_asset, 2 = local_watchlist, 3 = builtin_catalog);
    // within same tier, higher score wins. Preserve nameEn if missing on winner.
    const candidateBetter =
      candidate.tier < existing.tier ||
      (candidate.tier === existing.tier && candidate.score > existing.score)
    if (candidateBetter) {
      if (!candidate.match.nameEn && existing.match.nameEn) {
        candidate.match.nameEn = existing.match.nameEn
      }
      byIdentityKey.set(candidate.identityKey, candidate)
    } else if (!existing.match.nameEn && candidate.match.nameEn) {
      existing.match.nameEn = candidate.match.nameEn
    }
  }

  const processLocalList = (
    items: readonly LocalInstrumentResolverItem[] | undefined,
    sourceKind: 'local_asset' | 'local_watchlist',
    tier: number
  ): void => {
    if (!items || items.length === 0) return
    for (const item of items) {
      if (marketFilter && item.market !== marketFilter) continue
      const id = normalizeInstrumentIdentity({
        symbol: item.symbol,
        market: item.market,
        instrumentType: item.instrumentType,
        isIndex: item.isIndex
      })
      if (id.canonicalSymbol.length === 0) continue

      const defaults = inferDefaultsForMarket(item.market, id.instrumentType)
      const displayLocalName =
        item.market === 'US'
          ? resolveCanonicalDisplayName({
              symbol: id.displaySymbol,
              market: 'US',
              nameEn: item.nameEn,
              rawName: item.name.trim(),
              locale: effectiveLocale
            })
          : item.name.trim() || id.displaySymbol
      const baseMatch = {
        symbol: id.displaySymbol,
        canonicalSymbol: id.canonicalSymbol,
        market: item.market,
        exchange: id.exchange,
        instrumentType: id.instrumentType,
        name: displayLocalName,
        ...(item.nameEn ? { nameEn: item.nameEn } : {}),
        currency: item.currency ?? defaults.currency,
        priceUnit: item.priceUnit ?? defaults.priceUnit,
        assetClass: item.assetClass ?? defaults.assetClass
      }

      if (
        isExactSymbolQueryMatch(
          query,
          item.market,
          id.canonicalSymbol,
          id.displaySymbol,
          item.symbol,
          item.isIndex,
          item.instrumentType
        )
      ) {
        consider({
          identityKey: id.identityKey,
          tier: 0,
          score: sourceKind === 'local_asset' ? 120 : 115,
          match: {
            ...baseMatch,
            confidence: 'exact',
            matchedBy: 'symbol'
          }
        })
        continue
      }

      const textHit = evaluateTextMatch(queryLower, queryCompact, [
        item.name,
        item.nameEn,
        item.symbol,
        id.canonicalSymbol,
        id.displaySymbol
      ])
      if (textHit) {
        consider({
          identityKey: id.identityKey,
          tier,
          score: textHit.score,
          match: {
            ...baseMatch,
            confidence: textHit.score === 100 ? 'exact' : textHit.confidence,
            matchedBy: sourceKind
          }
        })
      }
    }
  }

  processLocalList(input.localAssets, 'local_asset', 1)
  processLocalList(input.localWatchlist, 'local_watchlist', 2)

  for (const item of BUILTIN_INSTRUMENT_CATALOG) {
    if (marketFilter && item.market !== marketFilter) continue
    const id = normalizeInstrumentIdentity({
      symbol: item.symbol,
      market: item.market,
      instrumentType: item.instrumentType,
      isIndex: item.isIndex
    })
    if (id.canonicalSymbol.length === 0) continue

    const displayBuiltinName = resolveCanonicalDisplayName({
      symbol: id.displaySymbol,
      market: item.market,
      nameZh: item.name,
      nameEn: item.nameEn,
      locale: effectiveLocale
    })
    const baseMatch = {
      symbol: id.displaySymbol,
      canonicalSymbol: id.canonicalSymbol,
      market: item.market,
      exchange: id.exchange,
      instrumentType: id.instrumentType,
      name: displayBuiltinName,
      nameEn: item.nameEn,
      currency: item.currency,
      priceUnit: item.priceUnit,
      assetClass: item.assetClass
    }

    if (
      isExactSymbolQueryMatch(
        query,
        item.market,
        id.canonicalSymbol,
        id.displaySymbol,
        item.symbol,
        item.isIndex,
        item.instrumentType
      )
    ) {
      // Slightly prefer stocks/ETFs over indices on bare numeric collision (e.g. '000001') unless index queried
      const typeTieBreak = id.instrumentType === 'index' ? 105 : 110
      consider({
        identityKey: id.identityKey,
        tier: 0,
        score: typeTieBreak,
        match: {
          ...baseMatch,
          confidence: 'exact',
          matchedBy: 'symbol'
        }
      })
      continue
    }

    const textHit = evaluateTextMatch(queryLower, queryCompact, [
      item.name,
      item.nameEn,
      ...(item.aliases ?? []),
      item.symbol,
      id.canonicalSymbol,
      id.displaySymbol
    ])
    if (textHit) {
      consider({
        identityKey: id.identityKey,
        tier: 3,
        score: textHit.score,
        match: {
          ...baseMatch,
          confidence: textHit.confidence,
          matchedBy: 'builtin_catalog'
        }
      })
    }
  }

  return Array.from(byIdentityKey.values())
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier
      if (b.score !== a.score) return b.score - a.score
      return a.identityKey.localeCompare(b.identityKey)
    })
    .slice(0, limit)
    .map((entry) => entry.match)
}
