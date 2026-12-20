import { getAppLocale, tShared, type AppLocale } from '../../shared/i18n/core'
import type { ProfileId } from '../../shared/types/domain'

export type SafeNotificationCategory =
  | 'obligation_due'
  | 'obligation_overdue'
  | 'shortfall'
  | 'alert'
  | 'market_close_reminder'

export interface SafeNotificationRequest {
  category: SafeNotificationCategory
  /** Number of grouped items (>= 1); NEVER a monetary amount. */
  itemCount?: number
  /**
   * Optional internal diagnostic/audit field that may be present on caller objects;
   * STRICTLY IGNORED by the OS notification payload builder!
   */
  unsafeMetaForAuditOnly?: string
}

export interface SafeNotificationPayload {
  title: string
  body: string
}

export interface OsNotificationInstanceLike {
  show: () => void
  on?: (event: 'click', listener: () => void) => void
}

export interface OsNotificationFactory {
  isSupported: () => boolean
  create: (options: { title: string; body: string; silent?: boolean }) => OsNotificationInstanceLike
}

export interface PrivacyNotifierOptions {
  getActiveProfile: () => ProfileId
  notificationFactory: OsNotificationFactory
  onNotificationClick?: (category: SafeNotificationCategory) => void
}

export interface NotifyDispatchResult {
  dispatched: boolean
  suppressedReason?: 'demo_profile' | 'unsupported'
  payload: SafeNotificationPayload
}

const FORBIDDEN_NOTIFICATION_PATTERNS: readonly RegExp[] = [
  /[¥￥$€£₩]/,
  /\b(?:HK\$|US\$|S\$|JP¥|CNY|USD|HKD|EUR|JPY|GBP|SGD|KRW)\b/i,
  /\d{1,3}(?:,\d{3})+/, // grouped monetary figures like 12,400
  /\d+\.\d+/ // decimal monetary amounts like 123.45
]

/**
 * Verifies that a notification title & body contain ZERO monetary figures or currency symbols.
 * Throws defensively if any caller tries to violate Spec §5.3 privacy bounds.
 */
export function assertNotificationPrivacySafe(payload: SafeNotificationPayload): void {
  const combined = `${payload.title} ${payload.body}`
  for (const pattern of FORBIDDEN_NOTIFICATION_PATTERNS) {
    if (pattern.test(combined)) {
      throw new Error(
        `Privacy violation: OS notification payload matched forbidden monetary pattern (${pattern.source})`
      )
    }
  }
}

/**
 * Builds strictly generic, privacy-safe Windows notification copy (Spec §5.3).
 * Never embeds account names, card last-4 digits, bill amounts, or currency symbols.
 */
export function buildSafeNotificationPayload(
  request: SafeNotificationRequest,
  locale: AppLocale = getAppLocale()
): SafeNotificationPayload {
  const rawCount = request.itemCount ?? 1
  const count = Number.isInteger(rawCount) && rawCount > 0 ? Math.min(rawCount, 99) : 1

  const keys: Record<SafeNotificationCategory, string> = {
    obligation_due: 'obligations',
    obligation_overdue: 'obligations',
    shortfall: 'gap',
    alert: 'events',
    market_close_reminder: 'closed'
  }
  const payload: SafeNotificationPayload = {
    title: tShared(locale, 'alerts:systemTitle'),
    body: tShared(locale, 'alerts:' + keys[request.category], { count })
  }

  assertNotificationPrivacySafe(payload)
  return payload
}

/**
 * Privacy-safe Windows notification dispatcher (Spec §3.1 & §5.3):
 * - Always formats generic copy free of monetary amounts or currency symbols.
 * - Automatically suppresses OS notifications whenever active profile is `'demo'`.
 */
export class PrivacyNotifier {
  private readonly getActiveProfile: () => ProfileId
  private readonly notificationFactory: OsNotificationFactory
  private readonly onNotificationClick?: (category: SafeNotificationCategory) => void

  constructor(options: PrivacyNotifierOptions) {
    this.getActiveProfile = options.getActiveProfile
    this.notificationFactory = options.notificationFactory
    this.onNotificationClick = options.onNotificationClick
  }

  public notify(request: SafeNotificationRequest): NotifyDispatchResult {
    const payload = buildSafeNotificationPayload(request)

    if (this.getActiveProfile() === 'demo') {
      return {
        dispatched: false,
        suppressedReason: 'demo_profile',
        payload
      }
    }

    if (!this.notificationFactory.isSupported()) {
      return {
        dispatched: false,
        suppressedReason: 'unsupported',
        payload
      }
    }

    const notification = this.notificationFactory.create({
      title: payload.title,
      body: payload.body
    })

    if (this.onNotificationClick && typeof notification.on === 'function') {
      notification.on('click', () => {
        this.onNotificationClick?.(request.category)
      })
    }

    notification.show()
    return {
      dispatched: true,
      payload
    }
  }
}
