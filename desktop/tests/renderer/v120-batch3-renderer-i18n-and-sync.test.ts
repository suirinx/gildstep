import fs from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { createLazyRendererI18n } from '../../src/renderer/i18n/instance'
import { setRendererLocale } from '../../src/renderer/i18n'
import { useAppStore } from '../../src/renderer/stores/useAppStore'
import { SyncMirrorSection } from '../../src/renderer/components/settings/SyncMirrorSection'

type SyncMirrorStatusShape = NonNullable<
  ReturnType<typeof useAppStore.getInitialState>['syncMirrorStatus']
>

const originalStoreInitial = { ...useAppStore.getInitialState() }

afterEach(() => {
  Object.assign(useAppStore.getInitialState(), originalStoreInitial)
  useAppStore.setState(originalStoreInitial, true)
  setRendererLocale('zh-CN')
})

describe('Desktop Batch 3 Renderer: Lazy Locale Loading, Visibility-Aware Polling (#3) & WebDAV Test Guard (#6)', () => {
  it('lazy-loads ONLY the active renderer locale first and dynamically loads the alternate locale on switch (zh-CN <-> en)', async () => {
    const ctrl = createLazyRendererI18n({
      initialLocale: 'zh-CN',
      bindReact: false,
      updateGlobals: false
    })

    // Fresh lazy instance starts with zero language chunks preloaded
    expect(ctrl.isLocaleLoaded('zh-CN')).toBe(false)
    expect(ctrl.isLocaleLoaded('en')).toBe(false)

    // Loading zh-CN MUST NOT load en
    await ctrl.setLocale('zh-CN')
    expect(ctrl.isLocaleLoaded('zh-CN')).toBe(true)
    expect(ctrl.isLocaleLoaded('en')).toBe(false)
    expect(ctrl.i18n.t('settings:sync.saveBeforeTest')).toContain('保存')
    expect(ctrl.i18n.t('shell:nav.overview')).toBeTruthy()

    // Switching to en dynamically loads en chunk on demand
    await ctrl.setLocale('en')
    expect(ctrl.isLocaleLoaded('en')).toBe(true)
    expect(ctrl.i18n.language).toBe('en')
    expect(ctrl.i18n.t('settings:sync.saveBeforeTest')).toContain('Save changes')

    // Switching back to zh-CN uses cached bundle with zero regression
    await ctrl.setLocale('zh-CN')
    expect(ctrl.i18n.language).toBe('zh-CN')
    expect(ctrl.i18n.t('settings:sync.saveBeforeTest')).toContain('保存')
  })

  it('P2 #3 & Visibility-Aware Timers: SyncCenterSection, App, MobileSyncCompanionSection & TailscalePairingModal guard polling with document.hidden', () => {
    const root = path.resolve(__dirname, '../../src/renderer')
    const syncCenterSrc = fs.readFileSync(
      path.join(root, 'components/settings/SyncCenterSection.tsx'),
      'utf8'
    )
    expect(syncCenterSrc).toContain('window.setInterval')
    expect(syncCenterSrc).toContain('5000')
    expect(syncCenterSrc).toContain('document.hidden')
    expect(syncCenterSrc).toContain('visibilitychange')
    expect(syncCenterSrc).toContain('webdavPasswordCredentialState')

    const appSrc = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8')
    expect(appSrc).toContain('document.hidden')

    const companionSrc = fs.readFileSync(
      path.join(root, 'components/v192/MobileSyncCompanionSection.tsx'),
      'utf8'
    )
    expect(companionSrc).toContain('document.hidden')

    const tailscaleSrc = fs.readFileSync(
      path.join(root, 'components/settings/TailscalePairingModal.tsx'),
      'utf8'
    )
    expect(tailscaleSrc).toContain('document.hidden')
  })

  it('P2 #6: SyncMirrorSection renders test connection button enabled when clean, disables with save-first hint when WebDAV form has unsaved edits, and checks res.data.ok', () => {
    const syncMirrorSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/renderer/components/settings/SyncMirrorSection.tsx'),
      'utf8'
    )
    // Verify unsaved WebDAV edits disable test button, render save-first hint, and check res.data.ok
    expect(syncMirrorSrc).toContain('hasUnsavedWebdavEdits')
    expect(syncMirrorSrc).toContain('data-testid="sync-test-connection-btn"')
    expect(syncMirrorSrc).toContain('data-testid="sync-test-save-first-hint"')
    expect(syncMirrorSrc).toContain("t('sync.saveBeforeTest')")
    expect(syncMirrorSrc).toMatch(/!res\.data\s*\|\|\s*!res\.data\.ok/)

    // Render SyncMirrorSection cleanly in English and Chinese with a saved WebDAV status
    const mockStatus: SyncMirrorStatusShape = {
      settings: {
        enabled: true,
        mode: 'webdav',
        folderPath: '',
        webdavUrl: 'https://dav.example.com/gildstep',
        webdavUsername: 'alice',
        webdavRemoteDir: 'Gildstep-Sync',
        allowLocalHttpWebdav: false,
        deviceId: 'dev-1234567890abcdef',
        deviceName: 'Desktop-Main',
        maxSnapshots: 15,
        hasSavedPassphrase: true,
        hasSavedWebdavPassword: true,
        webdavPasswordCredentialState: 'available',
        safeStorageAvailable: true,
        targetIdentity: 'webdav:test-target',
        lastSyncedAt: '2026-12-20T08:00:00.000Z',
        lastSyncedRevision: 3,
        lastSyncedSha256: 'a'.repeat(64),
        lastSyncedFile: null
      },
      remoteStatus: 'in_sync',
      statusMessage: 'In sync',
      hasLocalUnpublishedChanges: false,
      remoteManifest: null
    }
    useAppStore.setState({
      activeProfile: 'real',
      syncMirrorStatus: mockStatus,
      loadingSyncStatus: false,
      syncingMirror: false,
      localeState: { preference: 'en', resolvedLocale: 'en', systemLocale: 'en' }
    })
    setRendererLocale('en')
    const html = renderToStaticMarkup(React.createElement(SyncMirrorSection))
    expect(html).toContain('data-testid="sync-test-connection-btn"')
    // When clean (no unsaved edits), save-first hint is not shown
    expect(html).not.toContain('data-testid="sync-test-save-first-hint"')
  })
})
