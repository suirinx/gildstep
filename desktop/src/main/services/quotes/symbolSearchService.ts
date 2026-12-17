import type { AssetClass, AssetRecord, CurrencyCode, Market } from '../../../shared/types/domain'
import { EXPANDED_QDII_FUND_CATALOG } from '../../../shared/engine/marketIntelligencePack'

export interface SymbolSearchItem {
  symbol: string
  name: string
  nameZh?: string
  nameEn?: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  pinyinFull: string
  pinyinInitials: string
  searchAliases?: readonly string[]
  isLocalHolding: boolean
  localAssetId?: string
  isOnlineResult: boolean
  lastPriceScaled?: number | null
  categoryHint?: string
}

export interface SymbolSearchRequest {
  query: string
  allowOnline?: boolean
  limit?: number
  locale?: 'zh-CN' | 'en'
}

export interface SymbolSearchResponse {
  query: string
  localResults: SymbolSearchItem[]
  onlineResults: SymbolSearchItem[]
  merged: SymbolSearchItem[]
  onlineAttempted: boolean
  onlineError: string | null
  elapsedMs: number
}

interface CatalogSeedEntry {
  symbol: string
  name: string
  nameEn: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  pinyinFull: string
  pinyinInitials: string
  searchAliases?: readonly string[]
  categoryHint?: string
}

/**
 * Curated local instant catalog (<50ms in-memory search) covering popular CN A-shares,
 * BSE 920xxx (strictly BJ), HK stocks, US megacaps/ETFs, CN ETFs, and CN OTC/QDII A/C funds.
 */
export const LOCAL_SYMBOL_CATALOG: readonly CatalogSeedEntry[] = [
  // CN A-Shares
  { symbol: '600519', name: '贵州茅台', nameEn: 'Kweichow Moutai', market: 'CN_A', exchange: 'SH', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'guizhoumaotai', pinyinInitials: 'gzmt' },
  { symbol: '300750', name: '宁德时代', nameEn: 'CATL', market: 'CN_A', exchange: 'SZ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'ningdeshidai', pinyinInitials: 'ndsd' },
  { symbol: '600036', name: '招商银行', nameEn: 'China Merchants Bank', market: 'CN_A', exchange: 'SH', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'zhaoshangyinhang', pinyinInitials: 'zsyh' },
  { symbol: '601318', name: '中国平安', nameEn: 'Ping An Insurance', market: 'CN_A', exchange: 'SH', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'zhongguopingan', pinyinInitials: 'zgpa' },
  { symbol: '002594', name: '比亚迪', nameEn: 'BYD', market: 'CN_A', exchange: 'SZ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'biyadi', pinyinInitials: 'byd' },
  { symbol: '000858', name: '五粮液', nameEn: 'Wuliangye', market: 'CN_A', exchange: 'SZ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'wuliangye', pinyinInitials: 'wly' },
  { symbol: '600900', name: '长江电力', nameEn: 'Yangtze Power', market: 'CN_A', exchange: 'SH', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'changjiangdianli', pinyinInitials: 'cjdl' },
  { symbol: '601899', name: '紫金矿业', nameEn: 'Zijin Mining', market: 'CN_A', exchange: 'SH', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'zijinkuangye', pinyinInitials: 'zjky' },
  { symbol: '000333', name: '美的集团', nameEn: 'Midea Group', market: 'CN_A', exchange: 'SZ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'meidijituan', pinyinInitials: 'mdjt' },
  // Beijing Stock Exchange (BSE 920xxx -> strictly BJ)
  { symbol: '920002', name: '万达轴承', nameEn: 'Wanda Bearing (BSE)', market: 'CN_A', exchange: 'BJ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'wandazhoucheng', pinyinInitials: 'wdzc' },
  { symbol: '920008', name: '成电光信', nameEn: 'Chengdian Guangxin (BSE)', market: 'CN_A', exchange: 'BJ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'chengdianguangxin', pinyinInitials: 'cdgx' },
  { symbol: '920060', name: '万源通', nameEn: 'Wanyuantong (BSE)', market: 'CN_A', exchange: 'BJ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'wanyuantong', pinyinInitials: 'wyt' },
  { symbol: '832566', name: '梓橦宫', nameEn: 'Zitonggong (BSE)', market: 'CN_A', exchange: 'BJ', assetClass: 'equity_cn', currency: 'CNY', pinyinFull: 'zitonggong', pinyinInitials: 'ztg' },
  // CN ETFs
  { symbol: '510300', name: '沪深300ETF', nameEn: 'CSI 300 ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'hushen300etf', pinyinInitials: 'hs300' },
  { symbol: '510500', name: '中证500ETF', nameEn: 'CSI 500 ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'zhongzheng500etf', pinyinInitials: 'zz500' },
  { symbol: '159915', name: '创业板ETF', nameEn: 'ChiNext ETF', market: 'CN_ETF', exchange: 'SZ', assetClass: 'etf', currency: 'CNY', pinyinFull: 'chuangyebanetf', pinyinInitials: 'cyb' },
  { symbol: '513100', name: '纳指ETF', nameEn: 'Nasdaq 100 ETF (QDII)', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'nazhietfnasdaq100', pinyinInitials: 'nzetf', categoryHint: 'QDII' },
  { symbol: '513500', name: '标普500ETF', nameEn: 'S&P 500 ETF (QDII)', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'biaopu500etfsp500', pinyinInitials: 'bp500', categoryHint: 'QDII' },
  { symbol: '518880', name: '黄金ETF', nameEn: 'Gold Spot ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'gold', currency: 'CNY', pinyinFull: 'huangjinetf', pinyinInitials: 'hjetf' },
  { symbol: '513180', name: '恒生科技指数ETF', nameEn: 'Hang Seng Tech ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'hengshengkejietf', pinyinInitials: 'hskj' },
  { symbol: '513050', name: '中概互联ETF', nameEn: 'China Internet ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'zhonggaihulianetf', pinyinInitials: 'zghl' },
  { symbol: '510880', name: '红利ETF', nameEn: 'Dividend ETF', market: 'CN_ETF', exchange: 'SH', assetClass: 'etf', currency: 'CNY', pinyinFull: 'honglietf', pinyinInitials: 'hletf' },
  // CN OTC & QDII Funds (A/C shares)
  { symbol: '270042', name: '广发纳斯达克100ETF联接A', nameEn: 'GF Nasdaq 100 Feeder A (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'guangfanasidake100a', pinyinInitials: 'gfnz100a', categoryHint: 'QDII' },
  { symbol: '006479', name: '广发纳斯达克100ETF联接C', nameEn: 'GF Nasdaq 100 Feeder C (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'guangfanasidake100c', pinyinInitials: 'gfnz100c', categoryHint: 'QDII' },
  { symbol: '050025', name: '博时标普500ETF联接A', nameEn: 'Bosera S&P 500 Feeder A (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'boshibiaopu500a', pinyinInitials: 'bsbp500a', categoryHint: 'QDII' },
  { symbol: '006075', name: '博时标普500ETF联接C', nameEn: 'Bosera S&P 500 Feeder C (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'boshibiaopu500c', pinyinInitials: 'bsbp500c', categoryHint: 'QDII' },
  { symbol: '016532', name: '嘉实纳斯达克100ETF联接A', nameEn: 'Harvest Nasdaq 100 Feeder A (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'jiashinasidake100a', pinyinInitials: 'jsnz100a', categoryHint: 'QDII' },
  { symbol: '016533', name: '嘉实纳斯达克100ETF联接C', nameEn: 'Harvest Nasdaq 100 Feeder C (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'jiashinasidake100c', pinyinInitials: 'jsnz100c', categoryHint: 'QDII' },
  { symbol: '017091', name: '南方纳斯达克100指数A', nameEn: 'CSOP Nasdaq 100 Index A (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'nanfangnasidake100a', pinyinInitials: 'nfnz100a', categoryHint: 'QDII' },
  { symbol: '161125', name: '易方达标普500指数A', nameEn: 'E Fund S&P 500 Index A (QDII)', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'yifangdabiaopu500a', pinyinInitials: 'yfdbp500', categoryHint: 'QDII' },
  { symbol: '110011', name: '易方达中小盘混合', nameEn: 'E Fund Quality Growth Mixed', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'yifangdazhongxiaopan', pinyinInitials: 'yfdzxp' },
  { symbol: '005827', name: '易方达蓝筹精选混合', nameEn: 'E Fund Blue Chip Select', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'yifangdalanchoujingxuan', pinyinInitials: 'yfdlcjx' },
  { symbol: '161725', name: '招商中证白酒指数A', nameEn: 'CM China Liquor Index A', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'zhaoshangzhongzhengbaijiu', pinyinInitials: 'zsbj' },
  { symbol: '000216', name: '华安黄金易ETF联接A', nameEn: 'HuaAn Gold ETF Feeder A', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'huaanhuangjinetflianjiea', pinyinInitials: 'hahj' },
  { symbol: '000217', name: '华安黄金易ETF联接C', nameEn: 'HuaAn Gold ETF Feeder C', market: 'CN_OTC_FUND', exchange: 'OTC', assetClass: 'mutual_fund', currency: 'CNY', pinyinFull: 'huaanhuangjinetflianjiec', pinyinInitials: 'hahjc' },
  // HK Stocks
  { symbol: '00700', name: '腾讯控股', nameEn: 'Tencent Holdings', market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD', pinyinFull: 'tengxunkonggu', pinyinInitials: 'txkg' },
  { symbol: '09988', name: '阿里巴巴-W', nameEn: 'Alibaba Group', market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD', pinyinFull: 'alibaba', pinyinInitials: 'albb' },
  { symbol: '03690', name: '美团-W', nameEn: 'Meituan', market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD', pinyinFull: 'meituan', pinyinInitials: 'mt' },
  { symbol: '01810', name: '小米集团-W', nameEn: 'Xiaomi Corp', market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD', pinyinFull: 'xiaomijituan', pinyinInitials: 'xmjt' },
  { symbol: '00941', name: '中国移动', nameEn: 'China Mobile', market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD', pinyinFull: 'zhongguoyidong', pinyinInitials: 'zgyd' },
  { symbol: '02800', name: '盈富基金', nameEn: 'Tracker Fund of HK', market: 'HK', exchange: 'HKEX', assetClass: 'etf', currency: 'HKD', pinyinFull: 'yingfujijin', pinyinInitials: 'yfjj' },
  // US Equities & Global ETFs (Rule #2: ALWAYS authentic official English names; Chinese/pinyin stay search-only aliases)
  { symbol: 'AAPL', name: 'Apple Inc.', nameEn: 'Apple Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'pingguoapple', pinyinInitials: 'pg', searchAliases: ['苹果', '苹果公司'] },
  { symbol: 'NVDA', name: 'NVIDIA Corp.', nameEn: 'NVIDIA Corp.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'yingweidanvidia', pinyinInitials: 'ywd', searchAliases: ['英伟达', '辉达'] },
  { symbol: 'MSFT', name: 'Microsoft Corp.', nameEn: 'Microsoft Corp.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'weiruanmicrosoft', pinyinInitials: 'wr', searchAliases: ['微软'] },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', nameEn: 'Alphabet Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'gugealphabet', pinyinInitials: 'gg', searchAliases: ['谷歌', '字母表'] },
  { symbol: 'GOOG', name: 'Alphabet Inc.', nameEn: 'Alphabet Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'gugealphabet', pinyinInitials: 'gg', searchAliases: ['谷歌'] },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', nameEn: 'Amazon.com Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'yamaxunamazon', pinyinInitials: 'ymx', searchAliases: ['亚马逊'] },
  { symbol: 'META', name: 'Meta Platforms', nameEn: 'Meta Platforms', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'metaplatformslianshu', pinyinInitials: 'meta', searchAliases: ['脸书', '元宇宙'] },
  { symbol: 'TSLA', name: 'Tesla Inc.', nameEn: 'Tesla Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'tesilatesla', pinyinInitials: 'tsl', searchAliases: ['特斯拉'] },
  { symbol: 'AVGO', name: 'Broadcom Inc.', nameEn: 'Broadcom Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'botongbroadcom', pinyinInitials: 'bt', searchAliases: ['博通'] },
  { symbol: 'AMD', name: 'Advanced Micro Devices', nameEn: 'Advanced Micro Devices', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'chaoweibandaotiamd', pinyinInitials: 'cw', searchAliases: ['超威半导体', '超微'] },
  { symbol: 'INTC', name: 'Intel Corp.', nameEn: 'Intel Corp.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'yingteerintel', pinyinInitials: 'yte', searchAliases: ['英特尔'] },
  { symbol: 'ORCL', name: 'Oracle Corp.', nameEn: 'Oracle Corp.', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'jiaguwenoracle', pinyinInitials: 'jgw', searchAliases: ['甲骨文'] },
  { symbol: 'NFLX', name: 'Netflix Inc.', nameEn: 'Netflix Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'naifeinetflix', pinyinInitials: 'nf', searchAliases: ['奈飞', '网飞'] },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway B', nameEn: 'Berkshire Hathaway B', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'bokexierberkshire', pinyinInitials: 'bkxe', searchAliases: ['伯克希尔', '伯克希尔哈撒韦', '巴菲特'] },
  { symbol: 'LLY', name: 'Eli Lilly', nameEn: 'Eli Lilly', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'lilaiellililly', pinyinInitials: 'll', searchAliases: ['礼来'] },
  { symbol: 'JPM', name: 'JPMorgan Chase', nameEn: 'JPMorgan Chase', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'mogendatongjpmorgan', pinyinInitials: 'mgdt', searchAliases: ['摩根大通'] },
  { symbol: 'COST', name: 'Costco Wholesale', nameEn: 'Costco Wholesale', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'kaishikecostco', pinyinInitials: 'ksk', searchAliases: ['开市客', '好市多'] },
  { symbol: 'TSM', name: 'Taiwan Semiconductor (TSM)', nameEn: 'Taiwan Semiconductor (TSM)', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'taijidiantsmc', pinyinInitials: 'tjd', searchAliases: ['台积电'] },
  { symbol: 'PLTR', name: 'Palantir Technologies', nameEn: 'Palantir Technologies', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'palantir', pinyinInitials: 'pltr' },
  { symbol: 'CRM', name: 'Salesforce Inc.', nameEn: 'Salesforce Inc.', market: 'US', exchange: 'NYSE', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'salesforce', pinyinInitials: 'crm', searchAliases: ['赛富时'] },
  { symbol: 'ADBE', name: 'Adobe Inc.', nameEn: 'Adobe Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'adobe', pinyinInitials: 'adbe' },
  { symbol: 'QCOM', name: 'Qualcomm Inc.', nameEn: 'Qualcomm Inc.', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'gaotongqualcomm', pinyinInitials: 'gt', searchAliases: ['高通'] },
  { symbol: 'TXN', name: 'Texas Instruments', nameEn: 'Texas Instruments', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'dezhouyiqitexas', pinyinInitials: 'dzyq', searchAliases: ['德州仪器'] },
  { symbol: 'MU', name: 'Micron Technology', nameEn: 'Micron Technology', market: 'US', exchange: 'NASDAQ', assetClass: 'equity_us', currency: 'USD', pinyinFull: 'meiguangmicron', pinyinInitials: 'mg', searchAliases: ['美光', '美光科技'] },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', nameEn: 'Invesco QQQ Trust', market: 'US', exchange: 'NASDAQ', assetClass: 'etf', currency: 'USD', pinyinFull: 'invescoqqqnazhi100', pinyinInitials: 'qqq', searchAliases: ['纳指100', '纳斯达克100'] },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', nameEn: 'Vanguard S&P 500 ETF', market: 'US', exchange: 'NYSE', assetClass: 'etf', currency: 'USD', pinyinFull: 'vanguardvoosp500biaopu', pinyinInitials: 'voo', searchAliases: ['标普500', '先锋标普'] },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', nameEn: 'SPDR S&P 500 ETF', market: 'US', exchange: 'NYSE', assetClass: 'etf', currency: 'USD', pinyinFull: 'spdrspysp500', pinyinInitials: 'spy', searchAliases: ['标普500'] },
  { symbol: 'IVV', name: 'iShares Core S&P 500 ETF', nameEn: 'iShares Core S&P 500 ETF', market: 'US', exchange: 'NYSE', assetClass: 'etf', currency: 'USD', pinyinFull: 'isharesivvsp500', pinyinInitials: 'ivv', searchAliases: ['标普500'] },
  { symbol: 'SOXL', name: 'Direxion Daily Semiconductor Bull 3X', nameEn: 'Direxion Daily Semiconductor Bull 3X', market: 'US', exchange: 'NYSE', assetClass: 'etf', currency: 'USD', pinyinFull: 'soxlbandaotisanbei', pinyinInitials: 'soxl', searchAliases: ['三倍做多半导体'] },
  { symbol: 'GLD', name: 'SPDR Gold Shares', nameEn: 'SPDR Gold Shares', market: 'US', exchange: 'NYSE', assetClass: 'gold', currency: 'USD', pinyinFull: 'spdrgoldhuangjin', pinyinInitials: 'gld', searchAliases: ['黄金ETF', '美股黄金'] },
  { symbol: 'TLT', name: 'iShares 20+ Year Treasury ETF', nameEn: 'iShares 20+ Year Treasury ETF', market: 'US', exchange: 'NASDAQ', assetClass: 'fixed_income', currency: 'USD', pinyinFull: 'isharestltmeizhai', pinyinInitials: 'tlt', searchAliases: ['美债ETF', '长期美债'] },
  { symbol: 'IBIT', name: 'iShares Bitcoin Trust ETF', nameEn: 'iShares Bitcoin Trust ETF', market: 'US', exchange: 'NASDAQ', assetClass: 'etf', currency: 'USD', pinyinFull: 'isharesibitbitebi', pinyinInitials: 'ibit', searchAliases: ['比特币ETF'] },
  // Global / Crypto
  { symbol: '7203', name: '丰田汽车', nameEn: 'Toyota Motor Corp', market: 'JP', exchange: 'TSE', assetClass: 'equity_global', currency: 'JPY', pinyinFull: 'fengtianqichetoyota', pinyinInitials: 'ftqc' },
  { symbol: '005930', name: '三星电子', nameEn: 'Samsung Electronics', market: 'KR', exchange: 'KRX', assetClass: 'equity_global', currency: 'KRW', pinyinFull: 'sanxingdianzisamsung', pinyinInitials: 'sxdz' },
  { symbol: 'BTC', name: '比特币', nameEn: 'Bitcoin', market: 'CRYPTO', exchange: 'CRYPTO', assetClass: 'crypto', currency: 'USD', pinyinFull: 'bitebibitcoin', pinyinInitials: 'btb' },
  { symbol: 'ETH', name: '以太坊', nameEn: 'Ethereum', market: 'CRYPTO', exchange: 'CRYPTO', assetClass: 'crypto', currency: 'USD', pinyinFull: 'yitaifangethereum', pinyinInitials: 'ytf' }
]

/**
 * Resolves CN exchange code strictly enforcing Beijing Stock Exchange `920xxx -> BJ`
 * (matching adapters.ts & instrumentIdentity.ts).
 */
export function resolveCnExchangeFromSymbol(symbol: string): 'SH' | 'SZ' | 'BJ' {
  const clean = symbol.trim().toUpperCase().replace(/\.(SH|SS|SZ|BJ)$/i, '')
  if (/^(920|8[2378]|43)\d{3}$/.test(clean) || /^920\d{3}$/.test(clean)) {
    return 'BJ'
  }
  if (/^(6|5|900|588|51|56|58)/.test(clean)) {
    return 'SH'
  }
  return 'SZ'
}

export function inferExchangeForMarket(symbol: string, market: Market): string {
  switch (market) {
    case 'CN_A':
    case 'CN_ETF':
      return resolveCnExchangeFromSymbol(symbol)
    case 'CN_OTC_FUND':
      return 'OTC'
    case 'HK':
      return 'HKEX'
    case 'US':
      return 'US'
    case 'JP':
      return 'TSE'
    case 'KR':
      return 'KRX'
    case 'CRYPTO':
      return 'CRYPTO'
    default:
      return 'OTHER'
  }
}

const HAS_HAN_RE = /[\u4e00-\u9fff]/

const CATALOG_BY_MARKET_SYMBOL = new Map<string, CatalogSeedEntry>(
  LOCAL_SYMBOL_CATALOG.map((seed) => [`${seed.market}:${seed.symbol.toUpperCase()}`, seed])
)

/**
 * Resolves the canonical display name for any search item:
 * - Rule #2: `market === 'US'` ALWAYS uses authentic official English name (NEVER Chinese).
 * - Non-US entries use `nameEn` when `locale === 'en'` and `nameZh`/`name` when `locale === 'zh-CN'`.
 */
export function resolveCanonicalSearchItemName(
  item: Pick<SymbolSearchItem, 'symbol' | 'name' | 'nameZh' | 'nameEn' | 'market'>,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): { name: string; nameZh?: string; nameEn?: string } {
  const seed = CATALOG_BY_MARKET_SYMBOL.get(`${item.market}:${item.symbol.toUpperCase()}`)
  if (item.market === 'US') {
    const candidateEn =
      (item.nameEn && !HAS_HAN_RE.test(item.nameEn) ? item.nameEn.trim() : '') ||
      seed?.nameEn ||
      (!HAS_HAN_RE.test(item.name) && item.name.trim() ? item.name.trim() : '') ||
      item.symbol.trim().toUpperCase()
    return {
      name: candidateEn,
      nameEn: candidateEn
    }
  }
  const nameZh = item.nameZh || (HAS_HAN_RE.test(item.name) ? item.name : seed?.name) || item.name
  const nameEn =
    (item.nameEn && !HAS_HAN_RE.test(item.nameEn) ? item.nameEn.trim() : '') ||
    seed?.nameEn ||
    (!HAS_HAN_RE.test(item.name) && item.name.trim() ? item.name.trim() : undefined)
  if (locale === 'en') {
    return {
      name: nameEn || item.symbol.trim().toUpperCase(),
      nameZh,
      nameEn: nameEn || item.symbol.trim().toUpperCase()
    }
  }
  return {
    name: nameZh,
    nameZh,
    nameEn
  }
}

function scoreMatch(queryLower: string, item: SymbolSearchItem): number {
  const symLower = item.symbol.toLowerCase()
  const nameLower = item.name.toLowerCase()
  const zhLower = (item.nameZh ?? '').toLowerCase()
  const enLower = (item.nameEn ?? '').toLowerCase()
  const pyFull = item.pinyinFull.toLowerCase()
  const pyInit = item.pinyinInitials.toLowerCase()
  const aliases = (item.searchAliases ?? []).map((a) => a.toLowerCase())

  let score = 0
  if (symLower === queryLower) score = 100
  else if (symLower.startsWith(queryLower)) score = 88
  else if (pyInit === queryLower) score = 85
  else if (
    nameLower === queryLower ||
    zhLower === queryLower ||
    enLower === queryLower ||
    aliases.some((a) => a === queryLower)
  ) {
    score = 84
  } else if (pyInit.startsWith(queryLower)) score = 76
  else if (
    nameLower.startsWith(queryLower) ||
    zhLower.startsWith(queryLower) ||
    enLower.startsWith(queryLower) ||
    aliases.some((a) => a.startsWith(queryLower))
  ) {
    score = 74
  } else if (pyFull.startsWith(queryLower)) score = 70
  else if (symLower.includes(queryLower)) score = 62
  else if (
    nameLower.includes(queryLower) ||
    zhLower.includes(queryLower) ||
    enLower.includes(queryLower) ||
    aliases.some((a) => a.includes(queryLower))
  ) {
    score = 58
  } else if (pyFull.includes(queryLower) || pyInit.includes(queryLower)) score = 52
  else return 0

  if (item.isLocalHolding) score += 20
  return score
}

/**
 * Pure <50ms in-memory search combining existing local holdings + curated catalog
 * with symbol, Chinese name, English name, search aliases, full pinyin, and pinyin initials matching.
 */
export function searchLocalSymbolCatalog(
  rawQuery: string,
  localAssets: readonly AssetRecord[],
  limit = 16,
  locale: 'zh-CN' | 'en' = 'zh-CN',
  opts?: { returnCatalogOnEmpty?: boolean; includeLocalHoldingsOnEmpty?: boolean }
): SymbolSearchItem[] {
  const q = rawQuery.trim()
  const qLower = q.toLowerCase()

  const localItems: SymbolSearchItem[] = localAssets.map((a) => {
    const seed = CATALOG_BY_MARKET_SYMBOL.get(`${a.market}:${a.symbol.toUpperCase()}`)
    const resolved = resolveCanonicalSearchItemName(
      {
        symbol: a.symbol,
        name: a.name,
        nameZh: HAS_HAN_RE.test(a.name) ? a.name : seed?.name,
        nameEn: seed?.nameEn,
        market: a.market
      },
      locale
    )
    const aliases = new Set<string>(seed?.searchAliases ?? [])
    if (a.name.trim() && a.name.trim() !== resolved.name) aliases.add(a.name.trim())
    return {
      symbol: a.symbol,
      name: resolved.name,
      nameZh: resolved.nameZh,
      nameEn: resolved.nameEn,
      market: a.market,
      exchange: inferExchangeForMarket(a.symbol, a.market),
      assetClass: a.assetClass,
      currency: a.currency,
      pinyinFull: seed?.pinyinFull ?? a.name.toLowerCase(),
      pinyinInitials: seed?.pinyinInitials ?? '',
      searchAliases: aliases.size > 0 ? [...aliases] : undefined,
      isLocalHolding: true,
      localAssetId: a.id,
      isOnlineResult: false
    }
  })

  // Round 6 Addendum (#144): NEVER dump bare recommended catalog items on empty input!
  if (!qLower) {
    if (opts?.returnCatalogOnEmpty) {
      // Explicit opt-in only
    } else if (opts?.includeLocalHoldingsOnEmpty) {
      return localItems.slice(0, limit)
    } else {
      return []
    }
  }

  const seenKeys = new Set(localItems.map((i) => `${i.market}:${i.symbol.toUpperCase()}`))
  const catalogItems: SymbolSearchItem[] = []
  for (const seed of LOCAL_SYMBOL_CATALOG) {
    const key = `${seed.market}:${seed.symbol.toUpperCase()}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    const resolved = resolveCanonicalSearchItemName(
      {
        symbol: seed.symbol,
        name: seed.name,
        nameZh: seed.market === 'US' ? undefined : seed.name,
        nameEn: seed.nameEn,
        market: seed.market
      },
      locale
    )
    catalogItems.push({
      ...seed,
      name: resolved.name,
      nameZh: resolved.nameZh,
      nameEn: resolved.nameEn,
      isLocalHolding: false,
      isOnlineResult: false
    })
  }
  for (const fund of EXPANDED_QDII_FUND_CATALOG) {
    const key = `CN_OTC_FUND:${fund.fundCode.toUpperCase()}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    catalogItems.push({
      symbol: fund.fundCode,
      name: locale === 'en' ? fund.fundNameEn : fund.fundNameZh,
      nameZh: fund.fundNameZh,
      nameEn: fund.fundNameEn,
      market: 'CN_OTC_FUND',
      exchange: 'OTC',
      assetClass: 'mutual_fund',
      currency: fund.currency,
      pinyinFull: `${fund.fundNameZh} ${fund.fundNameEn} ${fund.fundCompanyZh} ${fund.fundCompanyEn}`.toLowerCase(),
      pinyinInitials: '',
      searchAliases: [fund.fundCompanyZh, fund.fundCompanyEn, fund.proxySymbol],
      isLocalHolding: false,
      isOnlineResult: false
    })
  }

  const all = [...localItems, ...catalogItems]
  if (!qLower) {
    return all.slice(0, limit)
  }

  return all
    .map((item) => ({ item, score: scoreMatch(qLower, item) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.item.symbol.localeCompare(b.item.symbol))
    .slice(0, limit)
    .map((entry) => entry.item)
}

function mapEastmoneyMarket(
  code: string,
  marketType: string,
  securityTypeName: string
): { market: Market; exchange: string; assetClass: AssetClass; currency: CurrencyCode } {
  const typeUpper = securityTypeName.toUpperCase()
  const mt = String(marketType).trim()
  if (typeUpper.includes('ETF') || /^(51|56|58|159)\d{3}$/.test(code)) {
    return {
      market: 'CN_ETF',
      exchange: resolveCnExchangeFromSymbol(code),
      assetClass: 'etf',
      currency: 'CNY'
    }
  }
  if (mt === '116' || typeUpper.includes('港')) {
    return { market: 'HK', exchange: 'HKEX', assetClass: 'equity_hk', currency: 'HKD' }
  }
  if (mt === '105' || mt === '106' || mt === '107' || typeUpper.includes('美')) {
    return { market: 'US', exchange: 'US', assetClass: 'equity_us', currency: 'USD' }
  }
  if (mt === '0' && /^920\d{3}$/.test(code)) {
    return { market: 'CN_A', exchange: 'BJ', assetClass: 'equity_cn', currency: 'CNY' }
  }
  return {
    market: 'CN_A',
    exchange: resolveCnExchangeFromSymbol(code),
    assetClass: 'equity_cn',
    currency: 'CNY'
  }
}

async function fetchJsonWithTimeout(
  fetcher: typeof fetch,
  url: string,
  timeoutMs: number
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json, text/plain, */*' }
    })
    if (!res.ok) throw new Error(`HTTP_${res.status}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchEastmoneySuggest(
  query: string,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<SymbolSearchItem[]> {
  const url = `https://searchapi.eastmoney.com/api/suggest/get?input=${encodeURIComponent(query)}&type=14&count=8`
  const data = (await fetchJsonWithTimeout(fetcher, url, timeoutMs)) as {
    QuotationCodeTable?: { Data?: Array<Record<string, unknown>> }
  }
  const rows = data?.QuotationCodeTable?.Data
  if (!Array.isArray(rows)) return []
  return rows
    .map((row): SymbolSearchItem | null => {
      const code = String(row.Code ?? '').trim().toUpperCase()
      const name = String(row.Name ?? '').trim()
      if (!code || !name) return null
      const mapped = mapEastmoneyMarket(
        code,
        String(row.MktNum ?? ''),
        String(row.SecurityTypeName ?? '')
      )
      return {
        symbol: code,
        name,
        market: mapped.market,
        exchange: mapped.exchange,
        assetClass: mapped.assetClass,
        currency: mapped.currency,
        pinyinFull: String(row.PinYin ?? '').toLowerCase(),
        pinyinInitials: String(row.PinYin ?? '').toLowerCase(),
        isLocalHolding: false,
        isOnlineResult: true
      }
    })
    .filter((x): x is SymbolSearchItem => x !== null)
}

async function fetchEastmoneyFundSuggest(
  query: string,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<SymbolSearchItem[]> {
  const url = `https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx?m=1&key=${encodeURIComponent(query)}`
  const data = (await fetchJsonWithTimeout(fetcher, url, timeoutMs)) as {
    Datas?: Array<Record<string, unknown>>
  }
  const rows = data?.Datas
  if (!Array.isArray(rows)) return []
  return rows
    .slice(0, 8)
    .map((row): SymbolSearchItem | null => {
      const code = String(row.CODE ?? '').trim()
      const name = String(row.NAME ?? '').trim()
      if (!/^\d{6}$/.test(code) || !name) return null
      const baseInfo = (row.FundBaseInfo ?? {}) as Record<string, unknown>
      const rawNav = Number(baseInfo.DWJZ)
      const navScaled =
        Number.isFinite(rawNav) && rawNav > 0 ? Math.round(rawNav * 1_000_000) : null
      return {
        symbol: code,
        name,
        market: 'CN_OTC_FUND',
        exchange: 'OTC',
        assetClass: 'mutual_fund',
        currency: 'CNY',
        pinyinFull: String(row.JP ?? '').toLowerCase(),
        pinyinInitials: String(row.JP ?? '').toLowerCase(),
        isLocalHolding: false,
        isOnlineResult: true,
        lastPriceScaled: navScaled,
        categoryHint: name.includes('QDII') || name.includes('纳斯达克') || name.includes('标普') ? 'QDII' : undefined
      }
    })
    .filter((x): x is SymbolSearchItem => x !== null)
}

async function fetchYahooSuggest(
  query: string,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<SymbolSearchItem[]> {
  const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=6&newsCount=0`
  const data = (await fetchJsonWithTimeout(fetcher, url, timeoutMs)) as {
    quotes?: Array<Record<string, unknown>>
  }
  const rows = data?.quotes
  if (!Array.isArray(rows)) return []
  return rows
    .map((row): SymbolSearchItem | null => {
      const symbol = String(row.symbol ?? '').trim().toUpperCase()
      const name = String(row.shortname ?? row.longname ?? symbol).trim()
      if (!symbol) return null
      const quoteType = String(row.quoteType ?? '').toUpperCase()
      if (quoteType && !['EQUITY', 'ETF', 'MUTUALFUND', 'CRYPTOCURRENCY'].includes(quoteType)) {
        return null
      }
      const isHk = symbol.endsWith('.HK')
      const isJp = symbol.endsWith('.T')
      const isKr = symbol.endsWith('.KS') || symbol.endsWith('.KQ')
      const market: Market =
        quoteType === 'CRYPTOCURRENCY'
          ? 'CRYPTO'
          : isHk
            ? 'HK'
            : isJp
              ? 'JP'
              : isKr
                ? 'KR'
                : 'US'
      const currency: CurrencyCode =
        market === 'HK' ? 'HKD' : market === 'JP' ? 'JPY' : market === 'KR' ? 'KRW' : 'USD'
      const assetClass: AssetClass =
        quoteType === 'ETF'
          ? 'etf'
          : market === 'CRYPTO'
            ? 'crypto'
            : market === 'HK'
              ? 'equity_hk'
              : market === 'JP' || market === 'KR'
                ? 'equity_global'
                : 'equity_us'
      return {
        symbol: symbol.replace(/\.(HK|T|KS|KQ)$/, ''),
        name,
        nameEn: name,
        market,
        exchange: String(row.exchange ?? inferExchangeForMarket(symbol, market)),
        assetClass,
        currency,
        pinyinFull: name.toLowerCase(),
        pinyinInitials: '',
        isLocalHolding: false,
        isOnlineResult: true
      }
    })
    .filter((x): x is SymbolSearchItem => x !== null)
}

/**
 * Unified local (<50ms) + optional online symbol/fund search.
 * Strictly query-only payload when `allowOnline === true`; ZERO outbound network calls when `allowOnline === false`.
 * Rule #2: For `market === 'US'`, ALWAYS prefer Yahoo Search / canonical English official names over EastMoney Chinese translations.
 */
export async function searchSymbolsUnified(options: {
  query: string
  localAssets: readonly AssetRecord[]
  allowOnline: boolean
  limit?: number
  timeoutMs?: number
  locale?: 'zh-CN' | 'en'
  returnCatalogOnEmpty?: boolean
  includeLocalHoldingsOnEmpty?: boolean
  fetcher?: typeof fetch
}): Promise<SymbolSearchResponse> {
  const startedAt = Date.now()
  const query = options.query.trim()
  const limit = Math.max(1, Math.min(30, options.limit ?? 16))
  const locale = options.locale ?? 'zh-CN'
  const localResults = searchLocalSymbolCatalog(query, options.localAssets, limit, locale, {
    returnCatalogOnEmpty: options.returnCatalogOnEmpty,
    includeLocalHoldingsOnEmpty: options.includeLocalHoldingsOnEmpty
  })

  if (!query || !options.allowOnline) {
    return {
      query,
      localResults,
      onlineResults: [],
      merged: localResults,
      onlineAttempted: false,
      onlineError: null,
      elapsedMs: Date.now() - startedAt
    }
  }

  const fetcher = options.fetcher ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? 2500
  const isLatinLikelyUs = /^[A-Za-z][A-Za-z0-9.\-]{0,9}$/.test(query)
  const isDigitFundLike = /^\d{2,6}$/.test(query)
  const hasHan = HAS_HAN_RE.test(query)

  const yahooPromise: Promise<SymbolSearchItem[]> | null = isLatinLikelyUs
    ? fetchYahooSuggest(query, fetcher, timeoutMs)
    : null
  const eastmoneyPromise = fetchEastmoneySuggest(query, fetcher, timeoutMs)
  const fundPromise: Promise<SymbolSearchItem[]> | null =
    isDigitFundLike || hasHan || /qdii|etf|fund|ndx|spx|sp500|nasdaq|gold/i.test(query)
      ? fetchEastmoneyFundSuggest(query, fetcher, timeoutMs)
      : null

  const settledEntries = await Promise.allSettled([
    yahooPromise ?? Promise.resolve<SymbolSearchItem[]>([]),
    eastmoneyPromise,
    fundPromise ?? Promise.resolve<SymbolSearchItem[]>([])
  ])

  let hadAnySuccess = false
  let firstErr: string | null = null
  const yahooItems: SymbolSearchItem[] = []
  const eastmoneyItems: SymbolSearchItem[] = []
  const fundItems: SymbolSearchItem[] = []

  const buckets = [
    { active: Boolean(yahooPromise), target: yahooItems, outcome: settledEntries[0] },
    { active: true, target: eastmoneyItems, outcome: settledEntries[1] },
    { active: Boolean(fundPromise), target: fundItems, outcome: settledEntries[2] }
  ]
  for (const b of buckets) {
    if (!b.active) continue
    if (b.outcome.status === 'fulfilled') {
      hadAnySuccess = true
      b.target.push(...b.outcome.value)
    } else if (!firstErr) {
      firstErr = b.outcome.reason instanceof Error ? b.outcome.reason.message : 'ONLINE_SEARCH_FAILED'
    }
  }

  // Index Yahoo official English names so US results from EastMoney NEVER override authentic English names
  const yahooUsNameBySymbol = new Map<string, string>()
  for (const y of yahooItems) {
    if (y.market === 'US' && y.name && !HAS_HAN_RE.test(y.name)) {
      yahooUsNameBySymbol.set(y.symbol.toUpperCase(), y.name)
    }
  }

  // Normalize all online items with Rule #2 (US authentic English) & locale display
  const normalizeOnline = (item: SymbolSearchItem): SymbolSearchItem => {
    const symUpper = item.symbol.toUpperCase()
    const yahooName = item.market === 'US' ? yahooUsNameBySymbol.get(symUpper) : undefined
    const resolved = resolveCanonicalSearchItemName(
      {
        symbol: item.symbol,
        name: yahooName ?? item.name,
        nameZh: item.market === 'US' ? undefined : item.name,
        nameEn: yahooName ?? item.nameEn,
        market: item.market
      },
      locale
    )
    const aliases = new Set<string>(item.searchAliases ?? [])
    if (item.market === 'US' && HAS_HAN_RE.test(item.name)) {
      aliases.add(item.name.trim())
    }
    return {
      ...item,
      name: resolved.name,
      nameZh: resolved.nameZh,
      nameEn: resolved.nameEn,
      searchAliases: aliases.size > 0 ? [...aliases] : undefined
    }
  }

  // Priority: Yahoo (for US official English) -> EastMoney -> FundSuggest
  const onlineResults: SymbolSearchItem[] = [
    ...yahooItems.map(normalizeOnline),
    ...eastmoneyItems.map(normalizeOnline),
    ...fundItems.map(normalizeOnline)
  ]

  const seen = new Set<string>()
  const merged: SymbolSearchItem[] = []
  for (const item of [...localResults, ...onlineResults]) {
    const key = `${item.market}:${item.symbol.toUpperCase()}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(item)
    if (merged.length >= limit) break
  }

  return {
    query,
    localResults,
    onlineResults,
    merged,
    onlineAttempted: true,
    onlineError: hadAnySuccess ? null : firstErr,
    elapsedMs: Date.now() - startedAt
  }
}
