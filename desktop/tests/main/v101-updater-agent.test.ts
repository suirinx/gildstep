import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RESEARCH_ARTIFACT_JSON_SCHEMA } from '../../src/shared/engine/agentContext'
import type { GithubUpdateCheckResult } from '../../src/shared/types/domain'
import type { RunLocalAgentAnalysisResult } from '../../src/shared/types/ipc'
import { DbEngineError, SqliteEngine } from '../../src/main/db/engine'
import { initializeFreshDatabase } from '../../src/main/db/migrations'
import {
  GITHUB_RELEASES_LATEST_URL,
  createUpdateCheckService,
  parseReleaseAssets,
  sanitizeReleaseAssetUrl
} from '../../src/main/services/updateCheckService'
import {
  APP_UPDATE_EXE_MAX_BYTES,
  APP_UPDATE_SETTINGS_FILE_NAME,
  DEFAULT_APP_UPDATE_SETTINGS,
  createAppUpdaterService,
  createElectronSessionFetchAsset,
  isAllowedAppUpdateDownloadUrl,
  parseSha256SumsForAsset,
  type AppUpdaterServiceDeps
} from '../../src/main/services/appUpdaterService'
import {
  AGENT_MAX_CONCURRENT_FOLLOWUPS,
  createLocalAgentService,
  unwrapAgentEnvelope,
  type LocalAgentServiceDeps,
  type PersistAgentResultArgs,
  type SpawnLike
} from '../../src/main/services/agent/localAgentService'

// ---------------------------------------------------------------------------
// Shared fixtures & mock spawn harness
// ---------------------------------------------------------------------------

interface MockSpawnAction {
  stdout?: string
  stderr?: string
  code?: number | null
  error?: Error
  delayMs?: number
  hang?: boolean
  onRun?: (ctx: {
    cmd: string
    args: string[]
    opts: SpawnOptions
    stdinText: string
  }) => void
}

interface RecordedCall {
  cmd: string
  args: string[]
  opts: SpawnOptions
  stdinText: string
}

function makeSpawn(handler: (cmd: string, args: string[], opts: SpawnOptions) => MockSpawnAction) {
  const calls: RecordedCall[] = []
  let nextPid = 61000
  const impl: SpawnLike = ((cmd: string, args: readonly string[] = [], opts: SpawnOptions = {}) => {
    const child = new EventEmitter() as EventEmitter & {
      stdin: PassThrough
      stdout: PassThrough
      stderr: PassThrough
      pid: number
      exitCode: number | null
      killed: boolean
      kill: (sig?: NodeJS.Signals | number) => boolean
    }
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.pid = nextPid++
    child.exitCode = null
    child.killed = false

    const rec: RecordedCall = { cmd, args: [...args], opts, stdinText: '' }
    calls.push(rec)

    const stdinChunks: Buffer[] = []
    child.stdin.on('data', (c: Buffer) => stdinChunks.push(c))

    let closed = false
    const finish = (code: number | null): void => {
      if (closed) return
      closed = true
      child.exitCode = code
      child.stdout.end()
      child.stderr.end()
      child.emit('close', code, null)
    }
    child.kill = () => {
      child.killed = true
      queueMicrotask(() => finish(null))
      return true
    }

    const action = handler(cmd, [...args], opts)

    const trigger = (): void => {
      rec.stdinText = Buffer.concat(stdinChunks).toString('utf8')
      action.onRun?.({ cmd, args: [...args], opts, stdinText: rec.stdinText })
      if (action.error) {
        child.emit('error', action.error)
        return
      }
      if (action.hang) {
        opts.signal?.addEventListener('abort', () => {
          queueMicrotask(() => finish(null))
        })
        return
      }
      const emit = (): void => {
        if (action.stdout) child.stdout.write(action.stdout)
        if (action.stderr) child.stderr.write(action.stderr)
        finish(action.code ?? 0)
      }
      if (action.delayMs) setTimeout(emit, action.delayMs)
      else queueMicrotask(emit)
    }

    if (opts.stdio && Array.isArray(opts.stdio) && opts.stdio[0] === 'pipe') {
      child.stdin.on('finish', trigger)
    } else {
      queueMicrotask(trigger)
    }

    return child as unknown as ChildProcess
  }) as unknown as SpawnLike

  return { impl, calls }
}

const VALID_ARTIFACT = {
  schemaVersion: 1,
  title: 'Claude Code 组合体检报告',
  summary: '资产配置稳健，现金储备充足，建议维持定投节奏。',
  marketRegime: '温和震荡',
  portfolioDiagnosis: ['核心宽基占比合理'],
  actionPlan: ['维持核心定投计划'],
  riskWarnings: ['留意美股估值波动'],
  signals: [
    {
      symbol: '510300',
      name: '沪深300ETF',
      market: 'CN_ETF',
      rawScore: 78,
      rawAction: 'buy',
      confidence: 'high',
      horizonDays: 30,
      thesis: '估值仍具安全边际',
      catalysts: ['盈利修复'],
      risks: ['宏观需求波动'],
      invalidationCondition: '跌破 3.50',
      entryPriceScaled: 4_100_000,
      targetPriceScaled: 4_700_000,
      stopLossPriceScaled: 3_600_000
    }
  ],
  disclaimer: '仅供参考，不构成投资建议。'
}

function sha256Hex(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase()
}

// ---------------------------------------------------------------------------
// 1. updateCheckService: Release Asset URL Parsing & Strict Validation
// ---------------------------------------------------------------------------

describe('v1.0.1 updateCheckService release asset parsing', () => {
  it('parses Gildstep-Setup-*.exe, Gildstep-*-portable.exe, and SHA256SUMS.txt URLs cleanly', async () => {
    const setupUrl =
      'https://github.com/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe'
    const portableUrl =
      'https://github.com/suirinx/gildstep/releases/download/v1.0.1/Gildstep-1.0.1-portable.exe'
    const sumsUrl =
      'https://github.com/suirinx/gildstep/releases/download/v1.0.1/SHA256SUMS.txt'

    const svc = createUpdateCheckService({
      getCurrentVersion: () => '1.0.0',
      platform: 'win32',
      fetchJson: async () => ({
        status: 200,
        finalUrl: GITHUB_RELEASES_LATEST_URL,
        bodyText: JSON.stringify({
          tag_name: 'v1.0.1',
          name: 'Gildstep 1.0.1',
          html_url: 'https://github.com/suirinx/gildstep/releases/tag/v1.0.1',
          published_at: '2026-12-14T08:00:00Z',
          body: 'Auto-updater and Claude Code native support.',
          draft: false,
          assets: [
            { name: 'Gildstep-Setup-1.0.1.exe', browser_download_url: setupUrl },
            { name: 'Gildstep-1.0.1-portable.exe', browser_download_url: portableUrl },
            { name: 'SHA256SUMS.txt', browser_download_url: sumsUrl }
          ]
        })
      })
    })

    const res = await svc.checkForUpdate()
    expect(res.status).toBe('update_available')
    expect(res.updateAvailable).toBe(true)
    expect(res.latestVersion).toBe('1.0.1')
    expect(res.installerAssetName).toBe('Gildstep-Setup-1.0.1.exe')
    expect(res.installerAssetUrl).toBe(setupUrl)
    expect(res.portableAssetName).toBe('Gildstep-1.0.1-portable.exe')
    expect(res.portableAssetUrl).toBe(portableUrl)
    expect(res.sha256SumsUrl).toBe(sumsUrl)
  })

  it('strictly rejects untrusted hosts, http, credentials, ports, wrong paths, and path traversal in asset URLs', async () => {
    const badUrls = [
      'http://github.com/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://evil.example.com/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://user:pass@github.com/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://github.com:8443/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://github.com:443/suirinx/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://github.com/attacker/gildstep/releases/download/v1.0.1/Gildstep-Setup-1.0.1.exe',
      'https://github.com/suirinx/gildstep/releases/download/%2e%2e/evil/Gildstep-Setup-1.0.1.exe'
    ]
    for (const url of badUrls) {
      expect(sanitizeReleaseAssetUrl(url)).toBeNull()
    }

    const parsed = parseReleaseAssets([
      {
        name: 'Gildstep-Setup-1.0.1.exe',
        browser_download_url: 'https://evil.example.com/Gildstep-Setup-1.0.1.exe'
      },
      {
        name: 'Gildstep-1.0.1-portable.exe',
        browser_download_url: 'https://github.com:8443/suirinx/gildstep/releases/download/v1.0.1/Gildstep-1.0.1-portable.exe'
      },
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: 'http://github.com/suirinx/gildstep/releases/download/v1.0.1/SHA256SUMS.txt'
      }
    ])

    expect(parsed).toEqual({
      installerAssetName: null,
      installerAssetUrl: null,
      portableAssetName: null,
      portableAssetUrl: null,
      sha256SumsUrl: null
    })
  })
})

// ---------------------------------------------------------------------------
// 2. appUpdaterService: SHA-256 Verification, Tamper Rejection, Backup & NSIS/Portable
// ---------------------------------------------------------------------------

describe('v1.0.1 appUpdaterService', () => {
  let workDir: string
  let securityDir: string
  let updatesDir: string

  const SETUP_NAME = 'Gildstep-Setup-1.0.1.exe'
  const PORTABLE_NAME = 'Gildstep-1.0.1-portable.exe'
  const SETUP_URL = `https://github.com/suirinx/gildstep/releases/download/v1.0.1/${SETUP_NAME}`
  const PORTABLE_URL = `https://github.com/suirinx/gildstep/releases/download/v1.0.1/${PORTABLE_NAME}`
  const SUMS_URL = 'https://github.com/suirinx/gildstep/releases/download/v1.0.1/SHA256SUMS.txt'

  function makeAvailableCheck(overrides: Partial<GithubUpdateCheckResult> = {}): GithubUpdateCheckResult {
    return {
      currentVersion: '1.0.0',
      latestVersion: '1.0.1',
      updateAvailable: true,
      releaseName: 'Gildstep 1.0.1',
      releaseUrl: 'https://github.com/suirinx/gildstep/releases/tag/v1.0.1',
      publishedAt: '2026-12-14T08:00:00.000Z',
      releaseNotesSummary: 'Release 1.0.1',
      checkedAt: '2026-12-14T08:05:00.000Z',
      status: 'update_available',
      errorMessage: null,
      installerAssetName: SETUP_NAME,
      installerAssetUrl: SETUP_URL,
      portableAssetName: PORTABLE_NAME,
      portableAssetUrl: PORTABLE_URL,
      sha256SumsUrl: SUMS_URL,
      ...overrides
    }
  }

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v101-updater-'))
    securityDir = path.join(workDir, 'security')
    updatesDir = path.join(workDir, 'updates')
    fs.mkdirSync(securityDir, { recursive: true })
    fs.mkdirSync(updatesDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true })
  })

  function makeUpdater(overrides: Partial<AppUpdaterServiceDeps> = {}) {
    return createAppUpdaterService({
      securityDir,
      updatesDir,
      platform: 'win32',
      isPortableRuntime: () => false,
      checkForUpdate: async () => makeAvailableCheck(),
      now: () => new Date('2026-12-14T08:10:00.000Z'),
      ...overrides
    })
  }

  it('never offers draft or prerelease builds, or packages from a different edition', async () => {
    for (const values of [{ draft: true }, { prerelease: true }, { tag_name: 'v1.1.0-rc.1' }]) {
      const svc = createUpdateCheckService({
        getCurrentVersion: () => '1.0.0',
        fetchJson: async () => ({ status: 200, finalUrl: GITHUB_RELEASES_LATEST_URL,
          bodyText: JSON.stringify({ tag_name: 'v1.1.0', ...values }) })
      })
      expect((await svc.checkForUpdate()).updateAvailable).toBe(false)
    }
    const assets = [{ name: SETUP_NAME, browser_download_url: SETUP_URL }]
    expect(parseReleaseAssets(assets, '1.0.1', true, 'win32').installerAssetUrl).toBeNull()
    expect(parseReleaseAssets(assets, '1.1.0', false, 'win32').installerAssetUrl).toBeNull()
    expect(parseReleaseAssets([{ name: SETUP_NAME.replace('Gildstep', 'GildstepLab'),
      browser_download_url: SETUP_URL.replace('Gildstep-', 'GildstepLab-') }], '1.0.1', true, 'win32').installerAssetName).toBe('GildstepLab-Setup-1.0.1.exe')
  })

  it('does not downgrade on a forced refresh or download a mislabeled file', async () => {
    for (const check of [makeAvailableCheck({ updateAvailable: false, currentVersion: '1.1.0' }),
      makeAvailableCheck({ installerAssetUrl: PORTABLE_URL }),
      makeAvailableCheck({ sha256SumsUrl: SUMS_URL.replace('v1.0.1', 'v1.0.0') })]) {
      const fetchAsset = vi.fn()
      const svc = makeUpdater({ fetchAsset, checkForUpdate: async () => check })
      expect((await svc.downloadUpdate({ force: true })).download.sha256Verified).toBe(false)
      expect(fetchAsset).not.toHaveBeenCalled()
    }
  })

  it.each(['missing-backup', 'changed-during-backup', 'folder-refused', 'installer-failed'])(
    'reports %s without quitting or claiming success', async (issue) => {
      const portable = issue === 'folder-refused'
      const name = portable ? PORTABLE_NAME : SETUP_NAME
      const payload = Buffer.from('MZ-valid-fixture')
      const quit = vi.fn()
      const svc = makeUpdater({
        isPortableRuntime: () => portable,
        fetchAsset: async url => url === SUMS_URL ? Buffer.from(sha256Hex(payload) + '  ' + name) : payload,
        createPreUpgradeBackup: async () => {
          if (issue === 'changed-during-backup') fs.writeFileSync(path.join(updatesDir, name), 'changed')
          return issue === 'missing-backup' ? null : 'ledger-backup.db'
        },
        openFolder: async () => 'could not open',
        spawnInstaller: async () => { if (issue === 'installer-failed') throw new Error('unavailable') },
        requestQuit: quit
      })
      await svc.downloadUpdate()
      const res = await svc.installUpdate()
      expect(res.launched).toBe(false)
      expect(res.folderOpened).not.toBe(true)
      expect(quit).not.toHaveBeenCalled()
      expect(svc.getState().download.errorMessage).toBeTruthy()
      if (issue === 'changed-during-backup') expect(svc.getState().download.sha256Verified).toBe(false)
    })

  it('persists AppUpdateSettings atomically in <securityDir>/update-settings.json', () => {
    const svc = makeUpdater()
    expect(svc.getState().settings).toEqual(DEFAULT_APP_UPDATE_SETTINGS)

    const next = svc.setSettings({ autoCheckOnStartup: false, autoDownloadUpdates: true })
    expect(next.settings).toEqual({
      autoCheckOnStartup: false,
      autoDownloadUpdates: true
    })

    const persistedFile = path.join(securityDir, APP_UPDATE_SETTINGS_FILE_NAME)
    expect(fs.existsSync(persistedFile)).toBe(true)
    expect(JSON.parse(fs.readFileSync(persistedFile, 'utf8'))).toEqual({
      autoCheckOnStartup: false,
      autoDownloadUpdates: true
    })

    // Fresh instance reloads persisted settings cleanly
    expect(makeUpdater().getState().settings).toEqual({
      autoCheckOnStartup: false,
      autoDownloadUpdates: true
    })
  })

  it('enforces download host allowlist and redirect cap on Electron session transport', async () => {
    expect(isAllowedAppUpdateDownloadUrl(SETUP_URL)).toBe(true)
    expect(
      isAllowedAppUpdateDownloadUrl(
        'https://objects.githubusercontent.com/github-production-release-asset/12345'
      )
    ).toBe(true)
    expect(
      isAllowedAppUpdateDownloadUrl(
        'https://release-assets.githubusercontent.com/github-production-release-asset/67890'
      )
    ).toBe(true)
    expect(isAllowedAppUpdateDownloadUrl('https://evil.example.com/file.exe')).toBe(false)
    expect(isAllowedAppUpdateDownloadUrl('http://github.com/suirinx/gildstep/releases/download/v1/a.exe')).toBe(false)

    // Redirect from github.com -> release-assets.githubusercontent.com succeeds
    let calls = 0
    const okFetch = createElectronSessionFetchAsset(() => ({
      fetch: async (url) => {
        calls += 1
        if (calls === 1) {
          expect(url).toBe(SETUP_URL)
          return new Response(null, {
            status: 302,
            headers: {
              location: 'https://release-assets.githubusercontent.com/assets/setup.exe'
            }
          })
        }
        return new Response(Buffer.from('MZ-valid-payload'), { status: 200 })
      }
    }))
    const buf = await okFetch(SETUP_URL, { maxBytes: APP_UPDATE_EXE_MAX_BYTES })
    expect(buf.toString('utf8')).toBe('MZ-valid-payload')

    // Redirect to untrusted host is blocked
    const evilFetch = createElectronSessionFetchAsset(() => ({
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example.com/trojan.exe' }
        })
    }))
    await expect(evilFetch(SETUP_URL, { maxBytes: APP_UPDATE_EXE_MAX_BYTES })).rejects.toThrow(
      /unapproved host/i
    )

    // Exceeding max 4 redirects is rejected
    const loopFetch = createElectronSessionFetchAsset(() => ({
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: 'https://objects.githubusercontent.com/hop' }
        })
    }))
    await expect(loopFetch(SETUP_URL, { maxBytes: APP_UPDATE_EXE_MAX_BYTES })).rejects.toThrow(
      /redirect limit/i
    )
  })

  it('downloads installer, verifies SHA-256, runs pre-upgrade hot backup BEFORE launching the interactive installer even with a legacy silent flag, and quits', async () => {
    const installerPayload = Buffer.from('MZ-fake-nsis-installer-binary-v1.0.1')
    const expectedHash = sha256Hex(installerPayload)
    // Verify case-insensitive SHA-256 match (uppercase in SHA256SUMS.txt)
    const sumsContent = `${expectedHash.toUpperCase()}  ${SETUP_NAME}\n${sha256Hex('other')}  ${PORTABLE_NAME}\n`
    expect(parseSha256SumsForAsset(sumsContent, SETUP_NAME)).toBe(expectedHash)

    const order: string[] = []
    let spawnedArgs: { exePath: string; args: string[] } | null = null

    const svc = makeUpdater({
      fetchAsset: async (url, opts) => {
        if (url === SUMS_URL) return Buffer.from(sumsContent, 'utf8')
        if (url === SETUP_URL) {
          opts.onProgress?.(10, installerPayload.byteLength)
          opts.onProgress?.(installerPayload.byteLength, installerPayload.byteLength)
          return installerPayload
        }
        throw new Error(`Unexpected URL: ${url}`)
      },
      createPreUpgradeBackup: async () => {
        order.push('backup')
        return path.join(workDir, 'backups', 'pre-upgrade-20261214.db')
      },
      spawnInstaller: (exePath, args) => {
        order.push('spawn')
        spawnedArgs = { exePath, args }
      },
      requestQuit: () => {
        order.push('quit')
      }
    })

    const downloaded = await svc.downloadUpdate()
    expect(downloaded.download.status).toBe('ready_to_install')
    expect(downloaded.download.sha256Verified).toBe(true)
    expect(downloaded.download.progressPct).toBe(100)
    expect(downloaded.download.downloadedPath).toBe(path.join(updatesDir, SETUP_NAME))
    expect(fs.existsSync(path.join(updatesDir, SETUP_NAME))).toBe(true)
    expect(fs.existsSync(path.join(updatesDir, `${SETUP_NAME}.part`))).toBe(false)

    await svc.checkForUpdate({ force: true })
    expect(svc.getState().download.status).toBe('ready_to_install')
    const installRes = await svc.installUpdate({ silent: true })
    expect(installRes.launched).toBe(true)
    expect(installRes.isPortable).toBe(false)
    expect(installRes.backupPath).toBe(path.join(workDir, 'backups', 'pre-upgrade-20261214.db'))
    expect(installRes.targetPath).toBe(path.join(updatesDir, SETUP_NAME))
    expect(order).toEqual(['backup', 'spawn', 'quit'])
    expect(spawnedArgs).toEqual({
      exePath: path.join(updatesDir, SETUP_NAME),
      args: []
    })
    expect(svc.getState().download.backupPathBeforeUpgrade).toBe(installRes.backupPath)
  })

  it('rejects tampered binary on SHA-256 mismatch and IMMEDIATELY deletes .part file', async () => {
    const legitimatePayload = Buffer.from('MZ-legitimate-v1.0.1')
    const tamperedPayload = Buffer.from('MZ-TAMPERED-MALICIOUS-v1.0.1')
    const sumsContent = `${sha256Hex(legitimatePayload)}  ${SETUP_NAME}\n`

    const spawnSpy = vi.fn()
    const svc = makeUpdater({
      fetchAsset: async (url) => {
        if (url === SUMS_URL) return Buffer.from(sumsContent, 'utf8')
        return tamperedPayload
      },
      spawnInstaller: spawnSpy
    })

    const state = await svc.downloadUpdate()
    expect(state.download.status).toBe('error')
    expect(state.download.sha256Verified).toBe(false)
    expect(state.download.downloadedPath).toBeNull()
    expect(state.download.errorMessage).toMatch(/SHA-256/i)

    // ZERO unverified files may remain on disk
    expect(fs.readdirSync(updatesDir)).toEqual([])

    const installAttempt = await svc.installUpdate({ silent: true })
    expect(installAttempt.launched).toBe(false)
    expect(spawnSpy).not.toHaveBeenCalled()
  })

  it('re-verifies SHA-256 on disk before install and deletes binary if tampered post-download', async () => {
    const validPayload = Buffer.from('MZ-verified-installer')
    const sumsContent = `${sha256Hex(validPayload)}  ${SETUP_NAME}\n`
    const backupSpy = vi.fn(async () => 'backup.db')
    const spawnSpy = vi.fn()

    const svc = makeUpdater({
      fetchAsset: async (url) => (url === SUMS_URL ? Buffer.from(sumsContent, 'utf8') : validPayload),
      createPreUpgradeBackup: backupSpy,
      spawnInstaller: spawnSpy
    })

    const dl = await svc.downloadUpdate()
    expect(dl.download.status).toBe('ready_to_install')
    // Simulate post-download disk tampering before user clicks Install
    fs.writeFileSync(dl.download.downloadedPath!, Buffer.from('CORRUPTED-ON-DISK'))

    const res = await svc.installUpdate({ silent: true })
    expect(res.launched).toBe(false)
    expect(res.targetPath).toBeNull()
    expect(backupSpy).not.toHaveBeenCalled()
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(fs.existsSync(dl.download.downloadedPath!)).toBe(false)
    expect(svc.getState().download.status).toBe('error')
    expect(svc.getState().download.sha256Verified).toBe(false)
  })

  it('on portable runtime downloads portable EXE, runs pre-upgrade backup, opens folder, and NEVER spawns NSIS /S', async () => {
    const portablePayload = Buffer.from('MZ-portable-exe-v1.0.1')
    const sumsContent = `${sha256Hex(portablePayload)}  ${PORTABLE_NAME}\n`
    const requestedUrls: string[] = []
    const order: string[] = []
    const spawnSpy = vi.fn()
    const quitSpy = vi.fn()
    const openFolderSpy = vi.fn(async (dirPath: string) => {
      order.push(`openFolder:${dirPath}`)
      return ''
    })

    const svc = makeUpdater({
      isPortableRuntime: () => true,
      fetchAsset: async (url) => {
        requestedUrls.push(url)
        return url === SUMS_URL ? Buffer.from(sumsContent, 'utf8') : portablePayload
      },
      createPreUpgradeBackup: async () => {
        order.push('backup')
        return path.join(workDir, 'backups', 'portable-pre-upgrade.db')
      },
      spawnInstaller: spawnSpy,
      openFolder: openFolderSpy,
      requestQuit: quitSpy
    })

    const dl = await svc.downloadUpdate()
    expect(dl.download.status).toBe('ready_to_install')
    expect(dl.download.isPortableRuntime).toBe(true)
    expect(dl.download.assetName).toBe(PORTABLE_NAME)
    expect(requestedUrls).toEqual([SUMS_URL, PORTABLE_URL])

    await svc.checkForUpdate({ force: true })
    expect(svc.getState().download.status).toBe('ready_to_install')
    const installRes = await svc.installUpdate({ silent: true })
    expect(installRes.launched).toBe(false)
    expect(installRes.isPortable).toBe(true)
    expect(installRes.backupPath).toBe(path.join(workDir, 'backups', 'portable-pre-upgrade.db'))
    expect(installRes.targetPath).toBe(path.join(updatesDir, PORTABLE_NAME))
    expect(order).toEqual(['backup', `openFolder:${updatesDir}`])
    expect(openFolderSpy).toHaveBeenCalledWith(updatesDir)
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(quitSpy).not.toHaveBeenCalled()
  })

  it('refuses download when release is missing SHA256SUMS.txt or SHA256SUMS.txt exceeds 64 KiB cap, and aborts install if pre-upgrade backup fails', async () => {
    const fetchSpy = vi.fn()
    const missingSumsSvc = makeUpdater({
      checkForUpdate: async () => makeAvailableCheck({ sha256SumsUrl: null }),
      fetchAsset: fetchSpy
    })
    const missingRes = await missingSumsSvc.downloadUpdate()
    expect(missingRes.download.status).toBe('error')
    expect(missingRes.download.sha256Verified).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()

    // Oversized SHA256SUMS.txt (> 64 KiB) rejected before EXE download
    const oversizedSumsSvc = makeUpdater({
      fetchAsset: async (url) => {
        if (url === SUMS_URL) return Buffer.alloc(65 * 1024, 0x61)
        throw new Error('EXE must not be downloaded when SHA256SUMS.txt fails cap')
      }
    })
    const oversizeRes = await oversizedSumsSvc.downloadUpdate()
    expect(oversizeRes.download.status).toBe('error')
    expect(oversizeRes.download.errorMessage).toMatch(/64 KiB/i)

    // Pre-upgrade backup failure must abort installer spawn & quit
    const payload = Buffer.from('MZ-valid-backup-fail-test')
    const sumsContent = `${sha256Hex(payload)}  ${SETUP_NAME}\n`
    const spawnSpy = vi.fn()
    const quitSpy = vi.fn()
    const backupFailSvc = makeUpdater({
      fetchAsset: async (url) => (url === SUMS_URL ? Buffer.from(sumsContent, 'utf8') : payload),
      createPreUpgradeBackup: async () => {
        throw new Error('Disk full while creating SQLite backup')
      },
      spawnInstaller: spawnSpy,
      requestQuit: quitSpy
    })
    const dl = await backupFailSvc.downloadUpdate()
    expect(dl.download.status).toBe('ready_to_install')
    const inst = await backupFailSvc.installUpdate({ silent: true })
    expect(inst.launched).toBe(false)
    expect(inst.backupPath).toBeNull()
    expect(inst.message).toMatch(/backup failed/i)
    expect(spawnSpy).not.toHaveBeenCalled()
    expect(quitSpy).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// 3. localAgentService: Native Claude, 3-CLI Auto-Bind & P1-23 Unified Run Registry
// ---------------------------------------------------------------------------

describe('v1.0.1 localAgentService native Claude, 3-CLI bind & unified run registry', () => {
  let workDir: string
  let securityDir: string
  let tempRootDir: string
  let trustedBinDir: string
  let persistedCalls: PersistAgentResultArgs[]

  beforeEach(() => {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-v101-agent-'))
    securityDir = path.join(workDir, 'security')
    tempRootDir = path.join(workDir, 'tmp')
    trustedBinDir = path.join(workDir, 'bin')
    fs.mkdirSync(securityDir, { recursive: true })
    fs.mkdirSync(tempRootDir, { recursive: true })
    fs.mkdirSync(trustedBinDir, { recursive: true })
    persistedCalls = []
  })

  afterEach(() => {
    fs.rmSync(workDir, { recursive: true, force: true })
  })

  function touch(p: string, content = 'stub'): string {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content, 'utf8')
    return p
  }

  function makeDeps(overrides: Partial<LocalAgentServiceDeps> = {}): LocalAgentServiceDeps {
    return {
      securityDir,
      tempRootDir,
      platform: 'win32',
      env: {
        PATH: trustedBinDir,
        SystemRoot: 'C:\\Windows',
        SECRET_TOKEN: 'NEVER_LEAK_THIS'
      },
      now: () => new Date('2026-12-14T09:00:00.000Z'),
      buildPrompt: async (args) => ({
        combinedPrompt: `PROMPT:${args.target}:${args.strategyLens}`,
        promptHash: 'v101-hash-001',
        privacyMode: args.privacyRatioOnly ? 'privacy_ratio_only' : 'full_amounts',
        asOfDate: args.asOfDate ?? '2026-12-14',
        scope: args.scope,
        groupScopeKey: args.groupScopeKey,
        contextPackSummary: { target: args.target }
      }),
      persistResult: (args): Omit<RunLocalAgentAnalysisResult, 'durationMs'> => {
        persistedCalls.push(args)
        return {
          report: {
            id: 'rep-v101',
            profile: 'real',
            provider: args.provider,
            modelLabel: args.modelLabel,
            strategyLens: args.strategyLens,
            scope: args.scope,
            groupScopeKey: args.groupScopeKey,
            privacyMode: args.privacyMode,
            asOfDate: args.asOfDate,
            title: args.payload.title,
            summary: args.payload.summary,
            payload: args.payload,
            rawResponseText: args.rawResponseText,
            promptHash: args.promptHash,
            signalCount: args.payload.signals.length,
            createdAt: '2026-12-14T09:00:00.000Z'
          },
          signals: [],
          invalidatedSignalIds: [],
          warnings: args.warnings
        }
      },
      ...overrides
    }
  }

  it('runs native claude with --print --output-format json --json-schema (NO --schema), extracts structured_output first, and stays Schema v9 SQLite CHECK compatible', async () => {
    const claudeExe = touch(path.join(trustedBinDir, 'claude.exe'))
    const claudeEnvelope = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      // Prose result MUST NOT shadow structured_output!
      result: 'Here is a summary of your portfolio analysis.',
      structured_output: VALID_ARTIFACT
    })

    // Direct unwrapAgentEnvelope priority check
    const unwrapped = unwrapAgentEnvelope(claudeEnvelope)
    expect(unwrapped.isError).toBe(false)
    expect(JSON.parse(unwrapped.text).title).toBe(VALID_ARTIFACT.title)

    const { impl, calls } = makeSpawn(() => ({
      code: 0,
      stdout: claudeEnvelope
    }))

    // Verify directly against a real Schema v9 SQLite database CHECK constraint!
    const dbEngine = new SqliteEngine(path.join(workDir, 'schema-v9-check.db'))
    initializeFreshDatabase(dbEngine, { profile: 'real', baseCurrency: 'CNY' })

    try {
      const svc = createLocalAgentService(
        makeDeps({
          spawnImpl: impl,
          persistResult: (args) => {
            persistedCalls.push(args)
            // Must NOT throw SQLite CHECK constraint violation on `provider`!
            dbEngine.run(
              `INSERT INTO agent_analysis_reports (
                id, profile, target_type, strategy_lens, provider, model_label,
                scope, group_scope_key, privacy_mode, include_amounts, as_of_date,
                title, summary, artifact_json, raw_response_text, prompt_hash, signal_count, created_at
              ) VALUES (?, 'real', 'portfolio', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
              `rep-${persistedCalls.length}`,
              args.strategyLens,
              args.provider,
              args.modelLabel,
              args.scope,
              args.groupScopeKey,
              args.privacyMode,
              args.asOfDate,
              args.payload.title,
              args.payload.summary,
              JSON.stringify(args.payload),
              args.rawResponseText,
              args.promptHash,
              args.payload.signals.length,
              '2026-12-14T09:00:00.000Z'
            )
            return {
              report: {
                id: `rep-${persistedCalls.length}`,
                profile: 'real',
                provider: args.provider,
                modelLabel: args.modelLabel,
                strategyLens: args.strategyLens,
                scope: args.scope,
                groupScopeKey: args.groupScopeKey,
                privacyMode: args.privacyMode,
                asOfDate: args.asOfDate,
                title: args.payload.title,
                summary: args.payload.summary,
                payload: args.payload,
                rawResponseText: args.rawResponseText,
                promptHash: args.promptHash,
                signalCount: args.payload.signals.length,
                createdAt: '2026-12-14T09:00:00.000Z'
              },
              signals: [],
              invalidatedSignalIds: [],
              warnings: args.warnings
            }
          }
        })
      )

      const res = await svc.runLocalAnalysis({
        provider: 'claude',
        modelOverride: 'claude-sonnet-4-5'
      })

      expect(res.report.title).toBe(VALID_ARTIFACT.title)
      expect(res.report.provider).toBe('claude')
      expect(res.report.modelLabel).toBe('Claude Code (claude-sonnet-4-5)')

      expect(calls).toHaveLength(1)
      expect(calls[0].cmd).toBe(claudeExe)
      expect(calls[0].opts.shell).toBe(false)
      expect(calls[0].opts.env?.SECRET_TOKEN).toBeUndefined()
      expect(calls[0].args).toEqual([
        '--print',
        '--output-format',
        'json',
        '--json-schema',
        JSON.stringify(RESEARCH_ARTIFACT_JSON_SCHEMA),
        '--model',
        'claude-sonnet-4-5'
      ])
      expect(calls[0].args).not.toContain('--schema')
      expect(calls[0].stdinText).toBe('PROMPT:claude:rebalance_value')

      // Without modelOverride -> default 'Claude Code CLI' label
      const resNoOverride = await svc.runLocalAnalysis({ provider: 'claude' })
      expect(resNoOverride.report.provider).toBe('claude')
      expect(resNoOverride.report.modelLabel).toBe('Claude Code CLI')
    } finally {
      dbEngine.close()
    }
  })

  it('supports unified 3-CLI bindProviderCli for claude, codex, and agy with zero-privacy --help protocol checks', async () => {
    const claudeExe = touch(path.join(trustedBinDir, 'claude.exe'))
    const codexExe = touch(path.join(trustedBinDir, 'codex.exe'))
    const agyExe = touch(path.join(trustedBinDir, 'agy.exe'))

    const { impl, calls } = makeSpawn((cmd, args) => {
      if (args.includes('--version')) {
        if (cmd === claudeExe) return { code: 0, stdout: '1.0.55 (Claude Code)\n' }
        if (cmd === codexExe) return { code: 0, stdout: 'codex-cli 0.24.0\n' }
        if (cmd === agyExe) return { code: 0, stdout: 'agy 1.5.28\n' }
      }
      if (args.includes('--help')) {
        if (cmd === claudeExe) return { code: 0, stdout: 'Usage: claude --print --output-format json --json-schema <schema>\n' }
        if (cmd === codexExe) return { code: 0, stdout: 'Commands:\n  exec  Run Codex non-interactively\n' }
        if (cmd === agyExe) return { code: 0, stdout: 'Options:\n  --output-format stream-json\n' }
      }
      return { code: 1, stderr: 'unexpected' }
    })

    const svc = createLocalAgentService(makeDeps({ spawnImpl: impl }))

    // detectProviders includes native 'claude'
    const detected = await svc.detectProviders()
    const claudeDetected = detected.find((d) => d.provider === 'claude')
    expect(claudeDetected).toMatchObject({
      provider: 'claude',
      available: true,
      executablePath: 'claude.exe',
      supportsJsonSchema: true,
      versionText: '1.0.55 (Claude Code)'
    })

    // 1. Bind Claude
    const boundClaude = await svc.bindProviderCli({ provider: 'claude' })
    expect(boundClaude).toMatchObject({
      provider: 'claude',
      detected: true,
      bound: true,
      protocolVerified: true,
      label: 'Claude Code CLI',
      versionText: '1.0.55 (Claude Code)',
      warning: null
    })
    expect(boundClaude.config.preferredProvider).toBe('claude')
    expect(boundClaude.config.customCliArgsPreset).toBe('claude_code_json')
    expect(boundClaude.config.customCliConfigured).toBe(true)

    // 2. Bind Codex
    const boundCodex = await svc.bindProviderCli({ provider: 'codex' })
    expect(boundCodex).toMatchObject({
      provider: 'codex',
      detected: true,
      bound: true,
      protocolVerified: true,
      label: 'Codex CLI',
      versionText: 'codex-cli 0.24.0',
      warning: null
    })
    expect(boundCodex.config.preferredProvider).toBe('codex')

    // 3. Bind Antigravity (agy)
    const boundAgy = await svc.bindProviderCli({ provider: 'agy' })
    expect(boundAgy).toMatchObject({
      provider: 'agy',
      detected: true,
      bound: true,
      protocolVerified: true,
      label: 'Antigravity CLI (agy)',
      versionText: 'agy 1.5.28',
      warning: null
    })
    expect(boundAgy.config.preferredProvider).toBe('agy')

    // Every subprocess invocation must use shell: false and filtered env
    expect(calls.every((c) => c.opts.shell === false && c.opts.env?.SECRET_TOKEN === undefined)).toBe(true)

    // Missing protocol flag in --help still binds but surfaces protocolVerified: false + warning
    const oldClaudeSpawn = makeSpawn((_cmd, args) => {
      if (args.includes('--version')) return { code: 0, stdout: '0.9.0 (Claude Code)\n' }
      if (args.includes('--help')) return { code: 0, stdout: 'Usage: claude --print\n' }
      return { code: 1 }
    })
    const oldSvc = createLocalAgentService(makeDeps({ spawnImpl: oldClaudeSpawn.impl }))
    const warnBind = await oldSvc.bindProviderCli({ provider: 'claude' })
    expect(warnBind.detected).toBe(true)
    expect(warnBind.bound).toBe(true)
    expect(warnBind.protocolVerified).toBe(false)
    expect(warnBind.warning).toMatch(/--json-schema/)

    // custom_cli with claude_code_json preset ALSO uses official Claude flags (never --schema)
    const customClaudeBin = touch(path.join(workDir, 'custom', 'my-claude-wrapper.exe'))
    const customSpawn = makeSpawn(() => ({
      code: 0,
      stdout: JSON.stringify({
        type: 'result',
        is_error: false,
        result: 'prose ignored',
        structured_output: VALID_ARTIFACT
      })
    }))
    const customSvc = createLocalAgentService(makeDeps({ spawnImpl: customSpawn.impl }))
    customSvc.setApprovedCustomCli(customClaudeBin)
    customSvc.updateConfig({
      preferredProvider: 'custom_cli',
      customCliArgsPreset: 'claude_code_json'
    })
    const customRes = await customSvc.runLocalAnalysis({ provider: 'custom_cli' })
    expect(customRes.report.title).toBe(VALID_ARTIFACT.title)
    expect(customSpawn.calls[0].args).toEqual([
      '--print',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(RESEARCH_ARTIFACT_JSON_SCHEMA)
    ])
    expect(customSpawn.calls[0].args).not.toContain('--schema')
  })

  it('tracks in-flight runLockedSymbolFollowUp in unified activeRuns, routes temp dirs into profile .staging, enforces concurrency cap, and kills on cancelRun()', async () => {
    touch(path.join(trustedBinDir, 'claude.exe'))
    const taskkillCalls: string[][] = []
    const followUpCwds: string[] = []

    const { impl, calls } = makeSpawn((cmd, args, opts) => {
      if (cmd.toLowerCase().includes('taskkill')) {
        taskkillCalls.push(args)
        return { code: 0 }
      }
      if (typeof opts.cwd === 'string') {
        followUpCwds.push(opts.cwd)
      }
      return { hang: true }
    })

    const demoStagingDir = path.join(tempRootDir, 'demo', '.staging')
    const svc = createLocalAgentService(
      makeDeps({
        spawnImpl: impl,
        tempRootDir: (profile) => path.join(tempRootDir, profile, '.staging'),
        captureRunContext: (runId) => ({
          runId,
          expectedProfile: 'demo',
          startSessionEpoch: 7,
          startLedgerGen: 3
        })
      })
    )

    expect(svc.isRunning()).toBe(false)

    // Launch 2 concurrent follow-up Q&A runs (max allowed = AGENT_MAX_CONCURRENT_FOLLOWUPS)
    const run1 = svc.runLockedSymbolFollowUp({
      symbol: 'AAPL',
      market: 'US',
      question: 'What is the moat?',
      promptText: 'SENSITIVE_FOLLOWUP_PROMPT_1',
      privacyMode: 'privacy_ratio_only',
      provider: 'claude'
    })
    const run2 = svc.runLockedSymbolFollowUp({
      symbol: 'MSFT',
      market: 'US',
      question: 'Cloud growth trend?',
      promptText: 'SENSITIVE_FOLLOWUP_PROMPT_2',
      privacyMode: 'privacy_ratio_only',
      provider: 'claude'
    })

    await new Promise((r) => setTimeout(r, 20))
    expect(svc.isRunning()).toBe(true)
    expect(AGENT_MAX_CONCURRENT_FOLLOWUPS).toBe(2)

    // 3rd concurrent follow-up MUST be rejected by concurrency guard
    await expect(
      svc.runLockedSymbolFollowUp({
        symbol: 'NVDA',
        market: 'US',
        question: 'AI capex?',
        promptText: 'SENSITIVE_FOLLOWUP_PROMPT_3',
        privacyMode: 'privacy_ratio_only',
        provider: 'claude'
      })
    ).rejects.toMatchObject({ code: 'AGENT_RUN_IN_PROGRESS' })

    // Verify native 'claude' follow-up argv and private profile .staging directory (NOT os.tmpdir())
    const claudeCalls = calls.filter((c) => !c.cmd.toLowerCase().includes('taskkill'))
    expect(claudeCalls).toHaveLength(2)
    expect(claudeCalls[0].args).toEqual(['--print'])
    expect(followUpCwds.every((dir) => path.dirname(dir) === demoStagingDir)).toBe(true)

    // Global cancelRun() (as invoked on lock / profile switch) MUST kill ALL in-flight follow-ups!
    const cancelRes = svc.cancelRun()
    expect(cancelRes.cancelled).toBe(true)
    expect(cancelRes.activeRunId).toBeTruthy()

    await expect(run1).rejects.toBeInstanceOf(DbEngineError)
    await expect(run1).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(run2).rejects.toMatchObject({ code: 'CANCELLED' })

    expect(taskkillCalls.length).toBeGreaterThanOrEqual(2)
    expect(svc.isRunning()).toBe(false)
    // Staging temp dirs must be completely cleaned up after kill
    expect(fs.readdirSync(demoStagingDir)).toEqual([])
  })
})
