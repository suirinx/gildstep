import { getAppLocale, resources, type AppLocale } from '@shared/i18n'
import type { IpcErrorCode } from '@shared/types/ipc'

// IPC diagnostics can include account IDs, paths or unmasked balances. Only display localized copy.
export function ipcErrorText(code: IpcErrorCode, locale: AppLocale = getAppLocale()): string {
  if (code === 'DEMO_DISABLED') {
    return locale === 'en'
      ? 'Demo mode is disabled in Gildstep production builds.'
      : '星阶正式版已移除演示账本，始终直接操作您的本地真实账本。'
  }
  const messages = resources[locale].errors.ipc as Partial<Record<IpcErrorCode, string>>
  return (Object.hasOwn(messages, code) ? messages[code] : undefined) ??
    messages.INTERNAL_ERROR ??
    'Internal error'
}
