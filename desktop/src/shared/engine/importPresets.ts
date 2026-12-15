// Pure broker import presets, TSV/CSV paste parser, and deterministic ReDoS-free import rules
// for 星阶 · Gildstep v0.2 (Schema v3).
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n'
import type {
  CsvColumnMapping,
  CsvImportPreviewRow,
  CsvRowFxStatus,
  CurrencyCode,
  ImportFeeHandling,
  ImportPresetId,
  ImportRuleRecord,
  LedgerEventType
} from '../types/domain'
import { CURRENCIES, LEDGER_EVENT_TYPES } from '../types/domain'
import { calcFeeMinor, calcGrossMinor, toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from './money'

// ---------------------------------------------------------------------------
// 1. Shared Constants & Fingerprinting / Normalization Helpers
// ---------------------------------------------------------------------------

const VALID_CURRENCY_SET = new Set<string>(CURRENCIES)
const VALID_EVENT_TYPE_SET = new Set<string>(LEDGER_EVENT_TYPES)

const STABLECOIN_OR_CRYPTO_QUOTES = new Set<string>([
  'USDT',
  'USDC',
  'FDUSD',
  'BUSD',
  'TUSD',
  'DAI',
  'USDE',
  'USDD',
  'PYUSD',
  'UST',
  'USTC',
  'BTC',
  'ETH',
  'BNB',
  'OKB',
  'SOL',
  'TRX',
  'XRP'
])

const KNOWN_QUOTE_SUFFIXES_ORDERED = [
  'FDUSD',
  'PYUSD',
  'USDT',
  'USDC',
  'BUSD',
  'TUSD',
  'USDE',
  'USDD',
  'USTC',
  'USD',
  'EUR',
  'GBP',
  'SGD',
  'HKD',
  'JPY',
  'KRW',
  'CNY',
  'DAI',
  'UST',
  'BTC',
  'ETH',
  'BNB',
  'OKB',
  'SOL'
] as const

const CURRENCY_ALIASES: Readonly<Record<string, CurrencyCode>> = {
  CNY: 'CNY',
  RMB: 'CNY',
  '人民币': 'CNY',
  '元': 'CNY',
  'RMB(元)': 'CNY',
  USD: 'USD',
  '美元': 'USD',
  '美金': 'USD',
  'US$': 'USD',
  HKD: 'HKD',
  '港币': 'HKD',
  '港元': 'HKD',
  'HK$': 'HKD',
  EUR: 'EUR',
  '欧元': 'EUR',
  JPY: 'JPY',
  '日元': 'JPY',
  GBP: 'GBP',
  '英镑': 'GBP',
  SGD: 'SGD',
  '新加坡元': 'SGD',
  '新币': 'SGD',
  KRW: 'KRW',
  '韩元': 'KRW',
  '韩币': 'KRW',
  '韩国元': 'KRW',
  '₩': 'KRW',
  'KR₩': 'KRW'
}

export const EVENT_TYPE_ALIASES: Readonly<Record<string, LedgerEventType>> = {
  买入: 'BUY',
  证券买入: 'BUY',
  申购: 'BUY',
  买: 'BUY',
  BUY: 'BUY',
  ETF申购: 'BUY',
  新股申购: 'BUY',
  买入理财: 'BUY',
  定投申购: 'BUY',
  定时定额申购: 'BUY',
  卖出: 'SELL',
  证券卖出: 'SELL',
  赎回: 'SELL',
  卖: 'SELL',
  SELL: 'SELL',
  ETF赎回: 'SELL',
  取出理财: 'SELL',
  分红: 'DIVIDEND',
  现金分红: 'DIVIDEND',
  现金股息: 'DIVIDEND',
  派发现金股息: 'DIVIDEND',
  红利入账: 'DIVIDEND',
  股息入账: 'DIVIDEND',
  股息: 'DIVIDEND',
  派息: 'DIVIDEND',
  收益发放: 'DIVIDEND',
  DIVIDEND: 'DIVIDEND',
  红利再投: 'DRIP',
  红利再投资: 'DRIP',
  手续费: 'FEE',
  佣金: 'FEE',
  税费: 'FEE',
  红利税补缴: 'FEE',
  利息扣税: 'FEE',
  拆股: 'SPLIT',
  送转: 'SPLIT',
  送股: 'SPLIT',
  转增股: 'SPLIT',
  红股入账: 'SPLIT',
  银证转入: 'DEPOSIT',
  银行转存: 'DEPOSIT',
  资金转入: 'DEPOSIT',
  转入: 'DEPOSIT',
  入金: 'DEPOSIT',
  存入: 'DEPOSIT',
  存入资金: 'DEPOSIT',
  DEPOSIT: 'DEPOSIT',
  银证转出: 'WITHDRAW',
  银行转取: 'WITHDRAW',
  资金转出: 'WITHDRAW',
  转出: 'WITHDRAW',
  出金: 'WITHDRAW',
  取出: 'WITHDRAW',
  提取资金: 'WITHDRAW',
  WITHDRAW: 'WITHDRAW',
  还款: 'REPAYMENT',
  期初持仓: 'OPENING_POSITION',
  历史成交: 'LEGACY_MATCHED',
  外部转入: 'TRANSFER_EXTERNAL',
  申购扣款: 'FUND_SUBSCRIBE_PENDING',
  申购申请: 'FUND_SUBSCRIBE_PENDING',
  份额确认: 'FUND_SUBSCRIBE_CONFIRM',
  申购确认: 'FUND_SUBSCRIBE_CONFIRM',
  定投确认: 'FUND_SUBSCRIBE_CONFIRM'
}

export function buildContentFingerprint(parts: {
  accountId: string
  eventDate: string
  eventType: LedgerEventType
  symbol: string
  quantityScaled: number
  unitPriceScaled: number
  grossAmountMinor: number
  currency: CurrencyCode
  feeMinor?: number
  taxMinor?: number
}): string {
  return [
    'fp',
    parts.accountId.trim(),
    parts.eventDate,
    parts.eventType,
    parts.symbol.trim().toUpperCase(),
    String(parts.quantityScaled),
    String(parts.unitPriceScaled),
    String(parts.grossAmountMinor),
    parts.currency,
    String(parts.feeMinor ?? 0),
    String(parts.taxMinor ?? 0)
  ].join('|')
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1970 || year > 2200 || month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const maxDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
  return day <= maxDays
}

export function normalizeCsvDate(raw: string): string | null {
  const s = raw.trim()
  if (s.length === 0) return null

  // Match YYYY-MM-DD or YYYY/M/D (optionally followed by time, comma+time as in IBKR, or ISO T)
  const sepMatch = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[\sT,].*)?$/.exec(s)
  if (sepMatch) {
    const y = Number.parseInt(sepMatch[1], 10)
    const m = Number.parseInt(sepMatch[2], 10)
    const d = Number.parseInt(sepMatch[3], 10)
    if (!isValidCalendarDate(y, m, d)) return null
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }

  // Match compact YYYYMMDD (optionally followed by whitespace + time)
  const compactMatch = /^(\d{4})(\d{2})(\d{2})(?:\s.*)?$/.exec(s)
  if (compactMatch) {
    const y = Number.parseInt(compactMatch[1], 10)
    const m = Number.parseInt(compactMatch[2], 10)
    const d = Number.parseInt(compactMatch[3], 10)
    if (!isValidCalendarDate(y, m, d)) return null
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  }

  return null
}

export function normalizeCsvEventType(raw: string): LedgerEventType | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const upper = trimmed.toUpperCase()
  if (VALID_EVENT_TYPE_SET.has(upper)) {
    return upper as LedgerEventType
  }
  return EVENT_TYPE_ALIASES[trimmed] ?? EVENT_TYPE_ALIASES[upper] ?? null
}

export function classifyCurrencyToken(
  raw: string
): { kind: 'fiat'; currency: CurrencyCode } | { kind: 'stablecoin_or_crypto'; token: string } | { kind: 'empty' } | { kind: 'unsupported'; token: string } {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return { kind: 'empty' }
  const upper = trimmed.toUpperCase()
  if (VALID_CURRENCY_SET.has(upper)) {
    return { kind: 'fiat', currency: upper as CurrencyCode }
  }
  const alias = CURRENCY_ALIASES[trimmed] ?? CURRENCY_ALIASES[upper]
  if (alias) {
    return { kind: 'fiat', currency: alias }
  }
  if (STABLECOIN_OR_CRYPTO_QUOTES.has(upper)) {
    return { kind: 'stablecoin_or_crypto', token: upper }
  }
  return { kind: 'unsupported', token: upper }
}

// ---------------------------------------------------------------------------
// 2. Delimited Table Parser (Auto-Detects TSV Paste vs RFC 4180 CSV)
// ---------------------------------------------------------------------------

function countUnquotedDelimiters(line: string, delimiter: ',' | '\t'): number {
  let inQuotes = false
  let count = 0
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          i += 1
        } else {
          inQuotes = false
        }
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
    } else if (ch === delimiter) {
      count += 1
    }
  }
  return count
}

function detectDelimiter(text: string): ',' | '\t' {
  const sampleLines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 5)

  if (sampleLines.length === 0) return ','

  const firstTabs = countUnquotedDelimiters(sampleLines[0], '\t')
  const firstCommas = countUnquotedDelimiters(sampleLines[0], ',')
  if (firstTabs > 0 && firstTabs >= firstCommas) {
    return '\t'
  }

  let totalTabs = 0
  let totalCommas = 0
  for (const line of sampleLines) {
    totalTabs += countUnquotedDelimiters(line, '\t')
    totalCommas += countUnquotedDelimiters(line, ',')
  }
  if (totalTabs > 0 && totalTabs > totalCommas) {
    return '\t'
  }
  return ','
}

function parseTableWithDelimiter(text: string, delimiter: ',' | '\t'): string[][] {
  const records: string[][] = []
  let currentRow: string[] = []
  let currentField = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentField += ch
      }
      continue
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true
    } else if (ch === delimiter) {
      currentRow.push(currentField)
      currentField = ''
    } else if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        i += 1
      }
      currentRow.push(currentField)
      records.push(currentRow)
      currentRow = []
      currentField = ''
    } else if (ch === '\n') {
      currentRow.push(currentField)
      records.push(currentRow)
      currentRow = []
      currentField = ''
    } else {
      currentField += ch
    }
  }

  if (inQuotes || currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField)
    records.push(currentRow)
  }

  const isBlankRow = (row: ReadonlyArray<string>): boolean =>
    row.every((cell) => cell.trim() === '')

  while (records.length > 0 && isBlankRow(records[0])) {
    records.shift()
  }
  while (records.length > 0 && isBlankRow(records[records.length - 1])) {
    records.pop()
  }

  return records
}

/**
 * Auto-detects TSV (Excel / Google Sheets / web table paste) vs RFC 4180 CSV,
 * strips UTF-8 BOM and leading/trailing empty lines, and returns headers + rows.
 */
export function parseDelimitedTable(rawText: string): {
  headers: string[]
  rows: string[][]
  delimiter: ',' | '\t'
} {
  const text = rawText.replace(/^\uFEFF/, '')
  if (text.trim().length === 0) {
    return { headers: [], rows: [], delimiter: ',' }
  }
  const delimiter = detectDelimiter(text)
  const records = parseTableWithDelimiter(text, delimiter)
  if (records.length === 0) {
    return { headers: [], rows: [], delimiter }
  }
  const [headers, ...rows] = records
  return { headers, rows, delimiter }
}

// ---------------------------------------------------------------------------
// 3. Broker Import Preset Catalog & Auto-Detection
// ---------------------------------------------------------------------------

export interface ImportPresetDefinition {
  id: ImportPresetId
  name: string
  description: string
  defaultInstitutionCode: string
  defaultCurrency: CurrencyCode
  expectedEncodings: ReadonlyArray<'utf-8' | 'gb18030'>
  sampleHeaders: ReadonlyArray<string>
  notes: string
}

function localizedPresetText(key: string, zhFallback: string, enFallback: string): string {
  const locale = getAppLocale()
  const translated = tShared(locale, key)
  if (translated && translated !== key) {
    return translated
  }
  return locale === 'en' ? enFallback : zhFallback
}

export const IMPORT_PRESETS: Readonly<Record<ImportPresetId, ImportPresetDefinition>> = {
  generic: {
    id: 'generic',
    get name() { return tShared(getAppLocale(), 'ledger:presetGeneric') },
    get description() { return tShared(getAppLocale(), 'ledger:presetGenericDescription') },
    defaultInstitutionCode: 'GENERIC',
    defaultCurrency: 'CNY',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: ['日期', '操作', '代码', '数量', '价格', '金额', '手续费', '税费', '币种', '流水号', '备注'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetGenericNotes') }
  },
  futu_cn: {
    id: 'futu_cn',
    get name() { return tShared(getAppLocale(), 'ledger:presetFutu') },
    get description() { return tShared(getAppLocale(), 'ledger:presetFutuDescription') },
    defaultInstitutionCode: 'FUTU',
    defaultCurrency: 'HKD',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: ['成交时间', '方向', '市场', '代码', '名称', '成交数量', '成交价格', '成交金额', '币种', '佣金', '平台使用费', '印花税', '订单号'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetFutuNotes') }
  },
  tiger_brokers: {
    id: 'tiger_brokers',
    get name() {
      return localizedPresetText('ledger:presetTiger', '老虎证券 (Tiger Trade)', 'Tiger Brokers (Tiger Trade)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetTigerDescription',
        '支持老虎证券中/英文美股与港股成交明细，自动合计佣金、平台费、SEC费、清算费与印花税。',
        'Supports Tiger Trade CN/EN US and HK trade exports, summing commission, platform, SEC, clearing fees, and stamp duty.'
      )
    },
    defaultInstitutionCode: 'TIGER',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: [
      '成交时间',
      '交易方向',
      '交易市场',
      '交易类别',
      '标的',
      '名称',
      '成交数量',
      '成交均价',
      '成交金额',
      '结算币种',
      '佣金',
      '平台费',
      'SEC费',
      '清算费',
      '印花税',
      '订单编号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetTigerNotes',
        '自动补全港股 5 位代码并剥离 .US/.HK 后缀；期权与期货合约条目默认拦截，防止误计入现货持仓。',
        'Auto-pads 5-digit HK tickers and strips .US/.HK suffixes; options and futures rows are rejected to protect spot ledger accuracy.'
      )
    }
  },
  ibkr_activity: {
    id: 'ibkr_activity',
    get name() { return tShared(getAppLocale(), 'ledger:presetIbkr') },
    get description() { return tShared(getAppLocale(), 'ledger:presetIbkrDescription') },
    defaultInstitutionCode: 'IBKR',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8'],
    sampleHeaders: ['Asset Category', 'Currency', 'Symbol', 'Date/Time', 'Quantity', 'T. Price', 'Proceeds', 'Comm/Fee', 'FXRateToBase'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetIbkrNotes') }
  },
  cn_broker_gb: {
    id: 'cn_broker_gb',
    get name() { return tShared(getAppLocale(), 'ledger:presetChina') },
    get description() { return tShared(getAppLocale(), 'ledger:presetChinaDescription') },
    defaultInstitutionCode: 'CN_BROKER',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: ['发生日期', '证券代码', '证券名称', '业务名称', '成交价格', '成交数量', '发生金额', '佣金', '印花税', '过户费', '合同编号'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetChinaNotes') }
  },
  eastmoney_cn: {
    id: 'eastmoney_cn',
    get name() {
      return localizedPresetText('ledger:presetEastmoney', '东方财富证券 (Eastmoney)', 'Eastmoney Securities (CN A-Share)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetEastmoneyDescription',
        '支持东方财富客户端导出的 GB18030/UTF-8 交割单与资金流水，自动识别买卖标志、资金发生数、佣金、过户费与印花税。',
        'Supports Eastmoney GB18030/UTF-8 A-share delivery slips and cash statements with auto-mapped commissions, transfer fees, and stamp duty.'
      )
    },
    defaultInstitutionCode: 'EASTMONEY',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: [
      '成交日期',
      '成交时间',
      '证券代码',
      '证券名称',
      '买卖标志',
      '成交价格',
      '成交数量',
      '成交金额',
      '资金发生数',
      '佣金',
      '印花税',
      '过户费',
      '股东代码',
      '合同编号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetEastmoneyNotes',
        '兼容 SH/SZ 前缀及 6 位沪深/ETF 代码，优先按成交金额或资金发生数计算并合计佣金与过户费。',
        'Normalizes 6-digit SH/SZ/BJ equity and ETF codes, merging commission and transfer fees while separating stamp duty.'
      )
    }
  },
  tonghuashun_cn: {
    id: 'tonghuashun_cn',
    get name() {
      return localizedPresetText('ledger:presetTonghuashun', '同花顺 (10jqka)', 'Tonghuashun (10jqka CN Broker)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetTonghuashunDescription',
        '支持同花顺 PC/App 导出的历史成交与交割单，自动映射操作方向、成交均价、手续费、过户费与股东账户。',
        'Supports 10jqka desktop/mobile trade history and delivery slip exports with auto-mapped direction, average price, fees, and stamp duty.'
      )
    },
    defaultInstitutionCode: 'THS_10JQKA',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: [
      '成交日期',
      '证券代码',
      '证券名称',
      '操作',
      '成交数量',
      '成交均价',
      '成交金额',
      '发生金额',
      '手续费',
      '印花税',
      '过户费',
      '股东账户',
      '交易所名称',
      '合同编号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetTonghuashunNotes',
        '自动兼容同花顺“操作”与“成交均价”字段，并安全拦截融券/期权等衍生品流水。',
        'Maps 10jqka action and average-price columns while rejecting margin-short or derivatives entries.'
      )
    }
  },
  tiantian_fund: {
    id: 'tiantian_fund',
    get name() {
      return localizedPresetText('ledger:presetTiantianFund', '天天基金 (Tiantian Fund)', 'Tiantian Fund (OTC Mutual Funds)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetTiantianFundDescription',
        '支持天天基金交易确认与定投记录，自动识别确认金额(元)、确认份额(份)、确认净值、手续费(元)及在途/确认状态。',
        'Supports Tiantian Fund mutual fund confirmation and DCA logs, separating pending vs. confirmed subscriptions, redemptions, and DRIP.'
      )
    },
    defaultInstitutionCode: 'TIANTIAN_FUND',
    defaultCurrency: 'CNY',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: [
      '申请日期',
      '确认日期',
      '基金代码',
      '基金名称',
      '业务类型',
      '订单状态',
      '确认金额(元)',
      '确认份额(份)',
      '确认净值',
      '手续费(元)',
      '交易渠道',
      '申请编号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetTiantianFundNotes',
        '自动补齐 6 位场外基金代码，区分在途申购扣款与份额确认，跳过失败/撤单记录。',
        'Pads 6-digit OTC fund codes, separates pending subscriptions from confirmed shares, and rejects cancelled/failed orders.'
      )
    }
  },
  alipay_fund: {
    id: 'alipay_fund',
    get name() { return tShared(getAppLocale(), 'ledger:presetFund') },
    get description() { return tShared(getAppLocale(), 'ledger:presetFundDescription') },
    defaultInstitutionCode: 'ALIPAY_FUND',
    defaultCurrency: 'CNY',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: ['交易日期', '基金代码', '基金名称', '交易类型', '交易状态', '申请金额', '确认份额', '确认净值', '手续费', '交易单号'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetFundNotes') }
  },
  okx_spot: {
    id: 'okx_spot',
    get name() { return tShared(getAppLocale(), 'ledger:presetOkx') },
    get description() { return tShared(getAppLocale(), 'ledger:presetOkxDescription') },
    defaultInstitutionCode: 'OKX',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8'],
    sampleHeaders: ['成交时间', '交易品种', '产品类型', '方向', '成交均价', '成交数量', '成交额', '手续费', '手续费币种', '订单ID'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetOkxNotes') }
  },
  binance_spot: {
    id: 'binance_spot',
    get name() { return tShared(getAppLocale(), 'ledger:presetBinance') },
    get description() { return tShared(getAppLocale(), 'ledger:presetBinanceDescription') },
    defaultInstitutionCode: 'BINANCE',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8'],
    sampleHeaders: ['Date(UTC)', 'Pair', 'Side', 'Price', 'Executed', 'Amount', 'Fee'],
    get notes() { return tShared(getAppLocale(), 'ledger:presetBinanceNotes') }
  }
}

function normalizeHeaderKey(header: string): string {
  return header.trim().toLowerCase().replace(/\s+/g, '')
}

export function detectImportPreset(
  headers: ReadonlyArray<string>,
  sampleRows: ReadonlyArray<ReadonlyArray<string>> = []
): { presetId: ImportPresetId; confidence: 'high' | 'medium' | 'low'; reason: string } {
  const normHeaders = headers.map(normalizeHeaderKey)
  const headerSet = new Set(normHeaders)

  const hasAny = (candidates: ReadonlyArray<string>): boolean =>
    candidates.some((c) => headerSet.has(normalizeHeaderKey(c)))

  // 1. IBKR Activity Statement (multi-section or flat)
  const firstHeader = headers[0]?.trim() ?? ''
  const isIbkrMultiSection =
    (firstHeader === 'Statement' ||
      firstHeader === 'Trades' ||
      firstHeader === 'Dividends' ||
      firstHeader === 'Deposits & Withdrawals') &&
    (headers[1]?.trim() === 'Header' ||
      headers[1]?.trim() === 'Data' ||
      sampleRows.some(
        (r) =>
          (r[0]?.trim() === 'Trades' ||
            r[0]?.trim() === 'Dividends' ||
            r[0]?.trim() === 'Deposits & Withdrawals') &&
          (r[1]?.trim() === 'Header' || r[1]?.trim() === 'Data')
      ))

  const isIbkrFlat =
    hasAny(['Asset Category', 'DataDiscriminator', 'T. Price', 'Comm/Fee', 'FXRateToBase']) &&
    hasAny(['Symbol', 'Date/Time', 'Proceeds', 'Quantity'])

  if (isIbkrMultiSection || isIbkrFlat) {
    return {
      presetId: 'ibkr_activity',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchIbkr')
    }
  }

  // 2. OKX Spot
  const isOkx =
    hasAny(['instId', 'billId', 'ordId', 'subType', 'fillPx', 'fillSz', 'feeCcy']) ||
    (hasAny(['交易品种', '产品类型']) && hasAny(['手续费币种', '订单ID', '账单ID']))
  if (isOkx) {
    return {
      presetId: 'okx_spot',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchOkx')
    }
  }

  // 3. Binance Spot (Trade History or Account Statement)
  const isBinanceTrade =
    hasAny(['Date(UTC)']) && hasAny(['Pair', 'Market']) && hasAny(['Executed', 'Amount', 'Total'])
  const isBinanceStatement =
    hasAny(['UTC_Time']) && hasAny(['Operation']) && hasAny(['Coin']) && hasAny(['Change'])
  const isBinanceCn =
    hasAny(['交易对']) && hasAny(['成交额']) && hasAny(['手续费币种', '手续费']) && hasAny(['方向'])
  if (isBinanceTrade || isBinanceStatement || isBinanceCn) {
    return {
      presetId: 'binance_spot',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchBinance')
    }
  }

  // 4. Tiantian Fund (checked before Alipay Fund for Tiantian-specific unit headers & channel)
  const isTiantianFund =
    hasAny(['基金代码']) &&
    hasAny([
      '交易渠道',
      '确认金额(元)',
      '确认份额(份)',
      '手续费(元)',
      '申请金额(元)',
      '订单状态',
      '净值日期'
    ])
  if (isTiantianFund) {
    return {
      presetId: 'tiantian_fund',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchTiantianFund',
        '匹配天天基金交易确认/定投字段',
        'Matched Tiantian Fund confirmation/DCA columns'
      )
    }
  }

  // 5. Alipay Fund & Alipay Wealth (蚂蚁财富 / 余额宝 / 理财)
  const isAlipayFund =
    hasAny(['基金代码', '产品代码', '理财代码']) &&
    hasAny([
      '确认份额',
      '确认净值',
      '申请金额',
      '确认金额',
      '理财金额',
      '交易状态',
      '确认状态',
      '分红方式',
      '基金名称',
      '产品名称',
      '支付宝交易号'
    ])
  if (isAlipayFund) {
    return {
      presetId: 'alipay_fund',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchFund')
    }
  }

  // 6. Tiger Brokers (checked before Futu for Tiger-specific SEC/Clearing/Sec Type columns)
  const isTigerBrokers =
    (hasAny([
      'SEC费',
      'SEC Fee',
      '清算费',
      'Clearing Fee',
      '交易类别',
      'Sec Type',
      '结算币种'
    ]) &&
      hasAny(['标的', 'Symbol', '代码', '股票代码'])) ||
    (hasAny(['Trade Time', '成交时间']) &&
      hasAny(['Action', '交易方向']) &&
      hasAny(['Avg Price', '成交均价']) &&
      hasAny(['Platform Fee', '平台费']) &&
      hasAny(['Symbol', '标的']))
  if (isTigerBrokers) {
    return {
      presetId: 'tiger_brokers',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchTiger',
        '匹配老虎证券 (Tiger Trade) 成交字段',
        'Matched Tiger Brokers (Tiger Trade) execution columns'
      )
    }
  }

  // 7. Futu CN / Moomoo (CN & EN exports)
  const isFutu =
    hasAny([
      '平台使用费',
      '交收费',
      '交易系统使用费',
      '合计费用',
      'Platform Fee',
      'Settlement Fee',
      'Trading System Usage Fee'
    ]) ||
    (hasAny(['方向', '买卖方向', 'Side', 'Direction']) &&
      hasAny(['市场', '交易市场', 'Market']) &&
      hasAny(['代码', '股票代码', 'Code', 'Symbol']))
  if (isFutu) {
    return {
      presetId: 'futu_cn',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchFutu')
    }
  }

  // 8. Eastmoney Securities (东方财富交割单)
  const isEastmoney =
    hasAny(['证券代码']) &&
    (hasAny(['资金发生数', '席位代码']) ||
      (hasAny(['股东代码']) &&
        hasAny(['买卖标志', '业务名称']) &&
        hasAny(['成交日期', '发生日期'])))
  if (isEastmoney) {
    return {
      presetId: 'eastmoney_cn',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchEastmoney',
        '匹配东方财富证券交割单/资金流水字段',
        'Matched Eastmoney Securities delivery slip columns'
      )
    }
  }

  // 9. Tonghuashun 10jqka (同花顺)
  const isTonghuashun =
    hasAny(['证券代码']) &&
    ((hasAny(['股东账户', '交易所名称', '资金账号']) &&
      hasAny(['操作', '买卖标志', '业务名称'])) ||
      (hasAny(['成交均价']) && hasAny(['操作']) && hasAny(['过户费', '印花税'])))
  if (isTonghuashun) {
    return {
      presetId: 'tonghuashun_cn',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchTonghuashun',
        '匹配同花顺 (10jqka) 历史成交/交割单字段',
        'Matched Tonghuashun (10jqka) trade history columns'
      )
    }
  }

  // 10. Generic CN Broker GB18030 slip
  const isCnBroker =
    hasAny(['发生日期', '成交日期']) &&
    hasAny(['证券代码']) &&
    hasAny(['业务名称', '买卖标志', '操作']) &&
    hasAny(['过户费', '合同编号', '印花税', '发生金额'])
  if (isCnBroker) {
    return {
      presetId: 'cn_broker_gb',
      confidence: 'high',
      reason: tShared(getAppLocale(), 'ledger:matchChina')
    }
  }

  return {
    presetId: 'generic',
    confidence: 'low',
    reason: tShared(getAppLocale(), 'ledger:matchGeneric')
  }
}

// ---------------------------------------------------------------------------
// 4. Preset Column & Row Normalization
// ---------------------------------------------------------------------------

export interface PresetNormalizedRow {
  rowIndex: number
  rawRow: string[]
  eventDate: string
  eventType: LedgerEventType
  rawEventType: string
  symbol: string
  quantityScaled: number
  unitPriceScaled: number
  grossAmountMinor: number
  feeMinor: number
  taxMinor: number
  currency: CurrencyCode
  externalTxId: string | null
  note: string | null
  counterparty: string | null
  explicitTxFxRateMicros: number | null
  institutionCode: string
  externalAccountRef: string
}

export interface PresetRejectedRow {
  rowIndex: number
  rawRow: string[]
  error: string
  errorCode: string
  errorField: string
  fxStatus?: CsvRowFxStatus
  unsupportedReason?: string | null
}

export interface PresetNormalizationOptions {
  targetAccountId: string
  defaultCurrency?: CurrencyCode
  institutionCode?: string
  externalAccountRef?: string
}

export interface PresetNormalizationResult {
  presetId: ImportPresetId
  headers: string[]
  normalizedRows: PresetNormalizedRow[]
  rejectedRows: PresetRejectedRow[]
  warnings: string[]
}

function findCol(headers: ReadonlyArray<string>, aliases: ReadonlyArray<string>): number {
  const normAliases = aliases.map(normalizeHeaderKey)
  for (let i = 0; i < headers.length; i++) {
    const h = normalizeHeaderKey(headers[i])
    if (normAliases.includes(h)) {
      return i
    }
  }
  return -1
}

function cell(row: ReadonlyArray<string>, col: number): string {
  if (col < 0 || col >= row.length) return ''
  return row[col].trim()
}

function parseNumberWithOptionalUnit(raw: string): { numStr: string; unit: string | null } | null {
  const cleaned = raw.trim().replace(/,/g, '').replace(/^[¥$€£₩]/, '').trim()
  if (cleaned.length === 0 || cleaned === '--' || cleaned === '-') return null
  const match = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-z]{2,12})?$/.exec(cleaned)
  if (!match) return null
  return {
    numStr: match[1],
    unit: match[2] ? match[2].toUpperCase() : null
  }
}

function splitCryptoPair(rawPair: string): {
  base: string
  quote: string
  isDerivativePair: boolean
} | null {
  const cleaned = rawPair.trim().toUpperCase()
  if (cleaned.length === 0) return null

  // Delimited pairs: BTC-USD, BTC/USDT, BTC-USDT-SWAP, BTC-USD-261225
  if (cleaned.includes('-') || cleaned.includes('/') || cleaned.includes('_')) {
    const parts = cleaned.split(/[-/_]/).filter((p) => p.length > 0)
    if (parts.length < 2) return null
    const isDerivativePair =
      parts.length >= 3 ||
      parts.some(
        (p) =>
          p === 'SWAP' ||
          p === 'PERP' ||
          p === 'FUTURES' ||
          p === 'OPTION' ||
          p === 'C' ||
          p === 'P' ||
          /^\d{6}$/.test(p)
      )
    return { base: parts[0], quote: parts[1], isDerivativePair }
  }

  // Concatenated pairs: BTCUSDT, BTCUSD, ETHUSDC, ETHBTC, BTCUSD_PERP
  if (cleaned.includes('PERP') || cleaned.includes('SWAP')) {
    return { base: cleaned, quote: '', isDerivativePair: true }
  }

  for (const suffix of KNOWN_QUOTE_SUFFIXES_ORDERED) {
    if (cleaned.endsWith(suffix) && cleaned.length > suffix.length) {
      return {
        base: cleaned.slice(0, cleaned.length - suffix.length),
        quote: suffix,
        isDerivativePair: false
      }
    }
  }
  return null
}

function sumMinorCells(
  row: ReadonlyArray<string>,
  cols: ReadonlyArray<number>,
  currency: CurrencyCode
): { ok: true; totalMinor: number; hasAny: boolean } | { ok: false } {
  let total = 0n
  let hasAny = false
  for (const col of cols) {
    if (col < 0) continue
    const raw = cell(row, col)
    if (raw.length === 0 || raw === '--') continue
    const parsed = parseNumberWithOptionalUnit(raw)
    if (!parsed) return { ok: false }
    try {
      const m = Math.abs(toMinorUnits(parsed.numStr, currency))
      total += BigInt(m)
      hasAny = true
    } catch {
      return { ok: false }
    }
  }
  return { ok: true, totalMinor: Number(total), hasAny }
}

function normalizeFutuSymbol(rawSymbol: string, rawMarket: string, currency: CurrencyCode): string {
  const s = rawSymbol.trim().toUpperCase()
  const m = rawMarket.trim().toUpperCase()

  let core = s
  let isHk = m.includes('HK') || m.includes('港') || currency === 'HKD'
  if (s.startsWith('HK.')) {
    core = s.slice(3)
    isHk = true
  } else if (s.startsWith('US.')) {
    core = s.slice(3)
    isHk = false
  } else if (s.startsWith('JP.') || s.startsWith('JP:')) {
    core = s.slice(3)
    isHk = false
  } else if (s.startsWith('KR.') || s.startsWith('KR:')) {
    core = s.slice(3)
    isHk = false
  } else if (s.startsWith('SH.') || s.startsWith('SZ.') || s.startsWith('BJ.')) {
    core = s.slice(3)
    isHk = false
  } else if (s.endsWith('.HK')) {
    core = s.slice(0, -3)
    isHk = true
  } else if (s.endsWith('.US')) {
    core = s.slice(0, -3)
    isHk = false
  } else if (s.endsWith('.T')) {
    core = s.slice(0, -2)
    isHk = false
  } else if (s.endsWith('.SH') || s.endsWith('.SZ') || s.endsWith('.SS')) {
    core = s.slice(0, -3)
    isHk = false
  }

  if (isHk && /^\d{1,5}$/.test(core)) {
    return core.padStart(5, '0')
  }
  return core
}

function normalizeCnBrokerSymbol(rawSymbol: string): string {
  const s = rawSymbol.trim().toUpperCase()
  const prefixMatch = /^(?:SH|SZ|BJ)\.?(\d{6})$/.exec(s)
  if (prefixMatch) return prefixMatch[1]
  const suffixMatch = /^(\d{6})\.(?:SH|SZ|SS|BJ)$/.exec(s)
  if (suffixMatch) return suffixMatch[1]
  return s
}

function normalizeAlipayFundSymbol(rawSymbol: string): string {
  const s = rawSymbol.trim().toUpperCase().replace(/^OF\./, '').replace(/\.OF$/, '')
  if (/^\d{1,6}$/.test(s)) {
    return s.padStart(6, '0')
  }
  return s
}

function containsAnyKeyword(haystack: string, keywords: ReadonlyArray<string>): boolean {
  const lower = haystack.toLowerCase()
  return keywords.some((k) => lower.includes(k.toLowerCase()))
}

const SYMBOL_OPTIONAL_SET = new Set<LedgerEventType>([
  'DEPOSIT',
  'WITHDRAW',
  'REPAYMENT',
  'FEE',
  'TRANSFER_INTERNAL',
  'TRANSFER_EXTERNAL'
])

function normalizeFutuRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['成交时间', '交易时间', '交收日期', '日期', 'Date', 'Fill Time', 'Trade Time'])
  const typeCol = findCol(headers, ['方向', '买卖方向', '操作', '业务类型', '类型', 'Side', 'Direction', 'Action'])
  const marketCol = findCol(headers, ['市场', '交易市场', 'Market'])
  const assetTypeCol = findCol(headers, ['资产类别', '品种', '产品类型', '证券类型', 'Asset Category', 'Sec Type'])
  const symbolCol = findCol(headers, ['代码', '股票代码', '标的代码', 'Code', 'Symbol'])
  const nameCol = findCol(headers, ['名称', '股票名称', '标的名称', 'Name'])
  const qtyCol = findCol(headers, ['成交数量', '数量', 'Fill Qty', 'Quantity', 'Qty'])
  const priceCol = findCol(headers, ['成交价格', '成交均价', '价格', 'Fill Price', 'Avg Price', 'Price'])
  const grossCol = findCol(headers, ['成交金额', '发生金额', '金额', 'Fill Amount', 'Amount', 'Total'])
  const currencyCol = findCol(headers, ['币种', '货币', 'Currency'])
  const commCol = findCol(headers, ['佣金', 'Commission'])
  const platformFeeCol = findCol(headers, ['平台使用费', '平台费', 'Platform Fee'])
  const settlementFeeCol = findCol(headers, [
    '交收费',
    '结算费',
    '交易系统使用费',
    '交易征费',
    '手续费',
    'Settlement Fee',
    'Trading System Usage Fee',
    'SFC Transaction Levy',
    'SEC Fee',
    'Fee'
  ])
  const totalFeeCol = findCol(headers, ['合计费用', '总费用', 'Total Fee'])
  const stampDutyCol = findCol(headers, ['印花税', 'Stamp Duty'])
  const dividendTaxCol = findCol(headers, ['股息税', '预扣税', '税费', 'Tax', 'Withholding Tax'])
  const txIdCol = findCol(headers, ['订单号', '成交编号', '流水号', 'Order ID', 'Order No'])
  const noteCol = findCol(headers, ['备注', '说明', 'Note', 'Remark'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.futu_cn.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const rawDate = cell(rawRow, dateCol)
    const eventDate = normalizeCsvDate(rawDate)
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const rawAssetType = cell(rawRow, assetTypeCol)
    const rawType = cell(rawRow, typeCol)
    const rawName = cell(rawRow, nameCol)
    if (
      containsAnyKeyword(`${rawAssetType} ${rawType} ${rawName}`, [
        '期权',
        '窝轮',
        '牛熊证',
        '期货',
        'OPTION',
        'WARRANT',
        'FUTURE'
      ])
    ) {
      const reason = tShared(getAppLocale(), 'ledger:futuUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'assetType',
        unsupportedReason: reason
      })
      continue
    }

    const eventType = normalizeCsvEventType(rawType)
    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const rawMarket = cell(rawRow, marketCol)
    const rawCur = cell(rawRow, currencyCol)
    let currency: CurrencyCode
    if (rawCur.length > 0) {
      const classified = classifyCurrencyToken(rawCur)
      if (classified.kind !== 'fiat') {
        const reason = tShared(getAppLocale(), 'ledger:csvCurrency')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_CURRENCY',
          errorField: 'currency',
          fxStatus: 'unsupported_currency',
          unsupportedReason: reason
        })
        continue
      }
      currency = classified.currency
    } else if (containsAnyKeyword(rawMarket, ['美股', 'US'])) {
      currency = 'USD'
    } else if (containsAnyKeyword(rawMarket, ['港股', 'HK'])) {
      currency = 'HKD'
    } else if (containsAnyKeyword(rawMarket, ['A股', '沪', '深', 'CN', 'SH', 'SZ'])) {
      currency = 'CNY'
    } else {
      currency = options.defaultCurrency ?? IMPORT_PRESETS.futu_cn.defaultCurrency
    }

    const symbol = normalizeFutuSymbol(cell(rawRow, symbolCol), rawMarket, currency)
    if (symbol.length === 0 && !SYMBOL_OPTIONAL_SET.has(eventType)) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      continue
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const grossParsed = parseNumberWithOptionalUnit(cell(rawRow, grossCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (qtyParsed) quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      if (grossParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(grossParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValues'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    const componentFees = sumMinorCells(rawRow, [commCol, platformFeeCol, settlementFeeCol], currency)
    if (!componentFees.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvFee'),
        errorCode: 'INVALID_FEE',
        errorField: 'fee'
      })
      continue
    }

    const taxResult = sumMinorCells(rawRow, [stampDutyCol, dividendTaxCol], currency)
    if (!taxResult.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvTax'),
        errorCode: 'INVALID_TAX',
        errorField: 'tax'
      })
      continue
    }

    let feeMinor = componentFees.totalMinor
    const taxMinor = taxResult.totalMinor
    if (!componentFees.hasAny && totalFeeCol >= 0) {
      const totalRes = sumMinorCells(rawRow, [totalFeeCol], currency)
      if (!totalRes.ok) {
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: tShared(getAppLocale(), 'ledger:csvFee'),
          errorCode: 'INVALID_FEE',
          errorField: 'fee'
        })
        continue
      }
      // If totalFee includes tax already separated, subtract tax without going negative
      feeMinor = Math.max(0, totalRes.totalMinor - taxMinor)
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteParts = [cell(rawRow, noteCol), rawName].filter((v) => v.length > 0)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteParts.length > 0 ? noteParts.join(' · ') : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId: 'futu_cn',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeTigerRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['成交时间', '交易时间', '成交日期', '日期', 'Trade Time', 'Date/Time', 'Date'])
  const typeCol = findCol(headers, ['交易方向', '方向', '买卖方向', '操作', 'Action', 'Side', 'Direction'])
  const marketCol = findCol(headers, ['交易市场', '市场', 'Market'])
  const assetTypeCol = findCol(headers, ['交易类别', '证券类型', '资产类别', '品种', 'Sec Type', 'Asset Category'])
  const symbolCol = findCol(headers, ['标的', '代码', '股票代码', '标的代码', 'Symbol', 'Code'])
  const nameCol = findCol(headers, ['名称', '标的名称', '股票名称', 'Name'])
  const qtyCol = findCol(headers, ['成交数量', '数量', 'Quantity', 'Qty'])
  const priceCol = findCol(headers, ['成交均价', '成交价格', '价格', 'Avg Price', 'Price'])
  const grossCol = findCol(headers, ['成交金额', '交易金额', '发生金额', '金额', 'Amount', 'Proceeds', 'Total'])
  const currencyCol = findCol(headers, ['结算币种', '币种', '货币', 'Currency'])
  const commCol = findCol(headers, ['佣金', 'Commission'])
  const platformFeeCol = findCol(headers, ['平台费', '平台使用费', 'Platform Fee'])
  const secFeeCol = findCol(headers, ['SEC费', 'SEC Fee', '监管费', 'Regulatory Fee'])
  const clearingFeeCol = findCol(headers, ['清算费', '交收费', '交易所费', 'Clearing Fee', 'Exchange Fee', 'Settlement Fee'])
  const otherFeeCol = findCol(headers, ['其他费用', '手续费', 'Other Fee', 'Fee'])
  const stampDutyCol = findCol(headers, ['印花税', 'Stamp Duty'])
  const dividendTaxCol = findCol(headers, ['股息税', '预扣税', '税费', 'Withholding Tax', 'Tax'])
  const txIdCol = findCol(headers, ['订单编号', '订单号', '成交编号', 'Order ID', 'Trade ID'])
  const noteCol = findCol(headers, ['备注', '说明', 'Note', 'Description'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.tiger_brokers.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const rawAssetType = cell(rawRow, assetTypeCol)
    const rawType = cell(rawRow, typeCol)
    const rawName = cell(rawRow, nameCol)
    if (
      containsAnyKeyword(`${rawAssetType} ${rawType} ${rawName}`, [
        'OPT',
        'OPTION',
        'FUT',
        'FUTURE',
        'WAR',
        'WARRANT',
        '期权',
        '期货',
        '窝轮',
        '牛熊证'
      ])
    ) {
      const reason = tShared(getAppLocale(), 'ledger:futuUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'assetType',
        unsupportedReason: reason
      })
      continue
    }

    const eventType = normalizeCsvEventType(rawType)
    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const rawMarket = cell(rawRow, marketCol)
    const rawCur = cell(rawRow, currencyCol)
    let currency: CurrencyCode
    if (rawCur.length > 0) {
      const classified = classifyCurrencyToken(rawCur)
      if (classified.kind !== 'fiat') {
        const reason = tShared(getAppLocale(), 'ledger:csvCurrency')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_CURRENCY',
          errorField: 'currency',
          fxStatus: 'unsupported_currency',
          unsupportedReason: reason
        })
        continue
      }
      currency = classified.currency
    } else if (containsAnyKeyword(rawMarket, ['美股', 'US'])) {
      currency = 'USD'
    } else if (containsAnyKeyword(rawMarket, ['港股', 'HK'])) {
      currency = 'HKD'
    } else if (containsAnyKeyword(rawMarket, ['新加坡', 'SG'])) {
      currency = 'SGD'
    } else if (containsAnyKeyword(rawMarket, ['A股', 'CN', 'SH', 'SZ'])) {
      currency = 'CNY'
    } else {
      currency = options.defaultCurrency ?? IMPORT_PRESETS.tiger_brokers.defaultCurrency
    }

    const symbol = normalizeFutuSymbol(cell(rawRow, symbolCol), rawMarket, currency)
    if (symbol.length === 0 && !SYMBOL_OPTIONAL_SET.has(eventType)) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      continue
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const grossParsed = parseNumberWithOptionalUnit(cell(rawRow, grossCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (qtyParsed) quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      if (grossParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(grossParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValues'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    const feeRes = sumMinorCells(
      rawRow,
      [commCol, platformFeeCol, secFeeCol, clearingFeeCol, otherFeeCol],
      currency
    )
    if (!feeRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvFee'),
        errorCode: 'INVALID_FEE',
        errorField: 'fee'
      })
      continue
    }

    const taxRes = sumMinorCells(rawRow, [stampDutyCol, dividendTaxCol], currency)
    if (!taxRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvTax'),
        errorCode: 'INVALID_TAX',
        errorField: 'tax'
      })
      continue
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteParts = [cell(rawRow, noteCol), rawName].filter((v) => v.length > 0)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor: feeRes.totalMinor,
      taxMinor: taxRes.totalMinor,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteParts.length > 0 ? noteParts.join(' · ') : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId: 'tiger_brokers',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function extractIbkrDividendSymbol(symbolCell: string, descCell: string): string {
  const sym = symbolCell.trim().toUpperCase()
  if (sym.length > 0) return sym
  const match = /^([A-Z0-9.]{1,12})\(/.exec(descCell.trim().toUpperCase())
  return match ? match[1] : ''
}

function normalizeIbkrRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.ibkr_activity.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  const firstHeader = headers[0]?.trim() ?? ''
  const isMultiSection =
    firstHeader === 'Statement' ||
    firstHeader === 'Trades' ||
    firstHeader === 'Dividends' ||
    firstHeader === 'Deposits & Withdrawals' ||
    headers[1]?.trim() === 'Header'

  const allRecords: Array<{ rowIndex: number; row: ReadonlyArray<string> }> = []
  if (isMultiSection) {
    // In multi-section Activity Statements, headers itself is row 0 of section data (e.g. Statement,Header,...)
    allRecords.push({ rowIndex: -1, row: headers })
    for (let i = 0; i < rows.length; i++) {
      allRecords.push({ rowIndex: i, row: rows[i] })
    }
  }

  const processTradeRecord = (
    rowIndex: number,
    rawRow: string[],
    cols: ReadonlyArray<string>
  ): void => {
    const assetCatCol = findCol(cols, ['Asset Category', 'AssetClass'])
    const currencyCol = findCol(cols, ['Currency'])
    const symbolCol = findCol(cols, ['Symbol'])
    const dateCol = findCol(cols, ['Date/Time', 'TradeDate', 'Date'])
    const qtyCol = findCol(cols, ['Quantity'])
    const priceCol = findCol(cols, ['T. Price', 'TradePrice', 'Price'])
    const proceedsCol = findCol(cols, ['Proceeds', 'NetCash'])
    const feeCol = findCol(cols, ['Comm/Fee', 'IBCommission', 'Comm in Base', 'Fee'])
    const fxCol = findCol(cols, ['FXRateToBase', 'FX Rate'])
    const sideCol = findCol(cols, ['Buy/Sell', 'Side', 'Code'])
    const txIdCol = findCol(cols, ['TradeID', 'IBExecID', 'OrderID'])
    const descCol = findCol(cols, ['Description', 'Notes/Codes'])

    const rawAssetCat = cell(rawRow, assetCatCol)
    if (
      containsAnyKeyword(rawAssetCat, [
        'option',
        'opt',
        'future',
        'fut',
        'fop',
        'warrant',
        'cfd',
        'forex'
      ])
    ) {
      const reason = tShared(getAppLocale(), 'ledger:ibkrUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'assetCategory',
        unsupportedReason: reason
      })
      return
    }

    const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      return
    }

    const rawCur = cell(rawRow, currencyCol)
    const classifiedCur = classifyCurrencyToken(rawCur)
    let currency: CurrencyCode
    if (classifiedCur.kind === 'fiat') {
      currency = classifiedCur.currency
    } else if (classifiedCur.kind === 'empty') {
      currency = options.defaultCurrency ?? 'USD'
    } else {
      const reason = tShared(getAppLocale(), 'ledger:ibkrCurrency')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      return
    }

    const symbol = cell(rawRow, symbolCol).toUpperCase()
    if (symbol.length === 0) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      return
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const proceedsParsed = parseNumberWithOptionalUnit(cell(rawRow, proceedsCol))
    if (!qtyParsed) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvQuantity'),
        errorCode: 'INVALID_QUANTITY',
        errorField: 'quantity'
      })
      return
    }

    let signedQtyScaled: number
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      signedQtyScaled = toScaledQty(qtyParsed.numStr)
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      if (proceedsParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(proceedsParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(Math.abs(signedQtyScaled), unitPriceScaled, currency)
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValues'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      return
    }

    const rawSide = cell(rawRow, sideCol)
    let eventType: LedgerEventType
    if (rawSide.toUpperCase() === 'BUY' || rawSide.toUpperCase() === 'BOT') {
      eventType = 'BUY'
    } else if (rawSide.toUpperCase() === 'SELL' || rawSide.toUpperCase() === 'SLD') {
      eventType = 'SELL'
    } else {
      eventType = signedQtyScaled < 0 ? 'SELL' : 'BUY'
    }

    const feeRes = sumMinorCells(rawRow, [feeCol], currency)
    if (!feeRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvFee'),
        errorCode: 'INVALID_FEE',
        errorField: 'fee'
      })
      return
    }

    let explicitTxFxRateMicros: number | null = null
    const rawFx = cell(rawRow, fxCol)
    if (rawFx.length > 0 && rawFx !== '--') {
      const fxParsed = parseNumberWithOptionalUnit(rawFx)
      if (fxParsed) {
        try {
          const micros = toFxMicros(fxParsed.numStr)
          if (micros > 0) explicitTxFxRateMicros = micros
        } catch {
          // Ignore malformed optional FX; downstream FX resolution will flag if missing
        }
      }
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteRaw = cell(rawRow, descCol)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawSide || (signedQtyScaled < 0 ? 'SELL' : 'BUY'),
      symbol,
      quantityScaled: Math.abs(signedQtyScaled),
      unitPriceScaled,
      grossAmountMinor,
      feeMinor: feeRes.totalMinor,
      taxMinor: 0,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteRaw.length > 0 ? noteRaw : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros,
      institutionCode,
      externalAccountRef
    })
  }

  if (isMultiSection) {
    const sectionHeaders = new Map<string, string[]>()
    let skippedNonTradeSections = 0

    for (const rec of allRecords) {
      const section = rec.row[0]?.trim() ?? ''
      const discriminator = rec.row[1]?.trim() ?? ''
      if (discriminator === 'Header') {
        sectionHeaders.set(section, rec.row.slice(2).map((h) => h.trim()))
        continue
      }
      if (discriminator !== 'Data') {
        continue
      }

      const cols = sectionHeaders.get(section)
      if (!cols) continue
      const payloadCells = rec.row.slice(2)
      const rawRow = [...rec.row]

      if (section === 'Trades') {
        // IBKR Trades DataDiscriminator column: skip SubTotal / Total rows
        const discCol = findCol(cols, ['DataDiscriminator'])
        const dataDisc = cell(payloadCells, discCol)
        if (dataDisc && dataDisc !== 'Order' && dataDisc !== 'Trade' && dataDisc !== 'TradeCancel') {
          continue
        }
        processTradeRecord(rec.rowIndex, payloadCells.map((c) => c), cols)
        // Fix rawRow on last pushed normalized/rejected entry to preserve original row
        if (normalizedRows.length > 0 && normalizedRows[normalizedRows.length - 1].rowIndex === rec.rowIndex) {
          normalizedRows[normalizedRows.length - 1].rawRow = rawRow
        } else if (rejectedRows.length > 0 && rejectedRows[rejectedRows.length - 1].rowIndex === rec.rowIndex) {
          rejectedRows[rejectedRows.length - 1].rawRow = rawRow
        }
      } else if (section === 'Dividends' || section === 'Withholding Tax') {
        const curCol = findCol(cols, ['Currency'])
        const dateCol = findCol(cols, ['Date'])
        const descCol = findCol(cols, ['Description'])
        const amtCol = findCol(cols, ['Amount'])
        const symCol = findCol(cols, ['Symbol'])
        const fxCol = findCol(cols, ['FXRateToBase'])

        const rawCur = cell(payloadCells, curCol)
        if (rawCur.toLowerCase().startsWith('total')) continue
        const eventDate = normalizeCsvDate(cell(payloadCells, dateCol))
        if (!eventDate) continue
        const classified = classifyCurrencyToken(rawCur)
        if (classified.kind !== 'fiat') {
          const reason = tShared(getAppLocale(), 'ledger:ibkrCurrency')
          rejectedRows.push({
            rowIndex: rec.rowIndex,
            rawRow,
            error: reason,
            errorCode: 'UNSUPPORTED_CURRENCY',
            errorField: 'currency',
            fxStatus: 'unsupported_currency',
            unsupportedReason: reason
          })
          continue
        }
        const amtParsed = parseNumberWithOptionalUnit(cell(payloadCells, amtCol))
        if (!amtParsed) continue
        const amountMinor = Math.abs(toMinorUnits(amtParsed.numStr, classified.currency))
        const desc = cell(payloadCells, descCol)
        const symbol = extractIbkrDividendSymbol(cell(payloadCells, symCol), desc)
        let explicitTxFxRateMicros: number | null = null
        const rawFx = cell(payloadCells, fxCol)
        if (rawFx.length > 0) {
          const fxParsed = parseNumberWithOptionalUnit(rawFx)
          if (fxParsed) {
            try {
              const m = toFxMicros(fxParsed.numStr)
              if (m > 0) explicitTxFxRateMicros = m
            } catch {
              // ignore
            }
          }
        }
        const isTax = section === 'Withholding Tax'
        normalizedRows.push({
          rowIndex: rec.rowIndex,
          rawRow,
          eventDate,
          eventType: isTax ? 'FEE' : 'DIVIDEND',
          rawEventType: section,
          symbol,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: isTax ? 0 : amountMinor,
          feeMinor: 0,
          taxMinor: isTax ? amountMinor : 0,
          currency: classified.currency,
          externalTxId: null,
          note: desc || section,
          counterparty: institutionCode,
          explicitTxFxRateMicros,
          institutionCode,
          externalAccountRef
        })
      } else if (section === 'Deposits & Withdrawals') {
        const curCol = findCol(cols, ['Currency'])
        const dateCol = findCol(cols, ['Settle Date', 'Date'])
        const descCol = findCol(cols, ['Description'])
        const amtCol = findCol(cols, ['Amount'])
        const rawCur = cell(payloadCells, curCol)
        if (rawCur.toLowerCase().startsWith('total')) continue
        const eventDate = normalizeCsvDate(cell(payloadCells, dateCol))
        if (!eventDate) continue
        const classified = classifyCurrencyToken(rawCur)
        if (classified.kind !== 'fiat') continue
        const amtParsed = parseNumberWithOptionalUnit(cell(payloadCells, amtCol))
        if (!amtParsed) continue
        const signedMinor = toMinorUnits(amtParsed.numStr, classified.currency)
        const desc = cell(payloadCells, descCol)
        normalizedRows.push({
          rowIndex: rec.rowIndex,
          rawRow,
          eventDate,
          eventType: signedMinor >= 0 ? 'DEPOSIT' : 'WITHDRAW',
          rawEventType: signedMinor >= 0 ? 'Deposit' : 'Withdrawal',
          symbol: '',
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: Math.abs(signedMinor),
          feeMinor: 0,
          taxMinor: 0,
          currency: classified.currency,
          externalTxId: null,
          note: desc || section,
          counterparty: institutionCode,
          explicitTxFxRateMicros: null,
          institutionCode,
          externalAccountRef
        })
      } else {
        skippedNonTradeSections += 1
      }
    }

    if (skippedNonTradeSections > 0) {
      warnings.push(tShared(getAppLocale(), 'ledger:ibkrSkipped'))
    }
  } else {
    // Flat IBKR Trades table
    for (let i = 0; i < rows.length; i++) {
      const rawRow = [...rows[i]]
      processTradeRecord(i, rawRow, headers)
    }
  }

  return {
    presetId: 'ibkr_activity',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeCnBrokerRowsWithPreset(
  presetId: 'cn_broker_gb' | 'eastmoney_cn' | 'tonghuashun_cn',
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['发生日期', '成交日期', '交收日期', '委托日期', '日期'])
  const symbolCol = findCol(headers, ['证券代码', '股票代码', '代码'])
  const nameCol = findCol(headers, ['证券名称', '股票名称', '名称'])
  const typeCol = findCol(headers, ['业务名称', '买卖标志', '操作', '交易类型'])
  const priceCol = findCol(headers, ['成交价格', '成交均价', '价格'])
  const qtyCol = findCol(headers, ['成交数量', '发生数量', '数量'])
  const grossCol = findCol(headers, ['成交金额', '发生金额', '资金发生数', '清算金额', '金额'])
  const commCol = findCol(headers, ['佣金', '净佣金', '手续费'])
  const transferFeeCol = findCol(headers, ['过户费'])
  const otherFeeCol = findCol(headers, ['其他费', '经手费', '证管费', '规费'])
  const stampDutyCol = findCol(headers, ['印花税'])
  const divTaxCol = findCol(headers, ['红利税', '股息税', '税费'])
  const currencyCol = findCol(headers, ['币种', '货币'])
  const txIdCol = findCol(headers, ['合同编号', '成交编号', '流水号', '委托编号'])
  const noteCol = findCol(headers, ['备注', '摘要', '说明'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS[presetId].defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const rawType = cell(rawRow, typeCol)
    if (containsAnyKeyword(rawType, ['融券', '期权', '期货', '两融强平'])) {
      const reason = tShared(getAppLocale(), 'ledger:chinaUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'eventType',
        unsupportedReason: reason
      })
      continue
    }

    const eventType = normalizeCsvEventType(rawType)
    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const rawCur = cell(rawRow, currencyCol)
    const classifiedCur = classifyCurrencyToken(rawCur)
    let currency: CurrencyCode
    if (classifiedCur.kind === 'fiat') {
      currency = classifiedCur.currency
    } else if (classifiedCur.kind === 'empty') {
      currency = options.defaultCurrency ?? 'CNY'
    } else {
      const reason = tShared(getAppLocale(), 'ledger:csvCurrency')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }

    const symbol = normalizeCnBrokerSymbol(cell(rawRow, symbolCol))
    if (symbol.length === 0 && !SYMBOL_OPTIONAL_SET.has(eventType)) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      continue
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const grossParsed = parseNumberWithOptionalUnit(cell(rawRow, grossCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (qtyParsed) quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      if (grossParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(grossParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValues'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    const feeRes = sumMinorCells(rawRow, [commCol, transferFeeCol, otherFeeCol], currency)
    if (!feeRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvFee'),
        errorCode: 'INVALID_FEE',
        errorField: 'fee'
      })
      continue
    }

    const taxRes = sumMinorCells(rawRow, [stampDutyCol, divTaxCol], currency)
    if (!taxRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvTax'),
        errorCode: 'INVALID_TAX',
        errorField: 'tax'
      })
      continue
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteParts = [cell(rawRow, nameCol), cell(rawRow, noteCol)].filter((v) => v.length > 0)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor: feeRes.totalMinor,
      taxMinor: taxRes.totalMinor,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteParts.length > 0 ? noteParts.join(' · ') : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId,
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeOtcFundRowsWithPreset(
  presetId: 'alipay_fund' | 'tiantian_fund',
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['确认日期', '净值日期'])
  const applyDateCol = findCol(headers, ['交易日期', '申请日期', '交易时间', '日期'])
  const symbolCol = findCol(headers, ['基金代码', '产品代码', '理财代码', '代码'])
  const nameCol = findCol(headers, ['基金名称', '产品名称', '理财产品', '名称'])
  const typeCol = findCol(headers, ['交易类型', '业务类型', '操作类型', '类型'])
  const statusCol = findCol(headers, ['交易状态', '订单状态', '确认状态', '状态'])
  const amountCol = findCol(headers, ['确认金额(元)', '确认金额', '申请金额(元)', '申请金额', '交易金额', '理财金额', '金额'])
  const applyAmountCol = findCol(headers, ['申请金额(元)', '申请金额', '交易金额', '理财金额', '金额'])
  const sharesCol = findCol(headers, ['确认份额(份)', '确认份额', '成交份额', '份额', '数量'])
  const navCol = findCol(headers, ['确认净值', '单位净值', '份额净值', '净值', '价格'])
  const feeCol = findCol(headers, ['手续费(元)', '手续费', '申购费', '赎回费', '费用'])
  const txIdCol = findCol(headers, ['交易单号', '申请编号', '支付宝交易号', '商户订单号', '订单号', '流水号'])
  const divModeCol = findCol(headers, ['分红方式'])
  const noteCol = findCol(headers, ['备注', '交易渠道', '说明'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS[presetId].defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const currency: CurrencyCode = options.defaultCurrency ?? 'CNY'
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const rawType = cell(rawRow, typeCol)
    const rawStatus = cell(rawRow, statusCol)
    const rawDivMode = cell(rawRow, divModeCol)

    if (containsAnyKeyword(rawStatus, ['失败', '撤单', '取消', '作废'])) {
      const reason = tShared(getAppLocale(), 'ledger:fundCancelled')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'status',
        unsupportedReason: reason
      })
      continue
    }

    const rawDate = cell(rawRow, dateCol) || cell(rawRow, applyDateCol)
    const eventDate = normalizeCsvDate(rawDate)
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const symbol = normalizeAlipayFundSymbol(cell(rawRow, symbolCol))
    if (symbol.length === 0) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      continue
    }

    const sharesParsed = parseNumberWithOptionalUnit(cell(rawRow, sharesCol))
    const navParsed = parseNumberWithOptionalUnit(cell(rawRow, navCol))
    const amtParsed =
      parseNumberWithOptionalUnit(cell(rawRow, amountCol)) ??
      parseNumberWithOptionalUnit(cell(rawRow, applyAmountCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (sharesParsed) quantityScaled = Math.abs(toScaledQty(sharesParsed.numStr))
      if (navParsed) unitPriceScaled = Math.abs(toScaledPrice(navParsed.numStr))
      if (amtParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(amtParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:fundValues'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    // Semantic classification for Alipay / Tiantian OTC Mutual Funds
    let eventType: LedgerEventType | null = null
    if (containsAnyKeyword(rawType, ['红利再投', '份额分红']) || containsAnyKeyword(rawDivMode, ['红利再投'])) {
      eventType = 'DRIP'
    } else if (containsAnyKeyword(rawType, ['现金分红', '分红', '派息', '收益发放'])) {
      eventType = 'DIVIDEND'
    } else if (containsAnyKeyword(rawType, ['赎回', '卖出', '取出'])) {
      eventType = 'SELL'
    } else if (containsAnyKeyword(rawType, ['份额确认', '申购确认', '定投确认'])) {
      eventType = 'FUND_SUBSCRIBE_CONFIRM'
    } else if (containsAnyKeyword(rawType, ['申购扣款', '申购申请', '买入扣款'])) {
      eventType = 'FUND_SUBSCRIBE_PENDING'
    } else if (containsAnyKeyword(rawType, ['申购', '定投', '买入', '认购'])) {
      const isPendingStatus = containsAnyKeyword(rawStatus, ['待确认', '确认中', '在途', '已扣款', '受理'])
      const isConfirmedStatus = containsAnyKeyword(rawStatus, ['已确认', '确认成功', '交易成功'])
      if (isPendingStatus || (!isConfirmedStatus && quantityScaled === 0)) {
        eventType = 'FUND_SUBSCRIBE_PENDING'
      } else if (isConfirmedStatus && quantityScaled > 0) {
        eventType = 'FUND_SUBSCRIBE_CONFIRM'
      } else if (quantityScaled > 0 && unitPriceScaled > 0) {
        eventType = 'FUND_SUBSCRIBE_CONFIRM'
      } else {
        eventType = 'FUND_SUBSCRIBE_PENDING'
      }
    } else {
      eventType = normalizeCsvEventType(rawType)
    }

    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const feeRes = sumMinorCells(rawRow, [feeCol], currency)
    if (!feeRes.ok) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvFee'),
        errorCode: 'INVALID_FEE',
        errorField: 'fee'
      })
      continue
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteParts = [cell(rawRow, nameCol), rawStatus, cell(rawRow, noteCol)].filter((v) => v.length > 0)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor: feeRes.totalMinor,
      taxMinor: 0,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteParts.length > 0 ? noteParts.join(' · ') : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId,
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeOkxSpotRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['成交时间', '时间', '日期', 'ts', 'Time', 'Date', 'Timestamp'])
  const instCol = findCol(headers, ['交易品种', '币对', 'instId', 'Instrument', 'Pair'])
  const instTypeCol = findCol(headers, ['产品类型', 'instType', '账单类型', '业务类型', 'Type'])
  const sideCol = findCol(headers, ['方向', '买卖方向', '子类型', 'subType', 'side', 'Side'])
  const priceCol = findCol(headers, ['成交均价', '成交价', '价格', 'fillPx', 'Price'])
  const qtyCol = findCol(headers, ['成交数量', '数量', 'fillSz', 'Size', 'Quantity', 'balChg'])
  const grossCol = findCol(headers, ['成交额', '金额', 'Amount', 'Total'])
  const feeCol = findCol(headers, ['手续费', 'fee', 'Fee'])
  const feeCcyCol = findCol(headers, ['手续费币种', 'feeCcy', 'Fee Currency'])
  const ccyCol = findCol(headers, ['币种', 'ccy', 'Currency'])
  const txIdCol = findCol(headers, ['订单ID', '账单ID', '成交ID', 'ordId', 'billId', 'tradeId'])
  const noteCol = findCol(headers, ['备注', 'Note'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.okx_spot.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const rawInst = cell(rawRow, instCol)
    const rawInstType = cell(rawRow, instTypeCol)
    const rawSide = cell(rawRow, sideCol)

    // 1. Reject perpetuals, futures, options, margin, funding fees
    if (
      containsAnyKeyword(`${rawInst} ${rawInstType} ${rawSide}`, [
        'SWAP',
        'FUTURES',
        'FUTURE',
        'PERP',
        'OPTION',
        'MARGIN',
        'FUNDING',
        '永续',
        '交割',
        '合约',
        '期权',
        '杠杆',
        '资金费'
      ])
    ) {
      const reason = tShared(getAppLocale(), 'ledger:okxUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'instType',
        unsupportedReason: reason
      })
      continue
    }

    const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const pair = splitCryptoPair(rawInst)
    if (pair?.isDerivativePair) {
      const reason = tShared(getAppLocale(), 'ledger:okxUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'symbol',
        unsupportedReason: reason
      })
      continue
    }

    // 2. Strictly validate quote currency — NEVER silently treat USDT/USDC as USD!
    const quoteToken = pair ? pair.quote : cell(rawRow, ccyCol)
    const classifiedQuote = classifyCurrencyToken(quoteToken)
    if (classifiedQuote.kind === 'stablecoin_or_crypto') {
      const reason =
        tShared(getAppLocale(), 'ledger:okxCrypto')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }
    if (classifiedQuote.kind !== 'fiat') {
      const reason = tShared(getAppLocale(), 'ledger:okxCurrency')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }
    const currency = classifiedQuote.currency

    // 3. Determine BUY / SELL / DEPOSIT / WITHDRAW
    let eventType: LedgerEventType | null = null
    if (containsAnyKeyword(rawSide, ['buy', '买入', '买'])) {
      eventType = 'BUY'
    } else if (containsAnyKeyword(rawSide, ['sell', '卖出', '卖'])) {
      eventType = 'SELL'
    } else if (containsAnyKeyword(`${rawInstType} ${rawSide}`, ['deposit', '充值', '入金'])) {
      eventType = 'DEPOSIT'
    } else if (containsAnyKeyword(`${rawInstType} ${rawSide}`, ['withdraw', '提现', '出金'])) {
      eventType = 'WITHDRAW'
    }
    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const symbol = pair ? pair.base : ''
    if (symbol.length === 0 && !SYMBOL_OPTIONAL_SET.has(eventType)) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvSymbol'),
        errorCode: 'MISSING_SYMBOL',
        errorField: 'symbol'
      })
      continue
    }

    // 4. Reject third-currency fee (e.g. feeCcy = OKB / BTC / USDT when quote is USD)
    const rawFeeCell = cell(rawRow, feeCol)
    const parsedFee = parseNumberWithOptionalUnit(rawFeeCell)
    const feeCcyRaw = (cell(rawRow, feeCcyCol) || parsedFee?.unit || '').trim().toUpperCase()
    const feeNonZero = parsedFee !== null && Number.parseFloat(parsedFee.numStr) !== 0
    if (feeNonZero && feeCcyRaw.length > 0 && feeCcyRaw !== currency) {
      const reason = tShared(getAppLocale(), 'ledger:okxFeeCurrency')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_FEE_CURRENCY',
        errorField: 'fee',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const grossParsed = parseNumberWithOptionalUnit(cell(rawRow, grossCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    let feeMinor = 0
    try {
      if (qtyParsed) quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      if (grossParsed) {
        grossAmountMinor = Math.abs(toMinorUnits(grossParsed.numStr, currency))
      } else {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      }
      if (parsedFee) {
        feeMinor = Math.abs(toMinorUnits(parsedFee.numStr, currency))
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValuesFee'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteRaw = cell(rawRow, noteCol)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawSide || rawInstType,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor: 0,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteRaw.length > 0 ? noteRaw : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId: 'okx_spot',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeBinanceSpotRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.binance_spot.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  const isStatementFormat =
    findCol(headers, ['Operation']) >= 0 &&
    findCol(headers, ['Coin']) >= 0 &&
    findCol(headers, ['Change']) >= 0

  if (isStatementFormat) {
    const dateCol = findCol(headers, ['UTC_Time', 'Date(UTC)', 'Time'])
    const accountCol = findCol(headers, ['Account'])
    const opCol = findCol(headers, ['Operation'])
    const coinCol = findCol(headers, ['Coin'])
    const changeCol = findCol(headers, ['Change'])
    const remarkCol = findCol(headers, ['Remark', 'Note'])

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const rawRow = [...rows[rowIndex]]
      const rawAccount = cell(rawRow, accountCol)
      const rawOp = cell(rawRow, opCol)
      const rawCoin = cell(rawRow, coinCol)

      // Reject futures/margin/derivatives
      if (
        containsAnyKeyword(`${rawAccount} ${rawOp}`, [
          'future',
          'usdm',
          'coinm',
          'margin',
          'option',
          'perp',
          'funding',
          '合约',
          '永续',
          '杠杆',
          '期权'
        ])
      ) {
        const reason = tShared(getAppLocale(), 'ledger:binanceUnsupported')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_ASSET',
          errorField: 'account',
          unsupportedReason: reason
        })
        continue
      }

      // Reject single-leg trade / convert / earn / fee entries (incomplete entries)
      if (
        containsAnyKeyword(rawOp, [
          'transaction spend',
          'transaction buy',
          'transaction sold',
          'transaction revenue',
          'transaction fee',
          'small assets',
          'convert',
          'earn',
          'staking',
          'simple earn',
          'launchpool'
        ])
      ) {
        const reason =
          tShared(getAppLocale(), 'ledger:binanceIncomplete')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_INCOMPLETE_ENTRY',
          errorField: 'eventType',
          unsupportedReason: reason
        })
        continue
      }

      const classifiedCoin = classifyCurrencyToken(rawCoin)
      if (classifiedCoin.kind === 'stablecoin_or_crypto') {
        const reason =
          tShared(getAppLocale(), 'ledger:binanceCryptoEntry')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_CURRENCY',
          errorField: 'currency',
          fxStatus: 'unsupported_currency',
          unsupportedReason: reason
        })
        continue
      }
      if (classifiedCoin.kind !== 'fiat') {
        const reason = tShared(getAppLocale(), 'ledger:binanceCurrency')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_CURRENCY',
          errorField: 'currency',
          fxStatus: 'unsupported_currency',
          unsupportedReason: reason
        })
        continue
      }

      const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
      if (!eventDate) {
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: tShared(getAppLocale(), 'ledger:csvDate'),
          errorCode: 'INVALID_DATE',
          errorField: 'eventDate'
        })
        continue
      }

      const changeParsed = parseNumberWithOptionalUnit(cell(rawRow, changeCol))
      if (!changeParsed) {
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: tShared(getAppLocale(), 'ledger:csvAmount'),
          errorCode: 'INVALID_GROSS_AMOUNT',
          errorField: 'grossAmount'
        })
        continue
      }

      const signedMinor = toMinorUnits(changeParsed.numStr, classifiedCoin.currency)
      let eventType: LedgerEventType | null = null
      if (containsAnyKeyword(rawOp, ['deposit', '充值', '入金'])) {
        eventType = 'DEPOSIT'
      } else if (containsAnyKeyword(rawOp, ['withdraw', '提现', '出金'])) {
        eventType = 'WITHDRAW'
      }
      if (!eventType) {
        const reason = tShared(getAppLocale(), 'ledger:binanceOperation')
        rejectedRows.push({
          rowIndex,
          rawRow,
          error: reason,
          errorCode: 'UNSUPPORTED_INCOMPLETE_ENTRY',
          errorField: 'eventType',
          unsupportedReason: reason
        })
        continue
      }

      normalizedRows.push({
        rowIndex,
        rawRow,
        eventDate,
        eventType,
        rawEventType: rawOp,
        symbol: '',
        quantityScaled: 0,
        unitPriceScaled: 0,
        grossAmountMinor: Math.abs(signedMinor),
        feeMinor: 0,
        taxMinor: 0,
        currency: classifiedCoin.currency,
        externalTxId: null,
        note: cell(rawRow, remarkCol) || rawOp,
        counterparty: institutionCode,
        explicitTxFxRateMicros: null,
        institutionCode,
        externalAccountRef
      })
    }

    return {
      presetId: 'binance_spot',
      headers: [...headers],
      normalizedRows,
      rejectedRows,
      warnings
    }
  }

  // Binance Spot Trade History format
  const dateCol = findCol(headers, ['Date(UTC)', '成交时间', '时间', '日期', 'Date'])
  const pairCol = findCol(headers, ['Pair', 'Market', '交易对', '币对', 'Symbol'])
  const typeCol = findCol(headers, ['Side', 'Type', '方向', '买卖方向'])
  const accountCol = findCol(headers, ['Account', 'Product', '产品类型'])
  const priceCol = findCol(headers, ['Price', '价格', '成交均价'])
  const qtyCol = findCol(headers, ['Executed', 'Quantity', '数量', '成交数量'])
  const grossCol = findCol(headers, ['Amount', 'Total', 'Quote Amount', '成交额', '金额'])
  const feeCol = findCol(headers, ['Fee', '手续费'])
  const feeCoinCol = findCol(headers, ['Fee Coin', 'Fee Currency', '手续费币种'])
  const txIdCol = findCol(headers, ['Order No.', 'Order ID', 'Trade ID', '订单号', '成交ID'])
  const noteCol = findCol(headers, ['Note', 'Remark', '备注'])

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const rawRow = [...rows[rowIndex]]
    const rawPair = cell(rawRow, pairCol)
    const rawType = cell(rawRow, typeCol)
    const rawAccount = cell(rawRow, accountCol)

    if (
      containsAnyKeyword(`${rawPair} ${rawType} ${rawAccount}`, [
        'PERP',
        'SWAP',
        'FUTURE',
        'USDM',
        'COINM',
        'MARGIN',
        'OPTION',
        '永续',
        '合约',
        '杠杆',
        '期权'
      ])
    ) {
      const reason = tShared(getAppLocale(), 'ledger:binanceUnsupported')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'symbol',
        unsupportedReason: reason
      })
      continue
    }

    const eventDate = normalizeCsvDate(cell(rawRow, dateCol))
    if (!eventDate) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvDate'),
        errorCode: 'INVALID_DATE',
        errorField: 'eventDate'
      })
      continue
    }

    const pair = splitCryptoPair(rawPair)
    if (!pair || pair.isDerivativePair) {
      const reason = pair?.isDerivativePair
        ? tShared(getAppLocale(), 'ledger:binanceUnsupported')
        : tShared(getAppLocale(), 'ledger:binancePair')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: pair?.isDerivativePair ? 'UNSUPPORTED_ASSET' : 'MISSING_SYMBOL',
        errorField: 'symbol',
        unsupportedReason: reason
      })
      continue
    }

    // Strict fiat-only quote check: NEVER equate USDT/USDC to USD!
    const classifiedQuote = classifyCurrencyToken(pair.quote)
    if (classifiedQuote.kind === 'stablecoin_or_crypto') {
      const reason =
        tShared(getAppLocale(), 'ledger:binanceCrypto')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }
    if (classifiedQuote.kind !== 'fiat') {
      const reason = tShared(getAppLocale(), 'ledger:binanceQuote')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_CURRENCY',
        errorField: 'currency',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }
    const currency = classifiedQuote.currency

    let eventType: LedgerEventType | null = null
    if (containsAnyKeyword(rawType, ['buy', '买入', '买'])) {
      eventType = 'BUY'
    } else if (containsAnyKeyword(rawType, ['sell', '卖出', '卖'])) {
      eventType = 'SELL'
    }
    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    // Check fee currency (e.g. "0.002BNB" or separate Fee Coin column)
    const parsedFee = parseNumberWithOptionalUnit(cell(rawRow, feeCol))
    const feeCoin = (cell(rawRow, feeCoinCol) || parsedFee?.unit || '').trim().toUpperCase()
    const feeNonZero = parsedFee !== null && Number.parseFloat(parsedFee.numStr) !== 0
    if (feeNonZero && feeCoin.length > 0 && feeCoin !== currency) {
      const reason =
        tShared(getAppLocale(), 'ledger:binanceFeeCurrency')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_FEE_CURRENCY',
        errorField: 'fee',
        fxStatus: 'unsupported_currency',
        unsupportedReason: reason
      })
      continue
    }

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const grossParsed = parseNumberWithOptionalUnit(cell(rawRow, grossCol))
    if (!qtyParsed || !priceParsed) {
      const reason = tShared(getAppLocale(), 'ledger:binanceTradeMissing')
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: reason,
        errorCode: 'UNSUPPORTED_INCOMPLETE_ENTRY',
        errorField: 'quantity',
        unsupportedReason: reason
      })
      continue
    }

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    let feeMinor = 0
    try {
      quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))
      grossAmountMinor = grossParsed
        ? Math.abs(toMinorUnits(grossParsed.numStr, currency))
        : calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      if (parsedFee) {
        feeMinor = Math.abs(toMinorUnits(parsedFee.numStr, currency))
      }
    } catch {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:tradeValuesFee'),
        errorCode: 'PARSE_ERROR',
        errorField: 'amount'
      })
      continue
    }

    const txIdRaw = cell(rawRow, txIdCol)
    const noteRaw = cell(rawRow, noteCol)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol: pair.base,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor: 0,
      currency,
      externalTxId: txIdRaw.length > 0 ? txIdRaw : null,
      note: noteRaw.length > 0 ? noteRaw : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId: 'binance_spot',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

export function suggestGenericColumnMapping(
  headers: ReadonlyArray<string>,
  defaults: {
    targetAccountId: string
    defaultCurrency?: CurrencyCode
    institutionCode?: string
    externalAccountRef?: string
  }
): Partial<CsvColumnMapping> {
  const eventDateCol = findCol(headers, ['日期', '交易日期', '发生日期', '成交日期', 'date', 'eventDate', 'event_date'])
  const eventTypeCol = findCol(headers, ['操作', '类型', '业务名称', '方向', 'type', 'eventType', 'event_type', 'side'])
  const symbolCol = findCol(headers, ['代码', '标的代码', '证券代码', '基金代码', 'symbol', 'ticker'])
  const quantityCol = findCol(headers, ['数量', '份额', '成交数量', 'qty', 'quantity'])
  const unitPriceCol = findCol(headers, ['价格', '单价', '成交价格', '净值', 'price', 'unitPrice', 'unit_price'])
  const grossAmountCol = findCol(headers, ['金额', '成交金额', '发生金额', 'gross', 'amount', 'grossAmount', 'gross_amount'])
  const feeCol = findCol(headers, ['手续费', '佣金', 'fee'])
  const taxCol = findCol(headers, ['税费', '印花税', 'tax'])
  const currencyCol = findCol(headers, ['币种', '货币', 'currency'])
  const externalTxIdCol = findCol(headers, ['流水号', '订单号', '合同编号', 'tx_id', 'txId', 'externalTxId', 'external_tx_id'])
  const noteCol = findCol(headers, ['备注', '说明', '摘要', 'note', 'memo'])
  const txFxRateCol = findCol(headers, ['汇率', '成交汇率', 'tx_fx', 'txFxRate', 'fxRate', 'FXRateToBase'])
  const counterpartyCol = findCol(headers, ['对手方', '机构', '商户', 'counterparty'])

  return {
    ...(eventDateCol >= 0 ? { eventDateCol } : {}),
    ...(eventTypeCol >= 0 ? { eventTypeCol } : {}),
    ...(symbolCol >= 0 ? { symbolCol } : {}),
    ...(quantityCol >= 0 ? { quantityCol } : {}),
    ...(unitPriceCol >= 0 ? { unitPriceCol } : {}),
    ...(grossAmountCol >= 0 ? { grossAmountCol } : {}),
    ...(feeCol >= 0 ? { feeCol } : {}),
    ...(taxCol >= 0 ? { taxCol } : {}),
    ...(currencyCol >= 0 ? { currencyCol } : {}),
    ...(externalTxIdCol >= 0 ? { externalTxIdCol } : {}),
    ...(noteCol >= 0 ? { noteCol } : {}),
    ...(txFxRateCol >= 0 ? { txFxRateCol } : {}),
    ...(counterpartyCol >= 0 ? { counterpartyCol } : {}),
    targetAccountId: defaults.targetAccountId,
    defaultCurrency: defaults.defaultCurrency ?? 'CNY',
    institutionCode: defaults.institutionCode ?? 'GENERIC',
    externalAccountRef: defaults.externalAccountRef ?? defaults.targetAccountId
  }
}

export function normalizePresetTable(
  presetId: ImportPresetId,
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  switch (presetId) {
    case 'futu_cn':
      return normalizeFutuRows(headers, rows, options)
    case 'tiger_brokers':
      return normalizeTigerRows(headers, rows, options)
    case 'ibkr_activity':
      return normalizeIbkrRows(headers, rows, options)
    case 'cn_broker_gb':
      return normalizeCnBrokerRowsWithPreset('cn_broker_gb', headers, rows, options)
    case 'eastmoney_cn':
      return normalizeCnBrokerRowsWithPreset('eastmoney_cn', headers, rows, options)
    case 'tonghuashun_cn':
      return normalizeCnBrokerRowsWithPreset('tonghuashun_cn', headers, rows, options)
    case 'tiantian_fund':
      return normalizeOtcFundRowsWithPreset('tiantian_fund', headers, rows, options)
    case 'alipay_fund':
      return normalizeOtcFundRowsWithPreset('alipay_fund', headers, rows, options)
    case 'okx_spot':
      return normalizeOkxSpotRows(headers, rows, options)
    case 'binance_spot':
      return normalizeBinanceSpotRows(headers, rows, options)
    case 'generic':
    default: {
      // Generic preset returns empty normalizedRows here; handled via column mapping in csv.ts
      return {
        presetId: 'generic',
        headers: [...headers],
        normalizedRows: [],
        rejectedRows: [],
        warnings: []
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Deterministic, ReDoS-Free Import Rules Evaluator
// ---------------------------------------------------------------------------

function matchOperatorPure(
  candidate: string,
  operator: ImportRuleRecord['matchOperator'],
  normalizedPattern: string
): boolean {
  const normCandidate = candidate.trim().toLowerCase()
  if (normCandidate.length === 0) return false
  switch (operator) {
    case 'equals':
      return normCandidate === normalizedPattern
    case 'starts_with':
      return normCandidate.startsWith(normalizedPattern)
    case 'contains':
    default:
      return normCandidate.includes(normalizedPattern)
  }
}

function getRuleMatchCandidates(
  row: CsvImportPreviewRow,
  field: ImportRuleRecord['matchField']
): string[] {
  switch (field) {
    case 'note':
      return [row.note ?? '']
    case 'symbol':
      return [row.symbol ?? '']
    case 'raw_type':
      return [row.rawEventType ?? row.eventType]
    case 'counterparty':
      return [row.counterparty ?? '']
    case 'institution':
      return [row.institutionCode ?? '']
    case 'any':
    default:
      return [
        row.note ?? '',
        row.symbol ?? '',
        row.rawEventType ?? row.eventType,
        row.counterparty ?? '',
        row.institutionCode ?? ''
      ]
  }
}

export interface EvaluateImportRulesResult {
  row: CsvImportPreviewRow
  matchedRuleId: string | null
  matchedRuleVersion: number | null
  matchedRuleName: string | null
}

/**
 * Evaluates enabled import rules deterministically (ascending `priority`, tie-break ascending `id`)
 * using strictly ReDoS-free string operators (`contains` | `equals` | `starts_with`, case-insensitive).
 * First matching rule wins and mutates a cloned preview row with recomputed `contentFingerprint`.
 */
export function evaluateImportRules(
  row: CsvImportPreviewRow,
  rules: ReadonlyArray<ImportRuleRecord>
): EvaluateImportRulesResult {
  const orderedRules = [...rules]
    .filter((r) => r.enabled)
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority
      return a.id.localeCompare(b.id)
    })

  for (const rule of orderedRules) {
    const normalizedPattern = rule.pattern.trim().toLowerCase()
    if (normalizedPattern.length === 0) continue

    if (rule.institutionFilter && rule.institutionFilter.trim().length > 0) {
      const targetInst = rule.institutionFilter.trim().toLowerCase()
      const rowInst = (row.institutionCode ?? '').trim().toLowerCase()
      if (rowInst !== targetInst) {
        continue
      }
    }

    const candidates = getRuleMatchCandidates(row, rule.matchField)
    const matched = candidates.some((c) =>
      matchOperatorPure(c, rule.matchOperator, normalizedPattern)
    )
    if (!matched) continue

    const nextEventType = rule.actionEventType ?? row.eventType
    const nextAccountId = rule.actionAccountId ?? row.accountId
    const feeSourceMode: ImportFeeHandling = rule.actionFeeHandling
    let nextFeeMinor = row.feeMinor
    if (
      rule.actionFeeHandling === 'rule_added_bps' &&
      rule.actionFeeBps !== null &&
      rule.actionFeeBps > 0
    ) {
      nextFeeMinor = row.feeMinor + calcFeeMinor(row.grossAmountMinor, rule.actionFeeBps)
    }

    const appendText = rule.actionNoteAppend?.trim() ?? ''
    const nextNote =
      appendText.length > 0
        ? row.note && row.note.trim().length > 0
          ? `${row.note} | ${appendText}`
          : appendText
        : row.note

    const nextFingerprint = buildContentFingerprint({
      accountId: nextAccountId,
      eventDate: row.eventDate,
      eventType: nextEventType,
      symbol: row.symbol,
      quantityScaled: row.quantityScaled,
      unitPriceScaled: row.unitPriceScaled,
      grossAmountMinor: row.grossAmountMinor,
      currency: row.currency,
      feeMinor: nextFeeMinor,
      taxMinor: row.taxMinor
    })

    const nextRow: CsvImportPreviewRow = {
      ...row,
      eventType: nextEventType,
      accountId: nextAccountId,
      feeMinor: nextFeeMinor,
      note: nextNote,
      contentFingerprint: nextFingerprint,
      matchedRuleId: rule.id,
      matchedRuleVersion: rule.version,
      matchedRuleName: rule.name,
      feeSourceMode
    }

    return {
      row: nextRow,
      matchedRuleId: rule.id,
      matchedRuleVersion: rule.version,
      matchedRuleName: rule.name
    }
  }

  return {
    row: {
      ...row,
      matchedRuleId: row.matchedRuleId ?? null,
      matchedRuleVersion: row.matchedRuleVersion ?? null,
      matchedRuleName: row.matchedRuleName ?? null,
      feeSourceMode: row.feeSourceMode ?? 'source_included'
    },
    matchedRuleId: null,
    matchedRuleVersion: null,
    matchedRuleName: null
  }
}
