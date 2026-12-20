# 星阶 · Gildstep v1.4.0 Architecture Contract & Cross-Platform Specification

> **Status**: Frozen Implementation Contract (`v1.4.0`)
> **Base Commit**: `main` @ `c20845b` (`backup/v1.3.0-c20845b`) · **Feature Branch**: `feat/v1.4-deep-analytics-ai-sync-macos`
> **Machine-Readable Golden Test Vectors**:
> - [`docs/test-vectors/analytics-core-v1.json`](test-vectors/analytics-core-v1.json) (8 deterministic cases)
> - [`docs/test-vectors/s3-sigv4-v1.json`](test-vectors/s3-sigv4-v1.json) (5 deterministic AWS SigV4 vectors + opaque vault ID vector)
> - [`docs/test-vectors/import-presets-v1.json`](test-vectors/import-presets-v1.json) (10 deterministic cases: 6 new presets + 4 Fail-Closed rejections)
> **macOS Build Assets**:
> - [`desktop/resources/icon.icns`](../desktop/resources/icon.icns) (11-chunk multi-resolution PNG ICNS)
> - [`desktop/build/entitlements.mac.plist`](../desktop/build/entitlements.mac.plist) (minimal hardened entitlements)

Both **Desktop (TypeScript / Electron / `node:sqlite`)** and **Android (Kotlin / Jetpack Compose / SQLite)** MUST conform 100% to every formula, schema, rounding rule, and security invariant below and pass all three golden test vector suites with zero drift.

---

## 0. Inherited Fixed-Scale Kernel Invariants (Immutable)

All v1.4.0 modules build directly on the v1.0.0–v1.3.0 fixed-scale integer kernel (`desktop/src/shared/engine/money.ts`, `android/.../domain/money/MoneyMath.kt`, `docs/financial-golden-vectors.json`):

| Constant | Value | Precision / Meaning |
| :--- | ---: | :--- |
| `QTY_SCALE` | `100_000_000` (`1e8`) | 8 decimal places (shares, ETF units, satoshis) |
| `PRICE_SCALE` | `1_000_000` (`1e6`) | 6 decimal places (unit price / NAV) |
| `FX_SCALE` | `1_000_000` (`1e6`) | 6 decimal places (major `baseCurrency` per `1` major `assetCurrency`) |
| `BPS_SCALE` | `10_000` (`1e4`) | `10_000 bps = 100.00%`, `1 bps = 0.01%` |
| Currency Minor Factors | `100` (2 dp) / `1` (0 dp) | 2 dp: `CNY, USD, HKD, EUR, GBP, SGD`; **0 dp**: `JPY, KRW` |
| Integer Rounding | `mulDivHalfEven` | Exact `BigInt` / `BigInteger` Banker's Rounding (Half-to-Even) |
| Floating-Point -> BPS Rounding | `roundHalfAwayFromZero` | `x >= 0 ? floor(x + 0.5) : -floor(-x + 0.5)` on `ratio * 10_000` |

Core exact integer primitives reused across all sections:
- `calcGrossMinor(qtyScaled, unitPriceScaled, currency)` = `mulDivHalfEven(qtyScaled * minorFactor(currency), unitPriceScaled, 1e8 * 1e6)`
- `convertMinorCurrency(amountMinor, fromCurrency, toCurrency, fxRateMicros)` = `fromCurrency === toCurrency ? amountMinor : mulDivHalfEven(amountMinor * minorFactor(toCurrency), fxRateMicros, 1e6 * minorFactor(fromCurrency))`
- `calcFeeMinor(grossMinor, feeBps)` = `mulDivHalfEven(grossMinor, feeBps, 10_000)`

---

## Section A: Deep Investment Analytics

**Golden Vector Fixture**: `docs/test-vectors/analytics-core-v1.json` (8 cases).

### A.1 TWRR vs MWRR (XIRR) + Benchmark Overlay Series

#### 1. Forward BOD Time-Weighted Return (TWRR)
Given chronological daily snapshots $S_0, S_1, \dots, S_n$ (deduplicated by highest `version` per `snapshotDate`) with closing net worth $V_k$ (`closingNetWorthMinor`) and beginning-of-day external cashflow $CF_k$ (`bodExternalCashflowMinor`; deposit $> 0$, withdrawal $< 0$):

- **Anchor Day ($k = 0$)**: If $V_0 \ge 0$ and valuation is complete: $\text{NAV}_0 = 1.0$, $R_0 = \text{null}$.
- **Subsequent Days ($k \ge 1$)**:
  $$\text{denom}_k = V_{k-1} + CF_k$$
  $$R_k = \frac{V_k - \text{denom}_k}{\text{denom}_k} = \frac{V_k}{\text{denom}_k} - 1, \qquad \text{NAV}_k = \text{NAV}_{k-1} \cdot (1 + R_k)$$
- **Fail-Closed Curve Breaks**: Whenever $\text{denom}_k \le 0$, $V_k < 0$, or `valuationAuditJson` reports `missing_price`, `missing_fx`, `unexplained_calibration`, or `unperiodized_cashflow`, emit `dailyReturn = null`, `navUnit = null`, and explicit `breakReason` — **NEVER** fabricate `0%` or `Infinity`.
- **Cumulative TWRR (bps)**: $\text{cumulativeTwrBps} = \text{roundHalfAwayFromZero}((\text{NAV}_{\text{end}} - 1) \times 10\,000)$.
- **Max Drawdown (bps, non-negative magnitude)**: Computed strictly within contiguous unbroken NAV segments:
  $$\text{maxDrawdownBps} = \text{roundHalfAwayFromZero}\!\left(\max_{k} \frac{\text{peakNAV}_k - \text{NAV}_k}{\text{peakNAV}_k} \times 10\,000\right)$$

#### 2. Money-Weighted Return — Annualized MWRR (XIRR)
- **Perspective & Merging**: Investor perspective (investments/inflows to portfolio $< 0$; withdrawals and ending valuation at `asOfDate` $> 0$). Same-day cashflows and `endingValueMinor` MUST be summed strictly in `BigInt`/`Long` before float normalization.
- **Day-Count Basis**: Pure UTC calendar days, `ACT/365`: $\tau_i = (\text{utcDay}_i - \text{utcDay}_0) / 365.0$.
- **Equation**:
  $$\sum_{i=0}^{m} \frac{CF_i}{(1 + r)^{\tau_i}} = 0 \quad \Longleftrightarrow \quad \sum_{i=0}^{m} a_i e^{-\tau_i u} = 0,\quad u = \ln(1 + r),\quad r \in (-0.9999,\ 1000]$$
  Solved via damped Newton-Raphson + Brent's method + Descartes/Rolle root isolation (Desktop `returns.ts`, Android `ReturnsCalculator.kt`).
- **MWRR (bps)**: $\text{mwrrBps} = \text{roundHalfAwayFromZero}(r \times 10\,000)$.
- **Honest Fail-Closed Gating**:
  - `trackingMode != 'transactions_full'` or incomplete external cashflow history $\Rightarrow$ `status = "incomplete_cashflow_history"`, `rate = null`.
  - `spanDays < 7` $\Rightarrow$ `status = "too_short"`, `rate = null`.
  - Missing ending valuation $\Rightarrow$ `status = "missing_valuation"`, `rate = null`.
  - Zero or multiple roots $\Rightarrow$ `status = "no_unique_root"`, `rate = null`.
- **Investor Timing Gap (bps)**: When both MWRR and unbroken TWRR exist over `spanDays >= 30`:
  $$\text{annualizedTwrr} = \text{NAV}_{\text{end}}^{365 / \text{spanDays}} - 1, \qquad \text{timingGapBps} = \text{mwrrBps} - \text{roundHalfAwayFromZero}(\text{annualizedTwrr} \times 10\,000)$$

#### 3. Benchmark Overlay Series (Base = 100 & Exact Excess Return / Alpha)
Canonical v1.4 built-in overlay benchmarks:

| Overlay Symbol | Existing Built-in ID | Name | Native Currency |
| :--- | :--- | :--- | :---: |
| `^GSPC` | `bm-sp500` | S&P 500 | `USD` |
| `^NDX` | `bm-ndx100` | Nasdaq-100 | `USD` |
| `000300.SH` | `bm-csi300` (`000300`) | CSI 300 (沪深300) | `CNY` |

**Common-Start Base-100 Normalization**:
1. Locate the earliest date $t_0$ where BOTH portfolio $\text{NAV}(t_0) > 0$ (unbroken) AND benchmark $\text{closeScaled}(t_0) > 0$ (plus positive `fxToBaseMicros(t_0)` when `fxAdjusted === true`).
2. Benchmark level at date $t$:
   $$B(t) = \begin{cases} \dfrac{\text{closeScaled}(t)}{10^6} \cdot \dfrac{\text{fxToBaseMicros}(t)}{10^6} & \text{if } \text{fxAdjusted} = \text{true} \\[6pt] \dfrac{\text{closeScaled}(t)}{10^6} & \text{otherwise} \end{cases}$$
3. For every portfolio date $t \ge t_0$:
   - $\text{portfolioBase100}(t) = \text{round}_4\!\left(100 \times \dfrac{\text{NAV}(t)}{\text{NAV}(t_0)}\right)$ (strictly `100` at $t_0$).
   - If benchmark bar (or required FX) is missing on date $t$: emit `benchmarkBase100 = null`, `excessReturnBps = null`, `gapReason = "missing_benchmark_point"` (never fabricate closes).
   - Otherwise:
     $$\text{benchmarkBase100}(t) = \text{round}_4\!\left(100 \times \frac{B(t)}{B(t_0)}\right)$$
     $$\text{excessReturnBps}(t) = \text{roundHalfAwayFromZero}\!\left(\left[\left(\frac{\text{NAV}(t)}{\text{NAV}(t_0)} - 1\right) - \left(\frac{B(t)}{B(t_0)} - 1\right)\right] \times 10\,000\right)$$
   - Notice exact arithmetic alignment: `portfolioBase100(t) - benchmarkBase100(t)` equals `excessReturnBps(t) / 100` (within 0.01 display rounding).

---

### A.2 3-Factor Return Attribution (Exact Integer Conservation)

Every holding $i$ over a valuation period $[t_{\text{start}}, t_{\text{end}}]$ with quantity `qtyScaled`, start/end unit prices (`startPriceScaled`, `endPriceScaled`), currency $C$, base currency $B$, start/end FX rates (`startFxMicros`, `endFxMicros`), net period dividends/interest, and uncapitalized fees decomposes into 4 exact integer base-currency minor-unit fields:

1. **Exact Endpoint Valuations**:
   - `startNativeMinor = calcGrossMinor(qtyScaled, startPriceScaled, C)`
   - `endNativeMinor   = calcGrossMinor(qtyScaled, endPriceScaled, C)`
   - `startBaseMinor   = convertMinorCurrency(startNativeMinor, C, B, startFxMicros)`
   - `endBaseMinor     = convertMinorCurrency(endNativeMinor, C, B, endFxMicros)`
2. **Price vs. FX Decomposition (Start-FX Price / End-Value FX with Zero-FX-Move Purity)**:
   This implements the exact algebraic identity $P_1 Q \cdot \text{FX}_1 - P_0 Q \cdot \text{FX}_0 = (P_1 - P_0) Q \cdot \text{FX}_0 + P_1 Q \cdot (\text{FX}_1 - \text{FX}_0)$ in exact integer arithmetic:
   - **Case 1 (Base Currency or Unchanged FX: $C = B$ OR `startFxMicros === endFxMicros`)**:
     ```
     fxPnlMinor    = 0
     pricePnlMinor = endBaseMinor - startBaseMinor
     ```
     *(Guarantees zero phantom ±1 minor-unit FX noise on pegged or unchanged FX rates — pinned by vector `attribution-3factor-zero-fx-move-and-krw`!)*
   - **Case 2 (Cross-Currency with FX Movement: $C \ne B$ AND `startFxMicros !== endFxMicros`)**:
     ```
     pricePnlMinor = convertMinorCurrency(endNativeMinor - startNativeMinor, C, B, startFxMicros)
     fxPnlMinor    = (endBaseMinor - startBaseMinor) - pricePnlMinor
     ```
     *(Any ≤1 minor-unit Half-Even rounding remainder between `endBase - startBase` and `pricePnl + rawFxPnl` is absorbed deterministically into `fxPnlMinor`, ensuring `pricePnlMinor + fxPnlMinor === endBaseMinor - startBaseMinor` identically in TypeScript and Kotlin.)*
3. **Net Dividend & Fee Factors**:
   - `dividendNetMinor = sum(convertMinorCurrency(divGrossNative - divTaxNative, C, B, divTxFxMicros))`
     *(Withholding tax is already netted inside `dividendNetMinor` so it is NEVER double-subtracted in `feeMinor`.)*
   - `feeMinor = sum(convertMinorCurrency(explicitFeeNative, C, B, feeTxFxMicros))` (non-negative magnitude $\ge 0$).
4. **Total P&L & Exact Conservation Identity**:
   $$\text{totalPnlMinor} = (\text{endBaseMinor} - \text{startBaseMinor}) + \text{dividendNetMinor} - \text{feeMinor}$$
   $$\boxed{\text{pricePnlMinor} + \text{fxPnlMinor} + \text{dividendNetMinor} - \text{feeMinor} \equiv \text{totalPnlMinor}}$$
   Portfolio-level totals are exact integer sums across holdings, preserving the exact conservation identity with **zero residual** across USD→CNY, HKD→CNY, JPY(0-dp)→CNY(2-dp), and KRW(0-dp)→USD(2-dp).
5. **Relationship to Lifetime Cost-Basis Waterfall (`accounting.ts` / `AttributionCalculator.kt`)**:
   For cumulative since-inception positions (multiple historical lots at differing acquisition FX rates), `pricePnlBase = convert(endNative - costNative, endFx)` and `fxPnlBase = (endBase - costBase) - pricePnlBase` preserves the same exact identity `pricePnl + fxPnl + dividendNet - fee == totalPnl`. Period analytics views MUST use the Period Start-FX formula above so Desktop and Android match `analytics-core-v1.json` bit-for-bit.

---

### A.3 Dividend Calendar, 12-Month Passive Cashflow Forecast & Yield on Cost (YoC)

Builds cleanly on `desktop/src/shared/engine/income.ts`:

1. **24-Month Rolling Window**:
   - **Trailing 12M Received**: `(asOfDate - 12 months, asOfDate]` bucketed into 12 monthly slots `YYYY-MM`.
   - **Projected 12M Forward**: `(asOfDate, asOfDate + 12 months]` bucketed into 12 monthly slots `YYYY-MM`, strictly distinguishing `status: "announced"` vs `status: "estimated"`.
2. **Withholding Tax Presets (`taxWithholdingBps` in `0..10_000`)**:
   `none` (`0`), `us_w8ben_10` (`1000`), `us_default_30` (`3000`), `hk_connect_20` (`2000`), `cn_hold_10` (`1000`), `cn_hold_20` (`2000`), `custom` (`0..10_000`).
   - `taxMinor = calcFeeMinor(grossMinor, taxWithholdingBps)`
   - `netMinor = grossMinor - taxMinor`
3. **Yield on Cost (`yocBps`)**:
   - Open holding (`currentQtyScaled > 0` and `costBasisMinor > 0`, native currency):
     ```
     yocGrossBps = mulDivHalfEven(ttmOrProjectedRegularGrossMinor, 10_000, costBasisMinor)
     yocNetBps   = mulDivHalfEven(ttmOrProjectedRegularNetMinor,   10_000, costBasisMinor)
     ```
   - Closed holding (`currentQtyScaled <= 0`) or zero cost basis: `yocGrossBps = null`, `yocNetBps = null`, `forward12mEstimated* = null`.
4. **Split-Adjusted Forward 12M Projection & Hard Safety Rules**:
   - For each regular (`isSpecial === false`) trailing 12M payout sample $s$:
     ```
     splitAdjustedHistQty = mulDivHalfEven(s.qtyAtEventScaled, s.subsequentSplitFactorMicros, 1_000_000)
     projectedGrossMinor  = mulDivHalfEven(s.grossMinor, currentQtyScaled, splitAdjustedHistQty)
     projectedTaxMinor    = calcFeeMinor(projectedGrossMinor, taxWithholdingBps)
     projectedNetMinor    = projectedGrossMinor - projectedTaxMinor
     projectedBaseNet     = convertMinorCurrency(projectedNetMinor, assetCurrency, baseCurrency, currentFxMicros)
     ```
   - **Special Distribution Exclusion**: `isSpecial === true` payouts count in `totalReceived12mBaseMinor`, but are **strictly excluded** from `yocGrossBps`, `yocNetBps`, and forward 12M projections.
   - **Announced Supersedes Estimated**: If an `announced` regular payout exists for `(assetId, YYYY-MM)`, the `estimated` entry for the same `(assetId, YYYY-MM)` is suppressed from forward calendar buckets to prevent double-counting.
   - **Read-Only Isolation**: Forecasts NEVER write cash entries or inflate investable cash.

---

### A.4 What-If Stress Test & Lump-Sum vs DCA Sandbox

#### 1. Multi-Factor Stress Test
- **Shock Precedence**: For each positive non-liability holding:
  - `priceShockBps = clamp(scenario.marketShockBps?.[market] ?? scenario.assetClassShockBps?.[assetClass] ?? 0, -9900, 30000)`
  - `fxShockBps = currency === baseCurrency ? 0 : clamp(scenario.fxShockBpsByCurrency?.[currency] ?? 0, -9900, 30000)`
- **Exact BigInt Multiplicative Shock**:
  $$\text{shockedValueMinor} = \text{mulDivHalfEven}\!\Big(\text{baseMinor} \times (10\,000 + \text{priceShockBps}),\ 10\,000 + \text{fxShockBps},\ 100\,000\,000\Big)$$
- **Portfolio & Liquidity Metrics**:
  - Liabilities NEVER shrink during asset drawdowns (`shockedLiabilitiesBaseMinor = currentLiabilitiesBaseMinor`).
  - Cash buckets apply `assetClassShockBps.cash` (default `0`) + non-base `fxShockBps`.
  - `shockedNetWorthBaseMinor = shockedTotalAssetsBaseMinor - liabilitiesBaseMinor`
  - `totalDeltaMinor = shockedNetWorthBaseMinor - currentNetWorthBaseMinor`
  - `netWorthDeltaBps = currentNetWorthBaseMinor > 0 ? mulDivHalfEven(totalDeltaMinor, 10_000, currentNetWorthBaseMinor) : null`
  - `maxDrawdownImpactBps = totalDeltaMinor < 0 ? -netWorthDeltaBps : 0` (non-negative drawdown impact magnitude)
  - `currentInvestableCashMinor = currentAvailableCashBaseMinor - mandatoryReservedBaseMinor`
  - `shockedInvestableCashMinor = shockedAvailableCashBaseMinor - mandatoryReservedBaseMinor`
  - `investableCashImpactMinor = shockedInvestableCashMinor - currentInvestableCashMinor`
  - `triggersCashShortfall = shockedInvestableCashMinor < 0`

#### 2. Lump-Sum vs N-Month DCA Target Weight Convergence Sandbox
Simulates deploying `deployAmountBaseMinor > 0` across buckets $\{b_i\}$ with target weights `targetWeightBps_i` ($\sum w_i = 10\,000$), transaction fee `feeBps`, and optional deterministic monthly bucket returns `monthlyReturnBpsByBucket[b_i]`:

- **Deficit-Proportional Buy-Only Allocation Step** (for chunk $C_m > 0$ into current bucket values $\{V_i\}$):
  1. $T_{\text{post}} = \sum_i V_i + C_m$.
  2. $\text{deficit}_i = \max\!\big(0,\ \text{mulDivHalfEven}(T_{\text{post}}, w_i, 10\,000) - V_i\big)$.
  3. Distribute $C_m$ across buckets using **Exact BigInt Largest-Remainder** (`allocateBigIntLargestRemainder`, deterministic tie-break by bucket index) weighted by $\text{deficit}_i$ (or by $w_i$ if $\sum \text{deficit}_i = 0$).
  4. Deduct fee per bucket: $\text{fee}_i = \text{mulDivHalfEven}(\text{alloc}_i, \text{feeBps}, 10\,000)$, update $V_i \leftarrow V_i + \text{alloc}_i - \text{fee}_i$.
  5. Apply monthly return: $V_i \leftarrow \text{mulDivHalfEven}(V_i, 10\,000 + r_i, 10\,000)$.
- **Lump-Sum Path**: Deploy full `deployAmountBaseMinor` at start of Month 1, then compound for `monthsN` months.
- **N-Month DCA Path**: Split `deployAmountBaseMinor` into $N$ exact integer installments (`q = floor(total / N)`, first `total % N` months receive `q + 1`, remainder receive `q`; exact sum === `deployAmountBaseMinor`). For $m = 1 \dots N$, deploy installment $m$, record `postDeployMaxDriftBps`, apply monthly returns, and record `endOfMonthMaxDriftBps = max_i |actualWeightBps_i - targetWeightBps_i|`.
- **Comparison Outputs**: `endingValueDeltaDcaMinusLumpSumMinor = dca.endingTotalBaseMinor - lumpSum.endingTotalBaseMinor`, `driftDeltaDcaMinusLumpSumBps = dca.finalMaxDriftBps - lumpSum.finalMaxDriftBps`.

---

## Section B: AI Smart Steward & Android Synergy

### B.1 Direct API Key Provider (`api_key`) Schema & Network Isolation

Extends `AgentProviderId` with `'api_key'` across both Desktop and Android.

#### Non-Secret Config Schema (Local-Only — NEVER Synced)
```json
{
  "providerId": "api_key",
  "providerProtocol": "openai_compatible | anthropic | gemini",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4.1-mini",
  "dataSharingMode": "full | redacted",
  "hasStoredApiKey": true,
  "timeoutSeconds": 60,
  "updatedAt": "2026-12-20T14:00:00.000Z"
}
```

#### Protocol Wire Adapters
| `providerProtocol` | Endpoint Path | Auth Header | Notes |
| :--- | :--- | :--- | :--- |
| `openai_compatible` | `POST <baseUrl>/chat/completions` | `Authorization: Bearer <apiKey>` | Supports OpenAI, DeepSeek, OpenRouter, DashScope, SiliconFlow, loopback Ollama `/v1` |
| `anthropic` | `POST <baseUrl>/v1/messages` | `x-api-key: <apiKey>` + `anthropic-version: 2023-06-01` | Requires explicit `max_tokens`; `<model>` is an opaque user-supplied model ID |
| `gemini` | `POST <baseUrl>/v1beta/models/<model>:generateContent` | `x-goog-api-key: <apiKey>` | **NEVER** place API key in URL query string (`?key=...`) |

#### Security Redlines (`AiProviderPolicy` Silo)
1. **Strict HTTPS**: `baseUrl` MUST use `https://`. Plaintext `http://` is permitted **ONLY** for explicit loopback hosts (`127.0.0.1`, `[::1]`, `localhost`) for local inference gateways.
2. **SSRF & Redirect Hardening**: Reject link-local/metadata IPs (`169.254.0.0/16`, `fe80::/10`), URL-embedded credentials (`user:pass@host`), and ALL 3xx redirects (`redirect: 'manual'`). Isolate traffic in dedicated Desktop session partition `persist:ai-provider` and dedicated Android OkHttp client.
3. **Encrypted Key-At-Rest (Zero Plaintext Anywhere)**:
   - **Desktop**: Electron `safeStorage.encryptString(apiKey)` stored in `<userData>/security/ai-api-key.enc.bin` (OS DPAPI on Windows, Keychain on macOS, libsecret on Linux). Fail-closed if `safeStorage.isEncryptionAvailable()` is false.
   - **Android**: Android Keystore 256-bit `AES/GCM/NoPadding` key (`alias = "gildstep_ai_api_key_v1"`, non-exportable) wrapping ciphertext + 12-byte random IV in app-private storage (`allowBackup = false`).
   - **Hard Prohibitions**: API keys MUST NEVER appear in `agent-config.json`, SQLite tables, renderer Zustand/ViewModel state, structured logs, error messages, `.gsbackup` exports, or `GSOP1` sync payloads.

### B.2 Data Sharing Policy (`dataSharingMode`) & Global UI Privacy Mode

| Setting | Values | Default | Behavior |
| :--- | :--- | :--- | :--- |
| `dataSharingMode` | `'full' \| 'redacted'` | `'full'` (ONLY after user actively configures a provider; zero outbound AI traffic prior to opt-in) | Toggleable anytime in Settings and AI Drawer header with clear visual badge. `'full'` maps to existing `full_amounts`; `'redacted'` maps to `privacy_ratio_only` (strips all amounts, quantities, costs, account names, free-text notes; sends weights/ratios/risk flags only). In BOTH modes, secrets/API keys/sync tokens/account numbers/paths are strictly stripped. |
| Global UI Privacy Mode (`8362517` canary) | `boolean` | Independent of AI mode | **ALWAYS** masks rendered UI amounts, AI response cards containing amounts, OS notifications, logs, and validation errors regardless of `dataSharingMode`. Canary digits `8362517` MUST NEVER leak into masked UI DOM, notifications, or error copy. |

### B.3 Synced AI Weekly Brief & Audit Summary Envelope (`ai_weekly_brief_v1`)

Carried inside the existing E2E-encrypted `GSOP1` sync channel (`opType = "AI_WEEKLY_BRIEF_UPSERT"`, `entityType = "ai_weekly_brief"`, `entityId = briefId`, encrypted with `opEncKey(keyEpoch)` — cloud stores ciphertext ONLY!). Older v1.0–v1.3 clients safely quarantine unknown `opType` per Sync Protocol v1 Conflict Case #13 without affecting any financial holding or cash bucket.

```json
{
  "schemaVersion": "ai_weekly_brief_v1",
  "briefId": "brief-2026-W51-zh-CN",
  "generatedAt": "2026-12-20T09:00:00.000Z",
  "locale": "zh-CN",
  "sourceDevice": "Desktop",
  "periodLabel": "2026-12-14 ~ 2026-12-20",
  "auditIssueCount": 2,
  "rebalanceDriftMaxBps": 420,
  "upcomingEarningsCount": 3,
  "headline": "组合本周净值小幅上行，美股权重略超目标区间，建议关注下周财报窗口",
  "highlights": [
    {
      "category": "performance | attribution | risk | dividend | rebalance | audit",
      "severity": "ok | info | warn | danger",
      "title": "string (<= 120 chars)",
      "detail": "string (<= 500 chars)"
    }
  ],
  "actionItems": [
    {
      "id": "act-1",
      "priority": "high | medium | low",
      "title": "string (<= 120 chars)",
      "rationale": "string (<= 400 chars)",
      "targetView": "overview | analytics | holdings | rebalance | income | alerts | settings",
      "symbol": "AAPL"
    }
  ],
  "disclaimer": "仅供参考，不构成投资、税务或法律建议。"
}
```

**Hard Validation & Sanitization Constraints**:
- Canonical serialized UTF-8 byte length **MUST NOT exceed `65,536` bytes (`64 KiB`)**; reject fail-closed if exceeded.
- Array bounds: `highlights.length <= 12`, `actionItems.length <= 10`, `headline.length <= 280`.
- Counters: `auditIssueCount >= 0`, `rebalanceDriftMaxBps >= 0`, `upcomingEarningsCount >= 0` (safe non-negative integers).
- `sourceDevice`: sanitized user-facing device label (`<= 64` chars) — NEVER raw OS hostname, IP, or MAC address.
- **Content Sanitization**: Strip/reject raw HTML tags (`<script>`, `<iframe>`, `<img ...>`), `javascript:`/`data:` URIs, and remote Markdown images `![...](http...)`. Render strictly as plain text / safe inline text spans.
- **Non-Economic Sync Semantics**: Resolved via LWW on `(briefId, generatedAt)` and NEVER quarantines any economic holding/cash bucket.

### B.4 Natural Language Quick Entry Preview Contract (`nl_quick_entry_draft_v1`)

Two-stage draft generation:
1. **Stage 1 — Local Deterministic Rule Parser** (`nlActionParser.ts` / `NlBookkeepingParser.kt`): runs 100% offline first with zero network calls.
2. **Stage 2 — Optional AI-Assisted Structured JSON Parser**: invoked ONLY when the user explicitly requests AI parsing (or clicks "AI Assist") AND an AI provider is configured.

**Structured Draft Wire Schema**:
```json
{
  "schemaVersion": "nl_quick_entry_draft_v1",
  "draftId": "uuid",
  "source": "rule_parser | ai_assisted",
  "eventType": "BUY | SELL | DIVIDEND | INTEREST | FEE | DEPOSIT | WITHDRAW | TRANSFER_INTERNAL",
  "eventDate": "2026-12-20",
  "symbol": "AAPL",
  "market": "US",
  "accountHint": "US Broker",
  "currency": "USD",
  "quantityStr": "10",
  "unitPriceStr": "225.50",
  "grossAmountStr": "2255.00",
  "feeStr": "1.00",
  "taxStr": "0.00",
  "note": "Monthly core add",
  "confidence": "high | medium | low",
  "validationErrors": [],
  "warnings": []
}
```

**Strict Safety Gate (NEVER Blind-Commit)**:
- All numeric strings MUST pass strict `MoneyMath` validation (`QTY <= 8 dp`, `PRICE <= 6 dp`, `MINOR <= 2 dp` or `0 dp` for JPY/KRW, non-negative quantities/fees).
- `eventType` MUST belong to the explicit 8-type allowlist above; `currency` MUST belong to `CURRENCIES`; `eventDate` MUST be a valid calendar date `YYYY-MM-DD`.
- Both rule-parsed AND AI-assisted drafts MUST open in a **User Confirmation Modal** displaying the resolved account, instrument, currency, calculated cash impact, and any warnings/errors. SQLite ledger mutation occurs **ONLY** after explicit user confirmation (`confirmDraft`).

---

## Section C: Physically Isolated Demo Sandbox Mode

### C.1 Physical Storage Isolation

| Platform | Real Ledger DB (Untouched) | Demo Sandbox DB (Isolated & Ephemeral) |
| :--- | :--- | :--- |
| **Desktop** | `<userData>/data/gildstep.db` | `<userData>/data/gildstep-demo.sqlite` (+ `-wal`, `-shm`) |
| **Android** | `<filesDir>/databases/gildstep_ledger.db` | `<filesDir>/databases/gildstep_demo.db` (+ `-wal`, `-shm`) |

Both `gildstep-demo.sqlite` and `gildstep_demo.db` are permanently gitignored (`*.sqlite*`, `*.db*`) and blocked by `guard-sensitive-files.ps1`.

### C.2 Deterministic Multi-Market Seed Dataset (`demo_seed_v1`)
Entering Demo Mode creates a fresh, verified Demo DB seeded deterministically (anchored to `demoAnchorDate ?? today`):
- **Accounts (5)**: US Equities Broker (`USD`), CN A-Share Broker (`CNY`), HK Broker (`HKD`), CN OTC Fund Account (`CNY`), Cash Reserve Wallet (`CNY`/`USD`).
- **Multi-Market Holdings**:
  - US: `AAPL`, `MSFT`, `VOO` (`USD`)
  - CN A-Share / ETF: `600519`, `510300` (`CNY`)
  - HK: `00700` (`HKD`)
  - CN OTC Fund: `110011` (`CNY`)
  - Cash & 1 upcoming mandatory reserve obligation (to demonstrate Investable Cash & What-If Cash Shortfall).
- **Analytics History**: $\ge 180$ calendar days of continuous unbroken daily portfolio snapshots + cached benchmark series (`^GSPC`, `^NDX`, `000300.SH`), deterministic spot & historical FX rates (`USD/CNY`, `HKD/CNY`, `JPY/CNY`), $\ge 6$ TTM regular dividend receipts + $\ge 2$ future announced payouts, and 1 localized sample `ai_weekly_brief_v1` envelope (`zh-CN` / `en`).

### C.3 Hard Isolation & Side-Effect Blockers While Active
While `activeProfile === 'demo'`:
1. **ALL Sync Transports HARD-BLOCKED**: `SyncCoordinator`, S3, Google Drive, WebDAV, Folder/SAF, Tailscale, and LAN HTTP server/client MUST refuse execution with `DEMO_MODE_SYNC_BLOCKED`. Real sync outbox, cursors, and cloud buckets are unreachable.
2. **ALL Broker Live / Write Connections HARD-BLOCKED**: Broker OAuth, live sync, and order preview/submit reject with `DEMO_MODE_BROKER_BLOCKED`.
3. **Auto-Backup Isolation**: Automatic real-ledger backup triggers (`backups/auto/`) are suspended so demo databases never pollute real backup slots.
4. **Credential Isolation**: Real sync secrets, broker credentials, and Recovery Passphrase flows are disabled.

### C.4 Persistent Banner & One-Click Clean Exit
- A persistent, non-dismissible top banner MUST stay visible across all views in Demo Mode with a one-click **"退出演示 / Exit Demo"** action.
- **Deterministic Exit Sequence**:
  1. Acquire write lock and close Demo SQLite connection cleanly.
  2. Delete `gildstep-demo.sqlite` (Desktop) / `gildstep_demo.db` (Android) AND all companion `-wal`, `-shm`, `-journal` files, verifying deletion succeeded.
  3. Clear in-memory renderer/ViewModel caches, re-open real DB (`gildstep.db` / `gildstep_ledger.db`), and restore normal sync/backup runtime state.

---

## Section D: 6 New Domestic and Broker CSV Import Presets

**Golden Vector Fixture**: `docs/test-vectors/import-presets-v1.json` (10 cases: 6 preset suites + 4 Fail-Closed rejection suites).

In addition to the existing 12 presets (`generic`, `futu_cn`, `tiger_brokers`, `ibkr_activity`, `schwab_csv`, `cn_broker_gb`, `eastmoney_cn`, `tonghuashun_cn`, `tiantian_fund`, `alipay_fund`, `okx_spot`, `binance_spot`), v1.4 adds **6 domestic & cross-market broker/fund presets** (18 total):

| # | Preset ID | Display Name (ZH / EN) | `institutionCode` | Default Currency | Encodings | Primary Detection Anchor Headers |
| :-: | :--- | :--- | :--- | :---: | :--- | :--- |
| 1 | `snowball_x` | 雪盈证券 (Snowball X) / Snowball X Securities | `SNOWBALL_X` | `USD` | `utf-8`, `gb18030` | `雪盈佣金` OR (`标的类别` + `平台费` + `监管费` + `股票代码`) |
| 2 | `huatai_cn` | 华泰证券 (涨乐财富通) / Huatai Securities (ZLCFT) | `HUATAI_CN` | `CNY` | `gb18030`, `utf-8` | `证券代码` + (`净佣金` + `规费` OR `净佣金` + `资金账号` + `发生金额`) |
| 3 | `cmb_sec_cn` | 招商证券 (智远一户通) / China Merchants Securities | `CMB_SEC_CN` | `CNY` | `gb18030`, `utf-8` | `证券代码` + (`业务标志` + (`交收编号` OR `清算金额`) OR (`交收编号` + `经手费` + `证管费`)) |
| 4 | `citic_cn` | 中信证券 (信e投) / CITIC Securities | `CITIC_CN` | `CNY` | `gb18030`, `utf-8` | `证券代码` + `交割日期` + (`标准佣金` OR `市场名称`) |
| 5 | `wechat_lct` | 微信理财通 / WeChat Wealth (Licaitong) | `WECHAT_LCT` | `CNY` | `utf-8`, `gb18030` | `理财通单号` OR (`产品代码` + `交易金额(元)` + (`确认份额` OR `确认净值`)) |
| 6 | `danjuan_fund` | 蛋卷基金 / 雪球基金 / Danjuan & Xueqiu Fund | `DANJUAN_FUND` | `CNY` | `utf-8`, `gb18030` | `蛋卷单号` OR (`基金代码` + `组合名称` + (`下单金额(元)` OR `确认金额(元)`)) |

### D.1 Detection Precedence (Zero Preset Collisions)
`detectImportPreset` / `CsvImportPresets.detectPreset` MUST evaluate specific presets before generic ones in this exact order:
`ibkr_activity` → `schwab_csv` → `okx_spot` → `binance_spot` → **`wechat_lct`** → **`danjuan_fund`** → `tiantian_fund` → `alipay_fund` → **`snowball_x`** → `tiger_brokers` → `futu_cn` → **`huatai_cn`** → **`cmb_sec_cn`** → **`citic_cn`** → `eastmoney_cn` → `tonghuashun_cn` → `cn_broker_gb` → `generic`.

### D.2 Exact Field & Event Normalization Rules

1. **`snowball_x` (US/HK Spot Broker)**:
   - Sample Headers: `成交时间,交易市场,标的类别,股票代码,股票名称,买卖方向,成交数量,成交均价,成交金额,币种,雪盈佣金,平台费,监管费,印花税,订单号`
   - Symbol: strip `US.`/`HK.`/`.US`/`.HK`; pad numeric HK tickers to 5 digits (`700.HK` → `00700`).
   - Fees & Tax: `feeMinor = 雪盈佣金 + 平台费 + 监管费 (+ 清算费/交收费/其他费用)`; `taxMinor = 印花税 + 股息税/预扣税`.
2. **`huatai_cn`, `cmb_sec_cn`, `citic_cn` (Domestic A-Share Delivery Slips)**:
   - Sample Headers:
     - `huatai_cn`: `成交日期,发生时间,证券代码,证券名称,买卖标志,成交价格,成交数量,成交金额,发生金额,净佣金,印花税,过户费,规费,股东代码,资金账号,合同编号,交易所`
     - `cmb_sec_cn`: `发生日期,成交时间,业务标志,证券代码,证券名称,成交均价,成交数量,成交金额,清算金额,佣金,印花税,过户费,经手费,证管费,交收编号,币种`
     - `citic_cn`: `交割日期,市场名称,证券代码,证券名称,业务类型,成交数量,成交价格,成交金额,清算金额,标准佣金,印花税,过户费,其他费用,成交编号,币种`
   - Symbol: strip `SH`/`SZ`/`BJ` prefix or `.SH`/`.SZ`/`.SS`/`.BJ` suffix; preserve 6-digit A-share/ETF/BSE `920xxx` codes (`market: CN_A` or `CN_ETF`).
   - Gross Amount Precedence:
     - For `BUY`/`SELL`: prefer `成交金额` (pure trade gross, excluding fees/tax) whenever positive, else `calcGrossMinor(qty, price, currency)`.
     - For `DEPOSIT`/`WITHDRAW`/`DIVIDEND`/`INTEREST`: take `abs(发生金额)` or `abs(清算金额)` when `成交金额` is 0 or empty.
   - Fee & Tax Summation:
     - `huatai_cn`: `feeMinor = 净佣金 + 过户费 + 规费 (+ 经手费/证管费/其他费)`; `taxMinor = 印花税 + 红利税`.
     - `cmb_sec_cn`: `feeMinor = 佣金 + 过户费 + 经手费 + 证管费`; `taxMinor = 印花税 + 红利税`.
     - `citic_cn`: `feeMinor = 标准佣金 + 过户费 + 其他费用`; `taxMinor = 印花税 + 红利税`.
3. **`wechat_lct` & `danjuan_fund` (OTC Mutual Funds)**:
   - Sample Headers:
     - `wechat_lct`: `交易时间,确认日期,产品代码,产品名称,交易类型,交易状态,交易金额(元),确认份额,确认净值,手续费(元),理财通单号,分红方式`
     - `danjuan_fund`: `下单日期,确认日期,基金代码,基金名称,组合名称,交易类型,交易状态,下单金额(元),确认金额(元),确认份额(份),确认净值,手续费(元),蛋卷单号`
   - Date: prefer `确认日期` when non-empty, else fallback to `交易时间`/`下单日期`.
   - Gross Amount: prefer `确认金额(元)` when positive (so fee is NEVER double-counted into confirmed subscription cost basis), else `下单金额(元)`/`交易金额(元)`.
   - Event Classification:
     - `买入`/`申购`/`定投`/`计划买入`/`一键买入`: if status is `待确认`/`确认中`/`处理中`/`在途` OR `quantityScaled === 0` $\Rightarrow$ `FUND_SUBSCRIBE_PENDING`; if confirmed (`已确认`/`确认成功`/`交易成功`) and `quantityScaled > 0` $\Rightarrow$ `FUND_SUBSCRIBE_CONFIRM`.
     - `取出`/`赎回`/`卖出`/`计划卖出`/`快速取出`/`普通取出` $\Rightarrow$ `SELL`.
     - `红利再投`/`份额分红` $\Rightarrow$ `DRIP`. **Critical Guard**: A metadata column `分红方式 = 红利再投` MUST promote to `DRIP` **ONLY** when `交易类型` is a dividend event (`分红`/`收益发放`), **NEVER** overriding a `买入`/`申购`/`定投`/`赎回` row! (Pinned by vector `preset-wechat-lct-confirmed-pending-redeem` row 1.)
     - `现金分红`/`分红`/`收益发放` $\Rightarrow$ `DIVIDEND`.

### D.3 Mandatory Fail-Closed Rejection Rules

| Condition | Trigger Keywords / Pattern | Required `errorCode` | `errorField` |
| :--- | :--- | :--- | :--- |
| Derivatives / Short Margin | `OPT`, `OPTION`, `FUT`, `FUTURE`, `WARRANT`, `期权`, `期货`, `窝轮`, `牛熊证`, `融券`, `两融强平`, `卖空`, `SHORT` | `UNSUPPORTED_ASSET` | `assetType` or `eventType` |
| Ambiguous Multi-Leg Swap | `组合调仓`, `基金转换`, `一键调仓`, `货币转换` | `UNSUPPORTED_INCOMPLETE_ENTRY` | `eventType` |
| Cancelled / Failed Fund Order | Status in `失败`, `撤单`, `已撤单`, `取消`, `已取消`, `作废` | `UNSUPPORTED_EVENT_TYPE` | `status` |
| Unmapped Non-Spot Action | `担保品划转`, `质押回购`, `国债逆回购`, unknown action string | `UNSUPPORTED_EVENT_TYPE` | `eventType` |
| Non-Fiat / Stablecoin Currency | `USDT`, `USDC`, `BTC`, unknown currency token | `UNSUPPORTED_CURRENCY` | `currency` |
| Invalid Calendar Date | Missing date or impossible date (e.g., `2026-02-30`) | `INVALID_DATE` | `eventDate` |

---

## Section E: Lower-Friction Encrypted Cloud Sync

**Golden Vector Fixture**: `docs/test-vectors/s3-sigv4-v1.json` (5 AWS SigV4 vectors + opaque vault ID vector).

### E.1 S3-Compatible Encrypted Transport (`s3_compatible`)

- Extends `SyncTransportId` with `'s3_compatible'` and adds dedicated isolated `NetworkPolicyId = 'S3CompatiblePolicy'` (Desktop partition `persist:sync-s3`, `allowRedirects: false`, `bypassSystemProxy: false`).
- **Cloud Ciphertext-Only Guarantee**: Reuses existing `GSOP1` E2E-encrypted frames identically to `GoogleDriveTransport` / `WebDavTransport` / `FolderTransport`. Cloud object storage holds **ONLY** opaque ciphertext under:
  ```
  <normalizedPrefix><opaqueVaultId>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<objectName>.bin
  ```
  where `opaqueVaultId = SHA-256(utf8("gildstep-s3-vault:" + ledgerId)).hexLower().slice(0, 32)` (32 lowercase hex chars — zero plaintext vault metadata in bucket keys!).

#### Non-Secret Config Schema (Local-Only — `secretAccessKey` NEVER Synced)
```json
{
  "transportId": "s3_compatible",
  "endpointUrl": "https://<account-id>.r2.cloudflarestorage.com",
  "region": "auto",
  "bucket": "my-gildstep-vault",
  "prefix": "gildstep/",
  "addressingStyle": "path | virtual_host",
  "accessKeyId": "<access-key-id>",
  "hasSecretAccessKey": true
}
```
- **Endpoint Validation**: Strict `https://` required (zero plaintext `http://` in production); block RFC1918/loopback/link-local/metadata IPs (`169.254.0.0/16`, `fe80::/10`), URL-embedded credentials, and ALL 3xx redirects.
- **Bucket Validation**: `/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/` (no uppercase, no `/`, no `..`, not an IP literal for `virtual_host`).
- **Keystore Storage**: `secretAccessKey` stored ONLY in Desktop `safeStorage` (`security/s3-secret.enc.bin`) and Android Keystore `AES/GCM/NoPadding` (`gildstep_s3_secret_v1`). NEVER written to SQLite, `sync-config.json`, logs, `.gsbackup`, or sync ops.

### E.2 Pure Zero-Dependency AWS SigV4 (`AWS4-HMAC-SHA256`) Canonical Specification

Both Desktop (`node:crypto`) and Android (`javax.crypto.Mac` + `java.security.MessageDigest`) MUST implement identical canonical signing with **zero AWS SDK dependencies**:

1. **Addressing Style & Request URL**:
   - `path` (Cloudflare R2, MinIO, Backblaze B2): `https://<endpointHost>[:nonDefaultPort]/<bucket>/<key>`
   - `virtual_host` (Aliyun OSS, AWS S3, Tencent COS): `https://<bucket>.<endpointHost>[:nonDefaultPort]/<key>`
   - `host` header = lowercase hostname + optional `:<port>` ONLY when port is non-default (omit `:443` for `https`).
2. **Strict RFC 3986 Percent-Encoding**:
   - Leave unencoded ONLY `A-Z a-z 0-9 - _ . ~`.
   - Encode every other UTF-8 byte as `%XX` with **UPPERCASE hex** (`%20`, `%2B`, `%2F`, `%3D`). Never use `+` for spaces.
   - `CanonicalURI`: split raw path on `/`, RFC 3986 encode each segment (`encodeSlash = true`), rejoin with `/` (empty path $\Rightarrow$ `/`).
   - `CanonicalQueryString`: RFC 3986 encode every `(key, value)` pair (`encodeSlash = true`), sort ascending by `(encodedKey, encodedValue)` in ASCII code-unit order, join as `k=v` with `&`.
3. **Payload Hash (`x-amz-content-sha256` — ALWAYS Required)**:
   - Empty body (`GET`/`HEAD`/`DELETE`/`LIST`): `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.
   - `PUT` object uploads (default): exact lowercase hex `SHA-256(bodyBytes)`.
   - `UNSIGNED-PAYLOAD` mode (optional for large streaming checkpoints): MUST pass literal `UNSIGNED-PAYLOAD` in BOTH the `x-amz-content-sha256` header AND line 6 of `CanonicalRequest`.
4. **Canonical Headers & Signed Headers**:
   - Lowercase header names, trim outer whitespace, collapse internal spaces/tabs to single space, sort by header name ascending.
   - Minimum signed headers: `host;x-amz-content-sha256;x-amz-date` (plus `content-type` when set on `PUT`).
   - `CanonicalHeaders`: concatenate `${name}:${value}\n` for each signed header (note trailing `\n`).
5. **CanonicalRequest, StringToSign, Signing Key, and Authorization Header**:
   ```text
   CanonicalRequest =
     <HTTPMethod> + "\n" +
     <CanonicalURI> + "\n" +
     <CanonicalQueryString> + "\n" +
     <CanonicalHeaders> + "\n" +
     <SignedHeaders> + "\n" +
     <PayloadHash>

   CredentialScope = "<YYYYMMDD>/<region>/s3/aws4_request"

   StringToSign =
     "AWS4-HMAC-SHA256\n" +
     "<YYYYMMDDTHHMMSSZ>\n" +
     <CredentialScope> + "\n" +
     hexLower(SHA256(utf8(CanonicalRequest)))

   kDate    = HMAC-SHA256(utf8("AWS4" + secretAccessKey), utf8(YYYYMMDD))
   kRegion  = HMAC-SHA256(kDate,    utf8(region))
   kService = HMAC-SHA256(kRegion,  utf8("s3"))
   kSigning = HMAC-SHA256(kService, utf8("aws4_request"))
   Signature = hexLower(HMAC-SHA256(kSigning, utf8(StringToSign)))

   Authorization =
     "AWS4-HMAC-SHA256 Credential=" + accessKeyId + "/" + CredentialScope +
     ", SignedHeaders=" + SignedHeaders + ", Signature=" + Signature
   ```
   *(Verified bit-for-bit against the official AWS S3 SigV4 reference vector `f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41` and all 5 vectors in `docs/test-vectors/s3-sigv4-v1.json`.)*

6. **S3 Wire Operations**:
   - `discoverChanges`: `GET /?list-type=2&prefix=<vaultPrefix>[&continuation-token=<token>]` (ListObjectsV2 XML).
   - `upload` / `publishProgress`: `PUT /<key>` (`Content-Type: application/octet-stream`).
   - `download`: `GET /<key>`.
   - `prune`: `DELETE /<key>`.

### E.3 Local Cloud Drive Auto-Detect (One-Click `FolderTransport`)

Desktop probes standard OS cloud-sync directories **read-only** (`fs.existsSync` + `statSync`, zero OAuth/cloud API tokens needed) to offer one-click binding to `FolderTransport` (`folder_saf`) using subfolder `<cloudDriveRoot>/GildstepSync/`:

| Provider | Windows Probe Order | macOS Probe Order |
| :--- | :--- | :--- |
| **OneDrive** | `%OneDriveCommercial%`, `%OneDriveConsumer%`, `%OneDrive%`, `C:\Users\<username>\OneDrive` | `~/Library/CloudStorage/OneDrive-*` (File Provider), `~/OneDrive` |
| **iCloud Drive** | `C:\Users\<username>\iCloudDrive`, `C:\Users\<username>\Apple\Mobile Documents\com~apple~CloudDocs` | `~/Library/Mobile Documents/com~apple~CloudDocs` |
| **Dropbox** | `%LOCALAPPDATA%\Dropbox\info.json` / `%APPDATA%\Dropbox\info.json` (`personal.path` / `business.path`), `C:\Users\<username>\Dropbox` | `~/Library/CloudStorage/Dropbox`, `~/Dropbox` |

- **Atomic Writes**: `FolderTransport` stages `.tmp-<rand>.part`, `fsync`s, and atomically renames to `.bin` so cloud sync daemons never upload torn frames.
- **Android Pairing**: Android selects the synced cloud folder via Storage Access Framework (`ACTION_OPEN_DOCUMENT_TREE` + `takePersistableUriPermission`) with identical opaque `GSOP1` directory layout (`computeOpaqueVaultId(ledgerId, 'gildstep-folder-vault')`).

---

## Section F: macOS Packaging (CI-Only on `macos-latest`)

### F.1 Windows Host Boundary Redline
- **NEVER** execute `xcodebuild`, `simctl`, `xcrun`, `hdiutil`, `iconutil`, or `pod install` locally on Windows hosts.
- All macOS `.app` and `.dmg` builds execute exclusively in GitHub Actions on `macos-latest` runners.

### F.2 Target Artifacts & Assets

| Architecture | Release Artifact Filename | Icon Asset | Entitlements Asset |
| :--- | :--- | :--- | :--- |
| Apple Silicon (`arm64`) | `Gildstep-${version}-mac-arm64.dmg` | `desktop/resources/icon.icns` | `desktop/build/entitlements.mac.plist` |
| Intel (`x64`) | `Gildstep-${version}-mac-x64.dmg` | `desktop/resources/icon.icns` | `desktop/build/entitlements.mac.plist` |

- **`desktop/resources/icon.icns`**: Generated deterministically from `desktop/resources/icon.png` (pure Node PNG encoder/resampler, zero Apple tooling). Validated magic `icns` with 11 PNG chunks covering `16px` (`icp4`), `32px` (`icp5`/`ic11`), `64px` (`icp6`/`ic12`), `128px` (`ic07`), `256px` (`ic08`/`ic13`), `512px` (`ic09`/`ic14`), and `1024px` (`ic10`).
- **`desktop/build/entitlements.mac.plist`**: Minimal hardened entitlements containing ONLY:
  - `com.apple.security.cs.allow-jit = true` (required by Chromium/V8 `MAP_JIT`)
  - `com.apple.security.network.client = true` (outbound quotes, cloud sync, opt-in AI API)
  - `com.apple.security.network.server = true` (opt-in LAN/Tailscale direct sync listener)
  - **Explicitly Omitted**: `allow-unsigned-executable-memory`, `disable-library-validation`, `allow-dyld-environment-variables`, `cs.debugger`, and all hardware/PII entitlements (camera, microphone, location, contacts).

### F.3 Mandatory 5/5 Electron Fuses on macOS `.app`
Enforced fail-closed during `electron-builder` `afterPack` (`desktop/scripts/prune-locales.cjs`) on BOTH `arm64` and `x64` `.app` bundles, followed by immediate `getCurrentFuseWire` readback verification:
1. `RunAsNode = false`
2. `EnableCookieEncryption = true`
3. `EnableNodeOptionsEnvironmentVariable = false`
4. `EnableNodeCliInspectArguments = false`
5. `OnlyLoadAppFromAsar = true`

Locale pruning on macOS `.app` MUST preserve `zh-CN`/`zh_CN`, `zh-TW`/`zh_TW`, and `en-US`/`en` Chromium/Electron `.lproj` / `.pak` resources while leaving all frameworks, binaries, and `icudtl.dat` untouched.
