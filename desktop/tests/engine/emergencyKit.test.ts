import { describe, expect, it } from 'vitest'
import {
  EMERGENCY_KIT_SECURITY_NOTICE,
  buildEmergencyKitStructure,
  containsEmergencyKitSecret,
  maskAccountLabel,
  renderEmergencyKitHtmlBody,
  renderEmergencyKitMarkdown
} from '../../src/shared/engine/emergencyKit'
import { exportEmergencyKitSchema } from '../../src/shared/schemas/ipc'
import type {
  AccountRecord,
  AssetRecord,
  CreditCardRecord,
  PortfolioGroupRecord,
  RecurringObligationRecord
} from '../../src/shared/types/domain'

describe('Personal Asset Encrypted Emergency Kit Engine', () => {
  it('masks account numbers and labels cleanly', () => {
    expect(maskAccountLabel('招行储蓄卡 6222021234567890')).toBe('招行储蓄卡 ****7890')
    expect(maskAccountLabel('Interactive Brokers 主账户')).toBe('In***账户')
  })

  it.each([
    '交易密码: 123456', '登录密码：sample', '资金密码=1234', '取款密码为123456',
    '交易密码123456', '交易PIN 1234', '登录密码ａｂｃ１２３',
    '助记词：alpha bravo', '私钥=example', '口令：example', 'PIN: 123456', 'PIN=1234',
    '交易PIN：1234', '交易ＰＩＮ＝１２３４', 'device_pin: 1234', 'pin_code=1234',
    'Password: example', 'seed phrase = example', 'private key: example', 'API key = example'
  ])('rejects common secret assignments in contacts and instructions (%s)', (text) => {
    const request = { ownerDisplayName: 'Demo', passphrase: 'synthetic passphrase' }
    expect(containsEmergencyKitSecret(text, request.passphrase)).toBe(true)
    expect(exportEmergencyKitSchema.safeParse({ ...request, handlingInstructions: text }).success).toBe(false)
    expect(exportEmergencyKitSchema.safeParse({
      ...request, contacts: [{ role: 'Contact', name: 'Demo', note: text }]
    }).success).toBe(false)
  })

  it('allows safety reminders and catches passphrase copies before JSON escaping', () => {
    const request = { ownerDisplayName: 'Demo', passphrase: 'test"phrase\\value' }
    expect(exportEmergencyKitSchema.safeParse({
      ...request, handlingInstructions: 'Never share your PIN. 请勿记录密码、助记词或私钥。'
    }).success).toBe(true)
    expect(exportEmergencyKitSchema.safeParse({
      ...request, handlingInstructions: 'Copy ' + request.passphrase
    }).success).toBe(false)
  })

  it('omits the passphrase, account notes and ledger amounts from the inventory', () => {
    const secretNoteCanary = 'SECRET_PIN_994422_API_KEY_SK_LIVE_XYZ'
    const secretLimitCanary = 998_877_66 // 998,877.66
    const secretObligationAmountCanary = 456_789 // 4,567.89

    const groups: PortfolioGroupRecord[] = [
      { id: 'g1', name: '核心投资', scope: 'investment', color: '#2563eb', sortOrder: 0, isDefault: true }
    ]

    const accounts: AccountRecord[] = [
      {
        id: 'acc-bank',
        name: '招商银行工资卡 6225880199881234',
        institution: '招商银行',
        accountType: 'bank',
        defaultCurrency: 'CNY',
        isLiquidCash: true,
        includeInInvestment: true,
        groupId: 'g1',
        notes: secretNoteCanary,
        archived: false
      },
      {
        id: 'acc-archived',
        name: '已销户券商',
        institution: '旧券商',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: false,
        includeInInvestment: true,
        groupId: 'g1',
        notes: 'should-not-appear',
        archived: true
      }
    ]

    const assets: AssetRecord[] = [
      {
        id: 'ast-1',
        symbol: '510300',
        market: 'CN_ETF',
        assetClass: 'etf',
        name: '沪深300ETF',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        lotSizeScaled: 10_000_000_000,
        allowFractional: false,
        minTradeMinor: 10000,
        defaultFeeBps: 3,
        includeInInvestment: true,
        accountId: 'acc-bank',
        groupId: 'g1',
        metadataJson: '{"secret_memo":"NEVER_LEAK"}',
        archived: false
      }
    ]

    const creditCards: CreditCardRecord[] = [
      {
        id: 'cc-1',
        accountId: 'acc-bank',
        cardName: '招行经典白',
        issuer: '招商银行',
        last4: '4321',
        creditLimitMinor: secretLimitCanary,
        currency: 'CNY',
        calendarTz: 'Asia/Shanghai',
        statementDay: 5,
        dueDayType: 'fixed_day',
        dueDayValue: 23,
        dueMonthOffset: 'same_month',
        defaultCashAccountId: 'acc-bank',
        repayMode: 'auto_debit',
        remindDaysJson: '[3,1]',
        remindTimeHhmm: '09:00',
        active: true
      }
    ]

    const recurringObligations: RecurringObligationRecord[] = [
      {
        id: 'ob-1',
        name: '沪深300月定投',
        kind: 'dca',
        targetAssetId: 'ast-1',
        linkedCashAccountId: 'acc-bank',
        amountMinor: secretObligationAmountCanary,
        currency: 'CNY',
        dayOfMonth: 15,
        repayMode: 'auto_debit',
        remindDaysJson: '[1]',
        remindTimeHhmm: '09:00',
        active: true
      }
    ]

    const kit = buildEmergencyKitStructure({
      request: {
        passphrase: 'StrongPassphrase!2026',
        ownerDisplayName: '张衡',
        contacts: [{ role: '配偶', name: '李明', note: '个人应急联络' }],
        handlingInstructions: '请先联系招商银行客户经理核实账户状态。',
        includeHoldingsSummary: true,
        includeCreditCards: true
      },
      generatedAt: '2026-05-15T10:00:00.000Z',
      accounts,
      groups,
      assets,
      creditCards,
      recurringObligations
    })

    expect(kit.schemaVersion).toBe(1)
    expect(kit.securityNotice).toBe(EMERGENCY_KIT_SECURITY_NOTICE)
    expect(kit.accounts).toHaveLength(1)
    expect(kit.accounts[0].maskedLabel).toBe('招商银行工资卡 ****1234')
    expect(kit.majorHoldings).toHaveLength(1)
    expect(kit.creditCards).toHaveLength(1)
    expect(kit.recurringObligations).toHaveLength(1)

    const markdown = renderEmergencyKitMarkdown(kit)
    const html = renderEmergencyKitHtmlBody(kit)
    const combined = `${JSON.stringify(kit)}\n${markdown}\n${html}`

    // ZERO leakage of passphrase, account notes, metadataJson, raw card number, credit limits, or obligation amounts
    expect(combined).not.toContain('StrongPassphrase!2026')
    expect(combined).not.toContain(secretNoteCanary)
    expect(combined).not.toContain('NEVER_LEAK')
    expect(combined).not.toContain('6225880199881234')
    expect(combined).not.toContain(String(secretLimitCanary))
    expect(combined).not.toContain(String(secretObligationAmountCanary))
    expect(combined).not.toContain('已销户券商')

    // Offline printable HTML must not contain external script/img tags
    expect(html).not.toMatch(/<script|<img/i)
    expect(markdown).toContain('个人资产应急清册 · 张衡')
  })
})
