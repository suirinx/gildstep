import { tShared, type AppLocale } from '@shared/i18n/core'
import { ALERT_RULE_KINDS, type AlertEventRecord } from '@shared/types/domain'

// Keep historical alerts immutable. Only regenerate an exact built-in summary from its saved metrics.
export function localizedAlert(event: AlertEventRecord, locale: AppLocale): string {
  if (!event.metricsJson) return event.contextSummary
  try {
    const metrics = JSON.parse(event.metricsJson) as Record<string, unknown>
    const bps = metrics.changeBps ?? metrics.maxAbsDriftBps
    const values = {
      id: metrics.assetId ?? metrics.accountId ?? metrics.groupScopeKey,
      currency: metrics.currency,
      change: typeof bps === 'number' ? (bps / 100).toFixed(2) : undefined
    }
    const previousLocale = locale === 'en' ? 'zh-CN' : 'en'
    for (const kind of ALERT_RULE_KINDS) {
      const key = `alerts:${kind}Detail`
      if (event.contextSummary === tShared(previousLocale, key, values)) {
        return tShared(locale, key, values)
      }
    }
  } catch {
    // Older snapshots can contain an unstructured summary.
  }
  return event.contextSummary
}
