import { describe, expect, it } from 'vitest'
import { createAppStore } from '../../src/renderer/stores/useAppStore'
import { UI_ZOOM_PCT_OPTIONS, type UiZoomPct } from '../../src/renderer/stores/slices/sharedTypes'

describe('v1.8.1 Renderer Store — Experience Mode & UI Zoom Preferences', () => {
  it('defaults uiExperienceMode to simple, toggles cleanly to pro, and clamps uiZoomPct to allowed options', () => {
    const store = createAppStore(() => undefined)

    expect(store.getState().uiExperienceMode).toBe('simple')
    store.getState().setUiExperienceMode('pro')
    expect(store.getState().uiExperienceMode).toBe('pro')
    store.getState().setUiExperienceMode('simple')
    expect(store.getState().uiExperienceMode).toBe('simple')

    expect(UI_ZOOM_PCT_OPTIONS).toEqual([90, 100, 110, 125])
    expect(store.getState().uiZoomPct).toBe(100)
    store.getState().setUiZoomPct(125)
    expect(store.getState().uiZoomPct).toBe(125)
    store.getState().setUiZoomPct(90)
    expect(store.getState().uiZoomPct).toBe(90)
    // Out-of-range zoom values must clamp safely to 100
    store.getState().setUiZoomPct(250 as unknown as UiZoomPct)
    expect(store.getState().uiZoomPct).toBe(100)
  })
})
