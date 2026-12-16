// Layer-1 Offline Bidirectional Real-Time News & Filing Translator Core for Gildstep v1.0.0.
// Provides pure deterministic language detection, translation need checks, complete SEC 8-K
// item code translations, EastMoney QDII quota status translations, structured SEC/earnings/dividend
// catalyst title templates (with authentic US name protection), and deterministic cache keys.
// Zero Electron, DOM, SQLite, or Node-FS dependencies.

import {
  protectUsStockNamesForTranslation,
  restoreProtectedUsStockNames
} from './usStockNamePolicy'

export type TranslationTargetLocale = 'zh-CN' | 'en'
export type DetectedTextLanguage = 'zh' | 'en' | 'other'
export type ContentTranslationStatus =
  | 'native'
  | 'l1_template'
  | 'cached'
  | 'translated'
  | 'untranslated'

const HAN_GLOBAL_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g
const LATIN_GLOBAL_RE = /[A-Za-z]/g

/**
 * Detects whether text is primarily Chinese (`zh`), English (`en`), or `other` (numeric/symbolic).
 */
export function detectTextLanguage(text: string): DetectedTextLanguage {
  if (!text || text.trim().length === 0) return 'other'
  const hanCount = (text.match(HAN_GLOBAL_RE) ?? []).length
  const latinCount = (text.match(LATIN_GLOBAL_RE) ?? []).length
  if (hanCount === 0 && latinCount === 0) return 'other'
  if (hanCount === 0) return 'en'
  if (latinCount === 0) return 'zh'
  // Chinese prose frequently contains US tickers/acronyms (e.g. "NVIDIA Q4财报超预期")
  if (hanCount >= 2 && hanCount * 3 >= latinCount) return 'zh'
  if (latinCount > hanCount * 3) return 'en'
  return hanCount >= latinCount ? 'zh' : 'en'
}

/**
 * Determines whether `text` requires translation to satisfy Scheme A purity for `targetLocale`.
 * - In `en` mode: ANY Han character requires translation so zero stray Chinese leaks into English UI.
 * - In `zh-CN` mode: English sentences/headlines (non-trivial Latin words beyond tickers/numbers) require translation.
 */
export function needsTranslation(
  text: string,
  targetLocale: TranslationTargetLocale
): boolean {
  const trimmed = text.trim()
  if (!trimmed) return false
  const hanCount = (trimmed.match(HAN_GLOBAL_RE) ?? []).length
  if (targetLocale === 'en') {
    return hanCount > 0
  }

  // targetLocale === 'zh-CN':
  // Strip protected US company names & tickers first so pure ticker labels like "NVIDIA Corp. (NVDA)" do not trigger translation!
  const { protectedText } = protectUsStockNamesForTranslation(trimmed)
  const stripped = protectedText.replace(/__GSUS\d+__/g, '').trim()
  const remainingHan = (stripped.match(HAN_GLOBAL_RE) ?? []).length
  const remainingLatinWords = (stripped.match(/[A-Za-z]{2,}/g) ?? []).filter(
    (w) => !/^(?:ETF|QDII|USD|CNY|HKD|EUR|JPY|GBP|SGD|KRW|SEC|IPO|EPS|YTD|PE|PB|ROE|NAV|TWR|XIRR|Q[1-4]|FY\d{2,4})$/i.test(w)
  )
  if (remainingLatinWords.length === 0) return false
  if (remainingHan === 0) return true
  return remainingLatinWords.length >= 3 && remainingLatinWords.length * 4 > remainingHan
}

// ---------------------------------------------------------------------------
// L1 Deterministic SEC Form 8-K Item Code Translations (All Standard Sections)
// ---------------------------------------------------------------------------

const SEC_8K_ITEM_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  '1.01': { zh: '签署重大最终协议', en: 'Entry into a Material Definitive Agreement' },
  '1.02': { zh: '终止重大最终协议', en: 'Termination of a Material Definitive Agreement' },
  '1.03': { zh: '破产或接管程序', en: 'Bankruptcy or Receivership' },
  '1.04': { zh: '矿山安全披露', en: 'Mine Safety Reporting' },
  '1.05': { zh: '重大网络安全事件', en: 'Material Cybersecurity Incidents' },
  '2.01': { zh: '完成资产收购或处置', en: 'Completion of Acquisition or Disposition of Assets' },
  '2.02': { zh: '经营业绩与财务状况（财报）', en: 'Results of Operations and Financial Condition' },
  '2.03': { zh: '新增直接财务债务或表外安排', en: 'Creation of a Direct Financial Obligation' },
  '2.04': { zh: '触发债务加速到期或增加事件', en: 'Triggering Events Accelerating Financial Obligation' },
  '2.05': { zh: '退出或处置活动相关费用', en: 'Costs Associated with Exit or Disposal Activities' },
  '2.06': { zh: '重大资产减值', en: 'Material Impairments' },
  '3.01': { zh: '退市通知或上市规则不合规', en: 'Notice of Delisting or Listing Rule Failure' },
  '3.02': { zh: '未注册股权证券出售', en: 'Unregistered Sales of Equity Securities' },
  '3.03': { zh: '证券持有人权利重大变更', en: 'Material Modification to Rights of Security Holders' },
  '4.01': { zh: '变更注册会计师事务所', en: "Changes in Registrant's Certifying Accountant" },
  '4.02': { zh: '既往财报不可依赖（重述警示）', en: 'Non-Reliance on Previously Issued Financial Statements' },
  '5.01': { zh: '公司控制权变更', en: 'Changes in Control of Registrant' },
  '5.02': { zh: '董事或高管任免变动', en: 'Departure/Election of Directors or Principal Officers' },
  '5.03': { zh: '公司章程或财年修订', en: 'Amendments to Articles of Incorporation or Bylaws' },
  '5.04': { zh: '员工持股计划交易禁售期暂停', en: 'Temporary Suspension of Employee Benefit Plan Trading' },
  '5.05': { zh: '商业道德准则修订或豁免', en: 'Amendments or Waiver to Code of Ethics' },
  '5.06': { zh: '空壳公司状态变更', en: 'Change in Shell Company Status' },
  '5.07': { zh: '股东大会表决结果', en: 'Submission of Matters to a Vote of Security Holders' },
  '5.08': { zh: '股东董事提名事项', en: 'Shareholder Director Nominations' },
  '7.01': { zh: '公平披露法规（Reg FD）公告', en: 'Regulation FD Disclosure' },
  '8.01': { zh: '其他重大事项公告', en: 'Other Events' },
  '9.01': { zh: '财务报表及附件', en: 'Financial Statements and Exhibits' }
}

export function translateSec8kItemLabel(
  code: string,
  locale: TranslationTargetLocale
): string {
  const normalized = code.trim().replace(/^Item\s*/i, '')
  const entry = SEC_8K_ITEM_LABELS[normalized]
  if (entry) {
    return locale === 'zh-CN' ? entry.zh : entry.en
  }
  return locale === 'zh-CN' ? `SEC 8-K 事项 ${normalized}` : `SEC 8-K Item ${normalized}`
}

// ---------------------------------------------------------------------------
// L1 Deterministic EastMoney / QDII Fund Purchase Quota Status Translator
// ---------------------------------------------------------------------------

export function translateEastmoneyQuotaStatus(
  sgzt: string,
  locale: TranslationTargetLocale
): string {
  const raw = sgzt.trim()
  const lower = raw.toLowerCase()
  if (!raw) return locale === 'zh-CN' ? '状态未知' : 'Status Unknown'

  if (
    raw.includes('限制大额') ||
    raw.includes('暂停大额') ||
    raw.includes('限大额') ||
    raw.includes('限额') ||
    lower === 'limited' ||
    lower.includes('limit')
  ) {
    return locale === 'zh-CN' ? '限额申购' : 'Limited Subscription'
  }
  if (raw.includes('暂停申购') || raw.includes('暂停交易') || lower === 'suspended' || lower.includes('suspend')) {
    return locale === 'zh-CN' ? '暂停申购' : 'Subscription Suspended'
  }
  if (raw.includes('开放申购') || lower === 'open') {
    return locale === 'zh-CN' ? '开放申购' : 'Open for Subscription'
  }
  if (raw.includes('封闭') || lower === 'closed') {
    return locale === 'zh-CN' ? '封闭期' : 'Closed Period'
  }
  if (raw.includes('场内交易') || lower.includes('exchange')) {
    return locale === 'zh-CN' ? '场内交易' : 'Exchange Traded'
  }
  return locale === 'zh-CN' ? raw : 'Subscription Status'
}

// ---------------------------------------------------------------------------
// L1 Deterministic Structured SEC Filing & Catalyst Title Translator
// ---------------------------------------------------------------------------

const SEC_FORM_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  '8-K': { zh: 'SEC 8-K 重大事项公告', en: 'SEC Form 8-K Current Report' },
  '10-Q': { zh: 'SEC 10-Q 季度财报', en: 'SEC Form 10-Q Quarterly Report' },
  '10-K': { zh: 'SEC 10-K 年度财报', en: 'SEC Form 10-K Annual Report' },
  '6-K': { zh: 'SEC 6-K 境外发行人重大公告', en: 'SEC Form 6-K Foreign Issuer Report' },
  '20-F': { zh: 'SEC 20-F 境外发行人年报', en: 'SEC Form 20-F Foreign Annual Report' },
  '13F': { zh: 'SEC 13F 机构季度持仓披露', en: 'SEC Form 13F Institutional Holdings' },
  '13F-HR': { zh: 'SEC 13F 机构季度持仓披露', en: 'SEC Form 13F-HR Institutional Holdings' },
  '4': { zh: 'SEC Form 4 内部人持股变动', en: 'SEC Form 4 Insider Trading Filing' },
  'S-1': { zh: 'SEC S-1 上市注册文件', en: 'SEC Form S-1 Registration Statement' },
  'DEF 14A': { zh: 'SEC 股东大会委托书公告', en: 'SEC DEF 14A Proxy Statement' }
}

/**
 * L1 zero-latency offline translator for structured financial filing & catalyst titles.
 * Always protects authentic US company names & tickers verbatim.
 * Returns `null` when the title is unstructured free-text prose (signaling L2 cache / L3 online fallback).
 */
export function translateStructuredCatalystTitle(
  title: string,
  locale: TranslationTargetLocale
): string | null {
  const trimmed = title.trim()
  if (!trimmed) return null

  const { protectedText, tokens } = protectUsStockNamesForTranslation(trimmed)

  // Pattern 1: SEC Form 8-K with optional Item X.XX (e.g. "NVIDIA Corp. Form 8-K - Item 2.02" or "NVDA Form 8-K (Item 2.02, 7.01)")
  const sec8kMatch = /^(.*?)\b(?:SEC\s+)?(?:Form\s+)?(8-K)(?:\s*(?:[-:|—]\s*|\(\s*)(?:Items?\s*)?(\d\.\d{2})(?:,\s*(?:Items?\s*)?(\d\.\d{2}))?\s*\)?)?$/i.exec(
    protectedText
  )
  if (sec8kMatch) {
    const prefix = sec8kMatch[1].trim().replace(/[-:|—]+$/, '').trim()
    const item1 = sec8kMatch[3]
    const item2 = sec8kMatch[4]
    const formLabel = locale === 'zh-CN' ? SEC_FORM_LABELS['8-K'].zh : SEC_FORM_LABELS['8-K'].en
    const itemsText = [item1, item2]
      .filter((c): c is string => Boolean(c))
      .map((c) => translateSec8kItemLabel(c, locale))
      .join(locale === 'zh-CN' ? '、' : ', ')
    const assembled = itemsText
      ? `${prefix ? `${prefix} ` : ''}${formLabel}：${itemsText}`
      : `${prefix ? `${prefix} ` : ''}${formLabel}`
    const normalized = locale === 'en' ? assembled.replace(/：/g, ': ') : assembled
    return restoreProtectedUsStockNames(normalized, tokens)
  }

  // Pattern 2: Other standard SEC filings (10-Q, 10-K, 6-K, 20-F, 13F, 13F-HR, DEF 14A, S-1, Form 4)
  const secFormMatch = /^(.*?)\b(?:SEC\s+)?(?:Form\s+)?(10-Q|10-K|6-K|20-F|13F-HR|13F|DEF\s+14A|S-1|4)\b(?:\s*[-:|—]\s*(.*))?$/i.exec(
    protectedText
  )
  if (secFormMatch) {
    const prefix = secFormMatch[1].trim().replace(/[-:|—]+$/, '').trim()
    const rawForm = secFormMatch[2].toUpperCase().replace(/\s+/g, ' ')
    const tail = secFormMatch[3]?.trim() ?? ''
    const labelEntry = SEC_FORM_LABELS[rawForm]
    if (labelEntry && (!tail || /^(?:Q[1-4]|FY\d{2,4}|\d{4}|Annual|Quarterly|Report|Filing|\d{4}-\d{2}-\d{2})$/i.test(tail))) {
      const formLabel = locale === 'zh-CN' ? labelEntry.zh : labelEntry.en
      const suffix = tail ? (locale === 'zh-CN' ? `（${tail}）` : ` (${tail})`) : ''
      const assembled = `${prefix ? `${prefix} ` : ''}${formLabel}${suffix}`
      return restoreProtectedUsStockNames(assembled, tokens)
    }
  }

  // Pattern 3: Structured Earnings / Dividend / Split announcements (EN -> ZH)
  if (locale === 'zh-CN') {
    const earningsMatch = /^(.*?)\s+(Q[1-4]\s*\d{4}|FY\d{2,4})?\s*(?:Earnings(?:\s+Release|\s+Call|\s+Report)?)$/i.exec(
      protectedText
    )
    if (earningsMatch && earningsMatch[1].trim().length > 0) {
      const period = earningsMatch[2]?.trim()
      const assembled = period
        ? `${earningsMatch[1].trim()} ${period} 财报发布`
        : `${earningsMatch[1].trim()} 财报发布`
      return restoreProtectedUsStockNames(assembled, tokens)
    }

    const divMatch = /^(.*?)\s+(?:Cash\s+)?Dividend(?:\s+Declaration|\s+Announcement|\s+Ex-Date)?$/i.exec(
      protectedText
    )
    if (divMatch && divMatch[1].trim().length > 0) {
      return restoreProtectedUsStockNames(`${divMatch[1].trim()} 现金分红公告`, tokens)
    }

    const splitMatch = /^(.*?)\s+Stock\s+Split(?:\s+Announcement)?$/i.exec(protectedText)
    if (splitMatch && splitMatch[1].trim().length > 0) {
      return restoreProtectedUsStockNames(`${splitMatch[1].trim()} 拆股公告`, tokens)
    }
  }

  // Pattern 4: Structured Chinese announcements (ZH -> EN)
  if (locale === 'en') {
    const zhAnnual = /^(.*?)(?:(\d{4})年)?(?:年度报告|年报)(?:摘要)?$/.exec(protectedText)
    if (zhAnnual && zhAnnual[1].trim().length > 0 && !/[\u3400-\u9fff]/.test(zhAnnual[1])) {
      const yr = zhAnnual[2] ? `${zhAnnual[2]} ` : ''
      return restoreProtectedUsStockNames(`${zhAnnual[1].trim()} ${yr}Annual Report`, tokens)
    }
    const zhQuarter = /^(.*?)(?:(\d{4})年)?第([一二三四1-4])季度报告$/.exec(protectedText)
    if (zhQuarter && zhQuarter[1].trim().length > 0 && !/[\u3400-\u9fff]/.test(zhQuarter[1])) {
      const qMap: Record<string, string> = { 一: '1', 二: '2', 三: '3', 四: '4' }
      const qNum = qMap[zhQuarter[3]] ?? zhQuarter[3]
      const yr = zhQuarter[2] ? `${zhQuarter[2]} ` : ''
      return restoreProtectedUsStockNames(`${zhQuarter[1].trim()} ${yr}Q${qNum} Quarterly Report`, tokens)
    }
    const zhDiv = /^(.*?)(?:季度)?(?:现金分红|分红派息|利润分配)(?:实施)?(?:公告)?$/.exec(protectedText)
    if (zhDiv && zhDiv[1].trim().length > 0 && !/[\u3400-\u9fff]/.test(zhDiv[1])) {
      return restoreProtectedUsStockNames(`${zhDiv[1].trim()} Cash Dividend Announcement`, tokens)
    }
    const zhQuarterlyEarnings = /^(.*?)(?:季度财报|季度业绩(?:快报|预告|公告)?)$/.exec(protectedText)
    if (zhQuarterlyEarnings && zhQuarterlyEarnings[1].trim().length > 0 && !/[\u3400-\u9fff]/.test(zhQuarterlyEarnings[1])) {
      return restoreProtectedUsStockNames(`${zhQuarterlyEarnings[1].trim()} Quarterly Earnings Report`, tokens)
    }
    const zhSec8k = /^(.*?)SEC\s*8-K\s*重大事项公告(?:[：:]\s*(.*))?$/.exec(protectedText)
    if (zhSec8k && !/[\u3400-\u9fff]/.test(zhSec8k[1])) {
      const prefix = zhSec8k[1].trim()
      return restoreProtectedUsStockNames(
        `${prefix ? `${prefix} ` : ''}SEC Form 8-K Current Report`,
        tokens
      )
    }
  }

  return null
}

// ---------------------------------------------------------------------------
// Deterministic Zero-Dependency Translation Cache Key Hash (128-bit FNV-1a pair)
// ---------------------------------------------------------------------------

function fnv1a64Hex(input: string, seed: bigint): string {
  let hash = seed
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i))
    hash = (hash * prime) & mask
  }
  return hash.toString(16).padStart(16, '0')
}

export function hashTranslationSource(text: string): string {
  const normalized = text.trim().replace(/\s+/g, ' ')
  const h1 = fnv1a64Hex(normalized, 0xcbf29ce484222325n)
  const h2 = fnv1a64Hex(`gildstep-tr-v1:${normalized}`, 0x84222325cbf29ce4n)
  return `${h1}${h2}`
}

export function hashTranslationKey(
  text: string,
  targetLocale: TranslationTargetLocale
): string {
  return `${targetLocale}:${hashTranslationSource(text)}`
}
