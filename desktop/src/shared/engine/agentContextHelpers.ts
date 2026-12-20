// Lightweight pure helpers extracted from agentContext.ts so renderer store slices
// never pull heavy backend audit/attribution/ledger engines into eager boot chunks.

import type { AgentDataSharingMode, AgentPrivacyMode } from '../types/domain'

export const WATCHLIST_AUTO_BATCH_SIZE = 8
export const WATCHLIST_IPC_MAX_SYMBOLS = 30

export function chunkWatchlistSymbols(
  symbols: readonly string[],
  chunkSize = WATCHLIST_AUTO_BATCH_SIZE
): string[][] {
  const deduped = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter(Boolean))
  )
  if (deduped.length === 0) return []
  const size = Math.max(1, Math.min(WATCHLIST_IPC_MAX_SYMBOLS, Math.trunc(chunkSize)))
  const chunks: string[][] = []
  for (let i = 0; i < deduped.length; i += size) {
    chunks.push(deduped.slice(i, i + size))
  }
  return chunks
}

/**
 * Resolves effective privacy flags from explicit overrides and fallback includeAmounts.
 * Note: `privacyRatioOnly === true` or `dataSharingMode === 'redacted'` ALWAYS forces ratio-only mode.
 */
export function resolveAgentPrivacyFlags(
  input?: {
    includeAmounts?: boolean
    privacyRatioOnly?: boolean
    dataSharingMode?: AgentDataSharingMode
  },
  fallbackIncludeAmounts = false
): { includeAmounts: boolean; privacyRatioOnly: boolean; privacyMode: AgentPrivacyMode } {
  const privacyRatioOnly =
    input?.privacyRatioOnly === true || input?.dataSharingMode === 'redacted'
      ? true
      : input?.includeAmounts === false
        ? true
        : input?.privacyRatioOnly === false ||
            input?.includeAmounts === true ||
            input?.dataSharingMode === 'full'
          ? false
          : !fallbackIncludeAmounts
  return {
    includeAmounts: !privacyRatioOnly,
    privacyRatioOnly,
    privacyMode: privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts'
  }
}
