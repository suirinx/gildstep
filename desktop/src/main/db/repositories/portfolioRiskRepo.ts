// Modular Portfolio Risk & Daily Brief Repository (Round 5 Batch 1).
// Persists `daily_brief_records` and provides pure deterministic portfolio concentration /
// currency risk computation helpers without adding a single line to `portfolioRepo.ts`.

import crypto from 'node:crypto'
import type { CurrencyCode } from '../../../shared/types/domain'
import { BPS_SCALE_BIGINT, mulDivHalfEven, toSafeNumber } from '../../../shared/engine/money'
import type {
  DailyBriefRecord,
  DataCredibilityMetadataSchemaValue
} from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export interface RiskHoldingSliceInput {
  assetId: string
  symbol: string
  name: string
  currency: CurrencyCode
  marketValueBaseMinor: number
}

export interface PortfolioConcentrationRiskSnapshot {
  totalValueBaseMinor: number
  holdingCount: number
  topHoldingSymbol: string | null
  topHoldingWeightBps: number
  top3WeightBps: number
  /** Herfindahl-Hirschman Index normalized on 0..10000 bps scale (10000 = single holding 100%). */
  hhiBps: number
  currencyExposureBps: Record<string, number>
}

/**
 * Pure deterministic concentration & currency exposure calculator using exact BigInt math.
 */
export function computePortfolioConcentrationRisk(
  holdings: readonly RiskHoldingSliceInput[]
): PortfolioConcentrationRiskSnapshot {
  const positive = holdings
    .filter((h) => Number.isSafeInteger(h.marketValueBaseMinor) && h.marketValueBaseMinor > 0)
    .sort((a, b) => b.marketValueBaseMinor - a.marketValueBaseMinor)

  if (positive.length === 0) {
    return {
      totalValueBaseMinor: 0,
      holdingCount: 0,
      topHoldingSymbol: null,
      topHoldingWeightBps: 0,
      top3WeightBps: 0,
      hhiBps: 0,
      currencyExposureBps: {}
    }
  }

  let totalBig = 0n
  for (const h of positive) totalBig += BigInt(h.marketValueBaseMinor)

  const weightsBps: number[] = []
  const byCcyBig = new Map<string, bigint>()
  let hhiNumeratorBig = 0n

  for (const h of positive) {
    const valBig = BigInt(h.marketValueBaseMinor)
    const wBps = toSafeNumber(mulDivHalfEven(valBig, BPS_SCALE_BIGINT, totalBig), 'risk.wBps')
    weightsBps.push(wBps)
    hhiNumeratorBig += BigInt(wBps) * BigInt(wBps)
    byCcyBig.set(h.currency, (byCcyBig.get(h.currency) ?? 0n) + valBig)
  }

  const hhiBps = toSafeNumber(
    mulDivHalfEven(hhiNumeratorBig, 1n, BPS_SCALE_BIGINT),
    'risk.hhiBps'
  )
  const currencyExposureBps: Record<string, number> = {}
  for (const [ccy, valBig] of byCcyBig.entries()) {
    currencyExposureBps[ccy] = toSafeNumber(
      mulDivHalfEven(valBig, BPS_SCALE_BIGINT, totalBig),
      'risk.ccyBps'
    )
  }

  return {
    totalValueBaseMinor: toSafeNumber(totalBig, 'risk.totalVal'),
    holdingCount: positive.length,
    topHoldingSymbol: positive[0].symbol,
    topHoldingWeightBps: weightsBps[0] ?? 0,
    top3WeightBps: Math.min(10_000, weightsBps.slice(0, 3).reduce((acc, w) => acc + w, 0)),
    hhiBps: Math.min(10_000, hhiBps),
    currencyExposureBps
  }
}

interface RawDailyBriefRow {
  id: string
  brief_date: string
  locale: 'zh-CN' | 'en'
  headline_zh: string
  headline_en: string
  sections_json: string
  credibility_json: string
  generated_at: string
}

export class PortfolioRiskRepository {
  private readonly engine: SqliteEngine
  private readonly writeGate?: RepositoryWriteGate
  private readonly nowProvider: () => Date

  constructor(
    engine: SqliteEngine,
    options?: { writeGate?: RepositoryWriteGate; nowProvider?: () => Date }
  ) {
    this.engine = engine
    this.writeGate = options?.writeGate
    this.nowProvider = options?.nowProvider ?? (() => new Date())
    this.ensureSchema()
  }

  private ensureSchema(): void {
    if (this.engine.isFrozenReadOnly()) return
    this.engine.exec(`
      CREATE TABLE IF NOT EXISTS daily_brief_records (
        id TEXT PRIMARY KEY,
        brief_date TEXT NOT NULL,
        locale TEXT NOT NULL CHECK (locale IN ('zh-CN', 'en')),
        headline_zh TEXT NOT NULL,
        headline_en TEXT NOT NULL,
        sections_json TEXT NOT NULL DEFAULT '[]',
        credibility_json TEXT NOT NULL DEFAULT '{}',
        generated_at TEXT NOT NULL,
        UNIQUE (brief_date, locale)
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_daily_brief_date ON daily_brief_records(brief_date DESC);'
    )
  }

  private mapBrief(r: RawDailyBriefRow): DailyBriefRecord {
    let sections: DailyBriefRecord['sections'] = []
    let credibility: DataCredibilityMetadataSchemaValue = {
      source: 'gildstep_daily_brief',
      dataQuality: 'UNAVAILABLE'
    }
    try {
      const parsed = JSON.parse(r.sections_json)
      if (Array.isArray(parsed)) sections = parsed as DailyBriefRecord['sections']
    } catch {
      sections = []
    }
    try {
      const parsed = JSON.parse(r.credibility_json)
      if (parsed && typeof parsed === 'object') {
        credibility = parsed as DataCredibilityMetadataSchemaValue
      }
    } catch {
      // keep fallback credibility
    }

    return {
      id: r.id,
      briefDate: r.brief_date,
      locale: r.locale,
      headlineZh: r.headline_zh,
      headlineEn: r.headline_en,
      sections,
      credibility,
      generatedAt: r.generated_at
    }
  }

  public saveDailyBrief(input: Omit<DailyBriefRecord, 'id'> & { id?: string }): DailyBriefRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const existing = this.engine.get<RawDailyBriefRow>(
        'SELECT * FROM daily_brief_records WHERE brief_date = ? AND locale = ?',
        input.briefDate.trim().slice(0, 10),
        input.locale
      )
      const id = existing?.id ?? input.id?.trim() ?? `brief-${crypto.randomUUID()}`
      const generatedAt = input.generatedAt || this.nowProvider().toISOString()

      this.engine.run(
        `INSERT INTO daily_brief_records (
           id, brief_date, locale, headline_zh, headline_en, sections_json, credibility_json, generated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(brief_date, locale) DO UPDATE SET
           headline_zh = excluded.headline_zh,
           headline_en = excluded.headline_en,
           sections_json = excluded.sections_json,
           credibility_json = excluded.credibility_json,
           generated_at = excluded.generated_at`,
        id,
        input.briefDate.trim().slice(0, 10),
        input.locale,
        input.headlineZh.trim(),
        input.headlineEn.trim(),
        JSON.stringify(input.sections),
        JSON.stringify(input.credibility),
        generatedAt
      )

      return this.mapBrief(
        this.engine.get<RawDailyBriefRow>('SELECT * FROM daily_brief_records WHERE id = ?', id)!
      )
    })
  }

  public getDailyBrief(briefDate: string, locale: 'zh-CN' | 'en'): DailyBriefRecord | null {
    const row = this.engine.get<RawDailyBriefRow>(
      'SELECT * FROM daily_brief_records WHERE brief_date = ? AND locale = ?',
      briefDate.trim().slice(0, 10),
      locale
    )
    return row ? this.mapBrief(row) : null
  }

  public listRecentBriefs(locale?: 'zh-CN' | 'en', limit = 30): DailyBriefRecord[] {
    const cap = Math.max(1, Math.min(365, Math.trunc(limit)))
    const rows = locale
      ? this.engine.all<RawDailyBriefRow>(
          'SELECT * FROM daily_brief_records WHERE locale = ? ORDER BY brief_date DESC LIMIT ?',
          locale,
          cap
        )
      : this.engine.all<RawDailyBriefRow>(
          'SELECT * FROM daily_brief_records ORDER BY brief_date DESC LIMIT ?',
          cap
        )
    return rows.map((r) => this.mapBrief(r))
  }
}
