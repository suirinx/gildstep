// Pure deterministic instrument search, Chinese Pinyin initials extraction,
// and curated multi-market ticker/alias ranking engine (v0.10.0).
// Zero Electron, DOM, SQLite, or external npm dependencies.

import { getAppLocale, type AppLocale } from '../i18n/core'
import type { AssetClass, CurrencyCode, Market } from '../types/domain'
import { normalizeInstrumentIdentity } from './instrumentIdentity'
import { toPinyinFull, toPinyinInitials } from './pinyinSearch'
import { containsHanCharacters, resolveCanonicalDisplayName } from './usStockNamePolicy'

// Canonical ICU zh-Hans-CN Pinyin initial anchor characters for letters A..Z (excluding I, U, V).
const PINYIN_ANCHORS = '阿八嚓哒妸发旮哈讥咔垃妈拿噢妑七呥撒它哇夕丫匝'
const PINYIN_LETTERS = 'abcdefghjklmnopqrstwxyz'

// Financial multi-character polyphone compounds where standard ICU collation chooses
// an alternate reading (e.g. 银行 -> yh instead of yx, 长江 -> cj instead of zj).
const FINANCIAL_POLYPHONE_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ['银行', 'yh'],
  ['央行', 'yh'],
  ['投行', 'th'],
  ['商行', 'sh'],
  ['工行', 'gh'],
  ['农行', 'nh'],
  ['建行', 'jh'],
  ['中行', 'zh'],
  ['交行', 'jh'],
  ['招行', 'zh'],
  ['兴行', 'xh'],
  ['长江', 'cj'],
  ['长城', 'cc'],
  ['长安', 'ca'],
  ['长春', 'cc'],
  ['长沙', 'cs'],
  ['长电', 'cd'],
  ['长白', 'cb'],
  ['重庆', 'cq'],
  ['厦门', 'xm'],
  ['西藏', 'xz'],
  ['证券', 'zq'],
  ['债券', 'zq'],
  ['券商', 'qs']
]

const pinyinCollator: Intl.Collator = (() => {
  try {
    return new Intl.Collator('zh-Hans-CN-u-co-pinyin')
  } catch {
    return new Intl.Collator('zh-Hans-CN')
  }
})()

function isCjkIdeograph(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 0x4e00 && code <= 0x9fff
}

function getSingleCjkPinyinInitial(ch: string): string {
  if (!isCjkIdeograph(ch)) return ''
  if (pinyinCollator.compare(ch, PINYIN_ANCHORS[0]) < 0) {
    return ''
  }
  let matchedIdx = -1
  for (let i = 0; i < PINYIN_ANCHORS.length; i += 1) {
    if (pinyinCollator.compare(ch, PINYIN_ANCHORS[i]) >= 0) {
      matchedIdx = i
    } else {
      break
    }
  }
  return matchedIdx >= 0 ? PINYIN_LETTERS[matchedIdx] : ''
}

/**
 * Extracts deterministic lowercase Pinyin initials for Chinese characters while preserving
 * ASCII alphanumeric characters (e.g. "贵州茅台" -> "gzmt", "招商银行" -> "zsyh", "日经225" -> "rj225").
 */
export function getChinesePinyinInitials(text: string): string {
  if (!text) return ''
  const trimmed = text.trim()
  if (!trimmed) return ''

  let out = ''
  let i = 0
  while (i < trimmed.length) {
    let phraseMatched = false
    for (const [phrase, initials] of FINANCIAL_POLYPHONE_PHRASES) {
      if (trimmed.startsWith(phrase, i)) {
        out += initials
        i += phrase.length
        phraseMatched = true
        break
      }
    }
    if (phraseMatched) continue

    const ch = trimmed[i]
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')) {
      out += ch.toLowerCase()
    } else if (isCjkIdeograph(ch)) {
      out += getSingleCjkPinyinInitial(ch)
    }
    i += 1
  }
  return out
}

// Curated aliases for major CN / HK / US / JP / KR equities, ETFs, commodities, and global indices.
// Keys are normalized uppercase canonical tickers (without leading `^` or market suffixes).
const CURATED_ALIAS_MAP: Readonly<Record<string, readonly string[]>> = {
  // Mainland China A-shares & ETFs
  '600519': ['茅台', '贵州茅台', 'gzmt', 'mt', 'moutai'],
  '300750': ['宁德', '宁德时代', 'ndsd', 'catl'],
  '600036': ['招行', '招商银行', 'zsyh', 'cmb'],
  '601318': ['平安', '中国平安', 'zgpa', 'pingan'],
  '600900': ['长电', '长江电力', 'cjdl'],
  '002594': ['比亚迪', 'byd'],
  '000858': ['五粮液', 'wly'],
  '601398': ['工行', '工商银行', 'gsyh', 'icbc'],
  '601939': ['建行', '建设银行', 'jsyh', 'ccb'],
  '601988': ['中行', '中国银行', 'zgyh', 'boc'],
  '510300': ['沪深300etf', 'hs300etf', 'hs300', '300etf'],
  '510500': ['中证500etf', 'zz500etf', '500etf'],
  '510880': ['红利etf', 'hletf'],
  '513100': ['纳指etf', 'nzetf'],
  '518880': ['黄金etf', 'hjetf'],

  // Hong Kong equities
  '00700': ['腾讯', '腾讯控股', 'tx', 'txkg', 'tencent'],
  '0700': ['腾讯', '腾讯控股', 'tx', 'txkg', 'tencent'],
  '09988': ['阿里', '阿里巴巴', 'albb', 'alibaba'],
  '9988': ['阿里', '阿里巴巴', 'albb', 'alibaba'],
  '03690': ['美团', 'mt', 'meituan'],
  '3690': ['美团', 'mt', 'meituan'],
  '01810': ['小米', '小米集团', 'xm', 'xiaomi'],
  '1810': ['小米', '小米集团', 'xm', 'xiaomi'],
  '09618': ['京东', 'jd', 'jdcom'],
  '00941': ['中国移动', 'zgyd', 'yd'],
  '00883': ['中海油', '中国海洋石油', 'zhy'],
  '00981': ['中芯国际', 'zxgj', 'smic'],

  // US equities & ETFs
  AAPL: ['苹果', 'pg', 'apple'],
  MSFT: ['微软', 'wr', 'microsoft'],
  NVDA: ['英伟达', 'ywd', 'nvidia'],
  TSLA: ['特斯拉', 'tsl', 'tesla'],
  AMZN: ['亚马逊', 'ymx', 'amazon'],
  GOOGL: ['谷歌', 'gg', 'google', 'alphabet'],
  GOOG: ['谷歌', 'gg', 'google', 'alphabet'],
  META: ['脸书', 'meta', 'facebook'],
  BABA: ['阿里', '阿里巴巴', 'albb', 'alibaba'],
  PDD: ['拼多多', 'pdd'],
  'BRK.B': ['伯克希尔', 'bkxe', 'berkshire', 'buffett'],
  SPY: ['标普', '标普500', 'bp', 'bp500', 'sp500'],
  VOO: ['标普', '标普500', 'bp', 'bp500', 'voo', 'sp500'],
  IVV: ['标普', '标普500', 'bp', 'bp500', 'sp500'],
  QQQ: ['纳指', '纳斯达克', 'nz', 'nsdk', 'nasdaq', 'qqq'],
  TLT: ['美债', '长期美债', 'mz'],
  GLD: ['黄金etf', '美国黄金', 'gold'],

  // Japan equities
  '7203': ['丰田', '丰田汽车', 'ft', 'toyota'],
  '6758': ['索尼', 'sn', 'sony'],
  '9984': ['软银', '软银集团', 'ry', 'softbank'],
  '8035': ['东京电子', 'djdz', 'tokyo electron'],
  '7974': ['任天堂', 'rtt', 'nintendo'],

  // South Korea equities
  '005930': ['三星', '三星电子', 'sx', 'sxdz', 'samsung'],
  '000660': ['海力士', 'sk海力士', 'hls', 'hynix', 'skhynix'],
  '005380': ['现代', '现代汽车', 'xd', 'hyundai'],
  '035420': ['naver', '韩国搜索'],

  // Global Indices & Benchmarks
  N225: ['日经', '日经225', 'rj', 'rj225', 'nikkei', 'nikkei225', '日本', '^n225'],
  KS11: ['韩国', '韩国综合', '韩国综合指数', 'kospi', 'hg', 'hgzh', 'korea', '^ks11'],
  KOSPI: ['韩国', '韩国综合', '韩国综合指数', 'kospi', 'hg', 'hgzh', 'ks11', '^ks11', 'korea'],
  HSI: ['恒生', '恒生指数', '恒指', 'hs', 'hszs', 'hz', 'hangseng', '^hsi'],
  GSPC: ['标普', '标普500', 'bp', 'bp500', 'sp500', 's&p500', 'spx', '^gspc'],
  SP500: ['标普', '标普500', 'bp', 'bp500', 'sp500', 's&p500', 'spx', '^gspc'],
  NDX: ['纳指', '纳指100', '纳斯达克', '纳斯达克100', 'nz', 'nz100', 'nsdk', 'nasdaq', 'nasdaq100', '^ndx'],
  NDX100: ['纳指', '纳指100', '纳斯达克', '纳斯达克100', 'nz', 'nz100', 'nsdk', 'nasdaq', 'nasdaq100', '^ndx'],
  '000300': ['沪深300', '沪深', 'hs300', 'hs', 'csi300'],
  CSI300: ['沪深300', '沪深', 'hs300', 'hs', '000300'],
  '000922': ['中证红利', '红利', 'zzhl', 'hl', 'csidiv'],
  CSIDIV: ['中证红利', '红利', 'zzhl', 'hl', '000922'],
  AU9999: ['黄金', '国内黄金', '上海金', '沪金', 'hj', 'gold'],
  GOLD_CN: ['黄金', '国内黄金', '上海金', '沪金', 'hj', 'au9999', 'gold'],
  XAUUSD: ['国际金', '现货黄金', '伦敦金', '黄金', 'gold', 'xau'],
  GOLD_INTL: ['国际金', '现货黄金', '伦敦金', '黄金', 'gold', 'xauusd'],

  // Crypto
  BTC: ['比特币', 'btb', 'bitcoin'],
  ETH: ['以太坊', 'ytf', 'ethereum']
}

function normalizeSymbolBase(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/^\^/, '')
    .replace(/\.(SH|SZ|SS|HK|US|OF|T|KS|KQ)$/i, '')
    .replace(/-USD$/i, '')
}

export function getCuratedInstrumentAliases(symbol: string): string[] {
  const upper = symbol.trim().toUpperCase()
  const base = normalizeSymbolBase(upper)
  const set = new Set<string>()
  for (const key of [upper, base]) {
    const entries = CURATED_ALIAS_MAP[key]
    if (entries) {
      for (const item of entries) set.add(item)
    }
  }
  return Array.from(set)
}

export interface InstrumentSearchCandidate {
  symbol: string
  name: string
  market?: Market | null
  aliases?: string[]
}

function compactText(text: string): string {
  return text.toLowerCase().replace(/[\s^._/-]+/g, '')
}

function scoreSingleToken(
  q: string,
  qCompact: string,
  symLower: string,
  symBaseLower: string,
  nameLower: string,
  nameCompact: string,
  pinyin: string,
  aliasList: ReadonlyArray<{ raw: string; compact: string; pinyin: string }>
): number {
  if (!q) return 0

  // 1. Exact symbol match (highest priority)
  if (symLower === q || symBaseLower === q || (qCompact.length > 0 && symBaseLower === qCompact)) {
    return 1000
  }

  // 2. Prefix symbol match
  if (
    symLower.startsWith(q) ||
    symBaseLower.startsWith(q) ||
    (qCompact.length > 0 && symBaseLower.startsWith(qCompact))
  ) {
    const lengthBonus = Math.max(0, 40 - Math.max(0, symBaseLower.length - qCompact.length) * 4)
    return 850 + lengthBonus
  }

  // 3. Curated or caller-provided alias match (exact > prefix)
  let bestAliasScore = 0
  for (const alias of aliasList) {
    if (alias.raw === q || (qCompact.length > 0 && alias.compact === qCompact)) {
      bestAliasScore = Math.max(bestAliasScore, 760)
    } else if (alias.raw.startsWith(q) || (qCompact.length > 0 && alias.compact.startsWith(qCompact))) {
      bestAliasScore = Math.max(bestAliasScore, 680)
    } else if (qCompact.length >= 2 && alias.pinyin && alias.pinyin === qCompact) {
      bestAliasScore = Math.max(bestAliasScore, 660)
    } else if (qCompact.length >= 2 && alias.pinyin && alias.pinyin.startsWith(qCompact)) {
      bestAliasScore = Math.max(bestAliasScore, 640)
    }
  }
  if (bestAliasScore > 0) {
    return bestAliasScore
  }

  // 4. Pinyin initials of candidate name (exact > prefix > substring)
  if (pinyin.length > 0 && qCompact.length > 0) {
    if (pinyin === qCompact) return 620
    if (pinyin.startsWith(qCompact)) return 560
    if (qCompact.length >= 2 && pinyin.includes(qCompact)) return 480
  }

  // 5. Substring symbol match
  if (q.length >= 2 && (symLower.includes(q) || symBaseLower.includes(q))) {
    return 440
  }

  // 6. Substring alias match
  if (q.length >= 2) {
    for (const alias of aliasList) {
      if (alias.raw.includes(q) || (qCompact.length >= 2 && alias.compact.includes(qCompact))) {
        return 400
      }
    }
  }

  // 7. Name match (exact > prefix > substring)
  if (nameLower === q || (qCompact.length > 0 && nameCompact === qCompact)) {
    return 390
  }
  if (nameLower.startsWith(q) || (qCompact.length > 0 && nameCompact.startsWith(qCompact))) {
    return 370
  }
  if (nameLower.includes(q) || (qCompact.length > 0 && nameCompact.includes(qCompact))) {
    return 350
  }

  return 0
}

/**
 * Scores an instrument candidate against a user search query.
 * Returns 0 when unmatched; higher scores rank better:
 * exact symbol > prefix symbol > alias > pinyin initials > substring name.
 */
export function scoreInstrumentMatch(
  query: string,
  candidate: InstrumentSearchCandidate
): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0

  const qCompact = compactText(q)
  const symLower = candidate.symbol.trim().toLowerCase()
  const symBaseLower = normalizeSymbolBase(candidate.symbol).toLowerCase()
  const nameLower = candidate.name.trim().toLowerCase()
  const nameCompact = compactText(nameLower)
  const pinyin = getChinesePinyinInitials(candidate.name)

  const rawAliases = new Set<string>()
  for (const a of getCuratedInstrumentAliases(candidate.symbol)) {
    rawAliases.add(a)
  }
  if (candidate.aliases) {
    for (const a of candidate.aliases) {
      if (a && a.trim()) rawAliases.add(a.trim())
    }
  }
  if (candidate.market) {
    rawAliases.add(candidate.market.toLowerCase())
  }

  const aliasList = Array.from(rawAliases).map((item) => {
    const raw = item.toLowerCase()
    return {
      raw,
      compact: compactText(raw),
      pinyin: getChinesePinyinInitials(item)
    }
  })

  const fullScore = scoreSingleToken(
    q,
    qCompact,
    symLower,
    symBaseLower,
    nameLower,
    nameCompact,
    pinyin,
    aliasList
  )
  if (fullScore > 0) return fullScore

  // Multi-token fallback (e.g. "nikkei 225" or "日经 225"): every whitespace token must match
  const tokens = q.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    let minTokenScore = Infinity
    for (const tok of tokens) {
      const tokScore = scoreSingleToken(
        tok,
        compactText(tok),
        symLower,
        symBaseLower,
        nameLower,
        nameCompact,
        pinyin,
        aliasList
      )
      if (tokScore <= 0) return 0
      minTokenScore = Math.min(minTokenScore, tokScore)
    }
    return Math.min(340, minTokenScore)
  }

  return 0
}

// ---------------------------------------------------------------------------
// Wave C (A06 + C09): Multi-Market Seed Catalog, Full Pinyin / Initials Search,
// Fund Discovery ("按方向找基金" / "按公司找基金"), and Local+Remote Merger
// ---------------------------------------------------------------------------

export interface CuratedInstrumentSeed {
  symbol: string
  name: string
  englishName: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  identityKey: string
  pinyinFull: string
  pinyinInitials: string
  themes: readonly string[]
  topHoldings: readonly string[]
  aliases: readonly string[]
}

export interface MultiMarketSearchResult {
  symbol: string
  name: string
  englishName?: string
  market: Market
  exchange: string
  assetClass: AssetClass
  currency: CurrencyCode
  identityKey: string
  score: number
  source: 'local_holding' | 'curated_catalog' | 'remote_online'
  themes: string[]
  topHoldings: string[]
}

export interface LocalHoldingSearchInput {
  symbol: string
  name: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  identityKey?: string
}

interface RawSeedEntry {
  symbol: string
  name: string
  englishName: string
  market: Market
  assetClass: AssetClass
  currency: CurrencyCode
  themes?: readonly string[]
  topHoldings?: readonly string[]
  aliases?: readonly string[]
}

const RAW_MULTI_MARKET_SEEDS: readonly RawSeedEntry[] = [
  // Mainland China A-Shares (SH / SZ / BJ 920xxx)
  { symbol: '600519', name: '贵州茅台', englishName: 'Kweichow Moutai', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'consumer'], aliases: ['茅台', 'moutai', 'gzmt'] },
  { symbol: '300750', name: '宁德时代', englishName: 'CATL', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'ev_battery'], aliases: ['宁德', 'catl', 'ndsd'] },
  { symbol: '600036', name: '招商银行', englishName: 'China Merchants Bank', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'dividend'], aliases: ['招行', 'cmb', 'zsyh'] },
  { symbol: '601318', name: '中国平安', englishName: 'Ping An Insurance', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'dividend'], aliases: ['平安', 'pingan', 'zgpa'] },
  { symbol: '600900', name: '长江电力', englishName: 'China Yangtze Power', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['dividend', 'china_core'], aliases: ['长电', 'cjdl'] },
  { symbol: '002594', name: '比亚迪', englishName: 'BYD Company', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'ev_battery'], aliases: ['byd'] },
  { symbol: '000858', name: '五粮液', englishName: 'Wuliangye Yibin', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'consumer'], aliases: ['wly'] },
  { symbol: '601398', name: '工商银行', englishName: 'ICBC', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['dividend'], aliases: ['工行', 'icbc', 'gsyh'] },
  { symbol: '601939', name: '建设银行', englishName: 'China Construction Bank', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['dividend'], aliases: ['建行', 'ccb', 'jsyh'] },
  { symbol: '601899', name: '紫金矿业', englishName: 'Zijin Mining', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['gold', 'china_core'], aliases: ['紫金', 'zjky'] },
  { symbol: '000333', name: '美的集团', englishName: 'Midea Group', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['china_core', 'dividend'], aliases: ['美的', 'midea', 'mdjt'] },
  { symbol: '688981', name: '中芯国际', englishName: 'SMIC', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['semiconductor', 'tech'], aliases: ['smic', 'zxgj'] },
  { symbol: '920001', name: '北交所示例龙头', englishName: 'BSE Pioneer Tech', market: 'CN_A', assetClass: 'equity_cn', currency: 'CNY', themes: ['bse', 'china_core'], aliases: ['北交所', 'bse', '920'] },

  // Hong Kong Megacaps & ETFs
  { symbol: '00700', name: '腾讯控股', englishName: 'Tencent Holdings', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['china_tech', 'tech'], aliases: ['腾讯', 'tencent', 'txkg'] },
  { symbol: '09988', name: '阿里巴巴-W', englishName: 'Alibaba Group', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['china_tech', 'tech'], aliases: ['阿里', 'alibaba', 'baba', 'albb'] },
  { symbol: '03690', name: '美团-W', englishName: 'Meituan', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['china_tech'], aliases: ['美团', 'meituan', 'mt'] },
  { symbol: '01810', name: '小米集团-W', englishName: 'Xiaomi Corp', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['china_tech', 'tech'], aliases: ['小米', 'xiaomi', 'xmjt'] },
  { symbol: '00883', name: '中国海洋石油', englishName: 'CNOOC', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['dividend'], aliases: ['中海油', 'cnooc', 'zhy'] },
  { symbol: '00941', name: '中国移动', englishName: 'China Mobile', market: 'HK', assetClass: 'equity_hk', currency: 'HKD', themes: ['dividend'], aliases: ['中移动', 'zgyd'] },
  { symbol: '02800', name: '盈富基金', englishName: 'Tracker Fund of Hong Kong', market: 'HK', assetClass: 'etf', currency: 'HKD', themes: ['hk_core'], topHoldings: ['00700', '09988', '00005', '01299', '03690'], aliases: ['恒生etf', 'yfj'] },
  { symbol: '03033', name: '南方恒生科技', englishName: 'CSOP Hang Seng Tech ETF', market: 'HK', assetClass: 'etf', currency: 'HKD', themes: ['china_tech', 'tech'], topHoldings: ['00700', '09988', '03690', '01810', '09618'], aliases: ['恒生科技etf', 'hstech'] },

  // US Megacaps & Core ETFs (Rule #2: authentic official English display names; Chinese/pinyin in search-only aliases)
  { symbol: 'NVDA', name: 'NVIDIA Corp.', englishName: 'NVIDIA Corp.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'ai', 'semiconductor', 'nasdaq100', 'sp500'], aliases: ['英伟达', 'nvidia', 'ywd'] },
  { symbol: 'AAPL', name: 'Apple Inc.', englishName: 'Apple Inc.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'nasdaq100', 'sp500'], aliases: ['苹果', 'apple', 'pg'] },
  { symbol: 'MSFT', name: 'Microsoft Corp.', englishName: 'Microsoft Corp.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'ai', 'nasdaq100', 'sp500'], aliases: ['微软', 'microsoft', 'wr'] },
  { symbol: 'AMZN', name: 'Amazon.com Inc.', englishName: 'Amazon.com Inc.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'nasdaq100', 'sp500'], aliases: ['亚马逊', 'amazon', 'ymx'] },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', englishName: 'Alphabet Inc.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'ai', 'nasdaq100', 'sp500'], aliases: ['谷歌', 'google', 'alphabet', 'gg'] },
  { symbol: 'META', name: 'Meta Platforms', englishName: 'Meta Platforms', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'ai', 'nasdaq100', 'sp500'], aliases: ['Meta平台', '脸书', 'meta', 'facebook'] },
  { symbol: 'TSLA', name: 'Tesla Inc.', englishName: 'Tesla Inc.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'ev_battery', 'nasdaq100', 'sp500'], aliases: ['特斯拉', 'tesla', 'tsl'] },
  { symbol: 'AVGO', name: 'Broadcom Inc.', englishName: 'Broadcom Inc.', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['tech', 'semiconductor', 'ai', 'nasdaq100', 'sp500'], aliases: ['博通', 'broadcom', 'bt'] },
  { symbol: 'TSM', name: 'Taiwan Semiconductor (TSM)', englishName: 'Taiwan Semiconductor (TSM)', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['semiconductor', 'ai', 'global'], aliases: ['台积电', 'tsmc', 'tjd'] },
  { symbol: 'BRK.B', name: 'Berkshire Hathaway B', englishName: 'Berkshire Hathaway B', market: 'US', assetClass: 'equity_us', currency: 'USD', themes: ['sp500', 'global'], aliases: ['伯克希尔-B', '伯克希尔', 'berkshire', 'bkxe'] },
  { symbol: 'QQQ', name: 'Invesco QQQ Trust', englishName: 'Invesco QQQ Trust', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['nasdaq100', 'tech', 'ai'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'AVGO', 'META', 'GOOGL', 'TSLA'], aliases: ['纳斯达克100 ETF', '纳指100ETF', '纳指etf', 'nasdaq100'] },
  { symbol: 'VOO', name: 'Vanguard S&P 500 ETF', englishName: 'Vanguard S&P 500 ETF', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['sp500', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'BRK.B', 'AVGO'], aliases: ['标普500 ETF', '标普500', 'sp500'] },
  { symbol: 'SPY', name: 'SPDR S&P 500 ETF', englishName: 'SPDR S&P 500 ETF', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['sp500', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'BRK.B', 'AVGO'], aliases: ['标普500 ETF', '标普etf', 'sp500'] },
  { symbol: 'VT', name: 'Vanguard Total World Stock ETF', englishName: 'Vanguard Total World Stock ETF', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'TSM', '00700'], aliases: ['全球股市 ETF', '全球etf', 'world'] },
  { symbol: 'SCHD', name: 'Schwab US Dividend Equity ETF', englishName: 'Schwab US Dividend Equity ETF', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['dividend', 'global'], topHoldings: ['AVGO', 'ABBV', 'HD', 'KO', 'PEP'], aliases: ['美国高股息 ETF', '美股红利'] },
  { symbol: 'SMH', name: 'VanEck Semiconductor ETF', englishName: 'VanEck Semiconductor ETF', market: 'US', assetClass: 'etf', currency: 'USD', themes: ['semiconductor', 'tech', 'ai'], topHoldings: ['NVDA', 'TSM', 'AVGO', 'AMD', 'ASML'], aliases: ['半导体 ETF', '芯片etf', 'semiconductor'] },
  { symbol: 'GLD', name: 'SPDR Gold Shares', englishName: 'SPDR Gold Shares', market: 'US', assetClass: 'gold', currency: 'USD', themes: ['gold'], aliases: ['SPDR 黄金 ETF', '黄金etf', 'gold'] },
  { symbol: 'TLT', name: 'iShares 20+ Year Treasury ETF', englishName: 'iShares 20+ Year Treasury ETF', market: 'US', assetClass: 'fixed_income', currency: 'USD', themes: ['bonds'], aliases: ['美国20年期国债 ETF', '美债etf'] },

  // JP & KR Benchmarks / Megacaps
  { symbol: '1321', name: '日经225 ETF', englishName: 'NEXT FUNDS Nikkei 225 ETF', market: 'JP', assetClass: 'etf', currency: 'JPY', themes: ['global', 'japan'], topHoldings: ['9983', '8035', '9984', '6857'], aliases: ['日经225', 'nikkei', 'rj225'] },
  { symbol: '7203', name: '丰田汽车', englishName: 'Toyota Motor', market: 'JP', assetClass: 'equity_global', currency: 'JPY', themes: ['japan', 'global'], aliases: ['toyota', 'ftqc'] },
  { symbol: '005930', name: '三星电子', englishName: 'Samsung Electronics', market: 'KR', assetClass: 'equity_global', currency: 'KRW', themes: ['semiconductor', 'korea', 'global'], aliases: ['samsung', 'sxdz'] },
  { symbol: '069500', name: 'KODEX 200 ETF', englishName: 'KODEX 200', market: 'KR', assetClass: 'etf', currency: 'KRW', themes: ['korea', 'global'], topHoldings: ['005930', '000660'], aliases: ['韩国200', 'kospi200'] },

  // CN Exchange ETFs
  { symbol: '510300', name: '华泰柏瑞沪深300ETF', englishName: 'CSI 300 ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['china_core'], topHoldings: ['600519', '300750', '601318', '600036', '600900', '000333'], aliases: ['沪深300', 'hs300'] },
  { symbol: '510880', name: '华泰柏瑞红利ETF', englishName: 'SSE Dividend ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['dividend', 'china_core'], topHoldings: ['601398', '601939', '600900', '601088'], aliases: ['红利etf', 'hletf'] },
  { symbol: '513100', name: '国泰纳斯达克100ETF', englishName: 'Guotai Nasdaq 100 ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['nasdaq100', 'tech', 'ai', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'AVGO', 'META', 'GOOGL', 'TSLA'], aliases: ['纳指etf', 'nzetf'] },
  { symbol: '513500', name: '博时标普500ETF', englishName: 'Bosera S&P 500 ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['sp500', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'BRK.B'], aliases: ['标普500etf', 'bp500'] },
  { symbol: '513050', name: '易方达中概互联ETF', englishName: 'China Internet ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['china_tech', 'tech'], topHoldings: ['00700', '09988', '03690', 'PDD', '01810'], aliases: ['中概互联', 'zghl'] },
  { symbol: '518880', name: '华安黄金ETF', englishName: 'HuaAn Gold ETF', market: 'CN_ETF', assetClass: 'gold', currency: 'CNY', themes: ['gold'], aliases: ['黄金etf', 'hjetf'] },
  { symbol: '588000', name: '华夏科创50ETF', englishName: 'STAR 50 ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['tech', 'semiconductor', 'china_core'], topHoldings: ['688981', '688041', '688008'], aliases: ['科创50', 'kc50'] },
  { symbol: '512480', name: '国联安半导体ETF', englishName: 'CN Semiconductor ETF', market: 'CN_ETF', assetClass: 'etf', currency: 'CNY', themes: ['semiconductor', 'tech'], topHoldings: ['688981', '002371', '688041'], aliases: ['半导体etf', 'bdtetf'] },

  // CN OTC & QDII Funds (tagged with themes & Top-10 holdings for "按方向找基金" / "按公司找基金")
  { symbol: '270042', name: '广发纳斯达克100ETF联接A', englishName: 'GF Nasdaq 100 QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['nasdaq100', 'tech', 'ai', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'AVGO', 'META', 'GOOGL', 'TSLA'], aliases: ['广发纳指', 'gfnz'] },
  { symbol: '006479', name: '广发纳斯达克100ETF联接C', englishName: 'GF Nasdaq 100 QDII C', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['nasdaq100', 'tech', 'ai', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'AVGO', 'META', 'GOOGL', 'TSLA'], aliases: ['广发纳指c'] },
  { symbol: '050025', name: '博时标普500ETF联接A', englishName: 'Bosera S&P 500 QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['sp500', 'global'], topHoldings: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'META', 'GOOGL', 'BRK.B'], aliases: ['博时标普', 'bsbp'] },
  { symbol: '000071', name: '华夏恒生ETF联接A', englishName: 'ChinaAMC Hang Seng QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['hk_core', 'china_tech'], topHoldings: ['00700', '09988', '03690', '01299', '00005'], aliases: ['华夏恒生', 'hxhs'] },
  { symbol: '013402', name: '华夏恒生科技ETF联接A', englishName: 'ChinaAMC Hang Seng Tech QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['china_tech', 'tech'], topHoldings: ['00700', '09988', '03690', '01810', '09618'], aliases: ['恒科联接', 'hklj'] },
  { symbol: '000614', name: '华安德国(DAX)联接A', englishName: 'HuaAn Germany DAX QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['global', 'europe'], topHoldings: ['SAP', 'SIE', 'ALV'], aliases: ['德国dax', 'dgdax'] },
  { symbol: '007280', name: '摩根日本精选股票(QDII)A', englishName: 'JPM Japan Select QDII A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['japan', 'global'], topHoldings: ['7203', '6758', '8035'], aliases: ['日本精选', 'rbjx'] },
  { symbol: '001643', name: '汇丰晋信智造先锋A', englishName: 'HSBC Jintrust Smart Mfg A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['tech', 'ev_battery', 'china_core'], topHoldings: ['300750', '002594', '688981'], aliases: ['智造先锋', 'zzxf'] },
  { symbol: '110011', name: '易方达中小盘混合', englishName: 'E Fund Quality Growth', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['china_core', 'consumer'], topHoldings: ['600519', '000858', '000333', '600036'], aliases: ['易方达优质', 'yfdzxp'] },
  { symbol: '161725', name: '招商中证白酒指数A', englishName: 'CMS CSI Liquor Index A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['consumer', 'china_core'], topHoldings: ['600519', '000858', '000568', '600809'], aliases: ['白酒基金', 'zsbj'] },
  { symbol: '000216', name: '华安黄金易ETF联接A', englishName: 'HuaAn Gold ETF Feeder A', market: 'CN_OTC_FUND', assetClass: 'gold', currency: 'CNY', themes: ['gold'], topHoldings: ['518880'], aliases: ['华安黄金', 'hahj'] },
  { symbol: '007751', name: '易方达中证红利ETF联接A', englishName: 'E Fund CSI Dividend Feeder A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['dividend', 'china_core'], topHoldings: ['601398', '601939', '600900', '600036'], aliases: ['中证红利', 'zzhl'] },
  { symbol: '003095', name: '中欧医疗健康混合A', englishName: 'ZhongOu Healthcare A', market: 'CN_OTC_FUND', assetClass: 'mutual_fund', currency: 'CNY', themes: ['healthcare', 'china_core'], topHoldings: ['603259', '300760', '600276'], aliases: ['中欧医疗', 'zoyl'] }
]

export const CURATED_MULTI_MARKET_SEED_CATALOG: readonly CuratedInstrumentSeed[] = RAW_MULTI_MARKET_SEEDS.map(
  (entry) => {
    const identity = normalizeInstrumentIdentity({
      symbol: entry.symbol,
      market: entry.market,
      currency: entry.currency
    })
    const pinyinSources = [entry.name, ...(entry.aliases ?? []).filter((a) => containsHanCharacters(a))]
    const initialsCombined = new Set<string>()
    const fullPinyinCombined = new Set<string>()
    for (const src of pinyinSources) {
      const i1 = toPinyinInitials(src)
      const i2 = getChinesePinyinInitials(src)
      const f1 = toPinyinFull(src)
      if (i1) initialsCombined.add(i1)
      if (i2) initialsCombined.add(i2)
      if (f1) fullPinyinCombined.add(f1)
    }
    const primaryInitials = Array.from(initialsCombined).filter(Boolean).join(' ')
    const primaryFull = Array.from(fullPinyinCombined).filter(Boolean).join(' ')
    return {
      symbol: entry.symbol,
      name: entry.name,
      englishName: entry.englishName,
      market: entry.market,
      exchange: identity.exchange,
      assetClass: entry.assetClass,
      currency: entry.currency,
      identityKey: identity.identityKey,
      pinyinFull: primaryFull,
      pinyinInitials: primaryInitials,
      themes: entry.themes ?? [],
      topHoldings: entry.topHoldings ?? [],
      aliases: entry.aliases ?? []
    }
  }
)

function scoreCatalogItem(query: string, item: CuratedInstrumentSeed): number {
  const q = query.trim().toLowerCase()
  if (!q) return 0
  const qCompact = compactText(q)
  const baseScore = scoreInstrumentMatch(query, {
    symbol: item.symbol,
    name: item.name,
    market: item.market,
    aliases: [item.englishName, ...item.aliases, ...item.themes]
  })
  let extraScore = 0
  const pyFull = item.pinyinFull.toLowerCase()
  const pyFullCompact = compactText(pyFull)
  const pyInit = item.pinyinInitials.toLowerCase()
  if (pyFull === q || (qCompact.length >= 2 && pyFullCompact === qCompact)) {
    extraScore = Math.max(extraScore, 700)
  } else if (pyFull.startsWith(q) || (qCompact.length >= 2 && pyFullCompact.startsWith(qCompact))) {
    extraScore = Math.max(extraScore, 630)
  } else if (qCompact.length >= 2 && pyFullCompact.includes(qCompact)) {
    extraScore = Math.max(extraScore, 500)
  }
  if (qCompact.length >= 2 && pyInit.split(/\s+/).some((p) => p === qCompact)) {
    extraScore = Math.max(extraScore, 650)
  } else if (qCompact.length >= 2 && pyInit.split(/\s+/).some((p) => p.startsWith(qCompact))) {
    extraScore = Math.max(extraScore, 580)
  }
  return Math.max(baseScore, extraScore)
}

/**
 * Sub-50ms pure in-memory multi-market search matching symbol code, Chinese name, English name,
 * full pinyin, pinyin initials, and aliases across local holdings + curated multi-market catalog.
 */
export function searchMultiMarketCatalog(
  query: string,
  options?: {
    localHoldings?: readonly LocalHoldingSearchInput[]
    markets?: readonly Market[]
    limit?: number
    locale?: AppLocale
  }
): MultiMarketSearchResult[] {
  const trimmed = query.trim()
  const limit = Math.max(1, Math.min(100, options?.limit ?? 20))
  const effectiveLocale: AppLocale = options?.locale ?? getAppLocale()
  const marketFilter = options?.markets && options.markets.length > 0 ? new Set(options.markets) : null
  const results = new Map<string, MultiMarketSearchResult>()

  if (options?.localHoldings) {
    for (const h of options.localHoldings) {
      if (marketFilter && !marketFilter.has(h.market)) continue
      const identity = normalizeInstrumentIdentity({
        symbol: h.symbol,
        market: h.market,
        currency: h.currency
      })
      const idKey = h.identityKey ?? identity.identityKey
      const seed: CuratedInstrumentSeed = {
        symbol: h.symbol,
        name: h.name,
        englishName: h.name,
        market: h.market,
        exchange: identity.exchange,
        assetClass: h.assetClass,
        currency: h.currency,
        identityKey: idKey,
        pinyinFull: toPinyinFull(h.name),
        pinyinInitials: `${toPinyinInitials(h.name)} ${getChinesePinyinInitials(h.name)}`.trim(),
        themes: [],
        topHoldings: [],
        aliases: []
      }
      const score = trimmed ? scoreCatalogItem(trimmed, seed) : 500
      if (score <= 0) continue
      const displayLocalName =
        h.market === 'US'
          ? resolveCanonicalDisplayName({
              symbol: h.symbol,
              market: h.market,
              rawName: h.name,
              locale: effectiveLocale
            })
          : h.name
      results.set(idKey, {
        symbol: h.symbol,
        name: displayLocalName,
        market: h.market,
        exchange: identity.exchange,
        assetClass: h.assetClass,
        currency: h.currency,
        identityKey: idKey,
        score: score + 200, // Local holdings rank ahead of generic catalog matches
        source: 'local_holding',
        themes: [],
        topHoldings: []
      })
    }
  }

  for (const seed of CURATED_MULTI_MARKET_SEED_CATALOG) {
    if (marketFilter && !marketFilter.has(seed.market)) continue
    const score = trimmed ? scoreCatalogItem(trimmed, seed) : 300
    if (score <= 0) continue
    const existing = results.get(seed.identityKey)
    if (existing) {
      existing.themes = [...seed.themes]
      existing.topHoldings = [...seed.topHoldings]
      existing.englishName = seed.englishName
      existing.score = Math.max(existing.score, score + 200)
    } else {
      const displaySeedName = resolveCanonicalDisplayName({
        symbol: seed.symbol,
        market: seed.market,
        nameZh: seed.name,
        nameEn: seed.englishName,
        locale: effectiveLocale
      })
      results.set(seed.identityKey, {
        symbol: seed.symbol,
        name: displaySeedName,
        englishName: seed.englishName,
        market: seed.market,
        exchange: seed.exchange,
        assetClass: seed.assetClass,
        currency: seed.currency,
        identityKey: seed.identityKey,
        score,
        source: 'curated_catalog',
        themes: [...seed.themes],
        topHoldings: [...seed.topHoldings]
      })
    }
  }

  return Array.from(results.values())
    .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.symbol.localeCompare(b.symbol)))
    .slice(0, limit)
}

const THEME_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  nasdaq100: ['nasdaq100', 'nasdaq', '纳指', '纳斯达克', '纳斯达克100'],
  sp500: ['sp500', 's&p500', '标普', '标普500'],
  tech: ['tech', 'ai', '科技', '人工智能'],
  semiconductor: ['semiconductor', 'chip', '半导体', '芯片'],
  china_tech: ['china_tech', '中概', '中概互联', '恒生科技', '港股科技'],
  dividend: ['dividend', '红利', '高股息'],
  gold: ['gold', '黄金'],
  global: ['global', '全球', '海外', 'qdii'],
  china_core: ['china_core', '沪深300', 'a股', '核心资产'],
  healthcare: ['healthcare', '医疗', '医药'],
  consumer: ['consumer', '消费', '白酒'],
  japan: ['japan', '日本', '日经'],
  korea: ['korea', '韩国']
}

function isFundOrEtfSeed(seed: CuratedInstrumentSeed): boolean {
  return (
    seed.assetClass === 'etf' ||
    seed.assetClass === 'mutual_fund' ||
    seed.market === 'CN_ETF' ||
    seed.market === 'CN_OTC_FUND' ||
    seed.assetClass === 'gold'
  )
}

/**
 * Fund Discovery: "按方向找基金" — returns matching ETFs, CN OTC funds, and QDII funds for a theme/direction.
 */
export function findFundsByTheme(
  themeQuery: string,
  extraCatalog?: readonly CuratedInstrumentSeed[]
): CuratedInstrumentSeed[] {
  const q = themeQuery.trim().toLowerCase()
  const pool = extraCatalog
    ? [...CURATED_MULTI_MARKET_SEED_CATALOG, ...extraCatalog]
    : CURATED_MULTI_MARKET_SEED_CATALOG
  const funds = pool.filter(isFundOrEtfSeed)
  if (!q || q === 'all' || q === '全部') return [...funds]

  const matchedCanonicalThemes = new Set<string>([q])
  for (const [canonical, aliases] of Object.entries(THEME_SYNONYMS)) {
    if (canonical === q || aliases.some((a) => a.includes(q) || q.includes(a))) {
      matchedCanonicalThemes.add(canonical)
    }
  }

  return funds.filter((f) =>
    f.themes.some((t) => matchedCanonicalThemes.has(t.toLowerCase()) || t.toLowerCase().includes(q))
  )
}

/**
 * Fund Discovery: "按公司找基金" — finds all ETFs & mutual/QDII funds holding a given ticker or company name
 * (e.g. `NVDA`, `英伟达`, `00700`, `腾讯`, `600519`, `茅台`).
 */
export function findFundsByHolding(
  tickerOrCompanyQuery: string,
  extraCatalog?: readonly CuratedInstrumentSeed[]
): CuratedInstrumentSeed[] {
  const q = tickerOrCompanyQuery.trim()
  if (!q) return []
  const pool = extraCatalog
    ? [...CURATED_MULTI_MARKET_SEED_CATALOG, ...extraCatalog]
    : CURATED_MULTI_MARKET_SEED_CATALOG

  // Resolve company name / pinyin query to candidate canonical ticker(s) first
  const targetSymbols = new Set<string>([q.toUpperCase(), normalizeSymbolBase(q).toUpperCase()])
  for (const item of pool) {
    if (!isFundOrEtfSeed(item) && scoreCatalogItem(q, item) >= 350) {
      targetSymbols.add(item.symbol.toUpperCase())
      targetSymbols.add(normalizeSymbolBase(item.symbol).toUpperCase())
    }
  }

  return pool.filter((seed) => {
    if (!isFundOrEtfSeed(seed) || seed.topHoldings.length === 0) return false
    return seed.topHoldings.some((h) => {
      const normH = normalizeSymbolBase(h).toUpperCase()
      return targetSymbols.has(h.toUpperCase()) || targetSymbols.has(normH)
    })
  })
}

/**
 * Merges local search results (holdings + curated catalog) with remote online autocomplete results,
 * deduplicating by canonical `identityKey` (or `market:symbol`) while preserving local priority.
 */
export function mergeLocalAndRemoteSearchResults(
  localResults: readonly MultiMarketSearchResult[],
  remoteResults: readonly MultiMarketSearchResult[],
  limit = 25,
  locale: AppLocale = getAppLocale()
): MultiMarketSearchResult[] {
  const byKey = new Map<string, MultiMarketSearchResult>()
  const keyFor = (item: MultiMarketSearchResult): string =>
    item.identityKey || `${item.market}:${item.symbol.trim().toUpperCase()}`

  for (const loc of localResults) {
    byKey.set(keyFor(loc), { ...loc })
  }
  for (const rem of remoteResults) {
    const key = keyFor(rem)
    const existing = byKey.get(key)
    if (existing) {
      existing.score = Math.max(existing.score, rem.score)
      if (!existing.englishName && rem.englishName) existing.englishName = rem.englishName
      if (existing.themes.length === 0 && rem.themes.length > 0) existing.themes = [...rem.themes]
      if (existing.topHoldings.length === 0 && rem.topHoldings.length > 0) {
        existing.topHoldings = [...rem.topHoldings]
      }
    } else {
      const normalizedName =
        rem.market === 'US'
          ? resolveCanonicalDisplayName({
              symbol: rem.symbol,
              market: 'US',
              nameEn: rem.englishName,
              rawName: rem.name,
              locale
            })
          : rem.name
      byKey.set(key, {
        ...rem,
        name: normalizedName,
        ...(rem.market === 'US' ? { englishName: rem.englishName || normalizedName } : {}),
        source: 'remote_online'
      })
    }
  }

  const sourceRank = (src: MultiMarketSearchResult['source']): number =>
    src === 'local_holding' ? 3 : src === 'curated_catalog' ? 2 : 1

  return Array.from(byKey.values())
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      const sr = sourceRank(b.source) - sourceRank(a.source)
      if (sr !== 0) return sr
      return a.symbol.localeCompare(b.symbol)
    })
    .slice(0, Math.max(1, limit))
}
