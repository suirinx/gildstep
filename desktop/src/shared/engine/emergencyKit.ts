// Pure Personal Asset Encrypted Emergency Kit structure builder & offline Markdown/HTML renderer.
// Ledger amounts and account notes are excluded. Users must review their own free text.

import { tShared } from '../i18n/core'
import { getAppLocale } from '../i18n/locale'
import type { AppLocale } from '../i18n/types'
import {
  type AccountRecord,
  type AssetRecord,
  type CreditCardRecord,
  type EmergencyKitContactItem,
  type EmergencyKitExportInput,
  type EmergencyKitStructure,
  type PortfolioGroupRecord,
  type RecurringObligationRecord
} from '../types/domain'

export const EMERGENCY_KIT_SECURITY_NOTICE = tShared('zh-CN', 'backend:kitSecurity')

// Check individual strings before JSON escaping. This is a guard against common
// accidental disclosures, not a classification of every possible secret.
const KIT_SECRET_PATTERNS = [
  /\bsk[-][\w-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/i,
  /\b(?:password|passphrase|api[ _-]?key|private[ _-]?key|seed[ _-]?phrase|recovery[ _-]?phrase|mnemonic)\s*[:=]\s*\S/i,
  /(?:交易密码|登录密码|资金密码|取款密码|支付密码|密码|助记词|私钥|口令|API\s*密钥)(?:\s*[:=是为]\s*\S|\s+\S|[a-z0-9])/i,
  /(?<![A-Za-z0-9_])(?:device[ _-]?)?pin(?:[ _-]?code|\s*码)?\s*(?:[:=是为]\s*\S|\d{4,})/i
]

export function containsEmergencyKitSecret(value: unknown, passphrase: string): boolean {
  if (typeof value === 'string') {
    if (passphrase && value.includes(passphrase)) return true
    const text = value.normalize('NFKC')
    return KIT_SECRET_PATTERNS.some((pattern) => pattern.test(text))
  }
  return value !== null && typeof value === 'object' &&
    Object.values(value).some((field) => containsEmergencyKitSecret(field, passphrase))
}

export interface BuildEmergencyKitInput {
  request: EmergencyKitExportInput
  generatedAt: string
  accounts: AccountRecord[]
  groups: PortfolioGroupRecord[]
  assets: AssetRecord[]
  creditCards: CreditCardRecord[]
  recurringObligations: RecurringObligationRecord[]
}

/**
 * Masks an account label so digits/account numbers and middle characters are obfuscated
 * while remaining recognizable to the intended recipient.
 */
export function maskAccountLabel(rawLabel: string): string {
  const cleaned = rawLabel.trim()
  if (!cleaned) return '****'

  // Replace any contiguous 4+ digit sequence with masked tail (e.g. 6222021234567890 -> ****7890)
  const digitMasked = cleaned.replace(/\d{4,}/g, (digits) => {
    if (digits.length <= 4) return '****'
    return `****${digits.slice(-4)}`
  })

  if (digitMasked !== cleaned) {
    return digitMasked
  }

  if (cleaned.length <= 2) return `${cleaned[0]}*`
  if (cleaned.length <= 5) return `${cleaned.slice(0, 1)}***${cleaned.slice(-1)}`
  return `${cleaned.slice(0, 2)}***${cleaned.slice(-2)}`
}

function sanitizeContacts(contacts?: EmergencyKitContactItem[]): EmergencyKitContactItem[] {
  if (!contacts || contacts.length === 0) return []
  return contacts
    .map((c) => ({
      role: c.role.trim().slice(0, 64),
      name: c.name.trim().slice(0, 80),
      note: c.note.trim().slice(0, 240)
    }))
    .filter((c) => c.role.length > 0 && c.name.length > 0)
}

export function buildEmergencyKitStructure(input: BuildEmergencyKitInput, locale: AppLocale = getAppLocale()): EmergencyKitStructure {
  const groupNameById = new Map<string, string>()
  for (const g of input.groups) {
    groupNameById.set(g.id, g.name)
  }

  const accountById = new Map<string, AccountRecord>()
  for (const acc of input.accounts) {
    accountById.set(acc.id, acc)
  }

  const activeAccounts = input.accounts.filter((a) => !a.archived)
  const accounts = activeAccounts.map((acc) => ({
    institution: acc.institution.trim(),
    accountType: acc.accountType,
    maskedLabel: maskAccountLabel(acc.name),
    currency: acc.defaultCurrency,
    groupName: groupNameById.get(acc.groupId) ?? tShared(locale, 'backend:kitDefaultGroup')
  }))

  const includeHoldings = input.request.includeHoldingsSummary !== false
  const majorHoldings = includeHoldings
    ? input.assets
        .filter((a) => !a.archived)
        .map((a) => ({
          symbol: a.symbol,
          name: a.name,
          market: a.market,
          currency: a.currency,
          institution: accountById.get(a.accountId)?.institution ?? tShared(locale, 'backend:kitUnknown')
        }))
    : []

  const includeCards = input.request.includeCreditCards !== false
  const creditCards = includeCards
    ? input.creditCards
        .filter((c) => c.active)
        .map((c) => ({
          issuer: c.issuer,
          cardName: c.cardName,
          last4: c.last4,
          currency: c.currency,
          statementDay: c.statementDay,
          repayMode: c.repayMode,
          linkedBankInstitution: accountById.get(c.defaultCashAccountId)?.institution ?? tShared(locale, 'backend:kitUnlinked')
        }))
    : []

  const recurringObligations = input.recurringObligations
    .filter((o) => o.active)
    .map((o) => ({
      name: o.name,
      kind: o.kind,
      dayOfMonth: o.dayOfMonth,
      linkedBankInstitution: accountById.get(o.linkedCashAccountId)?.institution ?? tShared(locale, 'backend:kitUnlinked')
    }))

  return {
    schemaVersion: 1,
    generatedAt: input.generatedAt,
    ownerDisplayName: input.request.ownerDisplayName.trim().slice(0, 80),
    disclaimer: tShared(locale, 'backend:intelDisclaimer'),
    securityNotice: tShared(locale, 'backend:kitSecurity'),
    contacts: sanitizeContacts(input.request.contacts),
    handlingInstructions: (input.request.handlingInstructions ?? '').trim().slice(0, 2000),
    accounts,
    majorHoldings,
    creditCards,
    recurringObligations
  }
}

export function renderEmergencyKitMarkdown(structure: EmergencyKitStructure, locale: AppLocale = getAppLocale()): string {
  const columns = (key: string): string =>
    '| ' + tShared(locale, 'backend:' + key).split('|').join(' | ') + ' |'
  const lines: string[] = [
    `# ${tShared(locale, 'backend:kitName')} · ${structure.ownerDisplayName}`,
    '',
    `- ${tShared(locale, 'backend:kitCreated')}${structure.generatedAt}`,
    `- ${tShared(locale, 'backend:kitSchema')}${structure.schemaVersion}`,
    '',
    `> **${tShared(locale, 'backend:kitNotice')}**${locale === 'en' ? ' – ' : '：'}${structure.securityNotice}`,
    ''
  ]

  if (structure.handlingInstructions) {
    lines.push('## ' + tShared(locale, 'backend:kitInstructions'), '', structure.handlingInstructions, '')
  }

  if (structure.contacts.length > 0) {
    lines.push('## ' + tShared(locale, 'backend:kitContacts'), '', columns('kitContactCols'), '| --- | --- | --- |')
    for (const c of structure.contacts) {
      lines.push(`| ${c.role} | ${c.name} | ${c.note || '-'} |`)
    }
    lines.push('')
  }

  lines.push(
    '## ' + tShared(locale, 'backend:kitAccounts'),
    '',
    columns('kitAccountCols'),
    '| --- | --- | --- | --- | --- |'
  )
  for (const a of structure.accounts) {
    lines.push(`| ${a.institution} | ${a.accountType} | ${a.maskedLabel} | ${a.currency} | ${a.groupName} |`)
  }
  lines.push('')

  if (structure.majorHoldings.length > 0) {
    lines.push(
      '## ' + tShared(locale, 'backend:kitHoldings'),
      '',
      columns('kitHoldingCols'),
      '| --- | --- | --- | --- | --- |'
    )
    for (const h of structure.majorHoldings) {
      lines.push(`| ${h.symbol} | ${h.name} | ${h.market} | ${h.currency} | ${h.institution} |`)
    }
    lines.push('')
  }

  if (structure.creditCards.length > 0) {
    lines.push(
      '## ' + tShared(locale, 'backend:kitCards'),
      '',
      columns('kitCardCols'),
      '| --- | --- | --- | --- | --- | --- | --- |'
    )
    for (const c of structure.creditCards) {
      lines.push(
        `| ${c.issuer} | ${c.cardName} | ${c.last4} | ${c.currency} | ${tShared(locale, 'backend:kitMonthly', { day: c.statementDay })} | ${c.repayMode} | ${c.linkedBankInstitution} |`
      )
    }
    lines.push('')
  }

  if (structure.recurringObligations.length > 0) {
    lines.push(
      '## ' + tShared(locale, 'backend:kitRecurring'),
      '',
      columns('kitPlanCols'),
      '| --- | --- | --- | --- |'
    )
    for (const o of structure.recurringObligations) {
      lines.push(`| ${o.name} | ${o.kind} | ${tShared(locale, 'backend:kitMonthly', { day: o.dayOfMonth })} | ${o.linkedBankInstitution} |`)
    }
    lines.push('')
  }

  lines.push('---', `_${structure.disclaimer}_`)
  return lines.join('\n')
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Renders a self-contained, printable offline HTML body (zero external images, fonts, or scripts).
 */
export function renderEmergencyKitHtmlBody(structure: EmergencyKitStructure, locale: AppLocale = getAppLocale()): string {
  const label = (key: string): string => escapeHtml(tShared(locale, 'backend:' + key))
  const columns = (key: string): string =>
    label(key).split('|').map((title) => `<th>${title}</th>`).join('')
  const contactsRows = structure.contacts
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.role)}</td><td>${escapeHtml(c.name)}</td><td>${escapeHtml(c.note || '-')}</td></tr>`
    )
    .join('')

  const accountRows = structure.accounts
    .map(
      (a) =>
        `<tr><td>${escapeHtml(a.institution)}</td><td>${escapeHtml(a.accountType)}</td><td>${escapeHtml(a.maskedLabel)}</td><td>${escapeHtml(a.currency)}</td><td>${escapeHtml(a.groupName)}</td></tr>`
    )
    .join('')

  const holdingRows = structure.majorHoldings
    .map(
      (h) =>
        `<tr><td>${escapeHtml(h.symbol)}</td><td>${escapeHtml(h.name)}</td><td>${escapeHtml(h.market)}</td><td>${escapeHtml(h.currency)}</td><td>${escapeHtml(h.institution)}</td></tr>`
    )
    .join('')

  const cardRows = structure.creditCards
    .map(
      (c) =>
        `<tr><td>${escapeHtml(c.issuer)}</td><td>${escapeHtml(c.cardName)}</td><td>****${escapeHtml(c.last4)}</td><td>${escapeHtml(c.currency)}</td><td>${escapeHtml(tShared(locale, 'backend:kitMonthly', { day: c.statementDay }))}</td><td>${escapeHtml(c.repayMode)}</td><td>${escapeHtml(c.linkedBankInstitution)}</td></tr>`
    )
    .join('')

  const obligationRows = structure.recurringObligations
    .map(
      (o) =>
        `<tr><td>${escapeHtml(o.name)}</td><td>${escapeHtml(o.kind)}</td><td>${escapeHtml(tShared(locale, 'backend:kitMonthly', { day: o.dayOfMonth }))}</td><td>${escapeHtml(o.linkedBankInstitution)}</td></tr>`
    )
    .join('')

  return [
    `<article class="fv-emergency-kit">`,
    `  <header>`,
    `    <h1>${label('kitName')} · ${escapeHtml(structure.ownerDisplayName)}</h1>`,
    `    <p class="meta">${label('kitCreated')}${escapeHtml(structure.generatedAt)} · ${label('kitVersion')}${structure.schemaVersion}</p>`,
    `    <div class="notice">${escapeHtml(structure.securityNotice)}</div>`,
    `  </header>`,
    structure.handlingInstructions
      ? `  <section><h2>${label('kitInstructions')}</h2><p>${escapeHtml(structure.handlingInstructions).replace(/\n/g, '<br/>')}</p></section>`
      : '',
    structure.contacts.length > 0
      ? `  <section><h2>${label('kitContacts')}</h2><table><thead><tr>${columns('kitContactCols')}</tr></thead><tbody>${contactsRows}</tbody></table></section>`
      : '',
    `  <section><h2>${label('kitAccounts')}</h2><table><thead><tr>${columns('kitAccountCols')}</tr></thead><tbody>${accountRows}</tbody></table></section>`,
    structure.majorHoldings.length > 0
      ? `  <section><h2>${label('kitHoldings')}</h2><table><thead><tr>${columns('kitHoldingCols')}</tr></thead><tbody>${holdingRows}</tbody></table></section>`
      : '',
    structure.creditCards.length > 0
      ? `  <section><h2>${label('kitCards')}</h2><table><thead><tr>${columns('kitCardCols')}</tr></thead><tbody>${cardRows}</tbody></table></section>`
      : '',
    structure.recurringObligations.length > 0
      ? `  <section><h2>${label('kitRecurring')}</h2><table><thead><tr>${columns('kitPlanCols')}</tr></thead><tbody>${obligationRows}</tbody></table></section>`
      : '',
    `  <footer><small>${escapeHtml(structure.disclaimer)}</small></footer>`,
    `</article>`
  ]
    .filter(Boolean)
    .join('\n')
}
