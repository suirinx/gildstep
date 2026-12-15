import { describe, expect, it } from 'vitest'
import { getQuoteDataSources, QUOTE_DATA_SOURCES } from '../../src/main/services/quotes/adapters'
import {
  BUILTIN_13F_FILERS,
  BUILTIN_INTEL_FEEDS,
  getBuiltin13fFilers,
  getBuiltinIntelFeeds,
  getIntelDisclaimer,
  getSec13fWeightScopeNote,
  parseSec13fInfoTableXml,
  SEC_13F_WEIGHT_SCOPE_NOTE
} from '../../src/shared/engine/intel'
import { parseFundDisclosureCsv } from '../../src/shared/engine/lookthrough'
import { INTEL_DISCLAIMER_TEXT } from '../../src/shared/types/domain'
import { getAppLocale, setAppLocale } from '../../src/shared/i18n'

describe('market display text', () => {
  it('localizes catalogs without changing source IDs, endpoints or filing identifiers', () => {
    const quotes = getQuoteDataSources('en')
    const feeds = getBuiltinIntelFeeds('en')
    const filers = getBuiltin13fFilers('en')
    expect(quotes.map(({ id, url }) => [id, url])).toEqual(
      QUOTE_DATA_SOURCES.map(({ id, url }) => [id, url])
    )
    expect(feeds.map(({ id, url }) => [id, url])).toEqual(
      BUILTIN_INTEL_FEEDS.map(({ id, url }) => [id, url])
    )
    expect(filers.map(({ id, cik }) => [id, cik])).toEqual(
      BUILTIN_13F_FILERS.map(({ id, cik }) => [id, cik])
    )
    expect(JSON.stringify([quotes, feeds, filers, getIntelDisclaimer('en')])).not.toMatch(/\p{Script=Han}/u)
    expect(getIntelDisclaimer('zh-CN')).toBe(INTEL_DISCLAIMER_TEXT)
    expect(quotes.find(({ id }) => id === 'eastmoney_otc_nav')?.attribution).toContain('DWJZ')
  })

  it('recognizes Chinese CSV headers in English and preserves source text and basis points', () => {
    const csv = '证券代码,证券名称,占基金资产净值比例\n510300,沪深300ETF,8.50%'
    const result = parseFundDisclosureCsv(csv, 'en')
    expect(result).toEqual(parseFundDisclosureCsv(csv, 'zh-CN'))
    expect(result.coverageBps).toBe(850)
    expect(result.holdings[0].underlyingName).toBe('沪深300ETF')
    expect(parseFundDisclosureCsv('', 'en').errors[0]).toContain('empty')
    const overweight = 'symbol,weight_pct\nABC,55%\nXYZ,50%'
    expect(parseFundDisclosureCsv(overweight, 'en').errors[0]).toContain('100.00%')
  })

  it('keeps the stored 13F scope stable across display languages', () => {
    const previous = getAppLocale()
    const meta = { cik: '0001067983', filerName: 'Example', reportPeriod: '2026-03-31', disclosedAt: '2026-05-15' }
    try {
      setAppLocale('en')
      const stored = parseSec13fInfoTableXml('<informationTable/>', meta)
      expect(stored.weightScopeNote).toBe(SEC_13F_WEIGHT_SCOPE_NOTE)
      expect(getSec13fWeightScopeNote()).toContain('disclosed')
      const notice = parseSec13fInfoTableXml('<formType>13F-NT</formType>', meta, 'en')
      expect(notice.isNoticeOnly).toBe(true)
      expect(notice.weightScopeNote).toContain('does not imply liquidation')
    } finally {
      setAppLocale(previous)
    }
  })
})
