// Preloads both locale catalogs synchronously for Vitest SSR / unit tests so
// `renderToStaticMarkup` and synchronous `setRendererLocale()` calls never suspend.
// Production Electron builds never include this file and lazy-load only the active locale.
import { resources } from '../../src/shared/i18n'
import {
  registerRendererLocaleBundle,
  type LocaleResourceBundle
} from '../../src/renderer/i18n/instance'

registerRendererLocaleBundle('en', resources.en as unknown as LocaleResourceBundle)
registerRendererLocaleBundle('zh-CN', resources['zh-CN'] as unknown as LocaleResourceBundle)
