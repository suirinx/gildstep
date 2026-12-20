// Pure broker import presets, TSV/CSV paste parser, and deterministic ReDoS-free import rules
// for 星阶 · Gildstep v0.2 (Schema v3).
// Zero Electron / DOM / Node-FS dependencies.

import { getAppLocale, tShared } from '../i18n/core'
import { buildContentFingerprint, parseDelimitedTable } from './csvFingerprint'
import type {
  CsvColumnMapping,
  CsvImportPreviewRow,
  CsvRowFxStatus,
  CurrencyCode,
  ImportFeeHandling,
  ImportPresetId,
  ImportRuleRecord,
  LedgerEventType,
  Market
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

export { buildContentFingerprint }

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

  // Match MM/DD/YYYY (Charles Schwab US CSV format, optionally followed by " as of MM/DD/YYYY")
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s.*)?$/.exec(s)
  if (usMatch) {
    const m = Number.parseInt(usMatch[1], 10)
    const d = Number.parseInt(usMatch[2], 10)
    const y = Number.parseInt(usMatch[3], 10)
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

export { parseDelimitedTable }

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
  schwab_csv: {
    id: 'schwab_csv',
    get name() {
      return localizedPresetText('ledger:presetSchwab', '嘉信理财 (Charles Schwab)', 'Charles Schwab (CSV)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetSchwabDescription',
        '支持嘉信理财交易历史 CSV（MM/DD/YYYY 日期与 $ 金额），自动识别买卖、分红、再投资、利息与出入金并拦截期权行。',
        'Supports Charles Schwab transaction history CSV (MM/DD/YYYY dates & $ amounts) for spot trades, dividends, DRIP, interest, and cash flows while rejecting options.'
      )
    },
    defaultInstitutionCode: 'SCHWAB',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8'],
    sampleHeaders: ['Date', 'Action', 'Symbol', 'Description', 'Quantity', 'Price', 'Fees & Comm', 'Amount'],
    get notes() {
      return localizedPresetText(
        'ledger:presetSchwabNotes',
        '支持标准现货买卖、现金股息、红利再投、预扣税与出入金；期权合约行默认拦截以保护现货账本准确度。',
        'Supports spot trades, cash dividends, DRIP, withholding tax, and cash transfers; option actions and contracts are rejected fail-closed.'
      )
    }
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
  },
  snowball_x: {
    id: 'snowball_x',
    get name() {
      return localizedPresetText('ledger:presetSnowballX', '雪盈证券 (Snowball X)', 'Snowball X Securities')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetSnowballXDescription',
        '支持雪盈证券美股/港股现货成交导出，自动合计雪盈佣金、平台费、监管费与印花税。',
        'Supports Snowball X US/HK spot trade exports, summing commission, platform, regulatory fees, and stamp duty.'
      )
    },
    defaultInstitutionCode: 'SNOWBALL_X',
    defaultCurrency: 'USD',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: [
      '成交时间',
      '交易市场',
      '标的类别',
      '股票代码',
      '股票名称',
      '买卖方向',
      '成交数量',
      '成交均价',
      '成交金额',
      '币种',
      '雪盈佣金',
      '平台费',
      '监管费',
      '印花税',
      '订单号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetSnowballXNotes',
        '自动剥离 US./HK./.US/.HK 并补齐 5 位港股代码，期权/窝轮等衍生品默认 Fail-Closed 拦截。',
        'Strips US./HK. prefixes/suffixes, pads 5-digit HK tickers, and rejects options/warrants fail-closed.'
      )
    }
  },
  huatai_cn: {
    id: 'huatai_cn',
    get name() {
      return localizedPresetText('ledger:presetHuataiCn', '华泰证券 (涨乐财富通)', 'Huatai Securities (ZLCFT)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetHuataiCnDescription',
        '支持华泰涨乐财富通交割单，优先取成交金额并自动合计净佣金、过户费与规费。',
        'Supports Huatai Securities delivery slips, preferring trade gross and summing net commission, transfer, and regulatory fees.'
      )
    },
    defaultInstitutionCode: 'HUATAI_CN',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: [
      '成交日期',
      '发生时间',
      '证券代码',
      '证券名称',
      '买卖标志',
      '成交价格',
      '成交数量',
      '成交金额',
      '发生金额',
      '净佣金',
      '印花税',
      '过户费',
      '规费',
      '股东代码',
      '资金账号',
      '合同编号',
      '交易所'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetHuataiCnNotes',
        '兼容 SH/SZ/BJ 6位股票/ETF代码，安全拦截融券及担保品划转记录。',
        'Normalizes 6-digit A-share/ETF codes and rejects margin short-selling and collateral transfers.'
      )
    }
  },
  cmb_sec_cn: {
    id: 'cmb_sec_cn',
    get name() {
      return localizedPresetText('ledger:presetCmbSecCn', '招商证券 (智远一户通)', 'China Merchants Securities')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetCmbSecCnDescription',
        '支持招商证券智远一户通交割单与银证转账流水，自动合计佣金、过户费、经手费与证管费。',
        'Supports China Merchants Securities delivery slips and bank-broker transfers with full fee summation.'
      )
    },
    defaultInstitutionCode: 'CMB_SEC_CN',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: [
      '发生日期',
      '成交时间',
      '业务标志',
      '证券代码',
      '证券名称',
      '成交均价',
      '成交数量',
      '成交金额',
      '清算金额',
      '佣金',
      '印花税',
      '过户费',
      '经手费',
      '证管费',
      '交收编号',
      '币种'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetCmbSecCnNotes',
        '自动识别银证转入/转出清算金额与沪深证券交易，严格校验法币币种与有效日期。',
        'Maps bank-broker transfers and A-share trades with strict currency and calendar-date validation.'
      )
    }
  },
  citic_cn: {
    id: 'citic_cn',
    get name() {
      return localizedPresetText('ledger:presetCiticCn', '中信证券 (信e投)', 'CITIC Securities')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetCiticCnDescription',
        '支持中信证券信e投交割单，完整保留北交所 920xxx 代码并合计标准佣金、过户费与其他费用。',
        'Supports CITIC Securities delivery slips, preserving BSE 920xxx codes and summing standard commission, transfer, and other fees.'
      )
    },
    defaultInstitutionCode: 'CITIC_CN',
    defaultCurrency: 'CNY',
    expectedEncodings: ['gb18030', 'utf-8'],
    sampleHeaders: [
      '交割日期',
      '市场名称',
      '证券代码',
      '证券名称',
      '业务类型',
      '成交数量',
      '成交价格',
      '成交金额',
      '清算金额',
      '标准佣金',
      '印花税',
      '过户费',
      '其他费用',
      '成交编号',
      '币种'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetCiticCnNotes',
        '兼容 YYYY/MM/DD 交割日期与沪深京市场，自动分离印花税。',
        'Supports YYYY/MM/DD settlement dates across SH/SZ/BJ markets and separates stamp duty.'
      )
    }
  },
  wechat_lct: {
    id: 'wechat_lct',
    get name() {
      return localizedPresetText('ledger:presetWechatLct', '微信理财通', 'WeChat Wealth (Licaitong)')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetWechatLctDescription',
        '支持微信理财通场外基金申购、定投在途、确认及取出记录，准确区分分红方式与交易类型。',
        'Supports WeChat Licaitong OTC fund subscriptions, pending DCA, confirmed shares, and redemptions.'
      )
    },
    defaultInstitutionCode: 'WECHAT_LCT',
    defaultCurrency: 'CNY',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: [
      '交易时间',
      '确认日期',
      '产品代码',
      '产品名称',
      '交易类型',
      '交易状态',
      '交易金额(元)',
      '确认份额',
      '确认净值',
      '手续费(元)',
      '理财通单号',
      '分红方式'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetWechatLctNotes',
        '自动补齐 6 位基金代码，分红方式仅在分红事件生效，绝不误覆盖买入/定投记录。',
        'Pads 6-digit fund codes; dividend mode never overrides subscription or DCA event types.'
      )
    }
  },
  danjuan_fund: {
    id: 'danjuan_fund',
    get name() {
      return localizedPresetText('ledger:presetDanjuanFund', '蛋卷基金 / 雪球基金', 'Danjuan & Xueqiu Fund')
    },
    get description() {
      return localizedPresetText(
        'ledger:presetDanjuanFundDescription',
        '支持蛋卷/雪球基金计划买入、定投及红利再投记录，优先取确认金额避免手续费重复计入成本。',
        'Supports Danjuan/Xueqiu Fund plan subscriptions and DRIP, preferring confirmed amount to prevent fee double-counting.'
      )
    },
    defaultInstitutionCode: 'DANJUAN_FUND',
    defaultCurrency: 'CNY',
    expectedEncodings: ['utf-8', 'gb18030'],
    sampleHeaders: [
      '下单日期',
      '确认日期',
      '基金代码',
      '基金名称',
      '组合名称',
      '交易类型',
      '交易状态',
      '下单金额(元)',
      '确认金额(元)',
      '确认份额(份)',
      '确认净值',
      '手续费(元)',
      '蛋卷单号'
    ],
    get notes() {
      return localizedPresetText(
        'ledger:presetDanjuanFundNotes',
        '自动拦截模糊多腿组合调仓与已撤单记录，保证持仓账本精准。',
        'Rejects ambiguous multi-leg rebalance swaps and cancelled orders fail-closed.'
      )
    }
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

  // 1b. Charles Schwab Transactions CSV (checked strictly after IBKR per v1.4 Section D.1)
  const isSchwabCsv =
    hasAny(['Date']) &&
    hasAny(['Action']) &&
    (hasAny(['Fees & Comm', 'Fees&Comm']) ||
      (hasAny(['Symbol']) && hasAny(['Description']) && hasAny(['Amount'])))
  if (isSchwabCsv) {
    return {
      presetId: 'schwab_csv',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchSchwab',
        '匹配嘉信理财 (Charles Schwab) 交易历史列头',
        'Matched Charles Schwab transaction CSV headers'
      )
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

  // 4. WeChat Licaitong (checked before Danjuan/Tiantian/Alipay per v1.4 Section D.1)
  const isWechatLct =
    hasAny(['理财通单号']) ||
    (hasAny(['产品代码']) && hasAny(['交易金额(元)']) && hasAny(['确认份额', '确认净值']))
  if (isWechatLct) {
    return {
      presetId: 'wechat_lct',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchWechatLct',
        '匹配微信理财通场外基金交易字段',
        'Matched WeChat Licaitong OTC fund columns'
      )
    }
  }

  // 5. Danjuan / Xueqiu Fund (checked before Tiantian/Alipay per v1.4 Section D.1)
  const isDanjuanFund =
    hasAny(['蛋卷单号']) ||
    (hasAny(['基金代码']) && hasAny(['组合名称']) && hasAny(['下单金额(元)', '确认金额(元)']))
  if (isDanjuanFund) {
    return {
      presetId: 'danjuan_fund',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchDanjuanFund',
        '匹配蛋卷基金 / 雪球基金计划买入字段',
        'Matched Danjuan / Xueqiu Fund columns'
      )
    }
  }

  // 6. Tiantian Fund (checked before Alipay Fund for Tiantian-specific unit headers & channel)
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

  // 7. Alipay Fund & Alipay Wealth (蚂蚁财富 / 余额宝 / 理财)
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

  // 8. Snowball X Securities (checked before Tiger & Futu per v1.4 Section D.1)
  const isSnowballX =
    hasAny(['雪盈佣金']) ||
    (hasAny(['标的类别']) && hasAny(['平台费']) && hasAny(['监管费']) && hasAny(['股票代码']))
  if (isSnowballX) {
    return {
      presetId: 'snowball_x',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchSnowballX',
        '匹配雪盈证券 (Snowball X) 成交字段',
        'Matched Snowball X Securities execution columns'
      )
    }
  }

  // 9. Tiger Brokers (checked before Futu for Tiger-specific SEC/Clearing/Sec Type columns)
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

  // 10. Futu CN / Moomoo (CN & EN exports)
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

  // 11. Huatai Securities (华泰证券涨乐财富通 — checked before Eastmoney/Tonghuashun/CN Generic)
  const isHuataiCn =
    hasAny(['证券代码']) &&
    ((hasAny(['净佣金']) && hasAny(['规费'])) ||
      (hasAny(['净佣金']) && hasAny(['资金账号']) && hasAny(['发生金额'])))
  if (isHuataiCn) {
    return {
      presetId: 'huatai_cn',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchHuataiCn',
        '匹配华泰证券 (涨乐财富通) 交割单字段',
        'Matched Huatai Securities (ZLCFT) delivery slip columns'
      )
    }
  }

  // 12. China Merchants Securities (招商证券智远一户通)
  const isCmbSecCn =
    hasAny(['证券代码']) &&
    ((hasAny(['业务标志']) && hasAny(['交收编号', '清算金额'])) ||
      (hasAny(['交收编号']) && hasAny(['经手费']) && hasAny(['证管费'])))
  if (isCmbSecCn) {
    return {
      presetId: 'cmb_sec_cn',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchCmbSecCn',
        '匹配招商证券 (智远一户通) 交割单字段',
        'Matched China Merchants Securities delivery slip columns'
      )
    }
  }

  // 13. CITIC Securities (中信证券信e投)
  const isCiticCn =
    hasAny(['证券代码']) && hasAny(['交割日期']) && hasAny(['标准佣金', '市场名称'])
  if (isCiticCn) {
    return {
      presetId: 'citic_cn',
      confidence: 'high',
      reason: localizedPresetText(
        'ledger:matchCiticCn',
        '匹配中信证券 (信e投) 交割单字段',
        'Matched CITIC Securities delivery slip columns'
      )
    }
  }

  // 14. Eastmoney Securities (东方财富交割单)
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

  // 15. Tonghuashun 10jqka (同花顺)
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

  // 16. Generic CN Broker GB18030 slip
  const isCnBroker =
    hasAny(['发生日期', '成交日期', '交割日期']) &&
    hasAny(['证券代码']) &&
    hasAny(['业务名称', '买卖标志', '业务标志', '业务类型', '操作']) &&
    hasAny(['过户费', '合同编号', '交收编号', '成交编号', '印花税', '发生金额', '清算金额'])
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
  market?: Market | null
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

function inferCnBrokerMarket(symbol: string, rawName: string): Market | null {
  if (!symbol) return null
  if (/^(?:51|56|588|159)\d{3,4}$/.test(symbol) || rawName.toUpperCase().includes('ETF')) {
    return 'CN_ETF'
  }
  if (/^\d{6}$/.test(symbol)) {
    return 'CN_A'
  }
  return 'CN_A'
}

function inferUsHkMarket(rawMarket: string, currency: CurrencyCode, rawSymbol: string): Market {
  const m = rawMarket.trim().toUpperCase()
  const s = rawSymbol.trim().toUpperCase()
  if (m.includes('HK') || m.includes('港') || s.startsWith('HK.') || s.endsWith('.HK') || currency === 'HKD') {
    return 'HK'
  }
  if (m.includes('A股') || m.includes('沪') || m.includes('深') || s.endsWith('.SH') || s.endsWith('.SZ') || currency === 'CNY') {
    return 'CN_A'
  }
  return 'US'
}

function normalizeSnowballXRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['成交时间', '交易时间', '成交日期', '日期', 'Trade Time', 'Date'])
  const typeCol = findCol(headers, ['买卖方向', '方向', '交易方向', '操作', 'Side', 'Direction', 'Action'])
  const marketCol = findCol(headers, ['交易市场', '市场', 'Market'])
  const assetTypeCol = findCol(headers, ['标的类别', '交易类别', '证券类型', '资产类别', 'Sec Type', 'Asset Category'])
  const symbolCol = findCol(headers, ['股票代码', '代码', '标的', '标的代码', 'Symbol', 'Code'])
  const nameCol = findCol(headers, ['股票名称', '名称', '标的名称', 'Name'])
  const qtyCol = findCol(headers, ['成交数量', '数量', 'Quantity', 'Qty'])
  const priceCol = findCol(headers, ['成交均价', '成交价格', '价格', 'Avg Price', 'Price'])
  const grossCol = findCol(headers, ['成交金额', '交易金额', '发生金额', '金额', 'Amount', 'Total'])
  const currencyCol = findCol(headers, ['币种', '结算币种', '货币', 'Currency'])
  const commCol = findCol(headers, ['雪盈佣金', '佣金', 'Commission'])
  const platformFeeCol = findCol(headers, ['平台费', '平台使用费', 'Platform Fee'])
  const regFeeCol = findCol(headers, ['监管费', 'SEC费', 'Regulatory Fee', 'SEC Fee'])
  const clearingFeeCol = findCol(headers, ['清算费', '交收费', 'Clearing Fee', 'Settlement Fee'])
  const otherFeeCol = findCol(headers, ['其他费用', '手续费', 'Other Fee'])
  const stampDutyCol = findCol(headers, ['印花税', 'Stamp Duty'])
  const divTaxCol = findCol(headers, ['股息税', '预扣税', 'Withholding Tax'])
  const txIdCol = findCol(headers, ['订单号', '订单编号', '成交编号', 'Order ID', 'Trade ID'])
  const noteCol = findCol(headers, ['备注', '说明', 'Note'])

  const institutionCode = options.institutionCode?.trim() || IMPORT_PRESETS.snowball_x.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || options.targetAccountId
  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  const feeCols = Array.from(new Set([commCol, platformFeeCol, regFeeCol, clearingFeeCol, otherFeeCol].filter((c) => c >= 0)))
  const taxCols = Array.from(new Set([stampDutyCol, divTaxCol].filter((c) => c >= 0)))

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
    const rawSymbolCell = cell(rawRow, symbolCol)
    if (
      containsAnyKeyword(`${rawAssetType} ${rawType} ${rawName}`, [
        'OPT',
        'OPTION',
        'FUT',
        'FUTURE',
        'WARRANT',
        '期权',
        '期货',
        '窝轮',
        '牛熊证',
        '融券',
        '两融强平',
        '卖空',
        'SHORT'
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
    } else if (containsAnyKeyword(rawMarket, ['港股', 'HK'])) {
      currency = 'HKD'
    } else if (containsAnyKeyword(rawMarket, ['A股', 'CN', 'SH', 'SZ'])) {
      currency = 'CNY'
    } else {
      currency = options.defaultCurrency ?? IMPORT_PRESETS.snowball_x.defaultCurrency
    }

    const symbol = normalizeFutuSymbol(rawSymbolCell, rawMarket, currency)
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

    const market: Market | null = symbol ? inferUsHkMarket(rawMarket, currency, rawSymbolCell) : null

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

    const feeRes = sumMinorCells(rawRow, feeCols, currency)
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

    const taxRes = sumMinorCells(rawRow, taxCols, currency)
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
      market,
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
    presetId: 'snowball_x',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
  }
}

function normalizeCnBrokerRowsWithPreset(
  presetId: 'cn_broker_gb' | 'eastmoney_cn' | 'tonghuashun_cn' | 'huatai_cn' | 'cmb_sec_cn' | 'citic_cn',
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['交割日期', '发生日期', '成交日期', '交收日期', '委托日期', '日期'])
  const symbolCol = findCol(headers, ['证券代码', '股票代码', '代码'])
  const nameCol = findCol(headers, ['证券名称', '股票名称', '名称'])
  const typeCol = findCol(headers, ['业务标志', '业务类型', '业务名称', '买卖标志', '操作', '交易类型'])
  const priceCol = findCol(headers, ['成交价格', '成交均价', '价格'])
  const qtyCol = findCol(headers, ['成交数量', '发生数量', '数量'])
  const tradeGrossCol = findCol(headers, ['成交金额'])
  const settleGrossCol = findCol(headers, ['发生金额', '清算金额', '资金发生数', '金额'])
  const commCol = findCol(headers, ['标准佣金', '净佣金', '佣金', '手续费'])
  const transferFeeCol = findCol(headers, ['过户费'])
  const regulatoryFeeCol = findCol(headers, ['规费'])
  const handlingFeeCol = findCol(headers, ['经手费'])
  const secAdminFeeCol = findCol(headers, ['证管费'])
  const otherFeeCol = findCol(headers, ['其他费用', '其他费'])
  const stampDutyCol = findCol(headers, ['印花税'])
  const divTaxCol = findCol(headers, ['红利税', '股息税', '税费'])
  const currencyCol = findCol(headers, ['币种', '货币'])
  const txIdCol = findCol(headers, ['交收编号', '合同编号', '成交编号', '流水号', '委托编号'])
  const noteCol = findCol(headers, ['备注', '摘要', '说明'])

  const feeCols = Array.from(
    new Set(
      [commCol, transferFeeCol, regulatoryFeeCol, handlingFeeCol, secAdminFeeCol, otherFeeCol].filter(
        (c) => c >= 0
      )
    )
  )
  const taxCols = Array.from(new Set([stampDutyCol, divTaxCol].filter((c) => c >= 0)))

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
    if (containsAnyKeyword(rawType, ['融券', '期权', '期货', '窝轮', '牛熊证', '两融强平', '卖空', 'SHORT'])) {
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

    if (containsAnyKeyword(rawType, ['担保品划转', '质押回购', '国债逆回购'])) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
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

    const rawName = cell(rawRow, nameCol)
    const market: Market | null = symbol.length > 0 ? inferCnBrokerMarket(symbol, rawName) : null

    const qtyParsed = parseNumberWithOptionalUnit(cell(rawRow, qtyCol))
    const priceParsed = parseNumberWithOptionalUnit(cell(rawRow, priceCol))
    const tradeGrossParsed = parseNumberWithOptionalUnit(cell(rawRow, tradeGrossCol))
    const settleGrossParsed = parseNumberWithOptionalUnit(cell(rawRow, settleGrossCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (qtyParsed) quantityScaled = Math.abs(toScaledQty(qtyParsed.numStr))
      if (priceParsed) unitPriceScaled = Math.abs(toScaledPrice(priceParsed.numStr))

      const tradeGrossMinor = tradeGrossParsed
        ? Math.abs(toMinorUnits(tradeGrossParsed.numStr, currency))
        : 0
      const settleGrossMinor = settleGrossParsed
        ? Math.abs(toMinorUnits(settleGrossParsed.numStr, currency))
        : 0

      if (eventType === 'BUY' || eventType === 'SELL') {
        if (tradeGrossMinor > 0) {
          grossAmountMinor = tradeGrossMinor
        } else {
          const calc = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
          grossAmountMinor = calc > 0 ? calc : settleGrossMinor
        }
      } else {
        grossAmountMinor = tradeGrossMinor > 0 ? tradeGrossMinor : settleGrossMinor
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

    const feeRes = sumMinorCells(rawRow, feeCols, currency)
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

    const taxRes = sumMinorCells(rawRow, taxCols, currency)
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
    const noteParts = [rawName, cell(rawRow, noteCol)].filter((v) => v.length > 0)

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawType,
      symbol,
      market,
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
  presetId: 'alipay_fund' | 'tiantian_fund' | 'wechat_lct' | 'danjuan_fund',
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['确认日期', '净值日期'])
  const applyDateCol = findCol(headers, ['下单日期', '交易日期', '申请日期', '交易时间', '日期'])
  const symbolCol = findCol(headers, ['基金代码', '产品代码', '理财代码', '代码'])
  const nameCol = findCol(headers, ['基金名称', '产品名称', '理财产品', '名称'])
  const typeCol = findCol(headers, ['交易类型', '业务类型', '操作类型', '类型'])
  const statusCol = findCol(headers, ['交易状态', '订单状态', '确认状态', '状态'])
  const confirmedAmountCol = findCol(headers, ['确认金额(元)', '确认金额'])
  const applyAmountCol = findCol(headers, ['下单金额(元)', '交易金额(元)', '申请金额(元)', '申请金额', '交易金额', '理财金额', '金额'])
  const sharesCol = findCol(headers, ['确认份额(份)', '确认份额', '成交份额', '份额', '数量'])
  const navCol = findCol(headers, ['确认净值', '单位净值', '份额净值', '净值', '价格'])
  const feeCol = findCol(headers, ['手续费(元)', '手续费', '申购费', '赎回费', '费用'])
  const txIdCol = findCol(headers, ['理财通单号', '蛋卷单号', '交易单号', '申请编号', '支付宝交易号', '商户订单号', '订单号', '流水号'])
  const divModeCol = findCol(headers, ['分红方式'])
  const noteCol = findCol(headers, ['组合名称', '备注', '交易渠道', '说明'])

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

    if (containsAnyKeyword(rawStatus, ['失败', '撤单', '已撤单', '取消', '已取消', '作废'])) {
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

    // Fail-closed: ambiguous multi-leg rebalance swaps / fund conversions MUST be rejected
    if (containsAnyKeyword(rawType, ['组合调仓', '基金转换', '一键调仓', '货币转换'])) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: tShared(getAppLocale(), 'ledger:csvEvent'),
        errorCode: 'UNSUPPORTED_INCOMPLETE_ENTRY',
        errorField: 'eventType'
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
    const confirmedAmtParsed = parseNumberWithOptionalUnit(cell(rawRow, confirmedAmountCol))
    const applyAmtParsed = parseNumberWithOptionalUnit(cell(rawRow, applyAmountCol))

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    try {
      if (sharesParsed) quantityScaled = Math.abs(toScaledQty(sharesParsed.numStr))
      if (navParsed) unitPriceScaled = Math.abs(toScaledPrice(navParsed.numStr))

      const confirmedMinor = confirmedAmtParsed
        ? Math.abs(toMinorUnits(confirmedAmtParsed.numStr, currency))
        : 0
      const applyMinor = applyAmtParsed
        ? Math.abs(toMinorUnits(applyAmtParsed.numStr, currency))
        : 0

      if (confirmedMinor > 0) {
        grossAmountMinor = confirmedMinor
      } else if (applyMinor > 0) {
        grossAmountMinor = applyMinor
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

    // Semantic classification for OTC Mutual Funds (with Section D.2 Critical Guard on 分红方式)
    let eventType: LedgerEventType | null = null
    if (containsAnyKeyword(rawType, ['红利再投', '份额分红'])) {
      eventType = 'DRIP'
    } else if (containsAnyKeyword(rawType, ['现金分红', '分红', '派息', '收益发放'])) {
      eventType =
        containsAnyKeyword(rawDivMode, ['红利再投']) && !containsAnyKeyword(rawType, ['现金分红'])
          ? 'DRIP'
          : 'DIVIDEND'
    } else if (containsAnyKeyword(rawType, ['赎回', '卖出', '取出', '计划卖出', '快速取出', '普通取出'])) {
      eventType = 'SELL'
    } else if (containsAnyKeyword(rawType, ['份额确认', '申购确认', '定投确认'])) {
      eventType = 'FUND_SUBSCRIBE_CONFIRM'
    } else if (containsAnyKeyword(rawType, ['申购扣款', '申购申请', '买入扣款'])) {
      eventType = 'FUND_SUBSCRIBE_PENDING'
    } else if (containsAnyKeyword(rawType, ['申购', '定投', '买入', '认购', '计划买入', '一键买入'])) {
      const isPendingStatus = containsAnyKeyword(rawStatus, ['待确认', '确认中', '处理中', '在途', '已扣款', '受理'])
      const isConfirmedStatus = containsAnyKeyword(rawStatus, ['已确认', '确认成功', '交易成功'])
      if (isPendingStatus || quantityScaled === 0) {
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
      market: 'CN_OTC_FUND',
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

function normalizeSchwabCsvRows(
  headers: ReadonlyArray<string>,
  rows: ReadonlyArray<ReadonlyArray<string>>,
  options: PresetNormalizationOptions
): PresetNormalizationResult {
  const dateCol = findCol(headers, ['Date'])
  const actionCol = findCol(headers, ['Action'])
  const symbolCol = findCol(headers, ['Symbol'])
  const descCol = findCol(headers, ['Description'])
  const qtyCol = findCol(headers, ['Quantity'])
  const priceCol = findCol(headers, ['Price'])
  const feeCol = findCol(headers, ['Fees & Comm', 'Fees&Comm', 'Commission'])
  const amountCol = findCol(headers, ['Amount'])

  const institutionCode =
    options.institutionCode?.trim() || IMPORT_PRESETS.schwab_csv.defaultInstitutionCode
  const externalAccountRef = options.externalAccountRef?.trim() || 'SCHWAB_DEFAULT'
  const currency: CurrencyCode = options.defaultCurrency ?? 'USD'

  const normalizedRows: PresetNormalizedRow[] = []
  const rejectedRows: PresetRejectedRow[] = []
  const warnings: string[] = []

  const cleanDollarNum = (raw: string): string =>
    raw.trim().replace(/^\((.+)\)$/, '-$1').replace(/[$,\s]/g, '')

  for (let i = 0; i < rows.length; i += 1) {
    const rawRow = [...rows[i]]
    const rowIndex = i + 2
    if (rawRow.every((c) => c.trim().length === 0)) continue

    const rawDate = cell(rawRow, dateCol)
    const rawAction = cell(rawRow, actionCol)
    // Skip Schwab summary/footer rows like "Transactions Total"
    if (
      rawDate.toLowerCase().includes('transactions total') ||
      rawAction.toLowerCase() === 'total'
    ) {
      continue
    }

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

    const rawSym = cell(rawRow, symbolCol).trim().toUpperCase()
    const rawDesc = cell(rawRow, descCol)
    const actionLow = rawAction.toLowerCase()
    const descLow = rawDesc.toLowerCase()

    // Reject option/derivative actions & OCC option symbols fail-closed
    const isOptionAction =
      actionLow.includes('to open') ||
      actionLow.includes('to close') ||
      actionLow.includes('option') ||
      actionLow.includes('assigned') ||
      actionLow.includes('expired') ||
      actionLow.includes('sell short') ||
      actionLow.includes('buy to cover') ||
      /\s\d{2}\/\d{2}\/\d{4}\s[\d.]+\s[CP]$/.test(rawSym)
    if (isOptionAction) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: localizedPresetText(
          'ledger:futuUnsupported',
          '暂不支持期权或卖空衍生品条目，已自动拦截。',
          'Options and short/derivative actions are rejected fail-closed to protect spot ledger accuracy.'
        ),
        errorCode: 'UNSUPPORTED_ASSET',
        errorField: 'assetType'
      })
      continue
    }

    const rawAmtStr = cleanDollarNum(cell(rawRow, amountCol))
    let signedAmountMinor: number | null = null
    if (rawAmtStr.length > 0) {
      try {
        signedAmountMinor = toMinorUnits(rawAmtStr, currency)
      } catch {
        signedAmountMinor = null
      }
    }

    let eventType: LedgerEventType | null = null
    if (actionLow === 'buy') eventType = 'BUY'
    else if (actionLow === 'sell') eventType = 'SELL'
    else if (actionLow.includes('reinvest shares') || actionLow.includes('reinvest dividend')) {
      eventType = 'DRIP'
    } else if (
      actionLow.includes('foreign tax') ||
      actionLow.includes('nra tax') ||
      actionLow.includes('tax withholding')
    ) {
      eventType = 'DIVIDEND_TAX_ADJUSTMENT'
    } else if (actionLow.includes('dividend') || actionLow.includes('qual div')) {
      eventType = 'DIVIDEND'
    } else if (actionLow.includes('interest')) {
      eventType = 'INTEREST'
    } else if (actionLow.includes('wire received') || actionLow.includes('deposit')) {
      eventType = 'DEPOSIT'
    } else if (actionLow.includes('wire sent') || actionLow.includes('withdraw')) {
      eventType = 'WITHDRAW'
    } else if (
      actionLow.includes('moneylink') ||
      actionLow.includes('ach') ||
      actionLow.includes('journal') ||
      actionLow.includes('transfer')
    ) {
      eventType = descLow.includes('withdraw') || (signedAmountMinor ?? 0) < 0 ? 'WITHDRAW' : 'DEPOSIT'
    } else if (actionLow.includes('fee') || actionLow.includes('adr mgmt')) {
      eventType = 'FEE'
    } else if (actionLow.includes('split')) {
      eventType = 'SPLIT'
    }

    if (!eventType) {
      rejectedRows.push({
        rowIndex,
        rawRow,
        error: localizedPresetText(
          'ledger:schwabUnsupportedAction',
          `无法识别的嘉信理财交易类型 "${rawAction}"。`,
          `Unrecognized Charles Schwab action "${rawAction}".`
        ),
        errorCode: 'UNSUPPORTED_EVENT_TYPE',
        errorField: 'eventType'
      })
      continue
    }

    const symbol = rawSym.replace(/[^A-Z0-9.-]/g, '')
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

    let quantityScaled = 0
    let unitPriceScaled = 0
    let grossAmountMinor = 0
    let feeMinor = 0
    let taxMinor = 0
    try {
      const qtyStr = cleanDollarNum(cell(rawRow, qtyCol))
      const priceStr = cleanDollarNum(cell(rawRow, priceCol))
      const feeStr = cleanDollarNum(cell(rawRow, feeCol))
      if (qtyStr.length > 0) quantityScaled = Math.abs(toScaledQty(qtyStr))
      if (priceStr.length > 0) unitPriceScaled = Math.abs(toScaledPrice(priceStr))
      if (feeStr.length > 0) feeMinor = Math.abs(toMinorUnits(feeStr, currency))

      if (eventType === 'DIVIDEND_TAX_ADJUSTMENT') {
        taxMinor = signedAmountMinor !== null ? Math.abs(signedAmountMinor) : 0
        grossAmountMinor = taxMinor
      } else if (quantityScaled > 0 && unitPriceScaled > 0 && (eventType === 'BUY' || eventType === 'SELL' || eventType === 'DRIP')) {
        grossAmountMinor = calcGrossMinor(quantityScaled, unitPriceScaled, currency)
      } else if (signedAmountMinor !== null) {
        grossAmountMinor = Math.abs(signedAmountMinor)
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

    normalizedRows.push({
      rowIndex,
      rawRow,
      eventDate,
      eventType,
      rawEventType: rawAction,
      symbol,
      quantityScaled,
      unitPriceScaled,
      grossAmountMinor,
      feeMinor,
      taxMinor,
      currency,
      externalTxId: null,
      note: rawDesc.trim().length > 0 ? rawDesc.trim() : null,
      counterparty: institutionCode,
      explicitTxFxRateMicros: null,
      institutionCode,
      externalAccountRef
    })
  }

  return {
    presetId: 'schwab_csv',
    headers: [...headers],
    normalizedRows,
    rejectedRows,
    warnings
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
    case 'snowball_x':
      return normalizeSnowballXRows(headers, rows, options)
    case 'ibkr_activity':
      return normalizeIbkrRows(headers, rows, options)
    case 'schwab_csv':
      return normalizeSchwabCsvRows(headers, rows, options)
    case 'cn_broker_gb':
      return normalizeCnBrokerRowsWithPreset('cn_broker_gb', headers, rows, options)
    case 'eastmoney_cn':
      return normalizeCnBrokerRowsWithPreset('eastmoney_cn', headers, rows, options)
    case 'tonghuashun_cn':
      return normalizeCnBrokerRowsWithPreset('tonghuashun_cn', headers, rows, options)
    case 'huatai_cn':
      return normalizeCnBrokerRowsWithPreset('huatai_cn', headers, rows, options)
    case 'cmb_sec_cn':
      return normalizeCnBrokerRowsWithPreset('cmb_sec_cn', headers, rows, options)
    case 'citic_cn':
      return normalizeCnBrokerRowsWithPreset('citic_cn', headers, rows, options)
    case 'tiantian_fund':
      return normalizeOtcFundRowsWithPreset('tiantian_fund', headers, rows, options)
    case 'alipay_fund':
      return normalizeOtcFundRowsWithPreset('alipay_fund', headers, rows, options)
    case 'wechat_lct':
      return normalizeOtcFundRowsWithPreset('wechat_lct', headers, rows, options)
    case 'danjuan_fund':
      return normalizeOtcFundRowsWithPreset('danjuan_fund', headers, rows, options)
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
// 4b. Sample CSV Template Generator (All Presets)
// ---------------------------------------------------------------------------

export interface ImportSampleCsvTemplate {
  presetId: ImportPresetId
  presetName: string
  fileName: string
  headers: string[]
  csvText: string
  notes: string
}

const PRESET_SAMPLE_ROWS: Readonly<Record<ImportPresetId, ReadonlyArray<ReadonlyArray<string>>>> = {
  generic: [
    ['2026-10-15', 'BUY', 'AAPL', '10', '225.50', '2255.00', '1.00', '0.00', 'USD', 'GEN-001', 'Core US add'],
    ['2026-10-20', 'BUY', '510300', '1000', '4.12', '4120.00', '1.20', '0.00', 'CNY', 'GEN-002', 'CSI300 ETF']
  ],
  futu_cn: [
    ['2026-10-15 21:35:00', '买入', '美股', 'US.AAPL', '苹果', '10', '225.50', '2255.00', 'USD', '0.99', '1.00', '0.00', 'FT-001'],
    ['2026-10-18 10:15:00', '卖出', '港股', '00700', '腾讯控股', '100', '410.00', '41000.00', 'HKD', '12.30', '15.00', '41.00', 'FT-002']
  ],
  tiger_brokers: [
    ['2026-10-15 21:35:00', '买入', '美股', '正股', 'AAPL', '苹果', '10', '225.50', '2255.00', 'USD', '0.99', '1.00', '0.02', '0.03', '0.00', 'TG-001']
  ],
  snowball_x: [
    ['2026-08-12 21:35:10', '美股', '正股', 'US.AAPL', '苹果', '买入', '15', '218.40', '3276.00', 'USD', '0.99', '0.50', '0.03', '0.00', 'SBX20260812001'],
    ['2026-08-14 10:15:00', '港股', '正股', '700.HK', '腾讯控股', '卖出', '100', '388.20', '38820.00', 'HKD', '11.65', '15.00', '4.20', '39.00', 'SBX20260814002']
  ],
  ibkr_activity: [
    ['Stocks', 'USD', 'VOO', '2026-10-15, 10:00:00', '5', '530.20', '-2651.00', '-1.00', '7.20']
  ],
  schwab_csv: [
    ['10/15/2026', 'Buy', 'VOO', 'VANGUARD S&P 500 ETF', '5', '$530.20', '$0.00', '-$2,651.00'],
    ['10/20/2026', 'Cash Dividend', 'SCHD', 'SCHWAB US DIVIDEND EQUITY ETF', '', '', '', '$85.40']
  ],
  cn_broker_gb: [
    ['2026-10-15', '600519', '贵州茅台', '证券买入', '1520.00', '100', '-152020.00', '18.50', '0.00', '1.50', 'CN-001']
  ],
  eastmoney_cn: [
    ['2026-10-15', '09:45:00', '600519', '贵州茅台', '证券买入', '1520.00', '100', '152000.00', '-152020.00', '18.50', '0.00', '1.50', 'A123456789', 'EM-001']
  ],
  tonghuashun_cn: [
    ['2026-10-15', '510300', '沪深300ETF', '买入', '2000', '4.125', '8250.00', '-8251.08', '1.00', '0.00', '0.08', 'A123456789', '沪A', 'THS-001']
  ],
  huatai_cn: [
    ['20260903', '09:42:18', 'SH600519', '贵州茅台', '证券买入', '1520.00', '100', '152000.00', '-152021.82', '19.76', '0.00', '1.52', '0.54', 'A123456789', '88001234', 'HT202609030001', '沪A'],
    ['20260918', '14:10:05', '510300', '沪深300ETF', '证券卖出', '4.125', '2000', '8250.00', '8248.92', '1.00', '0.00', '0.08', '0.00', 'A123456789', '88001234', 'HT202609180002', '沪A']
  ],
  cmb_sec_cn: [
    ['2026-10-09', '09:31:00', '银证转入', '', '', '0.00', '0', '0.00', '50000.00', '0.00', '0.00', '0.00', '0.00', '0.00', 'CMB20261009001', '人民币'],
    ['2026-10-09', '10:22:15', '证券买入', '000858.SZ', '五粮液', '135.60', '200', '27120.00', '-27125.95', '4.34', '0.00', '0.27', '0.92', '0.42', 'CMB20261009002', '人民币']
  ],
  citic_cn: [
    ['2026/10/15', '上海A', '600036', '招商银行', '证券卖出', '500', '38.40', '19200.00', '19186.17', '3.84', '9.60', '0.19', '0.20', 'CITIC2026101501', 'CNY'],
    ['2026/10/16', '北交所', '920002', '北交所示范', '证券买入', '300', '18.50', '5550.00', '-5551.80', '1.50', '0.00', '0.10', '0.20', 'CITIC2026101602', 'CNY']
  ],
  tiantian_fund: [
    ['2026-11-02', '2026-11-03', '110011', '易方达中小盘', '申购', '确认成功', '4992.50', '1248.12', '4.0000', '7.50', '天天基金App', 'TT-001']
  ],
  alipay_fund: [
    ['2026-11-02', '110011', '易方达中小盘', '买入', '已确认', '5000.00', '1248.12', '4.0000', '7.50', 'ALP-001']
  ],
  wechat_lct: [
    ['2026-11-02 14:10:00', '2026-11-03', '110011', '易方达中小盘', '买入', '已确认', '5000.00', '1248.12', '4.0000', '7.50', 'WXLCT20261102001', '现金分红'],
    ['2026-11-05 15:20:00', '', '000311', '景顺长城沪深300', '定投', '待确认', '1000.00', '', '', '0.00', 'WXLCT20261105002', '红利再投']
  ],
  danjuan_fund: [
    ['2026-11-12', '2026-11-13', '519736', '交银新成长', '螺丝钉指数定投', '计划买入', '确认成功', '2000.00', '1997.00', '665.67', '3.0000', '3.00', 'DJ202611120001'],
    ['2026-11-20', '2026-11-20', '161005', '富国天惠成长', '核心宽基组合', '红利再投', '确认成功', '0.00', '156.80', '62.72', '2.5000', '0.00', 'DJ202611200002']
  ],
  okx_spot: [
    ['2026-10-15 12:00:00', 'BTC-USD', 'SPOT', '买入', '65000.00', '0.05', '3250.00', '3.25', 'USD', 'OKX-001']
  ],
  binance_spot: [
    ['2026-10-15 12:00:00', 'BTCUSD', 'BUY', '65000.00', '0.05BTC', '3250.00USD', '3.25USD']
  ]
}

export function generateImportSampleCsv(presetId: ImportPresetId): ImportSampleCsvTemplate {
  const preset = IMPORT_PRESETS[presetId] ?? IMPORT_PRESETS.generic
  const headers = [...preset.sampleHeaders]
  const sampleRows = PRESET_SAMPLE_ROWS[preset.id] ?? PRESET_SAMPLE_ROWS.generic
  const escapeCell = (v: string): string =>
    /[,"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
  const lines = [
    headers.map(escapeCell).join(','),
    ...sampleRows.map((row) => row.map(escapeCell).join(','))
  ]
  return {
    presetId: preset.id,
    presetName: preset.name,
    fileName: `gildstep-sample-${preset.id}.csv`,
    headers,
    csvText: lines.join('\n'),
    notes: preset.notes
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
