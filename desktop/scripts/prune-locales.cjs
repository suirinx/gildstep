'use strict'

const fs = require('node:fs')
const path = require('node:path')

const KEEP_LOCALE_PAKS = new Set(['zh-CN.pak', 'en-US.pak'])

const KEEP_DARWIN_LPROJS = new Set([
  'en.lproj',
  'en_US.lproj',
  'zh_CN.lproj',
  'zh-Hans.lproj',
  'Base.lproj'
])
const KEEP_DARWIN_LPROJS_LOWER = new Set([...KEEP_DARWIN_LPROJS].map((name) => name.toLowerCase()))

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

function getDirectorySizeBytes(targetDir) {
  let total = 0
  const stack = [targetDir]
  while (stack.length > 0) {
    const current = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name)
      if (entry.isSymbolicLink()) {
        continue
      }
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        try {
          total += fs.statSync(fullPath).size
        } catch {
          // ignore transient stat errors
        }
      }
    }
  }
  return total
}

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

function pruneDarwinLprojDir(resourcesDir, { requireCoreLocales = false } = {}) {
  if (!fs.existsSync(resourcesDir)) {
    return { removedCount: 0, removedBytes: 0, keptDirs: [] }
  }

  const entries = fs.readdirSync(resourcesDir, { withFileTypes: true })
  let removedCount = 0
  let removedBytes = 0
  const keptDirs = []
  let totalLprojSeen = 0

  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      continue
    }
    const lowerName = entry.name.toLowerCase()
    if (!lowerName.endsWith('.lproj')) {
      continue
    }
    totalLprojSeen += 1
    const fullPath = path.join(resourcesDir, entry.name)
    if (KEEP_DARWIN_LPROJS_LOWER.has(lowerName)) {
      keptDirs.push(entry.name)
      continue
    }
    removedBytes += getDirectorySizeBytes(fullPath)
    fs.rmSync(fullPath, { recursive: true, force: true })
    removedCount += 1
  }

  if (requireCoreLocales && totalLprojSeen > 0) {
    const keptLower = new Set(keptDirs.map((name) => name.toLowerCase()))
    const hasEn = keptLower.has('en.lproj') || keptLower.has('en_us.lproj')
    const hasZh = keptLower.has('zh_cn.lproj') || keptLower.has('zh-hans.lproj')
    if (!hasEn || !hasZh) {
      throw new Error(
        `[prune-locales] Expected en and zh-CN .lproj directories in ${resourcesDir}; kept: ${keptDirs.sort().join(', ') || '(none)'}`
      )
    }
  }

  return { removedCount, removedBytes, keptDirs: keptDirs.sort() }
}

function pruneDarwinLocales(context) {
  const appBundlePath = resolveElectronBinaryPath(context)
  if (!appBundlePath || !appBundlePath.endsWith('.app')) {
    throw new Error('[prune-locales] Packaged macOS .app bundle not found in appOutDir')
  }

  const frameworkResourcesDir = path.join(
    appBundlePath,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions',
    'A',
    'Resources'
  )
  const appResourcesDir = path.join(appBundlePath, 'Contents', 'Resources')

  const frameworkResult = pruneDarwinLprojDir(frameworkResourcesDir, { requireCoreLocales: true })
  const appResult = pruneDarwinLprojDir(appResourcesDir, { requireCoreLocales: false })

  const totalRemoved = frameworkResult.removedCount + appResult.removedCount
  const totalSavedMiB = ((frameworkResult.removedBytes + appResult.removedBytes) / (1024 * 1024)).toFixed(2)
  console.log(
    `[prune-locales] macOS (${path.basename(appBundlePath)}): removed ${totalRemoved} unused .lproj directories (${totalSavedMiB} MiB saved); framework kept: [${frameworkResult.keptDirs.join(', ')}]; app kept: [${appResult.keptDirs.join(', ')}]`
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

async function verifyElectronFuses(binaryPath) {
  const fusesModule = loadFusesModule()
  if (!fusesModule || typeof fusesModule.getCurrentFuseWire !== 'function') {
    throw new Error('[electron-fuses] @electron/fuses.getCurrentFuseWire is required for strict fuse verification')
  }
  const { getCurrentFuseWire, FuseV1Options } = fusesModule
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
    throw new Error(`[electron-fuses] Fuse verification failed for ${path.basename(binaryPath)}: ${mismatched.join(', ')}`)
  }
  return wire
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

  const { flipFuses, FuseVersion, FuseV1Options } = fusesModule
  const platform = context.electronPlatformName || process.platform
  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: (platform === 'darwin' || platform === 'mas') && context.arch === 3 /* arm64 */
  }
  for (const [name, value] of Object.entries(DESIRED_FUSES)) {
    fuseConfig[FuseV1Options[name]] = value
  }

  await flipFuses(binaryPath, fuseConfig)
  await verifyElectronFuses(binaryPath)

  console.log(
    `[electron-fuses] Applied & verified 5/5 fuses on ${path.basename(binaryPath)}: ${Object.entries(DESIRED_FUSES)
      .map(([name, value]) => `${name}=${value}`)
      .join(', ')}`
  )
}

/**
 * electron-builder `afterPack` hook.
 * 1. On Windows/Linux: removes unused Chromium locale `.pak` files inside `<appOutDir>/locales/` keeping ONLY
 *    `en-US.pak` and `zh-CN.pak`, while leaving all runtime binaries, DLLs, ANGLE/WARP/SwiftShader, `icudtl.dat`,
 *    and `resources.pak` untouched.
 * 2. On macOS (`darwin`/`mas`): removes unused `.lproj` directories in `Electron Framework.framework/Versions/A/Resources`
 *    and `Contents/Resources`, keeping `en.lproj`, `en_US.lproj`, `zh_CN.lproj`, `zh-Hans.lproj`, and `Base.lproj`,
 *    while leaving all frameworks, binaries, `icudtl.dat`, `icon.icns`, and `app.asar` untouched.
 * 3. Flips and strictly verifies all 5 Electron security fuses on the packaged Windows `.exe` or macOS `.app`.
 */
module.exports = async function afterPack(context) {
  const appOutDir = context && context.appOutDir
  if (!appOutDir || typeof appOutDir !== 'string') {
    throw new Error('[prune-locales] Missing context.appOutDir')
  }

  const platform = context.electronPlatformName || process.platform
  if (platform === 'darwin' || platform === 'mas') {
    pruneDarwinLocales(context)
  } else {
    pruneLocales(appOutDir)
  }
  await applyElectronFuses(context)
}

module.exports.DESIRED_FUSES = DESIRED_FUSES
module.exports.KEEP_LOCALE_PAKS = KEEP_LOCALE_PAKS
module.exports.KEEP_DARWIN_LPROJS = KEEP_DARWIN_LPROJS
module.exports.pruneLocales = pruneLocales
module.exports.pruneDarwinLocales = pruneDarwinLocales
module.exports.resolveElectronBinaryPath = resolveElectronBinaryPath
module.exports.verifyElectronFuses = verifyElectronFuses
