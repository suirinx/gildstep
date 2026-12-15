// Dependency-free so the same checks run in a clean checkout with Node's built-in TS support.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = fileURLToPath(new URL('../../src/', import.meta.url))
const i18n = join(src, 'shared/i18n')
const han = /\p{Script=Han}/u

function decodeEscapes(source: string): string {
  return source.replace(/\\u\{([\da-f]+)\}|\\u([\da-f]{4})|&#x([\da-f]+);|&#(\d+);/gi,
    (_, wide, narrow, hex, decimal) =>
      String.fromCodePoint(decimal ? Number(decimal) : parseInt(wide || narrow || hex, 16)))
}

function readLocale(locale: 'en' | 'zh-CN') {
  const directory = join(i18n, 'locales', locale)
  const files = readdirSync(directory).filter((name) => name.endsWith('.json')).sort()
  const messages = new Map<string, string>()
  const index = readFileSync(join(i18n, 'index.ts'), 'utf8')
  const block = index.split(locale === 'en' ? '  en: {' : "  'zh-CN': {")[1]?.split('\n  }')[0]
  assert.ok(block, 'Missing registry for ' + locale)
  const bindings = new Map(Array.from(
    index.matchAll(/import\s+(\w+)\s+from\s+['"]\.\/locales\/([^'"]+)['"]/g),
    (match) => [match[2], match[1]] as const
  ))
  const registry = new Map(Array.from(
    block.matchAll(/^\s*(\w+):\s*(\w+),?\s*$/gm),
    (match) => [match[1], match[2]] as const
  ))
  assert.deepEqual([...registry.keys()].sort(), files.map((name) => name.slice(0, -5)).sort())

  function visit(value: unknown, path: string) {
    if (typeof value === 'string') {
      assert.ok(value.trim(), 'Empty message ' + path)
      assert.ok(!messages.has(path), 'Ambiguous key ' + path)
      messages.set(path, value)
      return
    }
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'Invalid resource ' + path)
    assert.ok(Object.keys(value).length, 'Empty resource ' + path)
    for (const [key, item] of Object.entries(value)) visit(item, path + '.' + key)
  }

  for (const name of files) {
    const ns = name.slice(0, -5)
    const json = readFileSync(join(directory, name), 'utf8')
    if (locale === 'en') assert.doesNotMatch(decodeEscapes(json), han, name)
    assert.equal(registry.get(ns), bindings.get(locale + '/' + name), 'Wrong registration ' + locale + '/' + name)
    visit(JSON.parse(json), ns)
  }
  return { files, messages }
}

export function auditUi() {
  const en = readLocale('en')
  const zh = readLocale('zh-CN')
  assert.deepEqual(en.files, zh.files)
  assert.deepEqual([...en.messages.keys()].sort(), [...zh.messages.keys()].sort())
  const slots = (text: string) => (text.match(/\{\{[^{}]+\}\}/g) ?? []).sort()
  for (const [key, value] of en.messages) {
    assert.deepEqual(slots(value), slots(zh.messages.get(key)!), 'Interpolation mismatch ' + key)
  }

  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name))
  const sources = files.map((name) => name.replaceAll('\\', '/'))
  const errors: string[] = []
  let rendererFiles = 0
  let tCalls = 0
  let sharedCalls = 0
  let transTags = 0
  for (const name of sources) {
    const source = readFileSync(join(src, name), 'utf8')
    if (name.startsWith('renderer/')) {
      rendererFiles++
      // No renderer exemptions. Chinese column names and statuses belong to the parser.
      decodeEscapes(source).split('\n').forEach((line, i) => {
        if (han.test(line)) errors.push(name + ':' + (i + 1) + ' hardcoded Han')
      })
    }

    const namespaces = new Set(Array.from(source.matchAll(/(?:useTranslation\(\s*|getFixedT\([^,]*,\s*)['"]([^'"]+)['"]/g), (m) => m[1]))
    // The store and the demo seeder each define a local t() bound to a single namespace.
    if (name === 'renderer/stores/useAppStore.ts') namespaces.add('shell')
    if (name === 'main/services/demoSeed.ts') namespaces.add('demo')
    const [ns = 'common'] = namespaces
    function check(key: string, index: number, fallback = ns) {
      const path = key.includes(':') ? key.replace(':', '.') : fallback + '.' + key
      if (!en.messages.has(path) || !zh.messages.has(path)) {
        errors.push(name + ':' + source.slice(0, index).split('\n').length + ' missing ' + path)
      }
    }
    // Include multiline calls, either quote style, static templates and both arms of literal choices.
    for (const match of source.matchAll(/\b(t|tShared)\s*\(\s*/g)) {
      const shared = match[1] === 'tShared'
      let rest = source.slice(match.index + match[0].length)
      if (shared) rest = rest.slice(rest.indexOf(',') + 1).trimStart()
      const literal = /^(['"\x60])((?:(?!\1)[^\r\n])*)\1\s*(?=[,)])/.exec(rest)
      if (literal && literal[2].includes('${')) continue
      const choice = /^[^,\n)]*?\?\s*['"]([^'"]+)['"]\s*:\s*['"]([^'"]+)['"]\s*(?=[,)])/.exec(rest)
      if (!literal && !choice) continue
      const keys = literal ? [literal[2]] : [choice![1], choice![2]]
      for (const key of keys) {
        if (!shared && !key.includes(':')) assert.ok(namespaces.size <= 1, 'Ambiguous namespace in ' + name)
        check(key, match.index, shared ? 'common' : ns)
      }
      if (shared) sharedCalls++
      else tCalls++
    }
    for (const tag of source.matchAll(/<Trans\b[^>]*\bi18nKey=["']([^"']+)["']/g)) {
      check(tag[1], tag.index, tag[0].match(/\bns=["']([^"']+)["']/)?.[1])
      transTags++
    }
  }
  assert.ok(rendererFiles && tCalls && sharedCalls)
  assert.deepEqual(errors, [])
  return { rendererFiles, namespaces: en.files.length, keysPerLocale: en.messages.size, tCalls, sharedCalls, transTags }
}
