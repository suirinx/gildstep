// Modular Fund Disclosures, 13F/Form4/PTR Subscriptions & Disclosure Inbox Repository (Round 5 Batch 1).
// Manages `disclosure_subscriptions` and `disclosure_inbox_items` cleanly with zero additions
// to `portfolioRepo.ts`.

import crypto from 'node:crypto'
import type { SQLInputValue } from 'node:sqlite'
import type {
  DisclosureInboxItemRecord,
  DisclosureSubscriptionRecord
} from '../../../shared/schemas/round5Contracts'
import { SqliteEngine } from '../engine'
import { runAtomicWrite, type RepositoryWriteGate } from './settingsAlertsRepo'

export type DisclosureEntityKind = DisclosureSubscriptionRecord['entityKind']

export interface UpsertDisclosureSubscriptionInput {
  id?: string
  entityKind: DisclosureEntityKind
  entityId: string
  displayName: string
  externalIdentifier?: string | null
  notifyOnNewFiling?: boolean
}

export interface UpsertDisclosureInboxItemInput {
  id?: string
  subscriptionId?: string | null
  entityKind: DisclosureEntityKind
  entityId: string
  symbol?: string | null
  titleZh: string
  titleEn: string
  summaryZh?: string | null
  summaryEn?: string | null
  filingDate: string
  disclosedAt: string
  sourceUrl?: string | null
  isRead?: boolean
  isPortfolioRelated?: boolean
  payloadJson?: string
}

interface RawSubscriptionRow {
  id: string
  entity_kind: DisclosureEntityKind
  entity_id: string
  display_name: string
  external_identifier: string | null
  notify_on_new_filing: number
  created_at: string
  updated_at: string
}

interface RawInboxRow {
  id: string
  subscription_id: string | null
  entity_kind: DisclosureEntityKind
  entity_id: string
  symbol: string | null
  title_zh: string
  title_en: string
  summary_zh: string | null
  summary_en: string | null
  filing_date: string
  disclosed_at: string
  source_url: string | null
  is_read: number
  is_portfolio_related: number
  payload_json: string
  created_at: string
}

export class FundDisclosureRepository {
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
      CREATE TABLE IF NOT EXISTS disclosure_subscriptions (
        id TEXT PRIMARY KEY,
        entity_kind TEXT NOT NULL CHECK (entity_kind IN ('institution_13f', 'congress_ptr', 'insider_form4')),
        entity_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        external_identifier TEXT,
        notify_on_new_filing INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_new_filing IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (entity_kind, entity_id)
      );
    `)
    this.engine.exec(`
      CREATE TABLE IF NOT EXISTS disclosure_inbox_items (
        id TEXT PRIMARY KEY,
        subscription_id TEXT REFERENCES disclosure_subscriptions(id) ON DELETE SET NULL,
        entity_kind TEXT NOT NULL CHECK (entity_kind IN ('institution_13f', 'congress_ptr', 'insider_form4')),
        entity_id TEXT NOT NULL,
        symbol TEXT,
        title_zh TEXT NOT NULL,
        title_en TEXT NOT NULL,
        summary_zh TEXT,
        summary_en TEXT,
        filing_date TEXT NOT NULL,
        disclosed_at TEXT NOT NULL,
        source_url TEXT,
        is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
        is_portfolio_related INTEGER NOT NULL DEFAULT 0 CHECK (is_portfolio_related IN (0, 1)),
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
    `)
    this.engine.exec(
      'CREATE INDEX IF NOT EXISTS idx_disclosure_inbox_date ON disclosure_inbox_items(is_read, disclosed_at DESC);'
    )
  }

  private mapSub(r: RawSubscriptionRow): DisclosureSubscriptionRecord {
    return {
      id: r.id,
      entityKind: r.entity_kind,
      entityId: r.entity_id,
      displayName: r.display_name,
      externalIdentifier: r.external_identifier,
      notifyOnNewFiling: Number(r.notify_on_new_filing) === 1,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  }

  private mapInbox(r: RawInboxRow): DisclosureInboxItemRecord {
    return {
      id: r.id,
      subscriptionId: r.subscription_id,
      entityKind: r.entity_kind,
      entityId: r.entity_id,
      symbol: r.symbol,
      titleZh: r.title_zh,
      titleEn: r.title_en,
      summaryZh: r.summary_zh,
      summaryEn: r.summary_en,
      filingDate: r.filing_date,
      disclosedAt: r.disclosed_at,
      sourceUrl: r.source_url,
      isRead: Number(r.is_read) === 1,
      isPortfolioRelated: Number(r.is_portfolio_related) === 1,
      payloadJson: r.payload_json,
      createdAt: r.created_at
    }
  }

  public listSubscriptions(entityKind?: DisclosureEntityKind): DisclosureSubscriptionRecord[] {
    const rows = entityKind
      ? this.engine.all<RawSubscriptionRow>(
          'SELECT * FROM disclosure_subscriptions WHERE entity_kind = ? ORDER BY display_name ASC',
          entityKind
        )
      : this.engine.all<RawSubscriptionRow>(
          'SELECT * FROM disclosure_subscriptions ORDER BY entity_kind ASC, display_name ASC'
        )
    return rows.map((r) => this.mapSub(r))
  }

  public upsertSubscription(input: UpsertDisclosureSubscriptionInput): DisclosureSubscriptionRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const existing = this.engine.get<RawSubscriptionRow>(
        'SELECT * FROM disclosure_subscriptions WHERE entity_kind = ? AND entity_id = ?',
        input.entityKind,
        input.entityId.trim()
      )
      const id = existing?.id ?? input.id?.trim() ?? `dsub-${crypto.randomUUID()}`

      this.engine.run(
        `INSERT INTO disclosure_subscriptions (
           id, entity_kind, entity_id, display_name, external_identifier, notify_on_new_filing, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entity_kind, entity_id) DO UPDATE SET
           display_name = excluded.display_name,
           external_identifier = excluded.external_identifier,
           notify_on_new_filing = excluded.notify_on_new_filing,
           updated_at = excluded.updated_at`,
        id,
        input.entityKind,
        input.entityId.trim(),
        input.displayName.trim(),
        input.externalIdentifier ?? existing?.external_identifier ?? null,
        (input.notifyOnNewFiling ?? (existing ? Number(existing.notify_on_new_filing) === 1 : true)) ? 1 : 0,
        existing?.created_at ?? nowIso,
        nowIso
      )

      return this.mapSub(
        this.engine.get<RawSubscriptionRow>('SELECT * FROM disclosure_subscriptions WHERE id = ?', id)!
      )
    })
  }

  public deleteSubscription(id: string): boolean {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run('DELETE FROM disclosure_subscriptions WHERE id = ?', id)
      return Number(res.changes) > 0
    })
  }

  public upsertInboxItem(input: UpsertDisclosureInboxItemInput): DisclosureInboxItemRecord {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const nowIso = this.nowProvider().toISOString()
      const id = input.id?.trim() || `dinbox-${crypto.randomUUID()}`
      const existing = this.engine.get<RawInboxRow>(
        'SELECT * FROM disclosure_inbox_items WHERE id = ?',
        id
      )

      this.engine.run(
        `INSERT INTO disclosure_inbox_items (
           id, subscription_id, entity_kind, entity_id, symbol,
           title_zh, title_en, summary_zh, summary_en,
           filing_date, disclosed_at, source_url,
           is_read, is_portfolio_related, payload_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           subscription_id = excluded.subscription_id,
           symbol = excluded.symbol,
           title_zh = excluded.title_zh,
           title_en = excluded.title_en,
           summary_zh = excluded.summary_zh,
           summary_en = excluded.summary_en,
           is_portfolio_related = excluded.is_portfolio_related,
           payload_json = excluded.payload_json`,
        id,
        input.subscriptionId ?? existing?.subscription_id ?? null,
        input.entityKind,
        input.entityId.trim(),
        input.symbol ? input.symbol.trim().toUpperCase() : null,
        input.titleZh.trim(),
        input.titleEn.trim(),
        input.summaryZh ?? null,
        input.summaryEn ?? null,
        input.filingDate.trim().slice(0, 10),
        input.disclosedAt,
        input.sourceUrl ?? null,
        (input.isRead ?? (existing ? Number(existing.is_read) === 1 : false)) ? 1 : 0,
        input.isPortfolioRelated ? 1 : 0,
        input.payloadJson ?? '{}',
        existing?.created_at ?? nowIso
      )

      return this.mapInbox(
        this.engine.get<RawInboxRow>('SELECT * FROM disclosure_inbox_items WHERE id = ?', id)!
      )
    })
  }

  public listInboxItems(options?: {
    unreadOnly?: boolean
    portfolioRelatedOnly?: boolean
    entityKind?: DisclosureEntityKind
    limit?: number
  }): DisclosureInboxItemRecord[] {
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (options?.unreadOnly) clauses.push('is_read = 0')
    if (options?.portfolioRelatedOnly) clauses.push('is_portfolio_related = 1')
    if (options?.entityKind) {
      clauses.push('entity_kind = ?')
      params.push(options.entityKind)
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit = Math.max(1, Math.min(500, Math.trunc(options?.limit ?? 100)))
    const rows = this.engine.all<RawInboxRow>(
      `SELECT * FROM disclosure_inbox_items ${where} ORDER BY disclosed_at DESC, created_at DESC LIMIT ?`,
      ...params,
      limit
    )
    return rows.map((r) => this.mapInbox(r))
  }

  public markInboxRead(id: string, isRead = true): boolean {
    return runAtomicWrite(this.engine, this.writeGate, () => {
      const res = this.engine.run(
        'UPDATE disclosure_inbox_items SET is_read = ? WHERE id = ?',
        isRead ? 1 : 0,
        id
      )
      return Number(res.changes) > 0
    })
  }
}
