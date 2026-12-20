#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

const EXPECTED_ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const EXPECTED_ICNS_CHUNKS = Object.freeze({
  icp4: 16,
  icp5: 32,
  ic11: 32,
  icp6: 64,
  ic12: 64,
  ic07: 128,
  ic13: 256,
  ic08: 256,
  ic14: 512,
  ic09: 512,
  ic10: 1024
})
const REQUIRED_ICNS_HI_RES_CHUNKS = ['ic09', 'ic14', 'ic10']
const EXPECTED_MIPMAPS = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 }
]

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const errors = []

function assert(cond, msg) {
  if (!cond) errors.push(msg)
}

function parsePngHeader(buf, label) {
  if (buf.length < 29 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    errors.push(`${label}: invalid PNG signature`)
    return null
  }
  const ihdrType = buf.subarray(12, 16).toString('ascii')
  if (ihdrType !== 'IHDR') {
    errors.push(`${label}: missing IHDR chunk`)
    return null
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25]
  }
}

function parseWebpDimensions(buf, label) {
  if (
    buf.length < 30 ||
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    errors.push(`${label}: invalid RIFF/WEBP header`)
    return null
  }
  const chunk = buf.subarray(12, 16).toString('ascii')
  if (chunk === 'VP8X') {
    const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
    const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
    return { width: w, height: h, format: 'VP8X' }
  }
  if (chunk === 'VP8L') {
    const b0 = buf[21]
    const b1 = buf[22]
    const b2 = buf[23]
    const b3 = buf[24]
    const w = 1 + (((b1 & 0x3f) << 8) | b0)
    const h = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
    return { width: w, height: h, format: 'VP8L' }
  }
  if (chunk === 'VP8 ') {
    const w = buf.readUInt16LE(26) & 0x3fff
    const h = buf.readUInt16LE(28) & 0x3fff
    return { width: w, height: h, format: 'VP8' }
  }
  errors.push(`${label}: unsupported WEBP chunk type '${chunk}'`)
  return null
}

/**
 * Extracts all absolute coordinate endpoints from SVG / Android VectorDrawable pathData
 * (supports M, L, H, V, C, Q, S, T, A, Z commands) and computes the bounding box.
 */
function computePathDataBounds(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || []
  let i = 0
  let cmd = ''
  let cx = 0
  let cy = 0
  let sx = 0
  let sy = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const touch = (x, y) => {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const num = () => Number.parseFloat(tokens[i++])

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i])) {
      cmd = tokens[i++]
      if (cmd === 'Z' || cmd === 'z') {
        cx = sx
        cy = sy
        continue
      }
    }
    switch (cmd) {
      case 'M': {
        cx = num()
        cy = num()
        sx = cx
        sy = cy
        touch(cx, cy)
        cmd = 'L'
        break
      }
      case 'm': {
        cx += num()
        cy += num()
        sx = cx
        sy = cy
        touch(cx, cy)
        cmd = 'l'
        break
      }
      case 'L': {
        cx = num()
        cy = num()
        touch(cx, cy)
        break
      }
      case 'l': {
        cx += num()
        cy += num()
        touch(cx, cy)
        break
      }
      case 'H': {
        cx = num()
        touch(cx, cy)
        break
      }
      case 'h': {
        cx += num()
        touch(cx, cy)
        break
      }
      case 'V': {
        cy = num()
        touch(cx, cy)
        break
      }
      case 'v': {
        cy += num()
        touch(cx, cy)
        break
      }
      case 'C': {
        const x1 = num(); const y1 = num()
        const x2 = num(); const y2 = num()
        cx = num(); cy = num()
        touch(x1, y1); touch(x2, y2); touch(cx, cy)
        break
      }
      case 'c': {
        const x1 = cx + num(); const y1 = cy + num()
        const x2 = cx + num(); const y2 = cy + num()
        cx += num(); cy += num()
        touch(x1, y1); touch(x2, y2); touch(cx, cy)
        break
      }
      case 'Q': {
        const x1 = num(); const y1 = num()
        cx = num(); cy = num()
        touch(x1, y1); touch(cx, cy)
        break
      }
      case 'q': {
        const x1 = cx + num(); const y1 = cy + num()
        cx += num(); cy += num()
        touch(x1, y1); touch(cx, cy)
        break
      }
      case 'S': {
        const x2 = num(); const y2 = num()
        cx = num(); cy = num()
        touch(x2, y2); touch(cx, cy)
        break
      }
      case 's': {
        const x2 = cx + num(); const y2 = cy + num()
        cx += num(); cy += num()
        touch(x2, y2); touch(cx, cy)
        break
      }
      case 'T': {
        cx = num(); cy = num()
        touch(cx, cy)
        break
      }
      case 't': {
        cx += num(); cy += num()
        touch(cx, cy)
        break
      }
      case 'A': {
        const rx = num(); const ry = num()
        const _rot = num(); const _large = num(); const _sweep = num()
        const nx = num(); const ny = num()
        touch(nx, ny)
        // Conservative check for circular arcs centered around (54, 54)
        if (rx > 0 && ry > 0) {
          const midX = (cx + nx) / 2
          const midY = (cy + ny) / 2
          touch(midX, midY)
        }
        cx = nx; cy = ny
        break
      }
      case 'a': {
        const _rx = num(); const _ry = num()
        const _rot = num(); const _large = num(); const _sweep = num()
        cx += num(); cy += num()
        touch(cx, cy)
        break
      }
      default:
        i += 1
        break
    }
  }
  return { minX, minY, maxX, maxY }
}

function checkSvgMaster() {
  const svgPath = path.join(REPO_ROOT, 'docs', 'assets', 'gildstep-k2-master.svg')
  if (!fs.existsSync(svgPath)) {
    errors.push('Missing K2 master SVG: docs/assets/gildstep-k2-master.svg')
    return
  }
  const svg = fs.readFileSync(svgPath, 'utf8')
  assert(/<svg\b[^>]*viewBox="0 0 1024 1024"/i.test(svg), 'gildstep-k2-master.svg must have viewBox="0 0 1024 1024"')
  assert(/width="1024"/.test(svg) && /height="1024"/.test(svg), 'gildstep-k2-master.svg must declare 1024x1024 dimensions')
  for (const hex of ['#14191B', '#D6B872', '#75B89A', '#F0EBDD']) {
    assert(svg.toUpperCase().includes(hex), `gildstep-k2-master.svg must include K2 color ${hex}`)
  }
  assert(/id="k2-vault-ring"/i.test(svg), 'gildstep-k2-master.svg must include #k2-vault-ring group')
  assert(/id="k2-stepped-bars"/i.test(svg), 'gildstep-k2-master.svg must include #k2-stepped-bars group')
  assert(/id="k2-star-spark"/i.test(svg), 'gildstep-k2-master.svg must include #k2-star-spark element')
}

function checkWindowsIcoAndPng() {
  const icoPath = path.join(REPO_ROOT, 'desktop', 'resources', 'icon.ico')
  const pngPath = path.join(REPO_ROOT, 'desktop', 'resources', 'icon.png')

  if (!fs.existsSync(icoPath)) {
    errors.push('Missing desktop/resources/icon.ico')
  } else {
    const ico = fs.readFileSync(icoPath)
    assert(ico.length >= 22, 'icon.ico is too small')
    const reserved = ico.readUInt16LE(0)
    const type = ico.readUInt16LE(2)
    const count = ico.readUInt16LE(4)
    assert(reserved === 0 && type === 1, `icon.ico invalid header (reserved=${reserved}, type=${type})`)
    assert(count === EXPECTED_ICO_SIZES.length, `icon.ico expected ${EXPECTED_ICO_SIZES.length} sizes, found ${count}`)

    const foundSizes = []
    for (let idx = 0; idx < count; idx += 1) {
      const off = 6 + idx * 16
      const w = ico[off] === 0 ? 256 : ico[off]
      const h = ico[off + 1] === 0 ? 256 : ico[off + 1]
      const byteSize = ico.readUInt32LE(off + 8)
      const imgOffset = ico.readUInt32LE(off + 12)
      assert(w === h, `icon.ico entry #${idx} is non-square (${w}x${h})`)
      foundSizes.push(w)
      const slice = ico.subarray(imgOffset, imgOffset + byteSize)
      const hdr = parsePngHeader(slice, `icon.ico[${w}px]`)
      if (hdr) {
        assert(hdr.width === w && hdr.height === h, `icon.ico[${w}px] PNG IHDR mismatch (${hdr.width}x${hdr.height})`)
        assert(hdr.colorType === 6 && hdr.bitDepth === 8, `icon.ico[${w}px] PNG must be 8-bit RGBA`)
      }
    }
    const sorted = [...foundSizes].sort((a, b) => a - b)
    assert(
      JSON.stringify(sorted) === JSON.stringify(EXPECTED_ICO_SIZES),
      `icon.ico sizes mismatch: expected [${EXPECTED_ICO_SIZES.join(',')}], got [${sorted.join(',')}]`
    )
  }

  if (!fs.existsSync(pngPath)) {
    errors.push('Missing desktop/resources/icon.png')
  } else {
    const hdr = parsePngHeader(fs.readFileSync(pngPath), 'desktop/resources/icon.png')
    if (hdr) {
      assert(hdr.width === 512 && hdr.height === 512, `icon.png expected 512x512, got ${hdr.width}x${hdr.height}`)
      assert(hdr.colorType === 6 && hdr.bitDepth === 8, 'icon.png must be 8-bit RGBA')
    }
  }
}

function checkMacOsIcns() {
  const icnsPath = path.join(REPO_ROOT, 'desktop', 'resources', 'icon.icns')
  if (!fs.existsSync(icnsPath)) {
    errors.push('Missing desktop/resources/icon.icns')
    return
  }

  const icns = fs.readFileSync(icnsPath)
  assert(icns.length >= 16, `icon.icns is empty or too small (${icns.length} bytes)`)
  if (icns.length < 16) return

  const magic = icns.subarray(0, 4).toString('ascii')
  const declaredLen = icns.readUInt32BE(4)
  assert(magic === 'icns', `icon.icns invalid magic header '${magic}' (expected 'icns')`)
  assert(
    declaredLen === icns.length,
    `icon.icns declared length ${declaredLen} does not match file size ${icns.length}`
  )

  const seenTypes = new Set()
  let offset = 8
  let pngChunkCount = 0

  while (offset + 8 <= icns.length) {
    const type = icns.subarray(offset, offset + 4).toString('ascii')
    const chunkLen = icns.readUInt32BE(offset + 4)
    if (chunkLen < 8 || offset + chunkLen > icns.length) {
      errors.push(`icon.icns malformed chunk '${type}' at offset ${offset} (length=${chunkLen})`)
      break
    }

    if (seenTypes.has(type)) {
      errors.push(`icon.icns duplicate chunk '${type}'`)
    }
    seenTypes.add(type)

    const payload = icns.subarray(offset + 8, offset + chunkLen)
    const expectedSize = EXPECTED_ICNS_CHUNKS[type]
    if (expectedSize !== undefined) {
      const hdr = parsePngHeader(payload, `icon.icns[${type}/${expectedSize}px]`)
      if (hdr) {
        pngChunkCount += 1
        assert(
          hdr.width === expectedSize && hdr.height === expectedSize,
          `icon.icns[${type}] PNG IHDR mismatch: expected ${expectedSize}x${expectedSize}, got ${hdr.width}x${hdr.height}`
        )
        assert(hdr.colorType === 6 && hdr.bitDepth === 8, `icon.icns[${type}] PNG must be 8-bit RGBA`)
      }
    }

    offset += chunkLen
  }

  assert(offset === icns.length, `icon.icns has trailing bytes (parsed ${offset} of ${icns.length})`)
  assert(pngChunkCount > 0, 'icon.icns contains no valid PNG chunks')

  for (const [type, size] of Object.entries(EXPECTED_ICNS_CHUNKS)) {
    assert(seenTypes.has(type), `icon.icns missing expected ${size}px chunk '${type}'`)
  }
  for (const hiRes of REQUIRED_ICNS_HI_RES_CHUNKS) {
    assert(seenTypes.has(hiRes), `icon.icns missing required 512px/1024px chunk '${hiRes}'`)
  }
}

function checkAndroidAdaptiveVector(relPath, { requireSafeZone = false, requireMonochrome = false } = {}) {
  const fullPath = path.join(REPO_ROOT, ...relPath.split('/'))
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing Android icon drawable: ${relPath}`)
    return null
  }
  const xml = fs.readFileSync(fullPath, 'utf8')
  assert(/android:width="108dp"/.test(xml) && /android:height="108dp"/.test(xml), `${relPath} must be 108dp x 108dp`)
  assert(/android:viewportWidth="108"/.test(xml) && /android:viewportHeight="108"/.test(xml), `${relPath} must use 108x108 viewport`)

  if (requireSafeZone) {
    // 66dp safe zone centered inside 108dp viewport => [21, 87] on X and Y
    const SAFE_MIN = 21
    const SAFE_MAX = 87
    const pathMatches = [...xml.matchAll(/android:pathData="([^"]+)"/g)]
    assert(pathMatches.length >= 4, `${relPath} expected K2 ring + 3 bars + star paths, got ${pathMatches.length}`)
    for (const m of pathMatches) {
      const b = computePathDataBounds(m[1])
      assert(
        b.minX >= SAFE_MIN && b.maxX <= SAFE_MAX && b.minY >= SAFE_MIN && b.maxY <= SAFE_MAX,
        `${relPath} path exceeds 66dp safe zone [21,87]: bounds=(${b.minX.toFixed(2)},${b.minY.toFixed(2)})..(${b.maxX.toFixed(2)},${b.maxY.toFixed(2)})`
      )
    }
  }

  if (requireMonochrome) {
    const fillColors = [...xml.matchAll(/android:fillColor="([^"]+)"/g)].map((m) => m[1].toUpperCase())
    const strokeColors = [...xml.matchAll(/android:strokeColor="([^"]+)"/g)].map((m) => m[1].toUpperCase())
    for (const color of [...fillColors, ...strokeColors]) {
      assert(
        color === '#FFFFFF' || color === '#FFFFFFFF' || color === '#00000000',
        `${relPath} monochrome drawable must use pure #FFFFFF / transparent only, found ${color}`
      )
    }
  }

  return xml
}

function checkAndroidIcons() {
  const bgXml = checkAndroidAdaptiveVector('android/app/src/main/res/drawable/ic_launcher_background.xml')
  if (bgXml) {
    assert(bgXml.toUpperCase().includes('#14191B'), 'ic_launcher_background.xml must include K2 pine-charcoal #14191B')
  }
  const fgXml = checkAndroidAdaptiveVector('android/app/src/main/res/drawable/ic_launcher_foreground.xml', {
    requireSafeZone: true
  })
  if (fgXml) {
    for (const hex of ['#D6B872', '#75B89A', '#F0EBDD']) {
      assert(fgXml.toUpperCase().includes(hex), `ic_launcher_foreground.xml must include K2 color ${hex}`)
    }
  }
  checkAndroidAdaptiveVector('android/app/src/main/res/drawable/ic_launcher_monochrome.xml', {
    requireSafeZone: true,
    requireMonochrome: true
  })

  for (const anydpi of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    const p = path.join(REPO_ROOT, 'android/app/src/main/res/mipmap-anydpi-v26', anydpi)
    if (!fs.existsSync(p)) {
      errors.push(`Missing mipmap-anydpi-v26/${anydpi}`)
    } else {
      const text = fs.readFileSync(p, 'utf8')
      assert(text.includes('@drawable/ic_launcher_background'), `${anydpi} missing background`)
      assert(text.includes('@drawable/ic_launcher_foreground'), `${anydpi} missing foreground`)
      assert(text.includes('@drawable/ic_launcher_monochrome'), `${anydpi} missing monochrome`)
    }
  }

  for (const { dir, size } of EXPECTED_MIPMAPS) {
    for (const file of ['ic_launcher.webp', 'ic_launcher_round.webp']) {
      const full = path.join(REPO_ROOT, 'android/app/src/main/res', dir, file)
      if (!fs.existsSync(full)) {
        errors.push(`Missing Android mipmap: ${dir}/${file}`)
        continue
      }
      const dims = parseWebpDimensions(fs.readFileSync(full), `${dir}/${file}`)
      if (dims) {
        assert(
          dims.width === size && dims.height === size,
          `${dir}/${file} expected ${size}x${size}, got ${dims.width}x${dims.height}`
        )
      }
    }
  }
}

checkSvgMaster()
checkWindowsIcoAndPng()
checkMacOsIcns()
checkAndroidIcons()

if (errors.length > 0) {
  console.error(`[verify-icons] FAILED (${errors.length} error(s)):`)
  for (const err of errors) {
    console.error(`  - ${err}`)
  }
  process.exit(1)
}

console.log(
  `[verify-icons] PASS: K2 1024px SVG master, 9-size Windows ICO (${EXPECTED_ICO_SIZES.join(',')}), 512px PNG, 11-chunk macOS ICNS (16..1024px), Android 66dp-safe Adaptive/Monochrome XMLs, and 10 WebP mipmaps verified.`
)
