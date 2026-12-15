import type {
  ExternalCashflowItem,
  PortfolioSnapshotRecord,
  TwrPoint,
  TwrSeriesResult,
  XirrResult
} from '../types/domain'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface XirrCashflow {
  date: string // YYYY-MM-DD
  amountMinor: number // Investor perspective: investments/inflows to portfolio < 0; withdrawals/ending value > 0
}

export interface ComputeXirrOptions {
  minSpanDays?: number // Spec §4.2 default: 7 days
  endingValueMissing?: boolean
}

export interface SnapshotValuationAudit {
  missingPrice?: boolean
  missingFx?: boolean
  missingAssets?: string[]
  missingFxPairs?: string[]
  breakReason?: string | null
  assetPricesScaled?: Record<string, number>
  fxRatesMicros?: Record<string, number>
}

// ---------------------------------------------------------------------------
// Date Utilities (Pure UTC day arithmetic — DST & timezone invariant)
// ---------------------------------------------------------------------------

const MS_PER_DAY = 86_400_000
const DAYS_PER_YEAR = 365

/**
 * Parses an ISO date string (YYYY-MM-DD) into an integer UTC day count since epoch.
 * Returns null if invalid.
 */
export function parseIsoDateToUtcDay(dateStr: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!match) return null
  const year = Number.parseInt(match[1], 10)
  const month = Number.parseInt(match[2], 10)
  const day = Number.parseInt(match[3], 10)
  const utcMs = Date.UTC(year, month - 1, day)
  const check = new Date(utcMs)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return Math.floor(utcMs / MS_PER_DAY)
}

/**
 * Converts ledger-perspective ExternalCashflowItems (inflow > 0, outflow < 0)
 * into investor-perspective XIRR cashflows (investment < 0, withdrawal > 0).
 */
export function externalCashflowsToXirrFlows(
  items: readonly ExternalCashflowItem[]
): XirrCashflow[] {
  return items
    .filter((item) => item.amountBaseMinor !== 0)
    .map((item) => ({
      date: item.eventDate,
      amountMinor: -item.amountBaseMinor
    }))
}

// ---------------------------------------------------------------------------
// 1. XIRR Solver (Descartes + Rolle's Theorem Critical-Point Root Isolation +
//    Damped Newton-Raphson + Brent's Method)
// ---------------------------------------------------------------------------

interface ExpTerm {
  tau: number // strictly increasing years from earliest term (tau[0] === 0)
  a: number // non-zero normalized coefficient (max |a| === 1)
}

/**
 * Evaluates a sign-preserving, overflow-proof Dirichlet polynomial:
 *   G(u) = sum_i a_i * exp(-tau_i * u), where u = ln(1 + r).
 *
 * For u >= 0: evaluates sum a_i * exp(-tau_i * u)            (all exponents <= 0)
 * For u <  0: evaluates sum a_i * exp((tau_max - tau_i) * u) (all exponents <= 0)
 * Scaling by exp(tau_max * u) > 0 preserves signs and exact zeros without overflow
 * even across 100+ year spans.
 */
function evalScaledDirichlet(terms: readonly ExpTerm[], u: number): number {
  const n = terms.length
  if (n === 0) return 0
  if (u >= 0) {
    let sum = 0
    for (let i = 0; i < n; i += 1) {
      sum += terms[i].a * Math.exp(-terms[i].tau * u)
    }
    return sum
  }
  const tauMax = terms[n - 1].tau
  let sum = 0
  for (let i = 0; i < n; i += 1) {
    sum += terms[i].a * Math.exp((tauMax - terms[i].tau) * u)
  }
  return sum
}

function evalDirichletAndDeriv(terms: readonly ExpTerm[], u: number): { f: number; df: number } {
  const n = terms.length
  if (n === 0) return { f: 0, df: 0 }
  if (u >= 0) {
    let f = 0
    let df = 0
    for (let i = 0; i < n; i += 1) {
      const t = terms[i]
      const val = t.a * Math.exp(-t.tau * u)
      f += val
      df -= t.tau * val
    }
    return { f, df }
  }
  const tauMax = terms[n - 1].tau
  let f = 0
  let df = 0
  for (let i = 0; i < n; i += 1) {
    const t = terms[i]
    const shift = tauMax - t.tau
    const val = t.a * Math.exp(shift * u)
    f += val
    df += shift * val
  }
  return { f, df }
}

function countSignChanges(terms: readonly ExpTerm[]): number {
  let changes = 0
  let prevSign = 0
  for (let i = 0; i < terms.length; i += 1) {
    const a = terms[i].a
    if (a === 0) continue
    const sign = a > 0 ? 1 : -1
    if (prevSign !== 0 && sign !== prevSign) {
      changes += 1
    }
    prevSign = sign
  }
  return changes
}

function normalizeBigIntTerms(
  raw: ReadonlyArray<{ tau: number; amount: bigint }>
): ExpTerm[] {
  const nonZero = raw.filter((t) => t.amount !== 0n && Number.isFinite(t.tau))
  if (nonZero.length === 0) return []
  const minTau = nonZero[0].tau
  let maxAbs = 0n
  for (let i = 0; i < nonZero.length; i += 1) {
    const abs = nonZero[i].amount < 0n ? -nonZero[i].amount : nonZero[i].amount
    if (abs > maxAbs) maxAbs = abs
  }
  if (maxAbs === 0n) return []
  // Scale to full 53-bit IEEE-754 mantissa precision in [-1, 1] without float overflow
  const SCALE_BITS = 53n
  const SCALE_NUM = 9007199254740992 // 2^53
  return nonZero.map((t) => ({
    tau: t.tau - minTau,
    a: Number((t.amount << SCALE_BITS) / maxAbs) / SCALE_NUM
  }))
}

function normalizeTerms(raw: ReadonlyArray<{ tau: number; a: number }>): ExpTerm[] {
  const nonZero = raw.filter((t) => Number.isFinite(t.a) && t.a !== 0 && Number.isFinite(t.tau))
  if (nonZero.length === 0) return []
  const minTau = nonZero[0].tau
  let maxAbs = 0
  for (let i = 0; i < nonZero.length; i += 1) {
    const abs = Math.abs(nonZero[i].a)
    if (abs > maxAbs) maxAbs = abs
  }
  if (maxAbs === 0) return []
  return nonZero.map((t) => ({
    tau: t.tau - minTau,
    a: t.a / maxAbs
  }))
}

/**
 * Damped Newton-Raphson in u = ln(1 + r) constrained strictly inside (lo, hi).
 */
function dampedNewtonU(
  terms: readonly ExpTerm[],
  lo: number,
  hi: number,
  initialGuess: number
): number | null {
  let u = Math.min(hi - 1e-13, Math.max(lo + 1e-13, initialGuess))
  const tolF = 1e-13
  const tolU = 1e-13

  for (let iter = 0; iter < 50; iter += 1) {
    const { f, df } = evalDirichletAndDeriv(terms, u)
    if (!Number.isFinite(f)) return null
    if (Math.abs(f) <= tolF) return u
    if (!Number.isFinite(df) || Math.abs(df) < 1e-15) return null

    const fullStep = f / df
    let lambda = 1
    let accepted = false
    while (lambda >= 1 / 64) {
      const nextU = u - lambda * fullStep
      if (nextU > lo && nextU < hi) {
        const nextF = evalScaledDirichlet(terms, nextU)
        if (Number.isFinite(nextF) && Math.abs(nextF) < Math.abs(f)) {
          const diff = Math.abs(nextU - u)
          u = nextU
          accepted = true
          if (Math.abs(nextF) <= tolF || diff <= tolU) return u
          break
        }
      }
      lambda *= 0.5
    }
    if (!accepted) return null
  }
  return Math.abs(evalScaledDirichlet(terms, u)) <= 1e-10 ? u : null
}

/**
 * Brent's method in u = ln(1 + r) on a guaranteed sign-change bracket [a0, b0].
 */
function brentRootU(terms: readonly ExpTerm[], a0: number, b0: number): number | null {
  let a = a0
  let b = b0
  let fa = evalScaledDirichlet(terms, a)
  let fb = evalScaledDirichlet(terms, b)

  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return null
  if (fa === 0) return a
  if (fb === 0) return b
  if ((fa > 0 && fb > 0) || (fa < 0 && fb < 0)) return null

  let c = a
  let fc = fa
  let d = b - a
  let e = d
  const eps = 2.220446049250313e-16
  const tol = 1e-13

  for (let iter = 0; iter < 250; iter += 1) {
    if ((fb > 0 && fc > 0) || (fb < 0 && fc < 0)) {
      c = a
      fc = fa
      d = b - a
      e = d
    }
    if (Math.abs(fc) < Math.abs(fb)) {
      a = b
      b = c
      c = a
      fa = fb
      fb = fc
      fc = fa
    }

    const tol1 = 2 * eps * Math.abs(b) + 0.5 * tol
    const xm = 0.5 * (c - b)

    if (Math.abs(xm) <= tol1 || fb === 0) {
      return b
    }

    if (Math.abs(e) >= tol1 && Math.abs(fa) > Math.abs(fb)) {
      const s = fb / fa
      let p: number
      let q: number
      if (a === c) {
        p = 2 * xm * s
        q = 1 - s
      } else {
        const qRatio = fa / fc
        const rRatio = fb / fc
        p = s * (2 * xm * qRatio * (qRatio - rRatio) - (b - a) * (rRatio - 1))
        q = (qRatio - 1) * (rRatio - 1) * (s - 1)
      }
      if (p > 0) {
        q = -q
      } else {
        p = -p
      }

      if (2 * p < Math.min(3 * xm * q - Math.abs(tol1 * q), Math.abs(e * q))) {
        e = d
        d = p / q
      } else {
        d = xm
        e = d
      }
    } else {
      d = xm
      e = d
    }

    a = b
    fa = fb
    if (Math.abs(d) > tol1) {
      b += d
    } else {
      b += xm >= 0 ? tol1 : -tol1
    }
    fb = evalScaledDirichlet(terms, b)
    if (!Number.isFinite(fb)) return null
  }

  return b
}

function solveBracketU(terms: readonly ExpTerm[], lo: number, hi: number): number | null {
  const mid = 0.5 * (lo + hi)
  return dampedNewtonU(terms, lo, hi, mid) ?? brentRootU(terms, lo, hi)
}

function dedupeSorted(values: number[], tol = 1e-8): number[] {
  if (values.length <= 1) return values
  const sorted = [...values].sort((a, b) => a - b)
  const out: number[] = [sorted[0]]
  for (let i = 1; i < sorted.length; i += 1) {
    if (Math.abs(sorted[i] - out[out.length - 1]) > tol) {
      out.push(sorted[i])
    }
  }
  return out
}

const MAX_EXACT_SIGN_CHANGES = 24
const ROOT_ISOLATION_SOLVE_BUDGET = 4000

interface RootIsolationBudget {
  remainingSolves: number
}

interface RootIsolationResult {
  roots: number[]
  exact: boolean
}

/**
 * Exact root isolation in u = ln(1 + r) over [uMin, uMax] using:
 * - Descartes' Rule of Signs for Dirichlet polynomials (k = 1 -> strictly at most 1 root!)
 * - Laguerre-Pólya / Generalized Rolle's Theorem sign-change elimination for k >= 2:
 *   multiplying G(u) by exp(tauPivot * u) where tauPivot sits strictly between the first two
 *   opposite-sign blocks and differentiating produces D(u) with EXACTLY ONE fewer sign change
 *   at every recursion level — regardless of series length n (65+ terms, 1000+ terms!).
 * - Strict compute-budget enforcement: if uniqueness CANNOT be proven within budget on a
 *   pathological high-sign-change series, returns `{ exact: false }` so XIRR never fakes `'ok'`!
 */
function findAllRootsInU(
  terms: readonly ExpTerm[],
  uMin: number,
  uMax: number,
  budget: RootIsolationBudget
): RootIsolationResult {
  const signChanges = countSignChanges(terms)
  if (signChanges === 0 || terms.length < 2) {
    return { roots: [], exact: true }
  }

  // Base case: exactly 1 sign change => Descartes guarantees AT MOST ONE real root in (-inf, +inf)
  if (signChanges === 1) {
    if (budget.remainingSolves <= 0) {
      return { roots: [], exact: false }
    }
    budget.remainingSolves -= 1
    const fLo = evalScaledDirichlet(terms, uMin)
    const fHi = evalScaledDirichlet(terms, uMax)
    if (!Number.isFinite(fLo) || !Number.isFinite(fHi)) {
      return { roots: [], exact: false }
    }
    if (Math.abs(fLo) <= 1e-14) return { roots: [uMin], exact: true }
    if (Math.abs(fHi) <= 1e-14) return { roots: [uMax], exact: true }
    if ((fLo > 0 && fHi < 0) || (fLo < 0 && fHi > 0)) {
      const root = solveBracketU(terms, uMin, uMax)
      return root !== null ? { roots: [root], exact: true } : { roots: [], exact: false }
    }
    return { roots: [], exact: true }
  }

  if (signChanges > MAX_EXACT_SIGN_CHANGES || budget.remainingSolves <= 0) {
    return { roots: [], exact: false }
  }

  // Locate the first sign-change boundary p so tauPivot sits strictly between tau[p-1] and tau[p].
  // H(u) = exp(tauPivot * u) * G(u) shares exact zeros with G(u), and
  // H'(u) = exp(tauPivot * u) * sum((tauPivot - tau_i) * a_i * exp(-tau_i * u))
  // flips every sign from index p onward, strictly eliminating this sign change in ONE step!
  let pivotIdx = -1
  for (let i = 1; i < terms.length; i += 1) {
    if ((terms[i - 1].a > 0 && terms[i].a < 0) || (terms[i - 1].a < 0 && terms[i].a > 0)) {
      pivotIdx = i
      break
    }
  }
  if (pivotIdx <= 0) {
    return { roots: [], exact: false }
  }

  const tauPivot = 0.5 * (terms[pivotIdx - 1].tau + terms[pivotIdx].tau)
  const derivRaw: Array<{ tau: number; a: number }> = []
  for (let i = 0; i < terms.length; i += 1) {
    const coeff = (tauPivot - terms[i].tau) * terms[i].a
    if (coeff !== 0) {
      derivRaw.push({ tau: terms[i].tau, a: coeff })
    }
  }
  const derivTerms = normalizeTerms(derivRaw)
  if (derivTerms.length >= 2 && countSignChanges(derivTerms) >= signChanges) {
    return { roots: [], exact: false }
  }

  const critRes =
    derivTerms.length >= 2
      ? findAllRootsInU(derivTerms, uMin, uMax, budget)
      : { roots: [], exact: true }
  if (!critRes.exact) {
    return { roots: [], exact: false }
  }

  const partition = dedupeSorted([uMin, ...critRes.roots, uMax], 1e-13)
  const vals = partition.map((p) => evalScaledDirichlet(terms, p))
  const roots: number[] = []

  for (let i = 0; i < partition.length; i += 1) {
    const p = partition[i]
    const fp = vals[i]
    if (!Number.isFinite(fp)) {
      return { roots: [], exact: false }
    }

    let bracketedHere = false
    if (i + 1 < partition.length) {
      const q = partition[i + 1]
      const fq = vals[i + 1]
      if (!Number.isFinite(fq)) {
        return { roots: [], exact: false }
      }
      if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) {
        if (budget.remainingSolves <= 0) {
          return { roots: [], exact: false }
        }
        budget.remainingSolves -= 1
        const r = solveBracketU(terms, p, q)
        if (r === null) {
          return { roots: [], exact: false }
        }
        roots.push(r)
        bracketedHere = true
      }
    }

    const bracketedPrev =
      i > 0 && ((vals[i - 1] > 0 && fp < 0) || (vals[i - 1] < 0 && fp > 0))
    if (!bracketedHere && !bracketedPrev && Math.abs(fp) <= 1e-14) {
      roots.push(p)
    }
  }

  return { roots: dedupeSorted(roots, 1e-7), exact: true }
}

// Search domain in u = ln(1 + r): [-12, 12] covers r in [-0.9999938, +162,753]
const XIRR_U_MIN = -12
const XIRR_U_MAX = 12
const XIRR_REASONABLE_R_MIN = -0.9999
const XIRR_REASONABLE_R_MAX = 1000

function toExactMinorBigInt(amount: number): bigint | null {
  if (!Number.isFinite(amount)) return null
  return Number.isInteger(amount) ? BigInt(amount) : BigInt(Math.round(amount))
}

/**
 * Computes annualized XIRR (investor perspective: investments negative, withdrawals & ending value positive).
 * - Merges same-day cashflows and ending value strictly in `bigint` before float scaling (Hardening:).
 * - Uses Descartes' Rule of Signs + Laguerre-Pólya / Rolle sign-change-eliminating root isolation
 *   over arbitrary-length series so closely-spaced multiple roots (e.g. 10.1%, 10.2%, 10.3% across
 *   65+ terms) are ALWAYS detected and rejected as `no_unique_root` (Hardening:).
 * - Never returns `'ok'` unless uniqueness is mathematically proven within budget.
 */
export function computeXirr(
  cashflows: readonly XirrCashflow[],
  asOfDate: string,
  endingValueMinor: number | null,
  options?: ComputeXirrOptions
): XirrResult {
  if (endingValueMinor === null || !Number.isFinite(endingValueMinor) || options?.endingValueMissing) {
    return { rate: null, status: 'missing_valuation' }
  }

  const endDay = parseIsoDateToUtcDay(asOfDate)
  if (endDay === null) {
    return { rate: null, status: 'insufficient_cashflows' }
  }

  // Merge cashflows on identical calendar dates strictly in bigint (zero 53-bit cancellation drift!)
  const byDay = new Map<number, bigint>()
  for (const cf of cashflows) {
    if (!Number.isFinite(cf.amountMinor) || cf.amountMinor === 0) continue
    const day = parseIsoDateToUtcDay(cf.date)
    if (day === null) continue
    const amt = toExactMinorBigInt(cf.amountMinor)
    if (amt === null || amt === 0n) continue
    byDay.set(day, (byDay.get(day) ?? 0n) + amt)
  }
  const endAmt = toExactMinorBigInt(endingValueMinor)
  if (endAmt !== null && endAmt !== 0n) {
    byDay.set(endDay, (byDay.get(endDay) ?? 0n) + endAmt)
  }

  const merged: Array<{ day: number; amount: bigint }> = []
  for (const [day, amount] of byDay.entries()) {
    if (amount !== 0n) {
      merged.push({ day, amount })
    }
  }
  merged.sort((a, b) => a.day - b.day)

  if (merged.length < 2) {
    return { rate: null, status: 'insufficient_cashflows' }
  }

  let hasPositive = false
  let hasNegative = false
  for (const m of merged) {
    if (m.amount > 0n) hasPositive = true
    if (m.amount < 0n) hasNegative = true
  }
  if (!hasPositive || !hasNegative) {
    return { rate: null, status: 'insufficient_cashflows' }
  }

  const minDay = merged[0].day
  const maxDay = merged[merged.length - 1].day
  const spanDays = maxDay - minDay
  const minSpanDays = options?.minSpanDays ?? 7
  if (spanDays < minSpanDays) {
    return { rate: null, status: 'too_short' }
  }

  const terms = normalizeBigIntTerms(
    merged.map((m) => ({
      tau: (m.day - minDay) / DAYS_PER_YEAR,
      amount: m.amount
    }))
  )
  if (terms.length < 2) {
    return { rate: null, status: 'insufficient_cashflows' }
  }

  const isolation = findAllRootsInU(terms, XIRR_U_MIN, XIRR_U_MAX, {
    remainingSolves: ROOT_ISOLATION_SOLVE_BUDGET
  })
  if (!isolation.exact) {
    return { rate: null, status: 'no_unique_root' }
  }

  const distinctRootsR = dedupeSorted(
    isolation.roots
      .map((u) => Math.expm1(u))
      .filter((r) => Number.isFinite(r) && r > -1),
    1e-6
  )

  if (distinctRootsR.length !== 1) {
    return { rate: null, status: 'no_unique_root' }
  }

  const finalRoot = distinctRootsR[0]
  if (finalRoot < XIRR_REASONABLE_R_MIN || finalRoot > XIRR_REASONABLE_R_MAX) {
    return { rate: null, status: 'no_unique_root' }
  }

  const finalU = Math.log1p(finalRoot)
  const residual = evalScaledDirichlet(terms, finalU)
  if (!Number.isFinite(residual) || Math.abs(residual) > 1e-6) {
    return { rate: null, status: 'no_unique_root' }
  }

  return {
    rate: Object.is(finalRoot, -0) ? 0 : finalRoot,
    status: 'ok'
  }
}

// ---------------------------------------------------------------------------
// 2. Forward-Only BOD TWR Series & Max Drawdown
// ---------------------------------------------------------------------------

export function parseSnapshotValuationAudit(
  auditJson: string | null
): SnapshotValuationAudit | null {
  if (!auditJson) return null
  try {
    const parsed: unknown = JSON.parse(auditJson)
    if (parsed && typeof parsed === 'object') {
      return parsed as SnapshotValuationAudit
    }
    return null
  } catch {
    return null
  }
}

function getAuditBreakReason(snapshot: PortfolioSnapshotRecord): string | null {
  const audit = parseSnapshotValuationAudit(snapshot.valuationAuditJson)
  if (!audit) return null
  // Always prioritize valuation-integrity breaks over period-transition breaks so an
  // incomplete ending valuation is never reused as the next day's denominator.
  if (audit.missingPrice || (audit.missingAssets && audit.missingAssets.length > 0)) {
    return 'missing_price'
  }
  if (audit.missingFx || (audit.missingFxPairs && audit.missingFxPairs.length > 0)) {
    return 'missing_fx'
  }
  if (audit.breakReason) return audit.breakReason
  return null
}

/**
 * Computes Forward-Only BOD Time-Weighted Return (TWR) curve and Max Drawdown:
 *   R_k = V_k / (V_{k-1} + CF_k^BOD) - 1
 *   NAV_k = NAV_{k-1} * (1 + R_k)
 *
 * Explicitly breaks the curve (`dailyReturn: null, navUnit: null, breakReason`) whenever
 * a snapshot has missing price/FX, unexplained calibration discrepancy, unperiodized
 * intermediate cashflow, or `V_{k-1} + CF_k^BOD <= 0` — NEVER fakes 0% or Infinity.
 * `maxDrawdown` is reported as a non-negative fraction in [0, 1] computed strictly within
 * contiguous unbroken NAV segments.
 */
export function computeForwardTwrSeries(
  snapshots: readonly PortfolioSnapshotRecord[]
): TwrSeriesResult {
  if (snapshots.length === 0) {
    return {
      points: [],
      cumulativeTwr: null,
      maxDrawdown: null,
      hasBreaks: false
    }
  }

  // Keep highest version per snapshotDate and sort chronologically ascending
  const latestByDate = new Map<string, PortfolioSnapshotRecord>()
  for (const snap of snapshots) {
    const existing = latestByDate.get(snap.snapshotDate)
    if (!existing || snap.version >= existing.version) {
      latestByDate.set(snap.snapshotDate, snap)
    }
  }
  const ordered = Array.from(latestByDate.values()).sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate)
  )

  const points: TwrPoint[] = []
  let hasBreaks = false
  let currentNav: number | null = null
  let prevValuationValid = false
  let prevNetWorth = 0

  let segmentPeakNav: number | null = null
  let maxDrawdown: number | null = null

  const updateDrawdown = (nav: number | null): void => {
    if (nav === null || nav < 0) {
      segmentPeakNav = null
      return
    }
    if (segmentPeakNav === null || nav > segmentPeakNav) {
      segmentPeakNav = nav
    }
    if (segmentPeakNav > 0) {
      const dd = (segmentPeakNav - nav) / segmentPeakNav
      if (maxDrawdown === null || dd > maxDrawdown) {
        maxDrawdown = dd
      }
    }
  }

  for (let i = 0; i < ordered.length; i += 1) {
    const snap = ordered[i]
    const auditBreak = getAuditBreakReason(snap)

    if (auditBreak) {
      hasBreaks = true
      currentNav = null
      // For period-transition breaks (unexplained_calibration / unperiodized_cashflow),
      // the ending valuation on snap.snapshotDate itself IS valid for the NEXT day's denominator!
      // For valuation-integrity breaks (missing_price / missing_fx), snap's valuation is unusable.
      const valuationItselfValid =
        (auditBreak === 'unexplained_calibration' || auditBreak === 'unperiodized_cashflow') &&
        snap.netWorthMinor >= 0
      prevValuationValid = valuationItselfValid
      prevNetWorth = snap.netWorthMinor
      updateDrawdown(null)
      points.push({
        snapshotDate: snap.snapshotDate,
        totalAssetsBaseMinor: snap.totalAssetsMinor,
        netWorthBaseMinor: snap.netWorthMinor,
        bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
        dailyReturn: null,
        navUnit: null,
        breakReason: auditBreak
      })
      continue
    }

    if (i === 0) {
      if (snap.netWorthMinor < 0) {
        hasBreaks = true
        currentNav = null
        prevValuationValid = false
        updateDrawdown(null)
        points.push({
          snapshotDate: snap.snapshotDate,
          totalAssetsBaseMinor: snap.totalAssetsMinor,
          netWorthBaseMinor: snap.netWorthMinor,
          bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
          dailyReturn: null,
          navUnit: null,
          breakReason: 'negative_valuation'
        })
      } else {
        currentNav = 1.0
        prevValuationValid = true
        prevNetWorth = snap.netWorthMinor
        updateDrawdown(currentNav)
        points.push({
          snapshotDate: snap.snapshotDate,
          totalAssetsBaseMinor: snap.totalAssetsMinor,
          netWorthBaseMinor: snap.netWorthMinor,
          bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
          dailyReturn: null,
          navUnit: currentNav,
          breakReason: null
        })
      }
      continue
    }

    // Subsequent days k >= 1
    if (!prevValuationValid) {
      hasBreaks = true
      currentNav = null
      prevValuationValid = snap.netWorthMinor >= 0
      prevNetWorth = snap.netWorthMinor
      updateDrawdown(null)
      points.push({
        snapshotDate: snap.snapshotDate,
        totalAssetsBaseMinor: snap.totalAssetsMinor,
        netWorthBaseMinor: snap.netWorthMinor,
        bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
        dailyReturn: null,
        navUnit: null,
        breakReason: 'prior_valuation_missing'
      })
      continue
    }

    const denom = prevNetWorth + snap.bodExternalCashflowMinor
    if (denom <= 0) {
      hasBreaks = true
      currentNav = null
      prevValuationValid = snap.netWorthMinor >= 0
      prevNetWorth = snap.netWorthMinor
      updateDrawdown(null)
      points.push({
        snapshotDate: snap.snapshotDate,
        totalAssetsBaseMinor: snap.totalAssetsMinor,
        netWorthBaseMinor: snap.netWorthMinor,
        bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
        dailyReturn: null,
        navUnit: null,
        breakReason: 'non_positive_denominator'
      })
      continue
    }

    if (snap.netWorthMinor < 0) {
      hasBreaks = true
      currentNav = null
      prevValuationValid = false
      prevNetWorth = snap.netWorthMinor
      updateDrawdown(null)
      points.push({
        snapshotDate: snap.snapshotDate,
        totalAssetsBaseMinor: snap.totalAssetsMinor,
        netWorthBaseMinor: snap.netWorthMinor,
        bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
        dailyReturn: null,
        navUnit: null,
        breakReason: 'negative_valuation'
      })
      continue
    }

    const dailyReturn = snap.netWorthMinor / denom - 1
    if (currentNav === null) {
      updateDrawdown(1.0)
    }
    const baseNav: number = currentNav ?? 1.0
    const nextNav: number = baseNav * (1 + dailyReturn)
    currentNav = nextNav
    prevValuationValid = true
    prevNetWorth = snap.netWorthMinor
    updateDrawdown(currentNav)

    points.push({
      snapshotDate: snap.snapshotDate,
      totalAssetsBaseMinor: snap.totalAssetsMinor,
      netWorthBaseMinor: snap.netWorthMinor,
      bodExternalCashflowBaseMinor: snap.bodExternalCashflowMinor,
      dailyReturn,
      navUnit: currentNav,
      breakReason: null
    })
  }

  const lastPoint = points[points.length - 1]
  const cumulativeTwr =
    !hasBreaks && lastPoint && lastPoint.navUnit !== null ? lastPoint.navUnit - 1 : null

  return {
    points,
    cumulativeTwr,
    maxDrawdown,
    hasBreaks
  }
}
