import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  BrokerSyncError,
  BrokerSyncService,
  MAX_BROKER_IMPORT_BYTES,
  SCHWAB_OAUTH_BIND_HOST,
  parseSchwabOAuthCallbackUrl,
  validateSchwabCallbackListenerRedirectUri,
  type FirstradeDropFolderEvent,
  type SchwabOAuthCallbackCapture
} from '../src/main/services/broker/brokerSyncService'
import type { SafeStorageLike } from '../src/main/services/ocr/ocrService'

const tempDirs: string[] = []
const servicesToDispose: BrokerSyncService[] = []

function makeTempDir(prefix = 'hf-v150-broker-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createMockSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain: string) => Buffer.from(`dpapi-enc::${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => {
      const text = buf.toString('utf-8')
      if (!text.startsWith('dpapi-enc::')) {
        throw new Error('corrupt dpapi payload')
      }
      return text.slice('dpapi-enc::'.length)
    }
  }
}

function createService(
  options: {
    securityDir?: string
    nowProvider?: () => Date
    firstradeWatchDebounceMs?: number
  } = {}
): { service: BrokerSyncService; tmpDir: string; securityDir: string } {
  const tmpDir = makeTempDir()
  const securityDir = options.securityDir ?? path.join(tmpDir, 'security')
  const service = new BrokerSyncService({
    securityDir,
    safeStorage: createMockSafeStorage(true),
    nowProvider: options.nowProvider,
    firstradeWatchDebounceMs: options.firstradeWatchDebounceMs
  })
  servicesToDispose.push(service)
  return { service, tmpDir, securityDir }
}

function rawHttpRequest(
  urlString: string,
  options: { method?: string; headers?: Record<string, string> } = {}
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  const parsed = new URL(urlString)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method ?? 'GET',
        headers: options.headers
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf-8')
          })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 20
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  if (!predicate()) {
    throw new Error(`Condition not met within ${timeoutMs}ms`)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

afterEach(() => {
  while (servicesToDispose.length > 0) {
    try {
      servicesToDispose.pop()!.dispose()
    } catch {
      // ignore dispose cleanup error
    }
  }
  while (tempDirs.length > 0) {
    try {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 5, retryDelay: 30 })
    } catch {
      // ignore temp dir cleanup error
    }
  }
})

describe('v1.5.0 Charles Schwab Local Loopback OAuth Callback Listener', () => {
  it('enforces strict 127.0.0.1 loopback validation and rejects 0.0.0.0, external hosts, credentials, and privileged ports', async () => {
    expect(SCHWAB_OAUTH_BIND_HOST).toBe('127.0.0.1')

    const validHttp = validateSchwabCallbackListenerRedirectUri('http://127.0.0.1:0/callback')
    expect(validHttp.hostname).toBe('127.0.0.1')
    expect(validHttp.port).toBe(0)
    expect(validHttp.pathname).toBe('/callback')

    const validHttps = validateSchwabCallbackListenerRedirectUri('https://127.0.0.1:8182/callback')
    expect(validHttps.protocol).toBe('https:')
    expect(validHttps.port).toBe(8182)

    const invalidRedirectUris = [
      '',
      'http://0.0.0.0:8182/callback',
      'https://0.0.0.0:8182/callback',
      'http://[::]:8182/callback',
      'http://192.168.1.50:8182/callback',
      'https://evil.example.com:8182/callback',
      'http://user:pass@127.0.0.1:8182/callback',
      'ftp://127.0.0.1:8182/callback',
      'http://127.0.0.1/callback',
      'http://127.0.0.1:80/callback',
      'https://127.0.0.1:443/callback',
      'http://127.0.0.1:22/callback',
      'http://127.0.0.1:8182/callback?extra=1',
      'http://127.0.0.1:8182/callback#frag'
    ]

    const { service } = createService()
    for (const badUri of invalidRedirectUris) {
      expect(() => validateSchwabCallbackListenerRedirectUri(badUri)).toThrowError(BrokerSyncError)
      await expect(
        service.startSchwabOAuthCallbackListener({
          redirectUri: badUri,
          expectedState: 'valid-csrf-state'
        })
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }

    // Empty or whitespace expectedState must also fail closed
    await expect(
      service.startSchwabOAuthCallbackListener({
        redirectUri: 'http://127.0.0.1:0/callback',
        expectedState: '   '
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    // Invalid timeoutMs fails closed
    await expect(
      service.startSchwabOAuthCallbackListener({
        redirectUri: 'http://127.0.0.1:0/callback',
        expectedState: 'valid-csrf-state',
        timeoutMs: 10
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('binds strictly to 127.0.0.1, captures valid code + exact state, serves bilingual 200 HTML without echoing secrets, fires callbacks, and auto-closes immediately', async () => {
    const fixedNow = new Date('2026-12-14T15:30:00.000Z')
    const { service } = createService({ nowProvider: () => fixedNow })

    const subscribedEvents: SchwabOAuthCallbackCapture[] = []
    const perStartEvents: SchwabOAuthCallbackCapture[] = []
    const unsub = service.onSchwabCallbackCaptured((ev) => subscribedEvents.push(ev))

    const expectedState = 'csrf-state-token-alpha-9876'
    const authCode = 'SCHWAB_CODE_SECRET_55123'

    const handle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState,
      timeoutMs: 5_000,
      onSchwabCallbackCaptured: (ev) => perStartEvents.push(ev)
    })

    expect(handle.listening).toBe(true)
    expect(handle.listenerMode).toBe('http_loopback')
    expect(handle.bindHost).toBe('127.0.0.1')
    expect(handle.port).toBeGreaterThan(0)
    expect(handle.callbackUrl).toBe(`http://127.0.0.1:${handle.port}/callback`)
    expect(handle.manualPasteFallbackAvailable).toBe(true)

    const activeStatus = service.getSchwabOAuthCallbackListenerStatus()
    expect(activeStatus.active).toBe(true)
    expect(activeStatus.listening).toBe(true)
    expect(activeStatus.bindHost).toBe('127.0.0.1')
    expect(activeStatus.port).toBe(handle.port)
    expect(JSON.stringify(activeStatus)).not.toContain(expectedState)

    // Non-loopback Host header (DNS rebinding attempt) rejected with 403, server stays open
    const badHostRes = await rawHttpRequest(
      `${handle.callbackUrl}?code=${authCode}&state=${expectedState}`,
      { headers: { Host: `evil.attacker.test:${handle.port}` } }
    )
    expect(badHostRes.statusCode).toBe(403)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // Auxiliary browser requests (/favicon.ico) return 404 and non-GET returns 405 without closing server
    const faviconRes = await rawHttpRequest(`http://127.0.0.1:${handle.port}/favicon.ico`)
    expect(faviconRes.statusCode).toBe(404)
    const postRes = await rawHttpRequest(handle.callbackUrl, { method: 'POST' })
    expect(postRes.statusCode).toBe(405)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // Valid callback captures code and returns clean bilingual 200 HTML
    const [httpRes, captured] = await Promise.all([
      rawHttpRequest(
        `${handle.callbackUrl}?code=${encodeURIComponent(authCode)}&state=${encodeURIComponent(expectedState)}`
      ),
      handle.waitForCode
    ])

    expect(httpRes.statusCode).toBe(200)
    expect(httpRes.headers['content-type']).toContain('text/html')
    expect(httpRes.headers['cache-control']).toContain('no-store')
    expect(httpRes.headers['x-frame-options']).toBe('DENY')
    expect(httpRes.headers['x-content-type-options']).toBe('nosniff')
    expect(httpRes.headers['content-security-policy']).toContain("default-src 'none'")
    expect(httpRes.body).toContain('Charles Schwab Authorization Captured')
    expect(httpRes.body).toContain('授权码已接收')
    // Raw secrets must NEVER be reflected in the HTML page
    expect(httpRes.body).not.toContain(authCode)
    expect(httpRes.body).not.toContain(expectedState)

    expect(captured).toEqual({
      code: authCode,
      state: expectedState,
      callbackUrl: handle.callbackUrl,
      capturedAt: fixedNow.toISOString(),
      captureSource: 'loopback_listener'
    })
    expect(perStartEvents).toHaveLength(1)
    expect(perStartEvents[0]).toEqual(captured)
    expect(subscribedEvents).toHaveLength(1)
    expect(subscribedEvents[0]).toEqual(captured)

    // Server immediately auto-closed after 1 valid capture
    const closedStatus = service.getSchwabOAuthCallbackListenerStatus()
    expect(closedStatus.active).toBe(false)
    expect(closedStatus.listening).toBe(false)
    await expect(
      rawHttpRequest(`${handle.callbackUrl}?code=REPLAY&state=${expectedState}`)
    ).rejects.toThrow()

    unsub()
  })

  it('rejects missing or mismatched CSRF state with 400 HTML while keeping listener alive for the real callback', async () => {
    const { service } = createService()
    const expectedState = 'exact-csrf-token-xyz-42'

    const handle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState,
      timeoutMs: 5_000
    })

    // 1. Missing state -> 400 HTML
    const missingStateRes = await rawHttpRequest(`${handle.callbackUrl}?code=FORGED_CODE_1`)
    expect(missingStateRes.statusCode).toBe(400)
    expect(missingStateRes.headers['content-type']).toContain('text/html')
    expect(missingStateRes.body).toContain('CSRF')
    expect(missingStateRes.body).not.toContain('FORGED_CODE_1')
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // 2. Mismatched state -> 400 HTML (zero XSS / reflection of untrusted state)
    const wrongStateRes = await rawHttpRequest(
      `${handle.callbackUrl}?code=FORGED_CODE_2&state=${encodeURIComponent('<script>alert(1)</script>')}`
    )
    expect(wrongStateRes.statusCode).toBe(400)
    expect(wrongStateRes.body).not.toContain('<script>')
    expect(wrongStateRes.body).not.toContain('FORGED_CODE_2')
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // 3. Matching state but missing code -> 400 HTML, still listening
    const missingCodeRes = await rawHttpRequest(`${handle.callbackUrl}?state=${expectedState}`)
    expect(missingCodeRes.statusCode).toBe(400)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(true)

    // 4. Legitimate callback succeeds immediately after rejected attempts
    const [okRes, captured] = await Promise.all([
      rawHttpRequest(`${handle.callbackUrl}?code=LEGIT_CODE_888&state=${expectedState}`),
      handle.waitForCode
    ])
    expect(okRes.statusCode).toBe(200)
    expect(captured.code).toBe('LEGIT_CODE_888')
    expect(captured.state).toBe(expectedState)
  })

  it('auto-closes the loopback server on timeout and cleans up cleanly on stop, abortAllInFlight (vault lock), and dispose', async () => {
    const { service } = createService()

    // 1. Timeout auto-close
    const timedHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState: 'timeout-state-1',
      timeoutMs: 80
    })
    expect(timedHandle.listening).toBe(true)
    const timedUrl = timedHandle.callbackUrl

    await expect(timedHandle.waitForCode).rejects.toMatchObject({
      code: 'BROKER_API_ERROR'
    })
    expect(service.getSchwabOAuthCallbackListenerStatus().active).toBe(false)
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
    await expect(rawHttpRequest(`${timedUrl}?code=LATE&state=timeout-state-1`)).rejects.toThrow()

    // 2. Vault lock (`abortAllInFlight`) closes server and rejects waitForCode cleanly
    const lockHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState: 'lock-state-2',
      timeoutMs: 5_000
    })
    expect(lockHandle.listening).toBe(true)
    const lockUrl = lockHandle.callbackUrl
    service.abortAllInFlight()
    await expect(lockHandle.waitForCode).rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
    await expect(rawHttpRequest(`${lockUrl}?code=AFTER_LOCK&state=lock-state-2`)).rejects.toThrow()

    // 3. Explicit stopSchwabOAuthCallbackListener() without awaiting waitForCode (no unhandled rejection)
    const unawaitedHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState: 'stop-state-3',
      timeoutMs: 5_000
    })
    expect(unawaitedHandle.listening).toBe(true)
    service.stopSchwabOAuthCallbackListener()
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
    // Idempotent second stop
    service.stopSchwabOAuthCallbackListener()

    // 4. dispose() tears down active listener cleanly
    const disposeHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'http://127.0.0.1:0/callback',
      expectedState: 'dispose-state-4',
      timeoutMs: 5_000
    })
    expect(disposeHandle.listening).toBe(true)
    const disposeUrl = disposeHandle.callbackUrl
    service.dispose()
    await expect(disposeHandle.waitForCode).rejects.toMatchObject({ code: 'BROKER_API_ERROR' })
    expect(service.getSchwabOAuthCallbackListenerStatus().listening).toBe(false)
    await expect(rawHttpRequest(`${disposeUrl}?code=AFTER_DISPOSE&state=dispose-state-4`)).rejects.toThrow()
  })

  it('handles Schwab HTTPS loopback redirectUri gracefully via manual_https_paste_fallback with CSRF validation', async () => {
    const fixedNow = new Date('2026-12-14T16:00:00.000Z')
    const { service } = createService({ nowProvider: () => fixedNow })

    // Configure Schwab Client ID so buildSchwabAuthUrl() generates real state + default HTTPS URI
    service.updateConfig({
      provider: 'schwab',
      schwabClientId: 'schwab-client-id-demo'
    })
    const auth = service.buildSchwabAuthUrl()
    expect(auth.redirectUri).toBe('https://127.0.0.1:8182/callback')
    expect(auth.state).toBeTruthy()
    const authState = auth.state!

    const capturedEvents: SchwabOAuthCallbackCapture[] = []
    const handle = await service.startSchwabOAuthCallbackListener({
      redirectUri: auth.redirectUri,
      expectedState: authState,
      timeoutMs: 5_000,
      autoGenerateTls: false,
      onSchwabCallbackCaptured: (ev) => capturedEvents.push(ev)
    })

    expect(handle.listening).toBe(false)
    expect(handle.listenerMode).toBe('manual_https_paste_fallback')
    expect(handle.bindHost).toBe('127.0.0.1')
    expect(handle.port).toBe(8182)
    expect(handle.callbackUrl).toBe('https://127.0.0.1:8182/callback')
    expect(handle.manualPasteFallbackAvailable).toBe(true)
    expect(handle.notice).toContain('manual HTTPS callback URL paste')

    // Wrong state pasted manually is rejected without closing the active session
    expect(() =>
      service.submitSchwabManualCallbackUrl(
        'https://127.0.0.1:8182/callback?code=BAD&state=wrong-state'
      )
    ).toThrowError(BrokerSyncError)
    expect(service.getSchwabOAuthCallbackListenerStatus().active).toBe(true)

    // External non-loopback pasted URL is rejected
    expect(() =>
      parseSchwabOAuthCallbackUrl(
        `https://evil.example.com/callback?code=BAD&state=${authState}`,
        authState
      )
    ).toThrowError(BrokerSyncError)

    // Valid manually pasted HTTPS callback URL resolves waitForCode & fires callback
    const manualCapture = service.submitSchwabManualCallbackUrl(
      `https://127.0.0.1:8182/callback?code=MANUAL_PASTED_CODE_77&state=${encodeURIComponent(authState)}`
    )
    const waited = await handle.waitForCode

    expect(manualCapture).toEqual({
      code: 'MANUAL_PASTED_CODE_77',
      state: authState,
      callbackUrl: 'https://127.0.0.1:8182/callback',
      capturedAt: fixedNow.toISOString(),
      captureSource: 'manual_paste'
    })
    expect(waited).toEqual(manualCapture)
    expect(capturedEvents).toHaveLength(1)
    expect(service.getSchwabOAuthCallbackListenerStatus().active).toBe(false)

    // Unusable TLS options on https:// also fall back gracefully to manual_https_paste_fallback
    const fallbackHandle = await service.startSchwabOAuthCallbackListener({
      redirectUri: 'https://127.0.0.1:0/callback',
      expectedState: 'tls-fallback-state',
      timeoutMs: 2_000,
      tlsOptions: {
        key: 'not-a-valid-key',
        cert: 'not-a-valid-cert'
      }
    })
    expect(fallbackHandle.listening).toBe(false)
    expect(fallbackHandle.listenerMode).toBe('manual_https_paste_fallback')
    service.stopSchwabOAuthCallbackListener()
  })
})

describe('v1.5.0 Firstrade Drop-Folder Real-Time Watcher (fs.watch)', () => {
  it('validates configured drop folder exists, is not a symlink, and is configured before watching', () => {
    const { service, tmpDir } = createService()

    // 1. Not configured
    expect(() => service.startFirstradeDropFolderWatcher(() => undefined)).toThrowError(
      BrokerSyncError
    )
    try {
      service.startFirstradeDropFolderWatcher(() => undefined)
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('BROKER_NOT_CONFIGURED')
    }

    // 2. Non-existent folder
    const missingDir = path.join(tmpDir, 'does-not-exist')
    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: missingDir
    })
    try {
      service.startFirstradeDropFolderWatcher(() => undefined)
      expect.fail('Expected NOT_FOUND error for missing folder')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('NOT_FOUND')
    }

    // 3. Symlink / junction directory rejected
    const realTargetDir = path.join(tmpDir, 'real-target')
    fs.mkdirSync(realTargetDir, { recursive: true })
    const symlinkDir = path.join(tmpDir, 'symlink-drop-dir')
    try {
      fs.symlinkSync(realTargetDir, symlinkDir, 'dir')
    } catch {
      fs.symlinkSync(realTargetDir, symlinkDir, 'junction')
    }

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: symlinkDir
    })
    try {
      service.startFirstradeDropFolderWatcher(() => undefined)
      expect.fail('Expected VALIDATION_ERROR for symlink drop folder')
    } catch (err) {
      expect((err as BrokerSyncError).code).toBe('VALIDATION_ERROR')
    }
    expect(service.getFirstradeWatcherStatus().watching).toBe(false)
  })

  it('detects newly dropped .csv, .ofx, and .qfx files in real time and updates watcher status', async () => {
    const fixedNow = new Date('2026-12-14T17:00:00.000Z')
    const { service, tmpDir } = createService({ nowProvider: () => fixedNow })
    const dropDir = path.join(tmpDir, 'firstrade-drop')
    fs.mkdirSync(dropDir, { recursive: true })

    // Pre-existing untouched file should NOT trigger false events on startup
    fs.writeFileSync(path.join(dropDir, 'preexisting.csv'), 'Symbol,Action\nAAPL,BUY\n', 'utf-8')

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: dropDir
    })

    const events: FirstradeDropFolderEvent[] = []
    const startStatus = service.startFirstradeDropFolderWatcher((ev) => events.push(ev), {
      debounceMs: 50
    })

    expect(startStatus.watching).toBe(true)
    expect(startStatus.folderPath).toBe(path.resolve(dropDir))
    expect(startStatus.debounceMs).toBe(50)
    expect(startStatus.eventsEmittedCount).toBe(0)

    const csvPayload = 'Symbol,Quantity,Price,Action\nVOO,2,520.00,BUY\n'
    const ofxPayload = 'OFXHEADER:100\n<OFX><CURDEF>USD</OFX>\n'
    const qfxPayload = 'OFXHEADER:100\n<OFX><CURDEF>USD</OFX><!-- qfx -->\n'

    fs.writeFileSync(path.join(dropDir, 'new-trades.csv'), csvPayload, 'utf-8')
    fs.writeFileSync(path.join(dropDir, 'STATEMENT-DEC.OFX'), ofxPayload, 'utf-8')
    fs.writeFileSync(path.join(dropDir, 'activity.qfx'), qfxPayload, 'utf-8')

    await waitForCondition(() => events.length >= 3, 3_000)

    const byName = new Map(events.map((e) => [e.fileName, e]))
    expect(byName.get('new-trades.csv')).toEqual({
      provider: 'firstrade',
      fileName: 'new-trades.csv',
      detectedAt: fixedNow.toISOString(),
      fileSizeBytes: Buffer.byteLength(csvPayload, 'utf-8'),
      fileExt: '.csv'
    })
    expect(byName.get('STATEMENT-DEC.OFX')).toEqual({
      provider: 'firstrade',
      fileName: 'STATEMENT-DEC.OFX',
      detectedAt: fixedNow.toISOString(),
      fileSizeBytes: Buffer.byteLength(ofxPayload, 'utf-8'),
      fileExt: '.ofx'
    })
    expect(byName.get('activity.qfx')).toEqual({
      provider: 'firstrade',
      fileName: 'activity.qfx',
      detectedAt: fixedNow.toISOString(),
      fileSizeBytes: Buffer.byteLength(qfxPayload, 'utf-8'),
      fileExt: '.qfx'
    })
    expect(byName.has('preexisting.csv')).toBe(false)

    const status = service.getFirstradeWatcherStatus()
    expect(status.watching).toBe(true)
    expect(status.eventsEmittedCount).toBe(3)
    expect(status.lastEventAt).toBe(fixedNow.toISOString())
    expect(status.lastDetectedFileName).toBeTruthy()
  })

  it('debounces rapid burst writes to the same file and deduplicates identical (filename, mtimeMs, size) events', async () => {
    const { service, tmpDir } = createService()
    const dropDir = path.join(tmpDir, 'burst-drop')
    fs.mkdirSync(dropDir, { recursive: true })

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: dropDir
    })

    const events: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events.push(ev), { debounceMs: 120 })

    const burstPath = path.join(dropDir, 'burst-export.csv')
    // 5 rapid burst writes well within the 120ms debounce window
    for (let i = 1; i <= 5; i++) {
      fs.writeFileSync(burstPath, `row-${i},${'x'.repeat(i * 10)}\n`, 'utf-8')
      await sleep(10)
    }

    await waitForCondition(() => events.length === 1, 3_000)
    // Wait past another debounce cycle to ensure burst collapsed cleanly to 1 event
    await sleep(220)
    expect(events).toHaveLength(1)
    const finalSize = fs.lstatSync(burstPath).size
    expect(events[0].fileSizeBytes).toBe(finalSize)

    // Re-applying identical mtimeMs + size must be deduplicated (0 extra events)
    const statBefore = fs.lstatSync(burstPath)
    fs.utimesSync(burstPath, statBefore.atime, statBefore.mtime)
    await sleep(220)
    expect(events).toHaveLength(1)

    // Modifying the file with new size + mtime triggers a fresh 2nd event
    const updatedContent = 'row-updated,new-trade-content-added-for-dedup-test\n'
    fs.writeFileSync(burstPath, updatedContent, 'utf-8')
    const newerTime = new Date(statBefore.mtimeMs + 5_000)
    fs.utimesSync(burstPath, newerTime, newerTime)

    await waitForCondition(() => events.length === 2, 3_000)
    expect(events[1].fileName).toBe('burst-export.csv')
    expect(events[1].fileSizeBytes).toBe(Buffer.byteLength(updatedContent, 'utf-8'))
  })

  it('strictly ignores .txt files, hidden dotfiles, empty files, symlinks, and files exceeding 10 MiB', async () => {
    const { service, tmpDir } = createService()
    const dropDir = path.join(tmpDir, 'filter-drop')
    const outsideDir = path.join(tmpDir, 'outside')
    fs.mkdirSync(dropDir, { recursive: true })
    fs.mkdirSync(outsideDir, { recursive: true })

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: dropDir
    })

    const events: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events.push(ev), { debounceMs: 50 })

    // 1. Disallowed .txt extension
    fs.writeFileSync(path.join(dropDir, 'readme.txt'), 'not a broker export', 'utf-8')

    // 2. Hidden dotfile with .csv extension
    fs.writeFileSync(path.join(dropDir, '.hidden-export.csv'), 'Symbol,Action\nSPY,BUY\n', 'utf-8')

    // 3. Empty 0-byte .csv file
    fs.writeFileSync(path.join(dropDir, 'empty.csv'), '', 'utf-8')

    // 4. Symlink / junction inside drop folder pointing outside
    const outsideCsv = path.join(outsideDir, 'secret.csv')
    fs.writeFileSync(outsideCsv, 'Symbol,Action\nEVIL,BUY\n', 'utf-8')
    const symlinkCsv = path.join(dropDir, 'evil-symlink.csv')
    try {
      fs.symlinkSync(outsideCsv, symlinkCsv, 'file')
    } catch {
      const outsideSubdir = path.join(outsideDir, 'link-dir')
      fs.mkdirSync(outsideSubdir, { recursive: true })
      fs.symlinkSync(outsideSubdir, symlinkCsv, 'junction')
    }

    // 5. Oversized file (> 10 MiB = MAX_BROKER_IMPORT_BYTES)
    const oversizedPath = path.join(dropDir, 'too-big.csv')
    const fd = fs.openSync(oversizedPath, 'w')
    try {
      fs.ftruncateSync(fd, MAX_BROKER_IMPORT_BYTES + 1)
    } finally {
      fs.closeSync(fd)
    }
    expect(fs.lstatSync(oversizedPath).size).toBe(MAX_BROKER_IMPORT_BYTES + 1)

    // 6. Legitimate sentinel file proving the watcher processed this batch
    const controlContent = 'Symbol,Action\nQQQ,BUY\n'
    fs.writeFileSync(path.join(dropDir, 'valid-control.csv'), controlContent, 'utf-8')

    await waitForCondition(() => events.some((e) => e.fileName === 'valid-control.csv'), 3_000)
    await sleep(160)

    expect(events).toHaveLength(1)
    expect(events[0].fileName).toBe('valid-control.csv')
    expect(events[0].fileExt).toBe('.csv')
    expect(events[0].fileSizeBytes).toBe(Buffer.byteLength(controlContent, 'utf-8'))
  })

  it('cleans up watcher safely on stopFirstradeDropFolderWatcher(), folder config change, abortAllInFlight (vault lock), and dispose()', async () => {
    const { service, tmpDir } = createService()
    const dropDirA = path.join(tmpDir, 'drop-a')
    const dropDirB = path.join(tmpDir, 'drop-b')
    fs.mkdirSync(dropDirA, { recursive: true })
    fs.mkdirSync(dropDirB, { recursive: true })

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: dropDirA
    })

    // 1. Explicit stopFirstradeDropFolderWatcher()
    const events1: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events1.push(ev), { debounceMs: 40 })
    expect(service.getFirstradeWatcherStatus().watching).toBe(true)

    service.stopFirstradeDropFolderWatcher()
    expect(service.getFirstradeWatcherStatus().watching).toBe(false)
    // Idempotent second stop
    service.stopFirstradeDropFolderWatcher()

    fs.writeFileSync(path.join(dropDirA, 'after-stop.csv'), 'Symbol\nAAPL\n', 'utf-8')
    await sleep(160)
    expect(events1).toHaveLength(0)

    // 2. Folder config change stops active watcher cleanly
    const events2: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events2.push(ev), { debounceMs: 40 })
    expect(service.getFirstradeWatcherStatus().watching).toBe(true)

    service.updateConfig({
      provider: 'firstrade',
      firstradeDropFolderPath: dropDirB
    })
    expect(service.getFirstradeWatcherStatus().watching).toBe(false)
    fs.writeFileSync(path.join(dropDirA, 'after-config-change.csv'), 'Symbol\nMSFT\n', 'utf-8')
    await sleep(160)
    expect(events2).toHaveLength(0)

    // 3. Vault lock (`abortAllInFlight`) stops active watcher cleanly
    const events3: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events3.push(ev), { debounceMs: 40 })
    expect(service.getFirstradeWatcherStatus().watching).toBe(true)
    service.abortAllInFlight()
    expect(service.getFirstradeWatcherStatus().watching).toBe(false)
    fs.writeFileSync(path.join(dropDirB, 'after-lock.csv'), 'Symbol\nNVDA\n', 'utf-8')
    await sleep(160)
    expect(events3).toHaveLength(0)

    // 4. dispose() stops active watcher cleanly
    const events4: FirstradeDropFolderEvent[] = []
    service.startFirstradeDropFolderWatcher((ev) => events4.push(ev), { debounceMs: 40 })
    expect(service.getFirstradeWatcherStatus().watching).toBe(true)
    service.dispose()
    expect(service.getFirstradeWatcherStatus().watching).toBe(false)
    fs.writeFileSync(path.join(dropDirB, 'after-dispose.csv'), 'Symbol\nTSLA\n', 'utf-8')
    await sleep(160)
    expect(events4).toHaveLength(0)
  })
})
