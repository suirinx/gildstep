import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ALL_GROUP_SCOPE_KEY, type QuoteCacheRecord, type FxRateRecord } from '@shared/types/domain'
import { buildCsvImportPreview, parseDelimitedTable } from '@shared/engine/csv'
import { toFxMicros, toMinorUnits, toScaledPrice, toScaledQty } from '@shared/engine/money'
import {
  DbEngineError,
  SqliteEngine,
  WriteGate,
  type FolioStoragePaths
} from '@main/db/engine'
import { initializeFreshDatabase } from '@main/db/migrations'
import {
  createVerifiedBackup,
  restoreFromBackupAtomically,
  verifyCandidateDatabase
} from '@main/db/backup'
import { resolveStoragePaths } from '@main/db/profiles'
import { seedTestRealLedger } from '../helpers/testLedgerFixture'
import {
  ObligationsRepository,
  PortfolioRepository,
  SettingsAlertsRepository,
  createRepositories
} from '@main/db/repositories'

const tempDirs: string[] = []
const openEngines: SqliteEngine[] = []

function makeTestEnv(): {
  rootDir: string
  paths: FolioStoragePaths
  engine: SqliteEngine
  writeGate: WriteGate
  portfolio: PortfolioRepository
  obligations: ObligationsRepository
  settingsAlerts: SettingsAlertsRepository
} {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fv-repos-test-'))
  tempDirs.push(rootDir)
  const paths = resolveStoragePaths(rootDir)
  const writeGate = new WriteGate()
  const engine = new SqliteEngine(paths.realDbPath)
  openEngines.push(engine)
  initializeFreshDatabase(engine, {
    profile: 'real',
    baseCurrency: 'CNY',
    nowIso: '2026-01-01T00:00:00Z'
  })
  const repos = createRepositories(engine, {
    writeGate,
    nowProvider: () => new Date('2026-01-15T10:00:00Z')
  })
  return {
    rootDir,
    paths,
    engine,
    writeGate,
    ...repos
  }
}

afterEach(() => {
  while (openEngines.length > 0) {
    const eng = openEngines.pop()!
    try {
      eng.close()
    } catch {
      // ignore already closed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // ignore cleanup error on Windows
    }
  }
})

describe('SQLite Domain Repositories — Vertical Spine Integration Tests (Task 8A)', () => {
  it('Vertical Spine #1: Deposit 10,000 -> BUY 3,000 + fee 5 -> cash 6,995 & net worth 9,995 -> calibrate 6,995 unchanged -> reverse BUY with negative fee restores 10,000 cleanly', () => {
    const { paths, engine, portfolio } = makeTestEnv()

    const groups = portfolio.listGroups()
    const investGroup = groups.find((g) => g.scope === 'investment')!
    expect(investGroup).toBeDefined()

    const brokerAcc = portfolio.upsertAccount({
      name: '招商证券',
      institution: 'CMS',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    const stock = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: investGroup.id
    })

    // Seed official quote at ¥10.00
    const quote: QuoteCacheRecord = {
      assetId: stock.id,
      officialPriceScaled: toScaledPrice(10),
      prevCloseScaled: toScaledPrice(10),
      changeBps: 0,
      currency: 'CNY',
      priceUnit: 'share',
      quoteAt: '2026-01-02T15:00:00Z',
      fetchedAt: '2026-01-02T15:01:00Z',
      navDate: null,
      source: 'eastmoney',
      manualOverridePriceScaled: null,
      manualOverrideAt: null
    }
    portfolio.saveQuotesBatch([quote])

    // 1. Deposit ¥10,000
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: brokerAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })

    // 2. BUY 300 shares @ ¥10 = ¥3,000 + fee ¥5 (linked cash)
    const buyResult = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: brokerAcc.id,
      assetId: stock.id,
      cashAccountId: brokerAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(300),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(3000, 'CNY'),
      feeMinor: toMinorUnits(5, 'CNY'),
      currency: 'CNY',
      journal: {
        thesis: 'Core CSI 300 index entry',
        strategyTag: 'core_index'
      }
    })
    expect(buyResult.journal?.thesis).toBe('Core CSI 300 index entry')

    const cashBefore = portfolio.listCashBalances()
    expect(cashBefore).toHaveLength(1)
    expect(cashBefore[0].totalMinor).toBe(699500)
    expect(cashBefore[0].reconciliationDiscrepancyMinor).toBe(0)

    const overviewBefore = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-02'
    })
    expect(overviewBefore.cashTotalBaseMinor).toBe(699500)
    expect(overviewBefore.netWorthBaseMinor).toBe(999500)

    // Record daily snapshot on 2026-01-02 so we can verify reversal marks it recalc_dirty = 1
    const snaps = portfolio.recordDailySnapshot('2026-01-02')
    expect(snaps.length).toBeGreaterThanOrEqual(2)

    // 3. Calibrate bank balance to ¥6,995 -> keeps both 6,995 & 9,995 unchanged, discrepancy = 0
    const cpEvent = portfolio.recordCashCheckpoint({
      accountId: brokerAcc.id,
      currency: 'CNY',
      observedDate: '2026-01-02',
      observedTotalBalanceMinor: toMinorUnits(6995, 'CNY'),
      frozenBalanceMinor: 0,
      note: 'Bank verified'
    })

    const cashCalibrated = portfolio.listCashBalances()
    expect(cashCalibrated[0].totalMinor).toBe(699500)
    expect(cashCalibrated[0].reconciliationDiscrepancyMinor).toBe(0)

    const overviewCalibrated = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-02'
    })
    expect(overviewCalibrated.netWorthBaseMinor).toBe(999500)

    // 4. Reverse checkpoint + Reverse BUY (with negative fee_minor = -500!) -> cash restored cleanly to 10,000!
    portfolio.reverseEvent(cpEvent.event.id, 'Undo checkpoint before trade undo')
    const revBuy = portfolio.reverseEvent(buyResult.event.id, 'Undo accidental buy')
    expect(revBuy.event.eventType).toBe('REVERSAL')
    expect(revBuy.positionEntries[0].feeMinor).toBe(-500)

    const cashRestored = portfolio.listCashBalances()
    expect(cashRestored[0].totalMinor).toBe(1000000)

    const posRestored = portfolio.listPositions({ scope: 'investment' })
    expect(posRestored[0].quantityScaled).toBe(0)
    expect(posRestored[0].costBasisMinor).toBe(0)

    const overviewRestored = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-02'
    })
    expect(overviewRestored.netWorthBaseMinor).toBe(1000000)

    // Verify affected snapshot was marked recalc_dirty = 1
    const dirtyRow = engine.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM portfolio_snapshots WHERE snapshot_date >= ? AND recalc_dirty = 1',
      '2026-01-02'
    )
    expect(dirtyRow?.cnt).toBeGreaterThanOrEqual(2)

    // Verify database candidate integrity (checks SQLite integrity, FK, negative positions, etc.)
    const candidateCheck = verifyCandidateDatabase(paths.realDbPath)
    expect(candidateCheck.ok).toBe(true)
  })

  it('Vertical Spine #2: Credit card statement 1,000 -> pay 400 -> pay 300 -> idempotent retry -> reverse 400 => paid 300, unpaid 700 -> uncheckpointed WAL VACUUM INTO backup & atomic restore reconciles identically', async () => {
    const { paths, engine, writeGate, portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const bankAcc = portfolio.upsertAccount({
      name: '招行储蓄卡',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '招行信用卡账户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })

    // Seed ¥10,000 cash
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })

    const card = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: '招行全币种卡',
      issuer: 'CMB',
      last4: '8888',
      creditLimitMinor: toMinorUnits(50000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })

    const stmt = obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bankAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(1000, 'CNY')
    })

    // Prevent WAL auto-checkpoint to verify uncheckpointed WAL frames survive VACUUM INTO backup!
    engine.exec('PRAGMA wal_autocheckpoint = 0;')

    // Pay 400
    const pay1 = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: bankAcc.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(400, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(400, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-10',
      idempotencyKey: 'repay-key-400'
    })

    // Pay 300
    obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: bankAcc.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(300, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(300, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-12',
      idempotencyKey: 'repay-key-300'
    })

    // Duplicate idempotencyKey retry MUST be ignored cleanly
    const dupRetry = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: bankAcc.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(300, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(300, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-12',
      idempotencyKey: 'repay-key-300'
    })
    expect(dupRetry.idempotencyKey).toBe('repay-key-300')

    // Reverse first 400 -> paid = 300, unpaid = 700, cash = 9,700
    obligations.reverseRepayment(pay1.id, 'Duplicate bank payment reversed')

    const remBefore = obligations.listStatementsWithRemaining({
      cardId: card.id,
      asOfDate: '2026-01-15'
    })
    expect(remBefore[0].allocatedPaidMinor).toBe(30000)
    expect(remBefore[0].remainingMinor).toBe(70000)
    expect(portfolio.listCashBalances()[0].totalMinor).toBe(970000)

    // v1.3.0+: Live net_worth & investment overviews ignore legacy credit card debt (always 0),
    // while underlying cash ledger (¥9,700) & backup/restore still reconcile identically.
    const nwOverview = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(nwOverview.creditCardDebtBaseMinor).toBe(0)
    expect(nwOverview.netWorthBaseMinor).toBe(970000)

    const invOverview = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(invOverview.creditCardDebtBaseMinor).toBe(0)
    expect(invOverview.netWorthBaseMinor).toBe(970000)

    // Create verified VACUUM INTO backup BEFORE checkpointing WAL
    const backupEntry = await createVerifiedBackup(engine, paths.autoBackupsDir, 'auto')
    expect(fs.existsSync(backupEntry.fullPath)).toBe(true)

    // Mutate live DB after backup (spend extra ¥500), then restore from backup atomically
    portfolio.recordTrade({
      eventType: 'WITHDRAW',
      eventDate: '2026-01-16',
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(500, 'CNY'),
      currency: 'CNY'
    })
    expect(portfolio.listCashBalances()[0].totalMinor).toBe(920000)

    const restored = await restoreFromBackupAtomically({
      sourcePath: backupEntry.fullPath,
      paths,
      profile: 'real',
      writeGate,
      currentEngine: engine
    })
    openEngines.push(restored.engine)

    const restoredRepos = createRepositories(restored.engine, {
      writeGate,
      nowProvider: () => new Date('2026-01-15T10:00:00Z')
    })
    const remAfter = restoredRepos.obligations.listStatementsWithRemaining({
      cardId: card.id,
      asOfDate: '2026-01-15'
    })
    expect(remAfter[0].allocatedPaidMinor).toBe(30000)
    expect(remAfter[0].remainingMinor).toBe(70000)
    expect(restoredRepos.portfolio.listCashBalances()[0].totalMinor).toBe(970000)
    expect(
      restoredRepos.portfolio.getOverview({
        scope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        asOfDate: '2026-01-15'
      }).netWorthBaseMinor
    ).toBe(970000)
  })

  it('Vertical Spine #3: Rollover statement anti-double-count (600 + 500 = 1,100 -> pay 700 FIFO => unpaid 400) & shared-account cumulative shortfall (1,600 - 600 frozen vs 700 + 600 => shortfall 300) & frozen recurring instances', () => {
    const { portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const sharedBank = portfolio.upsertAccount({
      name: '共用还款卡',
      institution: 'ICBC',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc1 = portfolio.upsertAccount({
      name: '卡A账户',
      institution: 'ICBC',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })
    const cardAcc2 = portfolio.upsertAccount({
      name: '卡B账户',
      institution: 'CCB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })

    // Part A: Rollover anti-double-count on Card 1 (Cycle 1 unpaid 600, Cycle 2 bank total 1,100 = 600 prior + 500 new)
    const card1 = obligations.upsertCard({
      accountId: cardAcc1.id,
      cardName: '工行白金卡',
      issuer: 'ICBC',
      last4: '1111',
      creditLimitMinor: toMinorUnits(30000, 'CNY'),
      currency: 'CNY',
      statementDay: 1,
      dueDayType: 'fixed_day',
      dueDayValue: 20,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: sharedBank.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.upsertStatement({
      cardId: card1.id,
      cycleKey: '2025-12',
      statementDate: '2025-12-01',
      dueDate: '2025-12-20',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: sharedBank.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(600, 'CNY')
    })
    obligations.upsertStatement({
      cardId: card1.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-01',
      dueDate: '2026-01-20',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: sharedBank.id,
      priorBalanceCarriedMinor: toMinorUnits(600, 'CNY'),
      newChargesMinor: toMinorUnits(500, 'CNY')
    })

    const rolloverBefore = obligations.listStatementsWithRemaining({
      cardId: card1.id,
      asOfDate: '2026-01-15'
    })
    const totalDebtBefore = rolloverBefore.reduce((acc, s) => acc + s.remainingMinor, 0)
    expect(totalDebtBefore).toBe(110000) // Strictly 1,100 (NOT 1,700!)

    // Pay 700 -> FIFO clears Dec 600 + 100 of Jan => remaining 400
    obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card1.id,
      cashAccountId: sharedBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(700, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(700, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-10',
      idempotencyKey: 'fifo-rollover-700'
    })

    const rolloverAfter = obligations.listStatementsWithRemaining({
      cardId: card1.id,
      asOfDate: '2026-01-15'
    })
    expect(rolloverAfter.find((s) => s.cycleKey === '2025-12')?.remainingMinor).toBe(0)
    expect(rolloverAfter.find((s) => s.cycleKey === '2026-01')?.remainingMinor).toBe(40000)

    // Part B: Shared account cumulative shortfall (total 1,600 with frozen 600 => available 1,000;
    // two cards due same day for 700 & 600 => shortfall = 300)
    const bank2 = portfolio.upsertAccount({
      name: '共享扣款专户',
      institution: 'CCB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    portfolio.recordCashCheckpoint({
      accountId: bank2.id,
      currency: 'CNY',
      observedDate: '2026-01-15',
      observedTotalBalanceMinor: toMinorUnits(1600, 'CNY'),
      frozenBalanceMinor: toMinorUnits(600, 'CNY')
    })

    const ob2 = obligations.upsertRecurringObligation({
      name: '固定扣款项A',
      kind: 'other_mandatory',
      linkedCashAccountId: bank2.id,
      amountMinor: toMinorUnits(700, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'auto_debit',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    const ob3 = obligations.upsertRecurringObligation({
      name: '固定扣款项B',
      kind: 'other_mandatory',
      linkedCashAccountId: bank2.id,
      amountMinor: toMinorUnits(600, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)

    const metrics = obligations.getCashMetrics('2026-01-15', 30)
    const bank2Shortfall = metrics.accountShortfalls.find((s) => s.accountId === bank2.id)
    expect(bank2Shortfall).toBeDefined()
    expect(bank2Shortfall!.availableCashMinor).toBe(100000)
    expect(bank2Shortfall!.frozenCashMinor).toBe(60000)
    expect(bank2Shortfall!.totalDueMinor).toBe(130000)
    expect(bank2Shortfall!.shortfallMinor).toBe(30000) // Exact 300.00 shortfall!

    // Part C: Frozen obligation instances — Dec 1,000 frozen, template updated to 1,200, Jan frozen 1,200 => total 2,200; DCA excluded
    const rent = obligations.upsertRecurringObligation({
      name: '固定物业费',
      kind: 'other_mandatory',
      linkedCashAccountId: bank2.id,
      amountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 28,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const dca = obligations.upsertRecurringObligation({
      name: '沪深300定投',
      kind: 'dca',
      linkedCashAccountId: bank2.id,
      amountMinor: toMinorUnits(500, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 28,
      repayMode: 'auto_debit',
      remindDays: [1, 0],
      remindTimeHhmm: '09:00'
    })

    // Freeze Dec 2025 instances (skip Dec instances of ob2/ob3 so Part B stays Jan-only)
    obligations.ensureMonthlyInstances('2025-12-10', 0)
    for (const obId of [ob2.id, ob3.id]) {
      const decInst = obligations
        .listObligationInstances({ obligationId: obId })
        .find((i) => i.cycleKey === '2025-12')
      if (decInst) {
        obligations.updateObligationInstance({ instanceId: decInst.id, status: 'skipped' })
      }
    }
    // Update template to 1,200 starting Jan 2026
    obligations.upsertRecurringObligation({
      id: rent.id,
      name: '固定物业费',
      kind: 'other_mandatory',
      linkedCashAccountId: bank2.id,
      amountMinor: toMinorUnits(1200, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 28,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)

    const rentInstances = obligations.listObligationInstances({ obligationId: rent.id })
    expect(rentInstances.find((i) => i.cycleKey === '2025-12')?.expectedAmountMinor).toBe(100000)
    expect(rentInstances.find((i) => i.cycleKey === '2026-01')?.expectedAmountMinor).toBe(120000)
    expect(obligations.listObligationInstances({ obligationId: dca.id }).length).toBeGreaterThanOrEqual(1)

    const metricsWithObl = obligations.getCashMetrics('2026-01-15', 30)
    // bank2 has 700 + 600 (Jan mandatory obligations) + 1,000 (Dec overdue rent) + 1,200 (Jan rent) = 3,500 (DCA 500 excluded!)
    expect(metricsWithObl.reservedByAccountCurrency[`${bank2.id}:CNY`]).toBe(350000)
    expect(cardAcc2.id).toBeTruthy()
  })

  it('Vertical Spine #4: Rebalance portfolio_cash vs external_cash boundary (8,000 sec + 2,000 cash with 1,000 bill reserve => deploy max 1,000, post total stays 10,000) + immutable baseCurrency + real_estate guard + WriteGate', () => {
    const { writeGate, portfolio, obligations, settingsAlerts } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    // Immutable baseCurrency check
    const updatedSettings = portfolio.updateSettings({
      displayCurrency: 'USD',
      obligationReserveWindowDays: 30
    })
    expect(updatedSettings.baseCurrency).toBe('CNY')
    expect(updatedSettings.displayCurrency).toBe('USD')

    const acc = portfolio.upsertAccount({
      name: '投资主账户',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '信用卡',
      institution: 'Bank',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })

    // real_estate with includeInInvestment = true MUST be rejected
    expect(() =>
      portfolio.upsertAsset({
        symbol: 'HOME-1',
        market: 'NON_STANDARD',
        assetClass: 'real_estate',
        name: '自住房',
        currency: 'CNY',
        priceUnit: 'fiat',
        quoteMode: 'manual',
        trackingMode: 'calibration',
        includeInInvestment: true,
        accountId: acc.id
      })
    ).toThrowError(DbEngineError)

    const eqAsset = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'equity_cn',
      name: '沪深300',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })

    // Seed 10,000 cash -> BUY 8,000 equity => 8,000 securities + 2,000 cash
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: acc.id,
      assetId: eqAsset.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(800),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(8000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.saveQuotesBatch([
      {
        assetId: eqAsset.id,
        officialPriceScaled: toScaledPrice(10),
        prevCloseScaled: toScaledPrice(10),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T15:00:00Z',
        fetchedAt: '2026-01-15T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Reserve 1,000 on acc for upcoming mandatory recurring obligation
    obligations.upsertRecurringObligation({
      name: '月度预留刚性支出',
      kind: 'other_mandatory',
      linkedCashAccountId: acc.id,
      amountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)
    expect(cardAcc.id).toBeTruthy()

    portfolio.saveRebalanceTarget({
      groupScopeKey: investGroup.id,
      targetLevel: 'asset_class',
      templateName: '60/40',
      targetWeightsBps: { equity_cn: 6000, fixed_income: 4000 },
      driftThresholdBps: 100,
      minTradeMinor: 1000
    })

    // 1) portfolio_cash mode: max deployable = 2,000 - 1,000 = 1,000; post total MUST remain 10,000!
    const internalPlan = portfolio.simulateRebalance({
      groupScopeKey: investGroup.id,
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only'
    })
    expect(internalPlan.preTotalBaseMinor).toBe(1000000)
    expect(internalPlan.postTotalBaseMinor).toBe(1000000)
    expect(internalPlan.maxDeployableCashBaseMinor).toBe(100000)
    expect(internalPlan.reservedBillsBaseMinor).toBe(100000)
    expect(internalPlan.billReserveSafe).toBe(true)

    // 2) external_cash mode (+2,000): post total rises to 12,000!
    const externalPlan = portfolio.simulateRebalance({
      groupScopeKey: investGroup.id,
      mode: 'asset_class',
      fundingSource: 'external_cash',
      strategy: 'incremental_buy_only',
      deployableCashBaseMinor: toMinorUnits(2000, 'CNY')
    })
    expect(externalPlan.preTotalBaseMinor).toBe(1000000)
    expect(externalPlan.postTotalBaseMinor).toBe(1200000)

    // Manual quote & FX override preservation across batch refresh
    portfolio.setManualQuoteOverride(eqAsset.id, toScaledPrice(11.5))
    portfolio.saveQuotesBatch([
      {
        assetId: eqAsset.id,
        officialPriceScaled: toScaledPrice(10.5),
        prevCloseScaled: toScaledPrice(10),
        changeBps: 500,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-16T15:00:00Z',
        fetchedAt: '2026-01-16T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const savedQuote = portfolio.getQuotesCache().find((q) => q.assetId === eqAsset.id)!
    expect(savedQuote.officialPriceScaled).toBe(toScaledPrice(10.5))
    expect(savedQuote.manualOverridePriceScaled).toBe(toScaledPrice(11.5))

    const fxRec: FxRateRecord = {
      pair: 'USD/CNY',
      rateMicros: toFxMicros(7.2),
      quoteAt: '2026-01-15T15:00:00Z',
      fetchedAt: '2026-01-15T15:00:00Z',
      source: 'eastmoney',
      manualOverrideMicros: null
    }
    portfolio.saveFxBatch([fxRec], '2026-01-15')
    portfolio.setManualFxOverride('USD/CNY', toFxMicros(7.25))
    portfolio.saveFxBatch([{ ...fxRec, rateMicros: toFxMicros(7.18) }], '2026-01-16')
    const savedFx = portfolio.getFxRates().find((f) => f.pair === 'USD/CNY')!
    expect(savedFx.rateMicros).toBe(toFxMicros(7.18))
    expect(savedFx.manualOverrideMicros).toBe(toFxMicros(7.25))

    // SettingsAlertsRepository: alerts + SQLite ReminderDedupeStore
    const rule = settingsAlerts.upsertAlertRule({
      name: '510300 高价提醒',
      kind: 'price_above',
      assetId: eqAsset.id,
      thresholdValue: toScaledPrice(11),
      cooldownMinutes: 60,
      enabled: true
    })
    const events = settingsAlerts.recordAlertEvents([
      {
        ruleId: rule.id,
        ruleName: rule.name,
        kind: rule.kind,
        triggeredAt: '2026-01-15T10:00:00Z',
        contextSummary: 'Price reached threshold',
        safeNotificationTitle: '星阶 Gildstep · 价格触发预警',
        safeNotificationBody: '您设置的标的价格上限预警条件已满足，请打开应用查看详情。',
        metrics: { assetId: eqAsset.id }
      }
    ])
    expect(events).toHaveLength(1)
    const acked = settingsAlerts.acknowledgeAlertEvent(events[0].id, 'acknowledged')
    expect(acked.status).toBe('acknowledged')

    expect(settingsAlerts.hasDispatched('stmt:1', 'T-3')).toBe(false)
    settingsAlerts.recordDispatched('stmt:1', 'T-3', 'os_notification', '2026-01-15T09:00:00Z')
    expect(settingsAlerts.hasDispatched('stmt:1', 'T-3')).toBe(true)
    expect(settingsAlerts.hasReminderDispatched('stmt:1', 'T-3')).toBe(true)

    // CSV atomic import dedupe across institutions
    const csvRes = portfolio.commitCsvImport({
      linkCashAccount: true,
      rows: [
        {
          rowIndex: 0,
          eventDate: '2026-01-10',
          eventType: 'DEPOSIT',
          symbol: 'CNY',
          accountId: acc.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 50000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY',
          institutionCode: 'BANK_A',
          externalAccountRef: 'ACCT1',
          externalTxId: 'TX001',
          externalKey: 'BANK_A::ACCT1::TX001',
          contentFingerprint: 'fp-a-1',
          note: 'From Bank A'
        },
        {
          rowIndex: 1,
          eventDate: '2026-01-10',
          eventType: 'DEPOSIT',
          symbol: 'CNY',
          accountId: acc.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 60000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY',
          institutionCode: 'BANK_B',
          externalAccountRef: 'ACCT1',
          externalTxId: 'TX001',
          externalKey: 'BANK_B::ACCT1::TX001',
          contentFingerprint: 'fp-b-1',
          note: 'From Bank B (same txId, different institution)'
        },
        {
          rowIndex: 2,
          eventDate: '2026-01-10',
          eventType: 'DEPOSIT',
          symbol: 'CNY',
          accountId: acc.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 50000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY',
          institutionCode: 'BANK_A',
          externalAccountRef: 'ACCT1',
          externalTxId: 'TX001',
          externalKey: 'BANK_A::ACCT1::TX001',
          contentFingerprint: 'fp-a-1',
          note: 'Exact duplicate of row 0'
        }
      ]
    })
    expect(csvRes.importedCount).toBe(2)
    expect(csvRes.skippedCount).toBe(1)

    // WriteGate frozen read-only rejects repository mutations cleanly
    writeGate.enterFrozenReadOnly()
    expect(() =>
      portfolio.upsertGroup({
        name: 'Blocked Group',
        scope: 'investment',
        color: '#112233'
      })
    ).toThrowError(DbEngineError)
  })

  it('Vertical Spine #5: SQLite historical repayment group invariance, OTC fund pending->confirm, DRIP CSV idempotency + atomic pair reversal, and oversell guard on reversal', () => {
    const { portfolio, obligations } = makeTestEnv()
    const groupA = portfolio.upsertGroup({
      name: '美股组A',
      scope: 'investment',
      color: '#2563EB'
    })
    const groupB = portfolio.upsertGroup({
      name: '美股组B',
      scope: 'investment',
      color: '#0D9488'
    })

    // Seed USD/CNY = 7.00
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.0),
          quoteAt: '2026-01-01T00:00:00Z',
          fetchedAt: '2026-01-01T00:00:00Z',
          source: 'eastmoney',
          manualOverrideMicros: null
        }
      ],
      '2026-01-01'
    )

    const usdAcc = portfolio.upsertAccount({
      name: '美元投资账户',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupA.id
    })
    const usdCardAcc = portfolio.upsertAccount({
      name: '美元卡账户',
      institution: 'Visa',
      accountType: 'other',
      defaultCurrency: 'USD',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: groupA.id
    })

    // Seed $500 cash into Group A USD account
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: usdAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(500, 'USD'),
      currency: 'USD',
      txFxRateMicros: toFxMicros(7.0)
    })

    // Record $100 USD credit card statement & repay from Group A USD account
    const usdCard = obligations.upsertCard({
      accountId: usdCardAcc.id,
      cardName: 'USD Visa',
      issuer: 'Visa',
      last4: '4242',
      creditLimitMinor: toMinorUnits(10000, 'USD'),
      currency: 'USD',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: usdAcc.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const usdStmt = obligations.upsertStatement({
      cardId: usdCard.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'USD',
      linkedCashAccountIdSnapshot: usdAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(100, 'USD')
    })
    const repay = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: usdCard.id,
      statementId: usdStmt.id,
      cashAccountId: usdAcc.id,
      billCurrency: 'USD',
      billOffsetMinor: toMinorUnits(100, 'USD'),
      cashCurrency: 'USD',
      cashDeductedMinor: toMinorUnits(100, 'USD'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-10',
      idempotencyKey: 'usd-card-repay-100'
    })

    // Reassign usdAcc from Group A -> Group B!
    portfolio.upsertAccount({
      id: usdAcc.id,
      name: usdAcc.name,
      institution: usdAcc.institution,
      accountType: usdAcc.accountType,
      defaultCurrency: usdAcc.defaultCurrency,
      isLiquidCash: usdAcc.isLiquidCash,
      includeInInvestment: usdAcc.includeInInvestment,
      groupId: groupB.id
    })

    // Frozen cash_entries snapshot MUST still belong to Group A with baseAmountMinor = -70000!
    const repayEv = portfolio.getEventWithEntries(repay.ledgerEventId)!
    expect(repayEv.cashEntries[0].groupIdSnapshot).toBe(groupA.id)
    expect(repayEv.cashEntries[0].baseAmountMinor).toBe(-70000)

    // OTC Fund pending -> confirm lifecycle in SQLite
    const cnyAcc = portfolio.upsertAccount({
      name: '基金账户',
      institution: 'Tiantian',
      accountType: 'fund_platform',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupA.id
    })
    const otcFund = portfolio.upsertAsset({
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达中小盘',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      allowFractional: true,
      lotSizeScaled: 1,
      includeInInvestment: true,
      accountId: cnyAcc.id,
      groupId: groupA.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: cnyAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })
    const pendingRes = portfolio.recordTrade({
      eventType: 'FUND_SUBSCRIBE_PENDING',
      eventDate: '2026-01-02',
      accountId: cnyAcc.id,
      assetId: otcFund.id,
      cashAccountId: cnyAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    const posBeforeConfirm = portfolio.listPositions().find((p) => p.assetId === otcFund.id)!
    expect(posBeforeConfirm.pendingBuyAmountMinor).toBe(100000)
    expect(posBeforeConfirm.quantityScaled).toBe(0)

    portfolio.confirmPendingFund({
      pendingEventId: pendingRes.event.id,
      confirmDate: '2026-01-03',
      officialNavScaled: toScaledPrice(1.25),
      confirmedUnitsScaled: toScaledQty(800),
      status: 'confirmed'
    })
    const posAfterConfirm = portfolio.listPositions().find((p) => p.assetId === otcFund.id)!
    expect(posAfterConfirm.pendingBuyAmountMinor).toBe(0)
    expect(posAfterConfirm.quantityScaled).toBe(toScaledQty(800))

    // DRIP via CSV with externalTxId (must NOT collide on partial UNIQUE index) + atomic pair reversal
    const etf = portfolio.upsertAsset({
      symbol: 'VOO',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Vanguard S&P 500',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      allowFractional: true,
      lotSizeScaled: 1,
      includeInInvestment: true,
      accountId: usdAcc.id,
      groupId: groupB.id
    })
    const buyEtf = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: usdAcc.id,
      assetId: etf.id,
      cashAccountId: usdAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(1),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(100, 'USD'),
      currency: 'USD',
      txFxRateMicros: toFxMicros(7.0)
    })

    const dripImport = portfolio.commitCsvImport({
      linkCashAccount: true,
      rows: [
        {
          rowIndex: 0,
          eventDate: '2026-01-05',
          eventType: 'DRIP',
          symbol: 'VOO',
          accountId: usdAcc.id,
          quantityScaled: toScaledQty(0.1),
          unitPriceScaled: toScaledPrice(100),
          grossAmountMinor: toMinorUnits(10, 'USD'),
          feeMinor: 0,
          taxMinor: 0,
          currency: 'USD',
          institutionCode: 'IBKR',
          externalAccountRef: 'U1234',
          externalTxId: 'DRIP-001',
          externalKey: 'IBKR::U1234::DRIP-001',
          contentFingerprint: 'fp|voo|drip|1',
          note: 'Quarterly DRIP'
        }
      ]
    })
    expect(dripImport.importedCount).toBe(1)

    const etfAfterDrip = portfolio.listPositions().find((p) => p.assetId === etf.id)!
    expect(etfAfterDrip.quantityScaled).toBe(toScaledQty(1.1))

    // Reverse one leg of DRIP -> BOTH legs reverse atomically, restoring exact 1.0 share & cash!
    const dripEvents = portfolio
      .listEvents({ assetId: etf.id })
      .filter((e) => e.event.transferPairId !== null)
    expect(dripEvents).toHaveLength(2)
    portfolio.reverseEvent(dripEvents[0].event.id, 'Undo DRIP')
    const etfAfterUndoDrip = portfolio.listPositions().find((p) => p.assetId === etf.id)!
    expect(etfAfterUndoDrip.quantityScaled).toBe(toScaledQty(1))

    // Selling 1 share then trying to reverse original BUY MUST reject with OVERSELL_ERROR!
    portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-01-06',
      accountId: usdAcc.id,
      assetId: etf.id,
      cashAccountId: usdAcc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(1),
      unitPriceScaled: toScaledPrice(105),
      grossAmountMinor: toMinorUnits(105, 'USD'),
      currency: 'USD',
      txFxRateMicros: toFxMicros(7.0)
    })
    try {
      portfolio.reverseEvent(buyEtf.event.id)
      expect.unreachable('Expected OVERSELL_ERROR when reversing BUY after shares were sold')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERSELL_ERROR')
    }
  })

  it('Regression (#44): Cross-currency repayment paying CNY base-currency bill from USD account with empty fx_rates inverts bill->cash fxRateMicros accurately', () => {
    const { portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const usdBank = portfolio.upsertAccount({
      name: '外币美元账户',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cnyCardAcc = portfolio.upsertAccount({
      name: '人民币信用卡账户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })

    // Intentionally leave fx_rates empty to exercise fallback inversion branch
    expect(portfolio.getFxRates()).toHaveLength(0)

    const cnyCard = obligations.upsertCard({
      accountId: cnyCardAcc.id,
      cardName: '人民币信用卡',
      issuer: 'CMB',
      last4: '7200',
      creditLimitMinor: toMinorUnits(50000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: usdBank.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const stmt = obligations.upsertStatement({
      cardId: cnyCard.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: usdBank.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(720, 'CNY')
    })

    // Pay ¥720 CNY bill from $100 USD account (bill->cash fxRateMicros = 138_889, i.e. 1 CNY = 0.138889 USD)
    const pay = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: cnyCard.id,
      statementId: stmt.id,
      cashAccountId: usdBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(720, 'CNY'),
      cashCurrency: 'USD',
      cashDeductedMinor: toMinorUnits(100, 'USD'),
      fxRateMicros: 138_889,
      paidDate: '2026-01-12',
      idempotencyKey: 'cross-fx-cny-bill-from-usd-100'
    })

    const repayEv = portfolio.getEventWithEntries(pay.ledgerEventId)!
    expect(repayEv.cashEntries).toHaveLength(1)
    expect(repayEv.cashEntries[0].currency).toBe('USD')
    expect(repayEv.cashEntries[0].amountDeltaMinor).toBe(-10000)
    // Inverted 1e12 / 138889 = 7,199,994 (~7.20 USD/CNY), base_amount_minor = -72000 (-¥720.00 exact!)
    expect(Math.abs(repayEv.cashEntries[0].txFxRateMicros - 7_200_000)).toBeLessThanOrEqual(20)
    expect(repayEv.cashEntries[0].baseAmountMinor).toBe(-72000)
  })

  it('Invariant: Backdated SPLIT uses strictly prior quantity (Day1 100 + Day3 100 + Day2 2:1 => 300 shares), rejects zero-qty backdated SPLIT, and rolls back reverse-SPLIT creating future oversell', () => {
    const { portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: '证券户',
      institution: 'Broker',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const stockA = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })
    const stockB = portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '平安',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })

    // Case 1: Day 1 buy 100 + Day 3 buy 100 + backdated Day 2 2:1 split => 300 shares (NOT 400!)
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: acc.id,
      assetId: stockA.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-03',
      accountId: acc.id,
      assetId: stockA.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-01-02',
      accountId: acc.id,
      assetId: stockA.id,
      linkCashAccount: false,
      grossAmountMinor: 0,
      currency: 'CNY',
      splitRatioNumerator: 2,
      splitRatioDenominator: 1
    })
    expect(portfolio.listPositions().find((p) => p.assetId === stockA.id)!.quantityScaled).toBe(
      toScaledQty(300)
    )

    // Case 2: Day 3 first buy 100 -> backdated Day 2 reverse split MUST reject (0 shares before Day 2)
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-03',
      accountId: acc.id,
      assetId: stockB.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    try {
      portfolio.recordTrade({
        eventType: 'SPLIT',
        eventDate: '2026-01-02',
        accountId: acc.id,
        assetId: stockB.id,
        linkCashAccount: false,
        grossAmountMinor: 0,
        currency: 'CNY',
        splitRatioNumerator: 1,
        splitRatioDenominator: 2
      })
      expect.unreachable('Expected VALIDATION_ERROR for SPLIT on zero prior holding')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('VALIDATION_ERROR')
    }
    expect(portfolio.listPositions().find((p) => p.assetId === stockB.id)!.quantityScaled).toBe(
      toScaledQty(100)
    )

    // Case 3: Day 1 buy 100, Day 5 sell 80 -> backdated Day 4 1:2 reverse split causes Day 5 oversell => rollback!
    const stockC = portfolio.upsertAsset({
      symbol: '000002',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '万科',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: acc.id,
      assetId: stockC.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-01-05',
      accountId: acc.id,
      assetId: stockC.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(80),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(800, 'CNY'),
      currency: 'CNY'
    })
    try {
      portfolio.recordTrade({
        eventType: 'SPLIT',
        eventDate: '2026-01-04',
        accountId: acc.id,
        assetId: stockC.id,
        linkCashAccount: false,
        grossAmountMinor: 0,
        currency: 'CNY',
        splitRatioNumerator: 1,
        splitRatioDenominator: 2
      })
      expect.unreachable('Expected OVERSELL_ERROR for backdated reverse split breaking later SELL')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERSELL_ERROR')
    }
    expect(portfolio.listPositions().find((p) => p.assetId === stockC.id)!.quantityScaled).toBe(
      toScaledQty(20)
    )
  })

  it('Invariant: Enforces account/trackingMode/currency invariants, auto-creates distinct target asset on cross-account TRANSFER_INTERNAL, supports pure-cash TRANSFER_INTERNAL, and blocks cross-account CSV asset borrowing', () => {
    const { portfolio } = makeTestEnv()
    const groupA = portfolio.upsertGroup({ name: '组合A', scope: 'investment', color: '#2563EB' })
    const groupB = portfolio.upsertGroup({ name: '组合B', scope: 'investment', color: '#0D9488' })
    const accA = portfolio.upsertAccount({
      name: '账户A',
      institution: 'BrokerA',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupA.id
    })
    const accB = portfolio.upsertAccount({
      name: '账户B',
      institution: 'BrokerB',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupB.id
    })
    const assetA = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: groupA.id
    })
    const calAsset = portfolio.upsertAsset({
      symbol: 'FD-001',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      name: '定期存款',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: groupA.id
    })

    // 1. Wrong account for asset rejected
    expect(() =>
      portfolio.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-01-01',
        accountId: accB.id,
        assetId: assetA.id,
        cashAccountId: accB.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(1000, 'CNY'),
        currency: 'CNY'
      })
    ).toThrow(/belongs to account/i)

    // 2. Track A trade on calibration asset & calibration on ledger asset both rejected
    expect(() =>
      portfolio.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-01-01',
        accountId: accA.id,
        assetId: calAsset.id,
        cashAccountId: accA.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(1),
        unitPriceScaled: toScaledPrice(100),
        grossAmountMinor: toMinorUnits(100, 'CNY'),
        currency: 'CNY'
      })
    ).toThrow(/calibration tracking mode/i)
    expect(() =>
      portfolio.recordCalibration({
        assetId: assetA.id,
        entryKind: 'VALUATION',
        observedDate: '2026-01-01',
        observedBalanceMinor: toMinorUnits(1000, 'CNY'),
        principalCostMinor: toMinorUnits(1000, 'CNY')
      })
    ).toThrow(/ledger tracking mode/i)

    // 3. Currency mismatch on BUY rejected
    expect(() =>
      portfolio.recordTrade({
        eventType: 'BUY',
        eventDate: '2026-01-01',
        accountId: accA.id,
        assetId: assetA.id,
        cashAccountId: accA.id,
        linkCashAccount: true,
        quantityScaled: toScaledQty(100),
        unitPriceScaled: toScaledPrice(10),
        grossAmountMinor: toMinorUnits(1000, 'USD'),
        currency: 'USD',
        txFxRateMicros: toFxMicros(7.0)
      })
    ).toThrow(/currency.*does not match/i)

    // 4. Cross-account TRANSFER_INTERNAL auto-creates a distinct AssetRecord in accB (never reuses assetA.id!)
    portfolio.saveQuotesBatch([
      {
        assetId: assetA.id,
        officialPriceScaled: toScaledPrice(12),
        prevCloseScaled: toScaledPrice(10),
        changeBps: 2000,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-02T15:00:00Z',
        fetchedAt: '2026-01-02T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: accA.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: accA.id,
      assetId: assetA.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    const transferRes = portfolio.recordTrade({
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-01-02',
      accountId: accA.id,
      assetId: assetA.id,
      targetAccountId: accB.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(12),
      grossAmountMinor: toMinorUnits(1200, 'CNY'),
      currency: 'CNY'
    })
    const inLeg = transferRes.positionEntries.find((p) => p.quantityDeltaScaled > 0)!
    expect(inLeg.assetId).not.toBe(assetA.id)
    expect(inLeg.accountId).toBe(accB.id)
    const positions = portfolio.listPositions()
    const posA = positions.find((p) => p.assetId === assetA.id)!
    const posB = positions.find((p) => p.assetId === inLeg.assetId)!
    expect(posA.quantityScaled).toBe(0)
    expect(posB.quantityScaled).toBe(toScaledQty(100))
    expect(posB.costBasisMinor).toBe(100000) // Carried cost 1,000
    expect(posB.marketValueMinor).toBe(120000) // Quote copied automatically!

    // 5. Pure-cash TRANSFER_INTERNAL (assetId: null) moves cash cleanly from accA to accB
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: accA.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(500, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-01-03',
      accountId: accA.id,
      assetId: null,
      targetAccountId: accB.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(200, 'CNY'),
      currency: 'CNY'
    })
    const cashList = portfolio.listCashBalances()
    expect(cashList.find((c) => c.accountId === accA.id)!.totalMinor).toBe(30000)
    expect(cashList.find((c) => c.accountId === accB.id)!.totalMinor).toBe(20000)

    // 6. CSV import MUST NOT borrow another account's asset
    const accC = portfolio.upsertAccount({
      name: '空账户C',
      institution: 'BrokerC',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: groupA.id
    })
    expect(() =>
      portfolio.commitCsvImport({
        linkCashAccount: false,
        rows: [
          {
            rowIndex: 0,
            eventDate: '2026-01-04',
            eventType: 'BUY',
            symbol: '510300',
            accountId: accC.id,
            quantityScaled: toScaledQty(10),
            unitPriceScaled: toScaledPrice(10),
            grossAmountMinor: toMinorUnits(100, 'CNY'),
            feeMinor: 0,
            taxMinor: 0,
            currency: 'CNY',
            institutionCode: 'BRK',
            externalAccountRef: 'C1',
            externalTxId: 'TX-BORROW-1',
            externalKey: 'BRK::C1::TX-BORROW-1',
            contentFingerprint: 'fp-borrow-1',
            note: null
          }
        ]
      })
    ).toThrowError(DbEngineError)
  })

  it('Invariant: Pending fund lifecycle blocks reversing confirmed parent, restores cancelled confirmation reversal, lists pending subscriptions beyond pagination, and attributes standalone account FEEs', () => {
    const { portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: '基金主户',
      institution: 'Tiantian',
      accountType: 'fund_platform',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const fund = portfolio.upsertAsset({
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达中小盘',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      allowFractional: true,
      lotSizeScaled: 1,
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(5000, 'CNY'),
      currency: 'CNY'
    })

    // Record pending subscription on Jan 10
    const pend1 = portfolio.recordTrade({
      eventType: 'FUND_SUBSCRIBE_PENDING',
      eventDate: '2026-01-10',
      accountId: acc.id,
      assetId: fund.id,
      cashAccountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY',
      note: 'Pending #1'
    })
    expect(portfolio.listPendingFundSubscriptions()).toHaveLength(1)
    expect(portfolio.listPendingFundSubscriptions()[0].eventId).toBe(pend1.event.id)

    // confirmDate < eventDate MUST reject
    expect(() =>
      portfolio.confirmPendingFund({
        pendingEventId: pend1.event.id,
        confirmDate: '2026-01-09',
        officialNavScaled: toScaledPrice(1),
        confirmedUnitsScaled: toScaledQty(1000),
        status: 'confirmed'
      })
    ).toThrowError(DbEngineError)

    // Confirm pend1 -> disappears from listPendingFundSubscriptions
    const conf1 = portfolio.confirmPendingFund({
      pendingEventId: pend1.event.id,
      confirmDate: '2026-01-12',
      officialNavScaled: toScaledPrice(2),
      confirmedUnitsScaled: toScaledQty(500),
      status: 'confirmed'
    })
    expect(portfolio.listPendingFundSubscriptions()).toHaveLength(0)

    // Trying to reverse parent pend1 while conf1 is active MUST throw CONFLICT (Invariant:)
    try {
      portfolio.reverseEvent(pend1.event.id)
      expect.unreachable('Expected CONFLICT reversing confirmed FUND_SUBSCRIBE_PENDING')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('CONFLICT')
    }

    // Reversing conf1 FIRST restores pend1 back to unsettled pending subscriptions!
    portfolio.reverseEvent(conf1.event.id, 'Undo mistaken NAV')
    expect(portfolio.listPendingFundSubscriptions()).toHaveLength(1)
    expect(portfolio.listPendingFundSubscriptions()[0].eventId).toBe(pend1.event.id)

    // Invariant: Standalone account FEE 10 updates overview attribution & reverses cleanly
    const feeEv = portfolio.recordTrade({
      eventType: 'FEE',
      eventDate: '2026-01-13',
      accountId: acc.id,
      assetId: null,
      cashAccountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      currency: 'CNY',
      note: 'Wire fee'
    })
    const overviewWithFee = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(overviewWithFee.attribution.uncapitalizedFeeBaseMinor).toBe(1000)
    expect(overviewWithFee.attribution.totalNetPnlBaseMinor).toBe(-1000)

    portfolio.reverseEvent(feeEv.event.id, 'Fee waived')
    const overviewFeeReversed = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(overviewFeeReversed.attribution.uncapitalizedFeeBaseMinor).toBe(0)
  })

  it('Invariant: Dirty snapshots rebuild totalAssets/netWorth/bodCf cleanly (0%/0% TWR), cash checkpoint jumps emit unexplained_calibration break, un-snapshotted intermediate deposits emit unperiodized_cashflow break, and USD calibration yields 0% TWR', () => {
    const { portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const cashAcc = portfolio.upsertAccount({
      name: '现金主账户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // 1. Backdated Day 2 deposit after Day 1 & Day 2 snapshots -> Day 3 rebuilds Day 2 cleanly (0%/0% TWR, NOT -50%/+100%)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: cashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-01')
    portfolio.recordDailySnapshot('2026-01-02')

    // Backdate +100 deposit onto Day 2 (marks Day 2 dirty)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-02',
      accountId: cashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-03')

    const twrAfterBackdate = portfolio.getTwrSeries({
      scope: 'investment',
      groupScopeKey: investGroup.id
    })
    expect(twrAfterBackdate.hasBreaks).toBe(false)
    expect(twrAfterBackdate.points).toHaveLength(3)
    expect(twrAfterBackdate.points[1].netWorthBaseMinor).toBe(20000)
    expect(twrAfterBackdate.points[1].bodExternalCashflowBaseMinor).toBe(10000)
    expect(twrAfterBackdate.points[1].dailyReturn).toBeCloseTo(0, 10)
    expect(twrAfterBackdate.points[2].dailyReturn).toBeCloseTo(0, 10)

    // 2. Unexplained cash checkpoint jump on Day 4 (200 -> 300 without DEPOSIT) => unexplained_calibration break!
    portfolio.recordCashCheckpoint({
      accountId: cashAcc.id,
      currency: 'CNY',
      observedDate: '2026-01-04',
      observedTotalBalanceMinor: toMinorUnits(300, 'CNY'),
      frozenBalanceMinor: 0
    })
    portfolio.recordDailySnapshot('2026-01-04')
    portfolio.recordDailySnapshot('2026-01-05')

    const twrAfterCalJump = portfolio.getTwrSeries({
      scope: 'investment',
      groupScopeKey: investGroup.id
    })
    const day4Pt = twrAfterCalJump.points.find((p) => p.snapshotDate === '2026-01-04')!
    const day5Pt = twrAfterCalJump.points.find((p) => p.snapshotDate === '2026-01-05')!
    expect(day4Pt.dailyReturn).toBeNull()
    expect(day4Pt.breakReason).toBe('unexplained_calibration')
    // Day 5 resumes cleanly from Day 4's valid ending valuation 300 => 0.00%
    expect(day5Pt.dailyReturn).toBeCloseTo(0, 10)

    // 3. Un-snapshotted Day 6 Deposit +100 -> Day 7 snapshot emits unperiodized_cashflow break!
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-06',
      accountId: cashAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-07')
    const twrAfterGapCf = portfolio.getTwrSeries({
      scope: 'investment',
      groupScopeKey: investGroup.id
    })
    const day7Pt = twrAfterGapCf.points.find((p) => p.snapshotDate === '2026-01-07')!
    expect(day7Pt.dailyReturn).toBeNull()
    expect(day7Pt.breakReason).toBe('unperiodized_cashflow')

    // 4. Invariant: Separate USD Track B group — unlinked calibration $100 -> $110 @ FX 7.00 => 0.00% TWR!
    const usdGroup = portfolio.upsertGroup({ name: '美元理财组', scope: 'investment', color: '#7C3AED' })
    const usdAcc = portfolio.upsertAccount({
      name: '美元理财户',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: usdGroup.id
    })
    const usdCd = portfolio.upsertAsset({
      symbol: 'USD-CD-1',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      name: '美元定存',
      currency: 'USD',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true,
      accountId: usdAcc.id,
      groupId: usdGroup.id
    })
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.0),
          quoteAt: '2026-01-01T00:00:00Z',
          fetchedAt: '2026-01-01T00:00:00Z',
          source: 'manual',
          manualOverrideMicros: null
        }
      ],
      '2026-01-01'
    )
    portfolio.recordCalibration({
      assetId: usdCd.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-01-01',
      observedBalanceMinor: toMinorUnits(100, 'USD'),
      principalCostMinor: toMinorUnits(100, 'USD'),
      flowAmountMinor: toMinorUnits(100, 'USD'),
      txFxRateMicros: toFxMicros(7.0)
    })
    portfolio.recordDailySnapshot('2026-01-01')

    portfolio.recordCalibration({
      assetId: usdCd.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-01-02',
      observedBalanceMinor: toMinorUnits(110, 'USD'),
      principalCostMinor: toMinorUnits(110, 'USD'),
      txFxRateMicros: toFxMicros(7.0)
    })
    portfolio.recordDailySnapshot('2026-01-02')

    const usdTwr = portfolio.getTwrSeries({ scope: 'investment', groupScopeKey: usdGroup.id })
    const usdDay1 = usdTwr.points.find((p) => p.snapshotDate === '2026-01-01')!
    const usdDay2 = usdTwr.points.find((p) => p.snapshotDate === '2026-01-02')!
    expect(usdDay1.netWorthBaseMinor).toBe(70000)
    expect(usdDay2.netWorthBaseMinor).toBe(77000)
    expect(usdDay2.bodExternalCashflowBaseMinor).toBe(7000)
    expect(usdDay2.dailyReturn).toBeCloseTo(0, 10)
  })

  it('Invariant: Missing card FX propagates, cached spot FX never overrides CNY bill settlement FX, overpayments are rejected with OVERPAYMENT_ERROR, instances return remainingMinor, alert thresholdCurrency persists, and journals beyond 200 events retain eventSummary', () => {
    const { portfolio, obligations, settingsAlerts } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const usdBank = portfolio.upsertAccount({
      name: '美元还款账户',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cnyBank = portfolio.upsertAccount({
      name: '人民币储蓄账户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '多币种卡户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })

    // Seed USD/CNY = 7.00 in fx_rates cache (intentionally DIFFERENT from 7.20 execution rate!)
    // Intentionally leave EUR/CNY MISSING for Invariant:!
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.0),
          quoteAt: '2026-01-01T00:00:00Z',
          fetchedAt: '2026-01-01T00:00:00Z',
          source: 'spot',
          manualOverrideMicros: null
        }
      ],
      '2026-01-01'
    )

    // Invariant: Missing EUR/CNY FX on EUR non-card liability + EUR recurring obligation propagates to overview, snapshot, and cashMetrics
    const eurLoan = portfolio.upsertAsset({
      symbol: 'EUR-LOAN-01',
      market: 'NON_STANDARD',
      assetClass: 'liability',
      name: '欧元分期负债',
      currency: 'EUR',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: false,
      accountId: cardAcc.id,
      groupId: investGroup.id
    })
    portfolio.recordCalibration({
      assetId: eurLoan.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-01-05',
      observedBalanceMinor: toMinorUnits(200, 'EUR'),
      principalCostMinor: toMinorUnits(200, 'EUR'),
      txFxRateMicros: toFxMicros(7.8)
    })
    obligations.upsertRecurringObligation({
      name: '欧元月度刚性支出',
      kind: 'other_mandatory',
      linkedCashAccountId: cnyBank.id,
      amountMinor: toMinorUnits(200, 'EUR'),
      currency: 'EUR',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)

    const overviewMissingEur = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(overviewMissingEur.missingFxCurrencies).toContain('EUR')
    const cashMetricsMissingEur = obligations.getCashMetrics('2026-01-15', 30)
    expect(cashMetricsMissingEur.missingFxCurrencies).toContain('EUR')
    portfolio.recordDailySnapshot('2026-01-15')
    const nwTwrMissingEur = portfolio.getTwrSeries({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(nwTwrMissingEur.points[0].breakReason).toBe('missing_fx')

    // Invariant: Pay ¥720 CNY bill from $100 USD account WHILE USD/CNY = 7.00 IS CACHED -> MUST freeze -72000 & 7_200_000!
    const cnyCard = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: '人民币卡',
      issuer: 'CMB',
      last4: '7200',
      creditLimitMinor: toMinorUnits(50000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: usdBank.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const cnyStmt = obligations.upsertStatement({
      cardId: cnyCard.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: usdBank.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(720, 'CNY')
    })
    const payCached = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: cnyCard.id,
      statementId: cnyStmt.id,
      cashAccountId: usdBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(720, 'CNY'),
      cashCurrency: 'USD',
      cashDeductedMinor: toMinorUnits(100, 'USD'),
      fxRateMicros: 138_889,
      paidDate: '2026-01-12',
      idempotencyKey: 'repay22-cached-spot-700'
    })
    const repayEv = portfolio.getEventWithEntries(payCached.ledgerEventId)!
    expect(repayEv.cashEntries[0].baseAmountMinor).toBe(-72000)
    expect(repayEv.cashEntries[0].txFxRateMicros).toBe(7_200_000)

    // Invariant: Paying already-paid statement again with a DIFFERENT idempotencyKey MUST throw OVERPAYMENT_ERROR!
    try {
      obligations.recordRepayment({
        targetKind: 'card_statement',
        cardId: cnyCard.id,
        statementId: cnyStmt.id,
        cashAccountId: cnyBank.id,
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits(100, 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits(100, 'CNY'),
        fxRateMicros: toFxMicros(1),
        paidDate: '2026-01-13',
        idempotencyKey: 'repayment-second-pay-different-key'
      })
      expect.unreachable('Expected OVERPAYMENT_ERROR on duplicate card repayment')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERPAYMENT_ERROR')
    }

    // Invariant: Recurring obligation partial payment -> remainingMinor exact, overpayment rejected, skipped rejected
    const rent = obligations.upsertRecurringObligation({
      name: '物业费',
      kind: 'other_mandatory',
      linkedCashAccountId: cnyBank.id,
      amountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 28,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const instances = obligations.ensureMonthlyInstances('2026-01-15', 1)
    const janInst = instances.find((i) => i.obligationId === rent.id && i.cycleKey === '2026-01')!
    const febInst = instances.find((i) => i.obligationId === rent.id && i.cycleKey === '2026-02')!
    expect(janInst.paidMinor).toBe(0)
    expect(janInst.remainingMinor).toBe(100000)

    obligations.recordRepayment({
      targetKind: 'obligation_instance',
      obligationInstanceId: janInst.id,
      cashAccountId: cnyBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(400, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(400, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-15',
      idempotencyKey: 'obl-partial-400'
    })
    const janUpdated = obligations
      .listObligationInstancesWithRemaining({ obligationId: rent.id })
      .find((i) => i.id === janInst.id)!
    expect(janUpdated.paidMinor).toBe(40000)
    expect(janUpdated.remainingMinor).toBe(60000)

    // Trying to pay 700 when only 600 remains MUST throw OVERPAYMENT_ERROR
    try {
      obligations.recordRepayment({
        targetKind: 'obligation_instance',
        obligationInstanceId: janInst.id,
        cashAccountId: cnyBank.id,
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits(700, 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits(700, 'CNY'),
        fxRateMicros: toFxMicros(1),
        paidDate: '2026-01-16',
        idempotencyKey: 'obl-overpay-700'
      })
      expect.unreachable('Expected OVERPAYMENT_ERROR on recurring obligation overpayment')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERPAYMENT_ERROR')
    }

    // Mark Feb skipped -> trying to pay skipped instance MUST throw CONFLICT
    obligations.updateObligationInstance({ instanceId: febInst.id, status: 'skipped' })
    try {
      obligations.recordRepayment({
        targetKind: 'obligation_instance',
        obligationInstanceId: febInst.id,
        cashAccountId: cnyBank.id,
        billCurrency: 'CNY',
        billOffsetMinor: toMinorUnits(100, 'CNY'),
        cashCurrency: 'CNY',
        cashDeductedMinor: toMinorUnits(100, 'CNY'),
        fxRateMicros: toFxMicros(1),
        paidDate: '2026-02-01',
        idempotencyKey: 'obl-pay-skipped'
      })
      expect.unreachable('Expected CONFLICT paying skipped obligation instance')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('CONFLICT')
    }

    // Invariant: Alert rule thresholdCurrency persists & reloads cleanly
    const rule = settingsAlerts.upsertAlertRule({
      name: '美元账户低余额提醒',
      kind: 'low_balance',
      accountId: usdBank.id,
      thresholdValue: toMinorUnits(500, 'USD'),
      thresholdCurrency: 'USD',
      cooldownMinutes: 60,
      enabled: true
    })
    expect(rule.thresholdCurrency).toBe('USD')
    expect(settingsAlerts.listAlertRules().find((r) => r.id === rule.id)?.thresholdCurrency).toBe(
      'USD'
    )

    // Invariant: Journal attached to event #1 retains full eventSummary even after 205 newer events
    const firstEv = portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2025-01-01',
      accountId: cnyBank.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    settingsAlerts.upsertJournal({
      eventId: firstEv.event.id,
      thesis: 'Opening seed deposit',
      strategyTag: 'core'
    })
    for (let i = 0; i < 205; i += 1) {
      portfolio.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2025-06-01',
        accountId: cnyBank.id,
        linkCashAccount: true,
        grossAmountMinor: 100,
        currency: 'CNY'
      })
    }
    const journals = settingsAlerts.listJournals()
    const j1 = journals.find((j) => j.eventId === firstEv.event.id)!
    expect(j1.eventSummary).toBeDefined()
    expect(j1.eventSummary!.eventType).toBe('DEPOSIT')
    expect(j1.eventSummary!.eventDate).toBe('2025-01-01')
    expect(j1.eventSummary!.accountName).toBe('人民币储蓄账户')
    expect(j1.eventSummary!.currency).toBe('CNY')
  })

  it('Invariant: CSV REPAYMENT refuses fuzzy match / WITHDRAW downgrade without explicit linkedPaymentId, links cleanly when specified, exports 505+ events with all legs unpaginated, and commits multi-row batch atomically', () => {
    const { portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const bankAcc = portfolio.upsertAccount({
      name: '主银行户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const brokerAcc = portfolio.upsertAccount({
      name: '主券商户',
      institution: 'CMS',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '信用卡户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })
    const etf = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: brokerAcc.id,
      groupId: investGroup.id
    })

    // Seed manual repayment for invariant verification
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(2000, 'CNY'),
      currency: 'CNY'
    })
    const card = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: '招行卡',
      issuer: 'CMB',
      last4: '1234',
      creditLimitMinor: toMinorUnits(20000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankAcc.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const stmt = obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bankAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(500, 'CNY')
    })
    const manualRepay = obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: bankAcc.id,
      billCurrency: 'CNY',
      billOffsetMinor: toMinorUnits(500, 'CNY'),
      cashCurrency: 'CNY',
      cashDeductedMinor: toMinorUnits(500, 'CNY'),
      fxRateMicros: toFxMicros(1),
      paidDate: '2026-01-10',
      idempotencyKey: 'manual-repay-500'
    })

    const csvRepayRow = {
      rowIndex: 0,
      eventDate: '2026-01-10',
      eventType: 'REPAYMENT' as const,
      symbol: '',
      accountId: bankAcc.id,
      quantityScaled: 0,
      unitPriceScaled: 0,
      grossAmountMinor: toMinorUnits(500, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY' as const,
      institutionCode: 'CMB',
      externalAccountRef: 'ACC1',
      externalTxId: 'BANK-REPAY-500',
      externalKey: 'CMB::ACC1::BANK-REPAY-500',
      contentFingerprint: 'fp-repay-500',
      note: 'Card repayment'
    }

    // 1. Without explicit linkedPaymentId -> MUST throw VALIDATION_ERROR (NO fuzzy match, NO WITHDRAW downgrade!)
    try {
      portfolio.commitCsvImport({ linkCashAccount: true, rows: [csvRepayRow] })
      expect.unreachable('Expected VALIDATION_ERROR for unmatched CSV REPAYMENT')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('VALIDATION_ERROR')
    }
    expect(portfolio.listCashBalances().find((b) => b.accountId === bankAcc.id)!.totalMinor).toBe(
      150000
    )

    // 2. With explicit linkedPaymentId -> binds externalTxId & skips cash double-deduction!
    const linkedImport = portfolio.commitCsvImport({
      linkCashAccount: true,
      rows: [csvRepayRow],
      repaymentResolutions: {
        0: { resolution: 'link_existing', linkedPaymentId: manualRepay.id }
      }
    })
    expect(linkedImport).toEqual({ importedCount: 0, skippedCount: 1 })
    expect(portfolio.getEventWithEntries(manualRepay.ledgerEventId)!.event.externalTxId).toBe(
      'BANK-REPAY-500'
    )
    expect(portfolio.listCashBalances().find((b) => b.accountId === bankAcc.id)!.totalMinor).toBe(
      150000
    )

    // 3. Invariant: Batch import 505+ rows in one call + transfer + checkpoint -> exportAllLedgerRows returns ALL unpaginated!
    const batchRows = Array.from({ length: 505 }, (_, idx) => ({
      rowIndex: idx,
      eventDate: '2026-01-12',
      eventType: 'BUY' as const,
      symbol: '510300',
      accountId: brokerAcc.id,
      quantityScaled: toScaledQty(1),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(10, 'CNY'),
      feeMinor: 0,
      taxMinor: 0,
      currency: 'CNY' as const,
      institutionCode: 'CMS',
      externalAccountRef: 'B1',
      externalTxId: `BATCH-${idx}`,
      externalKey: `CMS::B1::BATCH-${idx}`,
      contentFingerprint: `fp-batch-${idx}`,
      note: null
    }))
    const batchResult = portfolio.commitCsvImport({ linkCashAccount: false, rows: batchRows })
    expect(batchResult).toEqual({ importedCount: 505, skippedCount: 0 })

    // Add a pure-cash transfer (2 cash legs) and a cash checkpoint so we verify EVERY leg kind is exported
    portfolio.recordTrade({
      eventType: 'TRANSFER_INTERNAL',
      eventDate: '2026-01-13',
      accountId: bankAcc.id,
      assetId: null,
      targetAccountId: brokerAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordCashCheckpoint({
      accountId: bankAcc.id,
      currency: 'CNY',
      observedDate: '2026-01-14',
      observedTotalBalanceMinor: toMinorUnits(1400, 'CNY'),
      frozenBalanceMinor: 0
    })

    const exported = portfolio.exportAllLedgerRows()
    const distinctEventIds = new Set(exported.map((r) => r.eventId))
    expect(distinctEventIds.size).toBeGreaterThanOrEqual(509) // 505 BUY + DEPOSIT + REPAYMENT + TRANSFER + CHECKPOINT
    const transferRows = exported.filter((r) => r.eventType === 'TRANSFER_INTERNAL')
    expect(transferRows).toHaveLength(2) // BOTH outflow and inflow legs exported!
    expect(exported.some((r) => r.legKind === 'cash_checkpoint')).toBe(true)
    expect(exported.some((r) => r.legKind === 'position')).toBe(true)
    expect(exported.some((r) => r.legKind === 'cash')).toBe(true)
    expect(etf.id).toBeTruthy()
  })

  it('Hardening: SQLite replayable SPLIT prevents phantom shares (reverse buy => 0 shares + backup verify ok; backdated pre-split buy => 400 shares) and locks asset trackingMode/currency/accountId after history exists', () => {
    const { paths, portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const accA = portfolio.upsertAccount({
      name: '证券A',
      institution: 'BrokerA',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const accB = portfolio.upsertAccount({
      name: '证券B',
      institution: 'BrokerB',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // Case 1: Buy 100 -> 2:1 split -> reverse original buy => 0 shares, 0 cost, backup verification passes
    const stock1 = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: investGroup.id
    })
    const buy1 = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: accA.id,
      assetId: stock1.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-01-03',
      accountId: accA.id,
      assetId: stock1.id,
      linkCashAccount: false,
      grossAmountMinor: 0,
      currency: 'CNY',
      splitRatioNumerator: 2,
      splitRatioDenominator: 1
    })
    portfolio.reverseEvent(buy1.event.id, 'Undo pre-split buy')
    const pos1 = portfolio.listPositions().find((p) => p.assetId === stock1.id)!
    expect(pos1.quantityScaled).toBe(0)
    expect(pos1.costBasisMinor).toBe(0)

    // Case 2: Buy 100 Day 1 -> 2:1 split Day 3 -> backdate Buy 100 Day 2 => 400 shares (NOT 300!)
    const stock2 = portfolio.upsertAsset({
      symbol: '000001',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '平安',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: investGroup.id
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: accA.id,
      assetId: stock2.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-01-03',
      accountId: accA.id,
      assetId: stock2.id,
      linkCashAccount: false,
      grossAmountMinor: 0,
      currency: 'CNY',
      splitRatioNumerator: 2,
      splitRatioDenominator: 1
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: accA.id,
      assetId: stock2.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    expect(portfolio.listPositions().find((p) => p.assetId === stock2.id)!.quantityScaled).toBe(
      toScaledQty(400)
    )

    // Case 3: Reverse split 1:2 -> reverse original buy => 0 shares AND SQLite backup check stays ok!
    const stock3 = portfolio.upsertAsset({
      symbol: '000002',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '万科',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: investGroup.id
    })
    const buy3 = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: accA.id,
      assetId: stock3.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'SPLIT',
      eventDate: '2026-01-02',
      accountId: accA.id,
      assetId: stock3.id,
      linkCashAccount: false,
      grossAmountMinor: 0,
      currency: 'CNY',
      splitRatioNumerator: 1,
      splitRatioDenominator: 2
    })
    portfolio.reverseEvent(buy3.event.id, 'Undo buy before reverse split')
    expect(portfolio.listPositions().find((p) => p.assetId === stock3.id)!.quantityScaled).toBe(0)
    expect(verifyCandidateDatabase(paths.realDbPath).ok).toBe(true)

    // Hardening: Mutating trackingMode, currency, or accountId on an asset with history throws CONFLICT
    for (const mutated of [
      { trackingMode: 'calibration' as const, currency: 'CNY' as const, accountId: accA.id },
      { trackingMode: 'ledger' as const, currency: 'USD' as const, accountId: accA.id },
      { trackingMode: 'ledger' as const, currency: 'CNY' as const, accountId: accB.id }
    ]) {
      try {
        portfolio.upsertAsset({
          id: stock2.id,
          symbol: stock2.symbol,
          market: stock2.market,
          assetClass: stock2.assetClass,
          name: stock2.name,
          currency: mutated.currency,
          priceUnit: stock2.priceUnit,
          quoteMode: stock2.quoteMode,
          trackingMode: mutated.trackingMode,
          includeInInvestment: true,
          accountId: mutated.accountId,
          groupId: investGroup.id
        })
        expect.unreachable('Expected CONFLICT mutating immutable accounting fields on asset with history')
      } catch (err) {
        expect(err).toBeInstanceOf(DbEngineError)
        expect((err as DbEngineError).code).toBe('CONFLICT')
      }
    }
    // Display name update without changing trackingMode/currency/accountId still succeeds cleanly
    const renamed = portfolio.upsertAsset({
      id: stock2.id,
      symbol: stock2.symbol,
      market: stock2.market,
      assetClass: stock2.assetClass,
      name: '中国平安（已更名）',
      currency: stock2.currency,
      priceUnit: stock2.priceUnit,
      quoteMode: stock2.quoteMode,
      trackingMode: stock2.trackingMode,
      includeInInvestment: true,
      accountId: stock2.accountId,
      groupId: investGroup.id
    })
    expect(renamed.name).toBe('中国平安（已更名）')
  })

  it('Hardening: Historical snapshots never overwrite frozen prices with spot prices (future rejected, today refreshes), brand-new account first cash checkpoint emits unexplained_calibration, and backfilling a past statement dirties family net_worth snapshots', () => {
    const { portfolio } = makeTestEnv() // nowProvider = 2026-01-15T10:00:00Z
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const accA = portfolio.upsertAccount({
      name: '账户A',
      institution: 'BrokerA',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const accB = portfolio.upsertAccount({
      name: '账户B',
      institution: 'BankB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '卡账户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })
    const stock = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: accA.id,
      groupId: investGroup.id
    })

    // R2 #13: Reject future date (> 2026-01-15)
    expect(() => portfolio.recordDailySnapshot('2026-01-16')).toThrow(/future date/i)

    // Seed stock on 2026-01-10 at price ¥100 (1 share = ¥100)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-10',
      accountId: accA.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-10',
      accountId: accA.id,
      assetId: stock.id,
      cashAccountId: accA.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(1),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.saveQuotesBatch([
      {
        assetId: stock.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-10T15:00:00Z',
        fetchedAt: '2026-01-10T15:01:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordDailySnapshot('2026-01-10')

    // Price rises to ¥200 on 2026-01-15 (today!)
    portfolio.saveQuotesBatch([
      {
        assetId: stock.id,
        officialPriceScaled: toScaledPrice(200),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 10000,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T15:00:00Z',
        fetchedAt: '2026-01-15T15:01:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Re-calling recordDailySnapshot for old date 2026-01-10 MUST keep ¥100 (NEVER overwrite with ¥200!)
    const reOld = portfolio.recordDailySnapshot('2026-01-10')
    expect(reOld.find((s) => s.scope === 'investment' && s.groupScopeKey === ALL_GROUP_SCOPE_KEY)!.netWorthMinor).toBe(
      10000
    )

    // Backfilling missing past date 2026-01-12 without a 2026-01-12 quote MUST mark missing_price (NEVER leak ¥200!)
    portfolio.recordDailySnapshot('2026-01-12')
    const twrMissingPast = portfolio.getTwrSeries({ scope: 'investment', groupScopeKey: ALL_GROUP_SCOPE_KEY })
    expect(twrMissingPast.points.find((p) => p.snapshotDate === '2026-01-12')!.breakReason).toBe(
      'missing_price'
    )

    // Recording today (2026-01-15) refreshes live valuation to ¥200 cleanly!
    const todaySnaps = portfolio.recordDailySnapshot('2026-01-15')
    expect(todaySnaps.find((s) => s.scope === 'investment' && s.groupScopeKey === ALL_GROUP_SCOPE_KEY)!.netWorthMinor).toBe(
      20000
    )

    // R2 #14: Brand-new Account B first cash checkpoint = 100 on separate group => unexplained_calibration (NOT +100%!)
    const group14 = portfolio.upsertGroup({ name: '现金组14', scope: 'investment', color: '#059669' })
    const acc14A = portfolio.upsertAccount({
      name: '14-A',
      institution: 'Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group14.id
    })
    const acc14B = portfolio.upsertAccount({
      name: '14-B',
      institution: 'Bank',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group14.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-11',
      accountId: acc14A.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordDailySnapshot('2026-01-11')
    portfolio.recordCashCheckpoint({
      accountId: acc14B.id,
      currency: 'CNY',
      observedDate: '2026-01-13',
      observedTotalBalanceMinor: toMinorUnits(100, 'CNY'),
      frozenBalanceMinor: 0
    })
    portfolio.recordDailySnapshot('2026-01-13')
    const twr14 = portfolio.getTwrSeries({ scope: 'investment', groupScopeKey: group14.id })
    const pt13 = twr14.points.find((p) => p.snapshotDate === '2026-01-13')!
    expect(pt13.dailyReturn).toBeNull()
    expect(pt13.breakReason).toBe('unexplained_calibration')

    // R2 #15: Backfilling a past credit card statement marks family net_worth snapshots dirty & rebuilds cleanly
    const env15 = makeTestEnv()
    const g15 = env15.portfolio.listGroups().find((g) => g.scope === 'investment')!
    const bank15 = env15.portfolio.upsertAccount({
      name: '个人储蓄户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: g15.id
    })
    const cardAcc15 = env15.portfolio.upsertAccount({
      name: '个人信用卡户',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: g15.id
    })
    env15.portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-10',
      accountId: bank15.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    env15.portfolio.recordDailySnapshot('2026-01-10')
    env15.portfolio.recordDailySnapshot('2026-01-12')

    const card15 = env15.obligations.upsertCard({
      accountId: cardAcc15.id,
      cardName: '招行卡',
      issuer: 'CMB',
      last4: '5050',
      creditLimitMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY',
      statementDay: 10,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bank15.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    env15.obligations.upsertStatement({
      cardId: card15.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-10',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bank15.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(50, 'CNY')
    })

    // Verify existing family net_worth snapshots >= 2026-01-10 were immediately marked recalc_dirty = 1!
    const dirty15All = env15.engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM portfolio_snapshots
       WHERE scope = 'net_worth' AND group_scope_key = 'ALL' AND snapshot_date >= '2026-01-10' AND recalc_dirty = 1`
    )
    expect(dirty15All?.cnt).toBe(2)
    // Per-group net_worth snapshots (ALL + 2 seeded groups × 2 dates = 6) are also marked recalc_dirty = 1
    const dirty15Total = env15.engine.get<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM portfolio_snapshots
       WHERE scope = 'net_worth' AND snapshot_date >= '2026-01-10' AND recalc_dirty = 1`
    )
    expect(dirty15Total?.cnt).toBe(6)

    // Re-snapshot today (2026-01-15) -> v1.3.0+ ignores legacy card statements so Jan 10/12/15 stay ¥100 with 0% TWR!
    env15.portfolio.recordDailySnapshot('2026-01-15')
    const nwTwr15 = env15.portfolio.getTwrSeries({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(nwTwr15.points.find((p) => p.snapshotDate === '2026-01-10')!.netWorthBaseMinor).toBe(10000)
    expect(nwTwr15.points.find((p) => p.snapshotDate === '2026-01-12')!.netWorthBaseMinor).toBe(10000)
    expect(nwTwr15.points.find((p) => p.snapshotDate === '2026-01-15')!.netWorthBaseMinor).toBe(10000)
    expect(nwTwr15.points.find((p) => p.snapshotDate === '2026-01-15')!.dailyReturn).toBeCloseTo(0, 10)
    expect(
      env15.portfolio.getOverview({
        scope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        asOfDate: '2026-01-10'
      }).netWorthBaseMinor
    ).toBe(10000)
    expect(accB.id).toBeTruthy()
    expect(cardAcc.id).toBeTruthy()
  })

  it('Hardening: End-to-end SQLite foreign cash FX, Track B full redemption PnL, repayment conservation, statement/instance edit floor, historical asOfDate cutoff, negative-cash/unvalued rebalance guards, freshness-gated quotes/FX, and CSV skip/calibration', () => {
    const { engine, portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const usdGroup = portfolio.upsertGroup({ name: '美元现金组', scope: 'investment', color: '#2563EB' })
    const calGroup = portfolio.upsertGroup({ name: '固收组', scope: 'investment', color: '#0D9488' })

    // 1. R2 #16 SQLite: Deposit $100 USD @ 7.00 -> FX 7.20 => overview netWorth 72,000, fxPnl = 2,000
    const usdAcc = portfolio.upsertAccount({
      name: '美元户',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: usdGroup.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: usdAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'USD'),
      currency: 'USD',
      txFxRateMicros: toFxMicros(7.0)
    })
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.2),
          quoteAt: '2026-01-10T12:00:00Z',
          fetchedAt: '2026-01-10T12:01:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-01-10'
    )
    const usdOv = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: usdGroup.id,
      asOfDate: '2026-01-10'
    })
    expect(usdOv.netWorthBaseMinor).toBe(72000)
    expect(usdOv.attribution.fxPnlBaseMinor).toBe(2000)
    expect(usdOv.attribution.totalNetPnlBaseMinor).toBe(2000)

    // 2. R2 #17 SQLite: Fixed deposit 100 -> valuation 110 -> full redeem 110 => net worth 110, net PnL +10
    const calBank = portfolio.upsertAccount({
      name: '固收银行户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: calGroup.id
    })
    const fd = portfolio.upsertAsset({
      symbol: 'FD-100',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      name: '大额存单',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true,
      accountId: calBank.id,
      groupId: calGroup.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: calBank.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordCalibration({
      assetId: fd.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-01-01',
      observedBalanceMinor: toMinorUnits(100, 'CNY'),
      principalCostMinor: toMinorUnits(100, 'CNY'),
      flowAmountMinor: toMinorUnits(100, 'CNY'),
      linkedCashAccountId: calBank.id
    })
    portfolio.recordCalibration({
      assetId: fd.id,
      entryKind: 'VALUATION',
      observedDate: '2026-01-05',
      observedBalanceMinor: toMinorUnits(110, 'CNY'),
      principalCostMinor: toMinorUnits(100, 'CNY')
    })
    portfolio.recordCalibration({
      assetId: fd.id,
      entryKind: 'REDEMPTION',
      observedDate: '2026-01-10',
      observedBalanceMinor: 0,
      principalCostMinor: 0,
      flowAmountMinor: toMinorUnits(110, 'CNY'),
      linkedCashAccountId: calBank.id
    })
    const calOv = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: calGroup.id,
      asOfDate: '2026-01-10'
    })
    expect(calOv.netWorthBaseMinor).toBe(11000)
    expect(calOv.attribution.totalNetPnlBaseMinor).toBe(1000)

    // 3. R2 #20, #21, #22: Repayment conservation, statement/instance floor, historical asOfDate
    const cnyBank = portfolio.upsertAccount({
      name: '还款户',
      institution: 'ICBC',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '卡户',
      institution: 'ICBC',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: investGroup.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: cnyBank.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    const card = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: '工行卡',
      issuer: 'ICBC',
      last4: '2020',
      creditLimitMinor: toMinorUnits(20000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: cnyBank.id,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    const stmt = obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-05',
      dueDate: '2026-01-25',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: cnyBank.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: toMinorUnits(100, 'CNY')
    })

    // R2 #20: 1 cent CANNOT settle ¥100 same-currency bill!
    expect(() =>
      obligations.recordRepayment({
        targetKind: 'card_statement',
        cardId: card.id,
        statementId: stmt.id,
        cashAccountId: cnyBank.id,
        billCurrency: 'CNY',
        billOffsetMinor: 10000,
        cashCurrency: 'CNY',
        cashDeductedMinor: 1,
        fxRateMicros: 1_000_000,
        paidDate: '2026-01-20',
        idempotencyKey: 'r2-20-one-cent'
      })
    ).toThrowError(DbEngineError)

    // Pay ¥100 in full on 2026-01-20
    obligations.recordRepayment({
      targetKind: 'card_statement',
      cardId: card.id,
      statementId: stmt.id,
      cashAccountId: cnyBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: 10000,
      cashCurrency: 'CNY',
      cashDeductedMinor: 10000,
      fxRateMicros: 1_000_000,
      paidDate: '2026-01-20',
      idempotencyKey: 'r2-22-jan20-pay'
    })

    // R2 #21: Reducing paid ¥100 statement down to ¥50 MUST throw OVERPAYMENT_ERROR!
    try {
      obligations.upsertStatement({
        id: stmt.id,
        cardId: card.id,
        cycleKey: '2026-01',
        statementDate: '2026-01-05',
        dueDate: '2026-01-25',
        currency: 'CNY',
        linkedCashAccountIdSnapshot: cnyBank.id,
        priorBalanceCarriedMinor: 0,
        newChargesMinor: toMinorUnits(50, 'CNY')
      })
      expect.unreachable('Expected OVERPAYMENT_ERROR lowering statement below active allocated payments')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERPAYMENT_ERROR')
    }

    // R2 #22: Querying as of 2026-01-15 MUST NOT apply the 2026-01-20 payment!
    const remJan15 = obligations.listStatementsWithRemaining({
      cardId: card.id,
      asOfDate: '2026-01-15'
    })
    expect(remJan15[0].remainingMinor).toBe(10000)
    // Verify recurring obligation historical asOfDate cutoff in getCashMetrics while legacy card debt is excluded from overview
    const cutoffOb = obligations.upsertRecurringObligation({
      name: '历史截止测试固定支出',
      kind: 'other_mandatory',
      linkedCashAccountId: cnyBank.id,
      amountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDays: [3, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)
    const cutoffInst = obligations
      .listObligationInstances({ obligationId: cutoffOb.id })
      .find((i) => i.cycleKey === '2026-01')!
    obligations.recordRepayment({
      targetKind: 'obligation_instance',
      obligationInstanceId: cutoffInst.id,
      cashAccountId: cnyBank.id,
      billCurrency: 'CNY',
      billOffsetMinor: 10000,
      cashCurrency: 'CNY',
      cashDeductedMinor: 10000,
      fxRateMicros: 1_000_000,
      paidDate: '2026-01-20',
      idempotencyKey: 'r2-22-ob-jan20-pay'
    })
    const metricsJan15 = obligations.getCashMetrics('2026-01-15', 30)
    expect(metricsJan15.reservedByAccountCurrency[`${cnyBank.id}:CNY`]).toBe(10000)
    const nwJan15 = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(nwJan15.creditCardDebtBaseMinor).toBe(0)

    // Write-tx cap STILL rejects backdating a 2nd payment on 2026-01-15 because Jan 20 already settled it!
    try {
      obligations.recordRepayment({
        targetKind: 'card_statement',
        cardId: card.id,
        statementId: stmt.id,
        cashAccountId: cnyBank.id,
        billCurrency: 'CNY',
        billOffsetMinor: 10000,
        cashCurrency: 'CNY',
        cashDeductedMinor: 10000,
        fxRateMicros: 1_000_000,
        paidDate: '2026-01-15',
        idempotencyKey: 'r2-22-backdate-dup'
      })
      expect.unreachable('Expected OVERPAYMENT_ERROR blocking backdated double repayment')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('OVERPAYMENT_ERROR')
    }

    // 4. R2 #23: Rebalance with negative cash (+100 / -80) & unvalued foreign holding
    const rbGroup = portfolio.upsertGroup({ name: '再平衡R23', scope: 'investment', color: '#DC2626' })
    const rbPosAcc = portfolio.upsertAccount({
      name: '正现金户',
      institution: 'B1',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: rbGroup.id
    })
    const rbNegAcc = portfolio.upsertAccount({
      name: '负现金户',
      institution: 'B2',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: rbGroup.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: rbPosAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'WITHDRAW',
      eventDate: '2026-01-01',
      accountId: rbNegAcc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(80, 'CNY'),
      currency: 'CNY'
    })
    const rbNegPlan = portfolio.simulateRebalance({
      groupScopeKey: rbGroup.id,
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      targetWeightsBps: { equity_cn: 10000 }
    })
    expect(rbNegPlan.maxDeployableCashBaseMinor).toBeLessThanOrEqual(2000)

    // Add unvalued EUR holding (missing EUR/CNY FX) -> valuationIncomplete = true, billReserveSafe = false, 0 executable buys!
    const eurAsset = portfolio.upsertAsset({
      symbol: 'SX5E',
      market: 'US',
      assetClass: 'equity_global',
      name: 'EuroStoxx',
      currency: 'EUR',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: rbPosAcc.id,
      groupId: rbGroup.id
    })
    portfolio.recordTrade({
      eventType: 'OPENING_POSITION',
      eventDate: '2026-01-02',
      accountId: rbPosAcc.id,
      assetId: eurAsset.id,
      linkCashAccount: false,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(10),
      grossAmountMinor: toMinorUnits(100, 'EUR'),
      currency: 'EUR',
      txFxRateMicros: toFxMicros(7.8)
    })
    const rbUnvaluedPlan = portfolio.simulateRebalance({
      groupScopeKey: rbGroup.id,
      mode: 'asset_class',
      fundingSource: 'portfolio_cash',
      strategy: 'incremental_buy_only',
      targetWeightsBps: { equity_global: 5000, cash: 5000 }
    })
    expect(rbUnvaluedPlan.valuationIncomplete).toBe(true)
    expect(rbUnvaluedPlan.unvaluedAssetSymbols).toContain('SX5E')
    expect(rbUnvaluedPlan.billReserveSafe).toBe(false)
    expect(rbUnvaluedPlan.orders.every((o) => o.action === 'HOLD')).toBe(true)

    // 5. R2 #25: Conditional freshness upsert — slower older quote/NAV & FX never overwrite newer!
    const fund25 = portfolio.upsertAsset({
      symbol: '110022',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达消费',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: rbPosAcc.id,
      groupId: rbGroup.id
    })
    portfolio.saveQuotesBatch([
      {
        assetId: fund25.id,
        officialPriceScaled: toScaledPrice(1.5),
        prevCloseScaled: toScaledPrice(1.4),
        changeBps: 714,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-01-15T15:00:00Z',
        fetchedAt: '2026-01-15T16:00:00Z',
        navDate: '2026-01-15',
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Older NAV arrives later
    portfolio.saveQuotesBatch([
      {
        assetId: fund25.id,
        officialPriceScaled: toScaledPrice(1.2),
        prevCloseScaled: toScaledPrice(1.1),
        changeBps: 909,
        currency: 'CNY',
        priceUnit: 'unit_nav',
        quoteAt: '2026-01-14T15:00:00Z',
        fetchedAt: '2026-01-15T16:05:00Z',
        navDate: '2026-01-14',
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    const keptQuote = portfolio.getQuotesCache().find((q) => q.assetId === fund25.id)!
    expect(keptQuote.officialPriceScaled).toBe(toScaledPrice(1.5))
    expect(keptQuote.navDate).toBe('2026-01-15')

    // Older USD/CNY FX arrives after 7.20 @ 12:00Z -> MUST preserve 7.20 in BOTH fx_rates and fx_history!
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.05),
          quoteAt: '2026-01-10T09:00:00Z',
          fetchedAt: '2026-01-10T12:05:00Z',
          source: 'stale_provider',
          manualOverrideMicros: null
        }
      ],
      '2026-01-10'
    )
    expect(portfolio.getFxRates().find((f) => f.pair === 'USD/CNY')!.rateMicros).toBe(toFxMicros(7.2))
    const histFxRow = engine.get<{ rate_micros: number }>(
      `SELECT rate_micros FROM fx_history WHERE pair = 'USD/CNY' AND rate_date = '2026-01-10'`
    )
    expect(histFxRow?.rate_micros).toBe(toFxMicros(7.2))

    // 6. R2 #27: CSV commit honors repayment resolution='skip', routes valid CALIBRATION rows, and rejects symbol-less CALIBRATION
    const csvSkipAndCal = portfolio.commitCsvImport({
      linkCashAccount: true,
      repaymentResolutions: {
        0: { resolution: 'skip', linkedPaymentId: null }
      },
      rows: [
        {
          rowIndex: 0,
          eventDate: '2026-01-14',
          eventType: 'REPAYMENT',
          symbol: '',
          accountId: calBank.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 5000,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY',
          institutionCode: 'CMB',
          externalAccountRef: 'A1',
          externalTxId: 'SKIP-REP-1',
          externalKey: 'CMB::A1::SKIP-REP-1',
          contentFingerprint: 'fp-skip-rep-1',
          note: 'Skipped unmatched bank repayment'
        },
        {
          rowIndex: 1,
          eventDate: '2026-01-14',
          eventType: 'CALIBRATION',
          symbol: 'FD-100',
          accountId: calBank.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 12300,
          feeMinor: 0,
          taxMinor: 0,
          currency: 'CNY',
          institutionCode: 'CMB',
          externalAccountRef: 'A1',
          externalTxId: 'CAL-FD-1',
          externalKey: 'CMB::A1::CAL-FD-1',
          contentFingerprint: 'fp-cal-fd-1',
          note: 'Bank wealth balance snapshot'
        }
      ]
    })
    expect(csvSkipAndCal).toEqual({ importedCount: 1, skippedCount: 1 })
    expect(portfolio.listPositions().find((p) => p.assetId === fd.id)!.marketValueMinor).toBe(12300)

    // Symbol-less CALIBRATION MUST be rejected cleanly with VALIDATION_ERROR
    try {
      portfolio.commitCsvImport({
        linkCashAccount: false,
        rows: [
          {
            rowIndex: 0,
            eventDate: '2026-01-14',
            eventType: 'CALIBRATION',
            symbol: '',
            accountId: calBank.id,
            quantityScaled: 0,
            unitPriceScaled: 0,
            grossAmountMinor: 10000,
            feeMinor: 0,
            taxMinor: 0,
            currency: 'CNY',
            institutionCode: 'CMB',
            externalAccountRef: 'A1',
            externalTxId: 'CAL-NO-SYM',
            externalKey: 'CMB::A1::CAL-NO-SYM',
            contentFingerprint: 'fp-cal-no-sym',
            note: null
          }
        ]
      })
      expect.unreachable('Expected VALIDATION_ERROR for symbol-less CALIBRATION CSV row')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('VALIDATION_ERROR')
    }
  })
})

describe('Gildstep v0.2 — Instruments, Forward Observations, Historical FX, Import Rules & Atomic Quick Check-in', () => {
  it('deduplicates cross-account instruments, records forward price_observations & fx_history, and enforces strict historical FX lookup', () => {
    const { engine, portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!

    const futu = portfolio.upsertAccount({
      name: '富途港股',
      institution: 'Futu',
      accountType: 'broker',
      defaultCurrency: 'HKD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const ibkr = portfolio.upsertAccount({
      name: '盈透港股',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'HKD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // Same security across 2 brokers with symbol variants '0700.HK' and '700' -> ONE shared instrument!
    const hkA = portfolio.upsertAsset({
      symbol: '0700.HK',
      market: 'HK',
      assetClass: 'equity_hk',
      name: '腾讯控股',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: futu.id,
      groupId: investGroup.id
    })
    const hkB = portfolio.upsertAsset({
      symbol: '700',
      market: 'HK',
      assetClass: 'equity_hk',
      name: '腾讯控股',
      currency: 'HKD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: ibkr.id,
      groupId: investGroup.id
    })

    expect(hkA.instrumentId).toBeTruthy()
    expect(hkA.instrumentId).toBe(hkB.instrumentId)
    const instruments = portfolio.listInstruments()
    expect(instruments).toHaveLength(1)
    expect(instruments[0].canonicalKey).toBe('HK:00700:HKD:share')

    // saveQuotesBatch + setManualQuoteOverride persist forward price_observations
    portfolio.saveQuotesBatch([
      {
        assetId: hkA.id,
        officialPriceScaled: toScaledPrice(410.5),
        prevCloseScaled: toScaledPrice(405),
        changeBps: 136,
        currency: 'HKD',
        priceUnit: 'share',
        quoteAt: '2026-01-10T08:00:00Z',
        fetchedAt: '2026-01-10T08:02:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    // Older observation for same tradeDate/priceType must NOT overwrite newer one;
    // a newer changed price advances firstAvailableAt (preventing look-ahead backdating),
    // while re-observing the same unchanged price preserves its earliest firstAvailableAt.
    portfolio.recordPriceObservation({
      instrumentId: hkA.instrumentId!,
      tradeDate: '2026-01-10',
      observedAt: '2026-01-10T07:00:00Z',
      firstAvailableAt: '2026-01-10T07:05:00Z',
      priceScaled: toScaledPrice(399),
      currency: 'HKD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'stale_feed'
    })
    portfolio.recordPriceObservation({
      instrumentId: hkA.instrumentId!,
      tradeDate: '2026-01-10',
      observedAt: '2026-01-10T08:30:00Z',
      firstAvailableAt: '2026-01-10T08:31:00Z',
      priceScaled: toScaledPrice(415),
      currency: 'HKD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'eastmoney'
    })
    portfolio.recordPriceObservation({
      instrumentId: hkA.instrumentId!,
      tradeDate: '2026-01-10',
      observedAt: '2026-01-10T08:45:00Z',
      firstAvailableAt: '2026-01-10T08:46:00Z',
      priceScaled: toScaledPrice(415),
      currency: 'HKD',
      priceUnit: 'share',
      priceType: 'spot',
      source: 'eastmoney'
    })
    portfolio.setManualQuoteOverride(hkA.id, toScaledPrice(420))

    const obs = portfolio.listPriceObservations({ instrumentId: hkA.instrumentId! })
    const spotObs = obs.find((o) => o.priceType === 'spot')!
    const manualObs = obs.find((o) => o.priceType === 'manual')!
    expect(spotObs.priceScaled).toBe(toScaledPrice(415))
    expect(spotObs.firstAvailableAt).toBe('2026-01-10T08:31:00Z')
    expect(manualObs.priceScaled).toBe(toScaledPrice(420))
    expect(manualObs.isManual).toBe(true)

    // saveFxBatch + setManualFxOverride populate fx_history with observed_at, first_available_at, is_manual
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.2),
          quoteAt: '2026-01-10T10:00:00Z',
          fetchedAt: '2026-01-10T10:01:00Z',
          source: 'eastmoney',
          manualOverrideMicros: null
        }
      ],
      '2026-01-10'
    )
    portfolio.setManualFxOverride('CNY/JPY', toFxMicros(20)) // inverse test: JPY/CNY = 1/20 = 0.05 (50_000 micros)

    const fxHistRow = engine.get<{
      observed_at: string | null
      first_available_at: string | null
      is_manual: number
    }>("SELECT observed_at, first_available_at, is_manual FROM fx_history WHERE pair = 'USD/CNY' AND rate_date = '2026-01-10'")
    expect(fxHistRow).toEqual({
      observed_at: '2026-01-10T10:00:00Z',
      first_available_at: '2026-01-10T10:01:00Z',
      is_manual: 0
    })

    // lookupHistoricalFxRate: base identity, direct <= eventDate, inverse BigInt reciprocal, and strict null when missing
    expect(portfolio.lookupHistoricalFxRate('CNY', '2025-01-01', 'CNY')).toEqual({
      rateMicros: 1_000_000,
      rateDate: '2025-01-01',
      source: 'base_currency'
    })
    expect(portfolio.lookupHistoricalFxRate('USD', '2026-01-12', 'CNY')).toEqual({
      rateMicros: toFxMicros(7.2),
      rateDate: '2026-01-10',
      source: 'eastmoney'
    })
    // Before 2026-01-10, USD/CNY has NO historical fx_history row -> MUST return null (never leak spot fx_rates!)
    expect(portfolio.lookupHistoricalFxRate('USD', '2026-01-09', 'CNY')).toBeNull()
    // Inverse pair lookup CNY/JPY = 20.0 -> JPY/CNY = 0.05 (50_000 micros)
    const invLookup = portfolio.lookupHistoricalFxRate('JPY', '2026-01-15', 'CNY')
    expect(invLookup?.rateMicros).toBe(50_000)
    expect(invLookup?.source).toBe('manual_override:inverse')
  })

  it('rejects historical foreign-currency CSV rows without historical FX (no spot leakage!), honors historical & explicit FX, and records rule/preset audit metadata', () => {
    const { engine, portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const usdAcc = portfolio.upsertAccount({
      name: 'IBKR USD',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // Put USD/CNY ONLY in spot fx_rates (today = 7.50) and a future fx_history row (2026-01-15 = 7.50)
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros(7.5),
          quoteAt: '2026-01-15T10:00:00Z',
          fetchedAt: '2026-01-15T10:00:00Z',
          source: 'spot_today',
          manualOverrideMicros: null
        }
      ],
      '2026-01-15'
    )

    // 1. Historical CSV deposit on 2025-11-01 without explicit FX or <= 2025-11-01 fx_history -> MUST throw MISSING_HISTORICAL_FX!
    expect(() =>
      portfolio.commitCsvImport({
        linkCashAccount: true,
        rows: [
          {
            rowIndex: 0,
            eventDate: '2025-11-01',
            eventType: 'DEPOSIT',
            symbol: '',
            accountId: usdAcc.id,
            quantityScaled: 0,
            unitPriceScaled: 0,
            grossAmountMinor: 100000, // $1,000.00
            feeMinor: 0,
            taxMinor: 0,
            currency: 'USD',
            institutionCode: 'IBKR',
            externalAccountRef: 'U1234',
            externalTxId: 'USD-MISSING-FX-1',
            externalKey: 'IBKR::U1234::USD-MISSING-FX-1',
            contentFingerprint: 'fp-usd-missing-fx-1',
            note: 'Historical USD deposit'
          }
        ]
      })
    ).toThrowError(
      expect.objectContaining({
        code: 'MISSING_HISTORICAL_FX'
      })
    )

    // Seed historical fx_history row for 2025-10-31 = 7.10 (distinct from spot 7.50!)
    engine.run(
      `INSERT INTO fx_history (pair, rate_date, rate_micros, source, observed_at, first_available_at, is_manual)
       VALUES ('USD/CNY', '2025-10-31', ?, 'ecb_hist', '2025-10-31T16:00:00Z', '2025-10-31T16:00:00Z', 0)`,
      toFxMicros(7.1)
    )

    // Create an import rule so we verify matched_rule_id / matched_rule_version / import_preset_id persistence
    const rule = portfolio.createImportRule({
      name: 'IBKR USD 入金规则',
      enabled: true,
      priority: 10,
      institutionFilter: 'IBKR',
      matchField: 'note',
      matchOperator: 'contains',
      pattern: 'USD',
      actionEventType: 'DEPOSIT',
      actionAccountId: usdAcc.id,
      actionFeeHandling: 'source_included',
      actionFeeBps: null,
      actionNoteAppend: null
    })

    // 2. Commit 2 rows: row 0 resolves historical 7.10 from fx_history, row 1 honors explicit rowOverrides 7.25
    const commitRes = portfolio.commitCsvImport({
      linkCashAccount: true,
      rowOverrides: [{ rowIndex: 1, txFxRateMicros: toFxMicros(7.25) }],
      rows: [
        {
          rowIndex: 0,
          eventDate: '2025-11-01',
          eventType: 'DEPOSIT',
          symbol: '',
          accountId: usdAcc.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 100000, // $1,000.00 * 7.10 = ¥7,100.00 (710000 minor)
          feeMinor: 0,
          taxMinor: 0,
          currency: 'USD',
          institutionCode: 'IBKR',
          externalAccountRef: 'U1234',
          externalTxId: 'USD-HIST-FX-1',
          externalKey: 'IBKR::U1234::USD-HIST-FX-1',
          contentFingerprint: 'fp-usd-hist-fx-1',
          note: 'Historical USD deposit',
          matchedRuleId: rule.id,
          matchedRuleVersion: rule.version,
          presetId: 'ibkr_activity'
        },
        {
          rowIndex: 1,
          eventDate: '2025-11-02',
          eventType: 'DEPOSIT',
          symbol: '',
          accountId: usdAcc.id,
          quantityScaled: 0,
          unitPriceScaled: 0,
          grossAmountMinor: 100000, // $1,000.00 * 7.25 = ¥7,250.00 (725000 minor)
          feeMinor: 0,
          taxMinor: 0,
          currency: 'USD',
          institutionCode: 'IBKR',
          externalAccountRef: 'U1234',
          externalTxId: 'USD-EXPLICIT-FX-2',
          externalKey: 'IBKR::U1234::USD-EXPLICIT-FX-2',
          contentFingerprint: 'fp-usd-explicit-fx-2',
          note: 'Explicit override USD deposit',
          presetId: 'ibkr_activity'
        }
      ]
    })
    expect(commitRes).toEqual({ importedCount: 2, skippedCount: 0 })

    const ceRows = engine.all<{
      external_tx_id: string
      tx_fx_rate_micros: number
      base_amount_minor: number
      matched_rule_id: string | null
      matched_rule_version: number | null
      import_preset_id: string | null
    }>(
      `SELECT le.external_tx_id, ce.tx_fx_rate_micros, ce.base_amount_minor,
              le.matched_rule_id, le.matched_rule_version, le.import_preset_id
       FROM cash_entries ce
       JOIN ledger_events le ON le.id = ce.event_id
       ORDER BY le.event_date ASC`
    )
    expect(ceRows).toEqual([
      {
        external_tx_id: 'USD-HIST-FX-1',
        tx_fx_rate_micros: toFxMicros(7.1),
        base_amount_minor: 710000,
        matched_rule_id: rule.id,
        matched_rule_version: 1,
        import_preset_id: 'ibkr_activity'
      },
      {
        external_tx_id: 'USD-EXPLICIT-FX-2',
        tx_fx_rate_micros: toFxMicros(7.25),
        base_amount_minor: 725000,
        matched_rule_id: null,
        matched_rule_version: null,
        import_preset_id: 'ibkr_activity'
      }
    ])
  })

  it('supports import_rules CRUD with priority ordering, version increment on update, and fee-bps validation', () => {
    const { portfolio } = makeTestEnv()
    const rLow = portfolio.createImportRule({
      name: '低优先级规则',
      enabled: true,
      priority: 50,
      matchField: 'note',
      matchOperator: 'contains',
      pattern: '利息',
      actionEventType: 'DIVIDEND'
    })
    const rHigh = portfolio.createImportRule({
      name: '高优先级规则',
      enabled: true,
      priority: 10,
      matchField: 'raw_type',
      matchOperator: 'starts_with',
      pattern: '自动还款',
      actionEventType: 'REPAYMENT'
    })

    expect(rLow.version).toBe(1)
    expect(rHigh.version).toBe(1)
    expect(portfolio.listImportRules().map((r) => r.id)).toEqual([rHigh.id, rLow.id])

    // Update increments version cleanly (1 -> 2 -> 3)
    const v2 = portfolio.updateImportRule({
      id: rLow.id,
      name: '利息与红利税规则',
      actionFeeHandling: 'rule_added_bps',
      actionFeeBps: 5
    })
    expect(v2.version).toBe(2)
    expect(v2.actionFeeHandling).toBe('rule_added_bps')
    expect(v2.actionFeeBps).toBe(5)

    const v3 = portfolio.updateImportRule({ id: rLow.id, enabled: false })
    expect(v3.version).toBe(3)
    expect(v3.enabled).toBe(false)

    // Invalid rule_added_bps without positive actionFeeBps rejected
    expect(() =>
      portfolio.createImportRule({
        name: '坏规则',
        matchField: 'any',
        matchOperator: 'contains',
        pattern: 'test',
        actionFeeHandling: 'rule_added_bps',
        actionFeeBps: 0
      })
    ).toThrowError(DbEngineError)

    expect(portfolio.deleteImportRule(rHigh.id)).toEqual({ deleted: true })
    expect(portfolio.deleteImportRule(rHigh.id)).toEqual({ deleted: false })
    expect(portfolio.listImportRules().map((r) => r.id)).toEqual([rLow.id])
  })

  it('executes commitQuickCheckinBatch atomically (full rollback when last item fails, idempotent replay, single frozen-cash deduction, deposit principal/interest separation, and card unbilled -> formal statement non-double-drop)', () => {
    const { engine, portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const nonInvestGroup = portfolio.listGroups().find((g) => g.scope === 'net_worth_only')!

    const bankAcc = portfolio.upsertAccount({
      name: '招行一卡通',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '招行信用卡',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: nonInvestGroup.id
    })
    const depositAsset = portfolio.upsertAsset({
      symbol: 'CMB-FD-01',
      market: 'NON_STANDARD',
      assetClass: 'fixed_income',
      name: '招行一年定存',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: true,
      accountId: bankAcc.id,
      groupId: investGroup.id
    })
    const card = obligations.upsertCard({
      accountId: cardAcc.id,
      cardName: '招行经典白',
      issuer: 'CMB',
      last4: '8821',
      creditLimitMinor: toMinorUnits(100000, 'CNY'),
      currency: 'CNY',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 25,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: bankAcc.id,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })

    // Seed initial bank cash ¥1,000 (100_000 minor) and fixed deposit principal ¥1,000 (100_000 minor)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: 100000,
      currency: 'CNY'
    })
    portfolio.recordCalibration({
      assetId: depositAsset.id,
      observedDate: '2026-01-01',
      entryKind: 'CONTRIBUTION',
      observedBalanceMinor: 100000,
      principalCostMinor: 100000,
      linkedCashAccountId: null,
      note: '定存起息'
    })

    const draft0 = portfolio.getQuickCheckinDraft('2026-01-15')
    expect(draft0.cashItems.some((c) => c.accountId === bankAcc.id)).toBe(true)
    expect(draft0.calibrationItems.some((a) => a.assetId === depositAsset.id)).toBe(true)
    expect(draft0.cardItems).toEqual([]) // v1.3.0+: credit cards are completely removed from Quick Check-in

    const countRows = () => ({
      events: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM ledger_events')!.c,
      checkpoints: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM cash_checkpoints')!.c,
      calibrations: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM calibration_entries')!.c,
      statements: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM credit_card_statements')!.c,
      batches: engine.get<{ c: number }>('SELECT COUNT(*) AS c FROM checkin_batches')!.c
    })
    const countsBefore = countRows()

    // 1A. Submitting non-empty credit card updates in v1.3.0 MUST fail VALIDATION_ERROR & roll back cash update too!
    expect(() =>
      portfolio.commitQuickCheckinBatch({
        idempotencyKey: 'checkin-fail-removed-card',
        asOfDate: '2026-01-15',
        expectedGeneration: draft0.baseGeneration,
        takeSnapshotAfter: false,
        cashUpdates: [
          {
            accountId: bankAcc.id,
            currency: 'CNY',
            observedTotalMinor: 150000,
            frozenBalanceMinor: 10000,
            expectedPriorTotalMinor: 100000,
            expectedPriorFrozenMinor: 0,
            unchanged: false
          }
        ],
        calibrationUpdates: [],
        cardUpdates: [
          {
            cardId: card.id,
            cycleKey: '2026-01',
            unbilledAmountMinor: 30000,
            unbilledIncludesPrepayment: false,
            expectedPriorUnbilledMinor: 0,
            unchanged: false
          }
        ]
      })
    ).toThrowError(DbEngineError)
    expect(countRows()).toEqual(countsBefore)

    // 1B. Atomic rollback when LAST item fails mid-transaction (non-existent linkedCashAccountId on calibration!)
    expect(() =>
      portfolio.commitQuickCheckinBatch({
        idempotencyKey: 'checkin-fail-mid-tx',
        asOfDate: '2026-01-15',
        expectedGeneration: draft0.baseGeneration,
        takeSnapshotAfter: false,
        cashUpdates: [
          {
            accountId: bankAcc.id,
            currency: 'CNY',
            observedTotalMinor: 120000,
            frozenBalanceMinor: 0,
            expectedPriorTotalMinor: 100000,
            expectedPriorFrozenMinor: 0,
            unchanged: false
          }
        ],
        calibrationUpdates: [
          {
            assetId: depositAsset.id,
            observedBalanceMinor: 0,
            principalDeltaMinor: -100000,
            maturedInterestMinor: 2650,
            linkedCashAccountId: 'acc-does-not-exist', // Throws inside transaction AFTER cash checkpoint!
            expectedPriorBalanceMinor: 100000,
            unchanged: false
          }
        ],
        cardUpdates: []
      })
    ).toThrowError(DbEngineError)
    expect(countRows()).toEqual(countsBefore)

    // 2. Deposit maturity (principal -100_000 + matured interest +2_650 -> linked bank cash +102_650) + Snapshot
    //    First verify deposit principal vs interest separation cleanly (keeping cash unchanged in this batch so we can assert bank delta = +102_650!)
    const maturityBatch = portfolio.commitQuickCheckinBatch({
      idempotencyKey: 'checkin-2026-01-maturity',
      asOfDate: '2026-01-15',
      expectedGeneration: draft0.baseGeneration,
      takeSnapshotAfter: true,
      cashUpdates: [],
      calibrationUpdates: [
        {
          assetId: depositAsset.id,
          observedBalanceMinor: 0,
          principalDeltaMinor: -100000,
          maturedInterestMinor: 2650,
          linkedCashAccountId: bankAcc.id,
          expectedPriorBalanceMinor: 100000,
          unchanged: false,
          note: '定存到期本息回款'
        }
      ],
      cardUpdates: []
    })
    expect(maturityBatch.idempotentReplay).toBe(false)
    expect(maturityBatch.calibrationUpdatedCount).toBe(1)
    expect(maturityBatch.cardUpdatedCount).toBe(0)
    expect(maturityBatch.snapshotTaken).toBe(true)

    // Bank cash received exact principal (100_000) + matured interest (2_650) = 202_650!
    expect(portfolio.listCashBalances().find((c) => c.accountId === bankAcc.id)?.totalMinor).toBe(202650)
    // Deposit balance & principal are now 0
    const depPos = portfolio.listPositions().find((p) => p.assetId === depositAsset.id)!
    expect(depPos.marketValueMinor).toBe(0)
    expect(depPos.costBasisMinor).toBe(0)

    // 3. Idempotent replay with SAME idempotencyKey -> returns cached result with idempotentReplay: true, ZERO duplicate writes!
    const countsAfterMaturity = countRows()
    const replay = portfolio.commitQuickCheckinBatch({
      idempotencyKey: 'checkin-2026-01-maturity',
      asOfDate: '2026-01-15',
      expectedGeneration: 999, // even with a different expectedGeneration, idempotency cache short-circuits cleanly
      takeSnapshotAfter: true,
      cashUpdates: [],
      calibrationUpdates: [],
      cardUpdates: []
    })
    expect(replay.idempotentReplay).toBe(true)
    expect(replay.batchId).toBe(maturityBatch.batchId)
    expect(replay.ledgerGeneration).toBe(maturityBatch.ledgerGeneration)
    expect(countRows()).toEqual(countsAfterMaturity)

    // 4. Frozen cash single-deduction: observedTotal = 100_000, frozen = 20_000 -> total=100_000, frozen=20_000, available=80_000 (NEVER 60_000!)
    const draft1 = portfolio.getQuickCheckinDraft('2026-01-15')
    portfolio.commitQuickCheckinBatch({
      idempotencyKey: 'checkin-2026-01-frozen-cash',
      asOfDate: '2026-01-15',
      expectedGeneration: draft1.baseGeneration,
      takeSnapshotAfter: false,
      cashUpdates: [
        {
          accountId: bankAcc.id,
          currency: 'CNY',
          observedTotalMinor: 100000,
          frozenBalanceMinor: 20000,
          expectedPriorTotalMinor: 202650,
          expectedPriorFrozenMinor: 0,
          unchanged: false
        }
      ],
      calibrationUpdates: [],
      cardUpdates: []
    })
    const bankAfterFrozen = portfolio.listCashBalances().find((c) => c.accountId === bankAcc.id)!
    expect(bankAfterFrozen.totalMinor).toBe(100000)
    expect(bankAfterFrozen.frozenMinor).toBe(20000)
    expect(bankAfterFrozen.availableMinor).toBe(80000)

    // 5. Legacy credit card statements remain isolated from live net worth (always 0 creditCardDebtBaseMinor!)
    const formalStmt = obligations.upsertStatement({
      cardId: card.id,
      cycleKey: '2026-01',
      statementDate: '2026-01-16',
      dueDate: '2026-02-05',
      currency: 'CNY',
      linkedCashAccountIdSnapshot: bankAcc.id,
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 30000
    })
    expect(formalStmt.status).toBe('billed')
    expect(formalStmt.unbilledAmountMinor).toBe(0)

    const overviewAfterStatement = portfolio.getOverview({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-16'
    })
    expect(overviewAfterStatement.creditCardDebtBaseMinor).toBe(0)
    expect(overviewAfterStatement.netWorthBaseMinor).toBe(100000)
  })

  it('v0.3 Analytics Repository: benchmarks CRUD/blends, Buy-and-Hold shadow across sold-out securities, Carino contributions reconciliation, Sankey conservation & X-Ray, and Asset Review Drawer', () => {
    const { portfolio, settingsAlerts } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const netWorthGroup = portfolio.listGroups().find((g) => g.scope === 'net_worth_only')!

    // 1. Built-in benchmarks seeded + custom blend validation + deletion guard
    const builtins = portfolio.listBenchmarks()
    expect(builtins).toHaveLength(10)
    expect(builtins.map((b) => b.id)).toContain('bm-csi300')
    expect(builtins.map((b) => b.id)).toContain('bm-cpi-cn')

    // Reject invalid weights sum (!= 10000)
    expect(() =>
      portfolio.createBlendBenchmark({
        name: 'Bad Sum Blend',
        currency: 'CNY',
        components: [
          { benchmarkId: 'bm-csi300', weightBps: 5000 },
          { benchmarkId: 'bm-gold-cn', weightBps: 4000 }
        ],
        rebalanceFreq: 'monthly'
      })
    ).toThrow(/10000/)

    // Reject duplicate component IDs
    expect(() =>
      portfolio.createBlendBenchmark({
        name: 'Dup Component Blend',
        currency: 'CNY',
        components: [
          { benchmarkId: 'bm-csi300', weightBps: 5000 },
          { benchmarkId: 'bm-csi300', weightBps: 5000 }
        ],
        rebalanceFreq: 'none'
      })
    ).toThrow(/Duplicate/)

    // Create valid 60/40 custom blend
    const blend = portfolio.createBlendBenchmark({
      name: '股金平衡 60/40',
      currency: 'CNY',
      components: [
        { benchmarkId: 'bm-csi300', weightBps: 6000 },
        { benchmarkId: 'bm-gold-cn', weightBps: 4000 }
      ],
      rebalanceFreq: 'monthly'
    })
    expect(blend.kind).toBe('custom_blend')
    expect(blend.isBuiltin).toBe(false)

    // Reject nested blend referencing another blend
    expect(() =>
      portfolio.createBlendBenchmark({
        name: 'Nested Blend',
        currency: 'CNY',
        components: [
          { benchmarkId: blend.id, weightBps: 5000 },
          { benchmarkId: 'bm-csi300', weightBps: 5000 }
        ],
        rebalanceFreq: 'none'
      })
    ).toThrow(/another blend/)

    // Reject deleting built-in benchmark
    try {
      portfolio.deleteBenchmark('bm-csi300')
      expect.unreachable('Expected CONFLICT deleting built-in benchmark')
    } catch (err) {
      expect(err).toBeInstanceOf(DbEngineError)
      expect((err as DbEngineError).code).toBe('CONFLICT')
    }

    // Import benchmark points (new insert + update)
    const imp1 = portfolio.importBenchmarkPoints({
      benchmarkId: 'bm-csi300',
      points: [
        { pointDate: '2026-01-01', valueScaled: 4_000_000_000 },
        { pointDate: '2026-01-02', valueScaled: 4_080_000_000 },
        { pointDate: '2026-01-03', valueScaled: 4_200_000_000 }
      ]
    })
    expect(imp1).toEqual({ benchmarkId: 'bm-csi300', importedCount: 3, updatedCount: 0 })

    const imp2 = portfolio.importBenchmarkPoints({
      benchmarkId: 'bm-gold-cn',
      points: [
        { pointDate: '2026-01-01', valueScaled: 600_000_000 },
        { pointDate: '2026-01-02', valueScaled: 606_000_000 },
        { pointDate: '2026-01-03', valueScaled: 612_000_000 }
      ]
    })
    expect(imp2.importedCount).toBe(3)

    // 2. Build realistic 3-day portfolio where Stock A is SOLD OUT on Day 2 while continuing to rise on Day 3!
    const broker = portfolio.upsertAccount({
      name: '华泰证券',
      institution: '华泰证券',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const stockA = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: broker.id,
      groupId: investGroup.id
    })
    const liabAcc = portfolio.upsertAccount({
      name: '负债登记户',
      institution: '个人',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: netWorthGroup.id
    })
    const liabAsset = portfolio.upsertAsset({
      symbol: 'LOAN-1',
      market: 'NON_STANDARD',
      assetClass: 'liability',
      name: '消费分期负债',
      currency: 'CNY',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      includeInInvestment: false,
      accountId: liabAcc.id,
      groupId: netWorthGroup.id
    })
    portfolio.recordCalibration({
      assetId: liabAsset.id,
      entryKind: 'VALUATION',
      observedDate: '2026-01-01',
      observedBalanceMinor: toMinorUnits(2000, 'CNY'),
      principalCostMinor: toMinorUnits(2000, 'CNY')
    })

    // Day 1: Deposit ¥10,000, buy 100 shares @ ¥100 (fee ¥10 -> cash becomes -10 -> deposit ¥10,010 first)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: broker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10010, 'CNY'),
      currency: 'CNY'
    })
    const buyA = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: broker.id,
      assetId: stockA.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      feeMinor: toMinorUnits(10, 'CNY'),
      currency: 'CNY'
    })
    settingsAlerts.upsertJournal({
      eventId: buyA.event.id,
      thesis: '低估值左侧建仓龙头消费',
      strategyTag: '核心成长',
      emotionTag: '冷静',
      targetPriceScaled: toScaledPrice(130),
      stopLossPriceScaled: toScaledPrice(85)
    })

    // Add a mistaken buy and immediately reverse it -> MUST NOT appear in AssetReviewDrawer!
    const mistakenBuy = portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-01',
      accountId: broker.id,
      assetId: stockA.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(1000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.reverseEvent(mistakenBuy.event.id, '录入重复')

    // Record 3 days of forward price_observations for stockA: Day 1 = ¥100, Day 2 = ¥110, Day 3 = ¥120
    portfolio.recordPriceObservation({
      instrumentId: stockA.instrumentId!,
      tradeDate: '2026-01-01',
      observedAt: '2026-01-01T15:00:00Z',
      priceScaled: toScaledPrice(100),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'eastmoney'
    })
    portfolio.recordPriceObservation({
      instrumentId: stockA.instrumentId!,
      tradeDate: '2026-01-02',
      observedAt: '2026-01-02T15:00:00Z',
      priceScaled: toScaledPrice(110),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'eastmoney'
    })
    portfolio.recordPriceObservation({
      instrumentId: stockA.instrumentId!,
      tradeDate: '2026-01-03',
      observedAt: '2026-01-03T15:00:00Z',
      priceScaled: toScaledPrice(120),
      currency: 'CNY',
      priceUnit: 'share',
      priceType: 'close',
      source: 'eastmoney'
    })

    // Snapshot Day 1 (@ ¥100 -> totalAssets = ¥10,000)
    portfolio.saveQuotesBatch([
      {
        assetId: stockA.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 0,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-01T15:00:00Z',
        fetchedAt: '2026-01-01T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordDailySnapshot('2026-01-01')

    // Day 2: Sell ALL 100 shares @ ¥110 (real portfolio goes 100% cash ¥11,000), plus standalone wire fee ¥100
    portfolio.recordTrade({
      eventType: 'SELL',
      eventDate: '2026-01-02',
      accountId: broker.id,
      assetId: stockA.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(110),
      grossAmountMinor: toMinorUnits(11000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'FEE',
      eventDate: '2026-01-02',
      accountId: broker.id,
      assetId: null,
      cashAccountId: broker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      currency: 'CNY',
      note: '账户托管费'
    })
    portfolio.saveQuotesBatch([
      {
        assetId: stockA.id,
        officialPriceScaled: toScaledPrice(110),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 1000,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-02T15:00:00Z',
        fetchedAt: '2026-01-02T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordDailySnapshot('2026-01-02')

    // Day 3: Real portfolio stays in cash ¥10,900 (+9.00% total TWR), while stockA rises to ¥120 (+20.00% shadow!)
    portfolio.saveQuotesBatch([
      {
        assetId: stockA.id,
        officialPriceScaled: toScaledPrice(120),
        prevCloseScaled: toScaledPrice(110),
        changeBps: 909,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-03T15:00:00Z',
        fetchedAt: '2026-01-03T15:00:00Z',
        navDate: null,
        source: 'eastmoney',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.recordDailySnapshot('2026-01-03')

    // 3. Benchmark comparison (direct + custom blend)
    const csiComp = portfolio.getBenchmarkComparison({
      benchmarkId: 'bm-csi300',
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(csiComp.status).toBe('ok')
    expect(csiComp.commonStartDate).toBe('2026-01-01')
    expect(csiComp.portfolioTotalReturn).toBeCloseTo(0.09, 4)
    expect(csiComp.benchmarkTotalReturn).toBeCloseTo(0.05, 4)
    expect(csiComp.alpha).toBeCloseTo(0.04, 4)

    const blendComp = portfolio.getBenchmarkComparison({
      benchmarkId: blend.id,
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(blendComp.status).toBe('ok')
    expect(blendComp.points).toHaveLength(3)

    // 4. Buy-and-Hold Shadow continues valuing sold-out stockA on Day 3 via price_observations!
    const bh = portfolio.getBuyAndHoldComparison({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(bh.status).toBe('ok')
    expect(bh.frozenHoldingsCount).toBe(1)
    expect(bh.actualTotalReturn).toBeCloseTo(0.09, 4)
    expect(bh.shadowTotalReturn).toBeCloseTo(0.2, 4)
    expect(bh.timingAlpha).toBeCloseTo(-0.11, 4)

    // 5. Heatmap & Risk
    const hr = portfolio.getHeatmapAndRisk({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(hr.heatmap.years).toEqual([2026])
    expect(hr.risk.riskMetricsEligible).toBe(false)
    expect(hr.underwater.points).toHaveLength(3)

    // 6. Holding Contributions reconcile strictly to TWR & include closed holding + standalone fee!
    const contrib = portfolio.getHoldingContributions({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY
    })
    expect(contrib.status).toBe('ok')
    expect(contrib.totalTwrBps).toBe(900)
    expect(contrib.sumContributionBps).toBe(contrib.totalTwrBps)
    expect(contrib.reconciliationDeltaBps).toBe(0)
    const closedStockItem = contrib.items.find((it) => it.assetId === stockA.id)
    expect(closedStockItem?.isClosed).toBe(true)
    expect(closedStockItem?.contributionBps).toBe(1000)
    const feeItem = contrib.items.find((it) => it.kind === 'standalone_fee')
    expect(feeItem?.contributionBps).toBe(-100)

    // 7. Sankey & X-Ray: exact asset conservation, isolated liabilities, zero double-count fee drag
    const sx = portfolio.getSankeyAndXray({
      scope: 'net_worth',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-03'
    })
    const col0Sum = sx.sankey.nodes
      .filter((n) => n.column === 0)
      .reduce((acc, n) => acc + n.valueBaseMinor, 0)
    const col1Sum = sx.sankey.nodes
      .filter((n) => n.column === 1)
      .reduce((acc, n) => acc + n.valueBaseMinor, 0)
    const linksSum = sx.sankey.links.reduce((acc, l) => acc + l.valueBaseMinor, 0)
    expect(col0Sum).toBe(sx.sankey.totalAssetsBaseMinor)
    expect(col1Sum).toBe(sx.sankey.totalAssetsBaseMinor)
    expect(linksSum).toBe(sx.sankey.totalAssetsBaseMinor)
    expect(sx.sankey.totalLiabilitiesBaseMinor).toBe(toMinorUnits(2000, 'CNY'))
    expect(sx.xrayChecks).toHaveLength(6)
    // Capitalized buy fee (¥10) tracked separately, standalone fee (¥100) -> total explicit = ¥110 (NEVER ¥120!)
    expect(sx.feeDrag.totalCommissionMinor).toBe(toMinorUnits(10, 'CNY'))
    expect(sx.feeDrag.totalCapitalizedFeeMinor).toBe(toMinorUnits(10, 'CNY'))
    expect(sx.feeDrag.totalStandaloneFeeMinor).toBe(toMinorUnits(100, 'CNY'))
    expect(sx.feeDrag.totalExplicitFrictionMinor).toBe(toMinorUnits(110, 'CNY'))

    // 8. Asset Review Drawer excludes reversed trade, joins journal, and detects missing price dates
    const drawer = portfolio.getAssetReviewDrawer({ assetId: stockA.id })
    expect(drawer.priceSeries).toHaveLength(3)
    expect(drawer.tradeMarkers).toHaveLength(2) // BUY + SELL (mistaken reversed BUY excluded!)
    expect(drawer.tradeMarkers[0].eventType).toBe('BUY')
    expect(drawer.tradeMarkers[0].journal?.thesis).toBe('低估值左侧建仓龙头消费')
    expect(drawer.tradeMarkers[1].eventType).toBe('SELL')
    expect(drawer.missingPriceDates).toEqual([])

    // Deleting custom blend succeeds cleanly
    expect(portfolio.deleteBenchmark(blend.id)).toEqual({ deleted: true })
  })

  it('v0.3 Real Multi-Asset Analytics: all 6 analytics methods produce rich, consistent results on seeded real ledger', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-real-analytics-'))
    const realDbPath = path.join(tmpDir, 'gildstep.db')
    let demoEng: SqliteEngine | null = null
    try {
      const seeded = seedTestRealLedger(realDbPath)
      demoEng = new SqliteEngine(realDbPath)
      const demoPortfolio = new PortfolioRepository(demoEng, {
        writeGate: new WriteGate(),
        nowProvider: () => new Date('2026-12-11T10:00:00Z')
      })

      expect(demoPortfolio.listBenchmarks()).toHaveLength(12)

      const csi = demoPortfolio.getBenchmarkComparison({
        benchmarkId: 'bm-csi300',
        scope: 'investment',
        groupScopeKey: ALL_GROUP_SCOPE_KEY
      })
      expect(csi.status).toBe('ok')
      expect(csi.points.length).toBe(30)

      const cpi = demoPortfolio.getBenchmarkComparison({
        benchmarkId: 'bm-cpi-cn',
        scope: 'investment',
        groupScopeKey: ALL_GROUP_SCOPE_KEY
      })
      expect(cpi.status).toBe('ok')

      const bh = demoPortfolio.getBuyAndHoldComparison({
        scope: 'investment',
        groupScopeKey: ALL_GROUP_SCOPE_KEY
      })
      expect(bh.status).toBe('ok')
      expect(bh.points.length).toBe(30)

      const hr = demoPortfolio.getHeatmapAndRisk({
        scope: 'investment',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        asOfDate: '2026-12-11'
      })
      expect(hr.underwater.points.length).toBe(30)
      expect(hr.risk.riskMetricsEligible).toBe(false)

      const contrib = demoPortfolio.getHoldingContributions({
        scope: 'investment',
        groupScopeKey: ALL_GROUP_SCOPE_KEY
      })
      expect(contrib.status).toBe('ok')
      expect(contrib.reconciliationDeltaBps).toBe(0)
      expect(contrib.sumContributionBps).toBe(contrib.totalTwrBps)

      // Legacy credit cards in fixture are excluded from Sankey liabilities; add a non-card mortgage liability to verify non-card liability rollup
      const sxLegacyOnly = demoPortfolio.getSankeyAndXray({
        scope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        asOfDate: '2026-12-11'
      })
      expect(sxLegacyOnly.sankey.totalLiabilitiesBaseMinor).toBe(0)
      const nwGroup =
        demoPortfolio.listGroups().find((g) => g.scope === 'net_worth_only') ??
        demoPortfolio.listGroups()[0]
      const mortgageAsset = demoPortfolio.upsertAsset({
        symbol: 'MORTGAGE-01',
        market: 'NON_STANDARD',
        assetClass: 'liability',
        name: 'Primary Mortgage',
        currency: 'CNY',
        priceUnit: 'fiat',
        quoteMode: 'manual',
        trackingMode: 'calibration',
        includeInInvestment: false,
        accountId: seeded.bankAccountId,
        groupId: nwGroup.id
      })
      demoPortfolio.recordCalibration({
        assetId: mortgageAsset.id,
        entryKind: 'CONTRIBUTION',
        observedDate: '2026-12-01',
        observedBalanceMinor: toMinorUnits(500_000, 'CNY'),
        principalCostMinor: toMinorUnits(500_000, 'CNY')
      })

      const sx = demoPortfolio.getSankeyAndXray({
        scope: 'net_worth',
        groupScopeKey: ALL_GROUP_SCOPE_KEY,
        asOfDate: '2026-12-11'
      })
      expect(sx.sankey.totalAssetsBaseMinor).toBeGreaterThan(0)
      expect(sx.sankey.totalLiabilitiesBaseMinor).toBe(toMinorUnits(500_000, 'CNY'))
      expect(sx.xrayChecks).toHaveLength(6)

      const drawer = demoPortfolio.getAssetReviewDrawer({ assetId: seeded.hs300AssetId })
      expect(drawer.priceSeries.length).toBe(35)
      expect(drawer.tradeMarkers.length).toBeGreaterThanOrEqual(2)
      expect(drawer.tradeMarkers.some((m) => m.journal !== null)).toBe(true)
    } finally {
      demoEng?.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('v0.4 Income Calendar & 3-way reconciliation: gross 100 - tax 10 + refund 2 = net 92, plus announcements never alter cashMetrics/investableCash', () => {
    const { portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: '港美券商账户',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const stock = portfolio.upsertAsset({
      symbol: '600519',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2025-10-01',
      accountId: acc.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2025-10-02',
      accountId: acc.id,
      assetId: stock.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(10000, 'CNY'),
      currency: 'CNY'
    })

    // Record DIVIDEND: gross 100.00, tax 10.00 -> initial net 90.00
    const divEvt = portfolio.recordTrade({
      eventType: 'DIVIDEND',
      eventDate: '2025-12-10',
      accountId: acc.id,
      assetId: stock.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100, 'CNY'),
      taxMinor: toMinorUnits(10, 'CNY'),
      currency: 'CNY',
      note: '年度现金分红'
    })

    // Record DIVIDEND_TAX_ADJUSTMENT refund of +2.00 -> 100 - 10 + 2 = 92.00!
    const adjEvt = portfolio.recordDividendTaxAdjustment({
      originalDividendEventId: divEvt.event.id,
      eventDate: '2025-12-20',
      adjustmentKind: 'refund',
      amountMinor: toMinorUnits(2, 'CNY'),
      currency: 'CNY',
      txFxRateMicros: 1_000_000,
      linkedCashAccountId: acc.id,
      note: '股息红利税退税'
    })
    expect(adjEvt.event.eventType).toBe('DIVIDEND_TAX_ADJUSTMENT')
    expect(adjEvt.event.relatedEventId).toBe(divEvt.event.id)

    // Cash reconciliation: 10,000 - 10,000 + 90 + 2 = 92.00 (9200 minor)
    const cashAfter = portfolio.listCashBalances({ asOfDate: '2026-01-15' })
    expect(cashAfter[0].totalMinor).toBe(9200)

    const metricsBeforeAnn = obligations.getCashMetrics('2026-01-15')

    // Create upcoming announcement (gross 500.00) -> MUST NOT alter cashMetrics or investableCash!
    const ann = portfolio.createIncomeAnnouncement({
      assetId: stock.id,
      kind: 'dividend',
      exDate: '2026-03-10',
      payDate: '2026-03-20',
      estimatedTotalGrossMinor: toMinorUnits(500, 'CNY'),
      currency: 'CNY',
      note: '已公告分红预案'
    })

    const metricsAfterAnn = obligations.getCashMetrics('2026-01-15')
    expect(metricsAfterAnn.totalMandatoryReservedBaseMinor).toBe(
      metricsBeforeAnn.totalMandatoryReservedBaseMinor
    )
    expect(metricsAfterAnn.familyRealInvestableBaseMinor).toBe(
      metricsBeforeAnn.familyRealInvestableBaseMinor
    )

    const cal = portfolio.getIncomeCalendar({ asOfDate: '2026-01-15' })
    // 3-way reconciliation: received 12m net = 9200 (100 - 10 + 2), net tax = 800 (10 - 2)
    expect(cal.totalReceived12mBaseMinor).toBe(9200)
    expect(cal.totalTax12mBaseMinor).toBe(800)
    expect(cal.entries.some((e) => e.status === 'announced' && e.grossMinor === 50000)).toBe(true)
    expect(cal.entries.some((e) => e.kind === 'tax_adjustment' && e.netMinor === 200)).toBe(true)

    expect(portfolio.deleteIncomeAnnouncement(ann.id)).toEqual({ deleted: true })
    expect(portfolio.deleteIncomeAnnouncement(ann.id)).toEqual({ deleted: false })
  })

  it('v0.4 Multi-Dimensional Taxonomy: split conservationDeltaMinor === 0, parent rollup, free-tag overlap, and bill-reserved rebalance protection', () => {
    const { portfolio, obligations } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const familyGroup = portfolio.listGroups().find((g) => g.scope === 'net_worth_only')!

    const bankAcc = portfolio.upsertAccount({
      name: '招行主账户',
      institution: 'CMB',
      accountType: 'bank',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })
    const cardAcc = portfolio.upsertAccount({
      name: '招行信用卡',
      institution: 'CMB',
      accountType: 'other',
      defaultCurrency: 'CNY',
      isLiquidCash: false,
      includeInInvestment: false,
      groupId: familyGroup.id
    })
    const etf = portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '跨境混合ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true,
      accountId: bankAcc.id,
      groupId: investGroup.id
    })
    const bond = portfolio.upsertAsset({
      symbol: '511010',
      market: 'CN_ETF',
      assetClass: 'fixed_income',
      name: '国债ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(10),
      allowFractional: false,
      includeInInvestment: true,
      accountId: bankAcc.id,
      groupId: investGroup.id
    })

    // Seed cash ¥120,000 -> buy ¥100,001 ETF (odd cent to stress largest-remainder!) + ¥10,000 bond -> ¥9,999 cash left
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: bankAcc.id,
      linkCashAccount: true,
      grossAmountMinor: 12_000_000,
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: bankAcc.id,
      assetId: etf.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice('100.001'),
      grossAmountMinor: 10_000_100,
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-02',
      accountId: bankAcc.id,
      assetId: bond.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(100),
      unitPriceScaled: toScaledPrice('100'),
      grossAmountMinor: 1_000_000,
      currency: 'CNY'
    })
    portfolio.saveQuotesBatch([
      {
        assetId: etf.id,
        officialPriceScaled: toScaledPrice('100.001'),
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T10:00:00Z',
        fetchedAt: '2026-01-15T10:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: bond.id,
        officialPriceScaled: toScaledPrice('100'),
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T10:00:00Z',
        fetchedAt: '2026-01-15T10:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Custom dimension & nodes + builtin split
    const overview = portfolio.listTaxonomy()
    expect(overview.dimensions.length).toBe(4)

    const customDim = portfolio.createTaxonomyDimension({
      code: 'custom_risk',
      name: '风险分层',
      kind: 'allocation'
    })
    const lowNode = portfolio.createTaxonomyNode({
      dimensionId: customDim.id,
      code: 'low',
      name: '低波动',
      color: '#10B981'
    })
    const highNode = portfolio.createTaxonomyNode({
      dimensionId: customDim.id,
      code: 'high',
      name: '高弹性',
      color: '#EF4444'
    })

    // 60% / 40% split on region (both children of node-reg-cn-group!)
    portfolio.setAssetTaxonomyAssignments({
      assetId: etf.id,
      dimensionId: 'dim-region',
      assignments: [
        { nodeId: 'node-reg-cn', weightBps: 6000 },
        { nodeId: 'node-reg-hk', weightBps: 4000 }
      ]
    })
    portfolio.setAssetTaxonomyAssignments({
      assetId: bond.id,
      dimensionId: 'dim-region',
      assignments: [{ nodeId: 'node-reg-cn', weightBps: 10000 }]
    })

    // Free-tag overlap permitted (2 tags = 200% weight!)
    const tagSaved = portfolio.setAssetTaxonomyAssignments({
      assetId: etf.id,
      dimensionId: 'dim-strategy',
      assignments: [
        { nodeId: 'node-str-core', weightBps: 10000 },
        { nodeId: 'node-str-dca', weightBps: 10000 }
      ]
    })
    expect(tagSaved).toHaveLength(2)

    const regionBreak = portfolio.getTaxonomyBreakdown({
      dimensionId: 'dim-region',
      asOfDate: '2026-01-15'
    })
    expect(regionBreak.conservationDeltaMinor).toBe(0)
    const cnGroupNode = regionBreak.nodes.find((n) => n.nodeId === 'node-reg-cn-group')!
    const cnNode = regionBreak.nodes.find((n) => n.nodeId === 'node-reg-cn')!
    const hkNode = regionBreak.nodes.find((n) => n.nodeId === 'node-reg-hk')!
    expect(cnGroupNode.valueBaseMinor).toBe(cnNode.valueBaseMinor + hkNode.valueBaseMinor)

    // Assign customDim and create a ¥8,000 credit card statement due within 10 days -> only ¥1,999 deployable!
    portfolio.setAssetTaxonomyAssignments({
      assetId: etf.id,
      dimensionId: customDim.id,
      assignments: [{ nodeId: highNode.id, weightBps: 10000 }]
    })
    portfolio.setAssetTaxonomyAssignments({
      assetId: bond.id,
      dimensionId: customDim.id,
      assignments: [{ nodeId: lowNode.id, weightBps: 10000 }]
    })
    obligations.upsertRecurringObligation({
      name: '月度固定支出预留',
      kind: 'other_mandatory',
      linkedCashAccountId: bankAcc.id,
      amountMinor: 800_000, // ¥8,000 mandatory reserve!
      currency: 'CNY',
      dayOfMonth: 25,
      repayMode: 'manual',
      remindDays: [3, 1, 0],
      remindTimeHhmm: '09:00'
    })
    obligations.ensureMonthlyInstances('2026-01-15', 0)
    expect(cardAcc.id).toBeTruthy()

    const reb = portfolio.simulateTaxonomyRebalance({
      dimensionId: customDim.id,
      targetWeightsBps: { [lowNode.id]: 5000, [highNode.id]: 5000 },
      fundingMode: 'portfolio_cash',
      asOfDate: '2026-01-15'
    })
    // Cash left was 999,900 minor (¥9,999); ¥8,000 (800,000 minor) is bill-reserved => deployable === 199,900 minor!
    expect(reb.deployableCashBaseMinor).toBe(199_900)
  })

  it('v0.4 Watchlist Zero-Impact & Fund Look-Through (5% direct + 20% fund * 8% = 6.6% / 660 bps)', () => {
    const { portfolio } = makeTestEnv()
    const investGroup = portfolio.listGroups().find((g) => g.scope === 'investment')!
    const acc = portfolio.upsertAccount({
      name: 'A股券商',
      institution: 'Huatai',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: investGroup.id
    })

    // Direct Stock A = ¥5,000 (5%), Fund F = ¥20,000 (20%), Other Stock B = ¥75,000 (75%) -> total ¥100,000
    const stockA = portfolio.upsertAsset({
      symbol: '600519.SH',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '贵州茅台',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })
    const fundF = portfolio.upsertAsset({
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达中小盘混合',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })
    const stockB = portfolio.upsertAsset({
      symbol: '600900.SH',
      market: 'CN_A',
      assetClass: 'equity_cn',
      name: '长江电力',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      includeInInvestment: true,
      accountId: acc.id,
      groupId: investGroup.id
    })

    const openPos = (assetId: string, amountYuan: number): void => {
      portfolio.recordTrade({
        eventType: 'OPENING_POSITION',
        eventDate: '2026-01-01',
        accountId: acc.id,
        assetId,
        linkCashAccount: false,
        quantityScaled: toScaledQty(amountYuan),
        unitPriceScaled: toScaledPrice(1),
        grossAmountMinor: toMinorUnits(amountYuan, 'CNY'),
        currency: 'CNY'
      })
    }
    openPos(stockA.id, 5000)
    openPos(fundF.id, 20000)
    openPos(stockB.id, 75000)
    portfolio.saveQuotesBatch([
      {
        assetId: stockA.id,
        officialPriceScaled: toScaledPrice(1),
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T10:00:00Z',
        fetchedAt: '2026-01-15T10:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: fundF.id,
        officialPriceScaled: toScaledPrice(1),
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T10:00:00Z',
        fetchedAt: '2026-01-15T10:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      },
      {
        assetId: stockB.id,
        officialPriceScaled: toScaledPrice(1),
        prevCloseScaled: null,
        changeBps: null,
        currency: 'CNY',
        priceUnit: 'share',
        quoteAt: '2026-01-15T10:00:00Z',
        fetchedAt: '2026-01-15T10:00:00Z',
        navDate: null,
        source: 'manual',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    const assetsBefore = portfolio.listAssets()
    const overviewBefore = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })

    // Add watchlist item & update quote to trigger target_hit -> ZERO impact on assets/net worth!
    const wl = portfolio.addWatchlistItem({
      market: 'US',
      symbol: 'MSFT',
      name: 'Microsoft Corp.',
      currency: 'USD',
      priceUnit: 'share',
      assetClass: 'equity_us',
      targetBuyPriceScaled: toScaledPrice('400'),
      high52wPriceScaled: toScaledPrice('460'),
      drawdownFromHighBps: 1000,
      thesisNote: '核心云底座'
    })
    expect(wl.instrumentId).toBeTruthy()
    expect(wl.triggerStatus).toBe('watching')

    const batchRes = portfolio.saveWatchlistQuotesBatch([
      {
        itemId: wl.id,
        instrumentId: wl.instrumentId,
        priceScaled: toScaledPrice('395'),
        quoteAt: '2026-01-15T10:00:00Z',
        source: 'yahoo_v8'
      }
    ])
    expect(batchRes.updatedCount).toBe(1)
    expect(batchRes.triggeredCount).toBe(1)
    expect(batchRes.items[0].triggerStatus).toBe('target_hit')

    expect(portfolio.listAssets()).toHaveLength(assetsBefore.length)
    const overviewAfter = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(overviewAfter.netWorthBaseMinor).toBe(overviewBefore.netWorthBaseMinor)
    expect(overviewAfter.totalAssetsBaseMinor).toBe(overviewBefore.totalAssetsBaseMinor)

    expect(portfolio.removeWatchlistItem(wl.id)).toEqual({ deleted: true })

    // Import active Fund F disclosure via CSRC CSV (Stock A = 8.00% of NAV, another stock = 12.00%)
    const disc = portfolio.importFundDisclosure({
      instrumentId: fundF.instrumentId,
      fundSymbol: '110011',
      fundName: '易方达中小盘混合',
      reportPeriod: '2025-Q4',
      disclosedAt: '2026-01-10',
      rawCsvText: [
        '序号,证券代码,证券名称,占基金资产净值比例(%)',
        '1,600519,贵州茅台,8.00%',
        '2,300750,宁德时代,12.00%'
      ].join('\n')
    })
    expect(disc.coverageBps).toBe(2000)
    expect(disc.templateVersion).toBe('CSRC-2026-05')
    expect(portfolio.listFundDisclosures({ fundSymbol: '110011' })).toHaveLength(1)

    // Compute Look-Through: Stock A = 5% direct + 20% * 8% indirect = 6.6% (660 bps)!
    const lt = portfolio.computeLookthrough({ asOfDate: '2026-01-15' })
    const moutai = lt.items.find((i) => i.underlyingKey === '600519')!
    expect(moutai.directWeightBps).toBe(500)
    expect(moutai.indirectWeightBps).toBe(160)
    expect(moutai.totalKnownWeightBps).toBe(660)
    // Known = 5% (A) + 75% (B) + 20%*20% (4% disclosed in F) = 84% (8400 bps); Undisclosed = 16% (1600 bps)
    expect(lt.knownDisclosedBps).toBe(8400)
    expect(lt.unknownUndisclosedBps).toBe(1600)
  })

  it('[P1-03] keeps reversed external-id events in CSV dedupe sets so re-importing the same CSV never crashes with SQLite UNIQUE constraint failed', () => {
    const { portfolio } = makeTestEnv()
    const group = portfolio.upsertGroup({ name: '美股组', scope: 'investment', color: '#2563eb' })
    const acct = portfolio.upsertAccount({
      name: 'IBKR',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })
    portfolio.upsertAsset({
      symbol: '510300',
      market: 'CN_ETF',
      assetClass: 'etf',
      name: '沪深300ETF',
      currency: 'CNY',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(100),
      allowFractional: false,
      includeInInvestment: true,
      accountId: acct.id,
      groupId: group.id
    })

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: acct.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(100_000, 'CNY'),
      currency: 'CNY'
    })

    const csvText = [
      'date,type,symbol,quantity,price,amount,currency,fee,external_tx_id',
      '2026-01-05,BUY,510300,100,4.00,400.00,CNY,1.00,EXT-REV-001'
    ].join('\n')
    const parsed = parseDelimitedTable(csvText)

    // 1. Preview & commit CSV row with external_tx_id = EXT-REV-001
    const firstDedupe = portfolio.getExistingCsvDedupeSets()
    const firstPreview = buildCsvImportPreview({
      headers: parsed.headers,
      rows: parsed.rows,
      encoding: 'utf-8',
      targetAccountId: acct.id,
      defaultCurrency: 'CNY',
      institutionCode: 'IBKR',
      externalAccountRef: 'U12345',
      existingExternalKeys: firstDedupe.existingExternalKeys,
      existingFingerprints: firstDedupe.existingFingerprints,
      baseCurrency: 'CNY'
    })
    expect(firstPreview.validRows).toHaveLength(1)

    const firstCommit = portfolio.commitCsvImport({
      rows: firstPreview.validRows,
      linkCashAccount: true
    })
    expect(firstCommit).toEqual({ importedCount: 1, skippedCount: 0 })

    // 2. Reverse the imported transaction
    const buyEv = portfolio
      .listEvents()
      .find((e) => e.event.externalTxId === 'EXT-REV-001')!
    expect(buyEv).toBeDefined()
    portfolio.reverseEvent(buyEv.event.id, 'Reverse erroneous CSV fill')

    // 3. Re-preview & re-commit the EXACT same CSV -> MUST mark as duplicate and skip cleanly (NO UNIQUE crash!)
    const afterRevDedupe = portfolio.getExistingCsvDedupeSets()
    const expectedExtKey = firstPreview.validRows[0].externalKey!
    expect(afterRevDedupe.existingExternalKeys.has(expectedExtKey)).toBe(true)
    expect(afterRevDedupe.reversedExternalKeys.has(expectedExtKey)).toBe(true)

    const secondPreview = buildCsvImportPreview({
      headers: parsed.headers,
      rows: parsed.rows,
      encoding: 'utf-8',
      targetAccountId: acct.id,
      defaultCurrency: 'CNY',
      institutionCode: 'IBKR',
      externalAccountRef: 'U12345',
      existingExternalKeys: afterRevDedupe.existingExternalKeys,
      existingFingerprints: afterRevDedupe.existingFingerprints,
      baseCurrency: 'CNY'
    })
    expect(secondPreview.validRows).toHaveLength(0)
    expect(secondPreview.duplicateExactRows).toHaveLength(1)

    // Even direct commitCsvImport with the original row MUST skip cleanly rather than throwing SQLite UNIQUE error
    const directRecommit = portfolio.commitCsvImport({
      rows: firstPreview.validRows,
      linkCashAccount: true
    })
    expect(directRecommit).toEqual({ importedCount: 0, skippedCount: 1 })
  })

  it('[P1-02] eliminates lookahead bias in historical listPositions/getOverview and refuses spot FX fallback on historical trades/checkins', () => {
    const { portfolio } = makeTestEnv() // nowProvider = 2026-01-15
    const group = portfolio.upsertGroup({ name: '全球股票', scope: 'investment', color: '#2563eb' })
    const acct = portfolio.upsertAccount({
      name: '美股券商',
      institution: 'IBKR',
      accountType: 'broker',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })
    const stock = portfolio.upsertAsset({
      symbol: 'AAPL',
      market: 'US',
      assetClass: 'equity_us',
      name: 'Apple Inc.',
      currency: 'USD',
      priceUnit: 'share',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true,
      accountId: acct.id,
      groupId: group.id
    })

    // Seed historical FX on 2026-01-05 (USD/CNY = 7.00) and later spot FX on 2026-01-15 (USD/CNY = 8.00)
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros('7.00'),
          quoteAt: '2026-01-05T08:00:00Z',
          fetchedAt: '2026-01-05T08:01:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-01-05'
    )
    portfolio.saveFxBatch(
      [
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros('8.00'),
          quoteAt: '2026-01-15T08:00:00Z',
          fetchedAt: '2026-01-15T08:01:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-01-15'
    )

    // Seed price observation on 2026-01-05 ($100) and newer live quote on 2026-01-15 ($150)
    portfolio.saveQuotesBatch([
      {
        assetId: stock.id,
        officialPriceScaled: toScaledPrice(100),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 0,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-01-05T08:00:00Z',
        fetchedAt: '2026-01-05T08:01:00Z',
        navDate: '2026-01-05',
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])
    portfolio.saveQuotesBatch([
      {
        assetId: stock.id,
        officialPriceScaled: toScaledPrice(150),
        prevCloseScaled: toScaledPrice(100),
        changeBps: 5000,
        currency: 'USD',
        priceUnit: 'share',
        quoteAt: '2026-01-15T08:00:00Z',
        fetchedAt: '2026-01-15T08:01:00Z',
        navDate: '2026-01-15',
        source: 'yahoo_v8',
        manualOverridePriceScaled: null,
        manualOverrideAt: null
      }
    ])

    // Buy 10 shares @ $100 on 2026-01-05 (historical FX 7.00 -> ¥7,000)
    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-05',
      accountId: acct.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(1000, 'USD'),
      currency: 'USD'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-05',
      accountId: acct.id,
      assetId: stock.id,
      cashAccountId: acct.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(10),
      unitPriceScaled: toScaledPrice(100),
      grossAmountMinor: toMinorUnits(1000, 'USD'),
      currency: 'USD'
    })

    // Historical valuation on 2026-01-06 MUST use $100 * 7.00 = ¥7,000 (NOT future $150 * 8.00 = ¥12,000!)
    const histPositions = portfolio.listPositions({ asOfDate: '2026-01-06' })
    expect(histPositions).toHaveLength(1)
    expect(histPositions[0].marketPriceScaled).toBe(toScaledPrice(100))
    expect(histPositions[0].fxRateToBaseMicros).toBe(toFxMicros('7.00'))
    expect(histPositions[0].marketValueBaseMinor).toBe(toMinorUnits(7000, 'CNY'))

    const histOverview = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-06'
    })
    expect(histOverview.netWorthBaseMinor).toBe(toMinorUnits(7000, 'CNY'))

    // Today's valuation (2026-01-15) uses live $150 * 8.00 = ¥12,000
    const todayOverview = portfolio.getOverview({
      scope: 'investment',
      groupScopeKey: ALL_GROUP_SCOPE_KEY,
      asOfDate: '2026-01-15'
    })
    expect(todayOverview.netWorthBaseMinor).toBe(toMinorUnits(12000, 'CNY'))

    // Historical trade on 2026-01-03 (BEFORE earliest fx_history 2026-01-05) without explicit FX MUST fail with MISSING_HISTORICAL_FX
    expect(() =>
      portfolio.recordTrade({
        eventType: 'DEPOSIT',
        eventDate: '2026-01-03',
        accountId: acct.id,
        linkCashAccount: true,
        grossAmountMinor: toMinorUnits(100, 'USD'),
        currency: 'USD'
      })
    ).toThrow(/MISSING_HISTORICAL_FX/)
  })

  it('[P1-05] Share Card never bridges across broken TWR gaps and withholds stale TWR when snapshots are recalcDirty', () => {
    const { portfolio, engine } = makeTestEnv()
    const group = portfolio.upsertGroup({ name: '核心组合', scope: 'investment', color: '#2563eb' })
    const acct = portfolio.upsertAccount({
      name: 'A股账户',
      institution: '华泰',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: acct.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY'
    })

    // Seed 3 clean snapshots: Day 1 (10k), Day 2 (11k, +10%), Day 3 (12.1k, +21%)
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version,
        valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('snap-1', 'investment', 'ALL', '2026-01-10', 'CNY', 1, '2026-01-10T16:00:00Z', 1000000, 0, 1000000, 0, 1000000, 0, NULL),
        ('snap-2', 'investment', 'ALL', '2026-01-11', 'CNY', 1, '2026-01-11T16:00:00Z', 1100000, 0, 1100000, 0, 1100000, 0, NULL),
        ('snap-3', 'investment', 'ALL', '2026-01-12', 'CNY', 1, '2026-01-12T16:00:00Z', 1210000, 0, 1210000, 0, 1210000, 0, NULL)`
    )

    const cleanCard = portfolio.getShareCardPayload({ scope: 'investment' })
    expect(cleanCard.portfolioReturnPct).toBeCloseTo(21, 1)
    expect(cleanCard.normalizedNavCurve).toHaveLength(3)

    // Mark a snapshot recalc_dirty = 1 -> Share Card MUST NOT report stale dirty TWR/NAV!
    engine.run(`UPDATE portfolio_snapshots SET recalc_dirty = 1 WHERE id = 'snap-2'`)
    const dirtyCard = portfolio.getShareCardPayload({ scope: 'investment' })
    expect(dirtyCard.portfolioReturnPct).toBeNull()
    expect(dirtyCard.maxDrawdownPct).toBeNull()
    expect(dirtyCard.normalizedNavCurve).toHaveLength(0)

    // Clear dirty flag, insert a missing-price TWR break on 2026-01-11 followed by valid 2026-01-13 -> MUST NOT bridge across gap!
    engine.run(
      `UPDATE portfolio_snapshots SET recalc_dirty = 0, valuation_audit_json = '{"missingPrice":true}' WHERE id = 'snap-2'`
    )
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version,
        valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('snap-4', 'investment', 'ALL', '2026-01-13', 'CNY', 1, '2026-01-13T16:00:00Z', 1300000, 0, 1300000, 0, 1000000, 0, NULL)`
    )
    const brokenCard = portfolio.getShareCardPayload({ scope: 'investment' })
    expect(brokenCard.portfolioReturnPct).toBeNull()
    expect(brokenCard.normalizedNavCurve).toHaveLength(0)
  })

  it('[Consolidation & Hardening] obligations.getCashMetrics delegates to shared engine with cross-FX, and back-to-back clean recordDailySnapshot skips redundant SQL writes', () => {
    const { portfolio, obligations, engine } = makeTestEnv()
    const cashGroup = portfolio.upsertGroup({ name: '日常现金', scope: 'net_worth_only', color: '#10b981' })
    const acct = portfolio.upsertAccount({
      name: '港币银行卡',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'HKD',
      isLiquidCash: true,
      includeInInvestment: false,
      groupId: cashGroup.id
    })

    // Provide cross FX only: HKD/USD = 0.128 and USD/CNY = 7.20 -> HKD/CNY ≈ 0.9216
    portfolio.saveFxBatch(
      [
        {
          pair: 'HKD/USD',
          rateMicros: toFxMicros('0.128'),
          quoteAt: '2026-01-15T10:00:00Z',
          fetchedAt: '2026-01-15T10:00:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        },
        {
          pair: 'USD/CNY',
          rateMicros: toFxMicros('7.20'),
          quoteAt: '2026-01-15T10:00:00Z',
          fetchedAt: '2026-01-15T10:00:00Z',
          source: 'frankfurter',
          manualOverrideMicros: null
        }
      ],
      '2026-01-15'
    )

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-15',
      accountId: acct.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10_000, 'HKD'),
      currency: 'HKD'
    })

    const metrics = obligations.getCashMetrics('2026-01-15', 30)
    expect(metrics.missingFxCurrencies).toEqual([])
    expect(metrics.personalRealInvestableBaseMinor).toBe(metrics.familyRealInvestableBaseMinor)
    expect(metrics.personalRealInvestableBaseMinor).toBe(toMinorUnits(9216, 'CNY'))

    // First recordDailySnapshot writes snapshots; immediate second call with zero DB mutations MUST short-circuit (0 extra SQL changes!)
    const snaps1 = portfolio.recordDailySnapshot('2026-01-15')
    expect(snaps1.length).toBeGreaterThanOrEqual(2)
    const changesAfterFirst = engine.get<{ c: number }>('SELECT total_changes() AS c')!.c
    const snaps2 = portfolio.recordDailySnapshot('2026-01-15')
    const changesAfterSecond = engine.get<{ c: number }>('SELECT total_changes() AS c')!.c
    expect(changesAfterSecond).toBe(changesAfterFirst)
    expect(snaps2).toEqual(snaps1)
  })

  it('[Audit Follow-up] enforces firstAvailableAt cutoff, frozen calibration baseAmountMinor in holding contributions, and strict Share Card rangeDays without full-history fallback', () => {
    const { portfolio, engine } = makeTestEnv() // nowProvider = 2026-01-15
    const group = portfolio.upsertGroup({ name: '稳健组合', scope: 'investment', color: '#2563eb' })
    const broker = portfolio.upsertAccount({
      name: '基金账户',
      institution: '天天基金',
      accountType: 'broker',
      defaultCurrency: 'CNY',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })
    const usdBank = portfolio.upsertAccount({
      name: '美元理财账户',
      institution: 'HSBC',
      accountType: 'bank',
      defaultCurrency: 'USD',
      isLiquidCash: true,
      includeInInvestment: true,
      groupId: group.id
    })

    const fund = portfolio.upsertAsset({
      symbol: '110011',
      market: 'CN_OTC_FUND',
      assetClass: 'mutual_fund',
      name: '易方达中小盘',
      currency: 'CNY',
      priceUnit: 'unit_nav',
      quoteMode: 'auto',
      trackingMode: 'ledger',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true,
      accountId: broker.id,
      groupId: group.id
    })

    portfolio.recordTrade({
      eventType: 'DEPOSIT',
      eventDate: '2026-01-01',
      accountId: broker.id,
      linkCashAccount: true,
      grossAmountMinor: toMinorUnits(10_000, 'CNY'),
      currency: 'CNY'
    })
    portfolio.recordTrade({
      eventType: 'BUY',
      eventDate: '2026-01-05',
      accountId: broker.id,
      assetId: fund.id,
      cashAccountId: broker.id,
      linkCashAccount: true,
      quantityScaled: toScaledQty(1000),
      unitPriceScaled: toScaledPrice(2),
      grossAmountMinor: toMinorUnits(2000, 'CNY'),
      currency: 'CNY'
    })

    // 1. Insert next-day published NAV observation using UTC-cross-day timestamp:
    //    2026-01-06T17:00:00Z is 2026-01-07 01:00 Asia/Shanghai (UTC+8) -> MUST NOT leak into 2026-01-06!
    engine.run(
      `INSERT INTO price_observations (
        id, instrument_id, trade_date, observed_at, first_available_at, price_scaled,
        prev_close_scaled, currency, price_unit, price_type, source, is_stale, is_manual, created_at
      ) VALUES (
        'obs-t1-nav', ?, '2026-01-06', '2026-01-06T15:00:00Z', '2026-01-06T17:00:00Z', ?,
        NULL, 'CNY', 'unit_nav', 'official_nav', 'eastmoney', 0, 0, '2026-01-06T17:00:00Z'
      )`,
      fund.instrumentId!,
      toScaledPrice(3)
    )

    // As of 2026-01-06, next-day published NAV MUST NOT appear in listPriceObservations OR listPositions!
    expect(
      portfolio.listPriceObservations({ instrumentId: fund.instrumentId!, toDate: '2026-01-06' })
    ).toHaveLength(0)
    const posDay6 = portfolio.listPositions({ asOfDate: '2026-01-06' }).find((p) => p.assetId === fund.id)!
    expect(posDay6.marketPriceScaled).toBeNull()

    // As of 2026-01-07, the NAV IS available
    expect(
      portfolio.listPriceObservations({ instrumentId: fund.instrumentId!, toDate: '2026-01-07' })
    ).toHaveLength(1)
    const posDay7 = portfolio.listPositions({ asOfDate: '2026-01-07' }).find((p) => p.assetId === fund.id)!
    expect(posDay7.marketPriceScaled).toBe(toScaledPrice(3))

    // 2. Track B foreign calibration CONTRIBUTION with explicit txFxRateMicros but NO fx_history on that date:
    //    getHoldingContributions MUST use frozen baseAmountMinor so principal inflow is NOT misreported as return!
    const usdFixed = portfolio.upsertAsset({
      symbol: 'USD-CD',
      market: 'CASH_FI',
      assetClass: 'fixed_income',
      name: '美元定期存款',
      currency: 'USD',
      priceUnit: 'fiat',
      quoteMode: 'manual',
      trackingMode: 'calibration',
      lotSizeScaled: toScaledQty(1),
      allowFractional: true,
      includeInInvestment: true,
      accountId: usdBank.id,
      groupId: group.id
    })

    // Record contribution on 2026-01-06 with explicit FX = 7.00 (WITHOUT inserting 2026-01-06 into fx_history!)
    portfolio.recordCalibration({
      assetId: usdFixed.id,
      entryKind: 'CONTRIBUTION',
      observedDate: '2026-01-06',
      observedBalanceMinor: toMinorUnits(1000, 'USD'),
      principalCostMinor: toMinorUnits(1000, 'USD'),
      flowAmountMinor: toMinorUnits(1000, 'USD'),
      txFxRateMicros: toFxMicros('7.00')
    })

    // Seed two clean snapshots across 2026-01-05 -> 2026-01-07 with frozen audit FX = 7.00 on 2026-01-07
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version,
        valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('snap-c1', 'investment', 'ALL', '2026-01-05', 'CNY', 1, '2026-01-05T16:00:00Z', 1000000, 0, 1000000, 0, 1000000, 0, '{"assetPricesScaled":{"${fund.id}":2000000}}'),
        ('snap-c2', 'investment', 'ALL', '2026-01-07', 'CNY', 1, '2026-01-07T16:00:00Z', 1800000, 0, 1800000, 700000, 1058824, 0, '{"assetPricesScaled":{"${fund.id}":3000000},"fxRatesMicros":{"USD/CNY":7000000}}')`
    )
    const contrib = portfolio.getHoldingContributions({
      scope: 'investment',
      fromDate: '2026-01-05',
      toDate: '2026-01-07'
    })
    // usdFixed went from ¥0 -> ¥7,000 via ¥7,000 frozen contribution -> its P&L MUST be ¥0 (NOT +¥7,000!)
    const usdItem = contrib.items.find((c) => c.assetId === usdFixed.id)
    expect(usdItem?.pnlBaseMinor ?? 0).toBe(0)

    // 3. Share Card with explicit rangeDays having < 2 snapshots MUST NOT silently fall back to full history!
    engine.run(`DELETE FROM portfolio_snapshots`)
    engine.run(
      `INSERT INTO portfolio_snapshots (
        id, scope, group_scope_key, snapshot_date, base_currency, version,
        valuation_as_of, total_assets_minor, total_liabilities_minor, net_worth_minor,
        bod_external_cashflow_minor, nav_unit_micros, recalc_dirty, valuation_audit_json
      ) VALUES
        ('snap-old', 'investment', 'ALL', '2025-11-01', 'CNY', 1, '2025-11-01T16:00:00Z', 1000000, 0, 1000000, 0, 1000000, 0, NULL),
        ('snap-new', 'investment', 'ALL', '2026-01-15', 'CNY', 1, '2026-01-15T16:00:00Z', 1200000, 0, 1200000, 0, 1200000, 0, NULL)`
    )
    // Full range (no rangeDays) sees +20% across 2 points
    const fullCard = portfolio.getShareCardPayload({ scope: 'investment' })
    expect(fullCard.portfolioReturnPct).toBeCloseTo(20, 1)
    expect(fullCard.normalizedNavCurve).toHaveLength(2)

    // 7-day range has only 1 point (2026-01-15) -> MUST NOT fall back to full history (+20%)!
    const shortCard = portfolio.getShareCardPayload({ scope: 'investment', rangeDays: 7 })
    expect(shortCard.portfolioReturnPct).toBeNull()
    expect(shortCard.normalizedNavCurve).toHaveLength(0)
  })
})
