import { StrictMode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { createRoot } from 'react-dom/client'
import { getAppLocale, normalizeLocale, type AppLocale } from '@shared/i18n/runtime'
import { rendererI18n, setRendererLocale } from './i18n'
import './styles/globals.css'
import App from './App'
import { AppErrorBoundary } from './components/common/AppErrorBoundary'

async function resolveInitialLocale(): Promise<AppLocale> {
  try {
    const api = (
      window as unknown as {
        folioApi?: {
          getLocale?: () => Promise<{ ok?: boolean; data?: { resolvedLocale?: AppLocale } }>
        }
      }
    ).folioApi
    if (typeof api?.getLocale === 'function') {
      const res = await api.getLocale()
      if (res?.ok && (res.data?.resolvedLocale === 'en' || res.data?.resolvedLocale === 'zh-CN')) {
        return res.data.resolvedLocale
      }
    }
  } catch {
    // Fall back to navigator/default locale if preload is unavailable
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return normalizeLocale(navigator.language)
  }
  return getAppLocale()
}

async function bootRenderer(): Promise<void> {
  const initialLocale = await resolveInitialLocale()
  await setRendererLocale(initialLocale)
  const rootElement = document.getElementById('root')
  if (rootElement) {
    createRoot(rootElement).render(
      <StrictMode>
        <AppErrorBoundary>
          <I18nextProvider i18n={rendererI18n}>
            <App />
          </I18nextProvider>
        </AppErrorBoundary>
      </StrictMode>
    )
  }
}

void bootRenderer()
