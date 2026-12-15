// Pure deterministic Single-Instrument Report Diff and Multi-Lens Strategy
// Consensus / Disagreement computation engine (v0.10.0).
// Zero Electron, DOM, SQLite, or external npm dependencies.

import {
  STRATEGY_LENS_IDS,
  type DecisionSignalRecord,
  type InstrumentDossierReportSummary,
  type InstrumentReportDiffSummary,
  type Market,
  type MultiLensConsensusState,
  type MultiLensDisagreementSummary,
  type MultiLensSignalEntry,
  type StrategyLensId
} from '../types/domain'
import { isBearishAction, isBullishAction } from './decisionSignals'

function normalizeParagraph(text: string | null | undefined): string {
  if (!text) return ''
  return text.trim().replace(/\s+/g, ' ')
}

function normalizeTagKey(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

function diffStringLists(
  currentList: readonly string[],
  baselineList: readonly string[]
): string[] {
  const baselineKeys = new Set<string>()
  for (const item of baselineList) {
    const key = normalizeTagKey(item)
    if (key) baselineKeys.add(key)
  }

  const out: string[] = []
  const seen = new Set<string>()
  for (const item of currentList) {
    const trimmed = item.trim()
    const key = normalizeTagKey(trimmed)
    if (!key || baselineKeys.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/**
 * Compares the latest report against the immediately preceding report for the same instrument.
 * Returns null when fewer than 2 reports are available.
 */
export function computeInstrumentReportDiff(
  reports: readonly InstrumentDossierReportSummary[]
): InstrumentReportDiffSummary | null {
  if (reports.length < 2) return null

  // Sort newest first by asOfDate DESC, then createdAt DESC (preserving input order on ties).
  const ordered = reports
    .map((report, index) => ({ report, index }))
    .sort((a, b) => {
      const dateCmp = b.report.asOfDate.localeCompare(a.report.asOfDate)
      if (dateCmp !== 0) return dateCmp
      const createdCmp = b.report.createdAt.localeCompare(a.report.createdAt)
      if (createdCmp !== 0) return createdCmp
      return a.index - b.index
    })

  const latest = ordered[0].report
  const previous = ordered[1].report

  const scoreDelta =
    latest.signalScore !== null && previous.signalScore !== null
      ? latest.signalScore - previous.signalScore
      : null

  const actionChanged =
    (latest.signalAction !== null || previous.signalAction !== null) &&
    latest.signalAction !== previous.signalAction

  const targetPriceDeltaScaled =
    latest.targetPriceScaled !== null && previous.targetPriceScaled !== null
      ? latest.targetPriceScaled - previous.targetPriceScaled
      : null

  const stopLossDeltaScaled =
    latest.stopLossPriceScaled !== null && previous.stopLossPriceScaled !== null
      ? latest.stopLossPriceScaled - previous.stopLossPriceScaled
      : null

  const latestThesisNorm = normalizeParagraph(latest.thesis)
  const previousThesisNorm = normalizeParagraph(previous.thesis)
  const thesisChanged =
    (latestThesisNorm.length > 0 || previousThesisNorm.length > 0) &&
    latestThesisNorm !== previousThesisNorm

  const latestInvNorm = normalizeParagraph(latest.invalidationCondition)
  const previousInvNorm = normalizeParagraph(previous.invalidationCondition)
  const invalidationChanged =
    (latestInvNorm.length > 0 || previousInvNorm.length > 0) &&
    latestInvNorm !== previousInvNorm

  const addedRisks = diffStringLists(latest.risks ?? [], previous.risks ?? [])
  const resolvedRisks = diffStringLists(previous.risks ?? [], latest.risks ?? [])
  const addedCatalysts = diffStringLists(latest.catalysts ?? [], previous.catalysts ?? [])

  return {
    latestReportId: latest.id,
    previousReportId: previous.id,
    latestDate: latest.asOfDate,
    previousDate: previous.asOfDate,
    latestLens: latest.strategyLens,
    previousLens: previous.strategyLens,
    latestScore: latest.signalScore,
    previousScore: previous.signalScore,
    scoreDelta,
    latestAction: latest.signalAction,
    previousAction: previous.signalAction,
    actionChanged,
    latestTargetPriceScaled: latest.targetPriceScaled,
    previousTargetPriceScaled: previous.targetPriceScaled,
    targetPriceDeltaScaled,
    latestStopLossPriceScaled: latest.stopLossPriceScaled,
    previousStopLossPriceScaled: previous.stopLossPriceScaled,
    stopLossDeltaScaled,
    thesisChanged,
    invalidationChanged,
    latestThesis: latest.thesis,
    previousThesis: previous.thesis,
    latestInvalidation: latest.invalidationCondition,
    previousInvalidation: previous.invalidationCondition,
    addedRisks,
    resolvedRisks,
    addedCatalysts
  }
}

function signalPriorityRank(sig: DecisionSignalRecord): number {
  switch (sig.status) {
    case 'active':
      return 3
    case 'closed':
      return 2
    case 'expired':
      return 1
    case 'invalidated':
      return 0
    case 'archived':
      return -1
  }
}

function isNewerOrHigherPrioritySignal(
  candidate: DecisionSignalRecord,
  current: DecisionSignalRecord
): boolean {
  const candRank = signalPriorityRank(candidate)
  const currRank = signalPriorityRank(current)
  if (candRank !== currRank) return candRank > currRank
  const createdCmp = candidate.createdAt.localeCompare(current.createdAt)
  if (createdCmp !== 0) return createdCmp > 0
  const dateCmp = candidate.entryDate.localeCompare(current.entryDate)
  if (dateCmp !== 0) return dateCmp > 0
  return candidate.id.localeCompare(current.id) > 0
}

/**
 * Aggregates the latest relevant signal per Strategy Lens (across all 5 canonical lenses)
 * to compute directional consensus, disagreement state, and score dispersion.
 */
export function computeMultiLensConsensus(
  symbol: string,
  market: Market | null,
  signals: readonly DecisionSignalRecord[]
): MultiLensDisagreementSummary {
  const normSym = symbol.trim().toUpperCase()
  const bestByLens = new Map<StrategyLensId, DecisionSignalRecord>()

  for (const sig of signals) {
    if (sig.status === 'archived') continue
    if (normSym && sig.symbol.trim().toUpperCase() !== normSym) continue
    if (market !== null && sig.market !== null && sig.market !== market) continue

    const existing = bestByLens.get(sig.strategyLens)
    if (!existing || isNewerOrHigherPrioritySignal(sig, existing)) {
      bestByLens.set(sig.strategyLens, sig)
    }
  }

  const orderedEntries: MultiLensSignalEntry[] = []
  let buyCount = 0
  let watchCount = 0
  let sellCount = 0
  let scoreSum = 0
  let minScore: number | null = null
  let maxScore: number | null = null

  for (const lens of STRATEGY_LENS_IDS) {
    const sig = bestByLens.get(lens)
    if (!sig) continue

    if (isBullishAction(sig.finalAction)) {
      buyCount += 1
    } else if (isBearishAction(sig.finalAction)) {
      sellCount += 1
    } else {
      watchCount += 1
    }

    const score = sig.adjustedScore
    scoreSum += score
    minScore = minScore === null ? score : Math.min(minScore, score)
    maxScore = maxScore === null ? score : Math.max(maxScore, score)

    orderedEntries.push({
      signalId: sig.id,
      reportId: sig.reportId,
      strategyLens: sig.strategyLens,
      finalAction: sig.finalAction,
      rawAction: sig.rawAction,
      adjustedScore: sig.adjustedScore,
      rawScore: sig.rawScore,
      confidence: sig.confidence,
      status: sig.status,
      entryDate: sig.entryDate,
      thesis: sig.thesis,
      invalidationCondition: sig.invalidationCondition,
      targetPriceScaled: sig.targetPriceScaled,
      stopLossPriceScaled: sig.stopLossPriceScaled
    })
  }

  const lensCount = orderedEntries.length
  let consensusState: MultiLensConsensusState
  if (lensCount === 0) {
    consensusState = 'none'
  } else if (lensCount === 1) {
    consensusState = 'single_lens'
  } else if (buyCount === lensCount) {
    consensusState = 'unanimous_bullish'
  } else if (sellCount === lensCount) {
    consensusState = 'unanimous_bearish'
  } else if (watchCount === lensCount) {
    consensusState = 'unanimous_neutral'
  } else {
    consensusState = 'mixed_disagreement'
  }

  const avgScore = lensCount > 0 ? Math.round(scoreSum / lensCount) : null
  const scoreSpread =
    minScore !== null && maxScore !== null ? maxScore - minScore : null

  return {
    symbol: normSym,
    market,
    lensCount,
    consensusState,
    buyCount,
    watchCount,
    sellCount,
    avgScore,
    minScore,
    maxScore,
    scoreSpread,
    signals: orderedEntries
  }
}
