import { rendererI18n } from '../../i18n/instance'
import { Component, type ErrorInfo, type ReactNode } from 'react'
import { AlertTriangle, Minus, RefreshCw, RotateCcw, X } from 'lucide-react'
import { useAppStore } from '../../stores/useAppStore'

const SAFE_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'ReferenceError',
  'RangeError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'DOMException',
  'AbortError'
])

/**
 * Extracts ONLY an allowlisted error class name so financial amounts, holdings,
 * or filesystem paths can never leak into crash fallback surfaces.
 */
export function classifySafeUiErrorTag(error: unknown): string {
  if (error instanceof Error && SAFE_ERROR_NAMES.has(error.name)) {
    return error.name
  }
  return 'RenderError'
}

export interface AppErrorBoundaryProps {
  children: ReactNode
}

interface AppErrorBoundaryState {
  hasError: boolean
  safeErrorTag: string
}

export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  public state: AppErrorBoundaryState = {
    hasError: false,
    safeErrorTag: 'RenderError'
  }

  public static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      hasError: true,
      safeErrorTag: classifySafeUiErrorTag(error)
    }
  }

  public componentDidCatch(error: Error, _info: ErrorInfo): void {
    // Report ONLY allowlisted error class tag + activeView (zero raw stack/amounts/paths).
    try {
      const activeView = useAppStore.getState().activeView
      void window.folioApi?.reportRendererError?.({
        code: classifySafeUiErrorTag(error),
        kind: 'renderer_ui_error',
        activeView
      })
    } catch {
      // Never throw inside error boundary
    }
  }

  private readonly handleResetView = (): void => {
    this.setState({ hasError: false, safeErrorTag: 'RenderError' })
  }

  private readonly handleReloadWindow = (): void => {
    window.location.reload()
  }

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children
    }

    const t = rendererI18n.getFixedT(null, 'shell')
    return (
      <div
        className="flex h-full w-full flex-col overflow-hidden"
        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
      >
        <header
          className="app-drag flex shrink-0 items-center justify-between border-b pl-3 select-none"
          style={{
            height: 'var(--titlebar-height)',
            backgroundColor: 'var(--bg-chrome)',
            borderColor: 'var(--border-hairline)'
          }}
        >
          <span className="text-[13px] font-semibold tracking-[-0.015em]">{t('common:appName')}</span>
          <div className="app-no-drag flex h-full items-center">
            <button
              type="button"
              onClick={() => void window.folioApi?.minimizeWindow?.()}
              aria-label={t('window.minimizeLabel')}
              title={t('window.minimize')}
              className="flex h-full w-11 items-center justify-center transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <Minus size={14} strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => void window.folioApi?.closeWindow?.()}
              aria-label={t('window.closeLabel')}
              title={t('window.close')}
              className="flex h-full w-11 items-center justify-center transition-colors hover:bg-[var(--btn-danger-hover-bg)] hover:text-[var(--btn-danger-hover-ink)]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </div>
        </header>

        <main className="flex flex-1 items-center justify-center p-6">
          <section
            role="alert"
            className="w-full max-w-[460px] rounded-[var(--radius-lg)] border p-6"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
              boxShadow: 'var(--shadow-sm)'
            }}
          >
            <div className="mb-4 flex items-center gap-3">
              <div
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--radius-md)] border"
                style={{
                  backgroundColor: 'var(--status-danger-soft)',
                  borderColor: 'var(--status-danger-border)',
                  color: 'var(--status-danger)'
                }}
              >
                <AlertTriangle size={18} strokeWidth={1.85} />
              </div>
              <div>
                <h1 className="text-[15px] font-semibold">{t('crash.title')}</h1>
                <p className="text-[12px]" style={{ color: 'var(--ink-muted)' }}>
                  {t('crash.safe')}
                </p>
              </div>
            </div>

            <p className="mb-4 text-[13px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {t('crash.hint')}
            </p>

            <div
              className="mb-5 flex items-center justify-between rounded-[var(--radius-sm)] border px-3 py-2 text-[12px]"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--ink-secondary)'
              }}
            >
              <span>{t('diagnostic')}</span>
              <code className="font-mono text-[12px]" style={{ color: 'var(--ink-primary)' }}>
                UI_{this.state.safeErrorTag}
              </code>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button type="button" onClick={this.handleResetView} className="fv-btn">
                <RotateCcw size={14} strokeWidth={1.75} />
                <span>{t('crash.retry')}</span>
              </button>
              <button
                type="button"
                onClick={this.handleReloadWindow}
                className="fv-btn fv-btn-primary"
              >
                <RefreshCw size={14} strokeWidth={1.85} />
                <span>{t('crash.reload')}</span>
              </button>
            </div>
          </section>
        </main>
      </div>
    )
  }
}
