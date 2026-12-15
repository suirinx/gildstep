import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleService } from '../../src/main/services/localeService'
import { ProfileManager, resolveStoragePaths } from '../../src/main/db/profiles'
import { PortfolioRepository } from '../../src/main/db/repositories/portfolioRepo'
import { buildAgentContextPackFromRepos } from '../../src/main/db/repositories/agentContextBuilder'
import { buildSafeNotificationPayload } from '../../src/main/services/notifier'
import { buildSafeAlertNotification, isNotificationTextPrivacySafe } from '../../src/shared/engine/alerts'
import { buildLocalAgentPrompt, getStrategyLenses, parseAndValidateResearchArtifact, RESEARCH_ARTIFACT_JSON_SCHEMA } from '../../src/shared/engine/agentContext'
import { applySignalGuardrail } from '../../src/shared/engine/decisionSignals'
import { localePreferenceSchema } from '../../src/shared/schemas/ipc'
import {
  formatDate, formatMoney, formatNumber, formatPercent, normalizeLocale,
  resolveLocalePreference, resources, setAppLocale, tShared
} from '../../src/shared/i18n'

const testRoots: string[] = []
function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'folio-i18n-'))
  testRoots.push(root)
  return root
}

afterEach(() => {
  setAppLocale('zh-CN')
  vi.unstubAllEnvs()
  for (const root of testRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function compareMessages(en: unknown, zh: unknown, key: string): void {
  if (typeof en === 'string' && typeof zh === 'string') {
    expect(en.trim(), key).not.toBe('')
    expect(zh.trim(), key).not.toBe('')
    expect(en, key).not.toMatch(/\p{Script=Han}/u)
    const variables = (s: string) => (s.match(/\{\{[^{}]+\}\}/g) ?? []).sort()
    expect(variables(en), key).toEqual(variables(zh))
    return
  }
  if (!en || !zh || typeof en !== 'object' || typeof zh !== 'object') throw new Error(key)
  expect(Object.keys(en).length, key).toBeGreaterThan(0)
  expect(Object.keys(en).sort(), key).toEqual(Object.keys(zh).sort())
  for (const [child, message] of Object.entries(en)) {
    compareMessages(message, (zh as Record<string, unknown>)[child], key + '.' + child)
  }
}

describe('offline localization', () => {
  it('loads every namespace and keeps matching, non-empty messages and interpolation slots', () => {
    const dir = fileURLToPath(new URL('../../src/shared/i18n/locales/', import.meta.url))
    for (const locale of ['en', 'zh-CN'] as const) {
      const files = fs.readdirSync(path.join(dir, locale)).filter((name) => name.endsWith('.json'))
      expect(files.sort()).toEqual(Object.keys(resources[locale]).map((ns) => ns + '.json').sort())
    }
    compareMessages(resources.en, resources['zh-CN'], 'resources')
    expect(tShared('en', 'alerts:price_aboveDetail', { id: 'ETF' })).toContain('ETF')
    expect(tShared('zh-CN', 'common:personalNetWorth')).toBe('个人净资产')
  })

  it('normalizes OS languages but accepts only exact preference values over IPC', () => {
    for (const raw of ['zh', 'ZH-Hant', 'zh_TW', 'zh-CN']) expect(normalizeLocale(raw)).toBe('zh-CN')
    for (const raw of ['fr', 'en-US', '', null, undefined]) expect(normalizeLocale(raw)).toBe('en')
    expect(resolveLocalePreference('system', 'en')).toBe('en')
    expect(resolveLocalePreference('zh-CN', 'en')).toBe('zh-CN')
    for (const bad of ['zh', 'en-US', 'fr', null, { preference: 'en' }]) {
      expect(localePreferenceSchema.safeParse(bad).success).toBe(false)
    }
  })

  it('preserves minor units, unambiguous currencies and calendar days', () => {
    expect(formatMoney('en', Number.MAX_SAFE_INTEGER, 'USD')).toBe('USD 90,071,992,547,409.91')
    expect(formatMoney('zh-CN', -1, 'HKD')).toBe('-HKD 0.01')
    expect(formatMoney('en', 100, 'CNY')).toBe('CNY 1.00')
    expect(formatMoney('en', 100, 'JPY')).toBe('JPY 100')
    expect(() => formatMoney('en', 1.5, 'USD')).toThrow()
    expect(formatNumber('en', 12345)).toBe('12,345')
    expect(formatPercent('en', 0.0525)).toBe('5.25%')
    expect(formatDate('en', '2026-01-01', { timeZone: 'America/Los_Angeles', day: 'numeric' })).toBe('1')
  })

  it('persists system for a fresh install even after the first real ledger is created', () => {
    const userDataDir = tempRoot()
    const opts = { userDataDir, systemLocale: 'de-DE', override: '' }
    expect(new LocaleService(opts).getLocale()).toEqual({
      preference: 'system', resolvedLocale: 'en', systemLocale: 'en'
    })
    fs.mkdirSync(path.join(userDataDir, 'data'))
    fs.writeFileSync(path.join(userDataDir, 'data', 'gildstep.db'), '')
    expect(new LocaleService(opts).getLocale().resolvedLocale).toBe('en')
    const service = new LocaleService({ ...opts, systemLocale: 'zh-HK' })
    expect(service.getLocale().resolvedLocale).toBe('zh-CN')
    service.setLocale('en')
    expect(new LocaleService({ ...opts, systemLocale: 'zh-CN' }).getLocale().resolvedLocale).toBe('en')
  })

  it('preserves old installs, ignores malformed configuration and never writes under an override', () => {
    const userDataDir = tempRoot()
    const config = path.join(userDataDir, 'locale-config.json')
    const opts = { userDataDir, systemLocale: 'en-US' }
    fs.mkdirSync(path.join(userDataDir, 'data'))
    fs.writeFileSync(path.join(userDataDir, 'data', 'gildstep.db'), '')
    vi.stubEnv('GILDSTEP_LOCALE', 'en')
    expect(new LocaleService(opts).setLocale('system').resolvedLocale).toBe('en')
    expect(fs.existsSync(config)).toBe(false)
    vi.stubEnv('GILDSTEP_LOCALE', '')
    expect(new LocaleService(opts).getLocale().preference).toBe('zh-CN')
    const before = fs.readFileSync(config, 'utf8')
    vi.stubEnv('GILDSTEP_LOCALE', 'en')
    expect(new LocaleService(opts).setLocale('en')).toEqual({
      preference: 'zh-CN', resolvedLocale: 'en', systemLocale: 'en'
    })
    expect(fs.readFileSync(config, 'utf8')).toBe(before)
    fs.writeFileSync(config, '{')
    expect(new LocaleService({ ...opts, override: 'fr' }).getLocale().resolvedLocale).toBe('zh-CN')
  })

  it('blocks legacy demo profile cleanly and protects ratio-only prompts on the real ledger', () => {
    const paths = resolveStoragePaths(tempRoot())
    const profiles = new ProfileManager(paths)
    const date = '2026-12-11'
    const now = () => new Date(date + 'T09:30:00Z')
    try {
      expect(() => profiles.openProfile('demo')).toThrow(/DEMO_DISABLED|Demo ledger is disabled/i)
      const opened = profiles.openProfile('real')
      expect(opened.health.state).toBe('healthy')
      const portfolio = new PortfolioRepository(opened.engine!, { nowProvider: now })
      const group = portfolio.listGroups()[0]!
      const account = portfolio.upsertAccount({
        name: 'Personal Brokerage',
        institution: 'Broker',
        accountType: 'broker',
        defaultCurrency: 'CNY',
        isLiquidCash: false,
        includeInInvestment: true,
        groupId: group.id
      })
      const asset = portfolio.upsertAsset({
        symbol: '510300.SH',
        market: 'CN_A',
        name: 'CSI 300 ETF',
        assetClass: 'etf',
        currency: 'CNY',
        priceUnit: 'share',
        quoteMode: 'auto',
        trackingMode: 'ledger',
        includeInInvestment: true,
        accountId: account.id,
        groupId: group.id
      })
      portfolio.recordTrade({
        eventType: 'OPENING_POSITION',
        accountId: account.id,
        assetId: asset.id,
        eventDate: date,
        linkCashAccount: false,
        quantityScaled: 1_000 * 1e8,
        unitPriceScaled: 4 * 1e6,
        grossAmountMinor: 400_000,
        currency: 'CNY'
      })
      expect(fs.existsSync(paths.realDbPath)).toBe(true)
      expect(fs.existsSync(paths.demoDbPath)).toBe(false)

      setAppLocale('zh-CN')
      const result = buildAgentContextPackFromRepos({ portfolio }, {
        target: 'manual_paste', asOfDate: date, privacyRatioOnly: true
      }, { now, locale: 'en' })
      expect(result.combinedPrompt).not.toMatch(/\p{Script=Han}|\{\{\w+\}\}/u)
      expect(result.systemPrompt).toContain('Ratio-only')
      expect(result.userPrompt).toContain(JSON.stringify(RESEARCH_ARTIFACT_JSON_SCHEMA, null, 2))
      expect(result.pack.redactionAudit.forbiddenKeysFound).toEqual([])
      expect(result.pack.holdings.length).toBeGreaterThan(0)
      const dirty = structuredClone(result.pack)
      Object.assign(dirty.holdings[0], { name: 'Sensitive Name', marketValueBaseMinor: 987654321 })
      const clean = buildLocalAgentPrompt(dirty, 'manual_paste', 'en')
      expect(clean.combinedPrompt).not.toMatch(/Sensitive Name|987654321|"accountName"|"thesisNote"/)
      expect(clean.promptHash).toBe(result.promptHash)
      expect(buildLocalAgentPrompt(dirty, 'manual_paste', 'zh-CN').combinedPrompt).toContain('个人总资产')
    } finally {
      profiles.close()
    }
  })

  it('keeps report validation and schema defaults compatible across locales', () => {
    const payload = JSON.stringify({ title: 'Report', summary: 'Sample' })
    for (const locale of ['en', 'zh-CN'] as const) {
      const result = parseAndValidateResearchArtifact(payload, locale)
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.payload.marketRegime).toBe(locale === 'en' ? 'Unspecified' : '未标注')
        expect(result.payload.signals).toEqual([])
      }
      expect(parseAndValidateResearchArtifact('{}', locale).ok).toBe(false)
    }
  })

  it('keeps language separate from signal decisions and OS notification privacy rules', () => {
    expect(Object.keys(getStrategyLenses('en'))).toHaveLength(5)
    expect(JSON.stringify(getStrategyLenses('en'))).not.toMatch(/\p{Script=Han}/u)
    const raw = { rawScore: 10, rawAction: 'strong_buy' }
    const signal = applySignalGuardrail(raw, 'en')
    expect(signal.finalAction).toBe(applySignalGuardrail(raw, 'zh-CN').finalAction)
    expect(signal.guardrailReason).not.toMatch(/\p{Script=Han}/u)
    for (const locale of ['en', 'zh-CN'] as const) {
      for (const kind of ['price_above', 'price_below', 'daily_change_pct', 'drift_bps', 'low_balance', 'shortfall'] as const) {
        const { title, body } = buildSafeAlertNotification(kind, locale)
        expect(isNotificationTextPrivacySafe(title + body)).toBe(true)
      }
      const alert = buildSafeNotificationPayload({ category: 'alert', itemCount: 3, unsafeMetaForAuditOnly: 'USD 123.45' }, locale)
      expect(alert.body).toContain('3')
      expect(alert.body).not.toContain('USD')
    }
  })
})
