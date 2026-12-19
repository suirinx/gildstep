#!/usr/bin/env node
// Standalone packaged Windows Electron smoke verifier for Gildstep.
//
// 1. Verifies required packaged files exist and are non-empty:
//    - Gildstep.exe
//    - resources/app.asar
//    - resources/app.asar.unpacked/out/main/mcp-stdio-bridge.js
//    - out/main/quant-backtest-worker.js inside resources/app.asar (pure Node fs ASAR header check)
// 2. Spawns Gildstep.exe with GILDSTEP_STEP0_PROBE=1, GILDSTEP_STEP0_OUT=<temp>/step0-probe.json,
//    and isolated temp GILDSTEP_USER_DATA / GILDSTEP_USER_DATA_DIR (cleaned up in finally).
// 3. Verifies exit code 0 and validates Step 0 / Step 1 SQLite + WAL + VACUUM INTO +
//    quotesSession + real production schema startup probe verdict.
// 4. Prints a concise summary (`OK: packaged smoke passed ...`) and exits 0 on pass, 1 on failure.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_UNPACKED_DIR = path.resolve(__dirname, '..', 'release', 'win-unpacked')
const DEFAULT_TIMEOUT_MS = 30_000
const OUTPUT_CAPTURE_CAP = 256 * 1024

const REQUIRED_ARTIFACTS = [
  process.env.GILDSTEP_LAB === '1' ? 'GildstepLab.exe' : 'Gildstep.exe',
  path.join('resources', 'app.asar'),
  path.join('resources', 'app.asar.unpacked', 'out', 'main', 'mcp-stdio-bridge.js')
]

export const REQUIRED_ASAR_ENTRIES = ['out/main/quant-backtest-worker.js']
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024

const REQUIRED_VERDICT_TRUE_FLAGS = [
  'ok',
  'isPackaged',
  'nodeSqliteAvailable',
  'walOk',
  'txCommitOk',
  'vacuumIntoOk',
  'reopenPersisted',
  'quotesSessionSetProxyOk',
  'quotesSessionFetchOk',
  'quotesSessionCloseConnectionsOk',
  'realSchemaStartupQueryOk'
]

function printUsage() {
  console.log(
    [
      'Usage: node scripts/smoke-packaged-electron.mjs [options]',
      '',
      'Options:',
      `  --unpacked-dir <path>  Path to win-unpacked directory (default: ${DEFAULT_UNPACKED_DIR})`,
      `  --timeout-ms <ms>      Child process timeout in milliseconds (default: ${DEFAULT_TIMEOUT_MS})`,
      '  -h, --help             Show this help message'
    ].join('\n')
  )
}

function parseCliArgs(argv) {
  let unpackedDir = DEFAULT_UNPACKED_DIR
  let timeoutMs = DEFAULT_TIMEOUT_MS

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      return { help: true, unpackedDir, timeoutMs }
    }
    if (arg === '--unpacked-dir') {
      const next = argv[i + 1]
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --unpacked-dir')
      }
      unpackedDir = path.resolve(next)
      i += 1
      continue
    }
    if (arg.startsWith('--unpacked-dir=')) {
      const val = arg.slice('--unpacked-dir='.length).trim()
      if (!val) throw new Error('Missing value for --unpacked-dir=')
      unpackedDir = path.resolve(val)
      continue
    }
    if (arg === '--timeout-ms') {
      const next = argv[i + 1]
      const parsed = Number(next)
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${String(next)}`)
      }
      timeoutMs = Math.trunc(parsed)
      i += 1
      continue
    }
    if (arg.startsWith('--timeout-ms=')) {
      const parsed = Number(arg.slice('--timeout-ms='.length))
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${arg}`)
      }
      timeoutMs = Math.trunc(parsed)
      continue
    }
    throw new Error(`Unknown CLI argument: ${arg}`)
  }

  return { help: false, unpackedDir, timeoutMs }
}

function assertNonEmptyFile(filePath, label) {
  let stat
  try {
    stat = fs.statSync(filePath)
  } catch {
    throw new Error(`Required packaged artifact missing: ${label} (${filePath})`)
  }
  if (!stat.isFile()) {
    throw new Error(`Required packaged artifact is not a regular file: ${label} (${filePath})`)
  }
  if (stat.size <= 0) {
    throw new Error(`Required packaged artifact is empty (0 bytes): ${label} (${filePath})`)
  }
  return stat.size
}

/**
 * Pure Node `fs` Chromium-Pickle ASAR header reader (zero external dependencies).
 */
export function readAsarHeaderSync(asarPath) {
  let fd
  try {
    fd = fs.openSync(asarPath, 'r')
  } catch {
    throw new Error(`Unable to open ASAR archive: ${asarPath}`)
  }

  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size < 16) {
      throw new Error(`Invalid or truncated ASAR archive (${stat.size} bytes): ${asarPath}`)
    }

    const sizeBuf = Buffer.alloc(8)
    if (fs.readSync(fd, sizeBuf, 0, 8, 0) !== 8) {
      throw new Error(`Unable to read ASAR header size prefix: ${asarPath}`)
    }
    const sizePayloadSize = sizeBuf.readUInt32LE(0)
    if (sizePayloadSize !== 4) {
      throw new Error(`Unexpected ASAR size pickle payload (${sizePayloadSize}): ${asarPath}`)
    }

    const headerPickleSize = sizeBuf.readUInt32LE(4)
    if (
      headerPickleSize < 8 ||
      headerPickleSize > MAX_ASAR_HEADER_BYTES ||
      8 + headerPickleSize > stat.size
    ) {
      throw new Error(
        `Invalid ASAR header size (${headerPickleSize} bytes, archive=${stat.size} bytes): ${asarPath}`
      )
    }

    const headerBuf = Buffer.alloc(headerPickleSize)
    if (fs.readSync(fd, headerBuf, 0, headerPickleSize, 8) !== headerPickleSize) {
      throw new Error(`Unable to read full ASAR header (${headerPickleSize} bytes): ${asarPath}`)
    }

    const headerPayloadSize = headerBuf.readUInt32LE(0)
    const headerPickleHeaderSize = headerBuf.length - headerPayloadSize
    if (
      headerPickleHeaderSize < 4 ||
      headerPickleHeaderSize % 4 !== 0 ||
      headerPickleHeaderSize + 4 > headerBuf.length
    ) {
      throw new Error(`Malformed ASAR header pickle structure: ${asarPath}`)
    }

    const jsonByteLen = headerBuf.readInt32LE(headerPickleHeaderSize)
    const jsonStart = headerPickleHeaderSize + 4
    if (jsonByteLen <= 0 || jsonStart + jsonByteLen > headerBuf.length) {
      throw new Error(`Malformed ASAR header JSON length (${jsonByteLen}): ${asarPath}`)
    }

    const headerJson = headerBuf.toString('utf8', jsonStart, jsonStart + jsonByteLen)
    let header
    try {
      header = JSON.parse(headerJson)
    } catch (err) {
      throw new Error(
        `Invalid ASAR header JSON (${err instanceof Error ? err.message : String(err)}): ${asarPath}`
      )
    }

    if (!header || typeof header !== 'object' || !header.files || typeof header.files !== 'object') {
      throw new Error(`ASAR header JSON missing root "files" directory map: ${asarPath}`)
    }

    return {
      header,
      headerSize: headerPickleSize,
      dataOffset: 8 + headerPickleSize,
      archiveBytes: stat.size
    }
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * Verifies that `entryRelPath` (e.g. `out/main/quant-backtest-worker.js`) exists inside `asarPath`
 * (or its `.unpacked` sibling when `unpacked: true`) and has a valid non-empty byte size.
 */
export function verifyAsarEntryNonEmpty(asarPath, entryRelPath) {
  const { header, dataOffset, archiveBytes } = readAsarHeaderSync(asarPath)
  const segments = entryRelPath
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (segments.length === 0) {
    throw new Error('ASAR entry path must not be empty')
  }

  let node = header
  for (const seg of segments) {
    if (
      !node ||
      typeof node !== 'object' ||
      !node.files ||
      typeof node.files !== 'object' ||
      !Object.prototype.hasOwnProperty.call(node.files, seg)
    ) {
      throw new Error(`Required ASAR entry missing: ${entryRelPath} (inside ${asarPath})`)
    }
    node = node.files[seg]
  }

  if (!node || typeof node !== 'object' || (node.files && typeof node.files === 'object')) {
    throw new Error(`Required ASAR entry is not a regular file: ${entryRelPath} (inside ${asarPath})`)
  }
  if (typeof node.size !== 'number' || !Number.isFinite(node.size) || node.size <= 0) {
    throw new Error(
      `Required ASAR entry is empty (size=${String(node.size)}): ${entryRelPath} (inside ${asarPath})`
    )
  }

  if (node.unpacked === true) {
    const unpackedPath = path.join(`${asarPath}.unpacked`, ...segments)
    const diskSize = assertNonEmptyFile(unpackedPath, `unpacked:${entryRelPath}`)
    return { size: diskSize, unpacked: true, offset: null }
  }

  const parsedOffset = Number(node.offset)
  if (
    node.offset === undefined ||
    !Number.isFinite(parsedOffset) ||
    !Number.isInteger(parsedOffset) ||
    parsedOffset < 0
  ) {
    throw new Error(
      `Required ASAR entry has invalid offset (${String(node.offset)}): ${entryRelPath} (inside ${asarPath})`
    )
  }

  if (dataOffset + parsedOffset + node.size > archiveBytes) {
    throw new Error(
      `Required ASAR entry exceeds archive bounds (offset=${parsedOffset}, size=${node.size}, archiveBytes=${archiveBytes}): ${entryRelPath}`
    )
  }

  return { size: node.size, unpacked: false, offset: parsedOffset }
}

function killProcessTree(child) {
  if (!child) return
  if (process.platform === 'win32' && typeof child.pid === 'number') {
    const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT
    const taskkill = systemRoot
      ? path.join(systemRoot, 'System32', 'taskkill.exe')
      : 'taskkill.exe'
    try {
      const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.on('error', () => undefined)
    } catch {
      // fall through to SIGKILL
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // already exited
  }
}

function runPackagedProbeProcess(exePath, unpackedDir, tempUserDataDir, probeOutPath, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let stdout = ''
    let stderr = ''
    let killGraceTimer = null

    const childEnv = {
      ...process.env,
      GILDSTEP_STEP0_PROBE: '1',
      GILDSTEP_STEP0_OUT: probeOutPath,
      GILDSTEP_USER_DATA: tempUserDataDir,
      GILDSTEP_USER_DATA_DIR: tempUserDataDir
    }

    let child
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      if (killGraceTimer) clearTimeout(killGraceTimer)
      try {
        child?.stdout?.destroy()
        child?.stderr?.destroy()
      } catch {
        // ignore
      }
      resolve(result)
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
      killGraceTimer = setTimeout(() => {
        finish({ code: null, stdout, stderr, timedOut: true, spawnError: null })
      }, 2_000)
    }, timeoutMs)

    try {
      child = spawn(exePath, [], {
        shell: false,
        windowsHide: true,
        cwd: unpackedDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe']
      })
    } catch (err) {
      finish({
        code: null,
        stdout,
        stderr,
        timedOut: false,
        spawnError: err instanceof Error ? err.message : String(err)
      })
      return
    }

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < OUTPUT_CAPTURE_CAP) {
        stdout += chunk.toString('utf8')
      }
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < OUTPUT_CAPTURE_CAP) {
        stderr += chunk.toString('utf8')
      }
    })
    child.on('error', (err) => {
      finish({
        code: null,
        stdout,
        stderr,
        timedOut,
        spawnError: err.message
      })
    })
    child.on('close', (code) => {
      finish({
        code,
        stdout,
        stderr,
        timedOut,
        spawnError: null
      })
    })
  })
}

function parseStep0Verdict(probeOutPath, stdout) {
  if (fs.existsSync(probeOutPath)) {
    const raw = fs.readFileSync(probeOutPath, 'utf8')
    return JSON.parse(raw)
  }

  const marker = 'GILDSTEP_STEP0_VERDICT='
  const markerIdx = stdout.indexOf(marker)
  if (markerIdx !== -1) {
    const afterMarker = stdout.slice(markerIdx + marker.length).trim()
    const firstBrace = afterMarker.indexOf('{')
    const lastBrace = afterMarker.lastIndexOf('}')
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(afterMarker.slice(firstBrace, lastBrace + 1))
    }
  }

  throw new Error(`Step 0 probe JSON file not produced at ${probeOutPath}`)
}

function validateStep0Verdict(verdict) {
  if (!verdict || typeof verdict !== 'object' || Array.isArray(verdict)) {
    throw new Error('Step 0 probe verdict is not a valid JSON object')
  }

  const failedFlags = REQUIRED_VERDICT_TRUE_FLAGS.filter((key) => verdict[key] !== true)
  if (verdict.mainIntegrityCheck !== 'ok') {
    failedFlags.push(`mainIntegrityCheck=${String(verdict.mainIntegrityCheck)}`)
  }
  if (verdict.backupIntegrityCheck !== 'ok') {
    failedFlags.push(`backupIntegrityCheck=${String(verdict.backupIntegrityCheck)}`)
  }

  if (failedFlags.length > 0) {
    const extraErr = verdict.error ? ` (error=${verdict.error})` : ''
    throw new Error(`Step 0/1 probe checks failed: ${failedFlags.join(', ')}${extraErr}`)
  }
}

async function main() {
  const startedAt = Date.now()
  const { help, unpackedDir, timeoutMs } = parseCliArgs(process.argv.slice(2))
  if (help) {
    printUsage()
    process.exit(0)
  }

  let dirStat
  try {
    dirStat = fs.statSync(unpackedDir)
  } catch {
    throw new Error(`Unpacked build directory does not exist: ${unpackedDir}`)
  }
  if (!dirStat.isDirectory()) {
    throw new Error(`Unpacked build path is not a directory: ${unpackedDir}`)
  }

  const artifactSizes = {}
  for (const relPath of REQUIRED_ARTIFACTS) {
    artifactSizes[relPath] = assertNonEmptyFile(path.join(unpackedDir, relPath), relPath)
  }

  const asarPath = path.join(unpackedDir, 'resources', 'app.asar')
  const asarEntryInfo = {}
  for (const entryRelPath of REQUIRED_ASAR_ENTRIES) {
    asarEntryInfo[entryRelPath] = verifyAsarEntryNonEmpty(asarPath, entryRelPath)
  }

  const exePath = path.join(unpackedDir, process.env.GILDSTEP_LAB === '1' ? 'GildstepLab.exe' : 'Gildstep.exe')
  const tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gildstep-packaged-smoke-'))
  const probeOutPath = path.join(tempUserDataDir, 'step0-probe.json')

  try {
    const run = await runPackagedProbeProcess(
      exePath,
      unpackedDir,
      tempUserDataDir,
      probeOutPath,
      timeoutMs
    )

    if (run.spawnError) {
      throw new Error(`Failed to spawn Gildstep.exe: ${run.spawnError}`)
    }
    if (run.timedOut) {
      throw new Error(`Gildstep.exe Step 0 probe timed out after ${timeoutMs}ms`)
    }

    let verdict = null
    let parseErr = null
    try {
      verdict = parseStep0Verdict(probeOutPath, run.stdout)
    } catch (err) {
      parseErr = err instanceof Error ? err : new Error(String(err))
    }

    if (run.code !== 0) {
      const verdictErr = verdict && typeof verdict.error === 'string' ? `; verdict.error=${verdict.error}` : ''
      const stderrTail = run.stderr.trim().slice(-400)
      const tailPart = stderrTail ? `; stderr=${stderrTail}` : ''
      throw new Error(`Gildstep.exe exited with code ${String(run.code)}${verdictErr}${tailPart}`)
    }

    if (parseErr) {
      throw parseErr
    }

    validateStep0Verdict(verdict)

    const durationMs = Math.max(0, Date.now() - startedAt)
    const workerSize = asarEntryInfo['out/main/quant-backtest-worker.js']?.size ?? 0
    console.log(
      `OK: packaged smoke passed (electron=${verdict.electronVersion}, node=${verdict.nodeVersion}, isPackaged=${verdict.isPackaged}, sqlite=${verdict.nodeSqliteAvailable}, wal=${verdict.walOk}, vacuumInto=${verdict.vacuumIntoOk}, schemaStartup=${verdict.realSchemaStartupQueryOk}, asarBytes=${artifactSizes[path.join('resources', 'app.asar')]}, workerBytes=${workerSize}, durationMs=${durationMs})`
    )
    process.exit(0)
  } finally {
    try {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // best effort temp directory cleanup on Windows
    }
  }
}

const isDirectExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectExecution) {
  main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`FAIL: packaged smoke failed — ${message}`)
    process.exit(1)
  })
}
