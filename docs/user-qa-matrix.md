# 星阶 · Gildstep v1.0.0 Ordinary-User QA & Acceptance Matrix (T01–T20)

> This document defines the **20 ordinary-user end-to-end acceptance scenarios (T01–T20)**, quantitative smoothness & performance targets, and non-negotiable financial/privacy invariants verified across **Windows Desktop** and **Android** before release sign-off.

---

## 1. Quantitative Performance & Smoothness Budgets

| Metric | Platform | Target Budget | Verification Method |
| :--- | :--- | :--- | :--- |
| **Route / Tab Switch Feedback** | Desktop & Android | `<= 100 ms` visual response | Packaged Playwright E2E timing & Android frame timing |
| **Local Symbol / Fund Search** | Desktop & Android | `<= 50 ms` (holdings + embedded catalog + pinyin/initials) | Unit benchmark & live UI search instrumentation |
| **Online Symbol Search Debounce** | Desktop & Android | `200 ms` debounce, non-blocking, query-only payload | Network policy audit & MockServer latency test |
| **Android Scroll & Transition Jank** | Android (Pixel 6 API 35) | `< 5%` janky frames (`gfxinfo framestats`) | `adb shell dumpsys gfxinfo io.github.suirinx.gildstep` |
| **Windows Cold Start Interactive** | Windows x64 Packaged EXE | `P95 <= 2.0 s`, idle working set `< 450 MB` | `smoke:packaged` & Playwright packaged E2E |
| **Android Cold Start Interactive** | Android R8 Release APK | `P95 <= 2.5 s`, local unlocked first frame `<= 500 ms` | `adb shell am start -W` on clean install |
| **Local Transaction Commit** | Desktop & Android | `P95 <= 200 ms` atomic SQLite commit | SQLite durability test & live UI submit timing |
| **High-Volume Ledger Smoothness** | Desktop & Android | `100,000` ledger rows paginated/virtualized with zero UI freeze | Virtualized list & paginated DAO stress test |
| **LAN / Tailscale Small-Batch Sync** | Desktop ↔ Android | `<= 3.0 s` visible on peer device when both online | Live normal-UI bidirectional sync drill |
| **Native 16 KB Memory Page Alignment** | Android R8 Release APK | `100%` of ELF64 `.so` `PT_LOAD` `p_align >= 16384` | `python scripts/check-apk-16kb.py` |

---

## 2. Hard Financial, Privacy & UX Invariants

1. **Default Unmasked & Screenshots Allowed**: Fresh installs display real numbers immediately (`privacyDefaultMasked = false`) and allow normal OS screenshots / screen recording by default (`FLAG_SECURE` OFF until opted in or inside PIN / recovery-passphrase / locked screens).
2. **Manual Privacy Mask Canary (`8362517`)**: When the user toggles Privacy Mask ON, the canary value `8362517` must exhibit **0 leaks** across every view, chart, modal, form input, validation error, search result, system tray/Glance widget, notification, and diagnostic log.
3. **Zero 100× Paste / Import Scaling Bug**: Pasting `"入金100元"` or `"¥1,234.56\u00A0"` into Quick Record or Clipboard Import produces exact minor units (`10_000L` = `¥100.00`, never `¥10,000.00`).
4. **Zero Phantom Loss on Missing Quotes/FX**: Holdings lacking a live/cached quote display `—` with explicit valuation completeness (`已估值 X/Y`) and never deduct purchase cost against `0` ending market value (e.g., a newly bought `¥1,234` holding never shows `-¥1,234` loss). Missing FX never falls back to `1:1`.
5. **Zero Deposit-as-Return**: Cash deposits and withdrawals change total assets and net invested capital with exactly `¥0.00` impact on real investment return.
6. **Strict QDII Reference Estimate Isolation**: Multi-session fund reference valuations (`盘中参考` / `收盘估算` / `夜盘参考`) are always explicitly badged as reference estimates and never write into official SQLite ledger balances, official NAV history, TWR, or XIRR.
7. **Android Predictive Left-Edge Back Everywhere**: Every subscreen, modal, bottom sheet, keyboard state, and onboarding step obeys standard `NavHost` back-stack and predictive left-edge gesture behavior, preserving scroll state and exiting the app only from root Overview.
8. **Live Normal-UI Bidirectional Sync & Restart Consistency**: Normal UI writes on Desktop and Android emit signed `ledger_operations` automatically, converge cleanly across transports, and match byte-for-byte after cold restart on both devices.

---

## 3. 20 Ordinary-User Acceptance Scenarios (T01–T20)

| ID | Scenario | Scope | Verification Steps | Pass Criteria |
| :---: | :--- | :--- | :--- | :--- |
| **T01** | **Zero-Demo Cold Start & Unmasked Default** | Desktop & Android | Clean-install launch (`%APPDATA%\Gildstep` / `adb uninstall` + install R8 APK); complete 3-step onboarding; capture OS screenshot; restart app. | Zero fabricated accounts/holdings/curves; numbers visible unmasked by default; OS screenshot succeeds without black screen; `zh-CN` defaults timezone to `Asia/Shanghai`; language, currency, red/green convention, theme, and timezone persist across restart. |
| **T02** | **Navigation Ergonomics & Android Predictive Back** | Desktop & Android | Desktop: launch at `>= 1280px` and resize `< 1040px`, click all 5 primary tabs (`总览 · 持仓 · 流水 · 收益 · 计划`). Android: traverse Onboarding 1→2→3 and swipe back 3→2→1; open AssetDetail, Settings, Sync, Import, Health, Market Hub and swipe left-edge back from each; tap non-Overview tab and swipe back. | Desktop starts with expanded labeled sidebar and slim 44px TitleBar (5 items), switching routes in `<= 100ms`; Android never exits prematurely from onboarding or subscreens, restores scroll position on pop, dismisses keyboard/sheets first, returns to Overview from other tabs, and exits only at root Overview. |
| **T03** | **Multi-Account Lifecycle & Real Tracking Modes** | Desktop & Android | Create Cash (`balance_only`), Fund (`holdings_snapshot`), and Broker (`transactions_full`) accounts; rename, edit institution/currency, archive, and restore an account; restart app. | All account fields and `default_tracking_mode` persist across restart; archived accounts stay queryable in history; `holdings_snapshot` accounts without complete cash-flow history hide XIRR with a clear plain-language note. |
| **T04** | **Live Symbol & Fund Auto-Match Search** | Desktop & Android | Search by ticker (`600519`, `920xxx`, `00700`, `AAPL`), Chinese name, English name, full pinyin, and pinyin initials; toggle `allowOnlineSymbolSearch` OFF and retest. | Local holdings + catalog results render in `<= 50ms`; online suggestions appear after `200ms` debounce for CN/BJ/HK/US/ETF/OTC/QDII A/C funds sending only the query text; toggling online search OFF guarantees zero outbound search requests; `920xxx` resolves strictly to `BJ`. |
| **T05** | **First-Class Opening Position (`OPENING_POSITION`)** | Desktop & Android | From zero accounts (Onboarding Step 3 or `+ 记一笔`), pick a searched holding, choose **「录入已有持仓（不扣减现金）」**, inline-create default account, enter shares & average cost, submit. | Asset and account are auto-created in one flow; currency and live reference price prefill automatically; position appears in Holdings immediately; account cash balance remains **unchanged (`¥0.00` deduction)**. |
| **T06** | **Regular Buy / Sell, Oversell Guard & Mode Isolation** | Desktop & Android | Switch between Buy, Sell, Opening, Cash, and Dividend tabs in Quick Record; test rapid double-tap submit; submit a valid Buy (`price = 12.34`), a `JPY`/`KRW` trade (0 decimals), and attempt to sell more shares than held in that account. | Switching modes never leaks stale qty/price/cash fields; submission mutex prevents duplicate entries; `12.34` (`PRICE_SCALE=1e6`) and `JPY`/`KRW` round-trip accurately; oversell in `(accountId, assetId)` is cleanly rejected with plain-language guidance; AssetDetail quick actions stay scoped to the owning account. |
| **T07** | **Historical Backfill & Atomic `as_of_date` Overlap Calibration** | Desktop & Android | Record an opening holding snapshot of `100` shares as of `2026-12-01`; backfill a historical `BUY` of `20` shares dated `2026-11-15`; review overlap preview and confirm. | Overlap calibration modal/banner shows exact share delta (`100` vs `20` overlap) before commit; confirming executes inside **one atomic SQLite transaction** so final holding is calibrated cleanly and never silently double-counts to `120` shares. |
| **T08** | **OTC / QDII Fund 15:00 Cutoff & Pending Confirmation** | Desktop & Android | Record a CN OTC or QDII fund purchase before `15:00` and after `15:00` with `待确认` status before official NAV publication; later confirm with official NAV. | UI displays clear `15:00前 / 15:00后` confirmation-day guidance; pending orders are visible as pending without fabricating confirmed shares or polluting daily P&L until official NAV confirmation. |
| **T09** | **Multi-Session QDII Reference Estimate & Deviation Review** | Desktop & Android | Hold a QDII/OTC fund; inspect `盘中参考` / `收盘估算` / `夜盘参考` card vs `正式净值` badge; inspect Estimate-vs-Official deviation history; toggle QDII reference estimate OFF/ON. | Reference estimate displays holding P&L, %, coverage %, disclosure date, Beijing Time timestamp, and FX note; official ledger total, TWR, XIRR, and realized/unrealized P&L remain **100% unaffected** whether reference estimates are ON or OFF. |
| **T10** | **Paste Sanitization & Zero 100× Amount Bug** | Desktop & Android | Paste `"入金100元"`, `"¥1,234.56\u00A0"`, `"12.3456789"` (>6dp price), and `"100.5"` into a `JPY` field across Quick Record and Clipboard Import. | `"入金100元"` parses to exact `10_000L` (`¥100.00`, NEVER `¥10,000.00`); formatted currency whitespace/symbols strip cleanly; `>6` decimal prices and fractional `JPY`/`KRW` inputs are rejected with clear copy containing **zero echoed input digits**. |
| **T11** | **Broker CSV & Multi-Screenshot Offline OCR Import** | Desktop & Android | Import a multi-row broker CSV/TSV referencing an account and ticker not yet created locally; select 1+ brokerage holdings screenshots for bundled zero-GMS offline OCR; review Diff (`新增持仓 / 份额校准 / 无变化`) and confirm; re-import same file. | Missing accounts and assets are auto-created atomically in the same import transaction; offline OCR runs without GMS and keeps APK 16 KB aligned; Diff preview lets user confirm once; re-importing identical file/rows triggers deduplication warning with zero duplicate bookings. |
| **T12** | **Atomic Two-Leg Internal Transfer & Coupled Reversal** | Desktop & Android | Record an internal transfer from Account A to Account B (same-currency and cross-currency); verify both legs share `batchId`; reverse either the outgoing or incoming leg. | Both account balances update atomically; reversing either leg automatically reverses **both** legs in one transaction, restoring exact original balances with zero orphan cash imbalance. |
| **T13** | **Zero Phantom Loss on Missing Price & Zero `1:1` FX Fallback** | Desktop & Android | Buy a holding for `¥1,234` while offline / with quote unavailable; hold a foreign-currency asset when all FX providers fail; inspect Overview, Holdings, and Annual Attribution. | Unquoted holding displays `—` and `已估值 X/Y` completeness notice with **zero `-¥1,234` phantom loss**; missing FX displays native currency value and explicit FX gap notice without ever substituting a `1:1` exchange rate. |
| **T14** | **Deposits Never Count as Returns & Calendar/Attribution Parity** | Desktop & Android | Deposit `¥50,000` cash into an account with existing holdings; inspect Today P&L, Monthly Return Calendar, and Annual Attribution Waterfall across `投资资产` and `个人净资产` scopes. | Deposit adds `¥50,000` to total assets and net capital inflows with exactly `¥0.00` return impact; Today / Calendar / Annual Waterfall reconcile `新增投入 + 价格涨跌 + 分红利息 + 汇率影响 - 费用税费 = 真实收益` consistently. |
| **T15** | **Itemized Real Investable Cash & 11-Item Data Health Repairs** | Desktop & Android | Add cash balance, unpaid credit card statement, and 30-day recurring obligation; trigger health warnings (missing price, unpaired transfer, unconfirmed backup) and run in-place repair actions from Data Health Center. | Investable Cash clearly breaks down `总现金`, `未结账单/待付义务`, `预留资金`, and `真实可投现金`; all 11 Data Health checks explain issues in plain language and execute real fix flows (no dead-end alerts). |
| **T16** | **Fund Top-10 Disclosures, QoQ Diff, Look-Through & Overlap** | Desktop & Android | Open a fund holding detail; inspect Top-10 disclosed stocks with QoQ change tags (`新进 / 增持 / 减持`), ETF/feeder look-through, Multi-Fund Overlap Matrix, and "按方向找基金 / 按公司找基金" discovery. | Top-10 weights, QoQ deltas, and disclosure date render accurately; recursive look-through aggregates direct + indirect exposure without double-counting portfolio net worth; Overlap Matrix computes `sum(min(wA, wB))` and shared holdings accurately. |
| **T17** | **QDII Quota Board, Heatmap, Index Drawdown, Calendar & DCA Backtest** | Desktop & Android | Open Market Hub / Plan views: inspect QDII quota board (`开放 / 限购 / 暂停`), holdings/sector heatmap, major index drawdown from peak, "与我相关" Market Calendar (export `.ics` on Desktop / calendar intent on Android), and run a 3Y/5Y DCA Backtest. | All views load cleanly with cached graceful fallback when offline; Market Calendar highlights companies held directly or via disclosed fund holdings; `.ics` output conforms to RFC 5545; DCA Backtest reports invested capital, ending value, simple %, XIRR %, and max drawdown % deterministically; empty Overview stays uncluttered. |
| **T18** | **Live Normal-UI Desktop ↔ Android Bidirectional Sync & Restart** | Desktop ↔ Android | Pair Desktop and Android via zero-secret QR + 6-digit SAS over LAN/Tailscale; record Buy, Opening Position, Transfer, Edit, and Reversal through normal UI on BOTH devices; sync; force-restart both apps; test concurrent conflicting edit resolution. | Normal UI actions automatically enqueue signed `ledger_operations`; remote operations materialize into ordinary UI tables on both devices within `<= 3s` on LAN; conflicting edits isolate only the affected asset bucket and resolve cleanly via plain-language Conflict Center; both apps match identically after cold restart. |
| **T19** | **Privacy Canary `8362517`, Opt-In `FLAG_SECURE` & Fail-Closed Recovery** | Desktop & Android | Enter canary amount `8362517`; toggle Privacy Eye ON and inspect every view, modal, input, validation error, tray/Glance widget, notification, and logs; toggle `禁止截屏与录屏` ON; simulate biometric/Keystore failure and orphan `-wal` / corrupted DB on cold start. | `8362517` has **0 leaks** everywhere when Privacy Mask is ON; opting into screenshot blocking activates `FLAG_SECURE`; biometric/Keystore error stays strictly Fail-Closed (never bypasses lock) and immediately aborts in-flight AI/OCR tasks; orphan `-wal`/`-shm` or corrupted DB blocks onboarding and enters isolated-copy Read-Only Recovery preserving originals intact. |
| **T20** | **Calm Aesthetics, 5 Themes, Accessibility, Bilingual & Clean-Room Hygiene** | Desktop & Android | Cycle all 5 themes (`松烟香槟`, `宣纸雅白`, `雾灰青岚`, `茶墨温棕`, `暮梅暗紫`), Desktop Comfortable/Compact density, `zh-CN` / `en`, Android `fontScale = 1.3`, and run automated hygiene checks (`check-clean-room.mjs`, `verify-icons.mjs`, `check-apk-16kb.py`). | Contrast `>= 4.5:1` across all 5 themes; `tabular-nums` alignment; zero Emoji UI icons; Android touch targets `>= 48dp` with clean `fontScale = 1.3` layout and TalkBack labels; zero raw internal IDs or engineering jargon in UI; clean-room scan `0` violations; 9-size `.ico` + 66dp Android icons PASS; APK 16 KB ELF alignment `0` failures. |

---

## 4. Automated Gate Command Reference

```powershell
# 1. Clean-room, K2 icon & sensitive-file hygiene
node scripts/check-clean-room.mjs --self-test
node scripts/check-clean-room.mjs
node scripts/verify-icons.mjs
.\desktop\scripts\guard-sensitive-files.ps1

# 2. Desktop typecheck, full unit/sync/10k-chaos suite & packaged E2E
npm --prefix desktop run typecheck
npm --prefix desktop test
npm --prefix desktop run dist:win
npm --prefix desktop run smoke:packaged
npm --prefix desktop run test:e2e:packaged

# 3. Android unit tests, lint, R8 Release APK & 16 KB ELF alignment
Push-Location android
.\gradlew.bat testDebugUnitTest lintDebug assembleRelease --no-daemon
Pop-Location
python scripts/check-apk-16kb.py android\app\build\outputs\apk\release\app-release.apk
```
