// Pure deterministic instrument search, Chinese Pinyin initials extraction,
// and curated multi-market ticker/alias ranking engine (v0.10.0).
// Zero Electron, DOM, SQLite, or external npm dependencies.

import type { Market } from '../types/domain'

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
