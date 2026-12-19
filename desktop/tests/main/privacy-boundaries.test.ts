import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (file: string): string =>
  fs.readFileSync(path.resolve(__dirname, '../../..', file), 'utf8')

describe('published data boundaries', () => {
  it('PRIVACY.md distinguishes offline, loopback and per-image external OCR', () => {
    const doc = read('PRIVACY.md')
    expect(doc).toMatch(/(?:offline|离线) Tesseract/i)
    expect(doc).toMatch(/Ollama[^.。\n]*(?:loopback|回环)/i)
    expect(doc).toMatch(/BYOK[^.。\n]*(?:each image|逐张确认)/i)
    expect(doc).toMatch(/(?:manual|手动)[^\n]*GitHub[^\n]*persist:market-intel/i)
  })

  it.each(['README.md', 'README.zh-CN.md'])(
    '%s links to PRIVACY.md & SECURITY.md and states local-first / offline / E2EE guarantees',
    (file) => {
      const doc = read(file)
      expect(doc).toContain('PRIVACY.md')
      expect(doc).toContain('SECURITY.md')
      expect(doc).toMatch(/(?:offline|离线)/i)
      expect(doc).toMatch(/(?:end-to-end encrypted sync|端到端加密同步)/i)
      expect(doc).toMatch(/(?:read-only mode|默认只读)/i)
    }
  )

  it('discloses local CLI files, remote processing and the two different KDFs', () => {
    const privacy = read('PRIVACY.md')
    expect(privacy).toContain('prompt.txt')
    expect(privacy).toMatch(/remote model/i)
    for (const doc of [privacy, read('SECURITY.md')]) {
      expect(doc).toMatch(/\.gsbackup[^\n]*scrypt[^\n]*AES-256-GCM/i)
      expect(doc).toMatch(/Emergency Kit HTML[^\n]*PBKDF2-SHA256[^\n]*600,000[^\n]*AES-256-GCM/i)
    }
  })
})
