// Custom Declarative Strategy DSL Schemas, Safe YAML/JSON Parser, Serializers & Merger.
// Extracted from strategyRegistry.ts for modular maintainability (zero behavior change).
// Zero executable code, zero eval, zero external YAML dependencies, <= 50KB.

import { z } from 'zod'
import { DECLARATIVE_STRATEGY_IDS, type DeclarativeStrategyId } from '../types/domain'
import {
  BUILTIN_DECLARATIVE_STRATEGIES,
  DECLARATIVE_STRATEGY_CATEGORIES,
  type DeclarativeStrategyCategory
} from './strategyRegistryBuiltins'

// ---------------------------------------------------------------------------
// v1.5.0: Custom Declarative Strategy Import / Export (JSON & YAML) & Merging
// Zero executable code, zero eval, zero external YAML dependencies, <= 50KB.
// ---------------------------------------------------------------------------

export const MAX_CUSTOM_STRATEGY_DOC_BYTES = 50 * 1024 // 50KB hard cap
export const MAX_CUSTOM_STRATEGIES_PER_DOC = 50
const MAX_YAML_LINES = 2000
const MAX_PARSE_DEPTH = 16

export const CUSTOM_STRATEGY_METRICS = [
  'close',
  'ma5',
  'ma10',
  'ma20',
  'ma60',
  'bias_ma5_pct',
  'bias_ma20_pct',
  'rsi14',
  'macd_dif',
  'macd_dea',
  'macd_hist',
  'boll_position_pct',
  'boll_width_pct',
  'boll_width_percentile_60d',
  'atr_pct',
  'volume_ratio_5d',
  'volume_ratio_20d',
  'high_20d',
  'low_10d',
  'low_20d',
  'high_60d',
  'breakout_20d_pct',
  'breakout_60d_pct',
  'drawdown_60d_pct',
  'drawdown_180d_pct',
  'pe_ttm',
  'pb_ratio',
  'roe_pct',
  'dividend_yield_pct',
  'annualized_vol_pct',
  'weight_drift_bps'
] as const

export type CustomStrategyMetric = (typeof CUSTOM_STRATEGY_METRICS)[number]

export const CUSTOM_STRATEGY_OPERATORS = [
  'gt',
  'gte',
  'lt',
  'lte',
  'eq',
  'between',
  'cross_above',
  'cross_below'
] as const

export type CustomStrategyOperator = (typeof CUSTOM_STRATEGY_OPERATORS)[number]

const SAFE_STRATEGY_ID_RE = /^[a-z][a-z0-9_-]{2,63}$/
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const FORBIDDEN_CODE_EXPRESSION_RE =
  /(?:<script\b|javascript:|eval\s*\(|new\s+Function\s*\(|Function\s*\(|process\.env|require\s*\(|import\s*\()/i
export const BUILTIN_STRATEGY_ID_SET = new Set<string>(DECLARATIVE_STRATEGY_IDS)
const ALLOWED_DOC_WRAPPER_KEYS = new Set([
  'strategies',
  'formatVersion',
  'schemaVersion',
  'exportedAt',
  'name',
  'description'
])

function safeStrategyTextSchema(minLen: number, maxLen: number) {
  return z
    .string()
    .trim()
    .min(minLen)
    .max(maxLen)
    .refine((value) => !FORBIDDEN_CODE_EXPRESSION_RE.test(value), {
      message: 'Executable code or script expressions are forbidden in declarative strategies'
    })
}

export const customStrategyRuleSchema = z
  .object({
    metric: z.enum(CUSTOM_STRATEGY_METRICS),
    operator: z.enum(CUSTOM_STRATEGY_OPERATORS),
    value: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    valueMin: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    valueMax: z.number().finite().min(-1_000_000).max(1_000_000).optional(),
    compareMetric: z.enum(CUSTOM_STRATEGY_METRICS).optional(),
    weight: z.number().int().min(1).max(100).default(25)
  })
  .strict()
  .superRefine((rule, ctx) => {
    if (rule.operator === 'between') {
      if (rule.valueMin === undefined || rule.valueMax === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['valueMin'],
          message: 'Operator "between" requires both valueMin and valueMax'
        })
      } else if (rule.valueMin > rule.valueMax) {
        ctx.addIssue({
          code: 'custom',
          path: ['valueMax'],
          message: 'valueMax must be greater than or equal to valueMin'
        })
      }
      return
    }
    if (rule.operator === 'cross_above' || rule.operator === 'cross_below') {
      if (rule.compareMetric === undefined && rule.value === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['compareMetric'],
          message: `Operator "${rule.operator}" requires compareMetric or value`
        })
      }
      return
    }
    if (rule.value === undefined && rule.compareMetric === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: `Operator "${rule.operator}" requires value or compareMetric`
      })
    }
  })

export type CustomStrategyRule = z.infer<typeof customStrategyRuleSchema>

export const customStrategyDefinitionSchema = z
  .object({
    strategyId: z
      .string()
      .trim()
      .regex(
        SAFE_STRATEGY_ID_RE,
        'strategyId must be 3-64 chars of lowercase letters, digits, underscores, or hyphens starting with a letter'
      )
      .refine((id) => !FORBIDDEN_OBJECT_KEYS.has(id), {
        message: 'Reserved strategyId is not allowed'
      }),
    nameEn: safeStrategyTextSchema(2, 120),
    nameZh: safeStrategyTextSchema(2, 120),
    category: z.enum(DECLARATIVE_STRATEGY_CATEGORIES),
    minBars: z.number().int().min(0).max(500).default(20),
    requiresFundamentals: z.boolean().default(false),
    enabled: z.boolean().default(true),
    descriptionEn: safeStrategyTextSchema(8, 400),
    descriptionZh: safeStrategyTextSchema(4, 400),
    invalidationEn: safeStrategyTextSchema(8, 300),
    invalidationZh: safeStrategyTextSchema(4, 300),
    ruleCombinator: z.enum(['all', 'any']).default('all'),
    rules: z.array(customStrategyRuleSchema).min(1).max(12),
    exitRuleCombinator: z.enum(['all', 'any']).optional(),
    exitRules: z.array(customStrategyRuleSchema).min(1).max(12).optional(),
    version: z.number().int().min(1).max(100).optional(),
    tags: z.array(safeStrategyTextSchema(1, 32)).max(10).optional()
  })
  .strict()

export type CustomStrategyDefinition = z.infer<typeof customStrategyDefinitionSchema>
export type CustomStrategyDefinitionInput = z.input<typeof customStrategyDefinitionSchema>

export type StrategyDefinitionSource = 'builtin' | 'custom'

export interface MergedDeclarativeStrategyDefinition {
  strategyId: string
  nameEn: string
  nameZh: string
  category: DeclarativeStrategyCategory
  minBars: number
  requiresFundamentals: boolean
  descriptionEn: string
  descriptionZh: string
  invalidationEn: string
  invalidationZh: string
  source: StrategyDefinitionSource
  enabled: boolean
  ruleCombinator?: 'all' | 'any'
  rules?: CustomStrategyRule[]
  exitRuleCombinator?: 'all' | 'any'
  exitRules?: CustomStrategyRule[]
  version?: number
  tags?: string[]
}

export type ParseCustomStrategyDocumentResult =
  | { ok: true; strategies: CustomStrategyDefinition[] }
  | { ok: false; errors: string[] }

export function isBuiltinDeclarativeStrategyId(id: string): id is DeclarativeStrategyId {
  return BUILTIN_STRATEGY_ID_SET.has(id)
}

// ---------------------------------------------------------------------------
// Safe Zero-Dependency YAML Subset Parser (Scalars, Objects, Lists, Comments, Quotes)
// ---------------------------------------------------------------------------

class YamlSubsetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'YamlSubsetError'
  }
}

interface YamlLine {
  lineNo: number
  indent: number
  raw: string
  text: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertNoForbiddenKeysDeep(value: unknown, depth = 0): void {
  if (depth > MAX_PARSE_DEPTH) {
    throw new YamlSubsetError(`Document nesting exceeds maximum allowed depth (${MAX_PARSE_DEPTH})`)
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoForbiddenKeysDeep(item, depth + 1)
    }
    return
  }
  if (isPlainRecord(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        throw new YamlSubsetError(`Forbidden object key "${key}" is not allowed`)
      }
      assertNoForbiddenKeysDeep(value[key], depth + 1)
    }
  }
}

function stripInlineYamlComment(raw: string): string {
  let inSingle = false
  let inDouble = false
  let escaped = false

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (inDouble) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inDouble = false
      }
      continue
    }
    if (inSingle) {
      if (ch === "'") {
        if (raw[i + 1] === "'") {
          i += 1
        } else {
          inSingle = false
        }
      }
      continue
    }
    if (ch === '"') {
      inDouble = true
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trimEnd()
    }
  }
  return raw.trimEnd()
}

function parseDoubleQuotedString(raw: string, lineNo: number): string {
  if (!raw.startsWith('"') || raw.length < 2) {
    throw new YamlSubsetError(`Line ${lineNo}: Unterminated double-quoted string`)
  }
  let out = ''
  let closed = false
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '\\') {
      if (i + 1 >= raw.length) {
        throw new YamlSubsetError(`Line ${lineNo}: Trailing backslash in double-quoted string`)
      }
      const next = raw[i + 1]
      i += 1
      switch (next) {
        case '"':
          out += '"'
          break
        case '\\':
          out += '\\'
          break
        case '/':
          out += '/'
          break
        case 'b':
          out += '\b'
          break
        case 'f':
          out += '\f'
          break
        case 'n':
          out += '\n'
          break
        case 'r':
          out += '\r'
          break
        case 't':
          out += '\t'
          break
        case 'u': {
          const hex = raw.slice(i + 1, i + 5)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            throw new YamlSubsetError(`Line ${lineNo}: Invalid unicode escape "\\u${hex}"`)
          }
          out += String.fromCharCode(Number.parseInt(hex, 16))
          i += 4
          break
        }
        default:
          throw new YamlSubsetError(`Line ${lineNo}: Unsupported escape sequence "\\${next}"`)
      }
    } else if (ch === '"') {
      closed = true
      const trailing = raw.slice(i + 1).trim()
      if (trailing.length > 0) {
        throw new YamlSubsetError(`Line ${lineNo}: Unexpected characters after closing quote`)
      }
      break
    } else {
      out += ch
    }
  }
  if (!closed) {
    throw new YamlSubsetError(`Line ${lineNo}: Unterminated double-quoted string`)
  }
  return out
}

function parseSingleQuotedString(raw: string, lineNo: number): string {
  if (!raw.startsWith("'") || raw.length < 2) {
    throw new YamlSubsetError(`Line ${lineNo}: Unterminated single-quoted string`)
  }
  let out = ''
  let closed = false
  for (let i = 1; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === "'") {
      if (raw[i + 1] === "'") {
        out += "'"
        i += 1
      } else {
        closed = true
        const trailing = raw.slice(i + 1).trim()
        if (trailing.length > 0) {
          throw new YamlSubsetError(`Line ${lineNo}: Unexpected characters after closing single quote`)
        }
        break
      }
    } else {
      out += ch
    }
  }
  if (!closed) {
    throw new YamlSubsetError(`Line ${lineNo}: Unterminated single-quoted string`)
  }
  return out
}

function splitFlowTopLevel(content: string, lineNo: number): string[] {
  const parts: string[] = []
  let current = ''
  let inSingle = false
  let inDouble = false
  let escaped = false
  let braceDepth = 0
  let bracketDepth = 0

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]
    if (inDouble) {
      current += ch
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inDouble = false
      }
      continue
    }
    if (inSingle) {
      current += ch
      if (ch === "'") {
        if (content[i + 1] === "'") {
          current += "'"
          i += 1
        } else {
          inSingle = false
        }
      }
      continue
    }
    if (ch === '"') {
      inDouble = true
      current += ch
    } else if (ch === "'") {
      inSingle = true
      current += ch
    } else if (ch === '[') {
      bracketDepth += 1
      current += ch
    } else if (ch === ']') {
      bracketDepth -= 1
      if (bracketDepth < 0) {
        throw new YamlSubsetError(`Line ${lineNo}: Unmatched "]" in flow collection`)
      }
      current += ch
    } else if (ch === '{') {
      braceDepth += 1
      current += ch
    } else if (ch === '}') {
      braceDepth -= 1
      if (braceDepth < 0) {
        throw new YamlSubsetError(`Line ${lineNo}: Unmatched "}" in flow collection`)
      }
      current += ch
    } else if (ch === ',' && bracketDepth === 0 && braceDepth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (inSingle || inDouble || bracketDepth !== 0 || braceDepth !== 0) {
    throw new YamlSubsetError(`Line ${lineNo}: Unterminated flow collection or string`)
  }
  if (current.trim().length > 0) {
    parts.push(current.trim())
  }
  return parts
}

function splitYamlMappingEntry(
  text: string,
  lineNo: number
): { key: string; rest: string } | null {
  const lead = text.trimStart()
  if (lead.startsWith('{') || lead.startsWith('[')) {
    return null
  }
  let inSingle = false
  let inDouble = false
  let escaped = false
  let braceDepth = 0
  let bracketDepth = 0
  let colonIdx = -1

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (inDouble) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inDouble = false
      }
      continue
    }
    if (inSingle) {
      if (ch === "'") {
        if (text[i + 1] === "'") {
          i += 1
        } else {
          inSingle = false
        }
      }
      continue
    }
    if (ch === '"') {
      inDouble = true
    } else if (ch === "'") {
      inSingle = true
    } else if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
    } else if (ch === '[') {
      bracketDepth += 1
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    } else if (
      braceDepth === 0 &&
      bracketDepth === 0 &&
      ch === ':' &&
      (i + 1 === text.length || text[i + 1] === ' ')
    ) {
      colonIdx = i
      break
    }
  }

  if (colonIdx <= 0) return null

  const rawKey = text.slice(0, colonIdx).trim()
  if (!rawKey) return null

  let key: string
  if (rawKey.startsWith('"')) {
    key = parseDoubleQuotedString(rawKey, lineNo)
  } else if (rawKey.startsWith("'")) {
    key = parseSingleQuotedString(rawKey, lineNo)
  } else {
    if (rawKey.startsWith('!') || rawKey.startsWith('&') || rawKey.startsWith('*')) {
      throw new YamlSubsetError(
        `Line ${lineNo}: YAML tags, anchors, and aliases are not permitted in strategy documents`
      )
    }
    key = rawKey
  }

  if (FORBIDDEN_OBJECT_KEYS.has(key)) {
    throw new YamlSubsetError(`Line ${lineNo}: Forbidden object key "${key}" is not allowed`)
  }

  const rest = text.slice(colonIdx + 1).trim()
  return { key, rest }
}

function parseYamlInlineValue(raw: string, lineNo: number, depth: number): unknown {
  if (depth > MAX_PARSE_DEPTH) {
    throw new YamlSubsetError(
      `Line ${lineNo}: Nesting exceeds maximum allowed depth (${MAX_PARSE_DEPTH})`
    )
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null

  if (trimmed.startsWith('"')) {
    return parseDoubleQuotedString(trimmed, lineNo)
  }
  if (trimmed.startsWith("'")) {
    return parseSingleQuotedString(trimmed, lineNo)
  }
  if (trimmed.startsWith('!') || trimmed.startsWith('&') || trimmed.startsWith('*')) {
    throw new YamlSubsetError(
      `Line ${lineNo}: YAML tags, anchors, and aliases are not permitted in strategy documents`
    )
  }
  if (trimmed.startsWith('[')) {
    if (!trimmed.endsWith(']')) {
      throw new YamlSubsetError(`Line ${lineNo}: Unterminated inline array`)
    }
    const inner = trimmed.slice(1, -1).trim()
    if (inner.length === 0) return []
    return splitFlowTopLevel(inner, lineNo).map((item) =>
      parseYamlInlineValue(item, lineNo, depth + 1)
    )
  }
  if (trimmed.startsWith('{')) {
    if (!trimmed.endsWith('}')) {
      throw new YamlSubsetError(`Line ${lineNo}: Unterminated inline object`)
    }
    const inner = trimmed.slice(1, -1).trim()
    const obj: Record<string, unknown> = {}
    if (inner.length === 0) return obj
    for (const part of splitFlowTopLevel(inner, lineNo)) {
      const entry = splitYamlMappingEntry(part, lineNo)
      if (!entry) {
        throw new YamlSubsetError(`Line ${lineNo}: Invalid inline object entry "${part}"`)
      }
      if (Object.prototype.hasOwnProperty.call(obj, entry.key)) {
        throw new YamlSubsetError(`Line ${lineNo}: Duplicate key "${entry.key}"`)
      }
      obj[entry.key] = parseYamlInlineValue(entry.rest, lineNo, depth + 1)
    }
    return obj
  }

  if (trimmed === 'true' || trimmed === 'True' || trimmed === 'TRUE') return true
  if (trimmed === 'false' || trimmed === 'False' || trimmed === 'FALSE') return false
  if (trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL' || trimmed === '~') {
    return null
  }
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
    const num = Number(trimmed)
    if (Number.isFinite(num)) return num
  }
  return trimmed
}

function isSequenceItemText(text: string): boolean {
  return text === '-' || text.startsWith('- ')
}

function parseYamlSubset(rawText: string): unknown {
  const rawLines = rawText.split(/\r?\n/)
  if (rawLines.length > MAX_YAML_LINES) {
    throw new YamlSubsetError(`Document exceeds maximum allowed line count (${MAX_YAML_LINES})`)
  }

  const lines: YamlLine[] = []
  for (let i = 0; i < rawLines.length; i += 1) {
    const rawLine = rawLines[i]
    const lineNo = i + 1
    let indent = 0
    while (indent < rawLine.length) {
      const ch = rawLine[indent]
      if (ch === ' ') {
        indent += 1
      } else if (ch === '\t') {
        throw new YamlSubsetError(`Line ${lineNo}: Tab indentation is not allowed in YAML`)
      } else {
        break
      }
    }
    const withoutComment = stripInlineYamlComment(rawLine.slice(indent))
    const text = withoutComment.trim()
    if (text.length === 0) continue
    if (indent === 0 && (text === '---' || text === '...')) continue
    lines.push({ lineNo, indent, raw: rawLine, text })
  }

  if (lines.length === 0) {
    throw new YamlSubsetError('Strategy document is empty')
  }

  let cursor = 0

  function parseBlockScalar(
    parentIndent: number,
    style: '|' | '>',
    startLineNo: number
  ): string {
    const collected: Array<{ indent: number; raw: string }> = []
    let contentIndent: number | null = null

    while (cursor < lines.length) {
      const next = lines[cursor]
      if (next.indent <= parentIndent) break
      if (contentIndent === null) {
        contentIndent = next.indent
      }
      collected.push({ indent: next.indent, raw: next.raw })
      cursor += 1
    }

    if (collected.length === 0 || contentIndent === null) {
      throw new YamlSubsetError(`Line ${startLineNo}: Empty block scalar is not allowed`)
    }

    const stripped = collected.map((c) => c.raw.slice(Math.min(contentIndent!, c.raw.length)))
    return style === '|' ? stripped.join('\n').trimEnd() : stripped.join(' ').trim()
  }

  function parseNestedValueForKey(
    parentKeyIndent: number,
    rest: string,
    lineNo: number,
    depth: number
  ): unknown {
    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
      return parseBlockScalar(parentKeyIndent, rest.startsWith('|') ? '|' : '>', lineNo)
    }
    if (rest.length > 0) {
      return parseYamlInlineValue(rest, lineNo, depth + 1)
    }
    if (cursor >= lines.length) {
      return null
    }
    const next = lines[cursor]
    if (next.indent > parentKeyIndent) {
      return parseBlock(next.indent, depth + 1)
    }
    // YAML allows indentless block sequence directly under a mapping key
    if (next.indent === parentKeyIndent && isSequenceItemText(next.text)) {
      return parseSequence(parentKeyIndent, depth + 1)
    }
    return null
  }

  function parseMapping(baseIndent: number, depth: number): Record<string, unknown> {
    if (depth > MAX_PARSE_DEPTH) {
      throw new YamlSubsetError(`Nesting exceeds maximum allowed depth (${MAX_PARSE_DEPTH})`)
    }
    const obj: Record<string, unknown> = {}

    while (cursor < lines.length) {
      const line = lines[cursor]
      if (line.indent < baseIndent) break
      if (line.indent > baseIndent) {
        throw new YamlSubsetError(
          `Line ${line.lineNo}: Unexpected indentation (expected ${baseIndent}, got ${line.indent})`
        )
      }
      if (isSequenceItemText(line.text)) break

      const entry = splitYamlMappingEntry(line.text, line.lineNo)
      if (!entry) {
        throw new YamlSubsetError(`Line ${line.lineNo}: Expected "key: value" mapping entry`)
      }
      if (Object.prototype.hasOwnProperty.call(obj, entry.key)) {
        throw new YamlSubsetError(`Line ${line.lineNo}: Duplicate key "${entry.key}"`)
      }
      cursor += 1
      obj[entry.key] = parseNestedValueForKey(baseIndent, entry.rest, line.lineNo, depth)
    }
    return obj
  }

  function parseSequence(baseIndent: number, depth: number): unknown[] {
    if (depth > MAX_PARSE_DEPTH) {
      throw new YamlSubsetError(`Nesting exceeds maximum allowed depth (${MAX_PARSE_DEPTH})`)
    }
    const arr: unknown[] = []

    while (cursor < lines.length) {
      const line = lines[cursor]
      if (line.indent < baseIndent) break
      if (line.indent > baseIndent) {
        throw new YamlSubsetError(
          `Line ${line.lineNo}: Unexpected indentation in list (expected ${baseIndent}, got ${line.indent})`
        )
      }
      if (!isSequenceItemText(line.text)) break

      cursor += 1
      if (line.text === '-') {
        if (cursor < lines.length && lines[cursor].indent > baseIndent) {
          arr.push(parseBlock(lines[cursor].indent, depth + 1))
        } else {
          arr.push(null)
        }
        continue
      }

      const afterDashRaw = line.text.slice(1)
      const leadingSpaces = afterDashRaw.length - afterDashRaw.trimStart().length
      const afterDash = afterDashRaw.trimStart()
      const itemCol = baseIndent + 1 + leadingSpaces

      const inlineEntry = splitYamlMappingEntry(afterDash, line.lineNo)
      if (inlineEntry) {
        const itemObj: Record<string, unknown> = {}
        itemObj[inlineEntry.key] = parseNestedValueForKey(
          itemCol,
          inlineEntry.rest,
          line.lineNo,
          depth + 1
        )
        while (cursor < lines.length) {
          const next = lines[cursor]
          if (next.indent < itemCol) break
          if (next.indent > itemCol) {
            throw new YamlSubsetError(
              `Line ${next.lineNo}: Unexpected indentation inside list object (expected ${itemCol}, got ${next.indent})`
            )
          }
          if (isSequenceItemText(next.text)) break
          const sibling = splitYamlMappingEntry(next.text, next.lineNo)
          if (!sibling) {
            throw new YamlSubsetError(`Line ${next.lineNo}: Expected "key: value" inside list object`)
          }
          if (Object.prototype.hasOwnProperty.call(itemObj, sibling.key)) {
            throw new YamlSubsetError(`Line ${next.lineNo}: Duplicate key "${sibling.key}"`)
          }
          cursor += 1
          itemObj[sibling.key] = parseNestedValueForKey(itemCol, sibling.rest, next.lineNo, depth + 1)
        }
        arr.push(itemObj)
      } else {
        arr.push(parseYamlInlineValue(afterDash, line.lineNo, depth + 1))
        if (cursor < lines.length && lines[cursor].indent > baseIndent) {
          throw new YamlSubsetError(
            `Line ${lines[cursor].lineNo}: Unexpected nested content after scalar list item`
          )
        }
      }
    }

    return arr
  }

  function parseBlock(baseIndent: number, depth: number): unknown {
    if (cursor >= lines.length) return null
    const first = lines[cursor]
    if (isSequenceItemText(first.text)) {
      return parseSequence(baseIndent, depth)
    }
    if (splitYamlMappingEntry(first.text, first.lineNo) !== null) {
      return parseMapping(baseIndent, depth)
    }
    cursor += 1
    return parseYamlInlineValue(first.text, first.lineNo, depth)
  }

  const root = parseBlock(lines[0].indent, 0)
  if (cursor < lines.length) {
    throw new YamlSubsetError(
      `Line ${lines[cursor].lineNo}: Unexpected trailing content at indentation ${lines[cursor].indent}`
    )
  }
  return root
}

/**
 * Pure zero-dependency parser supporting BOTH JSON and a safe YAML subset
 * (scalars, nested objects, lists, comments, quoted strings) with strict Zod validation
 * and 50KB document size cap.
 */
export function parseCustomStrategyDocument(rawText: string): ParseCustomStrategyDocumentResult {
  if (typeof rawText !== 'string') {
    return { ok: false, errors: ['Strategy document must be a string'] }
  }

  const cleaned = rawText.replace(/^\uFEFF/, '')
  const byteSize = new TextEncoder().encode(cleaned).byteLength
  if (byteSize > MAX_CUSTOM_STRATEGY_DOC_BYTES) {
    return {
      ok: false,
      errors: [
        `Strategy document exceeds maximum allowed size of 50KB (${byteSize} > ${MAX_CUSTOM_STRATEGY_DOC_BYTES} bytes)`
      ]
    }
  }

  const trimmed = cleaned.trim()
  if (trimmed.length === 0) {
    return { ok: false, errors: ['Strategy document is empty'] }
  }

  let parsedRaw: unknown
  try {
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      parsedRaw = JSON.parse(trimmed)
    } else {
      parsedRaw = parseYamlSubset(cleaned)
    }
    assertNoForbiddenKeysDeep(parsedRaw)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, errors: [message] }
  }

  let rawStrategyList: unknown[]
  if (Array.isArray(parsedRaw)) {
    rawStrategyList = parsedRaw
  } else if (isPlainRecord(parsedRaw)) {
    if (Object.prototype.hasOwnProperty.call(parsedRaw, 'strategies')) {
      const unexpectedWrapperKeys = Object.keys(parsedRaw).filter(
        (k) => !ALLOWED_DOC_WRAPPER_KEYS.has(k)
      )
      if (unexpectedWrapperKeys.length > 0) {
        return {
          ok: false,
          errors: [
            `Unexpected top-level keys in strategy document: ${unexpectedWrapperKeys.join(', ')}`
          ]
        }
      }
      if (!Array.isArray(parsedRaw.strategies)) {
        return { ok: false, errors: ['"strategies" field must be an array'] }
      }
      rawStrategyList = parsedRaw.strategies
    } else {
      rawStrategyList = [parsedRaw]
    }
  } else {
    return {
      ok: false,
      errors: [
        'Root of strategy document must be a strategy object, an array of strategies, or { strategies: [...] }'
      ]
    }
  }

  if (rawStrategyList.length === 0) {
    return { ok: false, errors: ['Strategy document must contain at least one strategy definition'] }
  }

  if (rawStrategyList.length > MAX_CUSTOM_STRATEGIES_PER_DOC) {
    return {
      ok: false,
      errors: [
        `Strategy document contains ${rawStrategyList.length} strategies, exceeding the maximum of ${MAX_CUSTOM_STRATEGIES_PER_DOC}`
      ]
    }
  }

  const strategies: CustomStrategyDefinition[] = []
  const errors: string[] = []
  const seenIds = new Set<string>()

  for (let i = 0; i < rawStrategyList.length; i += 1) {
    const result = customStrategyDefinitionSchema.safeParse(rawStrategyList[i])
    if (!result.success) {
      for (const issue of result.error.issues) {
        const pathSuffix = issue.path.length > 0 ? `.${issue.path.join('.')}` : ''
        errors.push(`strategies[${i}]${pathSuffix}: ${issue.message}`)
      }
      continue
    }
    const def = result.data
    if (seenIds.has(def.strategyId)) {
      errors.push(`strategies[${i}].strategyId: Duplicate strategyId "${def.strategyId}" in document`)
      continue
    }
    seenIds.add(def.strategyId)
    strategies.push(def)
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return { ok: true, strategies }
}

// ---------------------------------------------------------------------------
// Deterministic JSON & YAML Serializers
// ---------------------------------------------------------------------------

const YAML_RESERVED_WORDS = new Set([
  'true',
  'false',
  'null',
  'yes',
  'no',
  'on',
  'off',
  '~'
])

function formatYamlScalar(value: string | number | boolean | null): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (
    value.length > 0 &&
    /^[a-zA-Z0-9_.-]+$/.test(value) &&
    !YAML_RESERVED_WORDS.has(value.toLowerCase()) &&
    !/^[+-]?\d/.test(value)
  ) {
    return value
  }
  return JSON.stringify(value)
}

export function serializeStrategiesToJson(
  strategies: readonly CustomStrategyDefinition[]
): string {
  return JSON.stringify(
    {
      formatVersion: 1,
      strategies
    },
    null,
    2
  )
}

export function serializeStrategiesToYaml(
  strategies: readonly CustomStrategyDefinition[]
): string {
  const lines: string[] = [
    '# Gildstep Declarative Custom Strategies (YAML)',
    'formatVersion: 1'
  ]

  if (strategies.length === 0) {
    lines.push('strategies: []')
    return `${lines.join('\n')}\n`
  }

  lines.push('strategies:')
  for (const s of strategies) {
    lines.push(`  - strategyId: ${formatYamlScalar(s.strategyId)}`)
    lines.push(`    nameEn: ${formatYamlScalar(s.nameEn)}`)
    lines.push(`    nameZh: ${formatYamlScalar(s.nameZh)}`)
    lines.push(`    category: ${formatYamlScalar(s.category)}`)
    lines.push(`    minBars: ${formatYamlScalar(s.minBars)}`)
    lines.push(`    requiresFundamentals: ${formatYamlScalar(s.requiresFundamentals)}`)
    lines.push(`    enabled: ${formatYamlScalar(s.enabled)}`)
    lines.push(`    descriptionEn: ${formatYamlScalar(s.descriptionEn)}`)
    lines.push(`    descriptionZh: ${formatYamlScalar(s.descriptionZh)}`)
    lines.push(`    invalidationEn: ${formatYamlScalar(s.invalidationEn)}`)
    lines.push(`    invalidationZh: ${formatYamlScalar(s.invalidationZh)}`)
    lines.push(`    ruleCombinator: ${formatYamlScalar(s.ruleCombinator)}`)
    if (s.version !== undefined) {
      lines.push(`    version: ${formatYamlScalar(s.version)}`)
    }
    if (s.tags !== undefined) {
      if (s.tags.length === 0) {
        lines.push('    tags: []')
      } else {
        lines.push('    tags:')
        for (const tag of s.tags) {
          lines.push(`      - ${formatYamlScalar(tag)}`)
        }
      }
    }
    lines.push('    rules:')
    for (const rule of s.rules) {
      lines.push(`      - metric: ${formatYamlScalar(rule.metric)}`)
      lines.push(`        operator: ${formatYamlScalar(rule.operator)}`)
      if (rule.value !== undefined) {
        lines.push(`        value: ${formatYamlScalar(rule.value)}`)
      }
      if (rule.valueMin !== undefined) {
        lines.push(`        valueMin: ${formatYamlScalar(rule.valueMin)}`)
      }
      if (rule.valueMax !== undefined) {
        lines.push(`        valueMax: ${formatYamlScalar(rule.valueMax)}`)
      }
      if (rule.compareMetric !== undefined) {
        lines.push(`        compareMetric: ${formatYamlScalar(rule.compareMetric)}`)
      }
      lines.push(`        weight: ${formatYamlScalar(rule.weight)}`)
    }
    if (s.exitRuleCombinator !== undefined) {
      lines.push(`    exitRuleCombinator: ${formatYamlScalar(s.exitRuleCombinator)}`)
    }
    if (s.exitRules !== undefined && s.exitRules.length > 0) {
      lines.push('    exitRules:')
      for (const rule of s.exitRules) {
        lines.push(`      - metric: ${formatYamlScalar(rule.metric)}`)
        lines.push(`        operator: ${formatYamlScalar(rule.operator)}`)
        if (rule.value !== undefined) {
          lines.push(`        value: ${formatYamlScalar(rule.value)}`)
        }
        if (rule.valueMin !== undefined) {
          lines.push(`        valueMin: ${formatYamlScalar(rule.valueMin)}`)
        }
        if (rule.valueMax !== undefined) {
          lines.push(`        valueMax: ${formatYamlScalar(rule.valueMax)}`)
        }
        if (rule.compareMetric !== undefined) {
          lines.push(`        compareMetric: ${formatYamlScalar(rule.compareMetric)}`)
        }
        lines.push(`        weight: ${formatYamlScalar(rule.weight)}`)
      }
    }
  }

  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------------------
// Safe Builtin + Custom Strategy Registry Merger
// ---------------------------------------------------------------------------

/**
 * Merges custom enabled strategies with the 10 built-in declarative strategies.
 * Built-in strategy IDs are immutable and can NEVER be overwritten by custom strategies.
 * Disabled or schema-invalid custom strategies are excluded cleanly.
 */
export function mergeCustomStrategies(
  customList: readonly CustomStrategyDefinition[] = []
): MergedDeclarativeStrategyDefinition[] {
  const merged: MergedDeclarativeStrategyDefinition[] = BUILTIN_DECLARATIVE_STRATEGIES.map(
    (def) => ({
      ...def,
      source: 'builtin' as const,
      enabled: true
    })
  )

  const seenCustomIds = new Set<string>()
  for (const candidate of customList) {
    const parsed = customStrategyDefinitionSchema.safeParse(candidate)
    if (!parsed.success) continue
    const def = parsed.data
    if (!def.enabled) continue
    if (BUILTIN_STRATEGY_ID_SET.has(def.strategyId)) continue
    if (seenCustomIds.has(def.strategyId)) continue
    seenCustomIds.add(def.strategyId)
    merged.push({
      ...def,
      source: 'custom' as const
    })
  }

  return merged
}
