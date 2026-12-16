// Modular Estimate Calibration Repository (Round 5 Batch 1).
// Persists real confirmed residual calibration profiles (`estimate_calibrations`) per
// `(fundCode, shareClass, modelVersion)` strictly requiring >= 10 confirmed paired samples.
// Strictly modular — ZERO lines added to portfolioRepo.ts.

import crypto from 'node:crypto'
import {
  VALUATION_MODEL_VERSION,
  evaluateCalibrationModel,
  type CalibrationEvaluationResult
} from '../../../shared/engine/valuationCalibrationEngine'
import type { EstimateCalibrationPersistedRecord } from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'
import type { ValuationHistoryRepository } from './valuationHistoryRepo'

interface RawCalibrationRow {
  id: string
  fund_code: string
  share_class: string
  sample_count: number
  eligible_for_calibration: number
  signed_bias_bps: number | null
  mae_bps: number | null
  mae_20d_bps: number | null
  mae_60d_bps: number | null
  within_50bps_hit_rate_pct: number | null
  recommended_shift_bps: number
  error_trend: EstimateCalibrationPersistedRecord['errorTrend']
  model_version: string
  updated_at: string
}

export class EstimateCalibrationRepository {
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
      CREATE TABLE IF NOT EXISTS estimate_calibrations (
        id TEXT PRIMARY KEY,
        fund_code TEXT NOT NULL,
        share_class TEXT NOT NULL DEFAULT 'DEFAULT',
        sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
        eligible_for_calibration INTEGER NOT NULL DEFAULT 0 CHECK (eligible_for_calibration IN (0, 1)),
        signed_bias_bps INTEGER,
        mae_bps INTEGER CHECK (mae_bps IS NULL OR mae_bps >= 0),
        mae_20d_bps INTEGER CHECK (mae_20d_bps IS NULL OR mae_20d_bps >= 0),
        mae_60d_bps INTEGER CHECK (mae_60d_bps IS NULL OR mae_60d_bps >= 0),
        within_50bps_hit_rate_pct REAL CHECK (within_50bps_hit_rate_pct IS NULL OR (within_50bps_hit_rate_pct >= 0 AND within_50bps_hit_rate_pct <= 100)),
        recommended_shift_bps INTEGER NOT NULL DEFAULT 0 CHECK (recommended_shift_bps BETWEEN -150 AND 150),
        error_trend TEXT NOT NULL DEFAULT 'insufficient_data' CHECK (error_trend IN ('improving', 'stable', 'worsening', 'insufficient_data')),
        model_version TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (fund_code, share_class, model_version)
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_estimate_calibrations_fund ON estimate_calibrations(fund_code, share_class);'
    )
  }

  private mapRow(r: RawCalibrationRow): EstimateCalibrationPersistedRecord {
    return {
      id: r.id,
      fundCode: r.fund_code,
      shareClass: r.share_class,
      sampleCount: r.sample_count,
      eligibleForCalibration: Number(r.eligible_for_calibration) === 1,
      signedBiasBps: r.signed_bias_bps,
      maeBps: r.mae_bps,
      mae20dBps: r.mae_20d_bps,
      mae60dBps: r.mae_60d_bps,
      within50BpsHitRatePct: r.within_50bps_hit_rate_pct,
      recommendedShiftBps: r.recommended_shift_bps,
      errorTrend: r.error_trend,
      modelVersion: r.model_version,
      updatedAt: r.updated_at
    }
  }

  public getCalibration(
    fundCode: string,
    shareClass?: string | null,
    modelVersion: string = VALUATION_MODEL_VERSION
  ): EstimateCalibrationPersistedRecord | null {
    const row = this.engine.get<RawCalibrationRow>(
      `SELECT * FROM estimate_calibrations
       WHERE fund_code = ? AND share_class = ? AND model_version = ?`,
      fundCode.trim().toUpperCase(),
      shareClass?.trim().toUpperCase() || 'DEFAULT',
      modelVersion
    )
    return row ? this.mapRow(row) : null
  }

  public listCalibrations(): EstimateCalibrationPersistedRecord[] {
    return this.engine
      .all<RawCalibrationRow>('SELECT * FROM estimate_calibrations ORDER BY updated_at DESC')
      .map((r) => this.mapRow(r))
  }

  public saveEvaluation(
    evaluation: CalibrationEvaluationResult,
    modelVersion: string = VALUATION_MODEL_VERSION
  ): EstimateCalibrationPersistedRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const existing = this.getCalibration(evaluation.fundCode, evaluation.shareClass, modelVersion)
      const id = existing?.id ?? `cal-${crypto.randomUUID()}`

      this.engine.run(
        `INSERT INTO estimate_calibrations (
           id, fund_code, share_class, sample_count, eligible_for_calibration,
           signed_bias_bps, mae_bps, mae_20d_bps, mae_60d_bps, within_50bps_hit_rate_pct,
           recommended_shift_bps, error_trend, model_version, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(fund_code, share_class, model_version) DO UPDATE SET
           sample_count = excluded.sample_count,
           eligible_for_calibration = excluded.eligible_for_calibration,
           signed_bias_bps = excluded.signed_bias_bps,
           mae_bps = excluded.mae_bps,
           mae_20d_bps = excluded.mae_20d_bps,
           mae_60d_bps = excluded.mae_60d_bps,
           within_50bps_hit_rate_pct = excluded.within_50bps_hit_rate_pct,
           recommended_shift_bps = excluded.recommended_shift_bps,
           error_trend = excluded.error_trend,
           updated_at = excluded.updated_at`,
        id,
        evaluation.fundCode,
        evaluation.shareClass,
        evaluation.sampleCount,
        evaluation.eligibleForCalibration ? 1 : 0,
        evaluation.signedBiasBps,
        evaluation.maeBps,
        evaluation.mae20dBps,
        evaluation.mae60dBps,
        evaluation.within50BpsHitRatePct,
        evaluation.recommendedShiftBps,
        evaluation.errorTrend,
        modelVersion,
        nowIso
      )

      return this.getCalibration(evaluation.fundCode, evaluation.shareClass, modelVersion)!
    })
  }

  /**
   * Recomputes and persists calibration directly from real confirmed anti-lookahead residuals
   * stored in `ValuationHistoryRepository`.
   */
  public recomputeFromHistory(
    historyRepo: ValuationHistoryRepository,
    fundCode: string,
    shareClass?: string | null,
    modelVersion: string = VALUATION_MODEL_VERSION
  ): { persisted: EstimateCalibrationPersistedRecord; evaluation: CalibrationEvaluationResult } {
    const pairing = historyRepo.getConfirmedResidualsForFund(fundCode, shareClass)
    const evaluation = evaluateCalibrationModel(fundCode, shareClass, pairing.pairs)
    const persisted = this.saveEvaluation(evaluation, modelVersion)
    return { persisted, evaluation }
  }
}
