#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const REPO_ROOT = path.resolve(DESKTOP_DIR, '..')
const SVG_MASTER_PATH = path.join(REPO_ROOT, 'docs', 'assets', 'gildstep-k2-master.svg')
const RESOURCES_DIR = path.join(DESKTOP_DIR, 'resources')
const ANDROID_RES_DIR = path.join(REPO_ROOT, 'android', 'app', 'src', 'main', 'res')

const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
const ANDROID_MIPMAPS = [
  { dir: 'mipmap-mdpi', size: 48 },
  { dir: 'mipmap-hdpi', size: 72 },
  { dir: 'mipmap-xhdpi', size: 96 },
  { dir: 'mipmap-xxhdpi', size: 144 },
  { dir: 'mipmap-xxxhdpi', size: 192 }
]

const require = createRequire(import.meta.url)

// ---------------------------------------------------------------------------
// PNG Encoder / Decoder (zero external image dependencies)
// ---------------------------------------------------------------------------

const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  crcTable[n] = c >>> 0
}

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // 8-bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride)
  }

  const compressed = zlib.deflateSync(raw, { level: 9 })
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ])
}

function paethPredictor(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePngRgba(buf) {
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 6
  const idatChunks = []

  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + len)
    offset += 12 + len
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const stride = width * bpp
  const decoded = Buffer.alloc(height * stride)

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    const rowIn = y * (stride + 1) + 1
    const rowOut = y * stride
    for (let x = 0; x < stride; x += 1) {
      const v = raw[rowIn + x]
      const a = x >= bpp ? decoded[rowOut + x - bpp] : 0
      const b = y > 0 ? decoded[rowOut - stride + x] : 0
      const c = x >= bpp && y > 0 ? decoded[rowOut - stride + x - bpp] : 0
      let out
      if (filter === 0) out = v
      else if (filter === 1) out = (v + a) & 0xff
      else if (filter === 2) out = (v + b) & 0xff
      else if (filter === 3) out = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) out = (v + paethPredictor(a, b, c)) & 0xff
      else throw new Error(`Unsupported PNG filter ${filter}`)
      decoded[rowOut + x] = out
    }
  }

  if (bpp === 4) {
    return { width, height, rgba: decoded }
  }
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0, j = 0; i < decoded.length; i += 3, j += 4) {
    rgba[j] = decoded[i]
    rgba[j + 1] = decoded[i + 1]
    rgba[j + 2] = decoded[i + 2]
    rgba[j + 3] = 255
  }
  return { width, height, rgba }
}

/** High-quality premultiplied area-average downsampler for crisp small Windows ICO sizes. */
function resizeRgbaArea(srcRgba, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return Buffer.from(srcRgba)
  const dst = Buffer.alloc(dstW * dstH * 4)
  const scaleX = srcW / dstW
  const scaleY = srcH / dstH

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy0 = dy * scaleY
    const sy1 = (dy + 1) * scaleY
    const yStart = Math.floor(sy0)
    const yEnd = Math.min(srcH - 1, Math.ceil(sy1) - 1)

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx0 = dx * scaleX
      const sx1 = (dx + 1) * scaleX
      const xStart = Math.floor(sx0)
      const xEnd = Math.min(srcW - 1, Math.ceil(sx1) - 1)

      let sumR = 0
      let sumG = 0
      let sumB = 0
      let sumA = 0
      let sumW = 0

      for (let sy = yStart; sy <= yEnd; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0)
        if (wy <= 0) continue
        for (let sx = xStart; sx <= xEnd; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0)
          if (wx <= 0) continue
          const w = wx * wy
          const idx = (sy * srcW + sx) * 4
          const a = srcRgba[idx + 3] / 255
          sumR += srcRgba[idx] * a * w
          sumG += srcRgba[idx + 1] * a * w
          sumB += srcRgba[idx + 2] * a * w
          sumA += a * w
          sumW += w
        }
      }

      const outIdx = (dy * dstW + dx) * 4
      const avgA = sumW > 0 ? sumA / sumW : 0
      if (avgA > 0) {
        dst[outIdx] = Math.min(255, Math.round(sumR / sumA))
        dst[outIdx + 1] = Math.min(255, Math.round(sumG / sumA))
        dst[outIdx + 2] = Math.min(255, Math.round(sumB / sumA))
        dst[outIdx + 3] = Math.min(255, Math.round(avgA * 255))
      }
    }
  }
  return dst
}

function encodeIco(pngEntries) {
  const count = pngEntries.length
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(count, 4)

  const dirEntries = []
  let offset = 6 + count * 16
  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16)
    entry[0] = size >= 256 ? 0 : size
    entry[1] = size >= 256 ? 0 : size
    entry[2] = 0
    entry[3] = 0
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(png.length, 8)
    entry.writeUInt32LE(offset, 12)
    dirEntries.push(entry)
    offset += png.length
  }
  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)])
}

// ---------------------------------------------------------------------------
// High-Fidelity SVG Rasterizer via Playwright + System Chromium/Edge
// ---------------------------------------------------------------------------

function findChromiumExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'
  ].filter(Boolean)
  return candidates.find((p) => fs.existsSync(p)) || null
}

async function renderSvgMasterWithChromium(svgText, proofOutPath) {
  const exe = findChromiumExecutable()
  if (!exe) return null

  let playwright
  try {
    playwright = require('playwright-core')
  } catch {
    return null
  }

  const browser = await playwright.chromium.launch({
    executablePath: exe,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu']
  })

  try {
    const page = await browser.newPage({
      viewport: { width: 1024, height: 1024 },
      deviceScaleFactor: 1
    })

    // 1. Render squircle master at 1024x1024 RGBA transparent background
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;width:1024px;height:1024px;overflow:hidden;">${svgText}</body></html>`
    )
    const masterPng = await page.screenshot({
      type: 'png',
      omitBackground: true,
      clip: { x: 0, y: 0, width: 1024, height: 1024 }
    })

    // 2. Render circular-masked variant for Android legacy ic_launcher_round.webp
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;width:1024px;height:1024px;overflow:hidden;">
        <div style="width:1024px;height:1024px;border-radius:50%;overflow:hidden;background:#14191B;display:flex;align-items:center;justify-content:center;">
          <div style="width:880px;height:880px;">${svgText.replace('width="1024" height="1024"', 'width="880" height="880"')}</div>
        </div>
      </body></html>`
    )
    const roundPng = await page.screenshot({
      type: 'png',
      omitBackground: true,
      clip: { x: 0, y: 0, width: 1024, height: 1024 }
    })

    return { masterPng, roundPng, browser }
  } catch (err) {
    await browser.close()
    throw err
  }
}

async function renderContrastProofSheet(browser, masterPng, roundPng, icoEntries, proofOutPath) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    deviceScaleFactor: 1
  })
  try {
    const dataUri = `data:image/png;base64,${masterPng.toString('base64')}`
    const roundUri = `data:image/png;base64,${roundPng.toString('base64')}`
    const monoUri = `data:image/svg+xml;base64,${Buffer.from(buildMonochromePreviewSvg(), 'utf8').toString('base64')}`
    const icoLadderHtml = icoEntries
      .map(({ size, png }) => {
        const uri = `data:image/png;base64,${png.toString('base64')}`
        const display = size > 64 ? 76 : size
        return `<div class="sz"><img src="${uri}" width="${display}" height="${display}" style="image-rendering:${size <= 32 ? 'pixelated' : 'auto'};" /><span>${size}px</span></div>`
      })
      .join('')
    await page.setContent(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: "Segoe UI", system-ui, sans-serif; }
  body { margin: 0; padding: 28px; background: #0E1113; color: #F0EBDD; }
  h1 { margin: 0 0 6px 0; font-size: 22px; font-weight: 600; letter-spacing: 0.02em; }
  p.sub { margin: 0 0 22px 0; font-size: 13px; color: #9BA7AA; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; margin-bottom: 24px; }
  .card { border-radius: 16px; padding: 22px 18px 16px; display: flex; flex-direction: column; align-items: center; gap: 14px; border: 1px solid rgba(255,255,255,0.08); }
  .card.dark { background: #0B0F11; color: #E5E7EB; }
  .card.light { background: #F7F5EF; color: #1A2225; border-color: #DCD6C8; }
  .card.gray { background: #7A8288; color: #FFFFFF; }
  .card.accent { background: linear-gradient(135deg, #2B5E4E 0%, #9E7F43 100%); color: #FFFDF5; }
  .label { font-size: 13px; font-weight: 600; letter-spacing: 0.03em; }
  .sublabel { font-size: 11px; opacity: 0.78; font-family: Consolas, monospace; }
  .row { display: grid; grid-template-columns: 1.65fr 1fr; gap: 18px; }
  .panel { background: #161C1F; border: 1px solid #263035; border-radius: 16px; padding: 18px 22px; }
  .panel h2 { margin: 0 0 14px 0; font-size: 14px; color: #D6B872; font-weight: 600; }
  .sizes { display: flex; align-items: flex-end; gap: 14px; flex-wrap: nowrap; }
  .sz { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .sz span { font-size: 11px; color: #9BA7AA; font-family: Consolas, monospace; }
  .android-row { display: flex; align-items: center; justify-content: space-around; gap: 16px; }
  .mask-wrap { display: flex; flex-direction: column; align-items: center; gap: 8px; }
  .mask-wrap span { font-size: 11px; color: #9BA7AA; }
  .adaptive-circle { width: 92px; height: 92px; border-radius: 50%; overflow: hidden; box-shadow: 0 6px 16px rgba(0,0,0,0.4); }
  .adaptive-squircle { width: 92px; height: 92px; border-radius: 24px; overflow: hidden; box-shadow: 0 6px 16px rgba(0,0,0,0.4); }
  .mono-pill { width: 92px; height: 92px; border-radius: 50%; background: #2D4A3F; display: flex; align-items: center; justify-content: center; box-shadow: 0 6px 16px rgba(0,0,0,0.35); }
</style>
</head>
<body>
  <h1>星阶 · Gildstep K2 Icon Contrast &amp; Multi-Density Proof</h1>
  <p class="sub">1024px Vector Master (#14191B / #D6B872 / #75B89A / #F0EBDD) · Windows 9-Size ICO (16–256px) · Android 108dp Adaptive (66dp Safe Zone) &amp; Monochrome</p>
  <div class="grid">
    <div class="card dark">
      <img src="${dataUri}" width="164" height="164" />
      <div class="label">Dark Surface</div>
      <div class="sublabel">#0B0F11</div>
    </div>
    <div class="card light">
      <img src="${dataUri}" width="164" height="164" />
      <div class="label">Light Surface</div>
      <div class="sublabel">#F7F5EF</div>
    </div>
    <div class="card gray">
      <img src="${dataUri}" width="164" height="164" />
      <div class="label">Mid-Gray Surface</div>
      <div class="sublabel">#7A8288</div>
    </div>
    <div class="card accent">
      <img src="${dataUri}" width="164" height="164" />
      <div class="label">Accent Surface</div>
      <div class="sublabel">#2B5E4E → #9E7F43</div>
    </div>
  </div>
  <div class="row">
    <div class="panel">
      <h2>Actual Exported Windows .ico 9-Size Frames (16 / 20 / 24 / 32 / 40 / 48 / 64 / 128 / 256 px)</h2>
      <div class="sizes">${icoLadderHtml}</div>
    </div>
    <div class="panel">
      <h2>Android Adaptive (66dp Safe) &amp; Monochrome</h2>
      <div class="android-row">
        <div class="mask-wrap">
          <div class="adaptive-squircle"><img src="${dataUri}" width="92" height="92" /></div>
          <span>Squircle</span>
        </div>
        <div class="mask-wrap">
          <div class="adaptive-circle"><img src="${roundUri}" width="92" height="92" /></div>
          <span>Circle Mask</span>
        </div>
        <div class="mask-wrap">
          <div class="mono-pill"><img src="${monoUri}" width="78" height="78" /></div>
          <span>Android 13+ Mono</span>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`)
    fs.mkdirSync(path.dirname(proofOutPath), { recursive: true })
    await page.screenshot({ path: proofOutPath, type: 'png', fullPage: true })
    console.log(`Generated contrast proof sheet: ${proofOutPath}`)
  } finally {
    await page.close()
  }
}

// ---------------------------------------------------------------------------
// Pure-Node Fallback Supersampled K2 SDF Renderer (used if no Chromium exists)
// ---------------------------------------------------------------------------

function sdRoundedBox(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r
  const qy = Math.abs(py - cy) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

function sampleK2Fallback(u, v, circularMask = false) {
  const x = u * 1024
  const y = v * 1024
  const dx = x - 512
  const dy = y - 512
  const dist = Math.hypot(dx, dy)

  if (circularMask) {
    if (dist > 512) return [0, 0, 0, 0]
  } else {
    const edge = sdRoundedBox(x, y, 512, 512, 496, 496, 232)
    if (edge > 0) return [0, 0, 0, 0]
  }

  // Open vault ring: R_in=284..R_out=342 with vertical gap |dx| < 20
  if (dist >= 284 && dist <= 342 && Math.abs(dx) >= 20) {
    return [214, 184, 114, 1]
  }

  // 3 stepped bars
  if (sdRoundedBox(x, y, 398, 614, 41, 84, 41) <= 0) return [117, 184, 154, 1]
  if (sdRoundedBox(x, y, 512, 584, 41, 114, 41) <= 0) return [240, 235, 221, 1]
  if (sdRoundedBox(x, y, 626, 554, 41, 144, 41) <= 0) return [214, 184, 114, 1]

  // 4-pointed star above right bar
  const sx = Math.abs(x - 626) / 52
  const sy = Math.abs(y - 338) / 54
  if (Math.pow(sx, 0.52) + Math.pow(sy, 0.52) <= 1.0) {
    return [230, 240, 200, 1]
  }

  // Subtle pine-charcoal radial gradient
  const g = Math.max(0, 1 - Math.hypot(x - 640, y - 220) / 900)
  return [
    Math.round(20 + g * 18),
    Math.round(25 + g * 24),
    Math.round(27 + g * 24),
    1
  ]
}

function renderK2FallbackPng(size, circularMask = false) {
  const rgba = Buffer.alloc(size * size * 4)
  const ss = size <= 64 ? 4 : 2
  const inv = 1 / (ss * ss)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0; let g = 0; let b = 0; let a = 0
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const [cr, cg, cb, ca] = sampleK2Fallback((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size, circularMask)
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca
        }
      }
      const idx = (y * size + x) * 4
      const avgA = a * inv
      if (avgA > 0) {
        rgba[idx] = Math.round(r / a)
        rgba[idx + 1] = Math.round(g / a)
        rgba[idx + 2] = Math.round(b / a)
        rgba[idx + 3] = Math.round(avgA * 255)
      }
    }
  }
  return encodePng(size, size, rgba)
}

// ---------------------------------------------------------------------------
// Android Adaptive (66dp safe zone in 108dp viewport) & Monochrome Drawables
// ---------------------------------------------------------------------------

function buildAndroidGeometry108() {
  // Map 1024px K2 ring (R_out=342, R_in=284) into 108dp viewport with R_out=30.0dp (bounds 24..84, safely inside 21..87!)
  const s = 30.0 / 342.0
  const mapX = (x) => Number((54 + (x - 512) * s).toFixed(2))
  const mapY = (y) => Number((54 + (y - 512) * s).toFixed(2))
  const mapR = (r) => Number((r * s).toFixed(2))

  const rOut = mapR(342) // 30.00
  const rIn = mapR(284)  // 24.91

  const leftArc = [
    `M ${mapX(482)} ${mapY(171.32)}`,
    `A ${rOut} ${rOut} 0 0 0 ${mapX(482)} ${mapY(852.68)}`,
    `Q ${mapX(492)} ${mapY(853.41)} ${mapX(492)} ${mapY(843.41)}`,
    `L ${mapX(492)} ${mapY(805.3)}`,
    `Q ${mapX(492)} ${mapY(795.3)} ${mapX(482)} ${mapY(794.41)}`,
    `A ${rIn} ${rIn} 0 0 1 ${mapX(482)} ${mapY(229.59)}`,
    `Q ${mapX(492)} ${mapY(228.7)} ${mapX(492)} ${mapY(218.7)}`,
    `L ${mapX(492)} ${mapY(180.59)}`,
    `Q ${mapX(492)} ${mapY(170.59)} ${mapX(482)} ${mapY(171.32)} Z`
  ].join(' ')

  const rightArc = [
    `M ${mapX(542)} ${mapY(171.32)}`,
    `A ${rOut} ${rOut} 0 0 1 ${mapX(542)} ${mapY(852.68)}`,
    `Q ${mapX(532)} ${mapY(853.41)} ${mapX(532)} ${mapY(843.41)}`,
    `L ${mapX(532)} ${mapY(805.3)}`,
    `Q ${mapX(532)} ${mapY(795.3)} ${mapX(542)} ${mapY(794.41)}`,
    `A ${rIn} ${rIn} 0 0 0 ${mapX(542)} ${mapY(229.59)}`,
    `Q ${mapX(532)} ${mapY(228.7)} ${mapX(532)} ${mapY(218.7)}`,
    `L ${mapX(532)} ${mapY(180.59)}`,
    `Q ${mapX(532)} ${mapY(170.59)} ${mapX(542)} ${mapY(171.32)} Z`
  ].join(' ')

  const pillPath = (x, y, w, h) => {
    const r = w / 2
    const x0 = mapX(x)
    const x1 = mapX(x + w)
    const y0 = mapY(y)
    const y1 = mapY(y + h)
    const rr = mapR(r)
    const yt = Number((y0 + rr).toFixed(2))
    const yb = Number((y1 - rr).toFixed(2))
    return `M ${x0} ${yt} A ${rr} ${rr} 0 0 1 ${x1} ${yt} L ${x1} ${yb} A ${rr} ${rr} 0 0 1 ${x0} ${yb} Z`
  }

  const barSage = pillPath(357, 530, 82, 168)
  const barIvory = pillPath(471, 470, 82, 228)
  const barBrass = pillPath(585, 410, 82, 288)

  const star = [
    `M ${mapX(626)} ${mapY(284)}`,
    `C ${mapX(630)} ${mapY(315)} ${mapX(643)} ${mapY(333)} ${mapX(678)} ${mapY(338)}`,
    `C ${mapX(643)} ${mapY(343)} ${mapX(630)} ${mapY(361)} ${mapX(626)} ${mapY(392)}`,
    `C ${mapX(622)} ${mapY(361)} ${mapX(609)} ${mapY(343)} ${mapX(574)} ${mapY(338)}`,
    `C ${mapX(609)} ${mapY(333)} ${mapX(622)} ${mapY(315)} ${mapX(626)} ${mapY(284)} Z`
  ].join(' ')

  return { leftArc, rightArc, barSage, barIvory, barBrass, star }
}

function buildMonochromePreviewSvg() {
  const g = buildAndroidGeometry108()
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="20 20 68 68">
    <path fill="#E4F5EC" d="${g.leftArc}" />
    <path fill="#E4F5EC" d="${g.rightArc}" />
    <path fill="#E4F5EC" d="${g.barSage}" />
    <path fill="#E4F5EC" d="${g.barIvory}" />
    <path fill="#E4F5EC" d="${g.barBrass}" />
    <path fill="#E4F5EC" d="${g.star}" />
  </svg>`
}

function writeAndroidVectorDrawables() {
  const drawableDir = path.join(ANDROID_RES_DIR, 'drawable')
  fs.mkdirSync(drawableDir, { recursive: true })
  const g = buildAndroidGeometry108()

  const bgXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- K2 matte pine-charcoal vault background (#14191B) -->
    <path
        android:fillColor="#14191B"
        android:pathData="M0,0h108v108h-108z" />
    <!-- Subtle top-right satin studio sheen -->
    <path
        android:fillColor="#1E272A"
        android:fillAlpha="0.55"
        android:pathData="M0,0 L108,0 L108,58 Q54,36 0,54 Z" />
</vector>
`

  const fgXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- K2 symmetric open champagne-brass vault ring (strictly inside 66dp safe zone [21, 87]) -->
    <path
        android:fillColor="#D6B872"
        android:pathData="${g.leftArc}" />
    <path
        android:fillColor="#D6B872"
        android:pathData="${g.rightArc}" />

    <!-- Step 1: sage-emerald bar (#75B89A) -->
    <path
        android:fillColor="#75B89A"
        android:pathData="${g.barSage}" />

    <!-- Step 2: warm-ivory bar (#F0EBDD) -->
    <path
        android:fillColor="#F0EBDD"
        android:pathData="${g.barIvory}" />

    <!-- Step 3: warm champagne-brass bar (#D6B872) -->
    <path
        android:fillColor="#D6B872"
        android:pathData="${g.barBrass}" />

    <!-- Glowing emerald-gold 4-pointed star above Step 3 -->
    <path
        android:fillColor="#E9F5D8"
        android:pathData="${g.star}" />
</vector>
`

  const monoXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <!-- Android 13+ themed monochrome K2 emblem (strictly inside 66dp safe zone [21, 87]) -->
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.leftArc}" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.rightArc}" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.barSage}" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.barIvory}" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.barBrass}" />
    <path
        android:fillColor="#FFFFFF"
        android:pathData="${g.star}" />
</vector>
`

  fs.writeFileSync(path.join(drawableDir, 'ic_launcher_background.xml'), bgXml, 'utf8')
  fs.writeFileSync(path.join(drawableDir, 'ic_launcher_foreground.xml'), fgXml, 'utf8')
  fs.writeFileSync(path.join(drawableDir, 'ic_launcher_monochrome.xml'), monoXml, 'utf8')
  console.log('Generated Android Adaptive & Monochrome VectorDrawables (66dp safe zone).')
}

function encodePngToWebp(pngBuf, outPath) {
  const tmpPng = path.join(os.tmpdir(), `gildstep-icon-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.png`)
  fs.writeFileSync(tmpPng, pngBuf)
  try {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmpPng, '-c:v', 'libwebp', '-lossless', '1', outPath], {
      stdio: 'pipe'
    })
  } finally {
    try {
      fs.unlinkSync(tmpPng)
    } catch {
      // ignore temp cleanup errors
    }
  }
}

async function main() {
  const proofIdx = process.argv.indexOf('--proof-out')
  const proofOutPath = proofIdx >= 0 && process.argv[proofIdx + 1] ? path.resolve(process.argv[proofIdx + 1]) : null

  if (!fs.existsSync(SVG_MASTER_PATH)) {
    throw new Error(`Missing K2 SVG master at ${SVG_MASTER_PATH}`)
  }
  const svgText = fs.readFileSync(SVG_MASTER_PATH, 'utf8')

  fs.mkdirSync(RESOURCES_DIR, { recursive: true })

  let masterDecoded = null
  let roundDecoded = null
  let browser = null
  const rendered = await renderSvgMasterWithChromium(svgText, proofOutPath)
  if (rendered) {
    browser = rendered.browser
    masterDecoded = decodePngRgba(rendered.masterPng)
    roundDecoded = decodePngRgba(rendered.roundPng)
    console.log('Rasterized K2 1024px SVG master via Chromium.')
  } else {
    console.log('Chromium unavailable; using pure-Node supersampled K2 SDF renderer.')
    masterDecoded = decodePngRgba(renderK2FallbackPng(512, false))
    roundDecoded = decodePngRgba(renderK2FallbackPng(512, true))
  }

  try {
    // 1. Export Windows 9-size ICO (16, 20, 24, 32, 40, 48, 64, 128, 256)
    const icoEntries = ICO_SIZES.map((size) => {
      const resized = resizeRgbaArea(masterDecoded.rgba, masterDecoded.width, masterDecoded.height, size, size)
      return { size, png: encodePng(size, size, resized) }
    })
    const icoBuf = encodeIco(icoEntries)
    const icoPath = path.join(RESOURCES_DIR, 'icon.ico')
    fs.writeFileSync(icoPath, icoBuf)

    if (browser && proofOutPath) {
      await renderContrastProofSheet(browser, rendered.masterPng, rendered.roundPng, icoEntries, proofOutPath)
    }

    // 2. Export Desktop 512x512 RGBA PNG
    const rgba512 = resizeRgbaArea(masterDecoded.rgba, masterDecoded.width, masterDecoded.height, 512, 512)
    const png512 = encodePng(512, 512, rgba512)
    const pngPath = path.join(RESOURCES_DIR, 'icon.png')
    fs.writeFileSync(pngPath, png512)
    console.log(`Generated ${icoPath} (${icoBuf.length} bytes, ${ICO_SIZES.length} sizes) and ${pngPath} (${png512.length} bytes, 512x512).`)

    // 3. Export Android Adaptive + Monochrome XML drawables
    writeAndroidVectorDrawables()

    // 4. Export Android legacy mipmap WebPs (squircle & round across mdpi..xxxhdpi)
    for (const { dir, size } of ANDROID_MIPMAPS) {
      const outDir = path.join(ANDROID_RES_DIR, dir)
      fs.mkdirSync(outDir, { recursive: true })
      const sqPng = encodePng(size, size, resizeRgbaArea(masterDecoded.rgba, masterDecoded.width, masterDecoded.height, size, size))
      const rdPng = encodePng(size, size, resizeRgbaArea(roundDecoded.rgba, roundDecoded.width, roundDecoded.height, size, size))
      encodePngToWebp(sqPng, path.join(outDir, 'ic_launcher.webp'))
      encodePngToWebp(rdPng, path.join(outDir, 'ic_launcher_round.webp'))
    }
    console.log(`Generated ${ANDROID_MIPMAPS.length * 2} Android mipmap WebP icons.`)
  } finally {
    if (browser) {
      await browser.close()
    }
  }
}

main().catch((err) => {
  console.error('[generate-icon] FAILED:', err)
  process.exit(1)
})
