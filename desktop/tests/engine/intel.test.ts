import { describe, expect, it } from 'vitest'
import {
  BUILTIN_13F_FILERS,
  BUILTIN_INTEL_FEEDS,
  SEC_13F_WEIGHT_SCOPE_NOTE,
  computeKolSimulation,
  matchLocalHoldingKeywords,
  parseCustomKolTemplateText,
  parseSafeRssAtomXml,
  parseSec13fInfoTableXml
} from '../../src/shared/engine/intel'
import {
  CURRENT_SCHEMA_VERSION,
  INTEL_DISCLAIMER_TEXT,
  type KolPortfolioRecord
} from '../../src/shared/types/domain'

describe('Market Intel & Community Signals Engine', () => {
  it('locks CURRENT_SCHEMA_VERSION to canonical v1 with Market Intel & KOL tables included', () => {
    expect(CURRENT_SCHEMA_VERSION).toBe(1)
  })
  it('provides 4 built-in clean/official feeds and 4 built-in public 13F filers', () => {
    expect(BUILTIN_INTEL_FEEDS).toHaveLength(4)
    for (const feed of BUILTIN_INTEL_FEEDS) {
      expect(feed.url.startsWith('https://')).toBe(true)
      expect(feed.licenseNote.length).toBeGreaterThan(10)
    }

    expect(BUILTIN_13F_FILERS).toHaveLength(4)
    const ciks = BUILTIN_13F_FILERS.map((f) => f.cik)
    expect(ciks).toContain('0001067983')
    expect(ciks).toContain('0001759760')
    expect(ciks).toContain('0001350694')
    expect(ciks).toContain('0001709323')
  })

  it('strictly rejects XML containing DOCTYPE or ENTITY declarations (XXE protection)', () => {
    const xxeRss = `<?xml version="1.0"?>
      <!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
      <rss><channel><item><title>&xxe;</title><link>https://example.com/a</link></item></channel></rss>`

    expect(() =>
      parseSafeRssAtomXml(xxeRss, {
        feedId: 'feed-test',
        feedName: 'Test Feed',
        region: 'global'
      })
    ).toThrow(/XXE|DOCTYPE|ENTITY/i)

    const xxe13f = `<?xml version="1.0"?><!ENTITY foo "bar"><informationTable></informationTable>`
    expect(() =>
      parseSec13fInfoTableXml(xxe13f, {
        cik: '0001067983',
        filerName: 'Berkshire',
        reportPeriod: '2026-03-31',
        disclosedAt: '2026-05-15'
      })
    ).toThrow(/XXE|DOCTYPE|ENTITY/i)
  })

  it('parses RSS 2.0 and Atom into pure plain text, strips HTML/scripts/imgs, and enforces https links only', () => {
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <item>
            <title><![CDATA[<b>AAPL</b> beats Q1 estimates <img src="https://evil.com/px.gif"/>]]></title>
            <link>https://finance.yahoo.com/news/aapl-q1</link>
            <description><![CDATA[<script>alert(1)</script><p>Apple &amp; NVDA rally &lt;img src=x onerror=alert(1)&gt; strongly.</p>]]></description>
            <pubDate>Thu, 14 May 2026 12:00:00 GMT</pubDate>
          </item>
          <item>
            <title>Insecure HTTP item must be dropped</title>
            <link>http://insecure.example.com/article</link>
            <description>Should not appear</description>
          </item>
          <item>
            <title>Javascript link must be dropped</title>
            <link>javascript:alert(1)</link>
            <description>Should not appear</description>
          </item>
        </channel>
      </rss>`

    const items = parseSafeRssAtomXml(rssXml, {
      feedId: 'feed-yahoo',
      feedName: 'Yahoo Finance',
      region: 'global',
      fetchedAt: '2026-05-15T00:00:00.000Z'
    })

    expect(items).toHaveLength(1)
    expect(items[0].title).toBe('AAPL beats Q1 estimates')
    expect(items[0].summaryText).toBe('Apple & NVDA rally strongly.')
    expect(items[0].summaryText).not.toMatch(/<|>|script|img/i)
    expect(items[0].linkUrl).toBe('https://finance.yahoo.com/news/aapl-q1')

    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>国家统计局发布 4 月 CPI 数据</title>
          <link rel="alternate" href="https://www.stats.gov.cn/sj/zxfb/202605/t20260510.html"/>
          <summary>&lt;div&gt;贵州茅台所属消费板块企稳回升&lt;/div&gt;</summary>
          <updated>2026-05-10T01:30:00Z</updated>
        </entry>
      </feed>`

    const atomItems = parseSafeRssAtomXml(atomXml, {
      feedId: 'feed-nbs',
      feedName: '国家统计局',
      region: 'cn',
      fetchedAt: '2026-05-15T00:00:00.000Z'
    })
    expect(atomItems).toHaveLength(1)
    expect(atomItems[0].summaryText).toBe('贵州茅台所属消费板块企稳回升')
    expect(atomItems[0].linkUrl).toBe('https://www.stats.gov.cn/sj/zxfb/202605/t20260510.html')
  })

  it('matches local holding & watchlist keywords with boundary awareness (100% local)', () => {
    const items = parseSafeRssAtomXml(
      `<rss><channel>
        <item>
          <title>AAPL and 贵州茅台 lead earnings week</title>
          <link>https://example.com/1</link>
          <description>Strong demand in cloud and consumer sectors.</description>
        </item>
        <item>
          <title>Macro overview with no ticker match</title>
          <link>https://example.com/2</link>
          <description>General discussion about application architecture.</description>
        </item>
      </channel></rss>`,
      { feedId: 'f1', feedName: 'Feed 1', region: 'global' }
    )

    const matched = matchLocalHoldingKeywords(items, [
      { symbol: 'AAPL', name: 'Apple' },
      { symbol: '600519.SH', name: '贵州茅台' },
      { symbol: 'APP', name: 'AppLovin' }
    ])

    expect(matched[0].matchedSymbols).toEqual(['AAPL', '600519.SH'])
    // "APP" must NOT false-match inside "application"
    expect(matched[1].matchedSymbols).toEqual([])
  })

  it('parses SEC 13F XML with 10,000 bps normalization and handles 13F-NT as notice-only without liquidation', () => {
    const infoTableXml = `<?xml version="1.0" encoding="UTF-8"?>
      <ns1:informationTable xmlns:ns1="http://www.sec.gov/edgar/document/thirteenf/informationtable">
        <ns1:infoTable>
          <ns1:nameOfIssuer>APPLE INC</ns1:nameOfIssuer>
          <ns1:cusip>037833100</ns1:cusip>
          <ns1:value>600000</ns1:value>
          <ns1:shrsOrPrnAmt><ns1:sshPrnamt>3000000</ns1:sshPrnamt></ns1:shrsOrPrnAmt>
        </ns1:infoTable>
        <ns1:infoTable>
          <ns1:nameOfIssuer>AMERICAN EXPRESS CO</ns1:nameOfIssuer>
          <ns1:cusip>025816109</ns1:cusip>
          <ns1:value>250000</ns1:value>
        </ns1:infoTable>
        <ns1:infoTable>
          <ns1:nameOfIssuer>COCA COLA CO</ns1:nameOfIssuer>
          <ns1:cusip>191216100</ns1:cusip>
          <ns1:value>150000</ns1:value>
        </ns1:infoTable>
      </ns1:informationTable>`

    const parsed = parseSec13fInfoTableXml(infoTableXml, {
      cik: '0001067983',
      filerName: 'Berkshire Hathaway',
      reportPeriod: '2026-03-31',
      disclosedAt: '2026-05-15'
    })

    expect(parsed.isNoticeOnly).toBe(false)
    expect(parsed.weightScopeNote).toBe(SEC_13F_WEIGHT_SCOPE_NOTE)
    expect(parsed.holdings).toHaveLength(3)
    expect(parsed.holdings[0].symbol).toBe('AAPL')
    expect(parsed.holdings.reduce((acc, h) => acc + h.weightBps, 0)).toBe(10_000)
    expect(parsed.holdings.map((h) => h.weightBps)).toEqual([6000, 2500, 1500])

    const ntResult = parseSec13fInfoTableXml(`<edgarSubmission><formType>13F-NT</formType></edgarSubmission>`, {
      cik: '0001067983',
      filerName: 'Berkshire Subsidiary',
      reportPeriod: '2026-03-31',
      amendmentType: '13F-NT',
      disclosedAt: '2026-05-15'
    })
    expect(ntResult.isNoticeOnly).toBe(true)
    expect(ntResult.holdings).toEqual([])
    expect(ntResult.weightScopeNote).toContain('不代表清仓')
  })

  it('parses custom KOL CSV/TSV template text and runs read-only KOL sandbox simulation with disclaimer', () => {
    const holdings = parseCustomKolTemplateText(`symbol,name,weight_pct
AAPL,Apple Inc,50%
MSFT,Microsoft,30%
510300,沪深300ETF,20%`)

    expect(holdings).toHaveLength(3)
    expect(holdings.reduce((s, h) => s + h.weightBps, 0)).toBe(10_000)
    expect(holdings[2].market).toBe('CN_ETF')

    const kol: KolPortfolioRecord = {
      id: 'kol-1',
      name: 'Test 13F',
      sourceKind: 'sec_13f',
      cik: '0001067983',
      reportPeriod: '2026-03-31',
      accessionNo: '0001067983-26-000012',
      amendmentType: null,
      disclosedAt: '2026-05-15', // Friday -> next tradable weekday is Monday 2026-05-18
      weightScopeNote: SEC_13F_WEIGHT_SCOPE_NOTE,
      sourceUrl: 'https://www.sec.gov/edgar/browse/?CIK=0001067983',
      holdings,
      createdAt: '2026-05-16T00:00:00.000Z',
      updatedAt: '2026-05-16T00:00:00.000Z'
    }

    const sim = computeKolSimulation(
      kol,
      [
        { symbol: 'AAPL', name: 'Apple Inc', valueBaseMinor: 600_000 },
        { symbol: 'NVDA', name: 'NVIDIA', valueBaseMinor: 400_000 }
      ],
      {
        kolPortfolioId: 'kol-1',
        budgetBaseMinor: 10_000_000, // 100,000.00
        feeBps: 15
      }
    )

    expect(sim.disclaimer).toBe(INTEL_DISCLAIMER_TEXT)
    expect(sim.startDateBasis).toBe('post_disclosure_next_tradable')
    expect(sim.simulationStartDate).toBe('2026-05-18')
    expect(sim.frozenBudgetBaseMinor).toBe(10_000_000)
    expect(sim.frozenFeeBps).toBe(15)
    // User has 6000 bps AAPL vs KOL 5000 bps AAPL -> overlap is min(5000, 6000) = 5000 bps
    expect(sim.overlapWithUserBps).toBe(5000)
    const aaplRow = sim.comparisonRows.find((r) => r.symbol === 'AAPL')
    expect(aaplRow?.simulatedAllocBaseMinor).toBe(5_000_000)
    expect(aaplRow?.simulatedEstFeeMinor).toBe(7_500)
  })
})
