import { getAppLocale, resources, tShared, type AppLocale } from '@shared/i18n'
import type { IpcErrorCode } from '@shared/types/ipc'

// IPC diagnostics can include account IDs, paths or unmasked balances. Only display localized copy.
export function ipcErrorText(code: IpcErrorCode, locale: AppLocale = getAppLocale()): string {
  if (code === 'DEMO_DISABLED') {
    return tShared(locale, 'v1:errors.demoDisabled')
  }
  const messages = resources[locale].errors.ipc as Partial<Record<IpcErrorCode, string>>
  return (Object.hasOwn(messages, code) ? messages[code] : undefined) ??
    messages.INTERNAL_ERROR ??
    'Internal error'
}
