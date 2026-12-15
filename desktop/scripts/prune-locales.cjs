'use strict'

const fs = require('node:fs')
const path = require('node:path')

const KEEP_LOCALE_PAKS = new Set(['zh-CN.pak', 'zh-TW.pak', 'en-US.pak'])

/**
 * Electron fuse hardening applied to the packaged executable.
 * - RunAsNode=false: the shipped binary cannot be abused as a generic Node runtime via ELECTRON_RUN_AS_NODE.
 * - EnableNodeOptionsEnvironmentVariable=false / EnableNodeCliInspectArguments=false: no NODE_OPTIONS or
 *   --inspect injection into the main process.
 * - OnlyLoadAppFromAsar=true: the app code is only ever loaded from `resources/app.asar`.
 * - EnableCookieEncryption=true: on-disk cookie stores (isolated quote / intel sessions) are OS-encrypted.
 * The local MCP stdio bridge is unaffected: it ships unpacked and is run by the user's own Node runtime.
 */
const DESIRED_FUSES = Object.freeze({
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  OnlyLoadAppFromAsar: true
})

function pruneLocales(appOutDir) {
  const localesDir = path.join(appOutDir, 'locales')
  if (!fs.existsSync(localesDir)) {
    console.log('[prune-locales] Skipped: locales directory not found')
    return
  }

  const entries = fs.readdirSync(localesDir, { withFileTypes: true })
  let removedCount = 0
  let removedBytes = 0
  const keptFiles = []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pak')) {
      continue
    }
    const fullPath = path.join(localesDir, entry.name)
    if (KEEP_LOCALE_PAKS.has(entry.name)) {
      keptFiles.push(entry.name)
      continue
    }
    const stat = fs.statSync(fullPath)
    fs.unlinkSync(fullPath)
    removedCount += 1
    removedBytes += stat.size
  }

  for (const required of KEEP_LOCALE_PAKS) {
    if (!keptFiles.includes(required)) {
      throw new Error(`[prune-locales] Expected locale pack missing after prune: ${required}`)
    }
  }

  const savedMiB = (removedBytes / (1024 * 1024)).toFixed(2)
  console.log(
    `[prune-locales] Removed ${removedCount} unused locale packs (${savedMiB} MiB saved); kept: ${keptFiles.sort().join(', ')}`
  )
}

function loadFusesModule() {
  try {
    return require('@electron/fuses')
  } catch {
    return null
  }
}

function resolveElectronBinaryPath(context) {
  const appOutDir = context.appOutDir
  const platform = context.electronPlatformName || process.platform
  const packager = context.packager || {}
  const appInfo = packager.appInfo || {}
  const productFilename = appInfo.productFilename || 'Gildstep'
  const executableName =
    (packager.platformSpecificBuildOptions && packager.platformSpecificBuildOptions.executableName) ||
    (packager.config && packager.config.executableName) ||
    productFilename

  const candidates =
    platform === 'darwin' || platform === 'mas'
      ? [path.join(appOutDir, `${productFilename}.app`)]
      : platform === 'win32'
        ? [path.join(appOutDir, `${executableName}.exe`), path.join(appOutDir, `${productFilename}.exe`)]
        : [path.join(appOutDir, executableName), path.join(appOutDir, productFilename.toLowerCase())]

  return candidates.find((candidate) => fs.existsSync(candidate)) || null
}

async function applyElectronFuses(context) {
  const fusesModule = loadFusesModule()
  if (!fusesModule || typeof fusesModule.flipFuses !== 'function') {
    throw new Error(
      '[electron-fuses] Required @electron/fuses package is missing or invalid; refusing to package unhardened binary'
    )
  }

  const binaryPath = resolveElectronBinaryPath(context)
  if (!binaryPath) {
    throw new Error('[electron-fuses] Packaged Electron executable not found in appOutDir')
  }

  const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options } = fusesModule
  if (typeof getCurrentFuseWire !== 'function') {
    throw new Error('[electron-fuses] @electron/fuses.getCurrentFuseWire is required for strict fuse verification')
  }
  const platform = context.electronPlatformName || process.platform
  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: platform === 'darwin' && context.arch === 3 /* arm64 */
  }
  for (const [name, value] of Object.entries(DESIRED_FUSES)) {
    fuseConfig[FuseV1Options[name]] = value
  }

  await flipFuses(binaryPath, fuseConfig)

  // Read back and fail loudly if any requested fuse did not stick.
  const wire = await getCurrentFuseWire(binaryPath)
  const ENABLE = 49
  const DISABLE = 48
  const mismatched = []
  for (const [name, value] of Object.entries(DESIRED_FUSES)) {
    const state = wire[FuseV1Options[name]]
    if (state !== (value ? ENABLE : DISABLE)) {
      mismatched.push(name)
    }
  }
  if (mismatched.length > 0) {
    throw new Error(`[electron-fuses] Fuse verification failed for: ${mismatched.join(', ')}`)
  }

  console.log(
    `[electron-fuses] Applied to ${path.basename(binaryPath)}: ${Object.entries(DESIRED_FUSES)
      .map(([name, value]) => `${name}=${value}`)
      .join(', ')}`
  )
}

/**
 * electron-builder `afterPack` hook.
 * 1. Removes unused Chromium locale `.pak` files inside `<appOutDir>/locales/` while strictly leaving all
 *    runtime binaries, DLLs, ANGLE/WARP/SwiftShader, `icudtl.dat`, `resources.pak`, and kept locale packs untouched.
 * 2. Flips Electron security fuses on the packaged executable when `@electron/fuses` is resolvable.
 */
module.exports = async function afterPack(context) {
  const appOutDir = context && context.appOutDir
  if (!appOutDir || typeof appOutDir !== 'string') {
    throw new Error('[prune-locales] Missing context.appOutDir')
  }

  pruneLocales(appOutDir)
  await applyElectronFuses(context)
}

module.exports.DESIRED_FUSES = DESIRED_FUSES
module.exports.resolveElectronBinaryPath = resolveElectronBinaryPath
