import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CORRUPTED_LOCK_RESET_PHRASE,
  DeviceLockStore,
  resolveLockConfigPath
} from '../../src/main/security/lockStore'
import {
  SecurityGuard,
  type IpcEventLike,
  type SenderFrameLike
} from '../../src/main/security/guard'
import {
  PrivacyNotifier,
  buildSafeNotificationPayload,
  type OsNotificationFactory
} from '../../src/main/services/notifier'
import {
  BackgroundScheduler,
  InMemoryReminderDedupeStore,
  scanDueObligationRemindersPure
} from '../../src/main/services/scheduler'
import type { CreditCardRecord, ProfileId, StatementRemainingInfo } from '../../src/shared/types/domain'

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-sec-test-'))
}

describe('DeviceLockStore (independent lock-config.json)', () => {
  let tempDir: string
  let configPath: string
  let currentNowMs: number

  beforeEach(() => {
    tempDir = createTempDir()
    configPath = resolveLockConfigPath(tempDir)
    currentNowMs = Date.parse('2026-12-11T09:00:00.000Z')
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('starts disabled when lock-config.json does not exist', () => {
    const store = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs })
    const status = store.getStatus()
    expect(status.lockConfigState).toBe('disabled')
    expect(status.isLockEnabled).toBe(false)
    expect(status.failedAttempts).toBe(0)
    expect(status.lockedUntilIso).toBeNull()
  })

  it('persists scrypt hash with random 16-byte salt and verifies PIN in constant time', async () => {
    const store = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs })
    await store.setupPin('842691')

    expect(fs.existsSync(configPath)).toBe(true)
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
    expect(raw.version).toBe(1)
    expect(raw.kdf).toBe('scrypt')
    expect(raw.scryptN).toBe(16384)
    expect(raw.scryptR).toBe(8)
    expect(raw.scryptP).toBe(1)
    expect(Buffer.from(String(raw.saltBase64), 'base64').length).toBe(16)
    expect(Buffer.from(String(raw.hashBase64), 'base64').length).toBe(32)
    expect(JSON.stringify(raw)).not.toContain('842691')

    const ok = await store.verifyPin('842691')
    expect(ok.ok).toBe(true)

    const wrong = await store.verifyPin('000000')
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) {
      expect(wrong.error).toBe('INVALID_PIN')
      expect(wrong.failedAttempts).toBe(1)
    }
  })

  it('enforces persistent failed attempts and exponential backoff starting at 5 failures', async () => {
    const store = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs })
    await store.setupPin('246810')

    // Failures 1..4: no lockout yet
    for (let i = 1; i <= 4; i++) {
      const res = await store.verifyPin('111111')
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.error).toBe('INVALID_PIN')
        expect(res.failedAttempts).toBe(i)
        expect(res.lockedUntilIso).toBeNull()
      }
    }

    // Failure 5: triggers 30s exponential backoff and persists to disk
    const fail5 = await store.verifyPin('111111')
    expect(fail5.ok).toBe(false)
    if (!fail5.ok) {
      expect(fail5.error).toBe('INVALID_PIN')
      expect(fail5.failedAttempts).toBe(5)
      expect(fail5.lockedUntilIso).toBe(new Date(currentNowMs + 30_000).toISOString())
    }

    // Reload from disk in a fresh instance: lockout MUST persist across restarts!
    const reloaded = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs + 5_000 })
    expect(reloaded.getStatus().failedAttempts).toBe(5)
    const rateLimited = await reloaded.verifyPin('246810')
    expect(rateLimited.ok).toBe(false)
    if (!rateLimited.ok) {
      expect(rateLimited.error).toBe('PIN_RATE_LIMITED')
    }

    // Advance past 30s lockout, 6th failure doubles backoff to 60s
    currentNowMs += 31_000
    const fail6 = await store.verifyPin('999999')
    expect(fail6.ok).toBe(false)
    if (!fail6.ok) {
      expect(fail6.failedAttempts).toBe(6)
      expect(fail6.lockedUntilIso).toBe(new Date(currentNowMs + 60_000).toISOString())
    }

    // Advance past 60s lockout, correct PIN resets failedAttempts & lockout
    currentNowMs += 61_000
    const success = await store.verifyPin('246810')
    expect(success.ok).toBe(true)
    expect(store.getStatus().failedAttempts).toBe(0)
    expect(store.getStatus().lockedUntilIso).toBeNull()
  })

  it('detects corrupted or tampered lock-config.json and NEVER silently unlocks', async () => {
    const store = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs })
    await store.setupPin('135790')

    // Case 1: Truncated / invalid JSON
    fs.writeFileSync(configPath, '{ "version": 1, broken', 'utf-8')
    const brokenStatus = store.getStatus()
    expect(brokenStatus.lockConfigState).toBe('lock_config_corrupted')
    expect(brokenStatus.isLockEnabled).toBe(true)

    const verifyBroken = await store.verifyPin('135790')
    expect(verifyBroken.ok).toBe(false)
    if (!verifyBroken.ok) {
      expect(verifyBroken.error).toBe('LOCK_CONFIG_CORRUPTED')
    }

    // Reset requires explicit confirm phrase
    const badReset = store.resetCorruptedConfig('wrong-phrase')
    expect(badReset.ok).toBe(false)
    expect(store.getStatus().lockConfigState).toBe('lock_config_corrupted')

    const goodReset = store.resetCorruptedConfig(CORRUPTED_LOCK_RESET_PHRASE)
    expect(goodReset.ok).toBe(true)
    expect(store.getStatus().lockConfigState).toBe('disabled')

    // Case 2: Valid JSON but tampered field (e.g. attacker tries to set enabled=false or failedAttempts=0)
    await store.setupPin('135790')
    const tampered = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Record<string, unknown>
    tampered.enabled = false
    fs.writeFileSync(configPath, JSON.stringify(tampered), 'utf-8')

    expect(store.getStatus().lockConfigState).toBe('lock_config_corrupted')
    expect(store.getStatus().isLockEnabled).toBe(true)

    // Case 3: Active healthy lock refuses resetCorruptedConfig
    store.resetCorruptedConfig(CORRUPTED_LOCK_RESET_PHRASE)
    await store.setupPin('135790')
    const refuseActiveReset = store.resetCorruptedConfig(CORRUPTED_LOCK_RESET_PHRASE)
    expect(refuseActiveReset.ok).toBe(false)
    expect(store.getStatus().lockConfigState).toBe('active')
  })

  it('serializes concurrent PIN attempts and supports changePin / disablePin with fresh salt', async () => {
    const store = new DeviceLockStore(configPath, { nowProvider: () => currentNowMs })
    await store.setupPin('112233')
    const beforeSalt = (JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { saltBase64: string })
      .saltBase64

    // Fire 6 wrong PIN attempts concurrently -> must be serialized and hit PIN_RATE_LIMITED on #6!
    const concurrentResults = await Promise.all(
      Array.from({ length: 6 }, () => store.verifyPin('999999'))
    )
    expect(concurrentResults.filter((r) => !r.ok && r.error === 'INVALID_PIN')).toHaveLength(5)
    expect(concurrentResults.filter((r) => !r.ok && r.error === 'PIN_RATE_LIMITED')).toHaveLength(1)

    // Advance past 30s lockout, change PIN -> fresh random salt generated
    currentNowMs += 31_000
    const changed = await store.changePin('112233', '445566')
    expect(changed.ok).toBe(true)
    const afterSalt = (JSON.parse(fs.readFileSync(configPath, 'utf-8')) as { saltBase64: string })
      .saltBase64
    expect(afterSalt).not.toBe(beforeSalt)
    expect((await store.verifyPin('445566')).ok).toBe(true)

    // Disable PIN removes lock-config.json cleanly
    const disabled = await store.disablePin('445566')
    expect(disabled.ok).toBe(true)
    expect(fs.existsSync(configPath)).toBe(false)
    expect(store.getStatus().lockConfigState).toBe('disabled')
  })
})

describe('SecurityGuard (IPC frame/origin validation, mid-flight lock race & writeGate)', () => {
  let tempDir: string
  let lockStore: DeviceLockStore
  let trustedFrame: SenderFrameLike
  let guard: SecurityGuard

  beforeEach(async () => {
    tempDir = createTempDir()
    lockStore = new DeviceLockStore(resolveLockConfigPath(tempDir))
    await lockStore.setupPin('654321')

    trustedFrame = { url: 'http://localhost:5173/index.html', processId: 1, routingId: 1 }
    guard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => trustedFrame,
      isPackaged: false,
      devOrigin: 'http://localhost:5173'
    })
  })

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('starts locked when active lock-config exists and blocks sensitive IPC until unlocked', async () => {
    expect(guard.getStatus().isLocked).toBe(true)
    const event: IpcEventLike = { senderFrame: trustedFrame }

    const blocked = await guard.runGuardedIpc(event, { channel: 'portfolio:getOverview' }, async () => {
      return { secretBalance: 999_999 }
    })
    expect(blocked).toMatchObject({ ok: false, error: 'LOCKED' })

    const unlockRes = await guard.unlock('654321')
    expect(unlockRes.ok).toBe(true)
    expect(guard.getStatus().isLocked).toBe(false)

    const allowed = await guard.runGuardedIpc(event, { channel: 'portfolio:getOverview' }, async () => {
      return { secretBalance: 999_999 }
    })
    expect(allowed.ok).toBe(true)
    if (allowed.ok) {
      expect(allowed.data).toEqual({ secretBalance: 999_999 })
    }
  })

  it('stays locked when lock-config.json is corrupted and refuses normal IPC', () => {
    const corruptDir = createTempDir()
    try {
      const corruptPath = resolveLockConfigPath(corruptDir)
      fs.mkdirSync(path.dirname(corruptPath), { recursive: true })
      fs.writeFileSync(corruptPath, 'NOT_VALID_JSON', 'utf-8')
      const corruptStore = new DeviceLockStore(corruptPath)
      const corruptGuard = new SecurityGuard({
        lockStore: corruptStore,
        getTrustedMainFrame: () => trustedFrame,
        isPackaged: true
      })
      expect(corruptGuard.getStatus().lockConfigState).toBe('lock_config_corrupted')
      expect(corruptGuard.getStatus().isLocked).toBe(true)
    } finally {
      fs.rmSync(corruptDir, { recursive: true, force: true })
    }
  })

  it('intercepts mid-flight IPC read & file export when locked before response returns (Review Focus #5)', async () => {
    await guard.unlock('654321')
    const startEpoch = guard.getEpoch()
    const event: IpcEventLike = { senderFrame: trustedFrame }

    let releaseIo!: () => void
    const ioGate = new Promise<void>((resolve) => {
      releaseIo = resolve
    })

    // Start sensitive read IPC while unlocked
    const inFlightRead = guard.runGuardedIpc(
      event,
      { channel: 'portfolio:getOverview' },
      async () => {
        await ioGate
        return { plaintextNetWorthMinor: 88_888_800 }
      }
    )

    // Start file export IPC while unlocked (uses ctx.assertStillAuthorized before touching disk)
    let diskWriteExecuted = false
    const inFlightExport = guard.runGuardedIpc(
      event,
      { channel: 'backup:exportMonthlyReport' },
      async (ctx) => {
        await ioGate
        ctx.assertStillAuthorized()
        diskWriteExecuted = true
        return { filePath: 'report.md' }
      }
    )

    // Lock app mid-flight (Ctrl+L / system sleep) before I/O finishes!
    guard.lock()
    expect(guard.getStatus().isLocked).toBe(true)
    expect(guard.getEpoch()).toBeGreaterThan(startEpoch)

    // Release I/O
    releaseIo()

    const [readResult, exportResult] = await Promise.all([inFlightRead, inFlightExport])

    // Main Process itself MUST intercept and return LOCKED without plaintext crossing IPC or hitting disk
    expect(readResult).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in readResult).toBe(false)
    expect(exportResult).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(diskWriteExecuted).toBe(false)
  })

  it('rejects stale pre-lock IPC response even if unlocked again before handler completes (sessionEpoch guard)', async () => {
    await guard.unlock('654321')
    const event: IpcEventLike = { senderFrame: trustedFrame }

    let releaseIo!: () => void
    const ioGate = new Promise<void>((resolve) => {
      releaseIo = resolve
    })

    const staleInFlight = guard.runGuardedIpc(
      event,
      { channel: 'portfolio:getOverview' },
      async () => {
        await ioGate
        return { staleSecret: 12345 }
      }
    )

    // Lock AND immediately unlock again while old request is still in flight
    guard.lock()
    await guard.unlock('654321')
    releaseIo()

    const result = await staleInFlight
    expect(result).toMatchObject({ ok: false, error: 'LOCKED' })
    expect('data' in result).toBe(false)
  })

  it('still requires device lock unlock before recovery operations when DB is corrupted_readonly', async () => {
    guard.setDbHealth('corrupted_readonly')
    const event: IpcEventLike = { senderFrame: trustedFrame }

    // Locked + corrupted DB -> recovery restore MUST still fail with LOCKED
    const blockedWhileLocked = await guard.runGuardedIpc(
      event,
      { channel: 'backup:restoreFromFile', allowWhenDbUnhealthy: true },
      async () => 'restored'
    )
    expect(blockedWhileLocked).toMatchObject({ ok: false, error: 'LOCKED' })

    // After unlocking with independent device PIN -> recovery restore proceeds
    await guard.unlock('654321')
    const allowedAfterUnlock = await guard.runGuardedIpc(
      event,
      { channel: 'backup:restoreFromFile', allowWhenDbUnhealthy: true },
      async () => 'restored'
    )
    expect(allowedAfterUnlock).toMatchObject({ ok: true, data: 'restored' })
  })

  it('guards setupPin/changePin/disablePin when locked and succeeds cleanly via runGuardedIpc without epoch self-invalidation when unlocked', async () => {
    const freshDir = createTempDir()
    try {
      const freshStore = new DeviceLockStore(resolveLockConfigPath(freshDir))
      const freshGuard = new SecurityGuard({
        lockStore: freshStore,
        getTrustedMainFrame: () => trustedFrame,
        isPackaged: false,
        devOrigin: 'http://localhost:5173'
      })
      const event: IpcEventLike = { senderFrame: trustedFrame }
      const epochBefore = freshGuard.getEpoch()

      // Unlocked: setupPin via runGuardedIpc (default sensitive: true) succeeds without epoch mismatch
      const setupIpc = await freshGuard.runGuardedIpc(
        event,
        { channel: 'security:setupPin' },
        async () => {
          const res = await freshGuard.setupPin('123456')
          if (!res.ok) throw new Error(res.message)
          return res.data
        }
      )
      expect(setupIpc.ok).toBe(true)
      if (setupIpc.ok) {
        expect(setupIpc.data.isLockEnabled).toBe(true)
        expect(setupIpc.data.isLocked).toBe(false)
      }
      expect(freshGuard.getEpoch()).toBe(epochBefore)

      // Unlocked: changePin via runGuardedIpc succeeds cleanly
      const changeIpc = await freshGuard.runGuardedIpc(
        event,
        { channel: 'security:changePin' },
        async () => {
          const res = await freshGuard.changePin('123456', '654321')
          if (!res.ok) throw new Error(res.message)
          return res.data
        }
      )
      expect(changeIpc.ok).toBe(true)
      expect(freshGuard.getEpoch()).toBe(epochBefore)

      // Locked: direct AND runGuardedIpc calls to setupPin/changePin/disablePin ALL return LOCKED
      freshGuard.lock()
      expect(await freshGuard.setupPin('999999')).toMatchObject({ ok: false, error: 'LOCKED' })
      expect(await freshGuard.changePin('654321', '999999')).toMatchObject({
        ok: false,
        error: 'LOCKED'
      })
      expect(await freshGuard.disablePin('654321')).toMatchObject({ ok: false, error: 'LOCKED' })
      expect(
        await freshGuard.runGuardedIpc(event, { channel: 'security:disablePin' }, async () => 'nope')
      ).toMatchObject({ ok: false, error: 'LOCKED' })

      // Unlock with new PIN and disablePin via runGuardedIpc succeeds cleanly
      const unlockRes = await freshGuard.unlock('654321')
      expect(unlockRes.ok).toBe(true)
      const epochAfterUnlock = freshGuard.getEpoch()

      const disableIpc = await freshGuard.runGuardedIpc(
        event,
        { channel: 'security:disablePin' },
        async () => {
          const res = await freshGuard.disablePin('654321')
          if (!res.ok) throw new Error(res.message)
          return res.data
        }
      )
      expect(disableIpc.ok).toBe(true)
      if (disableIpc.ok) {
        expect(disableIpc.data.isLockEnabled).toBe(false)
      }
      expect(freshGuard.getEpoch()).toBe(epochAfterUnlock)
    } finally {
      fs.rmSync(freshDir, { recursive: true, force: true })
    }
  })

  it('prevents stale async unlock/disablePin from overriding a newer system lock and enforces epoch gate on error returns (Invariant:)', async () => {
    // 1. Start async unlock while locked, then trigger a newer system lock() mid-scrypt!
    const unlockPromise = guard.unlock('654321')
    guard.lock() // bumps sessionEpoch while scrypt is in flight
    const unlockRes = await unlockPromise
    expect(unlockRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(guard.isLocked()).toBe(true)

    // 2. Unlock legitimately, then start disablePin() and trigger lock() mid-scrypt -> lock-config.json MUST survive!
    expect((await guard.unlock('654321')).ok).toBe(true)
    const disablePromise = guard.disablePin('654321')
    guard.lock()
    const disableRes = await disablePromise
    expect(disableRes).toMatchObject({ ok: false, error: 'LOCKED' })
    expect(guard.isLocked()).toBe(true)
    expect(fs.existsSync(lockStore.getConfigPath())).toBe(true)
    expect(lockStore.getStatus().lockConfigState).toBe('active')

    // 3. runGuardedIpc error return path: handler throws sensitive domain error AFTER lock -> returns LOCKED, NOT raw message!
    expect((await guard.unlock('654321')).ok).toBe(true)
    let releaseErr!: () => void
    const errGate = new Promise<void>((resolve) => {
      releaseErr = resolve
    })
    const failingIpc = guard.runGuardedIpc(
      { senderFrame: trustedFrame },
      { channel: 'ledger:recordTrade' },
      async () => {
        await errGate
        throw new Error('Oversell on secret balance ¥9,999,999')
      }
    )
    guard.lock()
    releaseErr()
    const errResult = await failingIpc
    expect(errResult).toMatchObject({ ok: false, error: 'LOCKED' })
    if (!errResult.ok) {
      expect(errResult.message).not.toContain('9,999,999')
    }

    // 4. ledgerGeneration change mid-flight invalidates stale query/export (Invariant:)
    expect((await guard.unlock('654321')).ok).toBe(true)
    let releaseGen!: () => void
    const genGate = new Promise<void>((resolve) => {
      releaseGen = resolve
    })
    const staleGenIpc = guard.runGuardedIpc(
      { senderFrame: trustedFrame },
      { channel: 'portfolio:getOverview' },
      async () => {
        await genGate
        return { staleProfileData: true }
      }
    )
    guard.bumpLedgerGeneration()
    releaseGen()
    expect(await staleGenIpc).toMatchObject({ ok: false, error: 'CONFLICT' })
  })

  it('rejects untrusted senderFrame and untrusted origin with UNAUTHORIZED_SENDER', async () => {
    await guard.unlock('654321')

    // Wrong frame object (e.g. iframe) even with same URL
    const wrongFrame: SenderFrameLike = { url: 'http://localhost:5173/index.html', processId: 2 }
    const res1 = await guard.runGuardedIpc(
      { senderFrame: wrongFrame },
      { channel: 'security:getStatus', allowWhileLocked: true },
      async () => 'should-not-run'
    )
    expect(res1).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })

    // Null senderFrame
    const res2 = await guard.runGuardedIpc(
      { senderFrame: null },
      { channel: 'security:getStatus', allowWhileLocked: true },
      async () => 'should-not-run'
    )
    expect(res2).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })

    // Evil origin even if frame matches reference
    const evilFrame: SenderFrameLike = { url: 'https://evil.example.com/phish' }
    const packagedGuard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => evilFrame,
      isPackaged: true
    })
    const res3 = await packagedGuard.runGuardedIpc(
      { senderFrame: evilFrame },
      { channel: 'security:getStatus', allowWhileLocked: true },
      async () => 'should-not-run'
    )
    expect(res3).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })

    // Packaged mode rejects http://localhost too — only file:// allowed
    const devFrameInPackaged: SenderFrameLike = { url: 'http://localhost:5173/index.html' }
    const packagedGuard2 = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => devFrameInPackaged,
      isPackaged: true
    })
    const res4 = await packagedGuard2.runGuardedIpc(
      { senderFrame: devFrameInPackaged },
      { channel: 'security:getStatus', allowWhileLocked: true },
      async () => 'should-not-run'
    )
    expect(res4).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })

    // Packaged mode accepts valid file:// URL inside packagedRendererRoot, rejects UNC / traversal
    const validFileFrame: SenderFrameLike = {
      url: 'file:///C:/Program%20Files/Gildstep/renderer/index.html'
    }
    const packagedGuard3 = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => validFileFrame,
      isPackaged: true,
      packagedRendererRoot: 'C:\\Program Files\\Gildstep\\renderer'
    })
    const res5 = await packagedGuard3.runGuardedIpc(
      { senderFrame: validFileFrame },
      { channel: 'security:getStatus', allowWhileLocked: true },
      async () => 'ok'
    )
    expect(res5).toMatchObject({ ok: true, data: 'ok' })

    const uncEvilFrame: SenderFrameLike = { url: 'file://attacker.example/share/index.html' }
    const packagedUncGuard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => uncEvilFrame,
      isPackaged: true
    })
    expect(
      await packagedUncGuard.runGuardedIpc(
        { senderFrame: uncEvilFrame },
        { channel: 'security:getStatus', allowWhileLocked: true },
        async () => 'nope'
      )
    ).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })

    const outsideRootFrame: SenderFrameLike = { url: 'file:///C:/OtherApp/index.html' }
    const packagedRootGuard = new SecurityGuard({
      lockStore,
      getTrustedMainFrame: () => outsideRootFrame,
      isPackaged: true,
      packagedRendererRoot: 'C:\\Program Files\\Gildstep\\renderer'
    })
    expect(
      await packagedRootGuard.runGuardedIpc(
        { senderFrame: outsideRootFrame },
        { channel: 'security:getStatus', allowWhileLocked: true },
        async () => 'nope'
      )
    ).toMatchObject({ ok: false, error: 'UNAUTHORIZED_SENDER' })
  })

  it('enforces writeGate draining and dbHealth read-only protection', async () => {
    await guard.unlock('654321')
    const event: IpcEventLike = { senderFrame: trustedFrame }

    let releaseWrite!: () => void
    const writeGateBarrier = new Promise<void>((resolve) => {
      releaseWrite = resolve
    })

    // Start an active mutating write
    const activeWrite = guard.runGuardedIpc(
      event,
      { channel: 'ledger:recordTrade', mutatesDb: true },
      async () => {
        await writeGateBarrier
        return 'committed'
      }
    )

    // Begin drain: must NOT resolve until active write finishes, and MUST reject new writes
    let drained = false
    const drainPromise = guard.beginDrain().then(() => {
      drained = true
    })

    const blockedDuringDrain = await guard.runGuardedIpc(
      event,
      { channel: 'ledger:recordTrade', mutatesDb: true },
      async () => 'should-be-blocked'
    )
    expect(blockedDuringDrain).toMatchObject({ ok: false, error: 'WRITE_GATE_DRAINING' })
    expect(drained).toBe(false)

    releaseWrite()
    expect(await activeWrite).toMatchObject({ ok: true, data: 'committed' })
    await drainPromise
    expect(drained).toBe(true)

    // Corrupted DB blocks writes and normal reads while allowing recovery reads
    guard.releaseWriteGate()
    guard.setDbHealth('corrupted_readonly')
    const blockedWrite = await guard.runGuardedIpc(
      event,
      { channel: 'ledger:recordTrade', mutatesDb: true },
      async () => 'nope'
    )
    expect(blockedWrite).toMatchObject({ ok: false, error: 'DB_READONLY_CORRUPTED' })

    const allowedRecovery = await guard.runGuardedIpc(
      event,
      { channel: 'backup:getDbHealth', allowWhenDbUnhealthy: true },
      async () => guard.getDbHealth()
    )
    expect(allowedRecovery).toMatchObject({ ok: true, data: 'corrupted_readonly' })
  })
})

describe('PrivacyNotifier (zero monetary amounts & demo profile suppression)', () => {
  it('never leaks monetary amounts, bill figures, or currency symbols into OS notifications', () => {
    const shown: Array<{ title: string; body: string }> = []
    const factory: OsNotificationFactory = {
      isSupported: () => true,
      create: (opts) => {
        shown.push({ title: opts.title, body: opts.body })
        return { show: vi.fn() }
      }
    }

    let profile: ProfileId = 'real'
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => profile,
      notificationFactory: factory
    })

    // Simulate an overdue credit card bill of ¥12,400 ($1,800 / HK$9,999)
    const res = notifier.notify({
      category: 'obligation_overdue',
      itemCount: 1,
      // Even if caller mistakenly passes context metadata with amounts, builder ignores/strips it
      unsafeMetaForAuditOnly: '招行信用卡尾号8888 逾期 ¥12,400.00 / $1,800 / HK$9,999'
    })

    expect(res.dispatched).toBe(true)
    expect(shown).toHaveLength(1)
    const combined = `${shown[0].title} ${shown[0].body}`
    expect(combined).toContain('星阶 Gildstep')
    expect(combined).not.toMatch(/[¥￥$€£]/)
    expect(combined).not.toContain('HK$')
    expect(combined).not.toContain('12,400')
    expect(combined).not.toContain('12400')
    expect(combined).not.toContain('1,800')
    expect(combined).not.toContain('8888')
    expect(combined).not.toContain('招行')

    // Pure payload builder for shortfall & alert also contains zero currency/amount patterns
    const shortfallPayload = buildSafeNotificationPayload({ category: 'shortfall', itemCount: 2 })
    expect(`${shortfallPayload.title} ${shortfallPayload.body}`).not.toMatch(/[¥￥$€£]|HK\$|\d+\.\d+/)

    // Demo profile MUST suppress OS notifications completely
    profile = 'demo'
    const demoRes = notifier.notify({ category: 'obligation_due', itemCount: 1 })
    expect(demoRes.dispatched).toBe(false)
    expect(demoRes.suppressedReason).toBe('demo_profile')
    expect(shown).toHaveLength(1)
  })
})

describe('BackgroundScheduler (deduplication, catch-up, and health/writeGate pausing)', () => {
  it('deduplicates reminders across restart/sleep catch-up scans and pauses when unhealthy or draining', async () => {
    let dbHealth: 'healthy' | 'corrupted_readonly' = 'healthy'
    let writeGate: 'open' | 'draining' | 'frozen_readonly' = 'open'
    let nowMs = Date.parse('2026-12-11T09:05:00.000Z')

    const shown: Array<{ title: string; body: string }> = []
    const notifier = new PrivacyNotifier({
      getActiveProfile: () => 'real',
      notificationFactory: {
        isSupported: () => true,
        create: (opts) => {
          shown.push({ title: opts.title, body: opts.body })
          return { show: vi.fn() }
        }
      }
    })

    const dedupeStore = new InMemoryReminderDedupeStore()
    const refreshQuotes = vi.fn(async () => undefined)
    const ensureDailySnapshot = vi.fn(async () => undefined)
    const scanDueReminders = vi.fn(async () => [
      { targetKey: 'card_statement:stmt-2026-12', triggerKey: '2026-12-11:T-1', category: 'obligation_due' as const }
    ])

    const scheduler = new BackgroundScheduler({
      guard: {
        getDbHealth: () => dbHealth,
        getWriteGate: () => writeGate,
        isLocked: () => false
      },
      notifier,
      dedupeStore,
      onRefreshQuotes: refreshQuotes,
      onScanDueReminders: scanDueReminders,
      onEnsureDailySnapshot: ensureDailySnapshot,
      nowProvider: () => nowMs
    })

    // First catch-up scan dispatches once and runs daily snapshot check (Invariant:)
    const scan1 = await scheduler.runCatchUpScan()
    expect(scan1.skipped).toBe(false)
    expect(scan1.dispatchedCount).toBe(1)
    expect(ensureDailySnapshot).toHaveBeenCalledTimes(1)
    expect(shown).toHaveLength(1)

    // Second catch-up scan (e.g., after sleep/restart) deduplicates the same (targetKey, triggerKey)
    const scan2 = await scheduler.runCatchUpScan()
    expect(scan2.skipped).toBe(false)
    expect(scan2.dispatchedCount).toBe(0)
    expect(ensureDailySnapshot).toHaveBeenCalledTimes(2)
    expect(shown).toHaveLength(1)

    // When DB is corrupted_readonly, BOTH quote refresh and reminder/snapshot scan are paused/skipped
    dbHealth = 'corrupted_readonly'
    const quoteWhileCorrupted = await scheduler.runQuoteRefreshTick()
    expect(quoteWhileCorrupted.skipped).toBe(true)
    expect(refreshQuotes).not.toHaveBeenCalled()

    const scanWhileCorrupted = await scheduler.runCatchUpScan()
    expect(scanWhileCorrupted.skipped).toBe(true)
    expect(ensureDailySnapshot).toHaveBeenCalledTimes(2)

    // When writeGate is draining, ticks are skipped too
    dbHealth = 'healthy'
    writeGate = 'draining'
    const quoteWhileDraining = await scheduler.runQuoteRefreshTick()
    expect(quoteWhileDraining.skipped).toBe(true)
    expect(refreshQuotes).not.toHaveBeenCalled()

    // When healthy + open, quote refresh runs cleanly
    writeGate = 'open'
    nowMs += 60_000
    const quoteOk = await scheduler.runQuoteRefreshTick()
    expect(quoteOk.skipped).toBe(false)
    expect(refreshQuotes).toHaveBeenCalledTimes(1)
  })

  it('honors card calendarTz and remindTimeHhmm before dispatching or consuming dedupe keys (Invariant:)', () => {
    const card: CreditCardRecord = {
      id: 'card-1',
      accountId: 'acc-card',
      cardName: '招行经典白',
      issuer: '招商银行',
      last4: '8888',
      creditLimitMinor: 10_000_000,
      currency: 'CNY',
      calendarTz: 'Asia/Shanghai',
      statementDay: 5,
      dueDayType: 'fixed_day',
      dueDayValue: 12,
      dueMonthOffset: 'same_month',
      defaultCashAccountId: 'acc-cash',
      repayMode: 'manual',
      remindDaysJson: '[1, 0]',
      remindTimeHhmm: '18:00',
      active: true
    }

    const stmt: StatementRemainingInfo = {
      statementId: 'stmt-1',
      cardId: 'card-1',
      cycleKey: '2026-12',
      dueDate: '2026-12-12',
      currency: 'CNY',
      linkedCashAccountId: 'acc-cash',
      priorBalanceCarriedMinor: 0,
      newChargesMinor: 100_000,
      adjustmentsMinor: 0,
      statementTotalMinor: 100_000,
      allocatedPaidMinor: 0,
      remainingMinor: 100_000,
      isOverdue: false,
      status: 'billed'
    }

    // 08:00 Asia/Shanghai (00:00 UTC) on 2026-12-11 (T-1): BEFORE 18:00 -> MUST NOT fire!
    const earlyMorning = scanDueObligationRemindersPure({
      cards: [card],
      statementsWithRemaining: [stmt],
      recurringObligations: [],
      obligationInstances: [],
      nowIso: '2026-12-11T00:00:00.000Z'
    })
    expect(earlyMorning).toHaveLength(0)

    // 17:59 Asia/Shanghai (09:59 UTC): still before 18:00 -> MUST NOT fire!
    const oneMinuteEarly = scanDueObligationRemindersPure({
      cards: [card],
      statementsWithRemaining: [stmt],
      recurringObligations: [],
      obligationInstances: [],
      nowIso: '2026-12-11T09:59:00.000Z'
    })
    expect(oneMinuteEarly).toHaveLength(0)

    // 18:05 Asia/Shanghai (10:05 UTC): reached 18:00 -> fires T-1 reminder cleanly!
    const afterRemindTime = scanDueObligationRemindersPure({
      cards: [card],
      statementsWithRemaining: [stmt],
      recurringObligations: [],
      obligationInstances: [],
      nowIso: '2026-12-11T10:05:00.000Z'
    })
    expect(afterRemindTime).toEqual([
      {
        targetKey: 'card_statement:stmt-1',
        triggerKey: '2026-12-12:T-1',
        category: 'obligation_due'
      }
    ])
  })
})
