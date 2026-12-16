// Modular Fund Valuation History Repository (Round 5 Batch 1).
// Persists real pre-NAV fund valuation snapshots and official NAV confirmations into
// `valuation_snapshots`, supplying strictly anti-lookahead paired residuals for calibration.
// Strictly modular — ZERO lines added to portfolioRepo.ts.

import crypto from 'node:crypto'
import type { DataQualityLevel } from '../../../shared/engine/dataCredibility'
import type { QdiiEstimateSession } from '../../../shared/engine/qdiiEstimator'
import {
  VALUATION_MODEL_VERSION,
  pairEstimateVsOfficialResiduals,
  type ResidualPairingResult
} from '../../../shared/engine/valuationCalibrationEngine'
import type { ValuationSnapshotPersistedRecord } from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export interface RecordValuationSnapshotInput {
  id?: string
  fundCode: string
  shareClass?: string | null
  tradeDate: string
  session: QdiiEstimateSession
  observedAt: string
  estimatedNavScaled: number | null
  estimatedChangeBps: number | null
  fxToBaseMicros?: number | null
  fxChangeBps?: number | null
  coverageBps?: number
  dataQuality: DataQualityLevel
  modelVersion?: string
  credibilityJson?: string
}

interface RawValuationSnapshotRow {
  id: string
  fund_code: string
  share_class: string
  trade_date: string
  session: QdiiEstimateSession
  observed_at: string
  estimated_nav_scaled: number | null
  estimated_change_bps: number | null
  official_nav_scaled: number | null
  official_change_bps: number | null
  official_published_at: string | null
  fx_to_base_micros: number | null
  fx_change_bps: number | null
  coverage_bps: number
  data_quality: DataQualityLevel
  model_version: string
  credibility_json: string
  created_at: string
}

export class ValuationHistoryRepository {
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
      CREATE TABLE IF NOT EXISTS valuation_snapshots (
        id TEXT PRIMARY KEY,
        fund_code TEXT NOT NULL,
        share_class TEXT NOT NULL DEFAULT 'DEFAULT',
        trade_date TEXT NOT NULL,
        session TEXT NOT NULL CHECK (session IN ('pre_market', 'intraday', 'after_hours', 'overnight', 'close_estimate')),
        observed_at TEXT NOT NULL,
        estimated_nav_scaled INTEGER CHECK (estimated_nav_scaled IS NULL OR estimated_nav_scaled >= 0),
        estimated_change_bps INTEGER,
        official_nav_scaled INTEGER CHECK (official_nav_scaled IS NULL OR official_nav_scaled >= 0),
        official_change_bps INTEGER,
        official_published_at TEXT,
        fx_to_base_micros INTEGER CHECK (fx_to_base_micros IS NULL OR fx_to_base_micros > 0),
        fx_change_bps INTEGER,
        coverage_bps INTEGER NOT NULL DEFAULT 0 CHECK (coverage_bps BETWEEN 0 AND 10000),
        data_quality TEXT NOT NULL CHECK (data_quality IN ('CONFIRMED', 'REALTIME_ESTIMATE', 'DELAYED', 'CACHED', 'PARTIAL', 'UNAVAILABLE')),
        model_version TEXT NOT NULL,
        credibility_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_valuation_snapshots_fund_date ON valuation_snapshots(fund_code, share_class, trade_date DESC, observed_at DESC);'
    )
  }

  private mapRow(r: RawValuationSnapshotRow): ValuationSnapshotPersistedRecord {
    return {
      id: r.id,
      fundCode: r.fund_code,
      shareClass: r.share_class,
      tradeDate: r.trade_date,
      session: r.session,
      observedAt: r.observed_at,
      estimatedNavScaled: r.estimated_nav_scaled,
      estimatedChangeBps: r.estimated_change_bps,
      officialNavScaled: r.official_nav_scaled,
      officialChangeBps: r.official_change_bps,
      officialPublishedAt: r.official_published_at,
      fxToBaseMicros: r.fx_to_base_micros,
      fxChangeBps: r.fx_change_bps,
      coverageBps: r.coverage_bps,
      dataQuality: r.data_quality,
      modelVersion: r.model_version,
      credibilityJson: r.credibility_json,
      createdAt: r.created_at
    }
  }

  public recordSnapshot(input: RecordValuationSnapshotInput): ValuationSnapshotPersistedRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const id = input.id?.trim() || `vs-${crypto.randomUUID()}`
      const fundCode = input.fundCode.trim().toUpperCase()
      const shareClass = input.shareClass?.trim().toUpperCase() || 'DEFAULT'
      this.engine.run(
        `INSERT INTO valuation_snapshots (
           id, fund_code, share_class, trade_date, session, observed_at,
           estimated_nav_scaled, estimated_change_bps,
           fx_to_base_micros, fx_change_bps, coverage_bps, data_quality,
           model_version, credibility_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        fundCode,
        shareClass,
        input.tradeDate.trim().slice(0, 10),
        input.session,
        input.observedAt,
        input.estimatedNavScaled,
        input.estimatedChangeBps,
        input.fxToBaseMicros ?? null,
        input.fxChangeBps ?? null,
        Math.max(0, Math.min(10_000, Math.trunc(input.coverageBps ?? 0))),
        input.dataQuality,
        input.modelVersion?.trim() || VALUATION_MODEL_VERSION,
        input.credibilityJson ?? '{}',
        nowIso
      )
      return this.mapRow(
        this.engine.get<RawValuationSnapshotRow>('SELECT * FROM valuation_snapshots WHERE id = ?', id)!
      )
    })
  }

  /**
   * Attaches confirmed official NAV publication metadata ONLY to snapshots strictly observed
   * BEFORE `officialPublishedAt` (anti-lookahead enforcement at persistence layer!).
   */
  public recordOfficialNavConfirmation(input: {
    fundCode: string
    shareClass?: string | null
    tradeDate: string
    officialNavScaled: number
    officialChangeBps: number
    officialPublishedAt: string
  }): number {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const fundCode = input.fundCode.trim().toUpperCase()
      const shareClass = input.shareClass?.trim().toUpperCase() || 'DEFAULT'
      const res = this.engine.run(
        `UPDATE valuation_snapshots
         SET official_nav_scaled = ?, official_change_bps = ?, official_published_at = ?
         WHERE fund_code = ? AND share_class = ? AND trade_date = ? AND observed_at < ?`,
        Math.trunc(input.officialNavScaled),
        Math.trunc(input.officialChangeBps),
        input.officialPublishedAt,
        fundCode,
        shareClass,
        input.tradeDate.trim().slice(0, 10),
        input.officialPublishedAt
      )
      return Number(res.changes)
    })
  }

  public listSnapshotsForFund(
    fundCode: string,
    shareClass?: string | null,
    limit = 120
  ): ValuationSnapshotPersistedRecord[] {
    const code = fundCode.trim().toUpperCase()
    const sc = shareClass?.trim().toUpperCase() || 'DEFAULT'
    const rows = this.engine.all<RawValuationSnapshotRow>(
      `SELECT * FROM valuation_snapshots
       WHERE fund_code = ? AND share_class = ?
       ORDER BY trade_date DESC, observed_at DESC
       LIMIT ?`,
      code,
      sc,
      Math.max(1, Math.min(1000, Math.trunc(limit)))
    )
    return rows.map((r) => this.mapRow(r))
  }

  /**
   * Returns anti-lookahead paired residuals from persisted confirmed snapshots for a fund+shareClass.
   */
  public getConfirmedResidualsForFund(
    fundCode: string,
    shareClass?: string | null,
    limit = 180
  ): ResidualPairingResult {
    const snapshots = this.listSnapshotsForFund(fundCode, shareClass, limit)
    const validSnaps = snapshots.filter(
      (s) => s.estimatedChangeBps !== null && s.dataQuality !== 'UNAVAILABLE'
    )
    const officialRecords = snapshots
      .filter(
        (s) =>
          s.officialChangeBps !== null &&
          s.officialChangeBps !== undefined &&
          Boolean(s.officialPublishedAt)
      )
      .map((s) => ({
        fundCode: s.fundCode,
        shareClass: s.shareClass,
        tradeDate: s.tradeDate,
        publishedAt: s.officialPublishedAt!,
        officialChangeBps: s.officialChangeBps!
      }))

    return pairEstimateVsOfficialResiduals(
      validSnaps.map((s) => ({
        id: s.id,
        fundCode: s.fundCode,
        shareClass: s.shareClass,
        tradeDate: s.tradeDate,
        session: s.session,
        observedAt: s.observedAt,
        estimatedChangeBps: s.estimatedChangeBps!,
        modelVersion: s.modelVersion
      })),
      officialRecords
    )
  }
}
