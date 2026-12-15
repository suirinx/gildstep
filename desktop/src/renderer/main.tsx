import { StrictMode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { rendererI18n } from './i18n'
import { createRoot } from 'react-dom/client'
import './styles/globals.css'
import App from './App'
import { AppErrorBoundary } from './components/common/AppErrorBoundary'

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
