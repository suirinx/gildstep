#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'release',
  'dist',
  'coverage',
  '.gradle',
  '.kotlin',
  'build',
  '.cxx'
])

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.ico', '.gif', '.bmp',
  '.jar', '.zip', '.tar', '.gz', '.apk', '.aab',
  '.woff', '.woff2', '.ttf', '.otf',
  '.exe', '.dll', '.so', '.pdf'
])

// Build legacy / competitor / codename / policy patterns dynamically so the scanner itself stays clean.
const tok = (...parts) => parts.join('')

// Explicit allowlist of Desktop Local-CLI Agent integration modules where local CLI executable
// identifiers are legitimate runtime provider options (strictly disallowed in Android, docs,
// README, CHANGELOG, sync, quotes, views, and all other files).
const LOCAL_AGENT_CLI_ALLOWLIST = [
  /^plugin\//,
  /^ARCHITECTURE\.md$/,
  /^PRIVACY\.md$/,
  /^CONTRIBUTING\.md$/,
  /^SKILL\.md$/,
  /^desktop\/DESIGN\.md$/,
  /^desktop\/src\/main\/services\/agent\//,
  /^desktop\/src\/main\/services\/mcp\//,
  /^desktop\/src\/main\/ipc\/registerResearchAndExecutionIpc\.ts$/,
  /^desktop\/src\/main\/db\/(?:schema|migrations)\.ts$/,
  /^desktop\/src\/preload\/index\.ts$/,
  /^desktop\/src\/shared\/engine\/agentContext\.ts$/,
  /^desktop\/src\/shared\/types\/(?:ipc\.ts|domain\/agent\.ts)$/,
  /^desktop\/src\/shared\/schemas\/ipc\.ts$/,
  /^desktop\/src\/shared\/i18n\/locales\/(?:en|zh-CN)\/(?:shell|intel)\.json$/,
  /^desktop\/src\/renderer\/stores\/slices\/sharedTypes\.ts$/,
  /^desktop\/src\/renderer\/components\/(?:layout\/TitleBar|layout\/AiCopilotDrawer|v7\/AgentDecisionWorkbench|common\/CommandPaletteModal)\.tsx$/,
  /^desktop\/tests\//
]

function isLocalAgentCliAllowed(rel) {
  return LOCAL_AGENT_CLI_ALLOWLIST.some((re) => re.test(rel))
}

const FORBIDDEN_FILE_PATTERNS = [
  { name: 'database-file', re: /\.(db|db-wal|db-shm|sqlite|sqlite3)$/i },
  { name: 'keystore-or-private-key', re: /\.(keystore|jks|p12|pfx|p8|pem|key|mobileprovision)$/i },
  { name: 'encrypted-archive-or-op', re: /\.(gsbackup|gsop|gsdelta|gsproj|gsdraft)$/i },
  { name: 'legacy-archive', re: new RegExp(`\\.(${tok('hf', 'backup')}|${tok('hf', 'draft')}|${tok('hf', 'proj')}|${tok('hf', 'delta')}|${tok('fv', 'backup')}|${tok('fv', 'delta')})$`, 'i') },
  { name: 'runtime-secret-file', re: /(^|\/)(sync-secrets\.enc\.json|ocr-byok\.bin|credentials\.json|secrets\.json|keystore\.properties|signing\.properties|\.env(\..+)?)$/i },
  { name: 'legacy-policy-doc', re: new RegExp(tok('CODE_', 'SIGNING_', 'POLICY\\.md$'), 'i') },
  { name: 'prohibited-signing-script-file', re: new RegExp(tok('windows-release-', 'signing'), 'i') },
  { name: 'legacy-brand-filename', re: new RegExp(`(${tok('heng', 'folio')}|${tok('folio', 'vault')}|${tok('kin', 'mint')}|${tok('wealth', 'folio')}|${tok('ghost', 'folio')}|${tok('with', 'lees')})`, 'i') }
]

const FORBIDDEN_CONTENT_RULES = [
  // Legacy brands & archive extensions
  { name: 'legacy-brand-en', re: new RegExp(tok('heng', 'folio'), 'i') },
  { name: 'legacy-brand-zh', re: new RegExp(tok('\u8861', '\u7b56')) },
  { name: 'legacy-brand-fv', re: new RegExp(tok('folio', 'vault'), 'i') },
  { name: 'legacy-brand-km', re: new RegExp(tok('kin', 'mint'), 'i') },
  { name: 'legacy-ext-hf', re: new RegExp(`\\.${tok('hf', '(?:backup|draft|proj|delta)')}`, 'i') },
  { name: 'legacy-magic-hf', re: new RegExp(`\\b${tok('HF', '(?:BACKUP|DRAFT|PROJ|DELTA)')}\\b`) },
  { name: 'legacy-ext-fv', re: new RegExp(`\\.${tok('fv', '(?:backup|delta)')}`, 'i') },
  { name: 'legacy-agent-dir', re: new RegExp(`\\b(?:${tok('hf', '-agent-')}|${tok('fv', '-agent-')})`, 'i') },

  // Code signing / commercial signing policy & vendors
  { name: 'prohibited-signing-policy', re: new RegExp(tok('code', '[\\s_-]?sign(?:ing|ed)'), 'i') },
  { name: 'prohibited-signing-cert', re: new RegExp(tok('signing', '[\\s_-]?cert(?:ificate)?s?'), 'i') },
  { name: 'prohibited-signing-doc', re: new RegExp(tok('CODE_', 'SIGNING_', 'POLICY'), 'i') },
  { name: 'prohibited-signing-script', re: new RegExp(tok('windows-release-', 'signing'), 'i') },
  { name: 'prohibited-authenticode', re: new RegExp(tok('authenti', 'code'), 'i') },
  { name: 'prohibited-signing-vendor', re: new RegExp(`\\b(${tok('sign', 'path')}|${tok('cer', 'tum')}|${tok('simply', 'sign')}|${tok('ssl', 'com')}|${tok('smart', 'screen')})\\b`, 'i') },
  { name: 'prohibited-signing-env', re: new RegExp(tok('WINDOWS_', 'SIGNING_'), 'i') },

  // Competitor & third-party portfolio app names
  {
    name: 'competitor-name',
    re: new RegExp(
      `\\b(${tok('wealth', 'folio')}|${tok('ghost', 'folio')}|${tok('with', 'lees')}|${tok('qian', 'ji')}|${tok('bean', 'count')}|${tok('fire', 'fly')}[\\s_-]?iii|${tok('actual', '[\\s_-]?budget')}|${tok('ku', 'bera')}|${tok('share', 'sight')}|${tok('par', 'qet')}|${tok('get', 'quin')}|${tok('wealth', 'front')}|${tok('personal ', 'capital')}|${tok('mint', '\\.com')}|${tok('yn', 'ab')}|${tok('money', 'wiz')}|${tok('coin', 'stats')})\\b`,
      'i'
    )
  },
  {
    name: 'competitor-name-zh',
    re: new RegExp(
      `(${tok('\u6301\u4ed3\u8bb0\u5f55', '\u52a9\u624b')}|${tok('\u968f\u624b', '\u8bb0')}|${tok('\u6316', '\u8d22')}|${tok('\u6709\u77e5', '\u6709\u884c')}|${tok('\u94b1', '\u8ff9')}|${tok('\u4e14', '\u6162')}|${tok('\u5c0f\u718a', '\u8bb0\u8d26')})`
    )
  },
  { name: 'competitor-portfolio-performance', re: new RegExp(`\\b${tok('Portfolio ', 'Performance')}\\b`) },

  // Internal model / harness codenames
  {
    name: 'internal-codename',
    re: new RegExp(
      `\\b(${tok('gpt-6', '\\.3-astra')}|${tok('consult-', 'astra')}|${tok('as', 'tra')}|${tok('gpt-', '6')}|${tok('ne', 'on')}|${tok('car', 'bon')}|${tok('hydro', 'gen')}|${tok('clau', 'de-opus')})\\b`,
      'i'
    )
  },

  // Secrets & private keys (real PEM key payloads are checked multiline below)
  { name: 'github-token', re: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/ },
  { name: 'google-api-or-oauth-secret', re: /\b(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,})\b/ },
  { name: 'openai-or-slack-secret', re: /\b(?:sk-[A-Za-z0-9]{24,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/ },

  // Hardcoded personal local machine paths
  { name: 'local-machine-path', re: /(?:[A-Za-z]:\\Users\\(?!<|user\b|username\b|example\b|alice\b|bob\b|test\b)[^\\\s"'`<>]+\\|\/Users\/(?!<|user\b|username\b|example\b|alice\b|bob\b|test\b)[^/\s"'`<>]+\/)/i }
]

const AGENT_HARNESS_NAME_RULE = {
  name: 'agent-harness-name',
  re: new RegExp(`\\b(${tok('co', 'dex')}|${tok('clau', 'de')})\\b`, 'i')
}

function walkFiles(dir, relBase = '', acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    // A linked worktree stores its Git metadata pointer in a file at the repository root.
    if (rel === '.git' && entry.isFile()) continue
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walkFiles(path.join(dir, entry.name), rel, acc)
    } else if (entry.isFile()) {
      acc.push({ rel, full: path.join(dir, entry.name) })
    }
  }
  return acc
}

function scanContent(rel, raw) {
  const found = []
  let lines = raw.split(/\r?\n/)
  if (rel === 'desktop/THIRD-PARTY-LICENSES.txt') {
    lines = lines.slice(0, 5)
  } else if (rel === 'desktop/package-lock.json') {
    lines = lines.slice(0, 15)
  }

  if (rel !== 'desktop/THIRD-PARTY-LICENSES.txt' && rel !== 'desktop/package-lock.json') {
    const pemRe = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{24,}/
    if (pemRe.test(raw)) {
      found.push({
        rel,
        line: 1,
        rule: 'private-key-block',
        snippet: 'PEM private key material detected'
      })
    }
  }

  const checkAgentHarness = !isLocalAgentCliAllowed(rel)

  for (let i = 0; i < lines.length; i += 1) {
    // This Android SDK flag requests public package metadata. Scan the rest of the line normally.
    const line = rel.startsWith('android/app/src/') && rel.endsWith('.kt')
      ? lines[i].replace(/\bPackageManager\.GET_SIGNING_CERTIFICATES\b/g, '')
      : lines[i]
    for (const rule of FORBIDDEN_CONTENT_RULES) {
      if (rule.re.test(line)) {
        found.push({
          rel,
          line: i + 1,
          rule: rule.name,
          snippet: line.trim().slice(0, 140)
        })
      }
    }
    if (checkAgentHarness && AGENT_HARNESS_NAME_RULE.re.test(line)) {
      found.push({
        rel,
        line: i + 1,
        rule: AGENT_HARNESS_NAME_RULE.name,
        snippet: line.trim().slice(0, 140)
      })
    }
  }
  return found
}

function runSelfTest() {
  const mustReject = [
    ['android/app/src/main/kotlin/Sample.kt', 'PackageManager.GET_SIGNING_CERTIFICATES ' + tok('signing ', 'certificate')],
    ['docs/sample.md', tok('wealth', 'folio')],
    ['docs/sample.md', tok('ghost', 'folio')],
    ['docs/sample.md', tok('actual ', 'budget')],
    ['docs/sample.md', tok('Portfolio ', 'Performance')],
    ['docs/sample.md', tok('\u6301\u4ed3\u8bb0\u5f55', '\u52a9\u624b')],
    ['docs/sample.md', tok('with', 'lees')],
    ['docs/sample.md', tok('heng', 'folio')],
    ['docs/sample.md', tok('\u8861', '\u7b56')],
    ['docs/sample.md', `.${tok('hf', 'backup')}`],
    ['docs/sample.md', `.${tok('hf', 'draft')}`],
    ['docs/sample.md', tok('as', 'tra')],
    ['docs/sample.md', tok('gpt-', '6')],
    ['docs/sample.md', tok('ne', 'on')],
    ['docs/sample.md', tok('co', 'dex')],
    ['android/app/src/main/kotlin/Sample.kt', tok('clau', 'de')],
    ['docs/sample.md', tok('code ', 'signing')],
    ['docs/sample.md', tok('signing ', 'certificate')]
  ]

  const mustAccept = [
    ['android/app/src/main/kotlin/Sample.kt', 'val flag = PackageManager.GET_SIGNING_CERTIFICATES'],
    ['docs/sample.md', 'Gildstep local-first portfolio performance summary and QDII reference estimate.'],
    ['android/app/src/main/kotlin/Sample.kt', 'val ledgerPath = "gildstep_ledger.db" // clean-room Kotlin file']
  ]

  let failed = false
  for (const [rel, sample] of mustReject) {
    const hits = scanContent(rel, sample)
    if (hits.length === 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: expected rejection for (${rel})`)
      failed = true
    }
  }
  for (const [rel, sample] of mustAccept) {
    const hits = scanContent(rel, sample)
    if (hits.length > 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: unexpected rejection for (${rel}): ${hits.map((h) => h.rule).join(', ')}`)
      failed = true
    }
  }
  if (failed) process.exit(1)
  console.log(`[check-clean-room] SELF-TEST PASS (${mustReject.length} blocked patterns caught, ${mustAccept.length} clean samples passed).`)
}

function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest()
    return
  }

  const files = walkFiles(REPO_ROOT)
  const violations = []

  for (const { rel, full } of files) {
    // 1. Check filename rules for all non-ignored files
    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.re.test(rel)) {
        violations.push({ rel, line: 0, rule: `file:${rule.name}`, snippet: rel })
      }
    }

    // 2. Skip binary files and scanner itself for text scanning
    const ext = path.extname(rel).toLowerCase()
    if (BINARY_EXTS.has(ext)) continue
    if (rel === 'scripts/check-clean-room.mjs') continue

    let raw
    try {
      raw = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }

    violations.push(...scanContent(rel, raw))
  }

  if (violations.length > 0) {
    console.error(`[check-clean-room] FAILED: ${violations.length} violation(s) found:\n`)
    for (const v of violations.slice(0, 50)) {
      console.error(`  - ${v.rel}:${v.line} [${v.rule}] ${v.snippet}`)
    }
    if (violations.length > 50) {
      console.error(`  ... and ${violations.length - 50} more violation(s).`)
    }
    process.exit(1)
  }

  console.log(`[check-clean-room] PASS (${files.length} files scanned, 0 violations).`)
}

main()
