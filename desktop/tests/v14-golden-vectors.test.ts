import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeDividendCalendarAndYocV14,
  computeMwrrVsTwrrTimingGap,
  computeThreeFactorAttribution,
  computeTwrrBenchmarkOverlay,
  runMultiFactorStressTestV14,
  simulateLumpSumVsDcaConvergence
} from '../src/shared/engine/v14Analytics'
import {
  detectImportPreset,
  normalizePresetTable,
  parseDelimitedTable
} from '../src/shared/engine/importPresets'
import { signAwsSigV4Request } from '../src/main/services/sync/awsSigV4'
import { computeOpaqueVaultId } from '../src/main/services/sync/SyncTransport'
import type { CurrencyCode, ImportPresetId } from '../src/shared/types/domain'

const REPO_ROOT = path.resolve(__dirname, '..', '..')
const VECTORS_DIR = path.join(REPO_ROOT, 'docs', 'test-vectors')

function loadJson<T>(fileName: string): T {
  const fullPath = path.join(VECTORS_DIR, fileName)
  return JSON.parse(fs.readFileSync(fullPath, 'utf8')) as T
}

describe('v1.4.0 Cross-Platform Golden Vectors Gate (23 cases + opaqueVaultId)', () => {
  describe('Section A: analytics-core-v1.json (8 cases)', () => {
    const fixture = loadJson<{
      specVersion: string
      cases: Array<{ id: string; category: string; input: any; expected: any }>
    }>('analytics-core-v1.json')

    it('contains all 8 frozen analytics golden cases', () => {
      expect(fixture.cases).toHaveLength(8)
    })

    it('Case 1: twrr-benchmark-sp500-alpha (exact Base-100 + excessReturnBps + missing holiday gap)', () => {
      const c = fixture.cases.find((x) => x.id === 'twrr-benchmark-sp500-alpha')!
      const res = computeTwrrBenchmarkOverlay({
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        benchmarkSymbol: c.input.benchmarkSymbol,
        fxAdjusted: c.input.fxAdjusted,
        snapshots: c.input.snapshots,
        benchmarkSeries: c.input.benchmarkSeries
      })
      expect(res.commonStartDate).toBe(c.expected.commonStartDate)
      expect(res.cumulativeTwrBps).toBe(c.expected.cumulativeTwrBps)
      expect(res.benchmarkReturnBps).toBe(c.expected.benchmarkReturnBps)
      expect(res.excessReturnBps).toBe(c.expected.excessReturnBps)
      expect(res.maxDrawdownBps).toBe(c.expected.maxDrawdownBps)
      expect(res.overlayPoints).toEqual(c.expected.overlayPoints)
    })

    it('Case 2: twrr-benchmark-ndx-fx-and-csi300 (FX-adjusted ^NDX + native 000300.SH)', () => {
      const c = fixture.cases.find((x) => x.id === 'twrr-benchmark-ndx-fx-and-csi300')!
      for (const bm of c.input.benchmarks) {
        const res = computeTwrrBenchmarkOverlay({
          baseCurrency: c.input.baseCurrency as CurrencyCode,
          benchmarkSymbol: bm.symbol,
          fxAdjusted: bm.fxAdjusted,
          snapshots: c.input.snapshots,
          benchmarkSeries: bm.series
        })
        const exp = c.expected[bm.symbol]
        expect(res.commonStartDate).toBe(exp.commonStartDate)
        expect(res.cumulativeTwrBps).toBe(exp.cumulativeTwrBps)
        expect(res.benchmarkReturnBps).toBe(exp.benchmarkReturnBps)
        expect(res.excessReturnBps).toBe(exp.excessReturnBps)
        expect(res.maxDrawdownBps).toBe(exp.maxDrawdownBps)
        expect(res.overlayPoints).toEqual(exp.overlayPoints)
      }
    })

    it('Case 3: mwrr-xirr-vs-twrr-timing-gap (+ Fail-Closed gating)', () => {
      const c = fixture.cases.find((x) => x.id === 'mwrr-xirr-vs-twrr-timing-gap')!
      const res = computeMwrrVsTwrrTimingGap({
        asOfDate: c.input.asOfDate,
        endingValueMinor: c.input.endingValueMinor,
        investorCashflows: c.input.investorCashflows,
        twrSnapshots: c.input.twrSnapshots
      })
      expect(res.xirr.status).toBe(c.expected.xirr.status)
      expect(res.xirr.spanDays).toBe(c.expected.xirr.spanDays)
      expect(res.xirr.xirrRate).toBeCloseTo(c.expected.xirr.xirrRate, 7)
      expect(res.xirr.mwrrBps).toBe(c.expected.xirr.mwrrBps)
      expect(res.cumulativeTwrBps).toBe(c.expected.cumulativeTwrBps)
      expect(res.annualizedTwrrBps).toBe(c.expected.annualizedTwrrBps)
      expect(res.timingGapBps).toBe(c.expected.timingGapBps)

      for (let i = 0; i < c.input.failClosedChecks.length; i += 1) {
        const check = c.input.failClosedChecks[i]
        const expCheck = c.expected.failClosedChecks[i]
        const gated = computeMwrrVsTwrrTimingGap({
          asOfDate: check.asOfDate ?? c.input.asOfDate,
          endingValueMinor: check.endingValueMinor ?? c.input.endingValueMinor,
          investorCashflows: check.investorCashflows ?? c.input.investorCashflows,
          trackingMode: check.trackingMode,
          hasCompleteExternalCashflowHistory: check.hasCompleteExternalCashflowHistory
        })
        expect(gated.xirr.status).toBe(expCheck.status)
        expect(gated.xirr.xirrRate).toBe(expCheck.rate)
      }
    })

    it('Case 4: attribution-3factor-multicurrency-conservation (USD/HKD/JPY/CNY exact conservation)', () => {
      const c = fixture.cases.find((x) => x.id === 'attribution-3factor-multicurrency-conservation')!
      const res = computeThreeFactorAttribution({
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        holdings: c.input.holdings
      })
      expect(res.holdings).toEqual(c.expected.holdings)
      expect(res.totals).toEqual(c.expected.totals)
    })

    it('Case 5: attribution-3factor-zero-fx-move-and-krw (KRW 0-dp + constant FX => fxPnlMinor === 0)', () => {
      const c = fixture.cases.find((x) => x.id === 'attribution-3factor-zero-fx-move-and-krw')!
      const res = computeThreeFactorAttribution({
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        holdings: c.input.holdings
      })
      expect(res.holdings).toEqual(c.expected.holdings)
      expect(res.totals).toEqual(c.expected.totals)
    })

    it('Case 6: dividend-calendar-12m-forecast-yoc (2:1 split, special/closed exclusion, announced override)', () => {
      const c = fixture.cases.find((x) => x.id === 'dividend-calendar-12m-forecast-yoc')!
      const res = computeDividendCalendarAndYocV14({
        asOfDate: c.input.asOfDate,
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        fxRatesMicros: c.input.fxRatesMicros,
        holdings: c.input.holdings
      })
      expect(res.totalReceived12mBaseMinor).toBe(c.expected.totalReceived12mBaseMinor)
      expect(res.totalForecast12mNetBaseMinor).toBe(c.expected.totalForecast12mNetBaseMinor)
      expect(res.forwardActiveMonthBuckets).toEqual(c.expected.forwardActiveMonthBuckets)

      for (const expYoc of c.expected.yocSummaries) {
        const actual = res.yocSummaries.find((y) => y.assetId === expYoc.assetId)!
        expect(actual).toBeDefined()
        expect(actual.ttmRegularGrossMinor).toBe(expYoc.ttmRegularGrossMinor)
        expect(actual.ttmRegularNetMinor).toBe(expYoc.ttmRegularNetMinor)
        expect(actual.yocGrossBps).toBe(expYoc.yocGrossBps)
        expect(actual.yocNetBps).toBe(expYoc.yocNetBps)
        expect(actual.forward12mEstimatedGrossMinor).toBe(expYoc.forward12mEstimatedGrossMinor)
        expect(actual.forward12mEstimatedNetMinor).toBe(expYoc.forward12mEstimatedNetMinor)
        if (expYoc.announcedOverridesCount !== undefined) {
          expect(actual.announcedOverridesCount).toBe(expYoc.announcedOverridesCount)
        }
      }
    })

    it('Case 7: whatif-stress-multifactor-shortfall (multiplicative BigInt Half-Even + invariant liabilities)', () => {
      const c = fixture.cases.find((x) => x.id === 'whatif-stress-multifactor-shortfall')!
      const res = runMultiFactorStressTestV14({
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        liabilitiesBaseMinor: c.input.liabilitiesBaseMinor,
        mandatoryReservedBaseMinor: c.input.mandatoryReservedBaseMinor,
        holdings: c.input.holdings,
        cashBuckets: c.input.cashBuckets,
        scenario: c.input.scenario
      })
      expect(res).toMatchObject(c.expected)
    })

    it('Case 8: whatif-lump-sum-vs-dca-convergence (Largest-Remainder deficit-proportional convergence)', () => {
      const c = fixture.cases.find((x) => x.id === 'whatif-lump-sum-vs-dca-convergence')!
      const res = simulateLumpSumVsDcaConvergence({
        baseCurrency: c.input.baseCurrency as CurrencyCode,
        deployAmountBaseMinor: c.input.deployAmountBaseMinor,
        monthsN: c.input.monthsN,
        feeBps: c.input.feeBps,
        cashMonthlyReturnBps: c.input.cashMonthlyReturnBps,
        buckets: c.input.buckets,
        monthlyReturnBpsByBucket: c.input.monthlyReturnBpsByBucket
      })
      expect(res).toEqual(c.expected)
    })
  })

  describe('Section E: s3-sigv4-v1.json (5 SigV4 vectors + opaqueVaultId)', () => {
    const fixture = loadJson<{
      opaqueVaultIdVector: { domain: string; ledgerId: string; expectedOpaqueVaultId: string }
      vectors: Array<{ id: string; input: any; expected: any }>
    }>('s3-sigv4-v1.json')

    it('matches expectedOpaqueVaultId bit-for-bit', () => {
      const v = fixture.opaqueVaultIdVector
      expect(computeOpaqueVaultId(v.ledgerId, v.domain)).toBe(v.expectedOpaqueVaultId)
    })

    it.each(fixture.vectors)('SigV4 vector $id matches canonical request, signing key, signature & auth header bit-exact', (vec) => {
      const payloadBytes = vec.input.payloadHex
        ? Uint8Array.from(Buffer.from(vec.input.payloadHex, 'hex'))
        : undefined
      const signed = signAwsSigV4Request({
        addressingStyle: vec.input.addressingStyle,
        method: vec.input.method,
        endpointUrl: vec.input.endpointUrl,
        bucket: vec.input.bucket,
        objectKey: vec.input.objectKey,
        queryParams: vec.input.queryParams,
        region: vec.input.region,
        service: vec.input.service,
        accessKeyId: vec.input.accessKeyId,
        secretAccessKey: vec.input.secretAccessKey,
        amzDate: vec.input.amzDate,
        payloadMode: vec.input.payloadMode,
        payloadBytes,
        extraHeaders: vec.input.extraHeaders
      })

      expect(signed.requestUrl).toBe(vec.expected.requestUrl)
      expect(signed.hostHeader).toBe(vec.expected.hostHeader)
      expect(signed.canonicalUri).toBe(vec.expected.canonicalUri)
      expect(signed.canonicalQueryString).toBe(vec.expected.canonicalQueryString)
      expect(signed.canonicalHeaders).toBe(vec.expected.canonicalHeaders)
      expect(signed.signedHeaders).toBe(vec.expected.signedHeaders)
      expect(signed.payloadHash).toBe(vec.expected.payloadHash)
      expect(signed.canonicalRequest).toBe(vec.expected.canonicalRequest)
      expect(signed.canonicalRequestSha256).toBe(vec.expected.canonicalRequestSha256)
      expect(signed.credentialScope).toBe(vec.expected.credentialScope)
      expect(signed.stringToSign).toBe(vec.expected.stringToSign)
      expect(signed.signingKeyHex).toBe(vec.expected.signingKeyHex)
      expect(signed.signature).toBe(vec.expected.signature)
      expect(signed.authorizationHeader).toBe(vec.expected.authorizationHeader)
    })
  })

  describe('Section D: import-presets-v1.json (10 cases: 6 new presets + 4 Fail-Closed rejections)', () => {
    const fixture = loadJson<{
      newPresetIds: ImportPresetId[]
      cases: Array<{
        id: string
        presetId: ImportPresetId
        csv: string
        expectedDetection: { presetId: ImportPresetId; confidence: string }
        expectedNormalizedRows: Array<Record<string, unknown>>
        expectedRejectedRows: Array<{ rowIndex: number; errorCode: string; errorField: string }>
      }>
    }>('import-presets-v1.json')

    it('contains all 10 frozen CSV preset cases', () => {
      expect(fixture.cases).toHaveLength(10)
    })

    it.each(fixture.cases)('CSV preset vector $id matches detection, normalized rows, and fail-closed rejections', (vec) => {
      const parsed = parseDelimitedTable(vec.csv)
      const detected = detectImportPreset(parsed.headers, parsed.rows)
      expect(detected.presetId).toBe(vec.expectedDetection.presetId)
      expect(detected.confidence).toBe(vec.expectedDetection.confidence)

      const norm = normalizePresetTable(detected.presetId, parsed.headers, parsed.rows, {
        targetAccountId: 'acc-vector'
      })

      expect(norm.normalizedRows).toHaveLength(vec.expectedNormalizedRows.length)
      for (let i = 0; i < vec.expectedNormalizedRows.length; i += 1) {
        const expRow = vec.expectedNormalizedRows[i]
        const actRow = norm.normalizedRows[i]
        expect(actRow.rowIndex).toBe(expRow.rowIndex)
        expect(actRow.eventDate).toBe(expRow.eventDate)
        expect(actRow.eventType).toBe(expRow.eventType)
        expect(actRow.symbol).toBe(expRow.symbol)
        expect(actRow.market).toBe(expRow.market)
        expect(actRow.quantityScaled).toBe(expRow.quantityScaled)
        expect(actRow.unitPriceScaled).toBe(expRow.unitPriceScaled)
        expect(actRow.grossAmountMinor).toBe(expRow.grossAmountMinor)
        expect(actRow.feeMinor).toBe(expRow.feeMinor)
        expect(actRow.taxMinor).toBe(expRow.taxMinor)
        expect(actRow.currency).toBe(expRow.currency)
        expect(actRow.externalTxId).toBe(expRow.externalTxId)
        expect(actRow.institutionCode).toBe(expRow.institutionCode)
      }

      expect(norm.rejectedRows).toHaveLength(vec.expectedRejectedRows.length)
      for (let i = 0; i < vec.expectedRejectedRows.length; i += 1) {
        const expRej = vec.expectedRejectedRows[i]
        const actRej = norm.rejectedRows[i]
        expect(actRej.rowIndex).toBe(expRej.rowIndex)
        expect(actRej.errorCode).toBe(expRej.errorCode)
        expect(actRej.errorField).toBe(expRej.errorField)
      }
    })
  })
})
