import { describe, expect, it } from 'vitest'
import {
  assertShareCardHasNoMonetaryAmounts,
  buildShareCardWhitelistPayload
} from '../../src/shared/engine/shareCard'
import { INTEL_DISCLAIMER_TEXT } from '../../src/shared/types/domain'

describe('Privacy-Safe Share Card Whitelist Engine', () => {
  it('builds strictly whitelisted percentage/normalized-NAV payload and never leaks raw monetary amounts', () => {
    // Unique canary monetary amounts (minor units) that must NEVER appear in the output
    const canaryPortfolioMinor = 876_543_219 // 8,765,432.19
    const canaryEquityMinor = 525_925_931 // 5,259,259.31
    const canaryCashMinor = 350_617_288 // 3,506,172.88

    const payload = buildShareCardWhitelistPayload({
      title: '2026 Q2 组合复盘',
      subtitle: '全球股债平衡',
      generatedDate: '2026-05-15',
      scopeLabel: '纯金融投资组合',
      portfolioReturnPct: 14.286,
      xirrPct: 16.412,
      maxDrawdownPct: -6.125,
      benchmarkName: '沪深300',
      benchmarkReturnPct: 8.104,
      rawNavPoints: [
        { date: '2026-01-02', portfolioValue: canaryPortfolioMinor, benchmarkValue: 3800 },
        { date: '2026-05-15', portfolioValue: canaryPortfolioMinor * 1.14286, benchmarkValue: 4108 }
      ],
      rawAllocations: [
        { label: '股票资产', valueBaseMinor: canaryEquityMinor, color: '#2563eb' },
        { label: '现金与固收', valueBaseMinor: canaryCashMinor, color: '#10b981' }
      ],
      customNote: '坚持长期定投与再平衡'
    })

    expect(payload.disclaimer).toBe(INTEL_DISCLAIMER_TEXT)
    expect(payload.portfolioReturnPct).toBe(14.29)
    expect(payload.benchmarkReturnPct).toBe(8.1)
    expect(payload.alphaPct).toBe(6.19)
    expect(payload.normalizedNavCurve[0].portfolioNav).toBe(1)
    expect(payload.normalizedNavCurve[0].benchmarkNav).toBe(1)
    expect(payload.normalizedNavCurve[1].portfolioNav).toBeCloseTo(1.1429, 4)
    expect(payload.allocationSlices).toEqual([
      { label: '股票资产', weightPct: 60, color: '#2563eb' },
      { label: '现金与固收', weightPct: 40, color: '#10b981' }
    ])

    // Self-audit MUST pass with zero canary leakage
    const audit = assertShareCardHasNoMonetaryAmounts(payload, [
      canaryPortfolioMinor,
      canaryEquityMinor,
      canaryCashMinor
    ])
    expect(audit).toEqual({ ok: true })

    const serialized = JSON.stringify(payload)
    expect(serialized).not.toContain('876543219')
    expect(serialized).not.toContain('8765432.19')
    expect(serialized).not.toContain('8,765,432.19')
    expect(serialized).not.toContain('5259259.31')
  })

  it('throws when a forbidden raw monetary figure or unwhitelisted key leaks into the payload', () => {
    const leaked = buildShareCardWhitelistPayload({
      generatedDate: '2026-05-15',
      scopeLabel: '纯金融投资组合',
      portfolioReturnPct: 10,
      xirrPct: 10,
      maxDrawdownPct: -2,
      rawNavPoints: [{ date: '2026-05-15', portfolioValue: 1_234_567 }],
      rawAllocations: [{ label: 'Equity', valueBaseMinor: 1_234_567, color: '#000000' }],
      customNote: '我的总资产 987,654.32 元'
    })

    expect(() => assertShareCardHasNoMonetaryAmounts(leaked, [98_765_432])).toThrow(
      /privacy audit failed/i
    )

    const withExtraKey = {
      ...leaked,
      customNote: null,
      netWorthMinor: 98_765_432
    }
    expect(() =>
      assertShareCardHasNoMonetaryAmounts(
        withExtraKey as unknown as typeof leaked,
        []
      )
    ).toThrow(/whitelist violation/i)
  })

  it('[P1-05] uses structured field auditing: zero false positives on dates/percentages/NAV/index names, rejects nested extra keys, and never echoes raw amounts in errors', () => {
    const cleanPayload = buildShareCardWhitelistPayload({
      title: '2026 Q2 组合复盘',
      subtitle: '2026年5月15日 满仓 100% 股债配置',
      generatedDate: '2026-05-15',
      scopeLabel: '纯金融投资组合',
      portfolioReturnPct: 100, // numerically matches ¥100.00 (10_000 minor)
      xirrPct: 15.25, // numerically matches 1525 minor
      maxDrawdownPct: -12.34,
      benchmarkName: '沪深300', // numerically matches ¥300.00 (30_000 minor)
      benchmarkReturnPct: 10,
      rawNavPoints: [
        { date: '2026-01-02', portfolioValue: 202_600, benchmarkValue: 3000 },
        { date: '2026-05-15', portfolioValue: 231_551.54, benchmarkValue: 3300 } // nav 1.1429
      ],
      rawAllocations: [{ label: '核心权益', valueBaseMinor: 202_600, color: '#2563eb' }], // weightPct: 100
      customNote: '2026-05-15 收益 +15.25%，年度目标 100%'
    })

    // Forbidden figures colliding with year 2026, pct 100, index 300, pct 15.25, nav 1.1429 must NOT false-positive!
    expect(
      assertShareCardHasNoMonetaryAmounts(cleanPayload, [202_600, 10_000, 30_000, 1525, 114_290])
    ).toEqual({ ok: true })

    // Genuine monetary leakage in customNote MUST throw naming ONLY the field and NEVER echoing raw digits
    const leakedNotePayload = {
      ...cleanPayload,
      customNote: '当前净资产 987,654.32 元'
    }
    let caughtError: Error | null = null
    try {
      assertShareCardHasNoMonetaryAmounts(leakedNotePayload, [98_765_432])
    } catch (err) {
      caughtError = err as Error
    }
    expect(caughtError).not.toBeNull()
    expect(caughtError!.message).toMatch(/privacy audit failed/i)
    expect(caughtError!.message).toContain('customNote')
    expect(caughtError!.message).not.toContain('987,654.32')
    expect(caughtError!.message).not.toContain('987654')

    // Nested unwhitelisted keys inside normalizedNavCurve & allocationSlices MUST fail whitelist check
    const badNavPayload = {
      ...cleanPayload,
      normalizedNavCurve: [
        {
          ...cleanPayload.normalizedNavCurve[0],
          rawAmountMinor: 202_600
        }
      ]
    }
    expect(() =>
      assertShareCardHasNoMonetaryAmounts(
        badNavPayload as unknown as typeof cleanPayload,
        []
      )
    ).toThrow(/whitelist violation.*normalizedNavCurve\[0\]\.rawAmountMinor/i)

    const badSlicePayload = {
      ...cleanPayload,
      allocationSlices: [
        {
          ...cleanPayload.allocationSlices[0],
          valueBaseMinor: 202_600
        }
      ]
    }
    expect(() =>
      assertShareCardHasNoMonetaryAmounts(
        badSlicePayload as unknown as typeof cleanPayload,
        []
      )
    ).toThrow(/whitelist violation.*allocationSlices\[0\]\.valueBaseMinor/i)

    // Decimals like 1234.56 (4-digit.2-digit) and 99.99 (<100 major) MUST ALWAYS be caught and never echoed!
    let err1234: Error | null = null
    try {
      assertShareCardHasNoMonetaryAmounts(
        { ...cleanPayload, customNote: '当前实盘金额 1234.56 元' },
        [123_456]
      )
    } catch (err) {
      err1234 = err as Error
    }
    expect(err1234).not.toBeNull()
    expect(err1234!.message).toMatch(/privacy audit failed.*customNote/i)
    expect(err1234!.message).not.toContain('1234.56')

    let err99: Error | null = null
    try {
      assertShareCardHasNoMonetaryAmounts(
        { ...cleanPayload, customNote: '零钱余额 99.99 元' },
        [9999]
      )
    } catch (err) {
      err99 = err as Error
    }
    expect(err99).not.toBeNull()
    expect(err99!.message).toMatch(/privacy audit failed.*customNote/i)
    expect(err99!.message).not.toContain('99.99')

    // Currency-marked small integers (¥99, ¥ 99, 99元) are caught without echoing digits, while dates/years/percentages pass cleanly
    for (const noteText of ['余额 ¥99', '余额 ¥ 99', '零花钱 99元']) {
      let caughtSmall: Error | null = null
      try {
        assertShareCardHasNoMonetaryAmounts({ ...cleanPayload, customNote: noteText }, [9900])
      } catch (err) {
        caughtSmall = err as Error
      }
      expect(caughtSmall).not.toBeNull()
      expect(caughtSmall!.message).toMatch(/privacy audit failed.*customNote/i)
      expect(caughtSmall!.message).not.toContain('99')
    }
  })
})
