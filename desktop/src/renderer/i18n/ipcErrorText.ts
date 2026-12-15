import { getAppLocale, resources, type AppLocale } from '@shared/i18n'
import type { IpcErrorCode } from '@shared/types/ipc'

// IPC diagnostics can include account IDs, paths or unmasked balances. Only display localized copy.
export function ipcErrorText(code: IpcErrorCode, locale: AppLocale = getAppLocale()): string {
  const messages: Record<IpcErrorCode, string> = resources[locale].errors.ipc
  return Object.hasOwn(messages, code) ? messages[code] : messages.INTERNAL_ERROR
}
