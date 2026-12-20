#!/usr/bin/env node
// Pure-Node bundle & ASAR size analyzer for Gildstep Desktop.
// Prints size breakdown of `desktop/out/`, `desktop/resources/`, and packaged `app.asar` (when present).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAsarHeaderSync } from './smoke-packaged-electron.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_ROOT = path.resolve(__dirname, '..')
const DEFAULT_OUT_DIR = path.join(DESKTOP_ROOT, 'out')
const RESOURCES_DIR = path.join(DESKTOP_ROOT, 'resources')

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}

function parseCliArgs(argv) {
  let topN = 15
  let jsonMode = false
  let outDir = DEFAULT_OUT_DIR
  let asarPath = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') {
      jsonMode = true
      continue
    }
    if (arg === '--top' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[++i], 10)
      if (Number.isFinite(parsed) && parsed > 0) topN = parsed
      continue
    }
    if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(argv[++i])
      continue
    }
    if (arg === '--asar' && argv[i + 1]) {
      asarPath = path.resolve(argv[++i])
      continue
    }
  }
  return { topN, jsonMode, outDir, asarPath }
}

function walkFiles(baseDir, relPrefix = '', acc = []) {
  if (!fs.existsSync(baseDir)) return acc
  const entries = fs.readdirSync(baseDir, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(baseDir, entry.name)
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      walkFiles(full, rel, acc)
    } else if (entry.isFile()) {
      acc.push({ rel, bytes: fs.statSync(full).size })
    }
  }
  return acc
}

function flattenAsarEntries(node, prefix = '', acc = []) {
  if (!node || typeof node !== 'object' || !node.files) return acc
  for (const [name, child] of Object.entries(node.files)) {
    const rel = prefix ? `${prefix}/${name}` : name
    if (child && typeof child === 'object' && child.files) {
      flattenAsarEntries(child, rel, acc)
    } else if (child && typeof child === 'object' && typeof child.size === 'number') {
      acc.push({ rel, bytes: child.size, unpacked: child.unpacked === true })
    }
  }
  return acc
}

function detectPackagedAsar() {
  const candidates = [
    path.join(DESKTOP_ROOT, 'release', 'win-unpacked', 'resources', 'app.asar'),
    path.join(DESKTOP_ROOT, 'release', 'mac-arm64', 'Gildstep.app', 'Contents', 'Resources', 'app.asar'),
    path.join(DESKTOP_ROOT, 'release', 'mac', 'Gildstep.app', 'Contents', 'Resources', 'app.asar'),
    path.join(DESKTOP_ROOT, 'release', 'mac-x64', 'Gildstep.app', 'Contents', 'Resources', 'app.asar')
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) || null
}

function groupBySection(files) {
  const sections = {}
  for (const file of files) {
    const parts = file.rel.split('/')
    const key =
      parts[0] === 'out' && parts.length >= 2
        ? `${parts[0]}/${parts[1]}`
        : parts[0]
    sections[key] = (sections[key] || 0) + file.bytes
  }
  return Object.entries(sections)
    .map(([section, bytes]) => ({ section, bytes }))
    .sort((a, b) => b.bytes - a.bytes)
}

function main() {
  const { topN, jsonMode, outDir, asarPath: requestedAsar } = parseCliArgs(process.argv.slice(2))

  const outFiles = walkFiles(outDir, 'out')
  const outTotalBytes = outFiles.reduce((sum, f) => sum + f.bytes, 0)
  const outSections = groupBySection(outFiles)
  const topOutFiles = [...outFiles].sort((a, b) => b.bytes - a.bytes).slice(0, topN)
  const mainEntry = outFiles.find((f) => f.rel === 'out/main/index.js') || null

  const resourceFiles = walkFiles(RESOURCES_DIR, 'resources')
  const resourceTotalBytes = resourceFiles.reduce((sum, f) => sum + f.bytes, 0)

  const resolvedAsar = requestedAsar || detectPackagedAsar()
  let asarReport = null
  if (resolvedAsar && fs.existsSync(resolvedAsar)) {
    const { header, archiveBytes } = readAsarHeaderSync(resolvedAsar)
    const entries = flattenAsarEntries(header)
    const hasIcnsInAsar = entries.some((e) => e.rel.toLowerCase().endsWith('.icns'))
    asarReport = {
      path: path.relative(DESKTOP_ROOT, resolvedAsar).replace(/\\/g, '/'),
      archiveBytes,
      entryCount: entries.length,
      hasIcnsInAsar,
      sections: groupBySection(entries),
      topEntries: [...entries].sort((a, b) => b.bytes - a.bytes).slice(0, topN)
    }
  }

  const report = {
    out: {
      exists: fs.existsSync(outDir),
      fileCount: outFiles.length,
      totalBytes: outTotalBytes,
      mainIndexBytes: mainEntry ? mainEntry.bytes : 0,
      sections: outSections,
      topFiles: topOutFiles
    },
    resources: {
      fileCount: resourceFiles.length,
      totalBytes: resourceTotalBytes,
      files: resourceFiles.sort((a, b) => b.bytes - a.bytes)
    },
    asar: asarReport
  }

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2))
    return
  }

  console.log('=== Gildstep Desktop Bundle Analysis ===')
  if (!report.out.exists) {
    console.log('desktop/out/: not found (run `npm run build` first)')
  } else {
    console.log(
      `desktop/out/: ${formatMiB(outTotalBytes)} (${outTotalBytes.toLocaleString('en-US')} B, ${outFiles.length} files)`
    )
    for (const s of outSections) {
      console.log(`  - ${s.section.padEnd(16)} ${formatKiB(s.bytes).padStart(10)} (${formatMiB(s.bytes)})`)
    }
    if (mainEntry) {
      console.log(`  * main entry:      ${formatKiB(mainEntry.bytes)} (${mainEntry.bytes.toLocaleString('en-US')} B)`)
    }
    console.log(`\nTop ${topOutFiles.length} files in desktop/out/:`)
    for (const [idx, f] of topOutFiles.entries()) {
      console.log(`  ${String(idx + 1).padStart(2)}. ${formatKiB(f.bytes).padStart(10)}  ${f.rel}`)
    }
  }

  console.log(`\ndesktop/resources/: ${formatKiB(resourceTotalBytes)} (${resourceFiles.length} files)`)
  for (const f of report.resources.files) {
    console.log(`  - ${formatKiB(f.bytes).padStart(10)}  ${f.rel}`)
  }

  if (asarReport) {
    console.log(
      `\nPackaged ASAR (${asarReport.path}): ${formatMiB(asarReport.archiveBytes)} (${asarReport.archiveBytes.toLocaleString('en-US')} B, ${asarReport.entryCount} entries)`
    )
    for (const s of asarReport.sections) {
      console.log(`  - ${s.section.padEnd(24)} ${formatKiB(s.bytes).padStart(10)}`)
    }
    if (asarReport.hasIcnsInAsar) {
      console.warn('  [WARN] Found .icns icon unexpectedly bundled inside app.asar!')
    } else {
      console.log('  * ASAR hygiene check:    0 .icns files inside app.asar (OK)')
    }
  } else {
    console.log('\nPackaged ASAR: not found (run `npm run pack:dir` or `npm run dist:*` to analyze app.asar)')
  }
}

main()
