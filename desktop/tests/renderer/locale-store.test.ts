import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppStore } from '../../src/renderer/stores/useAppStore'
import { rendererI18n, setRendererLocale } from '../../src/renderer/i18n'
import type { LocaleState } from '../../src/shared/i18n/types'
import type { FolioApi, IpcResult } from '../../src/shared/types/ipc'

const english: LocaleState = { preference: 'en', resolvedLocale: 'en', systemLocale: 'zh-CN' }
const system: LocaleState = { preference: 'system', resolvedLocale: 'zh-CN', systemLocale: 'zh-CN' }

afterEach(() => {
  vi.unstubAllGlobals()
  setRendererLocale('zh-CN')
})

describe('renderer language state', () => {
  it('reads language when locked, applies the main-process locale and rejects writes while locked', async () => {
    const doc = { documentElement: { lang: '' }, title: '' }
    vi.stubGlobal('document', doc)
    const api = {
      getLocale: vi.fn(async () => ({ ok: true, data: english })),
      setLocale: vi.fn(async () => ({ ok: true, data: system }))
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    store.setState({ security: { ...store.getState().security, isLocked: true } })
    await store.getState().loadLocale()
    expect(doc.documentElement.lang).toBe('en')
    expect(rendererI18n.language).toBe('en')
    expect(store.getState().localeState).toEqual(english)
    expect(await store.getState().setLocale('system')).toBe(false)
    expect(api.setLocale).not.toHaveBeenCalled()
    store.setState({ security: { ...store.getState().security, isLocked: false } })
    expect(await store.getState().setLocale('system')).toBe(true)
    expect(store.getState().localeState).toEqual(system)
    expect(doc.documentElement.lang).toBe('zh-CN')
  })

  it('ignores stale startup reads and keeps the last confirmed preference if a save fails', async () => {
    let finish!: (result: IpcResult<LocaleState>) => void
    const read = new Promise<IpcResult<LocaleState>>((resolve) => { finish = resolve })
    const api = {
      getLocale: () => read,
      setLocale: vi.fn().mockResolvedValueOnce({ ok: true, data: english })
        .mockResolvedValueOnce({ ok: false, error: 'IO_ERROR' })
    }
    const store = createAppStore(() => api as unknown as FolioApi)
    const pending = store.getState().loadLocale()
    expect(await store.getState().setLocale('en')).toBe(true)
    finish({ ok: true, data: system })
    await pending
    expect(await store.getState().setLocale('system')).toBe(false)
    expect(store.getState().localeState).toEqual(english)
    expect(rendererI18n.language).toBe('en')
  })
})
