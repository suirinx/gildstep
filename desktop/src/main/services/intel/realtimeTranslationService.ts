// 3-Layer Bidirectional Real-Time News & Catalyst Translation Service for Gildstep.
// Layer 1: Deterministic offline financial templates (SEC 8-K/10-Q/10-K/QDII/earnings) — 0ms, works offline.
// Layer 2: Persistent SQLite `realtime_translation_cache` (7-day TTL) — 0ms, zero network on repeat views.
// Layer 3: Optional Local Ollama / OpenAI-compatible AI -> Zero-config public read-only HTTPS
//          (MyMemory primary + Google Translate gtx fallback), bounded concurrency=4, timeout=4000ms.
// Security & Privacy Invariants:
// - NEVER sends user portfolio, account, holding, or ledger data — ONLY public news/catalyst title & summary.
// - ALWAYS protects authentic US company names & tickers verbatim via `protectUsStockNamesForTranslation`.
// - Strictly respects Settings kill-switch `realtimeTranslationEnabled` (when false, L1-only, 0 outbound calls).

import {
  protectUsStockNamesForTranslation,
  restoreProtectedUsStockNames
} from '../../../shared/engine/usStockNamePolicy'
import {
  hashTranslationKey,
  hashTranslationSource,
  needsTranslation,
  translateStructuredCatalystTitle,
  type ContentTranslationStatus,
  type TranslationTargetLocale
} from '../../../shared/engine/realtimeTranslatorCore'

export const TRANSLATION_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
export const DEFAULT_TRANSLATION_TIMEOUT_MS = 4_000
export const DEFAULT_TRANSLATION_MAX_CONCURRENCY = 4

export const ALLOWED_PUBLIC_TRANSLATION_HOSTS: ReadonlySet<string> = new Set([
  'api.mymemory.translated.net',
  'translate.googleapis.com'
])

export interface TranslationCacheRow {
  cacheKey: string
  sourceHash: string
  targetLocale: TranslationTargetLocale
  translatedText: string
  provider: string
  updatedAt: string
}

export interface TranslationCacheStore {
  get(cacheKey: string): TranslationCacheRow | null
  set(row: TranslationCacheRow): void
}

export interface SqliteStatementLike {
  get(...params: unknown[]): unknown
  run(...params: unknown[]): unknown
}

export interface SqliteDbLike {
  prepare(sql: string): SqliteStatementLike
}

/**
 * Wraps the `realtime_translation_cache` SQLite table created in Schema v1 / migrations.
 */
export function createSqliteTranslationCache(db: SqliteDbLike): TranslationCacheStore {
  return {
    get(cacheKey: string): TranslationCacheRow | null {
      try {
        const row = db
          .prepare(
            `SELECT cache_key, source_hash, target_locale, translated_text, provider, updated_at
             FROM realtime_translation_cache
             WHERE cache_key = ?`
          )
          .get(cacheKey) as
          | {
              cache_key: string
              source_hash: string
              target_locale: string
              translated_text: string
              provider: string
              updated_at: string
            }
          | undefined
        if (!row) return null
        const locale: TranslationTargetLocale = row.target_locale === 'en' ? 'en' : 'zh-CN'
        return {
          cacheKey: row.cache_key,
          sourceHash: row.source_hash,
          targetLocale: locale,
          translatedText: row.translated_text,
          provider: row.provider,
          updatedAt: row.updated_at
        }
      } catch {
        return null
      }
    },
    set(row: TranslationCacheRow): void {
      try {
        db.prepare(
          `INSERT INTO realtime_translation_cache (
             cache_key, source_hash, target_locale, translated_text, provider, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(cache_key) DO UPDATE SET
             source_hash = excluded.source_hash,
             target_locale = excluded.target_locale,
             translated_text = excluded.translated_text,
             provider = excluded.provider,
             updated_at = excluded.updated_at`
        ).run(
          row.cacheKey,
          row.sourceHash,
          row.targetLocale,
          row.translatedText,
          row.provider,
          row.updatedAt
        )
      } catch {
        // Non-fatal cache write failure
      }
    }
  }
}

export function createInMemoryTranslationCache(): TranslationCacheStore {
  const map = new Map<string, TranslationCacheRow>()
  return {
    get: (key) => map.get(key) ?? null,
    set: (row) => {
      map.set(row.cacheKey, row)
    }
  }
}

export interface TranslateTextResult {
  originalText: string
  translatedText: string
  targetLocale: TranslationTargetLocale
  status: ContentTranslationStatus
  provider: string
}

export interface TranslatableTextItem {
  id: string
  title: string
  summary?: string | null
}

export interface TranslatedItemOutput {
  id: string
  originalTitle: string
  originalSummary: string | null
  translatedTitle: string
  translatedSummary: string | null
  translationLocale: TranslationTargetLocale
  translationStatus: ContentTranslationStatus
}

export type AiTranslateFn = (input: {
  protectedText: string
  targetLocale: TranslationTargetLocale
  signal: AbortSignal
}) => Promise<string | null>

export interface RealtimeTranslationServiceOptions {
  cacheStore?: TranslationCacheStore | null
  fetcher?: typeof fetch
  aiTranslate?: AiTranslateFn | null
  timeoutMs?: number
  maxConcurrency?: number
  ttlMs?: number
  nowFn?: () => number
}

function assertAllowedPublicTranslationUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'https:') {
    throw new Error('TRANSLATION_HTTPS_REQUIRED')
  }
  if (!ALLOWED_PUBLIC_TRANSLATION_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`TRANSLATION_HOST_NOT_ALLOWED:${parsed.hostname}`)
  }
  return parsed
}

async function fetchJsonWithTimeout(
  fetcher: typeof fetch,
  url: string,
  timeoutMs: number,
  parentSignal?: AbortSignal
): Promise<unknown> {
  assertAllowedPublicTranslationUrl(url)
  const controller = new AbortController()
  const onParentAbort = () => controller.abort()
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort()
    } else {
      parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetcher(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        Accept: 'application/json, text/plain, */*'
      }
    })
    if (!res.ok) {
      throw new Error(`TRANSLATION_HTTP_${res.status}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
}

async function translateViaMyMemory(
  protectedText: string,
  targetLocale: TranslationTargetLocale,
  fetcher: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string | null> {
  // MyMemory GET supports up to ~500 chars reliably
  const clipped = protectedText.slice(0, 480)
  const langPair = targetLocale === 'zh-CN' ? 'en|zh-CN' : 'zh-CN|en'
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clipped)}&langpair=${encodeURIComponent(langPair)}`
  const json = (await fetchJsonWithTimeout(fetcher, url, timeoutMs, signal)) as {
    responseStatus?: number
    responseData?: { translatedText?: string }
  }
  const translated = json?.responseData?.translatedText?.trim() ?? ''
  if (!translated) return null
  if (
    /MYMEMORY WARNING|QUERY LENGTH LIMIT|PLEASE SELECT TWO DISTINCT LANGUAGES/i.test(translated)
  ) {
    return null
  }
  return translated
}

async function translateViaGooglePublic(
  protectedText: string,
  targetLocale: TranslationTargetLocale,
  fetcher: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string | null> {
  const sl = targetLocale === 'zh-CN' ? 'auto' : 'zh-CN'
  const tl = targetLocale === 'zh-CN' ? 'zh-CN' : 'en'
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(protectedText.slice(0, 1400))}`
  const json = (await fetchJsonWithTimeout(fetcher, url, timeoutMs, signal)) as unknown
  if (!Array.isArray(json) || !Array.isArray(json[0])) return null
  const segments: string[] = []
  for (const part of json[0]) {
    if (Array.isArray(part) && typeof part[0] === 'string') {
      segments.push(part[0])
    }
  }
  const combined = segments.join('').trim()
  return combined.length > 0 ? combined : null
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const cap = Math.max(1, Math.min(maxConcurrency, items.length))
  const results = new Array<R>(items.length)
  let nextIdx = 0

  const runners = Array.from({ length: cap }, async () => {
    while (true) {
      const idx = nextIdx
      nextIdx += 1
      if (idx >= items.length) break
      results[idx] = await worker(items[idx], idx)
    }
  })

  await Promise.all(runners)
  return results
}

export class RealtimeTranslationService {
  private cacheStore: TranslationCacheStore
  private readonly fetcher: typeof fetch
  private aiTranslate: AiTranslateFn | null
  private readonly timeoutMs: number
  private readonly maxConcurrency: number
  private readonly ttlMs: number
  private readonly nowFn: () => number
  private readonly inFlight = new Map<string, Promise<TranslateTextResult>>()

  constructor(options: RealtimeTranslationServiceOptions = {}) {
    this.cacheStore = options.cacheStore ?? createInMemoryTranslationCache()
    this.fetcher = options.fetcher ?? globalThis.fetch
    this.aiTranslate = options.aiTranslate ?? null
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TRANSLATION_TIMEOUT_MS
    this.maxConcurrency = Math.max(
      1,
      Math.min(8, options.maxConcurrency ?? DEFAULT_TRANSLATION_MAX_CONCURRENCY)
    )
    this.ttlMs = options.ttlMs ?? TRANSLATION_CACHE_TTL_MS
    this.nowFn = options.nowFn ?? (() => Date.now())
  }

  public setCacheStore(store: TranslationCacheStore | null): void {
    this.cacheStore = store ?? createInMemoryTranslationCache()
  }

  public setAiTranslate(fn: AiTranslateFn | null): void {
    this.aiTranslate = fn
  }

  public async translateText(
    rawText: string,
    targetLocale: TranslationTargetLocale,
    options: {
      enabled?: boolean
      allowNetwork?: boolean
      signal?: AbortSignal
    } = {}
  ): Promise<TranslateTextResult> {
    const originalText = rawText.trim()
    if (!originalText) {
      return {
        originalText,
        translatedText: originalText,
        targetLocale,
        status: 'native',
        provider: 'native'
      }
    }

    // Native language check (already matches target locale under Scheme A)
    if (!needsTranslation(originalText, targetLocale)) {
      return {
        originalText,
        translatedText: originalText,
        targetLocale,
        status: 'native',
        provider: 'native'
      }
    }

    // Layer 1: Deterministic offline financial templates (always enabled, 0ms, offline-safe)
    const l1Result = translateStructuredCatalystTitle(originalText, targetLocale)
    if (l1Result) {
      return {
        originalText,
        translatedText: l1Result,
        targetLocale,
        status: 'l1_template',
        provider: 'l1_template'
      }
    }

    // Layer 2: Persistent SQLite cache (7-day TTL)
    const cacheKey = hashTranslationKey(originalText, targetLocale)
    const cached = this.cacheStore.get(cacheKey)
    if (cached) {
      const updatedMs = Date.parse(cached.updatedAt)
      const isFresh = Number.isFinite(updatedMs) && this.nowFn() - updatedMs <= this.ttlMs
      if (isFresh && cached.translatedText.trim().length > 0) {
        return {
          originalText,
          translatedText: cached.translatedText,
          targetLocale,
          status: 'cached',
          provider: cached.provider
        }
      }
    }

    // Settings kill-switch / offline gate: stop BEFORE any Layer 3 outbound call
    const enabled = options.enabled ?? true
    const allowNetwork = options.allowNetwork ?? true
    if (!enabled || !allowNetwork || options.signal?.aborted) {
      return {
        originalText,
        translatedText: originalText,
        targetLocale,
        status: 'untranslated',
        provider: enabled ? 'offline' : 'disabled'
      }
    }

    const existingPromise = this.inFlight.get(cacheKey)
    if (existingPromise) {
      return existingPromise
    }

    const task = this.executeLayer3(originalText, targetLocale, cacheKey, options.signal)
    this.inFlight.set(cacheKey, task)
    try {
      return await task
    } finally {
      this.inFlight.delete(cacheKey)
    }
  }

  private async executeLayer3(
    originalText: string,
    targetLocale: TranslationTargetLocale,
    cacheKey: string,
    signal?: AbortSignal
  ): Promise<TranslateTextResult> {
    const { protectedText, tokens } = protectUsStockNamesForTranslation(originalText)
    let rawTranslated: string | null = null
    let provider = 'fallback'

    // L3 Priority 1: User-configured local Ollama / OpenAI-compatible AI endpoint (if wired)
    if (this.aiTranslate) {
      const aiController = new AbortController()
      const timer = setTimeout(() => aiController.abort(), this.timeoutMs)
      const onParentAbort = () => aiController.abort()
      signal?.addEventListener('abort', onParentAbort, { once: true })
      try {
        const res = await this.aiTranslate({
          protectedText,
          targetLocale,
          signal: aiController.signal
        })
        if (res && res.trim().length > 0) {
          rawTranslated = res.trim()
          provider = 'local_ai'
        }
      } catch {
        // Fall through gracefully to zero-config public translators
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onParentAbort)
      }
    }

    // L3 Priority 2a: China-reachable MyMemory public read-only HTTPS endpoint
    if (!rawTranslated && !signal?.aborted) {
      try {
        const mm = await translateViaMyMemory(
          protectedText,
          targetLocale,
          this.fetcher,
          this.timeoutMs,
          signal
        )
        if (mm) {
          rawTranslated = mm
          provider = 'mymemory'
        }
      } catch {
        // Fall through to global fallback
      }
    }

    // L3 Priority 2b: Global Google Translate public gtx endpoint fallback
    if (!rawTranslated && !signal?.aborted) {
      try {
        const gg = await translateViaGooglePublic(
          protectedText,
          targetLocale,
          this.fetcher,
          this.timeoutMs,
          signal
        )
        if (gg) {
          rawTranslated = gg
          provider = 'google_public'
        }
      } catch {
        // Graceful untranslated fallback
      }
    }

    if (!rawTranslated) {
      return {
        originalText,
        translatedText: originalText,
        targetLocale,
        status: 'untranslated',
        provider: 'fallback'
      }
    }

    const restored = restoreProtectedUsStockNames(rawTranslated, tokens).trim() || originalText
    this.cacheStore.set({
      cacheKey,
      sourceHash: hashTranslationSource(originalText),
      targetLocale,
      translatedText: restored,
      provider,
      updatedAt: new Date(this.nowFn()).toISOString()
    })

    return {
      originalText,
      translatedText: restored,
      targetLocale,
      status: 'translated',
      provider
    }
  }

  public async translateItems(
    items: readonly TranslatableTextItem[],
    targetLocale: TranslationTargetLocale,
    options: {
      enabled?: boolean
      allowNetwork?: boolean
      signal?: AbortSignal
    } = {}
  ): Promise<TranslatedItemOutput[]> {
    return runWithConcurrency(items, this.maxConcurrency, async (item) => {
      const origTitle = item.title.trim()
      const origSummary = item.summary?.trim() ? item.summary.trim() : null

      const titleRes = await this.translateText(origTitle, targetLocale, options)
      let summaryRes: TranslateTextResult | null = null
      if (origSummary) {
        summaryRes = await this.translateText(origSummary, targetLocale, options)
      }

      const combinedStatus: ContentTranslationStatus =
        titleRes.status === 'translated' || summaryRes?.status === 'translated'
          ? 'translated'
          : titleRes.status === 'cached' || summaryRes?.status === 'cached'
            ? 'cached'
            : titleRes.status === 'l1_template' || summaryRes?.status === 'l1_template'
              ? 'l1_template'
              : titleRes.status === 'untranslated' || summaryRes?.status === 'untranslated'
                ? 'untranslated'
                : 'native'

      return {
        id: item.id,
        originalTitle: origTitle,
        originalSummary: origSummary,
        translatedTitle: titleRes.translatedText,
        translatedSummary: summaryRes ? summaryRes.translatedText : null,
        translationLocale: targetLocale,
        translationStatus: combinedStatus
      }
    })
  }
}

export function createRealtimeTranslationService(
  options: RealtimeTranslationServiceOptions = {}
): RealtimeTranslationService {
  return new RealtimeTranslationService(options)
}
